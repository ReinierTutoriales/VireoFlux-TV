const COSMETIC_STYLE_ID = 'vireoflux-cosmetic-shield';

const DEFAULT_TV_AD_SELECTORS: readonly string[] = [
  'ytlr-ad-slot-renderer',
  'ytlr-promoted-sparkles-web-renderer',
  'ytlr-companion-slot-renderer',
  'ytlr-feed-nudge-renderer',
  '.ytp-ad-module',
  '.ytp-ad-overlay-container',
];

/**
 * Lightweight native-CSS cosmetic shield for FluxShield.
 * - Uses a single <style> element (no second rule engine, no polling timers).
 * - Sanitizes selectors and removes the stylesheet immediately when disabled or disposed.
 */
export class CosmeticShield {
  private styleEl: HTMLStyleElement | null = null;
  private activeSelectors: readonly string[] = DEFAULT_TV_AD_SELECTORS;
  private enabled = false;

  public constructor(private readonly doc: Document | null) {}

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) {
      return;
    }
    this.enabled = enabled;
    if (enabled) {
      this.applyStylesheet();
    } else {
      this.removeStylesheet();
    }
  }

  public setSelectors(selectors: readonly string[]): void {
    const safe = selectors.filter((s) => isSafeCssSelector(s));
    this.activeSelectors = safe.length > 0 ? safe : DEFAULT_TV_AD_SELECTORS;
    if (this.enabled) {
      this.applyStylesheet();
    }
  }

  public dispose(): void {
    this.enabled = false;
    this.removeStylesheet();
  }

  private applyStylesheet(): void {
    if (!this.doc?.head || this.activeSelectors.length === 0) {
      return;
    }
    if (!this.styleEl) {
      const el = this.doc.createElement('style');
      el.id = COSMETIC_STYLE_ID;
      this.doc.head.appendChild(el);
      this.styleEl = el;
    }
    this.styleEl.textContent = `${this.activeSelectors.join(',')}{display:none!important}`;
  }

  private removeStylesheet(): void {
    this.styleEl?.remove();
    this.styleEl = null;
  }
}

function isSafeCssSelector(selector: string): boolean {
  const trimmed = selector.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 256 &&
    !trimmed.includes('{') &&
    !trimmed.includes('}') &&
    !trimmed.includes('<') &&
    !trimmed.includes(';')
  );
}
