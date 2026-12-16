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

  it('keeps both panel edges inside the shared safe area', () => {
    const panel = FLUX_UI_CSS.match(/\.vf-panel\{([^}]*)\}/)?.[1];
    expect(panel).toContain('inset-inline-end:var(--vf-safe-x)');
    expect(panel).toContain('inset-block-start:var(--vf-safe-y)');
    expect(panel).toContain('max-height:calc(100vh - 2 * var(--vf-safe-y))');
  });

  it('moves and scales switch handles without animating layout', () => {
    const knobs = FLUX_UI_CSS.match(/\.vf-knob\{[^}]*\}/g) ?? [];
    expect(knobs[0]).toMatch(/transition:transform [^,;}]+}/);
    expect(knobs.join('')).toMatch(/transform:translateX[^}]*scale/);
    for (const state of knobs.slice(1)) expect(state).not.toMatch(/width:|height:|margin/);
  });

  it('uses the system typeface: nothing bundled, downloaded or declared', () => {
    expect(FLUX_UI_CSS).not.toMatch(/@font-face/);
    expect(FLUX_UI_CSS).toContain('--vf-font:Roboto,"Noto Sans",sans-serif');
  });

  it('sets the TV label and footer line heights independently of the host page', () => {
    expect(FLUX_UI_CSS).toMatch(/\.vf-row-label\{[^}]*line-height:1\.5;/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-hint\{[^}]*line-height:1\.455;/);
  });

  it('draws every icon, with a focus rule only when the filled form differs', () => {
    const focusRules = (name: string): number =>
      FLUX_UI_CSS.split(`.vireoflux-setting-row:focus .vf-icon[data-icon="${name}"]`).length - 1;
    for (const [name, entry] of Object.entries(FLUX_ICONS)) {
      const icon: { readonly outline: string; readonly filled?: string } = entry;
      expect(icon.outline, name).toMatch(/^[Mm][\d.\- ]/);
      expect(FLUX_UI_CSS).toContain(`.vf-icon[data-icon="${name}"]`);
      if (icon.filled === undefined) {
        expect(focusRules(name), name).toBe(0);
      } else {
        expect(icon.filled, name).toMatch(/^[Mm][\d.\- ]/);
        expect(icon.filled, name).not.toBe(icon.outline);
        expect(focusRules(name), name).toBe(1);
      }
    }
  });

  it('embeds SVG masks with only the characters a CSS url string needs escaped', () => {
    const uris = FLUX_UI_CSS.match(/url\("data:image\/svg\+xml,[^"]*"\)/g) ?? [];
    expect(uris.length).toBeGreaterThan(0);
    for (const uri of uris) {
      const body = uri.slice('url("data:image/svg+xml,'.length, -2);
      expect(body).not.toMatch(/[#<>"]/);
      expect(body).not.toMatch(/%(?![0-9A-F]{2})/);
      expect(decodeURIComponent(body)).toMatch(/^<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg'/);
    }
    expect(FLUX_UI_CSS).not.toContain('-webkit-mask');
  });

  it('centers action messages and keeps them clear of the settings panel', () => {
    // Owner report (0.1.13): "You're up to date" and similar messages appeared small and dark in the
    // bottom-left corner, far from the panel, and were hard to see.
    const rule = (prefix: string): string =>
      FLUX_UI_CSS.split(`${prefix}#vireoflux-action-toast{`)[1]?.split('}')[0] ?? '';
    const page = rule('');
    const panel = rule('#vireoflux-tv-settings-overlay ');
    expect(page).toMatch(/inset:[^;]* auto auto 50%/);
    expect(page).toContain('transform:translateX(-50%)');
    expect(page).toContain('box-sizing:border-box');
    expect(page).toContain('text-align:center');
    expect(page).toContain('background:var(--vf-focus-bg)');
    expect(panel).toMatch(/inset:auto auto var\(--vf-safe-y\) 50%/);
    // Panel: 24em wide (30vw at TV widths) from the 4.5vw safe margin, so its left edge is at 65.5vw.
    const maxWidth = Number(/max-width:(\d+)vw/.exec(panel)?.[1]);
    expect(50 + maxWidth / 2).toBeLessThan(65.5);
  });
});
