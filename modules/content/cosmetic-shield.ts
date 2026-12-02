const COSMETIC_STYLE_ID = 'vireoflux-cosmetic-shield';

/**
 * Native-CSS cosmetic shield for FluxShield.
 * - Single source of truth: applies ONLY selectors provided by the Rust adblock-rust engine.
 * - Never substitutes static fallback selectors when the engine returns an empty/excepted list.
 * - Validates each selector individually so one invalid selector never breaks the stylesheet.
 */
export class CosmeticShield {
  private styleEl: HTMLStyleElement | null = null;
  private activeSelectors: readonly string[] = [];
  private lastAppliedSignature = '';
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
    this.activeSelectors = safe;
    if (this.enabled) {
      this.applyStylesheet();
    }
  }

  public getActiveSelectors(): readonly string[] {
    return this.enabled ? this.activeSelectors : [];
  }

  public dispose(): void {
    this.enabled = false;
    this.activeSelectors = [];
    this.removeStylesheet();
  }

  private applyStylesheet(): void {
    if (!this.doc?.head) {
      return;
    }
    if (this.activeSelectors.length === 0) {
      this.removeStylesheet();
      return;
    }
    const signature = this.activeSelectors.join('\n');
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
    this.styleEl.textContent = `${this.activeSelectors.join(',')}{display:none!important}`;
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
