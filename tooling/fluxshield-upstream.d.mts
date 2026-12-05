export interface UpstreamSource { id: string; url: string }
export interface ClassifiedRule { kind: 'network' | 'cosmetic' | 'scriptlet'; rule: string; keys: string[]; endpoints: string[] }
export interface Extraction { rules: Record<string, string>; keys: string[]; endpoints: string[]; scriptlets: number }
export interface RuleDecision { source: string; decision: string; as?: string; note?: string }
export interface UpstreamLock {
  schema: number;
  reviewed: string;
  rules: Record<string, RuleDecision>;
  pruneKeys: Record<string, { decision: string; note?: string }>;
  scriptletEndpoints: string[];
}
export interface UpstreamDiff {
  rulesAdded: string[]; rulesRemoved: string[]; keysAdded: string[];
  keysRemoved: string[]; endpointsAdded: string[]; endpointsRemoved: string[];
}
export const LOCK_PATH: string;
export const RULES_PATH: string;
export const MAX_SOURCE_BYTES: number;
export const SOURCES: UpstreamSource[];
export function classify(line: string): ClassifiedRule | null;
export function extract(sources: ReadonlyArray<{ id: string; text: string }>): Extraction;
export function diff(lock: UpstreamLock, current: Extraction): UpstreamDiff;
export function hasChanges(d: UpstreamDiff): boolean;
export function updateLock(lock: UpstreamLock, current: Extraction, reviewed: string): UpstreamLock;
export function validateLock(lock: UpstreamLock, rulesText: string): string[];
export function report(d: UpstreamDiff, current: Extraction): string;
