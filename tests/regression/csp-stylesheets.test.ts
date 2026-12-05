import { describe, expect, it } from 'vitest';
import { createDocumentStylesheet } from '../../core/runtime/document-stylesheet.js';

// Regression: the authorized TV document sends `style-src 'self' 'nonce-…'`, so a script-inserted
// <style> element never applies there. Styles must use an adopted constructed stylesheet.
class FakeSheet {
  public css = '';
  public replaceSync(css: string): void {
    this.css = css;
  }
}

describe('document stylesheets under strict style-src', () => {
  it('adopts a constructed stylesheet and never inserts a <style> element when supported', () => {
    let created = 0;
    const doc = {
      adoptedStyleSheets: [] as unknown[],
      defaultView: { CSSStyleSheet: FakeSheet },
      head: { appendChild: () => undefined },
      createElement: () => {
        created += 1;
        return {};
      },
    };
    const existing = {};
    doc.adoptedStyleSheets.push(existing);
    const sheet = createDocumentStylesheet(doc as unknown as Document, 'vf-test');
    expect(sheet).not.toBeNull();
    sheet?.replace('a{color:red}');
    expect(created).toBe(0);
    expect(doc.adoptedStyleSheets).toHaveLength(2);
    expect((doc.adoptedStyleSheets[1] as FakeSheet).css).toBe('a{color:red}');
    sheet?.remove();
    expect(doc.adoptedStyleSheets).toEqual([existing]);
  });

  it('falls back to one id-tagged <style> element on engines without constructable stylesheets', () => {
    const appended: Array<{ id: string; textContent: string; removed: boolean; tagName: string }> = [];
    const doc = {
      defaultView: {},
      head: { appendChild: (el: (typeof appended)[number]) => appended.push(el) },
      getElementById: (id: string) => appended.find((el) => el.id === id && !el.removed) ?? null,
      createElement: () => {
        const el = { id: '', textContent: '', removed: false, tagName: 'STYLE', remove: () => undefined };
        el.remove = () => {
          el.removed = true;
        };
        return el;
      },
    };
    const first = createDocumentStylesheet(doc as unknown as Document, 'vf-test');
    first?.replace('b{color:blue}');
    const second = createDocumentStylesheet(doc as unknown as Document, 'vf-test');
    second?.replace('b{color:green}');
    expect(appended).toHaveLength(1);
    expect(appended[0]?.textContent).toBe('b{color:green}');
    second?.remove();
    expect(appended[0]?.removed).toBe(true);
  });
});
