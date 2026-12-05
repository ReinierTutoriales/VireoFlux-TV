/**
 * A replaceable stylesheet that applies under the TV document's Content Security Policy.
 *
 * The authorized TV document sends `style-src 'self' 'nonce-…'`, so a `<style>` element inserted
 * by script is parsed but never applied. A constructed `CSSStyleSheet` adopted by the document is
 * not an inline style and applies without weakening that policy (verified on the live TV document,
 * client 7.20261202, 2026-12-05). Engines or test documents without constructable stylesheets use
 * an id-tagged `<style>` element instead.
 */
export interface DocumentStylesheet {
  replace(css: string): void;
  remove(): void;
}

interface AdoptingDocument extends Document {
  adoptedStyleSheets: CSSStyleSheet[];
}

export function createDocumentStylesheet(doc: Document, id: string): DocumentStylesheet | null {
  const SheetCtor = (doc.defaultView as (Window & { CSSStyleSheet?: typeof CSSStyleSheet }) | null)
    ?.CSSStyleSheet;
  if (typeof SheetCtor === 'function' && Array.isArray((doc as Partial<AdoptingDocument>).adoptedStyleSheets)) {
    const adopting = doc as AdoptingDocument;
    const sheet = new SheetCtor();
    adopting.adoptedStyleSheets = [...adopting.adoptedStyleSheets, sheet];
    return {
      replace: (css) => sheet.replaceSync(css),
      remove: () => {
        adopting.adoptedStyleSheets = adopting.adoptedStyleSheets.filter((s) => s !== sheet);
      },
    };
  }
  if (!doc.head) {
    return null;
  }
  const existing = typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
  let el: HTMLStyleElement;
  if (existing && existing.tagName === 'STYLE') {
    el = existing as HTMLStyleElement;
  } else {
    el = doc.createElement('style');
    el.id = id;
    doc.head.appendChild(el);
  }
  return {
    replace: (css) => {
      el.textContent = css;
    },
    remove: () => el.remove(),
  };
}
