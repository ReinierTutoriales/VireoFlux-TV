import { extractVideoIdFromElement } from '../../modules/interface/clear-view-observer.js';
import { CHANNEL_ID } from '../validation/media-input.js';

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

/** Keep only the selected section's rendered IDs while its watch sequence is active. */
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
    const cards = section.querySelectorAll(TILE);
    let start = 0;
    while (start < cards.length && cards[start] !== tile) start++;
    if (start === cards.length) return;
    const seen = new Set<string>();
    for (let i = start; i < Math.min(cards.length, start + 100); i++) {
      const card = cards[i];
      if (!card || (card.closest(SECTION) ?? card.parentElement) !== section) break;
      const id = extractVideoIdFromElement(card);
      if (!id || seen.has(id)) break;
      seen.add(id);
    }
    this.ids = [...seen];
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
