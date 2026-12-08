import { describe, expect, it, vi } from 'vitest';
import { FLUX_FONT_FAMILY, FLUX_FONT_WOFF2_BASE64 } from '../../modules/interface/flux-font.js';
import { FLUX_ICONS } from '../../modules/interface/flux-icons.js';
import { FLUX_UI_CSS, installFluxFont } from '../../modules/interface/flux-ui.js';

// Regression: the AMOLED theme painted TV client surfaces (document, body>#container, ytlr-app,
// ytlr-watch-page) opaque black. The engine shows video on a punch-through surface behind the
// page, so playback showed a black screen. FluxUI must only style its own elements.
describe('FluxUI stylesheet', () => {
  it('never targets TV client elements or the document surfaces', () => {
    const rules = FLUX_UI_CSS.split('}').map((rule) => rule.split('{')[0] ?? '');
    const selectors = rules.flatMap((prelude) => prelude.split(','));
    for (const selector of selectors) {
      expect(selector).not.toMatch(/\bytlr-|\bytm-|#container\b|\bbody\b|\bvideo\b/);
    }
  });

  it('does not set an opaque background on the html element', () => {
    expect(FLUX_UI_CSS).not.toMatch(/html\[data-vireoflux-theme="amoled"\][^{]*\{[^}]*background/);
  });

  it('follows the Cobalt clients performance guide for the panel', () => {
    // cobalt/doc/clients_performance_guide.md (27.lts.22): rounded corners over overflow clipping
    // and opacity animation of a DOM subtree both force an offscreen surface.
    expect(FLUX_UI_CSS).not.toMatch(/border-radius[^}]*overflow:hidden|overflow:hidden[^}]*border-radius/);
    for (const block of FLUX_UI_CSS.match(/@keyframes[^{]*\{.*?\}\}/g) ?? []) {
      expect(block).not.toContain('opacity');
    }
    expect(FLUX_UI_CSS).not.toMatch(/box-shadow|backdrop-filter|filter:blur/);
    // Containment isolates VireoFlux layout and paint from the TV page.
    expect(FLUX_UI_CSS).toMatch(/#vireoflux[^{]*\{[^}]*contain:strict/);
  });

  it('declares no URL font: the TV page font-src policy refuses data: fonts', () => {
    expect(FLUX_UI_CSS).not.toMatch(/@font-face/);
    expect(FLUX_UI_CSS).toContain(`"${FLUX_FONT_FAMILY}"`);
  });

  it('draws every icon in outline and filled form', () => {
    for (const [name, icon] of Object.entries(FLUX_ICONS)) {
      expect(icon.outline, name).toMatch(/^[Mm][\d.\- ]/);
      expect(icon.filled, name).toMatch(/^[Mm][\d.\- ]/);
      expect(FLUX_UI_CSS).toContain(`.vf-icon[data-icon="${name}"]`);
    }
  });
});

describe('FluxUI font', () => {
  it('is a WOFF2 subset small enough to stay in the module bundle', () => {
    const header = atob(FLUX_FONT_WOFF2_BASE64.slice(0, 8));
    expect(header.slice(0, 4)).toBe('wOF2');
    expect(FLUX_FONT_WOFF2_BASE64.length).toBeLessThan(48_000);
  });

  it('adds the font from bytes once per document and degrades without FontFace', () => {
    const added: unknown[] = [];
    const ctor = vi.fn(function (this: Record<string, unknown>, family: string, source: unknown, descriptors: unknown) {
      this['family'] = family;
      this['source'] = source;
      this['descriptors'] = descriptors;
    });
    const doc = {
      defaultView: { FontFace: ctor },
      fonts: { add: (face: unknown) => added.push(face) },
    } as unknown as Document;
    expect(installFluxFont(doc)).toBe(true);
    expect(installFluxFont(doc)).toBe(false);
    expect(ctor).toHaveBeenCalledTimes(1);
    expect(ctor.mock.calls[0]?.[0]).toBe(FLUX_FONT_FAMILY);
    expect(ctor.mock.calls[0]?.[1]).toBeInstanceOf(ArrayBuffer);
    expect(added).toHaveLength(1);

    const bare = { defaultView: {}, fonts: { add: vi.fn() } } as unknown as Document;
    expect(installFluxFont(bare)).toBe(false);
  });
});
