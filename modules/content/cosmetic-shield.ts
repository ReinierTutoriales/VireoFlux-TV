const COSMETIC_STYLE_ID = 'vireoflux-cosmetic-shield';
const MAX_SEEN_TOKENS = 2048;
const MAX_BATCH_TOKENS = 128;

export type GenericSelectorResolver = (
  classes: string,
  ids: string,
) => Promise<readonly string[]>;

/**
 * Native-CSS cosmetic shield for FluxShield.
 * - Single source of truth: applies ONLY selectors provided by the Rust adblock-rust engine
 *   (both domain-specific `url_cosmetic_resources` and dynamic `hidden_class_id_selectors`).
 * - Never substitutes static fallback selectors when the engine returns an empty/excepted list.
 * - Bounded DOM token observer with microtask coalescing, zero idle timers, and immediate
 *   invalidation when disabled or when `(url, generation)` changes.
 */
export class CosmeticShield {
  private styleEl: HTMLStyleElement | null = null;
  private baseSelectors: readonly string[] = [];
  private genericSelectors: string[] = [];
  private lastAppliedSignature = '';
  private enabled = false;

  private observer: MutationObserver | null = null;
  private genericResolver: GenericSelectorResolver | null = null;
  private readonly seenClasses = new Set<string>();
  private readonly seenIds = new Set<string>();
  private readonly pendingClasses = new Set<string>();
  private readonly pendingIds = new Set<string>();
  private flushScheduled = false;
  private tokenEpoch = 0;

  public constructor(private readonly doc: Document | null) {}

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setGenericResolver(resolver: GenericSelectorResolver | null): void {
    this.genericResolver = resolver;
    if (this.enabled && resolver) {
      this.startObserving();
    } else if (!resolver) {
      this.stopObserving();
    }
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) {
      return;
    }
    this.enabled = enabled;
    if (enabled) {
      this.applyStylesheet();
      if (this.genericResolver) {
        this.startObserving();
      }
    } else {
      this.stopObserving();
      this.removeStylesheet();
    }
  }

  public setSelectors(selectors: readonly string[]): void {
    this.baseSelectors = selectors.filter((s) => isSafeCssSelector(s));
    if (this.enabled) {
      this.applyStylesheet();
    }
  }

  public resetDynamicState(): void {
    this.tokenEpoch += 1;
    this.genericSelectors = [];
    this.seenClasses.clear();
    this.seenIds.clear();
    this.pendingClasses.clear();
    this.pendingIds.clear();
    if (this.enabled) {
      this.applyStylesheet();
      if (this.genericResolver && this.doc?.documentElement) {
        this.scanSubtree(this.doc.documentElement);
      }
    }
  }

  public appendGenericSelectors(selectors: readonly string[]): void {
    const existing = new Set(this.genericSelectors);
    let changed = false;
    for (const sel of selectors) {
      if (isSafeCssSelector(sel) && !existing.has(sel) && this.genericSelectors.length < 256) {
        existing.add(sel);
        this.genericSelectors.push(sel);
        changed = true;
      }
    }
    if (changed && this.enabled) {
      this.applyStylesheet();
    }
  }

  public getActiveSelectors(): readonly string[] {
    if (!this.enabled) {
      return [];
    }
    if (this.genericSelectors.length === 0) {
      return this.baseSelectors;
    }
    return Array.from(new Set([...this.baseSelectors, ...this.genericSelectors]));
  }

  public dispose(): void {
    this.enabled = false;
    this.genericResolver = null;
    this.stopObserving();
    this.baseSelectors = [];
    this.genericSelectors = [];
    this.seenClasses.clear();
    this.seenIds.clear();
    this.removeStylesheet();
  }

  private startObserving(): void {
    if (
      this.observer ||
      !this.doc?.documentElement ||
      typeof MutationObserver === 'undefined'
    ) {
      return;
    }
    this.observer = new MutationObserver((records) => {
      if (!this.enabled || !this.genericResolver) {
        return;
      }
      for (const rec of records) {
        if (rec.type === 'childList') {
          for (let i = 0; i < rec.addedNodes.length; i += 1) {
            const node = rec.addedNodes[i];
            if (node && node.nodeType === 1) {
              this.scanSubtree(node as Element);
            }
          }
        } else if (rec.type === 'attributes' && rec.target && rec.target.nodeType === 1) {
          this.collectElementTokens(rec.target as Element);
        }
      }
    });
    this.observer.observe(this.doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'id'],
    });
    this.scanSubtree(this.doc.documentElement);
  }

  private stopObserving(): void {
    this.tokenEpoch += 1;
    this.observer?.disconnect();
    this.observer = null;
    this.pendingClasses.clear();
    this.pendingIds.clear();
    this.flushScheduled = false;
  }

  private scanSubtree(root: Element): void {
    this.collectElementTokens(root);
    if (typeof root.querySelectorAll !== 'function') {
      return;
    }
    const descendants = root.querySelectorAll('[class],[id]');
    const limit = Math.min(descendants.length, 512);
    for (let i = 0; i < limit; i += 1) {
      const el = descendants.item(i);
      if (el) {
        this.collectElementTokens(el);
      }
    }
  }

  private collectElementTokens(el: Element): void {
    let queued = false;
    const rawId = typeof el.id === 'string' ? el.id.trim() : '';
    if (
      rawId.length > 0 &&
      rawId.length <= 128 &&
      !/\s/.test(rawId) &&
      !rawId.startsWith('vireoflux-') &&
      !this.seenIds.has(rawId) &&
      this.seenIds.size < MAX_SEEN_TOKENS
    ) {
      this.seenIds.add(rawId);
      this.pendingIds.add(rawId);
      queued = true;
    }

    const rawClass = typeof el.className === 'string' ? el.className : '';
    if (rawClass.length > 0) {
      for (const cls of rawClass.split(/\s+/)) {
        if (
          cls.length > 0 &&
          cls.length <= 128 &&
          !cls.startsWith('vireoflux-') &&
          !this.seenClasses.has(cls) &&
          this.seenClasses.size < MAX_SEEN_TOKENS
        ) {
          this.seenClasses.add(cls);
          this.pendingClasses.add(cls);
          queued = true;
        }
      }
    }

    if (queued && !this.flushScheduled) {
      this.flushScheduled = true;
      const epoch = this.tokenEpoch;
      queueMicrotask(() => {
        this.flushScheduled = false;
        void this.flushPendingTokens(epoch);
      });
    }
  }

  private async flushPendingTokens(epoch: number): Promise<void> {
    if (!this.enabled || !this.genericResolver || epoch !== this.tokenEpoch) {
      return;
    }
    if (this.pendingClasses.size === 0 && this.pendingIds.size === 0) {
      return;
    }
    const classesBatch = Array.from(this.pendingClasses).slice(0, MAX_BATCH_TOKENS);
    const idsBatch = Array.from(this.pendingIds).slice(0, MAX_BATCH_TOKENS);
    for (const c of classesBatch) this.pendingClasses.delete(c);
    for (const id of idsBatch) this.pendingIds.delete(id);

    const matched = await this.genericResolver(classesBatch.join(' '), idsBatch.join(' '));
    if (!this.enabled || epoch !== this.tokenEpoch) {
      return;
    }
    if (matched.length > 0) {
      this.appendGenericSelectors(matched);
    }
    if (
      (this.pendingClasses.size > 0 || this.pendingIds.size > 0) &&
      !this.flushScheduled
    ) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flushScheduled = false;
        void this.flushPendingTokens(epoch);
      });
    }
  }

  private applyStylesheet(): void {
    if (!this.doc?.head) {
      return;
    }
    const combined = this.getActiveSelectors();
    if (combined.length === 0) {
      this.removeStylesheet();
      return;
    }
    const signature = combined.join('\n');
    if (signature === this.lastAppliedSignature && this.styleEl) {
      return;
    }
    if (!this.styleEl) {
      const existing = this.doc.getElementById(COSMETIC_STYLE_ID);
      if (existing && existing.tagName === 'STYLE') {
        this.styleEl = existing as HTMLStyleElement;
      } else {
        const el = this.doc.createElement('style');
        el.id = COSMETIC_STYLE_ID;
        this.doc.head.appendChild(el);
        this.styleEl = el;
      }
    }
    this.styleEl.textContent = `${combined.join(',')}{display:none!important}`;
    this.lastAppliedSignature = signature;
  }

  private removeStylesheet(): void {
    this.styleEl?.remove();
    this.styleEl = null;
    this.lastAppliedSignature = '';
  }
}

function isSafeCssSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 256 ||
    trimmed.includes('{') ||
    trimmed.includes('}') ||
    trimmed.includes('<') ||
    trimmed.includes(';') ||
    trimmed.includes('\n') ||
    trimmed.includes('\r')
  ) {
    return false;
  }
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    try {
      return CSS.supports(`selector(${trimmed})`);
    } catch {
      return false;
    }
  }
  return true;
}
