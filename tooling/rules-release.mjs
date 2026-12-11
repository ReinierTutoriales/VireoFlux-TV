#!/usr/bin/env node
// Signs FluxShield rule releases for the signed rule channel (ADR 0004).
//
//   keygen --private-out <file>                     new Ed25519 key; prints the public anchor line
//   sign --rules <file> --out <dir> [--generation <n>] (--key-file <pem> | key in RULES_SIGNING_KEY)
//   verify --dir <dir> --anchors <file>             checks a signed release directory
//
// A release directory holds rules.manifest, rules.manifest.sig (64 raw bytes) and
// rules-<generation>.txt. The private key never belongs in the repository.
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const MAX_RULES_BYTES = 2 * 1024 * 1024;
const HEADER = 'vireoflux-rules 1';
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Rule syntax a list needs, mirroring the native parser (`RULES_GRAMMAR` in
 * engine/content-filter/src/channel.rs): 3 when a prune rule uses `unless`, 2 when one compares
 * with option items (`=@`), otherwise 1. Engines that read an older grammar reject the manifest before downloading.
 * @param {Buffer} rules
 */
export function requiredGrammar(rules) {
  const lines = rules
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('!vf-prune '));
  if (lines.some((line) => /\sunless\s+\S+$/.test(line))) return 3;
  return lines.some((line) => /(?:^|[^>])=@(?:\s|$)/.test(line)) ? 2 : 1;
}

/** @param {Buffer} rules @param {bigint} generation */
export function buildManifest(rules, generation) {
  if (rules.length === 0 || rules.length > MAX_RULES_BYTES) {
    throw new Error(`rule size ${rules.length} is outside 1..${MAX_RULES_BYTES}`);
  }
  if (generation < 1n || generation > 0xffffffffffffffffn) {
    throw new Error('generation must be a positive 64-bit integer');
  }
  // Publish only the scoped CSS selectors that the TV's cosmetic adapter can apply.
  for (const raw of rules.toString('utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('!')) continue;
    const cosmetic = /^([^#]*)#([@$?%]?)#(.*)$/.exec(line);
    if (!cosmetic) continue;
    const [, domains, kind, selector] = cosmetic;
    if (!domains || (kind !== '' && kind !== '@') ||
        !/^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?:,(?:[a-z0-9-]+\.)+[a-z0-9-]+)*$/i.test(domains) ||
        !/^[.#]?[a-z_][a-z0-9_-]*$/i.test(selector)) {
      throw new Error('Unsupported TV cosmetic rule: ' + line);
    }
  }
  const sha256 = crypto.createHash('sha256').update(rules).digest('hex');
  const grammar = requiredGrammar(rules);
  // Grammar 1 is written by omission, so lists every engine reads keep the original format.
  const grammarLine = grammar > 1 ? `grammar ${grammar}\n` : '';
  return Buffer.from(
    `${HEADER}\ngeneration ${generation}\nsize ${rules.length}\nsha256 ${sha256}\n${grammarLine}`,
    'ascii',
  );
}

/** @param {Buffer} manifest @param {crypto.KeyObject} privateKey */
export function signManifest(manifest, privateKey) {
  return crypto.sign(null, manifest, privateKey);
}

/** @param {crypto.KeyObject} publicKey */
export function publicKeyHex(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return der.subarray(SPKI_ED25519_PREFIX.length).toString('hex');
}

/** @param {string} text one 64-digit lowercase hex key per line, `#` comments */
export function parseAnchors(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{64}$/.test(line))
    .map((hex) =>
      crypto.createPublicKey({
        key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(hex, 'hex')]),
        format: 'der',
        type: 'spki',
      }),
    );
}

/**
 * Verifies a release directory the way the TV does: signature, canonical manifest, size, digest.
 * @returns {{ generation: bigint, file: string }}
 */
export function verifyRelease(dir, anchors) {
  const manifest = fs.readFileSync(path.join(dir, 'rules.manifest'));
  const signature = fs.readFileSync(path.join(dir, 'rules.manifest.sig'));
  if (signature.length !== 64 || !anchors.some((key) => crypto.verify(null, manifest, key, signature))) {
    throw new Error('manifest signature is not trusted');
  }
  const match =
    /^vireoflux-rules 1\ngeneration ([1-9]\d*)\nsize ([1-9]\d*)\nsha256 ([0-9a-f]{64})\n(?:grammar ([2-9]|[1-9]\d+)\n)?$/.exec(
      manifest.toString('ascii'),
    );
  if (!match) throw new Error('manifest is not canonical');
  const [, generation = '', size = '', sha256 = '', grammar = '1'] = match;
  const file = `rules-${generation}.txt`;
  const rules = fs.readFileSync(path.join(dir, file));
  if (rules.length !== Number(size)) throw new Error('rule size does not match the manifest');
  if (crypto.createHash('sha256').update(rules).digest('hex') !== sha256) {
    throw new Error('rule digest does not match the manifest');
  }
  if (Number(grammar) !== requiredGrammar(rules)) {
    throw new Error('manifest grammar does not match the rule syntax');
  }
  return { generation: BigInt(generation), file };
}

function loadPrivateKey(keyFile) {
  const pem = keyFile ? fs.readFileSync(keyFile, 'utf8') : process.env.RULES_SIGNING_KEY;
  if (!pem) throw new Error('pass --key-file or set RULES_SIGNING_KEY');
  const key = crypto.createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('signing key must be Ed25519');
  return key;
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'private-out': { type: 'string' },
      rules: { type: 'string' },
      out: { type: 'string' },
      generation: { type: 'string' },
      'key-file': { type: 'string' },
      dir: { type: 'string' },
      anchors: { type: 'string' },
    },
  });
  const [command] = positionals;
  if (command === 'keygen') {
    const out = values['private-out'];
    if (!out) throw new Error('--private-out is required');
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    console.log(publicKeyHex(publicKey));
  } else if (command === 'sign') {
    if (!values.rules || !values.out) throw new Error('--rules and --out are required');
    const rules = fs.readFileSync(values.rules);
    const generation = BigInt(values.generation ?? Math.floor(Date.now() / 1000));
    const manifest = buildManifest(rules, generation);
    const signature = signManifest(manifest, loadPrivateKey(values['key-file']));
    fs.mkdirSync(values.out, { recursive: true });
    fs.writeFileSync(path.join(values.out, `rules-${generation}.txt`), rules);
    fs.writeFileSync(path.join(values.out, 'rules.manifest'), manifest);
    fs.writeFileSync(path.join(values.out, 'rules.manifest.sig'), signature);
    console.log(`Signed generation ${generation} (${rules.length} bytes).`);
  } else if (command === 'verify') {
    if (!values.dir || !values.anchors) throw new Error('--dir and --anchors are required');
    const anchors = parseAnchors(fs.readFileSync(values.anchors, 'utf8'));
    const { generation, file } = verifyRelease(values.dir, anchors);
    console.log(`Verified generation ${generation} (${file}).`);
  } else {
    throw new Error('usage: rules-release.mjs keygen|sign|verify (see header)');
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
