import type { ConfigurationStore, VireoPlaySettings } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';

/**
 * Minimal typed surface over standard HTMLMediaElement speed properties.
 * Uses native DOM events (`ratechange`) with zero permanent polling.
 */
export interface MediaSpeedTarget {
  playbackRate: number;
  defaultPlaybackRate: number;
  addEventListener(type: 'ratechange', listener: () => void): void;
  removeEventListener(type: 'ratechange', listener: () => void): void;
}

const MIN_PLAYBACK_RATE = 0.25;
const MAX_PLAYBACK_RATE = 4.0;
/** While a video starts, a rate back at 1 comes from the player's setup, not from the viewer. */
const START_WINDOW_MS = 3000;
/** Stops a player that insists on its own rate from causing an endless exchange. */
const MAX_START_REAPPLIES = 3;

/**
 * SmartSpeed module implementing configurable presets, per-channel speed overrides,
 * and automatic reapplication across session replacements. The engine always keeps the pitch.
 */
export class SmartSpeedModule implements FeatureModule {
  public readonly id = 'smart-speed';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private mediaTarget: MediaSpeedTarget | null = null;
  private enabled = false;
  private applyingInternalChange = false;
  /** While true another module (the stitched ad fallback) owns the rate. */
  private held = false;
  private startReapplies = 0;
  /** When the video counts as started; null before it first plays. */
  private startedAt: number | null = null;
  /** While true (a DRM title) the player keeps its own rate; saved speeds are not applied. */
  private playerManaged = false;
  private readonly cleanups: DisposeFn[] = [];

  private readonly handleExternalRateChange = (): void => {
    if (!this.enabled || !this.mediaTarget || this.applyingInternalChange || this.held) {
      return;
    }
    const actual = this.mediaTarget.playbackRate;
    if (!isValidRate(actual)) {
      this.applyEffectiveRate();
      return;
    }
    const snapshot = this.playback.getSnapshot();
    if (
      actual === 1 && !this.playerManaged && this.resolveTargetRate() !== 1 &&
      this.startReapplies < MAX_START_REAPPLIES && (this.startedAt === null || performance.now() < this.startedAt)
    ) {
      this.startReapplies += 1;
      this.applyEffectiveRate();
      return;
    }
    if (snapshot.sessionId > 0) {
      this.playback.updateSession({
        sessionId: snapshot.sessionId,
        playbackRate: actual,
      });
    }
  };

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
  }

  public initialize(): void {
    // Subscriptions are attached only while enabled so disabled modules hold zero active observers.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;

    this.cleanups.push(
      this.playback.on('sessionStarted', () => {
        this.startReapplies = 0;
        this.startedAt = null;
        this.applyEffectiveRate();
      }),
    );
    this.cleanups.push(
      this.playback.on('stateChanged', ({ previous, current }) => {
        if (current.phase === 'playing') this.startedAt ??= performance.now() + START_WINDOW_MS;
        if (previous.sessionId === current.sessionId && previous.channelId !== current.channelId) {
          this.applyEffectiveRate();
        }
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        const before = previous.smartSpeed;
        const after = current.smartSpeed;
        const channelId = this.playback.getSnapshot().channelId;
        if (targetRate(before, channelId) !== targetRate(after, channelId)) {
          this.applyEffectiveRate();
        }
      }),
    );

    if (this.mediaTarget) {
      this.mediaTarget.addEventListener('ratechange', this.handleExternalRateChange);
      this.applyEffectiveRate();
    }
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.flushSubscriptions();
    if (this.mediaTarget) {
      this.mediaTarget.removeEventListener('ratechange', this.handleExternalRateChange);
      this.applySessionRate(1);
    }
  }

  public dispose(): void {
    this.disable();
    this.mediaTarget = null;
  }

  public attachMediaElement(target: MediaSpeedTarget | null): void {
    if (this.mediaTarget === target) {
      return;
    }
    if (this.mediaTarget && this.enabled) {
      this.mediaTarget.removeEventListener('ratechange', this.handleExternalRateChange);
    }
    this.mediaTarget = target;
    if (this.mediaTarget && this.enabled) {
      this.mediaTarget.addEventListener('ratechange', this.handleExternalRateChange);
      this.applyEffectiveRate();
    }
  }

  public resolveTargetRate(channelId?: string | null): number {
    return targetRate(this.config.get().smartSpeed, channelId ?? this.playback.getSnapshot().channelId);
  }

  /** Removes a channel's remembered speed; returns false when it had none. */
  public async clearChannelRate(channelId: string): Promise<boolean> {
    const key = channelId.trim();
    if (!key || this.config.get().smartSpeed.channelRates[key] === undefined) return false;
    await this.config.update((current) => {
      const { [key]: _removed, ...rest } = current.smartSpeed.channelRates;
      return { ...current, smartSpeed: { ...current.smartSpeed, channelRates: rest } };
    });
    return true;
  }

  public async setPlaybackRate(rate: number, forChannelId?: string): Promise<number> {
    if (!isValidRate(rate)) {
      throw new RangeError(
        `Playback rate must be finite within [${MIN_PLAYBACK_RATE}, ${MAX_PLAYBACK_RATE}]`,
      );
    }
    const normalized = normalizeRate(rate);
    await this.config.update((current) => {
      if (forChannelId && forChannelId.trim().length > 0) {
        return {
          ...current,
          smartSpeed: {
            ...current.smartSpeed,
            channelRates: {
              ...current.smartSpeed.channelRates,
              [forChannelId.trim()]: normalized,
            },
          },
        };
      }
      return {
        ...current,
        smartSpeed: {
          ...current.smartSpeed,
          defaultRate: normalized,
        },
      };
    });
    return this.mediaTarget ? this.mediaTarget.playbackRate : normalized;
  }

  /** Pauses rate management while held; releasing reapplies the effective rate. */
  public setHeld(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    if (!held) this.applyEffectiveRate();
  }

  public get isPlayerManaged(): boolean {
    return this.playerManaged;
  }

  /** Leaves the rate to the player. Releasing waits for the next title to be attached. */
  public setPlayerManaged(managed: boolean): void {
    if (this.playerManaged === managed) return;
    this.playerManaged = managed;
    if (managed) this.applyEffectiveRate();
  }

  private applyEffectiveRate(): void {
    if (!this.enabled || !this.mediaTarget || this.held) {
      return;
    }
    if (this.playerManaged) {
      // The element can still carry the saved speed of the previous title. Only this module sets
      // the default rate, so another value than 1 is ours to undo.
      if (this.mediaTarget.defaultPlaybackRate !== 1) this.applySessionRate(1);
      return;
    }
    this.applySessionRate(this.resolveTargetRate());
  }

  private applySessionRate(rate: number): void {
    const accepted = this.writeMediaRate(rate);
    const snapshot = this.playback.getSnapshot();
    if (snapshot.sessionId > 0) {
      this.playback.updateSession({
        sessionId: snapshot.sessionId,
        playbackRate: accepted,
      });
    }
  }

  private writeMediaRate(rate: number): number {
    if (!this.mediaTarget) {
      return rate;
    }
    this.applyingInternalChange = true;
    try {
      this.mediaTarget.defaultPlaybackRate = rate;
      this.mediaTarget.playbackRate = rate;
      const accepted = this.mediaTarget.playbackRate;
      return isValidRate(accepted) ? accepted : 1;
    } finally {
      this.applyingInternalChange = false;
    }
  }

  private flushSubscriptions(): void {
    while (this.cleanups.length > 0) {
      const cleanup = this.cleanups.pop();
      cleanup?.();
    }
  }
}

function targetRate(settings: VireoPlaySettings['smartSpeed'], channelId: string | null): number {
  const channelRate = channelId ? settings.channelRates[channelId] : undefined;
  if (channelRate !== undefined && isValidRate(channelRate)) return normalizeRate(channelRate);
  return isValidRate(settings.defaultRate) ? normalizeRate(settings.defaultRate) : 1;
}

function isValidRate(value: number): boolean {
  return Number.isFinite(value) && value >= MIN_PLAYBACK_RATE && value <= MAX_PLAYBACK_RATE;
}

function normalizeRate(value: number): number {
  return Math.round(value * 100) / 100;
}
