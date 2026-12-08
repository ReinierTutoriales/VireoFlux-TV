import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import type { FluxBridgeClient, NativeCapabilities } from '../../core/security/flux-bridge.js';

const MIN_VALID_FPS = 23.9;
const MAX_VALID_FPS = 120;

/** The part of a media element the switch hold needs. */
export interface SwitchHoldMedia {
  readonly paused: boolean;
  pause(): void;
  play(): Promise<void> | void;
  addEventListener(type: 'play', listener: () => void): void;
  removeEventListener(type: 'play', listener: () => void): void;
}

export class FluxDisplayModule implements FeatureModule {
  public readonly id = 'flux-display';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private readonly bridge: FluxBridgeClient;
  private readonly getContext: () => BridgeCallContext;
  private readonly cleanups: DisposeFn[] = [];

  private enabled = false;
  private capabilities: NativeCapabilities | null = null;
  private lastRequestedFps: number | null = null;
  /** The pending pause around a refresh rate switch; null when none is pending. */
  private hold: {
    readonly media: SwitchHoldMedia;
    readonly sessionId: number;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly onPlay: () => void;
  } | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
    readonly bridge: FluxBridgeClient;
    readonly getContext: () => BridgeCallContext;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
    this.bridge = deps.bridge;
    this.getContext = deps.getContext;
  }

  public initialize(): void {
    // Capability query and listeners are deferred until enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    this.cleanups.push(
      this.playback.on('sessionEnded', () => {
        this.endHold(false);
        void this.restoreIfNeeded();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ current }) => {
        if (!current.display.enabled || !current.display.autoFrameRate) {
          this.endHold(true);
          void this.restoreIfNeeded();
        }
      }),
    );
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.endHold(true);
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    void this.restoreIfNeeded();
    this.capabilities = null;
  }

  public dispose(): void {
    this.disable();
  }

  public getRequestedFps(): number | null {
    return this.lastRequestedFps;
  }

  /** True when a measured frame rate would be used, so callers can skip measuring it. */
  public wantsVideoFrameRate(): boolean {
    const settings = this.config.get().display;
    return this.enabled && settings.enabled && settings.autoFrameRate;
  }

  /**
   * Asks the display for the video's frame rate. With `media`, a playing video is paused for the
   * configured hold when the switch may blank the screen, then resumed.
   */
  public async applyVideoFrameRate(rawFps: number, media?: SwitchHoldMedia): Promise<boolean> {
    if (!this.wantsVideoFrameRate()) {
      return false;
    }
    if (!Number.isFinite(rawFps) || rawFps < MIN_VALID_FPS || rawFps > MAX_VALID_FPS) {
      return false;
    }

    const normalizedFps = normalizeFrameRate(rawFps);
    if (this.lastRequestedFps !== null && Math.abs(this.lastRequestedFps - normalizedFps) < 0.001) {
      return true;
    }

    const startSession = this.playback.getSnapshot().sessionId;
    const caps = await this.ensureCapabilities();
    // The capability query can outlast the setting or the playback: check both again after it.
    // Playback that went idle or ended keeps its session id, so check the phase too.
    const { sessionId, phase } = this.playback.getSnapshot();
    if (
      !this.wantsVideoFrameRate() ||
      !caps.supportsFrameRateHint ||
      sessionId !== startSession ||
      phase === 'idle' ||
      phase === 'ended'
    ) {
      return false;
    }

    const result = await this.bridge.setFrameRateHint(
      this.getContext(),
      normalizedFps,
      this.config.get().display.seamlessOnly,
      sessionId > 0 ? sessionId : undefined,
    );
    if (result.ok && result.data) {
      this.lastRequestedFps = normalizedFps;
      if (media) this.holdForSwitch(media, caps, sessionId);
      return true;
    }
    return false;
  }

  /**
   * Pauses a playing video while the TV may change mode. Skipped when only seamless switches are
   * allowed (they keep the picture) and when the display offers a single refresh rate (no mode
   * change is possible). One hold at most: a new switch replaces the pending one.
   */
  private holdForSwitch(media: SwitchHoldMedia, caps: NativeCapabilities, sessionId: number): void {
    const { switchHoldMs, seamlessOnly } = this.config.get().display;
    if (switchHoldMs <= 0 || seamlessOnly || distinctRates(caps.supportedRefreshRates) < 2) {
      return;
    }
    if (media.paused) {
      return;
    }
    this.endHold(false);
    media.pause();
    // A resume by the viewer ends the hold; the timer then has nothing to do.
    const onPlay = (): void => this.endHold(false);
    const timer = setTimeout(() => this.endHold(true), switchHoldMs);
    media.addEventListener('play', onPlay);
    this.hold = { media, sessionId, timer, onPlay };
  }

  /**
   * Ends the pending hold. With `resume`, the video plays again if it is still paused in the same
   * playback; a hold cut short because the playback ended leaves it alone.
   */
  private endHold(resume: boolean): void {
    const hold = this.hold;
    if (!hold) return;
    this.hold = null;
    clearTimeout(hold.timer);
    hold.media.removeEventListener('play', hold.onPlay);
    if (!resume || !hold.media.paused) return;
    const { sessionId, phase } = this.playback.getSnapshot();
    if (sessionId !== hold.sessionId || phase === 'idle' || phase === 'ended') return;
    void Promise.resolve()
      .then(() => hold.media.play())
      .catch(() => undefined);
  }

  private async ensureCapabilities(): Promise<NativeCapabilities> {
    if (this.capabilities) {
      return this.capabilities;
    }
    const res = await this.bridge.queryCapabilities(this.getContext());
    if (res.ok) {
      this.capabilities = res.data;
      return res.data;
    }
    return {
      platform: 'portable',
      supportsFrameRateHint: false,
      supportsSeamlessFrameRate: false,
      supportsHdr: false,
      contentEngineAvailable: false,
    };
  }

  private async restoreIfNeeded(): Promise<void> {
    if (this.lastRequestedFps === null) {
      return;
    }
    const settings = this.config.get().display;
    this.lastRequestedFps = null;
    if (!settings.restoreOnExit) {
      return;
    }
    const caps = this.capabilities;
    if (!caps?.supportsFrameRateHint) {
      return;
    }
    await this.bridge.restoreFrameRate(this.getContext());
  }
}

function distinctRates(rates: readonly number[] | undefined): number {
  if (!Array.isArray(rates)) return 0;
  const seen = new Set<number>();
  for (const rate of rates) {
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) seen.add(Math.round(rate * 100));
  }
  return seen.size;
}

function normalizeFrameRate(fps: number): number {
  const standards = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 119.88, 120];
  // The nearest standard rate: 24 and 23.976 are both within the tolerance of each other.
  let nearest: number | null = null;
  for (const std of standards) {
    if (Math.abs(fps - std) <= 0.04 && (nearest === null || Math.abs(fps - std) < Math.abs(fps - nearest))) {
      nearest = std;
    }
  }
  return nearest ?? Math.round(fps * 1000) / 1000;
}
