import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_RULES_BYTES,
  buildManifest,
  parseAnchors,
  publicKeyHex,
  requiredGrammar,
  signManifest,
  verifyRelease,
} from '../../tooling/rules-release.mjs';

const FIXTURES = path.resolve(import.meta.dirname, '../../engine/content-filter/tests/fixtures/channel');

/** Test-only key: seed 0x2a repeated. The Rust fixture test verifies what it signs. */
function fixtureKey(): crypto.KeyObject {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x2a)]);
  return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
}

function release(rules: Buffer, generation: bigint, key = fixtureKey()): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-rules-'));
  const manifest = buildManifest(rules, generation);
  fs.writeFileSync(path.join(dir, `rules-${generation}.txt`), rules);
  fs.writeFileSync(path.join(dir, 'rules.manifest'), manifest);
  fs.writeFileSync(path.join(dir, 'rules.manifest.sig'), signManifest(manifest, key));
  return dir;
}

describe('FluxShield rule release tool', () => {
  it('reproduces the committed fixture byte for byte', () => {
    const rules = fs.readFileSync(path.join(FIXTURES, 'rules.txt'));
    const manifest = buildManifest(rules, 1_733_400_000n);
    expect(manifest).toEqual(fs.readFileSync(path.join(FIXTURES, 'rules.manifest')));
    expect(signManifest(manifest, fixtureKey())).toEqual(fs.readFileSync(path.join(FIXTURES, 'rules.manifest.sig')));
    const grammar2 = fs.readFileSync(path.join(FIXTURES, 'rules-grammar2.txt'));
    const manifest2 = buildManifest(grammar2, 1_733_400_001n);
    expect(manifest2).toEqual(fs.readFileSync(path.join(FIXTURES, 'rules-grammar2.manifest')));
    expect(signManifest(manifest2, fixtureKey())).toEqual(
      fs.readFileSync(path.join(FIXTURES, 'rules-grammar2.manifest.sig')),
    );
    const anchor = publicKeyHex(crypto.createPublicKey(fixtureKey()));
    expect(fs.readFileSync(path.join(FIXTURES, 'test-signing.pub'), 'utf8')).toContain(anchor);
  });

  it('verifies a signed release and rejects tampering or untrusted keys', () => {
    const anchors = parseAnchors(fs.readFileSync(path.join(FIXTURES, 'test-signing.pub'), 'utf8'));
    const dir = release(Buffer.from('||ads.example.test^\n'), 5n);
    expect(verifyRelease(dir, anchors)).toEqual({ generation: 5n, file: 'rules-5.txt' });

    fs.appendFileSync(path.join(dir, 'rules-5.txt'), '!');
    expect(() => verifyRelease(dir, anchors)).toThrow(/size/);

    const other = release(Buffer.from('x\n'), 6n, crypto.generateKeyPairSync('ed25519').privateKey);
    expect(() => verifyRelease(other, anchors)).toThrow(/not trusted/);
  });

  it('announces grammar 3 for lists that use unless rules', () => {
    const rules = Buffer.from('!vf-prune player member adSlots unless ads.fast-forward\n!vf-prune browse element t.id=@ if hidden\n');
    expect(buildManifest(rules, 9n).toString('ascii').endsWith('\ngrammar 3\n')).toBe(true);
  });

  it('announces grammar 2 only for lists that use option item tests', () => {
    const lists = '!vf-prune browse element a.id=@ if channel.hidden\n';
    expect(requiredGrammar(Buffer.from(lists))).toBe(2);
    expect(requiredGrammar(Buffer.from('  ' + lists))).toBe(2);
    expect(requiredGrammar(Buffer.from('!vf-prune browse element a.v>=@ if feed.watched\n'))).toBe(1);
    expect(requiredGrammar(Buffer.from('! comment a=@ b\n||ads.example.test^\n'))).toBe(1);
    // The packaged list carries `unless` player ad rules; the native test checks the same value.
    const packaged = fs.readFileSync(path.resolve(FIXTURES, '../../../lists/default-rules.txt'));
    expect(requiredGrammar(packaged)).toBe(3);

    const anchors = parseAnchors(fs.readFileSync(path.join(FIXTURES, 'test-signing.pub'), 'utf8'));
    const dir = release(Buffer.from(lists), 7n);
    const manifest = fs.readFileSync(path.join(dir, 'rules.manifest'), 'ascii');
    expect(manifest.endsWith('\ngrammar 2\n')).toBe(true);
    expect(manifest.length).toBeLessThanOrEqual(256);
    expect(verifyRelease(dir, anchors)).toEqual({ generation: 7n, file: 'rules-7.txt' });
    expect(buildManifest(Buffer.from('||ads.example.test^\n'), 7n).toString('ascii')).not.toContain('grammar');

    // A manifest that understates the grammar would reach engines that cannot read the list.
    const understated = Buffer.from(manifest.replace('grammar 2\n', ''), 'ascii');
    fs.writeFileSync(path.join(dir, 'rules.manifest'), understated);
    fs.writeFileSync(path.join(dir, 'rules.manifest.sig'), signManifest(understated, fixtureKey()));
    expect(() => verifyRelease(dir, anchors)).toThrow(/grammar/);
  });

  it('refuses manifests outside the native budgets', () => {
    expect(() => buildManifest(Buffer.alloc(0), 1n)).toThrow();
    expect(() => buildManifest(Buffer.from('##.generic'), 1n)).toThrow(/Unsupported TV cosmetic/);
    expect(() => buildManifest(Buffer.from('www.youtube.com##.slot:remove()'), 1n))
      .toThrow(/Unsupported TV cosmetic/);
    expect(buildManifest(Buffer.from('www.youtube.com##ytlr-ad-slot-renderer'), 1n).length)
      .toBeGreaterThan(0);
    expect(() => buildManifest(Buffer.alloc(MAX_RULES_BYTES + 1), 1n)).toThrow();
    expect(() => buildManifest(Buffer.from('a'), 0n)).toThrow();
    expect(() => buildManifest(Buffer.from('a'), 1n << 64n)).toThrow();
    expect(buildManifest(Buffer.from('a'), 1n).length).toBeLessThanOrEqual(256);
  });

  it('ships no production trust anchor until the owner adds one', () => {
    const packaged = fs.readFileSync(path.resolve(FIXTURES, '../../../keys/rules-signing.pub'), 'utf8');
    const testAnchors = fs.readFileSync(path.join(FIXTURES, 'test-signing.pub'), 'utf8');
    for (const line of testAnchors.split('\n').filter((l) => /^[0-9a-f]{64}$/.test(l))) {
      expect(packaged).not.toContain(line);
    }
  });
});
