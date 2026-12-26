import { describe, expect, it } from 'vitest';
import { FLUX_CATEGORY_COLORS, FLUX_SPRINGS } from '../../modules/interface/flux-tokens.js';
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
    // One height for every page: both edges are pinned, so changing page moves nothing.
    expect(panel).toContain('inset-block:var(--vf-safe-y)');
  });

  it('moves and scales switch handles without animating layout', () => {
    const knobs = FLUX_UI_CSS.match(/\.vf-knob\{[^}]*\}/g) ?? [];
    expect(knobs[0]).toMatch(/transition:transform [^,;}]+}/);
    expect(knobs.join('')).toMatch(/transform:translateX[^}]*scale/);
    for (const state of knobs.slice(1)) expect(state).not.toMatch(/width:|height:|margin/);
  });

  it('names the bundled font with the system one behind it, and declares no download', () => {
    expect(FLUX_UI_CSS).not.toMatch(/@font-face/);
    expect(FLUX_UI_CSS).toContain('--vf-font:"VireoPlay Sans",Roboto,"Noto Sans",sans-serif');
    expect(FLUX_SHARE_CSS).toContain('var(--vf-font,Roboto,"Noto Sans",sans-serif)');
  });

  it('sets text line heights independently of the host page', () => {
    expect(FLUX_UI_CSS).toMatch(/\.vf-row-label\{[^}]*line-height:1\.2}/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-help\{[^}]*height:3em;[^}]*line-height:1\.3;/);
  });

  it('draws icons from the bundled Material Symbols, hidden until the font is ready and filled when on', () => {
    expect(FLUX_UI_CSS).toMatch(/\.vf-icon\{[^}]*visibility:hidden;font:400 1\.25em\/1 "VireoPlay Symbols"/);
    expect(FLUX_UI_CSS).toContain('html[data-vireoplay-icons] #vireoplay-tv-settings-overlay .vf-icon{visibility:inherit}');
    expect(FLUX_UI_CSS).toMatch(/\[data-state="on"\] \.vf-row-icon\{font-variation-settings:"FILL" 1\}/);
  });

  it('moves with the Material 3 expressive springs, only in transforms', () => {
    // compose-material3 ExpressiveMotionTokens: fast spatial 0.6 / 800, default spatial 0.8 / 380.
    for (const { easing, ms } of Object.values(FLUX_SPRINGS)) {
      const points = easing.slice('linear('.length, -1).split(',').map(Number);
      expect([points[0], points.at(-1)]).toEqual([0, 1]);
      expect(Math.max(...points)).toBeGreaterThan(1);
      expect(ms).toBeLessThan(400);
    }
    for (const [, property] of FLUX_UI_CSS.matchAll(/([a-z-]+) \d+ms var\(--vf-spring\)/g)) expect(property).toBe('transform');
    expect(FLUX_UI_CSS).toMatch(/\d+ms var\(--vf-spring\)/);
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

  it('centers action messages over the page, and shows them inside the open panel', () => {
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
    // With the panel open: within the page, above its bottom edge, over the help line only.
    expect(panel).toContain('inset:auto calc(var(--vf-safe-x) + 1em) calc(var(--vf-safe-y) + .75em) auto');
    const width = Number(/width:min\(([\d.]+)em,/.exec(panel)?.[1]);
    const whole = Number(/\.vf-panel\{[^}]*width:min\(([\d.]+)em,90vw\)/.exec(FLUX_UI_CSS)?.[1]);
    const nav = Number(/\.vf-nav\{[^}]*width:([\d.]+)em/.exec(FLUX_UI_CSS)?.[1]);
    expect(width + 2).toBeLessThanOrEqual(whole - nav);
    // The panel leaves the video in view: at most two thirds of the 60em wide layout.
    expect(whole).toBeLessThanOrEqual(40);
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

  it('scales every surface from the same base, only when a larger text is chosen', () => {
    const scaled = [...FLUX_UI_CSS.matchAll(/html\[data-vireoplay-size="(\w+)"\]\{--vf-base:calc\((.*?)\*([\d.]+)\)\}/g)];
    expect(scaled.map(([, size]) => size)).toEqual(['large', 'larger']);
    const height = (selector: string, property: string): number =>
      Number(new RegExp(`${selector}\\{[^}]*${property}:([\\d.]+)em`).exec(FLUX_UI_CSS)?.[1]);
    // The six categories never scroll, so they must fit the panel (90% of 33.75em) at every size.
    const row = height('\\.vf-nav-row', 'min-height');
    const nav = 1.25 * 2 + 1.5 + 0.875 + 6 * row + 6 * 0.25;
    for (const [, size, base, scale] of scaled) {
      expect(base).toBe('max(14px,min(calc(100vw / 60),calc(100vh / 33.75)))');
      expect(nav * Number(scale), size).toBeLessThanOrEqual(33.75 * 0.9);
      expect(40 * Number(scale), size).toBeLessThanOrEqual(60 * 0.9);
    }
  });

  it('draws high contrast with outlines, on VireoPlayTV surfaces only', () => {
    const rules = FLUX_UI_CSS.split('}').filter((rule) => rule.includes('data-vireoplay-contrast'));
    expect(rules.length).toBeGreaterThan(5);
    for (const rule of rules.slice(1)) {
      for (const selector of (rule.split('{')[0] ?? '').split(',')) expect(selector).toMatch(/ #vireoplay-/);
      // Turning it on must not move anything.
      expect(rule).not.toMatch(/border|padding|margin|width:|height:/);
    }
  });

  it('draws TV Material 3 switches and radio buttons at their token sizes', () => {
    // androidx tv-material 9ca0b820 SwitchTokens: 40 x 24dp track, 1.5dp outline, 12dp handle off,
    // 18dp on. 1em is 16dp.
    expect(FLUX_UI_CSS).toMatch(/\.vf-switch\{[^}]*width:2\.5em;height:1\.5em;[^}]*border:\.094em solid/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-knob\{[^}]*width:\.75em;height:\.75em/);
    expect(FLUX_UI_CSS).toContain('.vf-knob{background:var(--vf-on-accent);transform:translateX(1em) scale(1.5)}');
    // RadioButtonTokens: 20dp ring of 2dp.
    expect(FLUX_UI_CSS).toMatch(/\.vf-radio\{[^}]*width:1\.25em;height:1\.25em;border-radius:50%;border:\.125em solid/);
    // Disabled content uses the Material 3 disabled opacity.
    expect(FLUX_UI_CSS).toContain('[aria-disabled="true"] .vf-control{opacity:.38}');
  });

  it('marks the focused row and its chosen option by color and shape, and the skip prompt as a TV button', () => {
    expect(FLUX_UI_CSS).toContain('.vireoplay-setting-row[data-kind="switch"][data-state="on"]:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.025)}');
    expect(FLUX_UI_CSS).toContain('.vireoplay-setting-row:focus .vf-segment[data-on="true"]{background:var(--vf-on-accent);color:#fff}');
    // Text and chosen options stay readable (WCAG AA, 4.5:1) on every surface they are drawn on.
    const luminance = (hex: string): number => {
      const full = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
      const [r, g, b] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string): number => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
      return (high + 0.05) / (low + 0.05);
    };
    const token = (name: string): string => FLUX_UI_CSS.match(new RegExp(`--vf-${name}:(#[0-9a-f]{3,6})`))?.[1] ?? '';
    for (const [text, surface] of [
      ['text', 'row'], ['text', 'raised'], ['muted', 'row'], ['muted', 'panel'], ['muted', 'nav'],
      ['focus-text', 'focus-bg'], ['focus-text', 'focus-raised'], ['focus-muted', 'focus-bg'],
    ] as const) {
      expect(contrast(token(text), token(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    const accents = [...FLUX_UI_CSS.matchAll(/\[data-page="(\w+)"\]\{--vf-accent:(#\w+);--vf-on-accent:(#\w+);/g)];
    expect(accents).toHaveLength(6);
    for (const [, page, accent = '', ink = ''] of accents) {
      expect(contrast(accent, ink), page).toBeGreaterThanOrEqual(4.5);
      expect(contrast(accent, token('panel')), page).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#ffffff', ink), page).toBeGreaterThanOrEqual(4.5);
      const { primaryContainer, onPrimaryContainer } = FLUX_CATEGORY_COLORS[page as keyof typeof FLUX_CATEGORY_COLORS];
      expect(contrast(primaryContainer, onPrimaryContainer), page).toBeGreaterThanOrEqual(4.5);
    }
    // ButtonDefaults: 1.1 focus scale; surface variant and on surface, slightly translucent, at rest.
    expect(FLUX_UI_CSS).toMatch(/#vireoplay-skip-toast\{[^}]*background:rgba\(48,54,55,\.88\);color:#dee3e5/);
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
    expect(FLUX_SHARE_CSS).toMatch(/canvas\{width:min\(12em,50vh\);height:auto;/);
  });
});
