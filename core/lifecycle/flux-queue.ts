import type { DisposeFn } from '../events/typed-event-bus.js';
import type { PlaybackStateMachine } from '../lifecycle/playback-state-machine.js';

export interface QueuedVideoItem {
  readonly videoId: string;
  readonly title?: string;
}

const MAX_QUEUE_ITEMS = 100;

/**
 * Bounded playback queue with stable item identity and single-advance on `ended`.
 */
export class FluxPlaybackQueue {
  private readonly items: QueuedVideoItem[] = [];
  private readonly mixItems = new Set<QueuedVideoItem>();
  private mixVideoId: string | null = null;
  private mixSessionId: number | null = null;
  private currentIndex = -1;
  private lastEndedSessionId = 0;
  private sub: DisposeFn | null = null;

  public constructor(
    private readonly playback: PlaybackStateMachine,
    /** Returns false when the video could not be opened; the queue then keeps its position. */
    private readonly onOpenVideo: (item: QueuedVideoItem) => boolean,
  ) {
    this.sub = this.playback.on('stateChanged', ({ previous, current }) => {
      if (this.mixVideoId !== null && previous.sessionId !== current.sessionId &&
          current.videoId !== null) {
        if (this.mixSessionId === null && current.videoId === this.mixVideoId) {
          this.mixSessionId = current.sessionId;
        } else {
          this.cancelMix();
        }
      }
      if (current.phase === 'ended' && current.sessionId !== this.lastEndedSessionId) {
        this.lastEndedSessionId = current.sessionId;
        this.next();
      }
    });
  }

  public startMix(videoIds: readonly string[]): number {
    const first = videoIds[0];
    if (!first || this.currentIndex + 1 < this.items.length) return 0;
    this.cancelMix();
    this.mixVideoId = first;
    if (!this.onOpenVideo({ videoId: first })) {
      this.cancelMix();
      return 0;
    }
    if (this.mixVideoId !== first) return 1;
    let count = 1;
    for (const videoId of videoIds.slice(1)) {
      const item = { videoId };
      if (!this.add(item)) break;
      this.mixItems.add(item);
      count++;
    }
    return count;
  }

  private cancelMix(): void {
    for (let index = this.items.length - 1; index >= 0; index--) {
      const item = this.items[index];
      if (item && this.mixItems.has(item)) {
        this.items.splice(index, 1);
        if (index <= this.currentIndex) this.currentIndex--;
      }
    }
    this.mixItems.clear();
    this.mixVideoId = null;
    this.mixSessionId = null;
  }

  private openAt(index: number): boolean {
    const item = this.items[index];
    if (!item) return false;
    const previousMixVideo = this.mixVideoId;
    const previousMixSession = this.mixSessionId;
    if (this.mixItems.has(item)) {
      this.mixVideoId = item.videoId;
      this.mixSessionId = null;
    }
    if (!this.onOpenVideo(item)) {
      this.mixVideoId = previousMixVideo;
      this.mixSessionId = previousMixSession;
      return false;
    }
    this.currentIndex = this.items.indexOf(item);
    return true;
  }

  public add(item: QueuedVideoItem): boolean {
    if (!item.videoId || this.items.length >= MAX_QUEUE_ITEMS) {
      return false;
    }
    this.items.push(item);
    return true;
  }

  public insertNext(item: QueuedVideoItem): boolean {
    if (!item.videoId || this.items.length >= MAX_QUEUE_ITEMS) {
      return false;
    }
    const insertPos = Math.max(0, this.currentIndex + 1);
    this.items.splice(insertPos, 0, item);
    return true;
  }

  public getCurrentIndex(): number {
    return this.currentIndex;
  }

  public getItems(): readonly QueuedVideoItem[] {
    return this.items;
  }

  public next(): boolean {
    return this.openAt(this.currentIndex + 1);
  }

  public previous(): boolean {
    return this.openAt(this.currentIndex - 1);
  }

  public dispose(): void {
    this.sub?.();
    this.sub = null;
    this.cancelMix();
    this.items.length = 0;
    this.currentIndex = -1;
  }
}
