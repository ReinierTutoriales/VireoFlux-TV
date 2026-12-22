import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FLUX_EMBLEM_RING, FLUX_EMBLEM_V } from '../../modules/interface/flux-brand.js';
import { FLUX_UI_CSS } from '../../modules/interface/flux-ui.js';

const ROOT = join(import.meta.dirname, '../..');
const ANDROID = join(ROOT, 'assets/brand/android');
const PATCH = readFileSync(join(ROOT, 'engine/cobalt/patches/0002-tv-launcher-identity.patch'), 'utf8');

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Content of a file the patch adds, from its `+` lines. */
function addedFile(path: string): string | undefined {
  const start = PATCH.indexOf(`+++ b/${path}\n`);
  if (start < 0) return undefined;
  const hunk = PATCH.slice(PATCH.indexOf('\n', PATCH.indexOf('@@', start)) + 1);
  const end = hunk.search(/^diff --git /m);
  return (end < 0 ? hunk : hunk.slice(0, end))
    .split('\n')
    .filter((line) => line.startsWith('+'))
    .map((line) => `${line.slice(1)}\n`)
    .join('');
}

describe('VireoFlux TV brand assets', () => {
  it('patch 0002 adds exactly the generated Android resources and packages them', () => {
    const files = filesUnder(ANDROID).map((path) => relative(ANDROID, path).split('\\').join('/')).sort();
    expect(files).toEqual([
      'drawable/app_banner.xml',
      'drawable/ic_app_background.xml',
      'drawable/ic_app_foreground.xml',
      'drawable/ic_app_monochrome.xml',
      'mipmap-anydpi-v26/ic_app.xml',
      'mipmap/ic_app.xml',
    ]);
    for (const file of files) {
      expect(addedFile(`cobalt/shell/android/java/res/${file}`), file).toBe(
        readFileSync(join(ANDROID, file), 'utf8'),
      );
      expect(PATCH).toContain(`+    "java/res/${file}",`);
    }
    // No upstream artwork is packaged any more.
    for (const png of ['drawable-xhdpi/app_banner.png', 'mipmap-hdpi/ic_app.png', 'mipmap-xxhdpi/ic_app.png']) {
      expect(PATCH).toContain(`-    "java/res/${png}",`);
    }
  });

  it('keeps the emblem inside the adaptive icon safe zone and the banner at TV size', () => {
    const foreground = readFileSync(join(ANDROID, 'drawable/ic_app_foreground.xml'), 'utf8');
    expect(foreground).toContain('android:viewportWidth="108"');
    // Outer ring radius 32.5 dp around the centre: diameter 65 dp, inside the 66 dp safe zone.
    expect(foreground).toContain('M21.5,54a32.5,32.5 0 1,0 65,0');
    const banner = readFileSync(join(ANDROID, 'drawable/app_banner.xml'), 'utf8');
    // Twice the 160 x 90 dp guideline: launchers that cache the banner at its intrinsic size scale
    // it down to the tile instead of up, so edges and text stay sharp.
    expect(banner).toContain('android:width="320dp" android:height="180dp"');
    expect(foreground).toContain('android:width="216dp" android:height="216dp"');
    expect(banner).toContain('android:viewportWidth="320" android:viewportHeight="180"');
    const adaptive = readFileSync(join(ANDROID, 'mipmap-anydpi-v26/ic_app.xml'), 'utf8');
    expect(adaptive).toMatch(/<background[^>]*ic_app_background[\s\S]*<foreground[^>]*ic_app_foreground[\s\S]*<monochrome/);
  });

  it('keeps the TV banner full-bleed opaque and preserves the rounded README artwork', () => {
    const banner = readFileSync(join(ANDROID, 'drawable/app_banner.xml'), 'utf8');
    const svg = readFileSync(join(ROOT, 'assets/brand/vireoflux-banner.svg'), 'utf8');
    const readme = readFileSync(join(ROOT, 'assets/brand/vireoflux-readme.svg'), 'utf8');
    const paths = [...banner.matchAll(/android:pathData="([^"]+)"/g)].map((match) => match[1]);
    expect(paths.length).toBe(6);
    for (const path of paths) expect(svg).toContain(`d="${path}"`);
    expect(paths[0]).toBe('M0,0h320v180h-320Z');
    expect(readme).toContain('viewBox="0 0 1280 548"');
    expect(readme).toMatch(/d="M194,5H1086a190,190/);
    expect(readme).not.toContain('<rect');
    const legacy = readFileSync(join(ANDROID, 'mipmap/ic_app.xml'), 'utf8');
    expect(legacy).not.toContain('@drawable/ic_app_background');
    expect(legacy).toContain('M2,24a22,22');
    // Overlapping font contours need nonzero fill. Only the inner ring reverses winding.
    expect(banner).not.toContain('evenOdd');
    expect(svg + readme).not.toContain('evenodd');
    expect(paths[1]).toMatch(/ 0 1,0 .* 0 1,1 /);
  });

  it('uses the emblem as the settings panel mark', () => {
    expect(FLUX_UI_CSS).toContain(FLUX_EMBLEM_RING);
    expect(FLUX_UI_CSS).toContain(FLUX_EMBLEM_V);
  });
});
