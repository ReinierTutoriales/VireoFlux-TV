import {
  ALL_SPONSOR_CATEGORIES,
  type ConfigurationStore,
  type SkipPolicy,
  type SponsorCategory,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type {
  PlaybackSessionSnapshot,
  PlaybackStateMachine,
} from '../../core/lifecycle/playback-state-machine.js';

/** Phases in which a video is open and can be seeked; not loading, ended or failed. */
const MANUAL_SKIP_PHASES: ReadonlySet<string> = new Set(['playing', 'paused', 'buffering', 'seeking']);

export interface SponsorSegment {
  readonly uuid: string;
  readonly category: SponsorCategory;
  readonly actionType: 'skip' | 'mute' | 'full';
  readonly startSec: number;
  readonly endSec: number;
  readonly policy: SkipPolicy;
}

export interface ManualSkipPrompt {
  readonly sessionId: number;
  readonly segment: SponsorSegment;
}

export interface SkipExecutionRecord {
  readonly sessionId: number;
  readonly videoId: string;
  readonly segmentUuid: string;
  readonly fromSec: number;
  readonly toSec: number;
}

export interface Scheduler {
  nowMs(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
}

const defaultScheduler: Scheduler = {
  nowMs: () => Date.now(),
  setTimer: (cb, delayMs) => setTimeout(cb, delayMs),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface CacheEntry {
  readonly segments: readonly RawValidatedSegment[];
  readonly expiresAtMs: number;
  readonly isNegative: boolean;
}

interface RawValidatedSegment {
  readonly uuid: string;
  readonly category: SponsorCategory;
  readonly actionType: 'skip' | 'mute' | 'full';
  readonly startSec: number;
  readonly endSec: number;
}

const SUPPORTED_CATEGORIES: ReadonlySet<string> = new Set<SponsorCategory>(ALL_SPONSOR_CATEGORIES);

const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 2 * 60 * 1000;
const MAX_CACHE_ENTRIES = 128;
const MIN_SEGMENT_LENGTH_SEC = 0.25;

/**
 * SmartSkip (SponsorBlock) module.
 * - Makes zero network requests when disabled.
 * - Uses SHA-256 4-hex hash-prefix queries to avoid direct videoId URL path disclosure.
 * - Maintains at most one pending timer, recomputed on pause/play/seek/rate/session replacement.
 * - Normalizes compatible overlapping intervals without merging distinct user policies (`auto` vs `manual`).
 */
export class SmartSkipModule implements FeatureModule {
  public readonly id = 'smart-skip';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private readonly fetchFn: FetchLike;
  private readonly scheduler: Scheduler;
  private readonly onSeekTo: (targetTimeSec: number, sessionId: number) => void;
  private readonly onManualPrompt: ((prompt: ManualSkipPrompt) => void) | undefined;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly skippedUuidsInSession = new Set<string>();
  private readonly cleanups: DisposeFn[] = [];

  private activeSegments: readonly SponsorSegment[] = [];
  private activeSessionId = 0;
  private pendingTimer: unknown = null;
  private fetchController: AbortController | null = null;
  private lastSkipRecord: SkipExecutionRecord | null = null;
  private savedSecondsTotal = 0;
  private consecutiveFailures = 0;
  private backoffUntilMs = 0;
  private enabled = false;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
    readonly fetchFn?: FetchLike;
    readonly scheduler?: Scheduler;
    readonly onSeekTo: (targetTimeSec: number, sessionId: number) => void;
    readonly onManualPrompt?: (prompt: ManualSkipPrompt) => void;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
    this.fetchFn = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.scheduler = deps.scheduler ?? defaultScheduler;
    this.onSeekTo = deps.onSeekTo;
    this.onManualPrompt = deps.onManualPrompt;
  }

  public initialize(): void {
    // Defer subscriptions until enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;

    this.cleanups.push(
      this.playback.on('sessionStarted', ({ snapshot, signal }) => {
        void this.handleSessionStarted(snapshot, signal);
      }),
    );
    this.cleanups.push(
      this.playback.on('stateChanged', ({ current }) => {
        this.recomputeSchedule(current);
      }),
    );
    this.cleanups.push(
      this.playback.on('sessionEnded', () => {
        this.resetSessionWork();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        if (JSON.stringify(previous.smartSkip) !== JSON.stringify(current.smartSkip)) {
          if (!current.smartSkip.enabled) {
            this.resetSessionWork();
            return;
          }
          const snap = this.playback.getSnapshot();
          const signal = this.playback.getActiveSignal();
          if (snap.sessionId > 0 && snap.videoId && signal) {
            void this.handleSessionStarted(snap, signal);
          }
        }
      }),
    );

    const snapshot = this.playback.getSnapshot();
    const signal = this.playback.getActiveSignal();
    if (snapshot.sessionId > 0 && snapshot.videoId && signal && this.isEffectiveEnabled(snapshot)) {
      void this.handleSessionStarted(snapshot, signal);
    }
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.resetSessionWork();
  }

  public dispose(): void {
    this.disable();
    this.cache.clear();
  }

  public getSavedSeconds(): number {
    return Math.round(this.savedSecondsTotal * 100) / 100;
  }

  public getActiveSegments(): readonly SponsorSegment[] {
    return this.activeSegments;
  }

  public undoLastSkip(): boolean {
    const record = this.lastSkipRecord;
    const snap = this.playback.getSnapshot();
    if (!record || record.sessionId !== snap.sessionId) {
      return false;
    }
    this.lastSkipRecord = null;
    const restoredDuration = Math.max(0, record.toSec - record.fromSec);
    this.savedSecondsTotal = Math.max(0, this.savedSecondsTotal - restoredDuration);
    // Keep segment UUID in skippedUuidsInSession so immediate auto-skip does not trap user in a loop.
    this.skippedUuidsInSession.add(record.segmentUuid);
    this.onSeekTo(record.fromSec, snap.sessionId);
    return true;
  }

  private isEffectiveEnabled(snapshot: PlaybackSessionSnapshot): boolean {
    if (!this.enabled) {
      return false;
    }
    const settings = this.config.get().smartSkip;
    if (!settings.enabled) {
      return false;
    }
    if (snapshot.channelId && settings.channelAllowlist.includes(snapshot.channelId)) {
      return false;
    }
    return Object.values(settings.categoryPolicies).some((policy) => policy !== 'off');
  }

  private async handleSessionStarted(
    snapshot: PlaybackSessionSnapshot,
    sessionSignal: AbortSignal,
  ): Promise<void> {
    this.resetSessionWork();
    this.activeSessionId = snapshot.sessionId;

    if (!snapshot.videoId || !this.isEffectiveEnabled(snapshot)) {
      return;
    }

    const controller = new AbortController();
    this.fetchController = controller;
    const onAbort = (): void => controller.abort();
    sessionSignal.addEventListener('abort', onAbort, { once: true });

    try {
      const rawSegments = await this.loadSegmentsForVideo(
        snapshot.videoId,
        snapshot.durationSec,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        !this.enabled ||
        this.playback.getSnapshot().sessionId !== snapshot.sessionId
      ) {
        return;
      }
      const policies = this.config.get().smartSkip.categoryPolicies;
      this.activeSegments = normalizeSegmentsByPolicy(rawSegments, policies, snapshot.durationSec);
      this.recomputeSchedule(this.playback.getSnapshot());
    } finally {
      sessionSignal.removeEventListener('abort', onAbort);
    }
  }

  private async loadSegmentsForVideo(
    videoId: string,
    durationSec: number | null,
    signal: AbortSignal,
  ): Promise<readonly RawValidatedSegment[]> {
    const now = this.scheduler.nowMs();
    const cached = this.cache.get(videoId);
    if (cached && cached.expiresAtMs > now) {
      // Refresh LRU ordering.
      this.cache.delete(videoId);
      this.cache.set(videoId, cached);
      return cached.segments;
    }
    if (cached) {
      this.cache.delete(videoId);
    }

    if (now < this.backoffUntilMs) {
      return [];
    }

    return this.fetchByHashPrefix(videoId, durationSec, signal);
  }

  private async fetchByHashPrefix(
    videoId: string,
    durationSec: number | null,
    signal: AbortSignal,
  ): Promise<readonly RawValidatedSegment[]> {
    const prefix = (await sha256Hex(videoId)).slice(0, 4);
    const settings = this.config.get().smartSkip;
    const activeCategories = Object.entries(settings.categoryPolicies)
      .filter(([, policy]) => policy !== 'off')
      .map(([category]) => category);

    if (signal.aborted || activeCategories.length === 0) {
      return [];
    }

    const endpoint = new URL(
      `/api/skipSegments/${encodeURIComponent(prefix)}`,
      settings.apiBaseUrl,
    );
    endpoint.searchParams.set('categories', JSON.stringify(activeCategories));
    endpoint.searchParams.set('actionTypes', JSON.stringify(['skip']));

    try {
      const response = await this.fetchFn(endpoint.toString(), {
        method: 'GET',
        signal,
        headers: { Accept: 'application/json' },
      });

      if (signal.aborted) return [];
      const now = this.scheduler.nowMs();
      if (response.status === 404) {
        this.consecutiveFailures = 0;
        this.putCache(videoId, {
          segments: [],
          expiresAtMs: now + NEGATIVE_TTL_MS,
          isNegative: true,
        });
        return [];
      }

      if (!response.ok) {
        this.recordProviderFailure();
        return [];
      }

      const payload: unknown = await response.json();
      if (signal.aborted) return [];
      const validated = extractMatchingVideoSegments(payload, videoId, durationSec);
      this.consecutiveFailures = 0;
      this.putCache(videoId, {
        segments: validated,
        expiresAtMs: now + POSITIVE_TTL_MS,
        isNegative: validated.length === 0,
      });
      return validated;
    } catch {
      if (!signal.aborted) {
        this.recordProviderFailure();
      }
      return [];
    }
  }

  private recordProviderFailure(): void {
    this.consecutiveFailures = Math.min(6, this.consecutiveFailures + 1);
    const backoffMs = Math.min(60_000, 1000 * 2 ** (this.consecutiveFailures - 1));
    this.backoffUntilMs = this.scheduler.nowMs() + backoffMs;
  }

  private putCache(videoId: string, entry: CacheEntry): void {
    if (this.cache.has(videoId)) {
      this.cache.delete(videoId);
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(videoId, entry);
  }

  private recomputeSchedule(snapshot: PlaybackSessionSnapshot): void {
    this.clearPendingTimer();
    if (
      !this.enabled ||
      snapshot.sessionId === 0 ||
      snapshot.sessionId !== this.activeSessionId ||
      this.activeSegments.length === 0 ||
      snapshot.phase !== 'playing'
    ) {
      return;
    }

    const nowSec = snapshot.currentTimeSec;
    const candidate = this.activeSegments.find(
      (seg) => !this.skippedUuidsInSession.has(seg.uuid) && seg.endSec > nowSec + 0.05,
    );
    if (!candidate) {
      return;
    }

    if (nowSec >= candidate.startSec - 0.02) {
      this.triggerSegment(snapshot, candidate);
      return;
    }

    const rate = snapshot.playbackRate > 0 ? snapshot.playbackRate : 1;
    const deltaMediaSec = candidate.startSec - nowSec;
    const delayMs = Math.max(15, Math.round((deltaMediaSec / rate) * 1000));
    const expectedSessionId = snapshot.sessionId;

    this.pendingTimer = this.scheduler.setTimer(() => {
      this.pendingTimer = null;
      const latest = this.playback.getSnapshot();
      if (
        !this.enabled ||
        latest.sessionId !== expectedSessionId ||
        latest.phase !== 'playing'
      ) {
        return;
      }
      const elapsedSec = deltaMediaSec;
      const estimatedTimeSec = Math.max(latest.currentTimeSec, nowSec + elapsedSec);
      this.triggerSegment(
        { ...latest, currentTimeSec: estimatedTimeSec },
        candidate,
      );
    }, delayMs);
  }

  private triggerSegment(snapshot: PlaybackSessionSnapshot, segment: SponsorSegment): void {
    if (this.skippedUuidsInSession.has(segment.uuid) || !snapshot.videoId) {
      return;
    }
    this.skippedUuidsInSession.add(segment.uuid);

    if (segment.policy === 'manual') {
      this.onManualPrompt?.({
        sessionId: snapshot.sessionId,
        segment,
      });
      this.recomputeSchedule(this.playback.getSnapshot());
      return;
    }

    if (segment.policy === 'auto') {
      this.skipPast(snapshot, segment);
    }
  }

  /**
   * Skips a segment the user accepted from its prompt, with the same undo record and saved time as
   * an automatic skip. Declines when the prompt's video is no longer playing or the segment is over.
   */
  public acceptManualSkip(prompt: ManualSkipPrompt): boolean {
    const snapshot = this.playback.getSnapshot();
    if (
      !this.enabled ||
      !this.config.get().smartSkip.enabled ||
      prompt.sessionId !== snapshot.sessionId ||
      !MANUAL_SKIP_PHASES.has(snapshot.phase)
    ) {
      return false;
    }
    return this.skipPast(snapshot, prompt.segment);
  }

  private skipPast(snapshot: PlaybackSessionSnapshot, segment: SponsorSegment): boolean {
    const fromSec = snapshot.currentTimeSec;
    const toSec = segment.endSec;
    if (!snapshot.videoId || toSec <= fromSec + 0.05) {
      return false;
    }
    this.lastSkipRecord = {
      sessionId: snapshot.sessionId,
      videoId: snapshot.videoId,
      segmentUuid: segment.uuid,
      fromSec,
      toSec,
    };
    if (this.config.get().smartSkip.trackSavedTime) {
      this.savedSecondsTotal += toSec - fromSec;
    }
    this.onSeekTo(toSec, snapshot.sessionId);
    return true;
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer !== null) {
      this.scheduler.clearTimer(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  private resetSessionWork(): void {
    this.clearPendingTimer();
    if (this.fetchController) {
      this.fetchController.abort();
      this.fetchController = null;
    }
    this.activeSegments = [];
    this.activeSessionId = 0;
    this.skippedUuidsInSession.clear();
    this.lastSkipRecord = null;
  }
}

export function normalizeSegmentsByPolicy(
  rawSegments: readonly RawValidatedSegment[],
  policies: Readonly<Record<SponsorCategory, SkipPolicy>>,
  durationSec: number | null,
): readonly SponsorSegment[] {
  const mapped: SponsorSegment[] = [];
  for (const seg of rawSegments) {
    const policy = policies[seg.category];
    if (policy === 'off') {
      continue;
    }
    const clampedEnd = durationSec !== null ? Math.min(seg.endSec, durationSec) : seg.endSec;
    if (clampedEnd - seg.startSec < MIN_SEGMENT_LENGTH_SEC) {
      continue;
    }
    mapped.push({
      ...seg,
      endSec: clampedEnd,
      policy,
    });
  }

  mapped.sort((a, b) => a.startSec - b.startSec || b.endSec - a.endSec);

  // Merge overlapping intervals ONLY when they share the exact same policy (`auto` with `auto`),
  // never collapsing `manual` segments into `auto` skips.
  const normalized: SponsorSegment[] = [];
  for (const seg of mapped) {
    const prev = normalized[normalized.length - 1];
    if (prev && prev.policy === seg.policy && seg.startSec <= prev.endSec + 0.05) {
      normalized[normalized.length - 1] = {
        ...prev,
        endSec: Math.max(prev.endSec, seg.endSec),
      };
    } else {
      normalized.push(seg);
    }
  }
  return normalized;
}

function extractMatchingVideoSegments(
  payload: unknown,
  expectedVideoId: string,
  durationSec: number | null,
): readonly RawValidatedSegment[] {
  if (!Array.isArray(payload)) {
    return [];
  }
  const results: RawValidatedSegment[] = [];
  for (const entry of payload) {
    if (!isRecord(entry) || entry['videoID'] !== expectedVideoId) {
      continue;
    }
    const segments = entry['segments'];
    if (!Array.isArray(segments)) {
      continue;
    }
    for (const rawSeg of segments) {
      if (!isRecord(rawSeg) || results.length >= 64) {
        continue;
      }
      const uuid = typeof rawSeg['UUID'] === 'string' ? rawSeg['UUID'].trim() : '';
      const category = typeof rawSeg['category'] === 'string' ? rawSeg['category'] : '';
      const actionType =
        typeof rawSeg['actionType'] === 'string' ? rawSeg['actionType'] : 'skip';
      const bounds = rawSeg['segment'];
      if (
        uuid.length === 0 ||
        !SUPPORTED_CATEGORIES.has(category) ||
        actionType !== 'skip' ||
        !Array.isArray(bounds) ||
        bounds.length !== 2
      ) {
        continue;
      }
      const startSec = bounds[0];
      const endSec = bounds[1];
      if (
        typeof startSec !== 'number' ||
        typeof endSec !== 'number' ||
        !Number.isFinite(startSec) ||
        !Number.isFinite(endSec) ||
        startSec < 0 ||
        endSec - startSec < MIN_SEGMENT_LENGTH_SEC
      ) {
        continue;
      }
      if (durationSec !== null && startSec >= durationSec) {
        continue;
      }
      results.push({
        uuid,
        category: category as SponsorCategory,
        actionType: 'skip',
        startSec,
        endSec: durationSec !== null ? Math.min(endSec, durationSec) : endSec,
      });
    }
  }
  return results;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
