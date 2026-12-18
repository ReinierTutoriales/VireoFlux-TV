import { isRecord } from '../../core/validation/media-input.js';
import { videoHashPrefix } from '../../core/security/video-hash.js';
import type { ClearViewSettings, ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { FetchLike } from '../playback/smart-skip.js';

export interface OriginalCardMetadata {
  readonly videoId: string;
  readonly originalTitle: string;
  readonly originalThumbnailUrl: string;
  readonly priority?: 'focused' | 'visible';
}

export interface ResolvedCardPresentation {
  readonly videoId: string;
  readonly title: string;
  readonly thumbnailUrl: string;
  readonly isTitleReplaced: boolean;
  readonly isThumbnailReplaced: boolean;
  readonly originalTitle: string;
  readonly originalThumbnailUrl: string;
}

export function brandingSourceChanged(before: ClearViewSettings, after: ClearViewSettings): boolean {
  return before.apiBaseUrl !== after.apiBaseUrl || before.minVotesThreshold !== after.minVotesThreshold;
}

interface ValidatedBrandingEntry {
  readonly etag?: string | null;
  readonly replacementTitle: string | null;
  readonly thumbnailTimestampSec: number | null;
  readonly expiresAtMs: number;
}

const BRANDING_TTL_MS = 15 * 60 * 1000;
const NEGATIVE_BRANDING_TTL_MS = 3 * 60 * 1000;
const MAX_BRANDING_CACHE_ENTRIES = 256;

/**
 * ClearView (DeArrow) metadata presentation module.
 * - Never monkey-patches `JSON.parse` or `JSON.stringify`.
 * - Makes zero provider requests when disabled.
 * - Deduplicates in-flight requests per `videoId`, bounds LRU+TTL cache size,
 *   cancels pending fetches on teardown, and falls back to original title/artwork on failure.
 */
export class ClearViewModule implements FeatureModule {
  public readonly id = 'clear-view';

  private readonly config: ConfigurationStore;
  private readonly fetchFn: FetchLike;
  private readonly resolveThumbnail:
    | ((url: string, signal?: AbortSignal) => Promise<string | null>)
    | undefined;
  private readonly nowMs: () => number;

  private readonly cache = new Map<string, ValidatedBrandingEntry>();
  private readonly inFlight = new Map<string, {
    readonly controller: AbortController;
    readonly result: Promise<ValidatedBrandingEntry | null>;
  }>();
  private readonly cleanups: DisposeFn[] = [];
  private enabled = false;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly fetchFn?: FetchLike;
    /**
     * Turns a replacement thumbnail URL into one the page may load, or null to keep the original.
     * The TV page's `img-src` refuses the thumbnail host, so native loads it as a `data:` URL.
     */
    readonly resolveThumbnail?: (url: string, signal?: AbortSignal) => Promise<string | null>;
    readonly nowMs?: () => number;
  }) {
    this.config = deps.config;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.resolveThumbnail = deps.resolveThumbnail;
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  public initialize(): void {
    // No global hooks or background timers on initialization.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        const { enabled, replaceTitles, replaceThumbnails } = current.clearView;
        const changed = brandingSourceChanged(previous.clearView, current.clearView);
        if (changed) this.cache.clear();
        if (changed || !enabled || (!replaceTitles && !replaceThumbnails)) {
          this.cancelActiveRequests();
        }
      }),
    );
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.cancelActiveRequests();
    this.cache.clear();
  }

  public dispose(): void {
    this.disable();
  }

  public async resolveBatch(
    items: readonly OriginalCardMetadata[],
    callerSignal?: AbortSignal,
  ): Promise<readonly ResolvedCardPresentation[]> {
    const settings = this.config.get().clearView;
    if (!this.enabled || !settings.enabled || callerSignal?.aborted ||
        (!settings.replaceTitles && !settings.replaceThumbnails)) {
      return items.map(passthroughPresentation);
    }

    const results = new Array<ResolvedCardPresentation>(items.length);
    // Visit focused cards first, preserving input order and metadata for repeated video IDs.
    for (const focused of [true, false]) {
      for (const [index, item] of items.entries()) {
        if ((item.priority === 'focused') === focused) {
          results[index] = callerSignal?.aborted
            ? passthroughPresentation(item)
            : await this.resolveCard(item, callerSignal);
        }
      }
    }
    return results;
  }

  public async resolveCard(
    item: OriginalCardMetadata,
    callerSignal?: AbortSignal,
  ): Promise<ResolvedCardPresentation> {
    let settings = this.config.get().clearView;
    if (
      callerSignal?.aborted ||
      !this.enabled ||
      !settings.enabled ||
      (!settings.replaceTitles && !settings.replaceThumbnails) ||
      !isValidVideoId(item.videoId)
    ) {
      return passthroughPresentation(item);
    }

    const source = settings;
    const branding = await this.getBranding(item.videoId, callerSignal);
    settings = this.config.get().clearView;
    if (!branding || callerSignal?.aborted || !this.enabled || !settings.enabled || brandingSourceChanged(source, settings)) {
      return passthroughPresentation(item);
    }

    let nextThumb =
      settings.replaceThumbnails && branding.thumbnailTimestampSec !== null
        ? buildBrandingThumbnailUrl(
            settings.thumbnailBaseUrl,
            item.videoId,
            branding.thumbnailTimestampSec,
            item.originalThumbnailUrl,
          )
        : item.originalThumbnailUrl;
    if (nextThumb !== item.originalThumbnailUrl && this.resolveThumbnail) {
      nextThumb = (await this.resolveThumbnail(nextThumb, callerSignal)) ?? item.originalThumbnailUrl;
      const previousThumbnailBase = settings.thumbnailBaseUrl;
      settings = this.config.get().clearView;
      if (callerSignal?.aborted || !this.enabled || !settings.enabled || brandingSourceChanged(source, settings)) {
        return passthroughPresentation(item);
      }
      if (!settings.replaceThumbnails || settings.thumbnailBaseUrl !== previousThumbnailBase) {
        nextThumb = item.originalThumbnailUrl;
      }
    }

    const nextTitle =
      settings.replaceTitles && branding.replacementTitle
        ? branding.replacementTitle
        : item.originalTitle;
    return {
      videoId: item.videoId,
      title: nextTitle,
      thumbnailUrl: nextThumb,
      isTitleReplaced: nextTitle !== item.originalTitle,
      isThumbnailReplaced: nextThumb !== item.originalThumbnailUrl,
      originalTitle: item.originalTitle,
      originalThumbnailUrl: item.originalThumbnailUrl,
    };
  }

  private async getBranding(
    videoId: string,
    callerSignal?: AbortSignal,
  ): Promise<ValidatedBrandingEntry | null> {
    const now = this.nowMs();
    const cached = this.cache.get(videoId);
    if (cached && cached.expiresAtMs > now) {
      this.cache.delete(videoId);
      this.cache.set(videoId, cached);
      return cached;
    }
    if (cached) {
      this.cache.delete(videoId);
    }

    if (callerSignal?.aborted) {
      return null;
    }

    const existingFlight = this.inFlight.get(videoId);
    if (existingFlight && !existingFlight.controller.signal.aborted) {
      const existing = await existingFlight.result;
      if (!existingFlight.controller.signal.aborted || callerSignal?.aborted || !this.enabled) {
        return existing;
      }
      return this.getBranding(videoId, callerSignal);
    }

    const controller = new AbortController();
    const forwardAbort = (): void => controller.abort();
    callerSignal?.addEventListener('abort', forwardAbort, { once: true });
    const flight = { controller, result: this.fetchBranding(videoId, controller.signal, cached) };
    this.inFlight.set(videoId, flight);
    try {
      return await flight.result;
    } finally {
      callerSignal?.removeEventListener('abort', forwardAbort);
      if (this.inFlight.get(videoId) === flight) {
        this.inFlight.delete(videoId);
      }
    }
  }

  private async fetchBranding(
    videoId: string,
    signal: AbortSignal,
    cached: ValidatedBrandingEntry | undefined,
  ): Promise<ValidatedBrandingEntry | null> {
    const settings = this.config.get().clearView;
    try {
      const prefix = await videoHashPrefix(videoId);
      const { enabled, replaceTitles, replaceThumbnails } = this.config.get().clearView;
      if (signal.aborted || !enabled || (!replaceTitles && !replaceThumbnails)) {
        return null;
      }
      const url = new URL(`/api/branding/${encodeURIComponent(prefix)}`, settings.apiBaseUrl);
      const response = await this.fetchFn(url.toString(), {
        method: 'GET',
        signal,
        headers: { Accept: 'application/json', ...(cached?.etag && { 'If-None-Match': cached.etag }) },
      });
      if (signal.aborted) {
        return null;
      }

      const now = this.nowMs();
      if (response.status === 304 && cached?.etag) {
        const refreshed = { ...cached, expiresAtMs: brandingExpiry(cached, now) };
        this.putCache(videoId, refreshed);
        return refreshed;
      }
      if (response.status === 404) {
        const negative: ValidatedBrandingEntry = {
          replacementTitle: null,
          thumbnailTimestampSec: null,
          expiresAtMs: now + NEGATIVE_BRANDING_TTL_MS,
        };
        this.putCache(videoId, negative);
        return negative;
      }

      if (!response.ok) {
        return null;
      }

      const payload: unknown = await response.json();
      if (signal.aborted) {
        return null;
      }
      const parsed = parseBrandingResponse(payload, videoId, settings.minVotesThreshold, now);
      this.putCache(videoId, { ...parsed, etag: response.headers.get('etag') });
      return parsed;
    } catch {
      return null;
    }
  }

  private putCache(videoId: string, entry: ValidatedBrandingEntry): void {
    if (this.cache.has(videoId)) {
      this.cache.delete(videoId);
    } else if (this.cache.size >= MAX_BRANDING_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(videoId, entry);
  }

  private cancelActiveRequests(): void {
    for (const { controller } of this.inFlight.values()) {
      controller.abort();
    }
    this.inFlight.clear();
  }
}

function passthroughPresentation(item: OriginalCardMetadata): ResolvedCardPresentation {
  return {
    videoId: item.videoId,
    title: item.originalTitle,
    thumbnailUrl: item.originalThumbnailUrl,
    isTitleReplaced: false,
    isThumbnailReplaced: false,
    originalTitle: item.originalTitle,
    originalThumbnailUrl: item.originalThumbnailUrl,
  };
}

function firstEntry(list: unknown): Record<string, unknown> | null {
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  return isRecord(first) ? first : null;
}

/** A locked entry, or one with at least the configured net votes (official minimum: 0). */
function isTrusted(entry: Record<string, unknown>, minVotesThreshold: number): boolean {
  const votes = typeof entry['votes'] === 'number' ? entry['votes'] : 0;
  return entry['locked'] === true || votes >= minVotesThreshold;
}

/**
 * Removes DeArrow's `>` markers, which flag a word whose capitalization must be kept, as the
 * official client does before display.
 */
export function cleanTitleMarkers(title: string): string {
  return title.replace(/(^|\s)>(\S)/g, '$1$2').trim();
}

function parseBrandingResponse(
  payload: unknown,
  videoId: string,
  minVotesThreshold: number,
  nowMs: number,
): ValidatedBrandingEntry {
  const empty: ValidatedBrandingEntry = {
    replacementTitle: null,
    thumbnailTimestampSec: null,
    expiresAtMs: nowMs + NEGATIVE_BRANDING_TTL_MS,
  };
  if (!isRecord(payload)) {
    return empty;
  }

  // Hash-prefix endpoint maps `{ [videoId]: { titles: [...], thumbnails: [...] } }`;
  // direct endpoint returns `{ titles: [...], thumbnails: [...] }`.
  const targetRecord = isRecord(payload[videoId]) ? payload[videoId] : payload;
  if (!isRecord(targetRecord)) {
    return empty;
  }
  // If hash-prefix map had other video IDs but not ours, treat as negative miss.
  if (!('titles' in targetRecord) && !('thumbnails' in targetRecord)) {
    return empty;
  }

  // The server ranks submissions; like the official DeArrow client, only the top entry counts.
  // An original top entry means the community kept the creator's title or thumbnail.
  let replacementTitle: string | null = null;
  const title = firstEntry(targetRecord['titles']);
  if (title && title['original'] !== true && isTrusted(title, minVotesThreshold)) {
    const text = typeof title['title'] === 'string' ? cleanTitleMarkers(title['title']) : '';
    if (text.length > 0 && text.length <= 200) {
      replacementTitle = text;
    }
  }

  let thumbnailTimestampSec: number | null = null;
  const thumbnail = firstEntry(targetRecord['thumbnails']);
  const ts = thumbnail?.['timestamp'];
  if (
    thumbnail &&
    thumbnail['original'] !== true &&
    isTrusted(thumbnail, minVotesThreshold) &&
    typeof ts === 'number' &&
    Number.isFinite(ts) &&
    ts >= 0
  ) {
    thumbnailTimestampSec = Math.round(ts * 100) / 100;
  }

  const entry = { replacementTitle, thumbnailTimestampSec };
  return { ...entry, expiresAtMs: brandingExpiry(entry, nowMs) };
}

function brandingExpiry(entry: Pick<ValidatedBrandingEntry, 'replacementTitle' | 'thumbnailTimestampSec'>, now: number): number {
  return now + (entry.replacementTitle !== null || entry.thumbnailTimestampSec !== null
    ? BRANDING_TTL_MS : NEGATIVE_BRANDING_TTL_MS);
}

/**
 * Thumbnail service `GET /api/v1/getThumbnail`. The service accepts a
 * `redirectUrl` only under https://i.ytimg.com/ and redirects there when it
 * cannot render the frame, so the original artwork remains the fallback.
 */
function buildBrandingThumbnailUrl(
  thumbnailBaseUrl: string,
  videoId: string,
  timestampSec: number,
  originalThumbnailUrl: string,
): string {
  const url = new URL('/api/v1/getThumbnail', thumbnailBaseUrl);
  url.searchParams.set('videoID', videoId);
  url.searchParams.set('time', String(timestampSec));
  if (originalThumbnailUrl.startsWith('https://i.ytimg.com/')) {
    url.searchParams.set('redirectUrl', originalThumbnailUrl);
  }
  return url.toString();
}

function isValidVideoId(videoId: string): boolean {
  return /^[A-Za-z0-9_-]{6,32}$/.test(videoId);
}
