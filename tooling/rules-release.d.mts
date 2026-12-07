import type { KeyObject } from 'node:crypto';

export const MAX_RULES_BYTES: number;
export function requiredGrammar(rules: Buffer): 1 | 2;
export function buildManifest(rules: Buffer, generation: bigint): Buffer;
export function signManifest(manifest: Buffer, privateKey: KeyObject): Buffer;
export function publicKeyHex(publicKey: KeyObject): string;
export function parseAnchors(text: string): KeyObject[];
export function verifyRelease(dir: string, anchors: readonly KeyObject[]): { generation: bigint; file: string };
