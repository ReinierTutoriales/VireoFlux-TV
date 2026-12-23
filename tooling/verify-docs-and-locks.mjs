#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCK_PATH as UPSTREAM_LOCK, validateLock } from './fluxshield-upstream.mjs';
import { buildManifest } from './rules-release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

function assert(condition, message) {
  if (!condition) {
    errors.push(message);
  }
}

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const lockfile = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
assert(lockfile.version === version && lockfile.packages[''].version === version, 'App and lock versions differ');
for (const file of ['PENDING-WORK.md', 'ROADMAP.md', 'VALIDATION.md']) {
  const record = fs.readFileSync(path.join(root, 'docs', file), 'utf8');
  const marker = file === 'VALIDATION.md' ? '### ' + version + ' release candidate' : 'Source version: `' + version + '`';
  assert(record.includes(marker), file + ' must track source version ' + version);
}

// 1. Validate engine/cobalt/upstream.lock
const lockPath = path.join(root, 'engine/cobalt/upstream.lock');
assert(fs.existsSync(lockPath), 'Missing engine/cobalt/upstream.lock');
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert(lock.schema === 1, 'upstream.lock schema must equal 1');
  assert(
    lock.repository === 'https://github.com/youtube/cobalt.git',
    'upstream.lock repository must match official youtube/cobalt.git',
  );
  assert(/^[0-9]+\.lts\.[0-9]+$/.test(lock.release), 'upstream.lock release must be <major>.lts.<patch>');
  assert(/^[0-9a-f]{40}$/.test(lock.commit), 'upstream.lock commit must be a 40-hex SHA');
  assert(lock.android_tv?.is_androidtv === true, 'android_tv.is_androidtv must be true');
  assert(lock.android_tv?.use_evergreen === false, 'android_tv.use_evergreen must be false');
  assert(lock.android_tv?.use_starboard_media === true, 'android_tv.use_starboard_media must be true');
  assert(lock.android_tv?.is_starboard === false, 'android_tv.is_starboard must be false');

  for (const [blobFile, sha] of Object.entries(lock.upstream_blobs ?? {})) {
    assert(/^[0-9a-f]{40}$/.test(sha), `Invalid blob SHA for ${blobFile}`);
  }

  const buildEnv = lock.upstream_build_env;
  assert(Boolean(buildEnv), 'upstream.lock must define upstream_build_env');
  if (buildEnv) {
    assert(
      buildEnv.depot_tools_repository ===
        'https://chromium.googlesource.com/chromium/tools/depot_tools.git',
      'depot_tools_repository must point to official Chromium depot_tools',
    );
    assert(
      /^[0-9a-f]{40}$/.test(buildEnv.depot_tools_commit),
      'depot_tools_commit must be a 40-hex SHA',
    );
    assert(
      /^marketplace\.gcr\.io\/google\/debian12@sha256:[0-9a-f]{64}$/.test(
        buildEnv.debian12_base_image,
      ),
      'debian12_base_image must be pinned by sha256 digest',
    );
    assert(
      Array.isArray(buildEnv.supported_build_types) &&
        !buildEnv.supported_build_types.includes('debug'),
      'supported_build_types must exclude broken Android debug config',
    );
    assert(
      buildEnv.requires_no_rbe_outside_google === true,
      'requires_no_rbe_outside_google must be true',
    );
  }
}

// 2. Validate engine/cobalt/patches/SERIES references
const seriesPath = path.join(root, 'engine/cobalt/patches/SERIES');
assert(fs.existsSync(seriesPath), 'Missing engine/cobalt/patches/SERIES');
if (fs.existsSync(seriesPath)) {
  const lines = fs.readFileSync(seriesPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const trimmed = raw.replace(/#.*$/, '').trim();
    if (!trimmed) continue;
    const patchFile = path.join(root, 'engine/cobalt/patches', trimmed);
    assert(fs.existsSync(patchFile), `Patch listed in SERIES does not exist: ${trimmed}`);
  }
}

// 2b. Validate the packaged Content Engine rules and the test-only fixtures: SHA-256
// digests, no executable scriptlets, and no fixture rule in the packaged snapshot.
function verifyRuleSnapshot(relativeTxt, { production }) {
  const rulesPath = path.join(root, relativeTxt);
  const shaPath = rulesPath.replace(/\.txt$/, '.sha256');
  const name = path.basename(rulesPath);
  assert(fs.existsSync(rulesPath), `Missing ${relativeTxt}`);
  assert(fs.existsSync(shaPath), `Missing ${relativeTxt.replace(/\.txt$/, '.sha256')}`);
  if (!fs.existsSync(rulesPath) || !fs.existsSync(shaPath)) return;
  const rulesBytes = fs.readFileSync(rulesPath);
  const expectedHex = fs.readFileSync(shaPath, 'utf8').trim();
  const actualHex = crypto.createHash('sha256').update(rulesBytes).digest('hex');
  assert(/^[0-9a-f]{64}$/.test(expectedHex), `${name} digest must be a 64-hex SHA-256`);
  assert(
    actualHex === expectedHex,
    `${name} SHA-256 (${actualHex}) does not match its .sha256 file (${expectedHex})`,
  );
  for (const rawLine of rulesBytes.toString('utf8').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('[')) continue;
    assert(
      !trimmed.includes('+js(') && !trimmed.includes('#%#') && !trimmed.includes('scriptlet'),
      `${name} must not contain executable scriptlet rules`,
    );
    if (production) {
      assert(
        !trimmed.includes('.invalid') && !trimmed.includes('vireoplay-'),
        `${name} must not contain verification fixtures: ${trimmed}`,
      );
    }
  }
}
verifyRuleSnapshot('engine/content-filter/lists/default-rules.txt', { production: true });
const rulesBase = path.join(root, 'engine/content-filter/lists/default-rules');
const manifest = fs.readFileSync(rulesBase + '.manifest');
const generation = /^generation ([1-9]\d*)$/m.exec(manifest.toString('ascii'))?.[1];
assert(generation && BigInt(generation) > 1n && BigInt(generation) <= BigInt(Number.MAX_SAFE_INTEGER)
  && buildManifest(fs.readFileSync(rulesBase + '.txt'), BigInt(generation)).equals(manifest),
  'Update default-rules.manifest with a newer generation and the canonical content digest');

verifyRuleSnapshot('engine/content-filter/tests/fixtures/verification-rules.txt', { production: false });

// 2b. Every reviewed upstream YouTube rule has a decision that the packaged list confirms (ADR 0006).
for (const err of validateLock(
  JSON.parse(fs.readFileSync(path.join(root, UPSTREAM_LOCK), 'utf8')),
  fs.readFileSync(path.join(root, 'engine/content-filter/lists/default-rules.txt'), 'utf8'),
)) {
  errors.push(`${UPSTREAM_LOCK}: ${err}`);
}

// 3. Validate Markdown internal links in README.md, AGENTS.md, THIRD_PARTY_NOTICES.md, and docs/
function collectMarkdownFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectMarkdownFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

const mdFiles = [
  path.join(root, 'README.md'),
  path.join(root, 'AGENTS.md'),
  path.join(root, 'THIRD_PARTY_NOTICES.md'),
  ...collectMarkdownFiles(path.join(root, 'docs')),
  ...collectMarkdownFiles(path.join(root, 'engine')),
];

const mdLinkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
for (const mdFile of mdFiles) {
  assert(fs.existsSync(mdFile), `Expected Markdown file missing: ${path.relative(root, mdFile)}`);
  if (!fs.existsSync(mdFile)) continue;
  const content = fs.readFileSync(mdFile, 'utf8');
  for (const match of content.matchAll(mdLinkRegex)) {
    const rawTarget = match[1].trim();
    if (
      rawTarget.startsWith('http://') ||
      rawTarget.startsWith('https://') ||
      rawTarget.startsWith('mailto:') ||
      rawTarget.startsWith('#')
    ) {
      continue;
    }
    const cleanTarget = rawTarget.split('#')[0];
    if (!cleanTarget) continue;
    const resolved = path.resolve(path.dirname(mdFile), cleanTarget);
    assert(
      fs.existsSync(resolved),
      `Broken relative link in ${path.relative(root, mdFile)}: ${rawTarget}`,
    );
  }
}

// 4. Validate GitHub Actions workflows pin external actions by 40-hex commit SHA
const workflowsDir = path.join(root, '.github/workflows');
if (fs.existsSync(workflowsDir)) {
  for (const entry of fs.readdirSync(workflowsDir)) {
    if (!entry.endsWith('.yml') && !entry.endsWith('.yaml')) continue;
    const wfPath = path.join(workflowsDir, entry);
    const wfText = fs.readFileSync(wfPath, 'utf8');
    for (const line of wfText.split(/\r?\n/)) {
      const usesMatch = line.match(/^\s*-?\s*uses:\s*([^\s#]+)/);
      if (!usesMatch) continue;
      const ref = usesMatch[1];
      if (ref.startsWith('./')) continue;
      assert(
        /^[^@]+@[0-9a-f]{40}$/.test(ref),
        `Unpinned GitHub Action in .github/workflows/${entry}: ${ref} (must pin 40-hex SHA)`,
      );
    }
  }
}

// 5. Validate canonical project identity and reject non-conforming identities
const canonicalIdentityDocs = [
  path.join(root, 'AGENTS.md'),
  path.join(root, 'docs/DIRECTIVE.md'),
  path.join(root, 'docs/ARCHITECTURE.md'),
];
for (const docFile of canonicalIdentityDocs) {
  if (!fs.existsSync(docFile)) continue;
  const text = fs.readFileSync(docFile, 'utf8');
  const rel = path.relative(root, docFile);
  assert(text.includes('ReinierTutoriales'), `${rel} must declare owner ReinierTutoriales`);
  assert(text.includes('VireoPlayTV'), `${rel} must declare product VireoPlayTV`);
  assert(
    text.includes('com.reiniertutoriales.vireoplaytv'),
    `${rel} must declare Android package com.reiniertutoriales.vireoplaytv`,
  );
  assert(
    text.includes('ReinierTutoriales/VireoPlayTV'),
    `${rel} must declare official repository ReinierTutoriales/VireoPlayTV`,
  );
}

const ignoredScanDirs = new Set(['.git', '.work', 'dist', 'node_modules', 'coverage', 'target']);
const ignoredScanFiles = new Set([
  'LICENSE',
  'package-lock.json',
  'engine/content-filter/Cargo.lock',
  'tooling/verify-docs-and-locks.mjs',
]);

function collectScannableFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoredScanDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      out.push(...collectScannableFiles(full));
    } else if (entry.isFile() && !ignoredScanFiles.has(rel)) {
      out.push({ full, rel });
    }
  }
  return out;
}

const ownerRepoRegex = /github\.com\/ReinierTutoriales\/([A-Za-z0-9_.-]+)/g;
const ownerPkgRegex = /\bcom\.reiniertutoriales\.([a-z0-9_]+)/g;
// Dated records keep the identifier that the application had when they were written.
const datedRecordRegex = /^docs\/(?:VALIDATION\.md$|evidence\/)/;
const inferredPersonalNameRegex = /\bReinier\s+[A-Z][a-z]+/;
const nonCanonicalVireoRegex = /\bVireo(?!Play|Flux)[A-Z][A-Za-z0-9_]*/;
const personalMailRegex = /[A-Za-z0-9._%+-]+@(?:gmail|hotmail|outlook|yahoo|icloud|protonmail|proton)\.[A-Za-z]{2,}/i;
const aiIdentityRegex = /\b(?:Anthropic|ChatGPT|OpenAI|Antigravity|Copilot)\b|noreply@anthropic\.com/i;

for (const { full, rel } of collectScannableFiles(root)) {
  const content = fs.readFileSync(full, 'utf8');
  for (const match of content.matchAll(ownerRepoRegex)) {
    const repoName = match[1].replace(/\.git$/, '');
    assert(
      repoName === 'VireoPlayTV',
      `Non-canonical owner repository reference in ${rel}: ReinierTutoriales/${match[1]}`,
    );
  }
  for (const match of content.matchAll(ownerPkgRegex)) {
    assert(
      match[1] === 'vireoplaytv' || (match[1] === 'vireofluxtv' && datedRecordRegex.test(rel)),
      `Non-canonical Android package identifier in ${rel}: com.reiniertutoriales.${match[1]}`,
    );
  }
  assert(
    !inferredPersonalNameRegex.test(content),
    `Inferred personal name instead of ReinierTutoriales in ${rel}`,
  );
  assert(
    !nonCanonicalVireoRegex.test(content),
    `Non-canonical sibling product identifier in ${rel}`,
  );
  assert(!personalMailRegex.test(content), `Personal email address found in ${rel}`);
  if (!rel.startsWith('.agents/skills/no-ai-slop/')) {
    assert(!aiIdentityRegex.test(content), `AI/tool attribution identity found in ${rel}`);
  }
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`ERROR: ${err}`);
  }
  process.exit(1);
}

console.log(
  `Verified canonical identity, upstream.lock, upstream rule decisions, patch series, ${mdFiles.length} Markdown files, and workflow SHA pins.`,
);
