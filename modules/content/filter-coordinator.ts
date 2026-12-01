import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';

export type FilterResourceType =
  | 'document'
  | 'script'
  | 'xhr'
  | 'image'
  | 'media'
  | 'stylesheet'
  | 'subdocument'
  | 'other';

export interface FilterRequestContext {
  readonly requestUrl: string;
  readonly method?: string;
  readonly sourceOrigin: string;
  readonly resourceType: FilterResourceType;
}

export interface FilterDecision {
  readonly matched: boolean;
  readonly action: 'allow' | 'block';
  readonly generation: number;
}

export interface FilterSnapshotInput {
  readonly rawRulesText: string;
  readonly expectedSha256: string;
}

export interface FilterMatcherBackend {
  evaluate(context: FilterRequestContext): 'allow' | 'block';
}

export type FilterCompilerFactory = (validatedRules: readonly string[]) => FilterMatcherBackend;

const MAX_RULES_BYTES = 2 * 1024 * 1024;
const MAX_RULE_LINES = 50_000;
const MAX_DECISION_CACHE_ENTRIES = 512;

/**
 * Portable generation-aware Content Engine coordinator per docs/FEATURES.md:
 * - Validates snapshot SHA-256 integrity, byte/line budgets, and rejects executable scriptlet injection.
 * - Promotes compiled rule generations atomically and preserves last-known-good generation on failed update.
 * - Keys bounded LRU decision cache by `(generation, settingsFlags, sourceOrigin, resourceType, method, requestUrl)`
 *   so rule updates or setting toggles immediately invalidate stale decisions.
 */
export class ContentFilterCoordinator implements FeatureModule {
  public readonly id = 'content-filter';

  private readonly config: ConfigurationStore;
  private readonly compileBackend: FilterCompilerFactory;
  private readonly decisionCache = new Map<string, FilterDecision>();

  private activeBackend: FilterMatcherBackend | null = null;
  private activeRulesText = '';
  private generation = 0;
  private lastFailureReason: string | null = null;
  private enabled = false;
  private disposed = false;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly compileBackend?: FilterCompilerFactory;
  }) {
    this.config = deps.config;
    this.compileBackend = deps.compileBackend ?? compileBasicDomainMatcher;
  }

  public initialize(): void {
    // Offline baseline loaded explicitly via loadValidatedSnapshot.
  }

  public enable(): void {
    this.enabled = !this.disposed;
  }

  public disable(): void {
    this.enabled = false;
    this.decisionCache.clear();
  }

  public dispose(): void {
    this.disposed = true;
    this.disable();
    this.activeBackend = null;
    this.activeRulesText = '';
  }

  public getGeneration(): number {
    return this.generation;
  }

  public getLastFailureReason(): string | null {
    return this.lastFailureReason;
  }

  public getValidatedRulesText(): string {
    return this.activeRulesText;
  }

  public async loadValidatedSnapshot(snapshot: FilterSnapshotInput): Promise<boolean> {
    if (this.disposed) {
      return false;
    }

    const { rawRulesText, expectedSha256 } = snapshot;
    const bytes = new TextEncoder().encode(rawRulesText);
    const { byteLength } = bytes;
    if (byteLength > MAX_RULES_BYTES) {
      this.lastFailureReason = `Rule snapshot exceeds byte budget (${byteLength} > ${MAX_RULES_BYTES})`;
      return false;
    }

    const actualSha256 = await sha256Hex(bytes);
    if (this.disposed) {
      return false;
    }
    if (actualSha256 !== expectedSha256.toLowerCase()) {
      this.lastFailureReason = 'Rule snapshot SHA-256 integrity mismatch';
      return false;
    }

    const rawLines = rawRulesText.split(/\r?\n/);
    if (rawLines.length > MAX_RULE_LINES) {
      this.lastFailureReason = `Rule snapshot exceeds line budget (${rawLines.length} > ${MAX_RULE_LINES})`;
      return false;
    }

    const sanitizedRules: string[] = [];
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0 || trimmed.startsWith('!') || trimmed.startsWith('[')) {
        continue;
      }
      // Reject unreviewed executable JS / scriptlet injection rules (`##+js(...)`, `#%#`).
      if (trimmed.includes('+js(') || trimmed.includes('#%#') || trimmed.includes('scriptlet')) {
        this.lastFailureReason = 'Rejected executable scriptlet rule in snapshot';
        return false;
      }
      sanitizedRules.push(trimmed);
    }

    try {
      const nextBackend = this.compileBackend(sanitizedRules);
      if (this.disposed) {
        return false;
      }
      // Atomic replacement preserving concurrency safety and invalidating prior generation cache keys.
      this.activeBackend = nextBackend;
      this.activeRulesText = rawRulesText;
      this.generation += 1;
      this.lastFailureReason = null;
      this.decisionCache.clear();
      return true;
    } catch (error) {
      this.lastFailureReason =
        error instanceof Error ? error.message : 'Failed to compile filter snapshot';
      return false;
    }
  }

  public evaluateRequest(context: FilterRequestContext): FilterDecision {
    const filterSettings = this.config.get().contentFilter;
    if (!this.enabled || !filterSettings.enabled || !this.activeBackend || this.generation === 0) {
      return {
        matched: false,
        action: 'allow',
        generation: this.generation,
      };
    }

    const method = context.method || 'GET';
    const cacheKey = JSON.stringify([
      this.generation, filterSettings.cosmeticFiltering, context.sourceOrigin,
      context.resourceType, method, context.requestUrl,
    ]);
    const cached = this.decisionCache.get(cacheKey);
    if (cached) {
      this.decisionCache.delete(cacheKey);
      this.decisionCache.set(cacheKey, cached);
      return cached;
    }

    let verdict: FilterDecision['action'];
    try {
      verdict = this.activeBackend.evaluate(context.method === method ? context : { ...context, method });
    } catch {
      // A transient matcher failure must neither interrupt playback nor enter the cache.
      return { matched: false, action: 'allow', generation: this.generation };
    }
    const decision: FilterDecision = {
      matched: verdict === 'block',
      action: verdict,
      generation: this.generation,
    };

    if (this.decisionCache.size >= MAX_DECISION_CACHE_ENTRIES) {
      const oldestKey = this.decisionCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.decisionCache.delete(oldestKey);
      }
    }
    this.decisionCache.set(cacheKey, decision);
    return decision;
  }
}

/**
 * Deterministic lightweight ABP domain-anchor subset matcher (`||example.com^` and `@@||example.com^`)
 * used for portable TypeScript validation before native `adblock-rust` browser-process FFI is attached.
 */
function compileBasicDomainMatcher(rules: readonly string[]): FilterMatcherBackend {
  const blockedDomains = new Set<string>();
  const exceptionDomains = new Set<string>();

  for (const rule of rules) {
    if (rule.startsWith('@@||') && rule.endsWith('^')) {
      const host = rule.slice(4, -1).toLowerCase();
      if (isValidHostname(host)) {
        exceptionDomains.add(host);
      }
    } else if (rule.startsWith('||') && rule.endsWith('^')) {
      const host = rule.slice(2, -1).toLowerCase();
      if (isValidHostname(host)) {
        blockedDomains.add(host);
      }
    }
  }

  return {
    evaluate(context: FilterRequestContext): 'allow' | 'block' {
      let hostname: string;
      try {
        const parsed = new URL(context.requestUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return 'allow';
        }
        hostname = parsed.hostname.toLowerCase();
      } catch {
        return 'allow';
      }

      if (matchesDomainSet(hostname, exceptionDomains)) {
        return 'allow';
      }
      if (matchesDomainSet(hostname, blockedDomains)) {
        return 'block';
      }
      return 'allow';
    },
  };
}

function matchesDomainSet(hostname: string, set: ReadonlySet<string>): boolean {
  let cursor = hostname;
  while (cursor.length > 0) {
    if (set.has(cursor)) {
      return true;
    }
    const dot = cursor.indexOf('.');
    if (dot === -1) {
      break;
    }
    cursor = cursor.slice(dot + 1);
  }
  return false;
}

function isValidHostname(host: string): boolean {
  return host.length > 0 && host.length <= 253 && /^[a-z0-9.-]+$/.test(host);
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
