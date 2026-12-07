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
  private currentIndex = -1;
  private lastEndedSessionId = 0;
  private sub: DisposeFn | null = null;

  public constructor(
    private readonly playback: PlaybackStateMachine,
    /** Returns false when the video could not be opened; the queue then keeps its position. */
    private readonly onOpenVideo: (item: QueuedVideoItem) => boolean,
  ) {
    this.sub = this.playback.on('stateChanged', ({ current }) => {
      if (current.phase === 'ended' && current.sessionId !== this.lastEndedSessionId) {
        this.lastEndedSessionId = current.sessionId;
        this.next();
      }
    });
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

  public remove(index: number): boolean {
    if (index < 0 || index >= this.items.length) {
      return false;
    }
    this.items.splice(index, 1);
    if (index < this.currentIndex) {
      this.currentIndex -= 1;
    } else if (index === this.currentIndex) {
      this.currentIndex = Math.min(this.currentIndex, this.items.length - 1);
    }
    return true;
  }

  public clear(): void {
    this.items.length = 0;
    this.currentIndex = -1;
  }

  public getItems(): readonly QueuedVideoItem[] {
    return this.items;
  }

  public next(): boolean {
    if (this.currentIndex + 1 >= this.items.length) {
      return false;
    }
    const item = this.items[this.currentIndex + 1];
    if (!item || !this.onOpenVideo(item)) {
      return false;
    }
    this.currentIndex += 1;
    return true;
  }

  public previous(): boolean {
    if (this.currentIndex - 1 < 0) {
      return false;
    }
    const item = this.items[this.currentIndex - 1];
    if (!item || !this.onOpenVideo(item)) {
      return false;
    }
    this.currentIndex -= 1;
    return true;
  }

  public dispose(): void {
    this.sub?.();
    this.sub = null;
    this.clear();
  }
}
