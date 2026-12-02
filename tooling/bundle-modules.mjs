#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(
  fs.readFileSync(path.join(root, 'engine/cobalt/upstream.lock'), 'utf8'),
);

const outDir = path.join(root, 'dist/modules');
fs.mkdirSync(outDir, { recursive: true });

const bundleFile = path.join(outDir, 'vireoflux-modules.js');
await build({
  entryPoints: [path.join(root, 'core/runtime/tv-document.ts')],
  outfile: bundleFile,
  bundle: true,
  format: 'iife',
  globalName: 'VireoFluxRuntime',
  target: ['chrome138'],
  platform: 'browser',
  sourcemap: false,
  minifySyntax: true,
  minifyWhitespace: true,
  minifyIdentifiers: true,
  treeShaking: true,
  legalComments: 'none',
});

const bundleBytes = fs.readFileSync(bundleFile);
const bundleSha256 = crypto.createHash('sha256').update(bundleBytes).digest('hex');

const manifest = {
  schema: 1,
  product: 'VireoFlux TV',
  moduleVersion: pkg.version,
  cobaltRelease: lock.release,
  cobaltCommit: lock.commit,
  targetEngine: `Chromium ${lock.chromium} / V8 ${lock.v8}`,
  bundleFile: 'vireoflux-modules.js',
  bundleBytes: bundleBytes.byteLength,
  bundleSha256,
};

fs.writeFileSync(
  path.join(outDir, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

console.log(
  `Bundled vireoflux-modules.js (${bundleBytes.byteLength} bytes, sha256=${bundleSha256}).`,
);
