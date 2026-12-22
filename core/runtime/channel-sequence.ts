import { extractVideoIdFromElement } from '../../modules/interface/clear-view-observer.js';
import { CHANNEL_ID, VIDEO_ID, isRecord } from '../validation/media-input.js';

const TILE = 'ytlr-tile-renderer, yt-lockup-view-model';
const SECTION = 'ytlr-shelf-renderer, ytlr-horizontal-list-renderer, ytlr-grid-renderer, section, [role="list"], [role="grid"]';

function isChannel(route: URL): boolean {
  const path = route.pathname.replace(/^\/tv\//, '/');
  if (/^\/@[^/]+(?:\/|$)/.test(path)) return true;
  const channel = /^\/(?:channel|browse)\/([^/]+)/.exec(path)?.[1];
  if (channel) return CHANNEL_ID.test(channel);
  if (path === '/channel') return CHANNEL_ID.test(route.searchParams.get('id') ?? '');
  return path === '/browse' && CHANNEL_ID.test(route.searchParams.get('c') ?? route.searchParams.get('browseId') ?? '');
}

const LIMIT = 100;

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

/** Video of a list item the client opens without its own playlist; null for anything else. */
function standaloneVideo(item: unknown): string | null {
  if (!isRecord(item)) return null;
  const renderer = Object.values(item)[0];
  const command = isRecord(renderer) ? renderer['onSelectCommand'] : undefined;
  const watch = isRecord(command) ? command['watchEndpoint'] : undefined;
  if (!isRecord(watch) || watch['playlistId'] !== undefined) return null;
  const id = watch['videoId'];
  return typeof id === 'string' && VIDEO_ID.test(id) ? id : null;
}

/**
 * The section's loaded items from the selected one onward, in the client's order. The client
 * renders only the cards near the focus, so its data covers the whole row while the DOM does not.
 */
function loadedIds(section: Element, tile: Element, selected: string): string[] | null {
  const data = clientData(section);
  const items = isRecord(data) ? data['items'] : undefined;
  if (!Array.isArray(items)) return null;
  const own = clientData(tile);
  let start = own === undefined ? -1 : items.findIndex((item) => isRecord(item) && Object.values(item)[0] === own);
  if (start < 0) start = items.findIndex((item) => standaloneVideo(item) === selected);
  if (start < 0 || standaloneVideo(items[start]) !== selected) return null;
  return collect(items.slice(start, start + LIMIT).map(standaloneVideo));
}

/** Rendered cards from the selected one onward, in the client's order rather than recycled DOM order. */
function renderedIds(section: Element, tile: Element): string[] {
  let cards = [...section.querySelectorAll(TILE)]
    .filter((card) => (card.closest(SECTION) ?? card.parentElement) === section);
  const index = (card: Element): number => Number(/(?:^|\s)\S+-item-(\d+)(?:\s|$)/.exec(card.className)?.[1] ?? NaN);
  const indexed = cards.every((card) => Number.isInteger(index(card)));
  if (indexed) cards.sort((a, b) => index(a) - index(b));
  const start = cards.indexOf(tile);
  if (start < 0) return [];
  cards = cards.slice(start, start + LIMIT);
  // A gap in the client's indexes is a card that is not rendered; the sequence stops before it.
  const gap = indexed ? cards.findIndex((card, i) => index(card) !== index(tile) + i) : -1;
  return collect((gap < 0 ? cards : cards.slice(0, gap)).map(extractVideoIdFromElement));
}

function collect(ids: readonly (string | null)[]): string[] {
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) break;
    seen.add(id);
  }
  return [...seen];
}

/** Keep the selected section's IDs while its watch sequence is active. */
export class ChannelSequence {
  private ids: string[] = [];
  private position = 0;
  private pendingUntil = 0;

  public clear(): void {
    this.ids = [];
    this.pendingUntil = 0;
  }

  public capture(route: URL, target: Element | null): void {
    if (!isChannel(route)) return;
    this.clear();
    const tile = target?.closest?.(TILE);
    if (!tile || tile.closest('ytlr-overlay-panel-renderer')) return;
    const section = tile.closest(SECTION) ?? tile.parentElement;
    if (!section) return;
    const selected = extractVideoIdFromElement(tile);
    if (!selected) return;
    this.ids = loadedIds(section, tile, selected) ?? renderedIds(section, tile);
    this.position = 0;
    this.pendingUntil = Date.now() + 15000;
  }

  public follow(route: URL, videoId: string | null): void {
    if (!this.ids.length) return;
    if (!videoId || route.searchParams.has('list') || route.searchParams.has('playlistId') || this.ids[this.position] !== videoId ||
        (this.pendingUntil && Date.now() > this.pendingUntil)) {
      this.ids = [];
    }
    this.pendingUntil = 0;
  }

  public finish(videoId: string, open: (id: string) => boolean): boolean {
    if (this.pendingUntil || this.ids[this.position] !== videoId) return false;
    const next = this.ids[++this.position];
    if (!next || !open(next)) this.ids = [];
    return true;
  }
}
