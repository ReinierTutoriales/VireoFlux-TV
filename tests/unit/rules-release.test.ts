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

  it('refuses manifests outside the native budgets', () => {
    expect(() => buildManifest(Buffer.alloc(0), 1n)).toThrow();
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
