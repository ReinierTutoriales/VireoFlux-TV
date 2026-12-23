import { describe, expect, it } from 'vitest';
import { FLUX_ICONS } from '../../modules/interface/flux-icons.js';
import { FLUX_SHARE_CSS } from '../../modules/interface/flux-share.js';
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
    expect(FLUX_UI_CSS).not.toMatch(/html\[data-vireoplay-theme="amoled"\][^{]*\{[^}]*background/);
  });

  it('follows the Cobalt clients performance guide for the panel', () => {
    // cobalt/doc/clients_performance_guide.md (27.lts.22): rounded corners over overflow clipping
    // and opacity animation of a DOM subtree both force an offscreen surface.
    expect(FLUX_UI_CSS).not.toMatch(/border-radius[^}]*overflow:hidden|overflow:hidden[^}]*border-radius/);
    for (const block of FLUX_UI_CSS.match(/@keyframes[^{]*\{.*?\}\}/g) ?? []) {
      expect(block).not.toContain('opacity');
    }
    expect(FLUX_UI_CSS).not.toMatch(/box-shadow|backdrop-filter|filter:blur/);
    // Containment isolates VireoPlayTV layout and paint from the TV page.
    expect(FLUX_UI_CSS).toMatch(/#vireoplay[^{]*\{[^}]*contain:strict/);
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
      FLUX_UI_CSS.split(`.vireoplay-setting-row:focus .vf-icon[data-icon="${name}"]`).length - 1;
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
      FLUX_UI_CSS.split(`${prefix}#vireoplay-action-toast{`)[1]?.split('}')[0] ?? '';
    const page = rule('');
    const panel = rule('#vireoplay-tv-settings-overlay ');
    expect(page).toMatch(/inset:[^;]* auto auto 50%/);
    expect(page).toContain('transform:translateX(-50%)');
    expect(page).toContain('box-sizing:border-box');
    expect(page).toContain('text-align:center');
    expect(page).toContain('background:var(--vf-focus-bg)');
    const center = Number(/inset:auto auto var\(--vf-safe-y\) (\d+)vw/.exec(panel)?.[1]);
    // Panel: at most 40vw wide from the 5vw safe margin, so its left edge is at 55vw or more. The
    // message stays inside the left safe margin and clear of the panel.
    expect(FLUX_UI_CSS).toMatch(/\.vf-panel\{[^}]*width:min\(24em,40vw\)/);
    const maxWidth = Number(/max-width:(\d+)vw/.exec(panel)?.[1]);
    expect(center - maxWidth / 2).toBeGreaterThanOrEqual(5);
    expect(center + maxWidth / 2).toBeLessThan(55);
  });

  it('sizes text in Android TV dp and keeps surfaces inside the 5% overscan margins', () => {
    // Owner report (0.1.16): menu text looked small. 1em was 24px at 1920 wide (12dp of the
    // 960 x 540 dp TV layout) and capped at 40px (10dp at 3840), so list labels were 75% of the
    // 16sp TV Material title medium and smaller still at 4K. Margins were 43dp and 24dp.
    const root = FLUX_UI_CSS.match(/:root\{([^}]*)\}/)?.[1] ?? '';
    expect(root).toContain('--vf-base:max(14px,min(calc(100vw / 60),calc(100vh / 33.75)))');
    expect(root).toContain('--vf-safe-x:5vw;');
    expect(root).toContain('--vf-safe-y:5vh');
    // 960dp / 60 and 540dp / 33.75 are both 16dp: the base follows the layout, with no upper cap.
    expect(960 / 60).toBe(16);
    expect(540 / 33.75).toBe(16);
  });

  it('draws TV Material 3 switches, radio buttons and checkboxes at their token sizes', () => {
    // androidx tv-material 9ca0b820 SwitchTokens: 40 x 24dp track, 1.5dp outline, 12dp handle off,
    // 18dp on. 1em is 16dp.
    expect(FLUX_UI_CSS).toMatch(/\.vf-switch\{[^}]*width:2\.5em;height:1\.5em;[^}]*border:\.094em solid/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-knob\{[^}]*width:\.75em;height:\.75em/);
    expect(FLUX_UI_CSS).toContain('.vf-knob{background:var(--vf-on-accent);transform:translateX(1em) scale(1.5)}');
    // RadioButtonTokens: 20dp ring of 2dp; CheckboxTokens: 18dp box, 2dp outline, 2dp corners.
    expect(FLUX_UI_CSS).toMatch(/\.vf-radio\{[^}]*width:1\.25em;height:1\.25em;border-radius:50%;border:\.125em solid/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-checkbox\{[^}]*width:1\.125em;height:1\.125em;border-radius:\.125em;border:\.125em solid/);
    // Disabled content uses the Material 3 disabled opacity; no left and right steppers remain.
    expect(FLUX_UI_CSS).toContain('[aria-disabled="true"] .vf-control{opacity:.38}');
    expect(FLUX_UI_CSS).not.toContain('stepper');
    expect(FLUX_UI_CSS).not.toContain('vf-flip');
  });

  it('draws rows as TV Material 3 list items and the skip prompt as a TV button', () => {
    // androidx tv-material 9ca0b820 ListItemDefaults: transparent container, 8dp corners, 16 x 12dp
    // padding, 8dp gaps, 48dp minimum height, 1.05 focus scale. The rows had a tonal card, 16dp
    // corners and a 1.03 scale.
    expect(FLUX_UI_CSS).toMatch(
      /\.vireoplay-setting-row\{[^}]*gap:\.5em;[^}]*min-height:3em;[^}]*padding:\.75em 1em;[^}]*border-radius:\.5em;background:transparent;/,
    );
    expect(FLUX_UI_CSS).toContain('.vireoplay-setting-row:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.05)}');
    expect(FLUX_UI_CSS).not.toContain('--vf-card');
    // ButtonDefaults: 1.1 focus scale; surface variant and on surface at 80% at rest.
    expect(FLUX_UI_CSS).toMatch(/#vireoplay-skip-toast\{[^}]*background:rgba\(60,73,75,\.8\);color:rgba\(221,228,228,\.8\)/);
    expect(FLUX_UI_CSS).toContain('#vireoplay-skip-toast:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.1)}');
    // The system reduce-motion preference also stills the skip prompt.
    expect(FLUX_UI_CSS).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^{]*#vireoplay-skip-toast\{/);
  });

  // Regression: the share QR dialog used fixed 28px text and a 328px code, so it did not keep its
  // proportions between 720p, 1080p and 4K like the other VireoPlayTV surfaces.
  it('sizes the share dialog from the shared base unit', () => {
    const base = 'var(--vf-base,max(14px,min(calc(100vw / 60),calc(100vh / 33.75))))';
    expect(FLUX_SHARE_CSS).toContain(base);
    expect(FLUX_SHARE_CSS.replace(base, '')).not.toMatch(/\d+px/);
    expect(FLUX_SHARE_CSS).toMatch(/canvas\{width:min\(11em,50vh\);height:auto;/);
  });
});
