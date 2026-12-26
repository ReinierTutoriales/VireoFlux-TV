#!/usr/bin/env node
// FluxShield upstream rule watch (ADR 0006). Compares the YouTube rules of the reference filter
// lists with the reviewed set in engine/content-filter/upstream/youtube-rules.lock.json.
//
//   check [--from-dir <dir>]        exit 0 when upstream matches the lock, 1 when review is needed
//   update-lock [--from-dir <dir>]  record the current upstream set; new entries become "pending"
//   verify                          check every lock decision against the packaged rule list
//
// Upstream text is data: it is parsed with string operations only and never executed. Report
// lines are indented so no upstream text can start a GitHub Actions workflow command.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCK_PATH = 'engine/content-filter/upstream/youtube-rules.lock.json';
export const RULES_PATH = 'engine/content-filter/lists/default-rules.txt';
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

const UASSETS = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/';
const EASYLIST = 'https://raw.githubusercontent.com/easylist/easylist/master/';
/**
 * Reference lists: uBlock Origin's own filters plus the EasyList files it enables by default. The
 * files that only hold exceptions for websites are left out: none applied to the TV client.
 */
export const SOURCES = [
  ['ubo/filters.txt', `${UASSETS}filters.txt`],
  ['ubo/quick-fixes.txt', `${UASSETS}quick-fixes.txt`],
  ['ubo/privacy.txt', `${UASSETS}privacy.txt`],
  ['ubo/unbreak.txt', `${UASSETS}unbreak.txt`],
  ['easylist/easylist_specific_block.txt', `${EASYLIST}easylist/easylist_specific_block.txt`],
  ['easylist/easylist_adservers.txt', `${EASYLIST}easylist/easylist_adservers.txt`],
  ['easylist/easylist_thirdparty.txt', `${EASYLIST}easylist/easylist_thirdparty.txt`],
  ['easyprivacy/easyprivacy_specific.txt', `${EASYLIST}easyprivacy/easyprivacy_specific.txt`],
  ['easyprivacy/easyprivacy_general.txt', `${EASYLIST}easyprivacy/easyprivacy_general.txt`],
  ['easyprivacy/easyprivacy_thirdparty.txt', `${EASYLIST}easyprivacy/easyprivacy_thirdparty.txt`],
  ['easyprivacy/easyprivacy_trackingservers_thirdparty.txt', `${EASYLIST}easyprivacy/easyprivacy_trackingservers_thirdparty.txt`],
].map(([id, url]) => ({ id, url }));

const YT_HOST = /^(?:[a-z0-9-]+\.)*(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com)$/;
const YT_RESOURCE = /(?:^|[|./:*])(?:youtube\.com|youtube-nocookie\.com|youtubekids\.com|youtubei|googlevideo\.com|ytimg\.com)/;
/** Hosts of the ad and measurement systems that serve YouTube. Rules for them often name no site. */
const AD_RESOURCE = new RegExp(String.raw`^\|\|(?:(?:[a-z0-9-]+\.)*(?:doubleclick\.net|googlesyndication\.com|`
  + String.raw`googleadservices\.com|googletagservices\.com|2mdn\.net|gvt2\.com|adtrafficquality\.google|`
  + String.raw`(?:imasdk|ogads-pa)\.googleapis\.com|csi\.gstatic\.com|google-analytics\.com|googletagmanager\.com)|(?:adservice|fcmatch)\.google\.|`
  + String.raw`google\.(?:com|\*)/pagead|(?:google|googleapis|gstatic)\.com[^/]*/gen_204|play\.google\.com/log)|^/(?:client|csi|gen)_204\?`);
const DECISIONS = new Set(['adopted', 'covered', 'rejected']);
const PRUNE_SCRIPTLETS = new Set(['json-prune', 'json-prune-fetch-response', 'json-prune-xhr-response']);
const SET_SCRIPTLETS = new Set(['set', 'set-constant']);
const REPLACE_SCRIPTLETS = new Set(['trusted-replace-xhr-response', 'trusted-replace-fetch-response', 'trusted-rpfr']);
const EDIT_SCRIPTLETS = new Set(['json-edit', 'json-edit-fetch-response', 'json-edit-xhr-response']);
const ENDPOINT_STOP = new Set(['propsToMatch', 'list', 'url']);
/** uBlock Origin scriptlet flags that share the path argument; they are not response keys. */
const SCRIPTLET_FLAGS = new Set(['important', 'legacyImportant']);

/** Splits scriptlet arguments on commas that are not escaped as `\,`. */
function scriptletArgs(body) {
  return body.split(/(?<!\\),/).map((a) => a.trim().replace(/^'(.*)'$/s, '$1'));
}

/** Ad-data keys named by a response edit, e.g. `adPlacements` from `"adPlacements"` or a prune path. */
function keysFromPaths(arg) {
  return arg
    .split(/\s+/)
    .map((p) => p.split('.').filter((s) => s && !/^\[.*\]$/.test(s)).pop() ?? '')
    .filter((k) => /^[A-Za-z][A-Za-z0-9_]*$/.test(k) && !SCRIPTLET_FLAGS.has(k));
}
function keyFromLiteral(arg) {
  return /^\/?"([A-Za-z][A-Za-z0-9_]*)/.exec(arg)?.[1];
}
function endpointsFrom(arg) {
  return (arg.replace(/\\./g, ' ').match(/[A-Za-z_]{4,}/g) ?? []).filter((t) => !ENDPOINT_STOP.has(t));
}

/**
 * Classifies one filter line. Returns null when the line does not concern the YouTube TV client:
 * comments, other sites, and cosmetic rules for non-TV elements (the TV client renders `ytlr-*`).
 * @param {string} line
 */
export function classify(line) {
  const rule = line.trim();
  if (!rule || rule.startsWith('!') || rule.startsWith('[')) return null;
  const scriptlet = /^([^#]*)#@?#\+js\((.*)\)$/s.exec(rule);
  if (scriptlet) {
    const hosts = (scriptlet[1] ?? '').split(',').filter((h) => h && !h.startsWith('~'));
    if (!hosts.some((h) => YT_HOST.test(h))) return null;
    const [name = '', ...args] = scriptletArgs(scriptlet[2] ?? '');
    let keys = [];
    let endpoints = [];
    if (PRUNE_SCRIPTLETS.has(name)) {
      keys = keysFromPaths(args[0] ?? '');
      const props = args.indexOf('propsToMatch');
      if (props >= 0) endpoints = endpointsFrom(args[props + 1] ?? '');
    } else if (EDIT_SCRIPTLETS.has(name)) {
      keys = [...(args[0] ?? '').matchAll(/\[\?\.([A-Za-z][A-Za-z0-9_]*)\]/g)].map((m) => m[1] ?? '');
      const props = args.indexOf('propsToMatch');
      if (props >= 0) endpoints = endpointsFrom(args[props + 1] ?? '');
    } else if (SET_SCRIPTLETS.has(name) && args[1] === 'undefined') {
      keys = keysFromPaths(args[0] ?? '');
    } else if (REPLACE_SCRIPTLETS.has(name)) {
      const key = keyFromLiteral(args[0] ?? '');
      if (key) keys = [key];
      endpoints = endpointsFrom(args[2] ?? '');
    }
    return { kind: 'scriptlet', rule, keys, endpoints };
  }
  const cosmetic = /^([^#]*)#[@?$]?#(.+)$/s.exec(rule);
  if (cosmetic) {
    if (!/\bytlr/.test(cosmetic[2] ?? '')) return null;
    const hosts = (cosmetic[1] ?? '').split(',').filter((h) => h && !h.startsWith('~'));
    if (hosts.length > 0 && !hosts.some((h) => YT_HOST.test(h))) return null;
    return { kind: 'cosmetic', rule, keys: [], endpoints: [] };
  }
  const dollar = rule.lastIndexOf('$');
  const isRegex = rule.replace(/^@@/, '').startsWith('/');
  const pattern = dollar > 0 && !(isRegex && rule.lastIndexOf('/') > dollar) ? rule.slice(0, dollar) : rule;
  const options = pattern === rule ? '' : rule.slice(dollar + 1);
  const domains = /(?:^|,)domain=([^,]+)/.exec(options)?.[1]?.split('|').filter((d) => !d.startsWith('~')) ?? [];
  const onYoutube = domains.some((d) => YT_HOST.test(d));
  if (domains.length > 0 && !onYoutube) return null;
  if (!onYoutube && !YT_RESOURCE.test(pattern.replace(/\\/g, '')) && !AD_RESOURCE.test(pattern)) return null;
  const replaced = /(?:^|,)replace=\/"?([A-Za-z][A-Za-z0-9_]*)/.exec(options)?.[1];
  return { kind: 'network', rule, keys: replaced ? [replaced] : [], endpoints: [] };
}

/**
 * Extracts the reviewable state of the reference lists.
 * @param {Array<{id: string, text: string}>} sources
 */
export function extract(sources) {
  /** @type {Record<string, string>} */
  const rules = {};
  const keys = new Set();
  const endpoints = new Set();
  let scriptlets = 0;
  for (const { id, text } of sources) {
    for (const line of text.split('\n')) {
      const entry = classify(line);
      if (!entry) continue;
      for (const k of entry.keys) keys.add(k);
      for (const e of entry.endpoints) endpoints.add(e);
      if (entry.kind === 'scriptlet') scriptlets += 1;
      else rules[entry.rule] ??= id;
    }
  }
  return { rules, keys: [...keys].sort(), endpoints: [...endpoints].sort(), scriptlets };
}

/** Differences that need a review. Scriptlet text churn alone is not one: only its keys and endpoints count. */
export function diff(lock, current) {
  const added = (a, b) => a.filter((x) => !b.includes(x));
  const lockRules = Object.keys(lock.rules);
  const nowRules = Object.keys(current.rules);
  const lockKeys = Object.keys(lock.pruneKeys);
  return {
    rulesAdded: added(nowRules, lockRules),
    rulesRemoved: added(lockRules, nowRules),
    keysAdded: added(current.keys, lockKeys),
    keysRemoved: added(lockKeys, current.keys),
    endpointsAdded: added(current.endpoints, lock.scriptletEndpoints),
    endpointsRemoved: added(lock.scriptletEndpoints, current.endpoints),
  };
}

export function hasChanges(d) {
  return Object.values(d).some((list) => list.length > 0);
}

/** Records the current upstream set, keeping existing decisions; new entries are "pending". */
export function updateLock(lock, current, reviewed) {
  /** @type {Record<string, object>} */
  const rules = {};
  for (const rule of Object.keys(current.rules).sort()) {
    rules[rule] = lock.rules[rule] ?? { source: current.rules[rule], decision: 'pending' };
  }
  /** @type {Record<string, object>} */
  const pruneKeys = {};
  for (const key of current.keys) pruneKeys[key] = lock.pruneKeys[key] ?? { decision: 'pending' };
  return { ...lock, reviewed, rules, pruneKeys, scriptletEndpoints: current.endpoints };
}

/** True when a `!vf-prune` line in the packaged list prunes `key`. */
function pruned(rulesText, key) {
  const token = new RegExp(`(?:^| |\\.|\\])${key}(?:[=.>\\s\\[]|$)`);
  return rulesText.split('\n').some((l) => l.startsWith('!vf-prune ') && token.test(l));
}

/**
 * Every upstream YouTube rule and ad-data key needs a decision that the packaged list confirms.
 * @returns {string[]} errors
 */
export function validateLock(lock, rulesText) {
  const samples = new Set(fs.readFileSync(
    new URL('../engine/content-filter/tests/fixtures/network-coverage.tsv', import.meta.url), 'utf8',
  ).trimEnd().split('\n'));
  const errors = [];
  if (lock.schema !== 1) errors.push('schema must equal 1');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lock.reviewed ?? '')) errors.push('reviewed must be YYYY-MM-DD');
  const ids = new Set(SOURCES.map((s) => s.id));
  const lines = new Set(rulesText.split('\n').map((l) => l.trim()));
  for (const [rule, d] of Object.entries(lock.rules ?? {})) {
    if (!ids.has(d.source)) errors.push(`unknown source for ${rule}`);
    if (!DECISIONS.has(d.decision)) errors.push(`${d.decision} decision for ${rule}`);
    else if (d.decision === 'adopted' && !lines.has(d.as)) errors.push(`adopted rule missing from list: ${d.as}`);
    else if (d.decision === 'covered' && classify(rule)?.kind === 'network' && !rule.includes(',replace=')) {
      if (!lines.has(d.as_rule)) errors.push(`covered network rule missing from list: ${rule}`);
      if (!samples.delete(d.sample)) errors.push(`covered network rule needs a unique matcher sample: ${rule}`);
    }
    else if (d.decision !== 'adopted' && !d.note) errors.push(`${d.decision} rule needs a note: ${rule}`);
  }
  for (const [key, d] of Object.entries(lock.pruneKeys ?? {})) {
    if (!DECISIONS.has(d.decision) || d.decision === 'adopted') errors.push(`${d.decision} decision for key ${key}`);
    else if (d.decision === 'covered' && !pruned(rulesText, key)) errors.push(`key ${key} is not pruned by any !vf-prune rule`);
    else if (d.decision === 'rejected' && !d.note) errors.push(`rejected key needs a note: ${key}`);
  }
  if (!Array.isArray(lock.scriptletEndpoints)) errors.push('scriptletEndpoints must be a list');
  return errors;
}

/** Markdown report. Every upstream value is on an indented list line inside backticks. */
export function report(d, current) {
  const safe = (s) => `\`${s.replace(/`/g, "'").replace(/[\r\n]/g, ' ')}\``;
  const out = ['## FluxShield upstream rule watch', ''];
  out.push(hasChanges(d) ? 'Upstream YouTube rules changed. Review and record each decision (ADR 0006).' : 'No reviewable change.');
  const sections = [
    ['New rules', d.rulesAdded], ['Removed rules', d.rulesRemoved],
    ['New ad-data keys pruned upstream', d.keysAdded], ['Keys no longer pruned upstream', d.keysRemoved],
    ['New scriptlet endpoints', d.endpointsAdded], ['Removed scriptlet endpoints', d.endpointsRemoved],
  ];
  for (const [title, list] of sections) {
    if (list.length === 0) continue;
    out.push('', `### ${title}`, ...list.map((x) => `  - ${safe(x)}${current.rules[x] ? ` (${current.rules[x]})` : ''}`));
  }
  out.push('', `Scriptlets seen: ${current.scriptlets} (executable, excluded by policy; only their keys and endpoints are tracked).`);
  return out.join('\n') + '\n';
}

async function fetchSource({ id, url }) {
  const response = await globalThis.fetch(url, { signal: globalThis.AbortSignal.timeout(30_000), redirect: 'error' });
  if (!response.ok) throw new Error(`${id}: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_SOURCE_BYTES) throw new Error(`${id}: larger than ${MAX_SOURCE_BYTES} bytes`);
  return { id, text };
}

async function loadSources(fromDir) {
  if (fromDir) {
    return SOURCES.map(({ id }) => ({ id, text: fs.readFileSync(path.join(fromDir, id), 'utf8') }));
  }
  return Promise.all(SOURCES.map(fetchSource));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { 'from-dir': { type: 'string' } } });
  const command = positionals[0] ?? 'check';
  const lockFile = path.join(root, LOCK_PATH);
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  if (command === 'verify') {
    const errors = validateLock(lock, fs.readFileSync(path.join(root, RULES_PATH), 'utf8'));
    for (const e of errors) console.error(`  - ${e}`);
    process.exitCode = errors.length > 0 ? 1 : 0;
    return;
  }
  const current = extract(await loadSources(values['from-dir']));
  if (command === 'update-lock') {
    const next = updateLock(lock, current, new Date().toISOString().slice(0, 10));
    fs.writeFileSync(lockFile, JSON.stringify(next, null, 2) + '\n');
    console.log(`Recorded ${Object.keys(next.rules).length} rules and ${current.keys.length} keys; fill every "pending" decision.`);
    return;
  }
  if (command !== 'check') throw new Error(`unknown command ${command}`);
  const d = diff(lock, current);
  const text = report(d, current);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  else process.stdout.write(text);
  process.exitCode = hasChanges(d) ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(`  - ${error.message}`);
    process.exitCode = 2;
  });
}
