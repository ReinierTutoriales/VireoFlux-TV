import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { FetchLike } from '../playback/smart-skip.js';

export type SupportedAbi = 'arm64-v8a' | 'armeabi-v7a' | 'x86';
const ALL_ABIS: readonly SupportedAbi[] = ['arm64-v8a', 'armeabi-v7a', 'x86'];

export interface ReleaseUpdateInfo {
  readonly version: string;
  readonly releaseNotes: string;
  readonly assetName: string;
  readonly assetUrl: string;
  readonly sha256: string;
}

export interface UpdateCheckResult {
  readonly status: 'up_to_date' | 'update_available' | 'not_modified' | 'disabled' | 'error';
  readonly update?: ReleaseUpdateInfo;
  readonly reason?: string;
}

const GITHUB_RELEASE_API =
  'https://api.github.com/repos/ReinierTutoriales/VireoFlux-TV/releases/latest';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * FluxUpdate: checks official VireoFlux TV GitHub Releases conditionally with ETag caching,
 * exponential backoff, anti-downgrade verification, and SHA-256 asset validation.
 * Never exposes APK installation to web content.
 */
export class FluxUpdateModule implements FeatureModule {
  public readonly id = 'flux-update';
  public readonly canInstallFromWeb = false as const;

  private readonly config: ConfigurationStore;
  /** Installed version reported by native, or null until it is known. */
  private readonly currentVersion: string | null;
  /** Null when native did not report the installed ABI: then no ABI-specific APK is offered. */
  private readonly abi: SupportedAbi | null;
  private readonly fetchFn: FetchLike;
  private readonly nowMs: () => number;

  private enabled = false;
  private cachedEtag: string | null = null;
  private cachedResult: UpdateCheckResult | null = null;
  private cacheExpiresAtMs = 0;
  private consecutiveFailures = 0;
  private backoffUntilMs = 0;
  private activeController: AbortController | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    /** Installed version; without it no release can be compared, so none is offered. */
    readonly currentVersion?: string;
    readonly abi?: SupportedAbi;
    readonly fetchFn?: FetchLike;
    readonly nowMs?: () => number;
  }) {
    this.config = deps.config;
    this.currentVersion =
      deps.currentVersion !== undefined && isValidSemver(deps.currentVersion) ? deps.currentVersion : null;
    this.abi = deps.abi ?? null;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  public initialize(): void {
    // Update checks run out-of-band on demand or after startup settles.
  }

  public enable(): void {
    this.enabled = true;
  }

  public disable(): void {
    this.enabled = false;
    this.activeController?.abort();
    this.activeController = null;
  }

  public dispose(): void {
    this.disable();
    this.cachedResult = null;
    this.cachedEtag = null;
  }

  /** `manual` is a check the user asked for; it does not need automatic checks to be on. */
  public async checkForUpdate(callerSignal?: AbortSignal, manual = false): Promise<UpdateCheckResult> {
    const settings = this.config.get().update;
    if (!this.enabled || !settings.enabled || (!manual && !settings.autoCheck)) {
      return { status: 'disabled' };
    }
    const currentVersion = this.currentVersion;
    if (currentVersion === null) {
      return { status: 'error', reason: 'Installed version unknown' };
    }

    const now = this.nowMs();
    // A manual check asks GitHub again; the ETag keeps it a conditional request.
    if (!manual && this.cachedResult && now < this.cacheExpiresAtMs) {
      return this.cachedResult;
    }
    if (now < this.backoffUntilMs) {
      return { status: 'error', reason: 'Update check in backoff window' };
    }

    this.activeController?.abort();
    const controller = new AbortController();
    this.activeController = controller;
    const onAbort = (): void => controller.abort();
    callerSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (this.cachedEtag) {
        headers['If-None-Match'] = this.cachedEtag;
      }

      const response = await this.fetchFn(GITHUB_RELEASE_API, {
        method: 'GET',
        signal: controller.signal,
        headers,
      });

      if (controller.signal.aborted) {
        return { status: 'error', reason: 'Aborted' };
      }

      if (response.status === 304 && this.cachedResult) {
        this.cacheExpiresAtMs = this.nowMs() + CACHE_TTL_MS;
        this.consecutiveFailures = 0;
        return { status: 'not_modified', ...(this.cachedResult.update ? { update: this.cachedResult.update } : {}) };
      }

      // GitHub answers 404 for releases/latest while the repository has no stable release; only
      // prereleases such as the signed rule channel exist. There is nothing to offer.
      if (response.status === 404) {
        const none: UpdateCheckResult = { status: 'up_to_date' };
        this.consecutiveFailures = 0;
        this.cachedResult = none;
        this.cacheExpiresAtMs = this.nowMs() + CACHE_TTL_MS;
        return none;
      }

      if (!response.ok) {
        this.recordFailure();
        return { status: 'error', reason: `HTTP ${response.status}` };
      }

      const etag = response.headers.get('etag');
      if (etag) {
        this.cachedEtag = etag;
      }

      const payload: unknown = await response.json();
      const parsed = parseReleasePayload(payload, currentVersion, this.abi);
      this.consecutiveFailures = 0;
      this.cachedResult = parsed;
      this.cacheExpiresAtMs = this.nowMs() + CACHE_TTL_MS;
      return parsed;
    } catch {
      if (!controller.signal.aborted) {
        this.recordFailure();
      }
      return { status: 'error', reason: 'Network error' };
    } finally {
      callerSignal?.removeEventListener('abort', onAbort);
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }

  private recordFailure(): void {
    this.consecutiveFailures = Math.min(6, this.consecutiveFailures + 1);
    const delayMs = Math.min(600_000, 2000 * 2 ** (this.consecutiveFailures - 1));
    this.backoffUntilMs = this.nowMs() + delayMs;
  }
}

function parseReleasePayload(
  payload: unknown,
  currentVersion: string,
  abi: SupportedAbi | null,
): UpdateCheckResult {
  if (!isRecord(payload)) {
    return { status: 'error', reason: 'Invalid release payload' };
  }
  if (payload['draft'] === true || payload['prerelease'] === true) {
    return { status: 'up_to_date' };
  }

  const rawTag = typeof payload['tag_name'] === 'string' ? payload['tag_name'].trim() : '';
  const candidateVersion = rawTag.replace(/^v/, '');
  if (!isValidSemver(candidateVersion) || !isValidSemver(currentVersion)) {
    return { status: 'error', reason: 'Invalid semantic version' };
  }
  if (compareSemver(candidateVersion, currentVersion) <= 0) {
    return { status: 'up_to_date' };
  }

  const body = typeof payload['body'] === 'string' ? payload['body'] : '';
  const assets = Array.isArray(payload['assets']) ? payload['assets'] : [];

  for (const asset of assets) {
    if (!isRecord(asset)) continue;
    const name = typeof asset['name'] === 'string' ? asset['name'] : '';
    const url = typeof asset['browser_download_url'] === 'string' ? asset['browser_download_url'] : '';
    // An APK for another ABI would not install over this one; with the ABI unknown, only an APK
    // that names no ABI qualifies.
    const matchesAbi = abi !== null ? name.includes(abi) : !ALL_ABIS.some((token) => name.includes(token));
    if (!name.endsWith('.apk') || !matchesAbi) {
      continue;
    }
    if (!url.startsWith('https://github.com/ReinierTutoriales/VireoFlux-TV/releases/download/')) {
      continue;
    }
    const shaMatch = body.match(new RegExp(`([0-9a-f]{64})\\s+${escapeRegex(name)}`, 'i'));
    if (!shaMatch?.[1]) {
      return { status: 'error', reason: 'Missing SHA-256 verification digest for APK asset' };
    }
    return {
      status: 'update_available',
      update: {
        version: candidateVersion,
        releaseNotes: body.slice(0, 1024),
        assetName: name,
        assetUrl: url,
        sha256: shaMatch[1].toLowerCase(),
      },
    };
  }

  return { status: 'up_to_date' };
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isValidSemver(v: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(v);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
