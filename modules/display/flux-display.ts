import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import type { FluxBridgeClient, NativeCapabilities } from '../../core/security/flux-bridge.js';

const MIN_VALID_FPS = 23.9;
const MAX_VALID_FPS = 120;
/** How long a rate waits for the next video of the watch page before it is restored. */
const RATE_CARRY_MS = 5000;

/** The part of a media element the switch hold needs. */
export interface SwitchHoldMedia {
  readonly paused: boolean;
  pause(): void;
  play(): Promise<void> | void;
  addEventListener(type: 'play', listener: () => void): void;
  removeEventListener(type: 'play', listener: () => void): void;
}

/** A pause around one refresh rate switch: watching a starting video, or holding a paused one. */
interface SwitchHold {
  readonly media: SwitchHoldMedia;
  readonly sessionId: number;
  /** True once this hold has paused the video. */
  holding: boolean;
  timer: ReturnType<typeof setTimeout>;
  readonly onPlay: () => void;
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
  private lastAttempt: { readonly sessionId: number; readonly fps: number } | null = null;
  private lastSeamlessOnly = true;
  private needsRestore = false;
  /**
   * Pending restore while the next video of the same watch page loads. The rate of the previous
   * video is kept meanwhile, so consecutive videos do not switch the TV mode twice each.
   */
  private carry: ReturnType<typeof setTimeout> | undefined;
  private readonly isWatching: (() => boolean) | undefined;
  /** Whether the viewer was told that the TV settings block a switch, once while enabled. */
  private toldBlocked = false;
  private readonly onSwitchBlocked: ((fps: number) => void) | undefined;
  /** Whether the viewer was told that a seamless-only switch cannot happen, once while enabled. */
  private toldNotSeamless = false;
  private toldNoMode = false;
  private readonly onSeamlessUnavailable: ((fps: number) => void) | undefined;
  private readonly onRateUnavailable: ((fps: number) => void) | undefined;
  /** The pending pause around a refresh rate switch; null when none is pending. */
  private hold: SwitchHold | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
    readonly bridge: FluxBridgeClient;
    readonly getContext: () => BridgeCallContext;
    /** True while the page is a watch page, where another video can follow. Without it, none follows. */
    readonly isWatching?: () => boolean;
    /** Called once when the TV's frame rate setting keeps a requested switch from happening. */
    readonly onSwitchBlocked?: (fps: number) => void;
    /** Called once when the display has no seamless mode for the rate and the viewer allows only seamless switches. */
    readonly onSeamlessUnavailable?: (fps: number) => void;
    readonly onRateUnavailable?: (fps: number) => void;
  }) {
    this.onSwitchBlocked = deps.onSwitchBlocked;
    this.onSeamlessUnavailable = deps.onSeamlessUnavailable;
    this.onRateUnavailable = deps.onRateUnavailable;
    this.isWatching = deps.isWatching;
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
        if (this.needsRestore && this.isWatching?.()) this.carryRate();
        else void this.restoreIfNeeded();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        if (!current.display.enabled || !current.display.autoFrameRate) {
          this.endHold(true);
          void this.restoreIfNeeded();
        } else if (previous.display.seamlessOnly !== current.display.seamlessOnly) {
          // The request of this video, answered or still waiting for its answer, was sent with the
          // other switch type: send it again with this one. The newer request then owns the
          // surface, so a late answer to the earlier one is not taken as the current state.
          const attempt = this.lastAttempt;
          if (attempt && attempt.sessionId === this.playback.getSnapshot().sessionId) {
            void this.requestFrameRate(attempt.fps, undefined, true);
          }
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
    this.toldBlocked = false;
    this.toldNotSeamless = false;
    this.toldNoMode = false;
  }

  public dispose(): void {
    this.disable();
  }

  /** The page left playback: a rate kept for a next video goes back now. */
  public leavePlayback(): void {
    if (this.carry !== undefined) void this.restoreIfNeeded();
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
   * Asks the display for the video's frame rate. With `media`, the video is kept still for the
   * configured hold when the switch may blank the screen, then resumed.
   */
  public async applyVideoFrameRate(rawFps: number, media?: SwitchHoldMedia): Promise<boolean> {
    return this.requestFrameRate(rawFps, media, false);
  }

  private async requestFrameRate(
    rawFps: number, media: SwitchHoldMedia | undefined, force: boolean,
  ): Promise<boolean> {
    if (!this.wantsVideoFrameRate()) {
      return false;
    }
    if (!Number.isFinite(rawFps) || rawFps < MIN_VALID_FPS || rawFps > MAX_VALID_FPS) {
      return false;
    }

    const normalizedFps = normalizeFrameRate(rawFps);
    // The viewer's choice decides for every video length: a short blank at the switch is better
    // than judder for the whole video when the TV has no seamless mode for this rate.
    let seamlessOnly = this.config.get().display.seamlessOnly;
    if (
      !force && this.carry === undefined && this.lastRequestedFps !== null &&
      Math.abs(this.lastRequestedFps - normalizedFps) < 0.001 &&
      this.lastSeamlessOnly === seamlessOnly
    ) {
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
    // The viewer can change the switch type while the capabilities are read: send the current one.
    seamlessOnly = this.config.get().display.seamlessOnly;

    const attempt = { sessionId, fps: normalizedFps };
    this.lastAttempt = attempt;
    // Sent even at the carried rate: the new video can have a new surface. Same rate, so no hold.
    const carried = this.carry !== undefined;
    this.cancelCarry();
    const sameRate = carried && this.lastRequestedFps === normalizedFps && this.lastSeamlessOnly === seamlessOnly;
    const result = await this.bridge.setFrameRateHint(
      this.getContext(),
      normalizedFps,
      seamlessOnly,
      sessionId > 0 ? sessionId : undefined,
    );
    if (!result.ok || !result.data) {
      // The previous video's rate must not stay on this one.
      if (carried && this.lastAttempt === attempt) await this.restoreIfNeeded();
      return false;
    }
    // A newer hint owns the surface even before its reply. Keep the exit restore
    // obligation in case that hint fails after this one was applied.
    if (this.lastAttempt !== null && this.lastAttempt !== attempt) {
      this.needsRestore = true;
      return false;
    }
    const after = this.playback.getSnapshot();
    if (
      this.lastAttempt === null ||
      !this.wantsVideoFrameRate() ||
      after.sessionId !== sessionId ||
      after.phase === 'idle' ||
      after.phase === 'ended'
    ) {
      if (this.lastRequestedFps === null) {
        await this.bridge.restoreFrameRate(this.getContext());
      }
      return false;
    }
    this.needsRestore = true;
    this.lastRequestedFps = normalizedFps;
    this.lastSeamlessOnly = seamlessOnly;
    if (seamlessOnly && result.data === 'not-seamless' && !this.toldNotSeamless) {
      // Android keeps the current mode: without a switch that blanks the screen the video judders.
      this.toldNotSeamless = true;
      this.onSeamlessUnavailable?.(normalizedFps);
    }
    if (!seamlessOnly && result.data !== 'already-matched') {
      if (result.data === 'no-mode') {
        if (!this.toldNoMode) {
          this.toldNoMode = true;
          this.onRateUnavailable?.(normalizedFps);
        }
      } else if (caps.matchContentFrameRate === 'never') {
        if (!this.toldBlocked) {
          // The TV keeps the request until its setting allows the switch; say where to change it.
          this.toldBlocked = true;
          this.onSwitchBlocked?.(normalizedFps);
        }
      } else if (media && !sameRate) {
        this.holdForSwitch(media, caps, sessionId);
      }
    }
    return true;
  }

  /**
   * Sends the requested frame rate again after the app returns to the foreground: the platform can
   * give the video a new surface, which has no frame rate of its own. Same rate, so no hold.
   */
  public async reapplyAfterResume(): Promise<void> {
    const attempt = this.lastAttempt;
    if (!attempt || attempt.sessionId !== this.playback.getSnapshot().sessionId) return;
    const { fps, sessionId } = attempt;
    // The TV settings may have changed while the app was away; native re-reads them after onStop.
    this.capabilities = null;
    if (await this.requestFrameRate(fps, undefined, true)) return;
    const canRetry = (): boolean => {
      const current = this.playback.getSnapshot();
      return current.sessionId === sessionId && current.phase !== 'idle' && current.phase !== 'ended' &&
        this.wantsVideoFrameRate() && this.lastAttempt?.sessionId === sessionId &&
        this.lastAttempt.fps === fps;
    };
    if (canRetry()) {
      // The native surface can be recreated after the foreground event.
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      if (canRetry()) await this.requestFrameRate(fps, undefined, true);
    } else if (this.lastRequestedFps === fps) {
      await this.restoreIfNeeded();
    }
  }

  /**
   * Keeps the video still while the TV may change mode, for `switchHoldMs` from the request.
   * Called only for switches that may blank the screen; skipped when the display offers a single
   * refresh rate (no mode change is possible). A playing video is paused at once.
   * A video still starting is watched instead: if it starts before the time is up, it is paused
   * for the rest. One hold at most: a new switch replaces the pending one.
   */
  private holdForSwitch(media: SwitchHoldMedia, caps: NativeCapabilities, sessionId: number): void {
    const { switchHoldMs } = this.config.get().display;
    if (switchHoldMs <= 0 || distinctRates(caps.supportedRefreshRates) < 2) {
      return;
    }
    // A switch during a hold of the same video keeps it held: the video is paused by the hold, not
    // by the viewer. A hold of another video resumes it.
    const previous = this.hold;
    const keepHeld = previous !== null && previous.holding && previous.media === media;
    this.endHold(!keepHeld);
    const deadline = Date.now() + switchHoldMs;
    const hold: SwitchHold = {
      media,
      sessionId,
      holding: false,
      timer: setTimeout(() => this.endHold(false), switchHoldMs),
      onPlay: () => {
        if (this.hold !== hold) return;
        const remaining = deadline - Date.now();
        // Holding: the viewer resumed. Watching: the video started after the switch was over.
        if (hold.holding || remaining <= 0) {
          this.endHold(false);
          return;
        }
        this.pauseFor(hold, remaining);
      },
    };
    this.hold = hold;
    media.addEventListener('play', hold.onPlay);
    if (keepHeld || !media.paused) this.pauseFor(hold, switchHoldMs);
  }

  private pauseFor(hold: SwitchHold, ms: number): void {
    clearTimeout(hold.timer);
    hold.holding = true;
    hold.media.pause();
    hold.timer = setTimeout(() => this.endHold(true), ms);
  }

  /**
   * Ends the pending hold. With `resume`, a video this hold paused plays again if it is still
   * paused in the same playback; a hold cut short because the playback ended leaves it alone.
   */
  private endHold(resume: boolean): void {
    const hold = this.hold;
    if (!hold) return;
    this.hold = null;
    clearTimeout(hold.timer);
    hold.media.removeEventListener('play', hold.onPlay);
    if (!resume || !hold.holding || !hold.media.paused) return;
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
      supportsHdr: false,
      contentEngineAvailable: false,
    };
  }

  private carryRate(): void {
    this.lastAttempt = null;
    this.cancelCarry();
    this.carry = setTimeout(() => void this.restoreIfNeeded(), RATE_CARRY_MS);
  }

  private cancelCarry(): void {
    clearTimeout(this.carry);
    this.carry = undefined;
  }

  private async restoreIfNeeded(): Promise<void> {
    this.lastAttempt = null;
    this.cancelCarry();
    if (!this.needsRestore) return;
    this.needsRestore = false;
    this.lastRequestedFps = null;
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
  // The nearest standard rate within 1%: 24 and 23.976 are both within the tolerance of each other,
  // and a rate measured from media times rounded to the millisecond is a little off.
  let nearest: number | null = null;
  for (const std of standards) {
    if (Math.abs(fps - std) <= std * 0.01 && (nearest === null || Math.abs(fps - std) < Math.abs(fps - nearest))) {
      nearest = std;
    }
  }
  return nearest ?? Math.round(fps * 1000) / 1000;
}
