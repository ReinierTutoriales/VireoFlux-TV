import type { StorageAdapter } from '../../core/configuration/configuration-store.js';
import type { PlaybackSessionSnapshot } from '../../core/lifecycle/playback-state-machine.js';
import { VIDEO_ID } from '../../core/validation/media-input.js';

const HISTORY = 'vireoplay.discovery.v1';
const DAY = 86_400_000;
/** A video played on this TV within this many days counts as a repeat for autoplay. */
const REPEAT_DAYS = 7;
const LIMIT = 500;

export class FluxDiscovery {
  private readonly recent = new Map<string, number>();
  // Every video started since the app opened, kept in memory only, so repeats are caught without local history.
  private readonly played = new Set<string>();
  private session = -1;
  private seconds = 0;
  private writes = Promise.resolve();
  private loading?: Promise<void>;

  public constructor(private readonly storage: StorageAdapter) {}

  public load(): Promise<void> {
    return this.loading ??= this.restore();
  }

  private async restore(): Promise<void> {
    try {
      const raw = await this.storage.read(HISTORY);
      if (!raw || raw.length > LIMIT * 40) return;
      const entries: unknown = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      const now = Date.now();
      for (const pair of entries.slice(-LIMIT)) {
        if (!Array.isArray(pair)) continue;
        const [id, time] = pair as unknown[];
        if (typeof id === 'string' && VIDEO_ID.test(id) && typeof time === 'number' &&
            Number.isSafeInteger(time) && time <= now && time > now - 90 * DAY) this.recent.set(id, time);
      }
    } catch {
      // A damaged or unavailable local history must never block playback.
    }
  }

  /** Records a started video in this app session's memory. */
  public notePlay(videoId: string): void {
    if (!VIDEO_ID.test(videoId)) return;
    this.played.delete(videoId);
    this.played.add(videoId);
    for (const id of this.played) {
      if (this.played.size <= LIMIT) break;
      this.played.delete(id);
    }
  }

  /** Played in this app session, or on this TV within the last REPEAT_DAYS. */
  public isRepeat(videoId: string): boolean {
    if (this.played.has(videoId)) return true;
    const time = this.recent.get(videoId);
    return time !== undefined && time <= Date.now() && time > Date.now() - REPEAT_DAYS * DAY;
  }

  public observe(previous: PlaybackSessionSnapshot, current: PlaybackSessionSnapshot): void {
    if (this.session !== current.sessionId) {
      this.session = current.sessionId;
      this.seconds = 0;
    }
    if (this.seconds >= 30 || previous.sessionId !== current.sessionId ||
        previous.phase !== 'playing' || current.phase !== 'playing' || !current.videoId) return;
    const delta = current.currentTimeSec - previous.currentTimeSec;
    if (!(delta > 0 && delta <= 5)) return;
    this.seconds += delta;
    if (this.seconds < 30 || !VIDEO_ID.test(current.videoId)) return;
    const videoId = current.videoId;
    void this.load().then(() => this.remember(videoId));
  }

  private remember(videoId: string): void {
    const now = Date.now();
    this.recent.delete(videoId);
    this.recent.set(videoId, now);
    for (const [id, time] of this.recent) {
      if (this.recent.size > LIMIT || time <= now - 90 * DAY || time > now) this.recent.delete(id);
    }
    void this.save().catch(() => undefined);
  }

  public async clear(): Promise<void> {
    await this.load();
    this.recent.clear();
    this.played.clear();
    this.seconds = 0;
    return this.save();
  }

  private save(): Promise<void> {
    const value = JSON.stringify([...this.recent]);
    this.writes = this.writes.catch(() => undefined).then(() => this.storage.writeAtomic(HISTORY, value));
    return this.writes;
  }

  /** The first video of `suggested`, in the client's order, that is not a repeat. */
  public pick(suggested: readonly string[], excluded: readonly string[]): string | null {
    return suggested.find((id) => VIDEO_ID.test(id) && !excluded.includes(id) && !this.isRepeat(id)) ?? null;
  }
}
