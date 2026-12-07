import { describe, expect, it } from 'vitest';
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
});
