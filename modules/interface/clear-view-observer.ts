import { VIDEO_ID } from '../../core/validation/media-input.js';
import type {
  ClearViewModule,
  OriginalCardMetadata,
  ResolvedCardPresentation,
} from './clear-view.js';

interface StoredCardState {
  readonly videoId: string;
  readonly titleEl: HTMLElement;
  originalTitle: string;
  readonly imgEl: HTMLImageElement | null;
  readonly originalSrc: string;
  readonly bgThumbEl: HTMLElement | null;
  readonly originalBgImage: string;
  appliedTitle?: string;
  titleRestored?: boolean;
  appliedThumb?: string;
  thumbRestored?: boolean;
}

const MAX_PENDING_CARDS = 24;

const CLEAR_VIEW_ROOT_SELECTOR = 'ytlr-app, ytlr-browse-renderer, #browse-page, main';
export const CLEAR_VIEW_CARD_SELECTOR =
  'yt-lockup-view-model, ytlr-tile-renderer, a[href*="v="], [data-video-id]';
const CLEAR_VIEW_ORDERED_TITLE_SELECTORS = [
  'yt-lockup-metadata-view-model > yt-core-attributed-string',
  'ytlr-tile-metadata-renderer > div > yt-formatted-string',
  'ytlr-tile-metadata-renderer [id*="title"]',
  '[id*="title"]',
  'h3',
] as const;
/** Playlists and mixes show one video's artwork, but their title is not that video's title. */
const COLLECTION_THUMBNAIL_SELECTOR = 'yt-collection-thumbnail-view-model';
const CLEAR_VIEW_BG_THUMB_SELECTOR =
  'thumbnail image, ytlr-thumbnail-details, [style*="ytimg.com/vi"], [style*="videoID="]';

const YTIMG_VIDEO_ID_RE = /ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//;
const DEARROW_VIDEO_ID_RE = /[?&]videoID=([A-Za-z0-9_-]{11})(?:[&#]|$)/;
const CSS_URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/i;

/**
 * Bounded IntersectionObserver + MutationObserver for ClearViewModule.
 * - Never scans document.body repeatedly.
 * - Tracks original title/thumbnail per DOM node in a WeakMap so recycled cards are restored cleanly.
 */
export class ClearViewDomObserver {
  private readonly originals = new WeakMap<Element, StoredCardState>();
  private readonly modifiedElements = new Set<Element>();
  private readonly observedCards = new Map<Element, boolean>();
  private readonly pending = new Set<Element>();
  private readonly intersection: IntersectionObserver | null = null;
  private readonly mutations: MutationObserver | null = null;
  private active: { card: Element; videoId: string; controller: AbortController } | null = null;
  private processingQueue = false;
  private disposed = false;

  public constructor(
    private readonly doc: Document,
    private readonly clearView: ClearViewModule,
    private readonly rootSelector = CLEAR_VIEW_ROOT_SELECTOR,
  ) {
    if (typeof IntersectionObserver !== 'undefined') {
      this.intersection = new IntersectionObserver(
        (entries) => {
          if (this.disposed) return;
          for (const entry of entries) {
            if (!this.observedCards.has(entry.target)) continue;
            this.observedCards.set(entry.target, entry.isIntersecting);
            if (entry.isIntersecting) this.enqueueCard(entry.target);
            else this.cancelCard(entry.target);
          }
        },
        { threshold: 0.1 },
      );
    }

    const root = this.doc.querySelector(this.rootSelector) ?? this.doc.body;
    if (root && typeof MutationObserver !== 'undefined') {
      this.mutations = new MutationObserver((records) => {
        if (this.disposed) return;
        const removedElement = records.some(({ removedNodes }) => {
          for (const node of removedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) return true;
          }
          return false;
        });
        if (removedElement) this.pruneRemovedCards(root);
        for (const record of records) {
          if (record.type === 'attributes' && record.target instanceof Element) {
            if (
              record.attributeName === 'style' &&
              !record.target.matches('image, ytlr-thumbnail-details')
            ) {
              continue;
            }
            const card = record.target.closest(CLEAR_VIEW_CARD_SELECTOR);
            if (card && root.contains(card)) {
              this.observeCard(card);
              if (!this.observedCards.get(card)) continue;
              const prev = this.originals.get(card);
              const id = extractVideoIdFromElement(card);
              // Our data URL may temporarily be the only image on the card.
              if (!id) {
                this.cancelCard(card);
              } else if (!this.modifiedElements.has(card) || !prev || id !== prev.videoId) {
                this.enqueueCard(card);
              } else if (record.target === prev.imgEl || record.target === prev.bgThumbEl) {
                restoreHostReset(prev);
              }
            }
            continue;
          }
          const target = record.target instanceof Element ? record.target : record.target.parentElement;
          const card = target?.closest(CLEAR_VIEW_CARD_SELECTOR);
          if (card && this.observedCards.get(card) && root.contains(card)) {
            const stored = this.originals.get(card);
            if (!stored || stored.videoId !== extractVideoIdFromElement(card)) {
              this.enqueueCard(card);
            } else if (stored.appliedTitle && !stored.titleRestored && this.modifiedElements.has(card)
              && !card.contains(stored.titleEl)) {
              // A same-video redraw can replace the title after lookup. Reuse it once.
              const titleEl = findTitleElement(card);
              if (titleEl) {
                this.originals.set(card, {
                  ...stored, titleEl, originalTitle: titleEl.textContent ?? '', titleRestored: true,
                });
                if (titleEl.textContent !== stored.appliedTitle) titleEl.textContent = stored.appliedTitle;
              }
            }
          }
          for (const node of record.addedNodes) {
            if (node instanceof Element && root.contains(node)) {
              this.observeCandidateSubtree(node);
            }
          }
        }
      });
      this.mutations.observe(root, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'src', 'data-video-id', 'href'],
      });
      this.observeCandidateSubtree(root);
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.active?.controller.abort();
    this.intersection?.disconnect();
    this.observedCards.clear();
    this.mutations?.disconnect();
    this.pending.clear();
    this.restoreAll();
  }

  public restoreAll(): void {
    for (const el of this.modifiedElements) {
      if (!el.isConnected) continue;
      const stored = this.originals.get(el);
      if (!stored) continue;
      const ownsImage = stored.imgEl !== null && el.contains(stored.imgEl) &&
        stored.imgEl.src === stored.appliedThumb;
      const ownsBackground = stored.bgThumbEl !== null && el.contains(stored.bgThumbEl) &&
        extractCssUrl(readBackgroundImageProperty(stored.bgThumbEl)) === stored.appliedThumb;
      const visibleId = extractVideoIdFromElement(el);
      // An owned data URL can replace the only source of the card's video id.
      if (visibleId !== stored.videoId && !(visibleId === null && (ownsImage || ownsBackground))) continue;
      if (el.contains(stored.titleEl) && stored.titleEl.textContent === stored.appliedTitle) {
        stored.titleEl.textContent = stored.originalTitle;
      }
      if (ownsImage && stored.imgEl) stored.imgEl.src = stored.originalSrc;
      else if (ownsBackground && stored.bgThumbEl) {
        stored.bgThumbEl.style.backgroundImage = stored.originalBgImage;
      }
    }
    this.modifiedElements.clear();
  }

  private pruneRemovedCards(root: Element): void {
    for (const card of this.observedCards.keys()) {
      if (root.contains(card)) continue;
      this.intersection?.unobserve(card);
      this.observedCards.delete(card);
      this.cancelCard(card);
    }
    for (const card of this.modifiedElements) {
      if (!card.isConnected) this.modifiedElements.delete(card);
    }
  }

  private observeCandidateSubtree(root: Element): void {
    if (!this.intersection) return;
    if (root.matches(CLEAR_VIEW_CARD_SELECTOR)) this.observeCard(root);
    for (const card of root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR)) this.observeCard(card);
  }

  private observeCard(card: Element): void {
    if (!this.intersection || this.observedCards.has(card)) return;
    this.intersection.observe(card);
    this.observedCards.set(card, false);
  }

  private cancelCard(card: Element): void {
    this.pending.delete(card);
    if (this.active?.card === card) this.active.controller.abort();
  }

  private enqueueCard(el: Element): void {
    if (!el.isConnected || !this.observedCards.get(el)) return;
    if (this.active?.card === el && !this.active.controller.signal.aborted) {
      if (extractVideoIdFromElement(el) === this.active.videoId) return;
      this.active.controller.abort();
    }
    if (this.pending.size >= MAX_PENDING_CARDS) return;
    this.pending.add(el);
    if (this.processingQueue) return;
    this.processingQueue = true;
    queueMicrotask(() => {
      void this.drainPendingCards();
    });
  }

  private extractMetadata(el: Element): OriginalCardMetadata | null {
    const videoId = extractVideoIdFromElement(el);
    if (!videoId) {
      return null;
    }
    const titleEl = findTitleElement(el);
    if (!titleEl || !titleEl.textContent) {
      return null;
    }
    const imgEl = el.querySelector<HTMLImageElement>('img');
    const bgThumbEl = imgEl ? null : el.querySelector<HTMLElement>(CLEAR_VIEW_BG_THUMB_SELECTOR);
    const bgImage = bgThumbEl ? readBackgroundImageProperty(bgThumbEl) : '';
    const liveThumbUrl = imgEl ? imgEl.src : extractCssUrl(bgImage);

    const existing = this.originals.get(el);
    const incomingTitle = titleEl.textContent.trim();
    if (existing && existing.videoId !== videoId && (
      (existing.titleEl === titleEl && existing.appliedTitle === incomingTitle) ||
      (existing.appliedThumb === liveThumbUrl &&
        ((imgEl && existing.imgEl === imgEl) || (bgThumbEl && existing.bgThumbEl === bgThumbEl)))
    )) {
      // The host may update the identity before repopulating the recycled DOM nodes.
      return null;
    }
    const sameVideo = existing?.videoId === videoId;
    const sameTitle = sameVideo && existing.titleEl === titleEl;
    const sameThumb = sameVideo && existing.imgEl === imgEl && existing.bgThumbEl === bgThumbEl;
    const originalTitle = sameTitle ? existing.originalTitle : incomingTitle;
    const originalSrc = sameThumb ? existing.originalSrc : liveThumbUrl;
    if (!sameTitle || !sameThumb) {
      this.originals.set(el, {
        videoId, titleEl, originalTitle, imgEl, originalSrc, bgThumbEl,
        originalBgImage: sameThumb ? existing.originalBgImage : bgImage,
        ...(sameTitle && existing.appliedTitle && { appliedTitle: existing.appliedTitle, titleRestored: !!existing.titleRestored }),
        ...(sameThumb && existing.appliedThumb && {
          appliedThumb: existing.appliedThumb, thumbRestored: !!existing.thumbRestored,
        }),
      });
    }

    return {
      videoId,
      originalTitle,
      originalThumbnailUrl: originalSrc,
    };
  }

  private async drainPendingCards(): Promise<void> {
    try {
      while (!this.disposed && this.pending.size > 0) {
        // Recheck focus and identity when work starts, not when the feed first rendered.
        const focused = this.doc.activeElement?.closest?.(CLEAR_VIEW_CARD_SELECTOR);
        const el = focused && this.pending.has(focused) ? focused : this.pending.values().next().value;
        if (!el) break;
        this.pending.delete(el);
        if (!el.isConnected || !this.observedCards.get(el)) continue;
        const meta = this.extractMetadata(el);
        if (!meta) continue;
        const controller = new AbortController();
        this.active = { card: el, videoId: meta.videoId, controller };
        try {
          const resolved = await this.clearView.resolveCard(meta, controller.signal);
          if (!controller.signal.aborted && el.isConnected) this.applyCard(el, resolved);
        } catch {
          // One failed lookup must not prevent the remaining visible cards from loading.
          continue;
        } finally {
          this.active = null;
        }
      }
    } finally {
      this.processingQueue = false;
    }
  }

  private applyCard(el: Element, resolved: ResolvedCardPresentation): void {
    let stored = this.originals.get(el);
    if (!stored) return;
    // Verify the DOM card has not been recycled to a different videoId while awaiting network.
    if (stored.videoId !== resolved.videoId || extractVideoIdFromElement(el) !== resolved.videoId) {
      return;
    }
    // A tile can keep its video id while the host replaces its children during lookup.
    const thumb = stored.imgEl ?? stored.bgThumbEl;
    if (!el.contains(stored.titleEl) || (thumb && !el.contains(thumb))) {
      if (!this.extractMetadata(el)) return;
      stored = this.originals.get(el);
      if (!stored) return;
    }
    const currentTitle = stored.titleEl.textContent;
    // The player can also update the same text node while a lookup is pending.
    if (resolved.isTitleReplaced && currentTitle && currentTitle !== stored.appliedTitle) {
      stored.originalTitle = currentTitle;
    }
    const title = resolved.isTitleReplaced ? resolved.title : stored.originalTitle;
    if ((resolved.isTitleReplaced || currentTitle === stored.appliedTitle) && currentTitle !== title) {
      stored.appliedTitle = title;
      stored.titleEl.textContent = title;
      this.modifiedElements.add(el);
    }
    const url = resolved.isThumbnailReplaced ? resolved.thumbnailUrl : stored.originalSrc;
    if (!url) return;
    const current = stored.imgEl?.src ?? (stored.bgThumbEl
      ? extractCssUrl(readBackgroundImageProperty(stored.bgThumbEl)) : '');
    if (current === url || (!resolved.isThumbnailReplaced && current !== stored.appliedThumb)) return;
    stored.thumbRestored = false;
    if (stored.imgEl) {
      stored.imgEl.src = url;
      stored.appliedThumb = stored.imgEl.src;
    } else if (stored.bgThumbEl) {
      stored.bgThumbEl.style.backgroundImage = resolved.isThumbnailReplaced
        ? thumbnailCss(url) : stored.originalBgImage;
      stored.appliedThumb = extractCssUrl(readBackgroundImageProperty(stored.bgThumbEl));
    } else return;
    this.modifiedElements.add(el);
  }
}

function findTitleElement(el: Element): HTMLElement | null {
  for (const selector of CLEAR_VIEW_ORDERED_TITLE_SELECTORS) {
    const found = el.querySelector<HTMLElement>(selector);
    if (found && found.textContent) {
      return found;
    }
  }
  return null;
}

/** The title shown on the first card of `videoId` in the document, or null when it has no card. */
export function findCardTitle(doc: Document, videoId: string): string | null {
  for (const card of doc.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR)) {
    if (extractVideoIdFromElement(card) !== videoId) continue;
    const title = findCardTitleIn(card);
    if (title) return title;
  }
  return null;
}

export function findCardTitleIn(card: Element): string | null {
  return findTitleElement(card)?.textContent?.trim().slice(0, 200) || null;
}

// Reuse the downloaded thumbnail once. A second reset belongs to the host.
function restoreHostReset(card: StoredCardState): void {
  const url = card.appliedThumb;
  if (!url || card.thumbRestored || url === card.originalSrc) return;
  if (card.imgEl?.src === card.originalSrc) {
    card.imgEl.src = url;
  } else if (card.bgThumbEl && readBackgroundImageProperty(card.bgThumbEl) === card.originalBgImage) {
    card.bgThumbEl.style.backgroundImage = thumbnailCss(url);
  } else return;
  card.thumbRestored = true;
}

function thumbnailCss(url: string): string {
  return `url("${url.replace(/"/g, '%22')}")`;
}

function readBackgroundImageProperty(el: HTMLElement): string {
  if (el.style?.backgroundImage) {
    return el.style.backgroundImage;
  }
  const styleAttr = el.getAttribute('style') ?? '';
  const match = styleAttr.match(/background-image\s*:\s*([^;]+)/i);
  return match?.[1]?.trim() ?? '';
}

function extractCssUrl(bgImage: string): string {
  const match = bgImage.match(CSS_URL_RE);
  if (!match?.[2]) {
    return '';
  }
  return match[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

export function extractVideoIdFromElement(el: Element): string | null {
  if (el.querySelector(COLLECTION_THUMBNAIL_SELECTOR)) {
    return null;
  }
  const attr = el.getAttribute('data-video-id');
  if (attr && VIDEO_ID.test(attr)) {
    return attr;
  }
  const href = el.getAttribute('href');
  if (href) {
    const match = href.match(/[?&]v=([A-Za-z0-9_-]{11})(?:[&#]|$)/);
    if (match?.[1]) {
      return match[1];
    }
  }
  const img = el.querySelector<HTMLImageElement>('img');
  if (img) {
    const imgSrc = img.getAttribute('src') || img.src || '';
    const imgMatch = imgSrc.match(YTIMG_VIDEO_ID_RE) ?? imgSrc.match(DEARROW_VIDEO_ID_RE);
    if (imgMatch?.[1]) {
      return imgMatch[1];
    }
  }
  const bgThumb = el.querySelector<HTMLElement>(CLEAR_VIEW_BG_THUMB_SELECTOR);
  if (bgThumb) {
    const rawStyle = bgThumb.style?.backgroundImage || bgThumb.getAttribute('style') || '';
    const bgMatch = rawStyle.match(YTIMG_VIDEO_ID_RE) ?? rawStyle.match(DEARROW_VIDEO_ID_RE);
    if (bgMatch?.[1]) {
      return bgMatch[1];
    }
  }
  return null;
}
