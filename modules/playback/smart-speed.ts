import type { ConfigurationStore, VireoFluxSettings } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';

/**
 * Minimal typed surface over standard HTMLMediaElement speed and pitch properties.
 * Uses native DOM events (`ratechange`) with zero permanent polling.
 */
export interface MediaSpeedTarget {
  playbackRate: number;
  defaultPlaybackRate: number;
  preservesPitch?: boolean;
  addEventListener(type: 'ratechange', listener: () => void): void;
  removeEventListener(type: 'ratechange', listener: () => void): void;
}

const MIN_PLAYBACK_RATE = 0.25;
const MAX_PLAYBACK_RATE = 4.0;

/**
 * SmartSpeed module implementing configurable presets, per-channel speed overrides,
 * pitch preservation, and automatic reapplication across session replacements.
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
        this.applyEffectiveRate();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        const before = previous.smartSpeed;
        const after = current.smartSpeed;
        const channelId = this.playback.getSnapshot().channelId;
        if (before.enabled !== after.enabled || before.preservesPitch !== after.preservesPitch ||
            targetRate(before, channelId) !== targetRate(after, channelId)) {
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
      this.applySessionRate(1, true);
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

  public async stepPreset(direction: 1 | -1): Promise<number> {
    const presets = this.config.get().smartSpeed.presets;
    const current = this.resolveTargetRate();
    let index = presets.findIndex((preset) => preset >= current - 0.001);
    if (index === -1) {
      index = presets.length - 1;
    }
    const nextIndex = Math.min(presets.length - 1, Math.max(0, index + direction));
    const chosen = presets[nextIndex] ?? 1;
    return this.setPlaybackRate(chosen);
  }

  /** Pauses rate management while held; releasing reapplies the effective rate. */
  public setHeld(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    if (!held) this.applyEffectiveRate();
  }

  private applyEffectiveRate(): void {
    if (!this.enabled || !this.mediaTarget || this.held) {
      return;
    }
    const settings = this.config.get().smartSpeed;
    const desired = this.resolveTargetRate();
    this.applySessionRate(desired, settings.preservesPitch);
  }

  private applySessionRate(rate: number, preservesPitch: boolean): void {
    const accepted = this.writeMediaRate(rate, preservesPitch);
    const snapshot = this.playback.getSnapshot();
    if (snapshot.sessionId > 0) {
      this.playback.updateSession({
        sessionId: snapshot.sessionId,
        playbackRate: accepted,
      });
    }
  }

  private writeMediaRate(rate: number, preservesPitch: boolean): number {
    if (!this.mediaTarget) {
      return rate;
    }
    this.applyingInternalChange = true;
    try {
      this.mediaTarget.defaultPlaybackRate = rate;
      this.mediaTarget.playbackRate = rate;
      if ('preservesPitch' in this.mediaTarget) {
        this.mediaTarget.preservesPitch = preservesPitch;
      }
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

function targetRate(settings: VireoFluxSettings['smartSpeed'], channelId: string | null): number {
  if (!settings.enabled) return 1;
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
