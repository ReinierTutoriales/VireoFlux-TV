import type {
  ClearViewModule,
  OriginalCardMetadata,
} from './clear-view.js';

interface StoredCardState {
  readonly videoId: string;
  readonly titleEl: HTMLElement;
  readonly originalTitle: string;
  readonly imgEl: HTMLImageElement | null;
  readonly originalSrc: string;
}

const MAX_PENDING_CARDS = 24;

/**
 * Bounded IntersectionObserver + MutationObserver for ClearViewModule.
 * - Never scans document.body repeatedly.
 * - Tracks original title/thumbnail per DOM node in a WeakMap so recycled cards are restored cleanly.
 */
export class ClearViewDomObserver {
  private readonly originals = new WeakMap<Element, StoredCardState>();
  private readonly modifiedElements = new Set<Element>();
  private readonly pending = new Map<Element, OriginalCardMetadata>();
  private readonly intersection: IntersectionObserver | null = null;
  private readonly mutations: MutationObserver | null = null;
  private batchScheduled = false;
  private disposed = false;

  public constructor(
    private readonly doc: Document,
    private readonly clearView: ClearViewModule,
    private readonly rootSelector = 'ytlr-browse-renderer, #browse-page, main',
  ) {
    if (typeof IntersectionObserver !== 'undefined') {
      this.intersection = new IntersectionObserver(
        (entries) => {
          if (this.disposed) return;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.enqueueCard(entry.target);
            }
          }
        },
        { threshold: 0.1 },
      );
    }

    const root = this.doc.querySelector(this.rootSelector) ?? this.doc.body;
    if (root && typeof MutationObserver !== 'undefined') {
      this.mutations = new MutationObserver((records) => {
        if (this.disposed) return;
        for (const record of records) {
          if (record.removedNodes.length > 0) {
            this.pruneDisconnected();
          }
          for (const node of record.addedNodes) {
            if (node instanceof Element) {
              this.observeCandidateSubtree(node);
            }
          }
        }
      });
      this.mutations.observe(root, { childList: true, subtree: true });
      this.observeCandidateSubtree(root);
    }
  }

  public getTrackedCount(): number {
    return this.modifiedElements.size;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.intersection?.disconnect();
    this.mutations?.disconnect();
    this.pending.clear();
    this.restoreAll();
  }

  public restoreAll(): void {
    for (const el of this.modifiedElements) {
      if (!el.isConnected) continue;
      const stored = this.originals.get(el);
      if (!stored) continue;
      if (extractVideoIdFromElement(el) === stored.videoId) {
        stored.titleEl.textContent = stored.originalTitle;
        if (stored.imgEl && stored.originalSrc) {
          stored.imgEl.src = stored.originalSrc;
        }
      }
    }
    this.modifiedElements.clear();
  }

  private pruneDisconnected(): void {
    for (const el of this.modifiedElements) {
      if (!el.isConnected) {
        this.modifiedElements.delete(el);
      }
    }
  }

  private observeCandidateSubtree(root: Element): void {
    const cards = root.querySelectorAll('a[href*="v="], [data-video-id]');
    for (const card of cards) {
      this.intersection?.observe(card);
    }
  }

  private enqueueCard(el: Element): void {
    if (this.pending.size >= MAX_PENDING_CARDS) {
      return;
    }
    const meta = this.extractMetadata(el);
    if (!meta) {
      return;
    }
    this.pending.set(el, meta);
    if (!this.batchScheduled) {
      this.batchScheduled = true;
      queueMicrotask(() => {
        this.batchScheduled = false;
        void this.flushBatch();
      });
    }
  }

  private extractMetadata(el: Element): OriginalCardMetadata | null {
    const videoId = extractVideoIdFromElement(el);
    if (!videoId) {
      return null;
    }
    const titleEl = el.querySelector<HTMLElement>('[id*="title"], h3, span');
    if (!titleEl || !titleEl.textContent) {
      return null;
    }
    const imgEl = el.querySelector<HTMLImageElement>('img');
    const existing = this.originals.get(el);
    const originalTitle =
      existing && existing.videoId === videoId ? existing.originalTitle : titleEl.textContent.trim();
    const originalSrc =
      existing && existing.videoId === videoId ? existing.originalSrc : imgEl?.src ?? '';

    if (!existing || existing.videoId !== videoId) {
      this.originals.set(el, {
        videoId,
        titleEl,
        originalTitle,
        imgEl,
        originalSrc,
      });
    }

    const isFocused = el === this.doc.activeElement || el.contains(this.doc.activeElement);
    return {
      videoId,
      originalTitle,
      originalThumbnailUrl: originalSrc,
      priority: isFocused ? 'focused' : 'visible',
    };
  }

  private async flushBatch(): Promise<void> {
    if (this.disposed || this.pending.size === 0) {
      return;
    }
    const entries = Array.from(this.pending.entries());
    this.pending.clear();

    const results = await this.clearView.resolveBatch(entries.map(([, meta]) => meta));
    if (this.disposed) {
      return;
    }

    entries.forEach(([el], index) => {
      const resolved = results[index];
      const stored = this.originals.get(el);
      if (!resolved || !stored) return;
      // Verify the DOM card has not been recycled to a different videoId while awaiting network.
      if (extractVideoIdFromElement(el) !== resolved.videoId) {
        return;
      }
      if (stored.titleEl.textContent !== resolved.title) {
        stored.titleEl.textContent = resolved.title;
        this.modifiedElements.add(el);
      }
      if (stored.imgEl && resolved.thumbnailUrl && stored.imgEl.src !== resolved.thumbnailUrl) {
        stored.imgEl.src = resolved.thumbnailUrl;
        this.modifiedElements.add(el);
      }
    });
  }
}

function extractVideoIdFromElement(el: Element): string | null {
  const attr = el.getAttribute('data-video-id');
  if (attr && /^[A-Za-z0-9_-]{11}$/.test(attr)) {
    return attr;
  }
  const href = el.getAttribute('href');
  if (href) {
    const match = href.match(/[?&]v=([A-Za-z0-9_-]{11})/);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}
