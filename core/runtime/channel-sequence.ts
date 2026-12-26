import { extractVideoIdFromElement, findCardTitleIn } from '../../modules/interface/clear-view-observer.js';
import { CHANNEL_ID, VIDEO_ID, isRecord } from '../validation/media-input.js';

const TILE = 'ytlr-tile-renderer, yt-lockup-view-model';
/** The page of the TV client that holds the channel's sections. */
const PAGE = 'ytlr-browse-renderer, #browse-page';
const SECTION = 'ytlr-shelf-renderer, ytlr-horizontal-list-renderer, ytlr-grid-renderer, section, [role="list"], [role="grid"]';

function isChannel(route: URL): boolean {
  const path = route.pathname.replace(/^\/tv\//, '/');
  if (/^\/@[^/]+(?:\/|$)/.test(path)) return true;
  const channel = /^\/(?:channel|browse)\/([^/]+)/.exec(path)?.[1];
  if (channel) return CHANNEL_ID.test(channel);
  if (path === '/channel') return CHANNEL_ID.test(route.searchParams.get('id') ?? '');
  return path === '/browse' && CHANNEL_ID.test(route.searchParams.get('c') ?? route.searchParams.get('browseId') ?? '');
}

/** Videos kept of one channel page. */
const LIMIT = 500;
/** Values read of the page's data in one pass; a channel page holds far fewer. */
const MAX_NODES = 60_000;
/** A route change this long after the action that caused it no longer belongs to it. */
const PENDING_MS = 15_000;
/** Autoplay after a playlist ends starts within the client's countdown. */
const LIST_END_MS = 60_000;
/** An Enter on the player's controls changes the video at once. */
const CONTROL_MS = 5_000;

export interface SequenceVideo {
  readonly videoId: string;
  readonly title?: string;
}

/** Renderer data the TV client keeps on its own list and tile elements (`__instance.props.data`). */
function clientData(element: Element): unknown {
  try {
    const instance = (element as { __instance?: unknown }).__instance;
    const props = isRecord(instance) ? instance['props'] : undefined;
    return isRecord(props) ? props['data'] : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown, ...path: readonly string[]): Record<string, unknown> | undefined {
  let current = value;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  return isRecord(current) ? current : undefined;
}

function plainText(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const runs = value['runs'];
  const text = value['simpleText'] ?? value['content'] ??
    (Array.isArray(runs) ? runs.map((run) => (isRecord(run) ? run['text'] : '')).join('') : undefined);
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, 200) : undefined;
}

/** The video a card's renderer opens; null for Shorts, collections, premieres not yet out and the rest. */
function cardVideo(renderer: unknown): SequenceVideo | null {
  const watch = record(renderer, 'onSelectCommand', 'watchEndpoint') ??
    record(renderer, 'rendererContext', 'commandContext', 'onTap', 'innertubeCommand', 'watchEndpoint');
  const videoId = watch?.['videoId'];
  if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId)) return null;
  const overlays = record(renderer, 'header', 'tileHeaderRenderer')?.['thumbnailOverlays'];
  if (Array.isArray(overlays) && overlays.some((overlay) =>
    record(overlay, 'thumbnailOverlayTimeStatusRenderer')?.['style'] === 'UPCOMING')) return null;
  const title = plainText(record(renderer, 'metadata', 'tileMetadataRenderer', 'title')) ??
    plainText(record(renderer, 'metadata', 'lockupMetadataViewModel', 'title'));
  return { videoId, ...(title ? { title } : {}) };
}

/** Every video card inside `data`, in the page's order. */
function pageVideos(data: unknown): SequenceVideo[] {
  const found = new Map<string, SequenceVideo>();
  const stack: unknown[] = [data];
  for (let nodes = 0; stack.length > 0 && nodes < MAX_NODES && found.size < LIMIT; nodes += 1) {
    const value = stack.pop();
    if (typeof value !== 'object' || value === null) continue;
    const video = cardVideo(value);
    if (video) {
      if (!found.has(video.videoId)) found.set(video.videoId, video);
      continue;
    }
    const children: unknown[] = Array.isArray(value) ? value : Object.values(value);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }
  return [...found.values()];
}

/**
 * The section's loaded items, in the client's order, and the selected one's place. The client
 * renders only the cards near the focus, so its data covers the whole row while the DOM does not.
 */
function loadedRow(section: Element, tile: Element, selected: string | null): RowOfVideos | null {
  const items = record(clientData(section))?.['items'];
  if (!Array.isArray(items)) return null;
  const renderer = (item: unknown): unknown => (isRecord(item) ? Object.values(item)[0] : undefined);
  const own = clientData(tile);
  let start = own === undefined ? -1 : items.findIndex((item) => renderer(item) === own);
  if (start < 0 && selected) start = items.findIndex((item) => cardVideo(renderer(item))?.videoId === selected);
  const first = cardVideo(renderer(items[start]));
  if (!first || (selected && first.videoId !== selected)) return null;
  const videos = (part: unknown[]): SequenceVideo[] =>
    part.map((item) => cardVideo(renderer(item))).filter((video) => video !== null);
  return { onward: videos(items.slice(start)), before: videos(items.slice(0, start)) };
}

interface RowOfVideos {
  readonly onward: readonly SequenceVideo[];
  readonly before: readonly SequenceVideo[];
}

function renderedVideo(card: Element): SequenceVideo | null {
  const videoId = extractVideoIdFromElement(card);
  const title = videoId ? findCardTitleIn(card) : null;
  return videoId ? { videoId, ...(title ? { title } : {}) } : null;
}

/** Rendered cards from the selected one onward, in the client's order rather than recycled DOM order. */
function renderedRow(section: Element, tile: Element): RowOfVideos {
  let cards = [...section.querySelectorAll(TILE)]
    .filter((card) => (card.closest(SECTION) ?? card.parentElement) === section);
  const index = (card: Element): number => Number(/(?:^|\s)\S+-item-(\d+)(?:\s|$)/.exec(card.className)?.[1] ?? NaN);
  const indexed = cards.every((card) => Number.isInteger(index(card)));
  if (indexed) cards.sort((a, b) => index(a) - index(b));
  const start = cards.indexOf(tile);
  if (start < 0) return { onward: [], before: [] };
  cards = cards.slice(start);
  // A gap in the client's indexes is a card that is not rendered; the row stops before it.
  const gap = indexed ? cards.findIndex((card, i) => index(card) !== index(tile) + i) : -1;
  const videos = (gap < 0 ? cards : cards.slice(0, gap)).map(renderedVideo);
  return { onward: videos.filter((video) => video !== null), before: [] };
}

/** The nearest ancestor that also holds another section, when the page element is not recognized. */
function nearestWithSiblings(section: Element): Element | null {
  for (let node = section.parentElement; node && node.tagName !== 'BODY'; node = node.parentElement) {
    if ([...node.querySelectorAll(SECTION)].some((other) => !other.contains(section) && !section.contains(other))) return node;
  }
  return null;
}

/**
 * What the rest of the channel page offers, as data to read later: the page's own data when an
 * element above the section keeps it, otherwise the data of each section the client has rendered.
 */
function pageSources(section: Element): unknown[] {
  const page = section.closest(PAGE) ?? nearestWithSiblings(section);
  if (!page) return [];
  for (let node: Element | null = page; node && node !== section;) {
    const data = clientData(node);
    if (record(data)) return [data];
    node = [...node.children].find((child) => child.contains(section)) ?? null;
  }
  return [...page.querySelectorAll(SECTION)].map(clientData).filter((data) => data !== undefined);
}

/**
 * Keeps playback inside the channel a video was chosen from: the selected row from that card on,
 * then the rest of the channel page. It holds only what the client had already loaded, asks the
 * network for nothing, and ends when the viewer picks something else or everything has played.
 */
export class ChannelSequence {
  private videos: SequenceVideo[] = [];
  private position = 0;
  private readonly played = new Set<string>();
  /** Page data not read yet: most sequences never leave their row. */
  private sources: unknown[] = [];
  private pendingUntil = 0;
  /** The video this sequence asked for, until the route shows it. */
  private awaited: { readonly videoId: string; readonly from: string; readonly until: number } | null = null;
  /** A video outside the channel that plays between two of its videos. */
  private aside: string | null = null;
  /** The client's own playlist the selected card opened; the client drives it. */
  private list: string | null = null;
  private listEndedAt = 0;
  private controlAt = 0;

  public clear(): void {
    this.videos = [];
    this.sources = [];
    this.played.clear();
    this.pendingUntil = 0;
    this.awaited = null;
    this.aside = null;
    this.list = null;
    this.listEndedAt = 0;
    this.controlAt = 0;
  }

  /** The viewer pressed OK or clicked on `target`. */
  public capture(route: URL, target: Element | null): void {
    const tile = target?.closest?.(TILE);
    if (!isChannel(route)) {
      this.controlAt = tile ? 0 : Date.now();
      return;
    }
    this.clear();
    if (!tile || tile.closest('ytlr-overlay-panel-renderer')) return;
    const section = tile.closest(SECTION) ?? tile.parentElement;
    if (!section) return;
    const row = loadedRow(section, tile, extractVideoIdFromElement(tile)) ?? renderedRow(section, tile);
    if (!row.onward.length) return;
    this.videos = unique([...row.onward]);
    this.sources = [...pageSources(section), row.before.map(asCard)];
    this.pendingUntil = Date.now() + PENDING_MS;
  }

  /** A playlist opened: only the one the selected card belongs to keeps the channel. */
  public notePlaylist(playlistId: string): void {
    if (!this.pendingUntil && playlistId !== this.list) this.clear();
  }

  /** FluxQueue plays this video first; the channel goes on after it. */
  public noteQueued(videoId: string): void {
    if (this.videos.length) this.aside = videoId;
  }

  /**
   * Follows the video on screen. Returns true when the client left the channel on its own, after
   * the channel's playlist ran out: the caller then opens {@link next}.
   */
  public follow(route: URL, videoId: string | null): boolean {
    if (!this.videos.length) return false;
    const now = Date.now();
    const pending = this.pendingUntil;
    this.pendingUntil = 0;
    if (!videoId || (pending && now > pending)) {
      this.clear();
      return false;
    }
    const awaited = this.awaited;
    if (awaited) {
      // The route still shows the video that ended until the client opens the next one.
      if (videoId === awaited.from && now <= awaited.until) return false;
      this.awaited = null;
    }
    if (videoId === this.aside) return false;
    const list = route.searchParams.get('list') ?? route.searchParams.get('playlistId');
    const at = this.videos.findIndex((video) => video.videoId === videoId);
    if (pending) {
      if (at !== 0) {
        this.clear();
        return false;
      }
      this.list = list;
    }
    // Called for every media event: only a change of video says anything about the viewer.
    if (!pending && list === null && this.list === null && this.aside === null && at === this.position) return false;
    if (list !== null && list === this.list) {
      if (this.listEndedAt && !this.played.has(videoId)) this.listEndedAt = 0;
      this.played.add(videoId);
      if (at >= 0) this.position = at;
      return false;
    }
    const listEnded = this.listEndedAt > 0 && now - this.listEndedAt <= LIST_END_MS;
    const control = this.controlAt > 0 && now - this.controlAt <= CONTROL_MS;
    this.listEndedAt = 0;
    this.controlAt = 0;
    if (listEnded && !control) {
      this.list = null;
      this.aside = videoId;
      return true;
    }
    if (at >= 0 && list === null) {
      this.list = null;
      this.aside = null;
      this.position = at;
      this.played.add(videoId);
    } else if (control && list === null) {
      // The player's own controls, for example its next button. The channel goes on afterwards.
      this.aside = videoId;
    } else {
      this.clear();
    }
    return false;
  }

  /** Remote input: a playlist that ended no longer explains the next video. */
  public noteInput(): void {
    this.listEndedAt = 0;
  }

  /** The next videos of the channel, without the ones already played in this sequence. */
  public upcoming(count: number): SequenceVideo[] {
    if (!this.videos.length || this.pendingUntil || (this.list !== null && this.aside === null)) return [];
    const found: SequenceVideo[] = [];
    for (let index = this.position + 1; found.length < count; index += 1) {
      if (index >= this.videos.length && !this.readPage()) break;
      const video = this.videos[index];
      if (video && !this.played.has(video.videoId) && video.videoId !== this.aside) found.push(video);
    }
    return found;
  }

  /** Opens the next video of the channel. A refused or missing one ends the sequence. */
  public next(from: string, open: (video: SequenceVideo) => boolean): boolean {
    if (this.aside !== null) {
      this.list = null;
      this.played.add(this.aside);
    }
    const [video] = this.upcoming(1);
    if (!video) {
      this.clear();
      return false;
    }
    this.aside = null;
    this.position = this.videos.indexOf(video);
    this.played.add(video.videoId);
    this.awaited = { videoId: video.videoId, from, until: Date.now() + PENDING_MS };
    if (open(video)) return true;
    this.clear();
    return false;
  }

  /** `videoId` ended. False leaves what follows to the client; true means the channel decided. */
  public finish(videoId: string, open: (video: SequenceVideo) => boolean): boolean {
    if (!this.videos.length || this.pendingUntil) return false;
    if (videoId !== this.aside) {
      if (this.list !== null) {
        this.listEndedAt = Date.now();
        return false;
      }
      if (this.videos[this.position]?.videoId !== videoId) return false;
    }
    this.next(videoId, open);
    return true;
  }

  /** Adds the rest of the page once; false when nothing new was there. */
  private readPage(): boolean {
    const before = this.videos.length;
    if (!this.sources.length || before >= LIMIT) return false;
    const rest = this.sources.flatMap(pageVideos);
    this.sources = [];
    this.videos = unique([...this.videos, ...rest]);
    return this.videos.length > before;
  }
}

function unique(videos: readonly SequenceVideo[]): SequenceVideo[] {
  const byId = new Map<string, SequenceVideo>();
  for (const video of videos) {
    if (byId.size >= LIMIT) break;
    if (!byId.has(video.videoId)) byId.set(video.videoId, video);
  }
  return [...byId.values()];
}

/** A video in the shape {@link pageVideos} reads. */
function asCard({ videoId, title }: SequenceVideo): unknown {
  return {
    onSelectCommand: { watchEndpoint: { videoId } },
    ...(title ? { metadata: { tileMetadataRenderer: { title: { simpleText: title } } } } : {}),
  };
}
