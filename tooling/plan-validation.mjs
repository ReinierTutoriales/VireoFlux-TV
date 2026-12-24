#!/usr/bin/env node
// Decides which checks a change needs and whether the Cobalt engine workflow must run.
// Usage: node tooling/plan-validation.mjs [--base <ref>] [--markdown]
// `--base` defaults to origin/main. Use the commit of the last installed APK as base to ask
// whether that APK is still current.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Files whose content is compiled into native code of the APK (the engine must rebuild). */
const NATIVE_INPUTS = [
  /^engine\/cobalt\/(?!.*\.md$)/,
  /^engine\/content-filter\/(src|include|keys)\//,
  /^engine\/content-filter\/vendor\/[^/]+\/(src\/|Cargo\.toml$|build\.rs$)/,
  /^engine\/content-filter\/(Cargo\.toml|Cargo\.lock|content_filter\.exports|rust-toolchain\.toml)$/,
  /^tooling\/(build-cobalt|build-cobalt-container|sync-cobalt|fetch-cobalt)\.sh$/,
  /^\.github\/workflows\/cobalt-engine(-job)?\.yml$/,
];

/** Rule data that the signed channel delivers to installed TVs without a new APK (ADR 0004). */
const RULE_INPUTS = [/^engine\/content-filter\/lists\//];

/** Files packaged as the module bundle inside the APK (no native recompilation). */
const BUNDLE_INPUTS = [
  /^core\//,
  /^modules\//,
  /^package(-lock)?\.json$/,
  /^tooling\/bundle-modules\.mjs$/,
];

/** Local checks, in the order they should run. Each maps a path pattern to commands. */
const CHECKS = [
  { id: 'docs', pattern: /(^package(-lock)?\.json$|^tooling\/(rules-release|verify-docs-and-locks)\.mjs$|^engine\/content-filter\/lists\/|\.md$|^docs\/|^engine\/cobalt\/upstream\.lock$|^engine\/cobalt\/patches\/)/, commands: ['npm run verify:docs'] },
  {
    id: 'typescript',
    pattern: /^(core\/|modules\/|tests\/|tooling\/.*\.(mjs|d\.mts)$|package(-lock)?\.json$|tsconfig\.json$|\.oxlintrc\.json$|vitest\.config\.ts$)/,
    commands: ['npm run typecheck', 'npm run lint', 'npm test', 'npm run build:modules'],
  },
  {
    id: 'content-filter',
    pattern: /^engine\/content-filter\//,
    commands: ['(cd engine/content-filter && cargo test)'],
  },
  {
    id: 'patches',
    pattern: /^engine\/cobalt\/(patches\/|upstream\.lock$)/,
    commands: [
      'apply every patch in SERIES with `git apply --cached` against the locked upstream commit (see build-audit skill)',
      'python3 tooling/test-native-java-logic.py',
    ],
  },
  { id: 'shell', pattern: /\.sh$/, commands: ['bash -n <script>', 'shellcheck <script>'] },
  {
    id: 'python',
    pattern: /\.py$/,
    commands: ['python3 tooling/test-verify-cobalt-apk.py', 'python3 tooling/test-native-java-logic.py'],
  },
  { id: 'workflows', pattern: /^\.github\/workflows\//, commands: ['actionlint'] },
  {
    id: 'release',
    pattern: /^(\.github\/workflows\/release-apk\.yml|tooling\/test-release-promotion\.py)$/,
    commands: ['python3 tooling/test-release-promotion.py', 'npx vitest run tests/regression/release-mirror-contract.test.ts'],
  },
  {
    id: 'adb-redaction',
    pattern: /^tooling\/(adb-log-redact\.sed|collect-tv-diagnostics\.sh|measure-tv-baseline\.sh|test-adb-log-redaction\.sh)$/,
    commands: ['bash tooling/test-adb-log-redaction.sh'],
  },
];

/**
 * @param {readonly string[]} files repository-relative paths
 * @returns {import('./plan-validation.d.mts').ValidationPlan}
 */
export function planValidation(files) {
  const changed = [...new Set(files.map((f) => f.trim()).filter(Boolean))].sort();
  const native = changed.filter((f) => NATIVE_INPUTS.some((p) => p.test(f)));
  const rules = changed.filter((f) => RULE_INPUTS.some((p) => p.test(f)));
  const bundle = changed.filter((f) => !native.includes(f) && BUNDLE_INPUTS.some((p) => p.test(f)));
  const checks = CHECKS.filter((c) => changed.some((f) => c.pattern.test(f))).map((c) => ({
    id: c.id,
    commands: c.commands,
    files: changed.filter((f) => c.pattern.test(f)),
  }));
  /** @type {import('./plan-validation.d.mts').ApkImpact} */
  const apk = native.length > 0 ? 'native' : bundle.length > 0 ? 'bundle' : rules.length > 0 ? 'rules' : 'none';
  return { files: changed, checks, apk, nativeInputs: native, bundleInputs: bundle, ruleInputs: rules };
}

const DECISION = {
  none: 'No engine build is required by this diff. Verify that an APK exists for the intended revision and configuration before device testing.',
  rules:
    'Rule data only. Do not dispatch cobalt-engine: after merge the fluxshield-rules workflow signs and publishes the list, and TVs activate it without a new APK. The bundled copy refreshes with the next APK.',
  bundle:
    'No engine rebuild is required. Dispatch cobalt-engine (full-apk) only once the batch is closed and needs device validation; native outputs are unchanged.',
  native:
    'Engine inputs changed. Dispatch cobalt-engine (full-apk) once, after local checks pass and the batch is closed and pushed. Do not re-dispatch for later small edits; collect them into the next batch.',
};

/** @param {import('./plan-validation.d.mts').ValidationPlan} plan */
export function formatPlan(plan, markdown = false) {
  const h = (text) => (markdown ? `### ${text}` : `== ${text}`);
  const lines = [h('Validation plan'), `Changed files: ${plan.files.length}`, ''];
  lines.push(h('Local checks'));
  if (plan.checks.length === 0) lines.push('- none');
  for (const check of plan.checks) {
    lines.push(`- ${check.id} (${check.files.length} files): ${check.commands.join('; ')}`);
  }
  lines.push('', h(`Engine build: ${plan.apk}`), DECISION[plan.apk]);
  for (const f of plan.nativeInputs) lines.push(`- native input: ${f}`);
  return lines.join('\n');
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

/** Readiness for a dispatch: a clean tree whose HEAD is already on the remote branch. */
function readiness() {
  const notes = [];
  if (git(['status', '--porcelain']) !== '') notes.push('working tree has uncommitted changes');
  let upstream = '';
  try {
    upstream = git(['rev-parse', '@{u}']);
  } catch {
    notes.push('branch has no upstream');
  }
  if (upstream && upstream !== git(['rev-parse', 'HEAD'])) notes.push('HEAD differs from its remote branch');
  return notes;
}

function main() {
  const { values } = parseArgs({
    options: { base: { type: 'string', default: 'origin/main' }, markdown: { type: 'boolean', default: false } },
  });
  // Committed and uncommitted changes since the merge base, plus untracked files.
  const mergeBase = git(['merge-base', values.base, 'HEAD']);
  const files = [
    ...git(['diff', '--name-only', mergeBase]).split('\n'),
    ...git(['ls-files', '--others', '--exclude-standard']).split('\n'),
  ];
  const plan = planValidation(files);
  console.log(formatPlan(plan, values.markdown));
  if (plan.apk !== 'none' && process.env.GITHUB_ACTIONS !== 'true') {
    const notes = readiness();
    console.log(notes.length === 0 ? 'Ready to dispatch.' : `Not ready to dispatch: ${notes.join('; ')}.`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
