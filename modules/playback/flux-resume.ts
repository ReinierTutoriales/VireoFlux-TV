import type { StorageAdapter } from '../../core/configuration/configuration-store.js';
import type { PlaybackSessionSnapshot } from '../../core/lifecycle/playback-state-machine.js';
import { VIDEO_ID } from '../../core/validation/media-input.js';

const POSITIONS = 'vireoplay.resume.v1';
const DAY = 86_400_000;
const KEEP_DAYS = 60;
const MAX_POSITIONS = 200;
/** Shorter videos start over. */
const MIN_DURATION_SEC = 180;
/** Watched less than this, the video has hardly started. */
const MIN_POSITION_SEC = 30;
/** With this share left or less, the video counts as finished. */
const END_SHARE = 0.05;
/** The player settles on its own start before this position; a later one is the player's choice. */
const SETTLED_SEC = 0.5;
const OWN_START_SEC = 5;
const SAVE_EVERY_SEC = 20;

interface Position {
  readonly seconds: number;
  readonly at: number;
}

export interface FluxResumeOptions {
  readonly storage: StorageAdapter;
  readonly isEnabled: () => boolean;
  /** An ad on screen holds the element's time, and a protected title stays with the player. */
  readonly isHeld: () => boolean;
  /** Seconds the video lasts by its own metadata; undefined for a live stream or when unknown. */
  readonly getContentLength: () => number | undefined;
  readonly seek: (seconds: number, sessionId: number) => void;
  readonly onResume: (seconds: number) => void;
}

/**
 * FluxResume remembers on this TV where each long video was left and continues there when the
 * player starts it from the beginning, which it does without an account and for videos opened by
 * the queue. It acts once per visit to a video, never when the player already starts further on.
 */
export class FluxResume {
  private readonly positions = new Map<string, Position>();
  private loading: Promise<void> | undefined;
  private loaded = false;
  private writes: Promise<unknown> = Promise.resolve();
  /** The video whose start was already decided in this visit. */
  private decided: string | null = null;
  private savedSec = 0;

  public constructor(private readonly options: FluxResumeOptions) {}

  public load(): Promise<void> {
    return this.loading ??= this.restore();
  }

  /** The watch page was left: the next visit to the same video decides again. */
  public leave(): void {
    this.decided = null;
  }

  public observe(previous: PlaybackSessionSnapshot, current: PlaybackSessionSnapshot): void {
    if (!this.options.isEnabled()) return;
    if (previous.sessionId !== current.sessionId || (current.phase === 'idle' && previous.phase !== 'idle')) {
      this.note(previous, true);
    }
    const { videoId, sessionId, phase, currentTimeSec } = current;
    if (!videoId || !VIDEO_ID.test(videoId) || phase === 'idle' || phase === 'error') return;
    if (!this.loaded) {
      void this.load();
      return;
    }
    if (this.options.isHeld()) return;
    if (phase === 'ended') {
      if (this.decided === videoId && this.positions.delete(videoId)) this.save();
      return;
    }
    if (this.decided !== videoId) {
      if (phase === 'playing' && currentTimeSec >= SETTLED_SEC) this.decide(videoId, sessionId, currentTimeSec);
      return;
    }
    this.note(current, phase === 'paused' && previous.phase !== 'paused');
  }

  public async clear(): Promise<void> {
    await this.load();
    if (this.positions.size === 0) return;
    this.positions.clear();
    this.save();
    await this.writes;
  }

  private decide(videoId: string, sessionId: number, currentTimeSec: number): void {
    const length = this.options.getContentLength();
    // The length can arrive after the first frames; past them, the start is left as it is.
    if (length === undefined && currentTimeSec < OWN_START_SEC) return;
    this.decided = videoId;
    this.savedSec = currentTimeSec;
    const stored = this.positions.get(videoId)?.seconds;
    if (stored === undefined || length === undefined || currentTimeSec >= OWN_START_SEC ||
        !isWorthKeeping(stored, length)) return;
    this.savedSec = stored;
    this.options.seek(stored, sessionId);
    this.options.onResume(stored);
  }

  private note({ videoId, currentTimeSec, phase }: PlaybackSessionSnapshot, now: boolean): void {
    // A source loaded again for the same video reports zero before its position.
    if (!videoId || this.decided !== videoId || currentTimeSec < SETTLED_SEC || phase === 'ended' || phase === 'error' || this.options.isHeld()) return;
    if (!now && Math.abs(currentTimeSec - this.savedSec) < SAVE_EVERY_SEC) return;
    const length = this.options.getContentLength();
    if (length === undefined) return;
    this.savedSec = currentTimeSec;
    const known = this.positions.delete(videoId);
    if (isWorthKeeping(currentTimeSec, length)) {
      this.positions.set(videoId, { seconds: Math.floor(currentTimeSec), at: Date.now() });
      for (const id of this.positions.keys()) {
        if (this.positions.size <= MAX_POSITIONS) break;
        this.positions.delete(id);
      }
    } else if (!known) {
      return;
    }
    this.save();
  }

  private async restore(): Promise<void> {
    try {
      const raw = await this.options.storage.read(POSITIONS);
      const entries: unknown = raw && raw.length <= MAX_POSITIONS * 48 ? JSON.parse(raw) : [];
      const now = Date.now();
      for (const entry of Array.isArray(entries) ? entries.slice(-MAX_POSITIONS) : []) {
        if (!Array.isArray(entry)) continue;
        const [id, seconds, at] = entry as unknown[];
        if (typeof id === 'string' && VIDEO_ID.test(id) && typeof seconds === 'number' && Number.isSafeInteger(seconds) &&
            seconds >= MIN_POSITION_SEC && typeof at === 'number' && at <= now && at > now - KEEP_DAYS * DAY) {
          this.positions.set(id, { seconds, at });
        }
      }
    } catch {
      // Without its positions every video starts where the player says.
    }
    this.loaded = true;
  }

  private save(): void {
    const value = JSON.stringify([...this.positions].map(([id, { seconds, at }]) => [id, seconds, at]));
    this.writes = this.writes.then(() => this.options.storage.writeAtomic(POSITIONS, value)).catch(() => undefined);
  }
}

function isWorthKeeping(seconds: number, length: number): boolean {
  return length >= MIN_DURATION_SEC && seconds >= MIN_POSITION_SEC && seconds < length * (1 - END_SHARE);
}
