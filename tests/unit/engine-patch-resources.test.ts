import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';

// Regression (gold run 48220996562, 2026-12-09): patch 0002 took the upstream PNG icon and banner
// out of `cobalt_shell_java_resources` sources but left the files in the resource directory.
// Chromium's prepare_resources.py (`_CheckAllFilesListed`) fails the build on any file in a
// resource directory that the target does not list. These checks hold that rule for the whole
// patch series, so the class of error is caught on the host instead of 20 minutes into a build.

const ROOT = join(dirname(new URL(import.meta.url).pathname), '../..');
const PATCHES = join(ROOT, 'engine/cobalt/patches');

interface FileDiff {
  readonly path: string;
  readonly added: boolean;
  readonly deleted: boolean;
  readonly binary: boolean;
  readonly fullIndex: boolean;
  readonly plus: readonly string[];
  readonly minus: readonly string[];
}

function seriesPatches(): string[] {
  return readFileSync(join(PATCHES, 'SERIES'), 'utf8')
    .split('\n')
    .map((line) => line.split('#', 1)[0]?.trim() ?? '')
    .filter((entry) => entry.length > 0);
}

function parse(patch: string): FileDiff[] {
  return patch
    .split(/^diff --git /m)
    .slice(1)
    .map((chunk) => {
      const lines = chunk.split('\n');
      const path = /^a\/(\S+) b\//.exec(lines[0] ?? '')?.[1] ?? '';
      return {
        path,
        added: /^new file mode/m.test(chunk),
        deleted: /^deleted file mode/m.test(chunk),
        binary: /^Binary files /m.test(chunk) || /^GIT binary patch/m.test(chunk),
        fullIndex: /^index [0-9a-f]{40}\.\.[0-9a-f]{40}/m.test(chunk),
        plus: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)),
        minus: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1)),
      };
    });
}

const diffs = seriesPatches().flatMap((name) => parse(readFileSync(join(PATCHES, name), 'utf8')));
const RES_SOURCE = /"(java\/res\/[^"]+)"/g;

/** Resource paths named in lines of a BUILD.gn diff, resolved from the BUILD.gn directory. */
function resPaths(build: FileDiff, lines: readonly string[]): Set<string> {
  const base = posix.dirname(build.path);
  const out = new Set<string>();
  for (const line of lines) for (const m of line.matchAll(RES_SOURCE)) out.add(posix.join(base, m[1] ?? ''));
  return out;
}

describe('engine patch series: Android resource sources', () => {
  const builds = diffs.filter((d) => d.path.endsWith('BUILD.gn'));
  const listed = new Set(builds.flatMap((b) => [...resPaths(b, b.plus)]));
  const unlisted = new Set(builds.flatMap((b) => [...resPaths(b, b.minus)]));
  const deleted = new Set(diffs.filter((d) => d.deleted).map((d) => d.path));

  it('deletes every resource file it removes from a sources list', () => {
    const left = [...unlisted].filter((path) => !listed.has(path) && !deleted.has(path));
    expect(left).toEqual([]);
  });

  it('lists every resource file it adds', () => {
    const added = diffs.filter((d) => d.added && /\/java\/res\//.test(d.path)).map((d) => d.path);
    expect(added.length).toBeGreaterThan(0);
    expect(added.filter((path) => !listed.has(path))).toEqual([]);
  });

  it('removes the upstream launcher PNGs, with full blob ids so git apply can verify them', () => {
    const pngs = diffs.filter((d) => d.deleted && d.path.endsWith('.png'));
    expect(pngs.map((d) => d.path).sort()).toEqual(
      [
        'drawable-xhdpi/app_banner.png',
        'mipmap-hdpi/ic_app.png',
        'mipmap-mdpi/ic_app.png',
        'mipmap-xhdpi/ic_app.png',
        'mipmap-xxhdpi/ic_app.png',
      ].map((p) => `cobalt/shell/android/java/res/${p}`),
    );
    for (const d of diffs.filter((x) => x.binary)) expect(d.fullIndex, d.path).toBe(true);
  });
});
