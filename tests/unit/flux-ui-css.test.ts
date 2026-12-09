import { describe, expect, it } from 'vitest';
import { FLUX_ICONS } from '../../modules/interface/flux-icons.js';
import { FLUX_UI_CSS } from '../../modules/interface/flux-ui.js';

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

  it('uses the system typeface: nothing bundled, downloaded or declared', () => {
    expect(FLUX_UI_CSS).not.toMatch(/@font-face/);
    expect(FLUX_UI_CSS).toContain('--vf-font:Roboto,"Noto Sans",sans-serif');
  });

  it('draws every icon in outline and filled form', () => {
    for (const [name, icon] of Object.entries(FLUX_ICONS)) {
      expect(icon.outline, name).toMatch(/^[Mm][\d.\- ]/);
      expect(icon.filled, name).toMatch(/^[Mm][\d.\- ]/);
      expect(FLUX_UI_CSS).toContain(`.vf-icon[data-icon="${name}"]`);
    }
  });
});
