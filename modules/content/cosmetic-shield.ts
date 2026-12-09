import { createDocumentStylesheet, type DocumentStylesheet } from '../../core/runtime/document-stylesheet.js';

const COSMETIC_STYLE_ID = 'vireoflux-cosmetic-shield';

/**
 * Native-CSS cosmetic shield for FluxShield.
 * - Single source of truth: applies only the page selectors the Rust engine returns
 *   (`url_cosmetic_resources`); an empty or excepted list hides nothing.
 * - One stylesheet, rewritten only when the selector list changes; no observer or timer.
 */
export class CosmeticShield {
  private sheet: DocumentStylesheet | null = null;
  private selectors: readonly string[] = [];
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
    this.selectors = [...new Set(selectors.filter((s) => isSafeCssSelector(s)))];
    if (this.enabled) {
      this.applyStylesheet();
    }
  }

  public getActiveSelectors(): readonly string[] {
    return this.enabled ? this.selectors : [];
  }

  public dispose(): void {
    this.enabled = false;
    this.selectors = [];
    this.removeStylesheet();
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
    if (signature === this.lastAppliedSignature && this.sheet) {
      return;
    }
    this.sheet ??= createDocumentStylesheet(this.doc, COSMETIC_STYLE_ID);
    if (!this.sheet) {
      return;
    }
    this.sheet.replace(`${combined.join(',')}{display:none!important}`);
    this.lastAppliedSignature = signature;
  }

  private removeStylesheet(): void {
    this.sheet?.remove();
    this.sheet = null;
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
