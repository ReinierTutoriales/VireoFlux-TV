import type { StorageAdapter } from '../../core/configuration/configuration-store.js';
import type { PlaybackSessionSnapshot } from '../../core/lifecycle/playback-state-machine.js';
import { VIDEO_ID } from '../../core/validation/media-input.js';
import { extractVideoIdFromElement } from './clear-view-observer.js';

const HISTORY = 'vireoflux.discovery.v1';
const DAY = 86_400_000;
const LIMIT = 500;

interface Candidate {
  videoId: string;
  channel: string;
}

// Read only on explicit request. A channel label is a diversity hint, never a track identifier.
export function discoveryCards(doc: Document): Candidate[] {
  const cards = doc.querySelectorAll<HTMLElement>('ytlr-tile-renderer, yt-lockup-view-model');
  const result: Candidate[] = [];
  for (let i = 0; i < Math.min(cards.length, 100); i++) {
    const card = cards[i];
    if (!card || !card.getClientRects().length) continue;
    const videoId = extractVideoIdFromElement(card);
    if (!videoId) continue;
    const label = card.querySelector('ytlr-tile-metadata-renderer ytlr-line yt-formatted-string, yt-metadata-row yt-metadata-part yt-core-attributed-string');
    result.push({ videoId, channel: label?.textContent?.trim().slice(0, 100).toLowerCase() ?? '' });
  }
  return result;
}

export class FluxDiscovery {
  private readonly recent = new Map<string, number>();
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
    this.seconds = 0;
    return this.save();
  }

  private save(): Promise<void> {
    const value = JSON.stringify([...this.recent]);
    this.writes = this.writes.catch(() => undefined).then(() => this.storage.writeAtomic(HISTORY, value));
    return this.writes;
  }

  public select(cards: readonly Candidate[], excluded: readonly string[], days: number): string[] {
    const seen = new Set(excluded);
    const now = Date.now();
    const eligible = cards.filter(({ videoId }) => {
      if (seen.has(videoId) || !VIDEO_ID.test(videoId)) return false;
      seen.add(videoId);
      const time = this.recent.get(videoId);
      return time === undefined || time > now || time <= now - days * DAY;
    });
    // Prefer unseen titles, then the least recently played. Preserve host order for ties.
    eligible.sort((a, b) => (this.recent.get(a.videoId) ?? 0) - (this.recent.get(b.videoId) ?? 0));
    const channels = new Set<string>();
    const picks: string[] = [];
    for (const item of eligible) {
      if (item.channel && channels.has(item.channel)) continue;
      channels.add(item.channel);
      picks.push(item.videoId);
      if (picks.length === 5) return picks;
    }
    for (const item of eligible) {
      if (!picks.includes(item.videoId)) picks.push(item.videoId);
      if (picks.length === 5) break;
    }
    return picks;
  }
}
