import type { StorageAdapter } from '../../core/configuration/configuration-store.js';
import type { PlaybackSessionSnapshot } from '../../core/lifecycle/playback-state-machine.js';
import { VIDEO_ID } from '../../core/validation/media-input.js';
import { extractVideoIdFromElement } from './clear-view-observer.js';

const HISTORY = 'vireoflux.discovery.v1';
const DAY = 86_400_000;
/** A video played on this TV within this many days counts as a repeat for autoplay. */
const REPEAT_DAYS = 7;
const LIMIT = 500;
const POOL = 100;
const TILE = 'ytlr-tile-renderer, yt-lockup-view-model';

export interface Candidate {
  videoId: string;
  channel: string;
}

/** Whether a card selection starts at this element; a cheap check before reading the screen. */
export function isDiscoveryCard(target: Element | null): boolean {
  return target?.closest?.(TILE) != null;
}

// Read on card selection and on a repeated autoplay. A channel label is a diversity hint, never a track identifier.
export function discoveryCards(doc: Document): Candidate[] {
  const cards = doc.querySelectorAll<HTMLElement>(TILE);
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
  // Every video started since the app opened, kept in memory only, so repeats are caught without local history.
  private readonly played = new Set<string>();
  // Cards of the screen the last video was chosen from: the source of fresh replacements.
  private pool: readonly Candidate[] = [];
  // Channel labels of the last three started videos that appeared in the pool.
  private channels: string[] = [];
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
    const channel = this.pool.find((card) => card.videoId === videoId)?.channel;
    if (channel) this.channels = [channel, ...this.channels.filter((known) => known !== channel)].slice(0, 3);
  }

  /** Keeps the cards of the screen a video was chosen from. */
  public capturePool(cards: readonly Candidate[]): void {
    if (cards.length) this.pool = cards.slice(0, POOL);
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
    this.channels = [];
    this.seconds = 0;
    return this.save();
  }

  private save(): Promise<void> {
    const value = JSON.stringify([...this.recent]);
    this.writes = this.writes.catch(() => undefined).then(() => this.storage.writeAtomic(HISTORY, value));
    return this.writes;
  }

  /**
   * Picks a fresh video from `cards`, then from the kept pool. Unplayed titles come first, then the
   * least recently played, and a channel other than the last few played wins over host order.
   */
  public pick(cards: readonly Candidate[], excluded: readonly string[]): string | null {
    const seen = new Set(excluded);
    const eligible = [...cards, ...this.pool].filter(({ videoId }) => {
      if (seen.has(videoId) || !VIDEO_ID.test(videoId)) return false;
      seen.add(videoId);
      return !this.isRepeat(videoId);
    });
    const age = (id: string): number => this.recent.get(id) ?? 0;
    // Stable sort: host order breaks ties.
    eligible.sort((a, b) => age(a.videoId) - age(b.videoId));
    const fresh = eligible.find(({ channel }) => !channel || !this.channels.includes(channel));
    return (fresh ?? eligible[0])?.videoId ?? null;
  }
}
