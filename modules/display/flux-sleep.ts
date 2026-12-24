import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { PlaybackSessionSnapshot, PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';

/** Minutes until the pause, or `end` for the end of the video. */
export type FluxSleepChoice = 'off' | 30 | 60 | 90 | 'end';
export const SLEEP_CHOICES: readonly FluxSleepChoice[] = ['off', 30, 60, 90, 'end'];

/** The viewer is told this long before a timed pause. */
export const SLEEP_WARNING_MS = 60_000;
/** Playback stops this close to the end, before the host or the queue opens another video. */
const END_LEAD_SEC = 1;

export interface FluxSleepOptions {
  readonly playback: PlaybackStateMachine;
  readonly getVideo: () => { readonly paused: boolean; pause(): void } | null;
  /** The element may hold an ad's time and duration while the player shows one. */
  readonly isAdShowing: () => boolean;
  /** Turns the screen black until a key is pressed. */
  readonly darken: () => void;
  readonly isDark: () => boolean;
  readonly brighten: () => void;
  readonly onWarning: () => void;
  /** The timer went off, so what the menu shows changed. */
  readonly onDone: () => void;
}

/**
 * FluxSleep pauses playback and leaves the screen black after a chosen time, or at the end of the
 * video. The choice lasts until the app closes and is never stored. Until a key brings the picture
 * back, a video that starts by itself is paused too.
 */
export class FluxSleep {
  private choice: FluxSleepChoice = 'off';
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Sessions already paused since the timer went off; null while it has not. */
  private paused: Set<number> | null = null;
  private readonly playbackSub: DisposeFn;

  public constructor(private readonly options: FluxSleepOptions) {
    this.playbackSub = options.playback.on('stateChanged', ({ previous, current }) => {
      if (this.paused) this.keepPaused(previous, current);
      else if (this.choice === 'end' && this.reachedEnd(current)) this.finish();
    });
  }

  public getChoice(): FluxSleepChoice {
    return this.choice;
  }

  public set(choice: FluxSleepChoice): void {
    this.clearTimer();
    this.paused = null;
    this.choice = choice;
    if (typeof choice !== 'number') return;
    this.timer = setTimeout(() => {
      this.options.onWarning();
      this.timer = setTimeout(() => this.finish(), SLEEP_WARNING_MS);
    }, choice * 60_000 - SLEEP_WARNING_MS);
  }

  public dispose(): void {
    this.playbackSub();
    this.clearTimer();
    this.paused = null;
  }

  private reachedEnd({ phase, currentTimeSec, durationSec, playbackRate }: PlaybackSessionSnapshot): boolean {
    if (phase !== 'ended') {
      if (phase !== 'playing' || !durationSec) return false;
      if (durationSec - currentTimeSec > END_LEAD_SEC * Math.max(1, playbackRate)) return false;
    }
    return !this.options.isAdShowing();
  }

  private finish(): void {
    this.clearTimer();
    this.choice = 'off';
    this.paused = new Set();
    this.options.darken();
    this.pause(this.options.playback.getSnapshot());
    this.options.onDone();
  }

  private keepPaused(previous: PlaybackSessionSnapshot, current: PlaybackSessionSnapshot): void {
    if (!this.options.isDark()) {
      this.paused = null;
    } else if (current.phase === 'playing' && previous.phase !== 'playing') {
      if (this.paused?.has(current.sessionId)) {
        // The same video plays again: someone resumed it by voice or from a phone.
        this.paused = null;
        this.options.brighten();
      } else {
        this.pause(current);
      }
    }
  }

  private pause({ sessionId }: PlaybackSessionSnapshot): void {
    const video = this.options.getVideo();
    if (!video || video.paused) return;
    this.paused?.add(sessionId);
    video.pause();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
