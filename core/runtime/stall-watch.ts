/** How long a load may show no progress before each recovery step. */
export const STALL_STEP_MS = 12_000;

export interface StallWatchDeps {
  /** Whether this element is the title on screen and recovery may act on it now. */
  readonly canRecover: (video: HTMLVideoElement) => boolean;
  /** Asks the player for the current position again; it discards the request that never ended. */
  readonly seek: (video: HTMLVideoElement) => void;
  /** Loads the title again at the same second; false when the player cannot. */
  readonly reload: (video: HTMLVideoElement) => boolean;
  readonly onStep: (step: 'seek' | 'reload') => void;
}

/**
 * Gets a video out of a load that never ends. Playback events arm one timer; there is no polling
 * during normal playback. When it runs out and neither the position nor the buffer moved, it asks
 * for the position again, and after another wait it loads the title again, once per title. A slow
 * connection that still receives data is left alone.
 *
 * A title with no metadata has no position to ask for, so its first wait only passes the time: the
 * lower quality, the stream start guard and the queue's skip all act before the reload.
 */
export class StallWatch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private video: HTMLVideoElement | null = null;
  private position = 0;
  private buffered = 0;
  private waits = 0;
  private reloaded = false;

  public constructor(private readonly deps: StallWatchDeps) {}

  /** The video is waiting for data. Repeated reports of the same wait change nothing. */
  public noteWaiting(video: HTMLVideoElement): void {
    if (this.timer !== undefined && this.video === video) return;
    if (this.video !== video) this.waits = 0;
    this.video = video;
    this.arm();
  }

  /** Playback goes on, or stopped for a known reason. */
  public settle(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.waits = 0;
    this.video = null;
  }

  /** Another title, or none: it gets its own reload. */
  public newTitle(): void {
    this.settle();
    this.reloaded = false;
  }

  private arm(): void {
    clearTimeout(this.timer);
    const video = this.video;
    if (!video) return;
    this.position = video.currentTime;
    this.buffered = bufferedSeconds(video);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.check(video);
    }, STALL_STEP_MS);
  }

  private check(video: HTMLVideoElement): void {
    if (!this.deps.canRecover(video) || (video.readyState >= 3 && !video.seeking)) {
      this.settle();
      return;
    }
    if (video.currentTime !== this.position || bufferedSeconds(video) !== this.buffered) {
      this.waits = 0;
      this.arm();
      return;
    }
    this.waits += 1;
    if (this.waits === 1) {
      if (video.readyState > 0) {
        this.deps.onStep('seek');
        this.deps.seek(video);
      }
      this.arm();
      return;
    }
    if (this.reloaded) return;
    this.reloaded = true;
    if (this.deps.reload(video)) this.deps.onStep('reload');
  }
}

function bufferedSeconds(video: HTMLVideoElement): number {
  const ranges = video.buffered;
  let total = 0;
  for (let index = 0; index < (ranges?.length ?? 0); index += 1) total += ranges.end(index) - ranges.start(index);
  return total;
}
