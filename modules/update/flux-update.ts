import { isRecord } from '../../core/validation/media-input.js';
import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { FetchLike } from '../playback/smart-skip.js';

export type SupportedAbi = 'arm64-v8a' | 'armeabi-v7a' | 'x86';

export interface ReleaseUpdateInfo {
  readonly version: string;
  readonly releaseNotes: string;
  readonly assetName: string;
  readonly assetUrl: string;
  readonly sha256: string;
}

export interface UpdateCheckResult {
  readonly status: 'up_to_date' | 'update_available' | 'no_compatible_apk' | 'not_modified' | 'disabled' | 'error';
  readonly update?: ReleaseUpdateInfo;
  readonly availableVersion?: string;
  readonly reason?: string;
}

export const GITHUB_RELEASE_API =
  'https://api.github.com/repos/ReinierTutoriales/VireoPlayTV/releases/latest';
export const CHANNEL_RELEASE_URL =
  'https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/latest-release.json';
const RELEASE_DOWNLOAD_ROOT = 'https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/';
const MAX_APK_BYTES = 256 * 1024 * 1024;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * FluxUpdate: checks official VireoPlayTV GitHub Releases conditionally with ETag caching,
 * exponential backoff, anti-downgrade verification, and SHA-256 asset validation.
 * Never exposes APK installation to web content.
 */
export class FluxUpdateModule implements FeatureModule {
  public readonly id = 'flux-update';

  private readonly config: ConfigurationStore;
  /** Installed version reported by native, or null until it is known. */
  private readonly currentVersion: string | null;
  /** Null when native did not report the installed ABI: then no APK is offered. */
  private readonly abi: SupportedAbi | null;
  private readonly fetchFn: FetchLike;
  private readonly nowMs: () => number;

  private enabled = false;
  private disposed = false;
  private apiCachedEtag: string | null = null;
  private apiCachedResult: UpdateCheckResult | null = null;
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
    this.disposed = true;
    this.disable();
    this.apiCachedEtag = null;
    this.apiCachedResult = null;
    this.cachedResult = null;
  }

  /** What the last answered check found and when, or null before the first; and whether one failed since. */
  public getState(): { readonly result: UpdateCheckResult | null; readonly checkedAtMs: number; readonly failed: boolean } {
    return {
      result: this.cachedResult,
      checkedAtMs: this.cacheExpiresAtMs - CACHE_TTL_MS,
      failed: this.consecutiveFailures > 0,
    };
  }

  /** `manual` is a check the user asked for; it does not need automatic checks to be on. */
  public async checkForUpdate(callerSignal?: AbortSignal, manual = false): Promise<UpdateCheckResult> {
    const settings = this.config.get().update;
    if (this.disposed || (!manual && (!this.enabled || !settings.enabled || !settings.autoCheck))) {
      return { status: 'disabled' };
    }
    if (callerSignal?.aborted) return { status: 'error', reason: 'Aborted' };
    const currentVersion = this.currentVersion;
    if (currentVersion === null) {
      return { status: 'error', reason: 'Installed version unknown' };
    }

    const now = this.nowMs();
    // A manual check asks again immediately, even during a background backoff window.
    if (!manual && this.cachedResult && now < this.cacheExpiresAtMs) {
      return this.cachedResult;
    }
    if (!manual && now < this.backoffUntilMs) {
      return { status: 'error', reason: 'Update check in backoff window' };
    }

    // A scheduled check must not interrupt an update check the user is waiting for.
    if (!manual && this.activeController) {
      return { status: 'disabled' };
    }
    this.activeController?.abort();
    const controller = new AbortController();
    this.activeController = controller;
    const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal;

    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
      };
      if (this.apiCachedEtag && this.apiCachedResult) {
        headers['If-None-Match'] = this.apiCachedEtag;
      }

      let primaryStatus: number | null = null;
      try {
        const response = await this.fetchFn(GITHUB_RELEASE_API, {
          method: 'GET',
          signal,
          headers,
        });

        if (signal.aborted) {
          return { status: 'error', reason: 'Aborted' };
        }

        if (response.status === 304 && this.apiCachedResult) {
          this.cacheExpiresAtMs = this.nowMs() + CACHE_TTL_MS;
          this.cachedResult = this.apiCachedResult;
          this.resetFailures();
          if (this.apiCachedResult.status === 'no_compatible_apk') return this.apiCachedResult;
          return {
            status: 'not_modified',
            ...(this.apiCachedResult.update ? { update: this.apiCachedResult.update } : {}),
          };
        }

        // GitHub REST API is authoritative when it answers 404 (no published stable release).
        if (response.status === 404) {
          return this.cacheApiOutcome({ status: 'up_to_date' }, null);
        }

        if (response.ok) {
          const payload: unknown = await response.json();
          if (signal.aborted) return { status: 'error', reason: 'Aborted' };
          const parsed = parseReleasePayload(payload, currentVersion, this.abi);
          if (parsed.status === 'error') {
            this.recordFailure();
            return parsed;
          }
          return this.cacheApiOutcome(parsed, response.headers.get('etag'));
        }

        primaryStatus = response.status;
      } catch {
        if (signal.aborted) {
          return { status: 'error', reason: 'Aborted' };
        }
      }

      // Unauthenticated api.github.com shares a 60 req/h IP quota behind ISP CGNAT (HTTP 403/429).
      // Fall back to the release metadata mirrored on rules-channel when primary API is unreachable.
      if (primaryStatus === null || primaryStatus === 403 || primaryStatus === 429 || primaryStatus >= 500) {
        const fallback = await this.tryChannelFallback(signal, currentVersion);
        if (signal.aborted) return { status: 'error', reason: 'Aborted' };
        if (fallback !== null) {
          return this.cacheOutcome(fallback);
        }
      }

      this.recordFailure();
      return {
        status: 'error',
        reason: primaryStatus !== null ? `HTTP ${primaryStatus}` : 'Network error',
      };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }

  private async tryChannelFallback(
    signal: AbortSignal,
    currentVersion: string,
  ): Promise<UpdateCheckResult | null> {
    try {
      const response = await this.fetchFn(CHANNEL_RELEASE_URL, {
        method: 'GET',
        signal,
        headers: { Accept: 'application/json' },
      });
      if (signal.aborted) return null;
      // When the primary API failed, a missing mirror (404) cannot prove the app is up to date.
      if (!response.ok) return null;
      const payload: unknown = await response.json();
      const parsed = parseReleasePayload(payload, currentVersion, this.abi);
      return parsed.status === 'error' ? null : parsed;
    } catch {
      return null;
    }
  }

  private cacheApiOutcome(result: UpdateCheckResult, etag: string | null): UpdateCheckResult {
    this.apiCachedResult = result;
    this.apiCachedEtag = etag;
    return this.cacheOutcome(result);
  }

  private cacheOutcome(result: UpdateCheckResult): UpdateCheckResult {
    this.resetFailures();
    this.cachedResult = result;
    this.cacheExpiresAtMs = this.nowMs() + CACHE_TTL_MS;
    return result;
  }

  private resetFailures(): void {
    this.consecutiveFailures = 0;
    this.backoffUntilMs = 0;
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

  const rawTag = payload['tag_name'];
  if (typeof rawTag !== 'string' || !rawTag.startsWith('v') || !isValidSemver(rawTag.slice(1))) {
    return { status: 'error', reason: 'Invalid semantic version' };
  }
  const candidateVersion = rawTag.slice(1);
  if (compareSemver(candidateVersion, currentVersion) <= 0) {
    return { status: 'up_to_date' };
  }
  if (payload['draft'] !== false || payload['prerelease'] !== false) {
    return { status: 'error', reason: 'Missing stable release flags' };
  }

  // Without the installed ABI no APK can be shown to install over this one.
  if (abi === null) {
    return { status: 'error', reason: 'Installed ABI unknown' };
  }
  const body = typeof payload['body'] === 'string' ? payload['body'] : '';
  const assets = Array.isArray(payload['assets']) ? payload['assets'] : [];
  // Match the exact artifact contract used by release-apk and the Android installer.
  const expectedName = `VireoPlayTV-${candidateVersion}-${abi}-gold.apk`;
  const expectedUrl = `${RELEASE_DOWNLOAD_ROOT}${rawTag}/${expectedName}`;
  for (const asset of assets) {
    if (!isRecord(asset) || asset['name'] !== expectedName) continue;
    const size = asset['size'];
    if (asset['browser_download_url'] !== expectedUrl ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_APK_BYTES) {
      return { status: 'error', reason: 'Invalid APK release metadata' };
    }
    const shaMatch = body.match(new RegExp(`^([0-9a-f]{64})[ \\t]+${escapeRegex(expectedName)}[ \\t]*\\r?$`, 'im'));
    if (!shaMatch?.[1]) {
      return { status: 'error', reason: 'Missing SHA-256 verification digest for APK asset' };
    }
    return {
      status: 'update_available',
      update: {
        version: candidateVersion,
        releaseNotes: body.slice(0, 1024),
        assetName: expectedName,
        assetUrl: expectedUrl,
        sha256: shaMatch[1].toLowerCase(),
      },
    };
  }

  return { status: 'no_compatible_apk', availableVersion: candidateVersion };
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
  return /^\d{1,5}\.\d{1,2}\.\d{1,2}$/.test(v);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
