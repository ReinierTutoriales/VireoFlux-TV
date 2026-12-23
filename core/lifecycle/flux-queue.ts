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

  private openAt(index: number): boolean {
    const item = this.items[index];
    if (!item) return false;
    if (!this.onOpenVideo(item)) return false;
    this.currentIndex = this.items.indexOf(item);
    return true;
  }

  /** Room for one more entry: at the limit, the oldest entry already played gives way. */
  private makeRoom(): boolean {
    if (this.items.length < MAX_QUEUE_ITEMS) return true;
    if (this.currentIndex < 1) return false;
    this.items.shift();
    this.currentIndex -= 1;
    return true;
  }

  public add(item: QueuedVideoItem): boolean {
    if (!item.videoId || !this.makeRoom()) {
      return false;
    }
    this.items.push(item);
    return true;
  }

  public insertNext(item: QueuedVideoItem): boolean {
    if (!item.videoId || !this.makeRoom()) {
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

  /** Entries that have not played yet, in order. */
  public getPending(): readonly QueuedVideoItem[] {
    return this.items.slice(this.currentIndex + 1);
  }

  public clear(): void {
    this.items.length = 0;
    this.currentIndex = -1;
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
    this.clear();
  }
}
