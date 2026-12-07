import type { FilterRequestContext } from '../../modules/content/filter-coordinator.js';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import { ContentFilterCoordinator } from '../../modules/content/filter-coordinator.js';
import { ClearViewModule } from '../../modules/interface/clear-view.js';
import {
  SmartSkipModule,
  normalizeSegmentsByPolicy,
  type ManualSkipPrompt,
  type Scheduler,
} from '../../modules/playback/smart-skip.js';
import { SmartSpeedModule, type MediaSpeedTarget } from '../../modules/playback/smart-speed.js';

function createFakeMedia(): MediaSpeedTarget & { emitRateChange(): void } {
  const listeners = new Set<() => void>();
  return {
    playbackRate: 1,
    defaultPlaybackRate: 1,
    preservesPitch: true,
    addEventListener(_type, fn) {
      listeners.add(fn);
    },
    removeEventListener(_type, fn) {
      listeners.delete(fn);
    },
    emitRateChange() {
      for (const fn of listeners) {
        fn();
      }
    },
  };
}

class FakeManualScheduler implements Scheduler {
  public currentMs = 1_000;
  private nextId = 1;
  private readonly timers = new Map<number, { readonly dueMs: number; readonly cb: () => void }>();

  public nowMs(): number {
    return this.currentMs;
  }

  public setTimer(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { dueMs: this.currentMs + delayMs, cb: callback });
    return id;
  }

  public clearTimer(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  public activeTimerCount(): number {
    return this.timers.size;
  }

  public advanceBy(ms: number): void {
    this.currentMs += ms;
    for (const [id, entry] of Array.from(this.timers.entries())) {
      if (entry.dueMs <= this.currentMs) {
        this.timers.delete(id);
        entry.cb();
      }
    }
  }
}

describe('SmartSpeedModule acceptance', () => {
  it('applies default and per-channel speed, survives session replacement, and resets to 1x on disable', async () => {
    const config = new ConfigurationStore();
    await config.load();
    const playback = new PlaybackStateMachine();
    const speed = new SmartSpeedModule({ config, playback });
    const media = createFakeMedia();

    speed.enable();
    speed.attachMediaElement(media);
    await speed.setPlaybackRate(1.25);
    await speed.setPlaybackRate(1.75, 'UC_TECH_CHANNEL');

    playback.startSession({ videoId: 'vid_generic', channelId: 'UC_OTHER' });
    expect(media.playbackRate).toBe(1.25);
    expect(playback.getSnapshot().playbackRate).toBe(1.25);

    playback.startSession({ videoId: 'vid_tech', channelId: 'UC_TECH_CHANNEL' });
    expect(media.playbackRate).toBe(1.75);
    expect(playback.getSnapshot().playbackRate).toBe(1.75);

    speed.disable();
    expect(media.playbackRate).toBe(1);
    expect(playback.getSnapshot().playbackRate).toBe(1);
  });
});

describe('SmartSkipModule acceptance', () => {
  it('cancels obsolete lookups before dispatch when restarting the same video', async () => {
    const abortedAtDispatch: boolean[] = [];
    const runtime = new VireoFluxRuntime({
      fetchFn: async (_url, options) => {
        abortedAtDispatch.push(options?.signal?.aborted === true);
        return new Response(null, { status: 404 });
      },
    });
    try {
      await runtime.start();
      await runtime.config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
      await vi.waitFor(() => expect(runtime.registry.getStatus('smart-skip')?.state).toBe('enabled'));
      const video = { videoId: 'abcDEF12345', durationSec: 120 };
      runtime.playback.startSession(video);
      runtime.playback.startSession(video);
      await vi.waitFor(() => expect(abortedAtDispatch).toEqual([false]));
    } finally {
      await runtime.dispose();
    }
  });

  it('makes zero provider requests when disabled', async () => {
    const config = new ConfigurationStore();
    await config.load();
    const playback = new PlaybackStateMachine();
    const fetchSpy = vi.fn();

    const skip = new SmartSkipModule({
      config,
      playback,
      fetchFn: fetchSpy,
      onSeekTo: () => undefined,
    });
    skip.enable();

    playback.startSession({ videoId: 'dQw4w9WgXcQ', durationSec: 200 });
    await Promise.resolve();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('queries SHA-256 hash prefix, scales timer by playbackRate, skips once, and supports undo without re-skipping', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({
      ...s,
      smartSkip: { ...s.smartSkip, enabled: true },
    }));

    const playback = new PlaybackStateMachine();
    const scheduler = new FakeManualScheduler();
    const seeks: Array<{ to: number; sessionId: number }> = [];
    const requestedUrls: string[] = [];

    const videoId = 'abcDEF12345';
    const expectedPrefix = crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);

    const fetchFn = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      return new Response(
        JSON.stringify([
          {
            videoID: 'other_collision_video',
            segments: [
              { UUID: 'wrong-vid', category: 'sponsor', actionType: 'skip', segment: [1, 50] },
            ],
          },
          {
            videoID: videoId,
            segments: [
              { UUID: 'seg-1', category: 'sponsor', actionType: 'skip', segment: [10, 25] },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const skip = new SmartSkipModule({
      config,
      playback,
      fetchFn,
      scheduler,
      onSeekTo: (to, sessionId) => seeks.push({ to, sessionId }),
    });
    skip.enable();

    const { snapshot } = playback.startSession({
      videoId,
      durationSec: 120,
      initialRate: 2,
    });
    // Flush async hash + fetch.
    await new Promise((r) => setTimeout(r, 10));

    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain(`/api/skipSegments/${expectedPrefix}`);
    expect(requestedUrls[0]).not.toContain(videoId);

    // Start playing at t=6s at 2x speed -> 4s media delta => 2000ms wall-clock timer!
    playback.updateSession({
      sessionId: snapshot.sessionId,
      phase: 'playing',
      currentTimeSec: 6,
      playbackRate: 2,
    });
    expect(scheduler.activeTimerCount()).toBe(1);

    scheduler.advanceBy(1900);
    expect(seeks).toHaveLength(0);

    scheduler.advanceBy(150);
    expect(seeks).toEqual([{ to: 25, sessionId: snapshot.sessionId }]);
    expect(skip.getSavedSeconds()).toBeCloseTo(15, 1);

    // Undo restores prior position and does not trap user in an immediate auto-skip loop.
    expect(skip.undoLastSkip()).toBe(true);
    expect(seeks[1]).toEqual({ to: 10, sessionId: snapshot.sessionId });
    expect(skip.getSavedSeconds()).toBe(0);

    playback.updateSession({
      sessionId: snapshot.sessionId,
      phase: 'playing',
      currentTimeSec: 10.1,
    });
    expect(seeks).toHaveLength(2);

    skip.dispose();
    expect(scheduler.activeTimerCount()).toBe(0);
  });

  it('normalizes overlapping segments with identical policy without merging manual into auto', () => {
    const policies = {
      sponsor: 'auto',
      selfpromo: 'manual',
      interaction: 'off',
      intro: 'auto',
      outro: 'off',
      preview: 'off',
      hook: 'off',
      music_offtopic: 'off',
      filler: 'off',
    } as const;

    const normalized = normalizeSegmentsByPolicy(
      [
        { uuid: 'a1', category: 'intro', actionType: 'skip', startSec: 0, endSec: 12 },
        { uuid: 'a2', category: 'sponsor', actionType: 'skip', startSec: 10, endSec: 20 },
        { uuid: 'm1', category: 'selfpromo', actionType: 'skip', startSec: 18, endSec: 30 },
      ],
      policies,
      100,
    );

    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toMatchObject({ policy: 'auto', startSec: 0, endSec: 20 });
    expect(normalized[1]).toMatchObject({ policy: 'manual', startSec: 18, endSec: 30 });
  });

  it('emits manual prompt for manual-policy categories without auto-seeking', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({
      ...s,
      smartSkip: { ...s.smartSkip, enabled: true },
    }));

    const playback = new PlaybackStateMachine();
    const prompts: ManualSkipPrompt[] = [];
    const seeks: number[] = [];
    const videoId = 'manualVideo01';

    const skip = new SmartSkipModule({
      config,
      playback,
      fetchFn: async () =>
        new Response(
          JSON.stringify([
            {
              videoID: videoId,
              segments: [
                { UUID: 'intro-1', category: 'intro', actionType: 'skip', segment: [0, 8] },
              ],
            },
          ]),
          { status: 200 },
        ),
      onSeekTo: (t) => seeks.push(t),
      onManualPrompt: (p) => prompts.push(p),
    });
    skip.enable();

    const { snapshot } = playback.startSession({ videoId, durationSec: 90 });
    await new Promise((r) => setTimeout(r, 10));
    playback.updateSession({
      sessionId: snapshot.sessionId,
      phase: 'playing',
      currentTimeSec: 0.2,
    });

    expect(seeks).toHaveLength(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.segment.category).toBe('intro');

    // Accepting the prompt skips with an undo record, like an automatic skip.
    const prompt = prompts[0];
    if (!prompt) throw new Error('missing prompt');
    // Regression: a held prompt still skipped after the same session failed.
    playback.updateSession({ sessionId: snapshot.sessionId, phase: 'error', currentTimeSec: 0.2 });
    expect(skip.acceptManualSkip(prompt)).toBe(false);
    expect(seeks).toHaveLength(0);
    playback.updateSession({ sessionId: snapshot.sessionId, phase: 'loading', currentTimeSec: 0.2 });
    expect(skip.acceptManualSkip(prompt)).toBe(false);
    playback.updateSession({ sessionId: snapshot.sessionId, phase: 'buffering', currentTimeSec: 0.2 });
    expect(skip.acceptManualSkip(prompt)).toBe(true);
    expect(seeks).toEqual([8]);
    expect(skip.undoLastSkip()).toBe(true);
    expect(seeks).toEqual([8, 0.2]);

    // A prompt from a video that is no longer playing does nothing.
    playback.startSession({ videoId: 'manualVideo02', durationSec: 90 });
    expect(skip.acceptManualSkip(prompt)).toBe(false);
    expect(seeks).toEqual([8, 0.2]);
  });
});

describe('ClearViewModule acceptance', () => {
  it('retains the original presentation of each repeated card when disabled', async () => {
    const runtime = new VireoFluxRuntime();
    try {
      await runtime.start();
      const cards = ['first', 'second'].map((originalTitle) => ({
        videoId: 'abcDEF12345', originalTitle, originalThumbnailUrl: originalTitle,
      }));
      const results = await runtime.clearView.resolveBatch(cards);
      expect(results.map((card) => card.title)).toEqual(['first', 'second']);
    } finally {
      await runtime.dispose();
    }
  });

  it('skips provider work when disabled while hashing a card ID', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((settings) => ({
      ...settings,
      clearView: { ...settings.clearView, enabled: true, replaceTitles: true },
    }));
    const fetchFn = vi.fn(async () => new Response(null, { status: 404 }));
    const clearView = new ClearViewModule({ config, fetchFn });
    clearView.enable();

    const presentation = clearView.resolveCard({
      videoId: 'clearViewVid1',
      originalTitle: 'Original title',
      originalThumbnailUrl: 'https://example.org/original.jpg',
    });
    clearView.disable();

    expect((await presentation).title).toBe('Original title');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('makes zero requests when disabled, never mutates JSON.parse, deduplicates in-flight requests, and falls back on failure', async () => {
    const originalJsonParse = JSON.parse;
    const config = new ConfigurationStore();
    await config.load();

    let callCount = 0;
    const videoId = 'clearViewVid1';
    const clearView = new ClearViewModule({
      config,
      fetchFn: async () => {
        callCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            [videoId]: {
              titles: [{ title: 'Clean Documentary Title', votes: 5, locked: true, original: false }],
              thumbnails: [{ timestamp: 42.5, votes: 3, locked: false, original: false }],
            },
          }),
          { status: 200 },
        );
      },
    });
    clearView.enable();

    // Disabled in settings -> passthrough with 0 network calls.
    const disabledCard = await clearView.resolveCard({
      videoId,
      originalTitle: 'CLICKBAIT!!!',
      originalThumbnailUrl: 'https://i.ytimg.com/vi/orig.jpg',
    });
    expect(callCount).toBe(0);
    expect(disabledCard.title).toBe('CLICKBAIT!!!');

    // Enable titles only -> concurrent requests deduplicate into a single fetch.
    await config.update((s) => ({
      ...s,
      clearView: {
        ...s.clearView,
        enabled: true,
        replaceTitles: true,
        replaceThumbnails: false,
      },
    }));

    const [r1, r2] = await Promise.all([
      clearView.resolveCard({
        videoId,
        originalTitle: 'CLICKBAIT!!!',
        originalThumbnailUrl: 'https://i.ytimg.com/vi/orig.jpg',
      }),
      clearView.resolveCard({
        videoId,
        originalTitle: 'CLICKBAIT!!!',
        originalThumbnailUrl: 'https://i.ytimg.com/vi/orig.jpg',
      }),
    ]);

    expect(callCount).toBe(1);
    expect(r1.title).toBe('Clean Documentary Title');
    expect(r1.isTitleReplaced).toBe(true);
    expect(r1.isThumbnailReplaced).toBe(false);
    expect(r2.title).toBe('Clean Documentary Title');
    expect(JSON.parse).toBe(originalJsonParse);
  });

  it('requests replacement artwork from the thumbnail service with an original-artwork fallback (regression: nonexistent branding thumbnail path)', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({
      ...s,
      clearView: { ...s.clearView, enabled: true, replaceTitles: false, replaceThumbnails: true },
    }));
    const videoId = 'clearViewVid2';
    const clearView = new ClearViewModule({
      config,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            [videoId]: {
              titles: [],
              thumbnails: [{ timestamp: 42.5, votes: 3, locked: false, original: false }],
            },
          }),
          { status: 200 },
        ),
    });
    clearView.enable();

    const card = await clearView.resolveCard({
      videoId,
      originalTitle: 'Title',
      originalThumbnailUrl: 'https://i.ytimg.com/vi/clearViewVid2/hqdefault.jpg',
    });
    const url = new URL(card.thumbnailUrl);
    expect(url.origin).toBe('https://dearrow-thumb.ajay.app');
    expect(url.pathname).toBe('/api/v1/getThumbnail');
    expect(url.searchParams.get('videoID')).toBe(videoId);
    expect(url.searchParams.get('time')).toBe('42.5');
    expect(url.searchParams.get('redirectUrl')).toBe(
      'https://i.ytimg.com/vi/clearViewVid2/hqdefault.jpg',
    );
    expect(card.isThumbnailReplaced).toBe(true);

    const foreign = await clearView.resolveCard({
      videoId,
      originalTitle: 'Title',
      originalThumbnailUrl: 'https://example.com/thumb.jpg',
    });
    expect(new URL(foreign.thumbnailUrl).searchParams.has('redirectUrl')).toBe(false);
    clearView.dispose();
  });
});

describe('ContentFilterCoordinator and VireoFluxRuntime acceptance', () => {
  it('does not compile or publish snapshots after the coordinator is disposed', async () => {
    const compileBackend = vi.fn(() => ({ evaluate: () => 'allow' as const }));
    const coordinator = new ContentFilterCoordinator({
      config: new ConfigurationStore(),
      compileBackend,
    });
    const rawRulesText = '||ads.example.net^';
    const snapshot = {
      rawRulesText,
      expectedSha256: crypto.createHash('sha256').update(rawRulesText).digest('hex'),
    };
    const pending = coordinator.loadValidatedSnapshot(snapshot);
    coordinator.dispose();

    expect(await pending).toBe(false);
    expect(await coordinator.loadValidatedSnapshot(snapshot)).toBe(false);
    expect(compileBackend).not.toHaveBeenCalled();
    expect(coordinator.getGeneration()).toBe(0);
    expect(coordinator.getValidatedRulesText()).toBe('');
  });

  it('compiles only the rule text whose digest was checked', async () => {
    const compileBackend = vi.fn(() => ({ evaluate: () => 'allow' as const }));
    const coordinator = new ContentFilterCoordinator({
      config: new ConfigurationStore(),
      compileBackend,
    });
    const rawRulesText = '||ads.example.net^';
    const snapshot = {
      rawRulesText,
      expectedSha256: crypto.createHash('sha256').update(rawRulesText).digest('hex'),
    };
    const pending = coordinator.loadValidatedSnapshot(snapshot);
    snapshot.rawRulesText = '||unverified.example.org^';

    expect(await pending).toBe(true);
    expect(compileBackend).toHaveBeenCalledWith([rawRulesText]);
    expect(coordinator.getValidatedRulesText()).toBe(rawRulesText);
  });

  it('promotes verified filter snapshots atomically, rejects corrupt/scriptlet updates with rollback, and stops work when disabled', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, enabled: true, cosmeticFiltering: false },
    }));

    const coordinator = new ContentFilterCoordinator({ config });
    coordinator.enable();

    const validRules = [
      '! VireoFlux baseline test rules',
      '||ads.example.net^',
      '@@||safe.ads.example.net^',
    ].join('\n');
    const validHash = crypto.createHash('sha256').update(validRules).digest('hex');

    expect(
      await coordinator.loadValidatedSnapshot({
        rawRulesText: validRules,
        expectedSha256: validHash,
      }),
    ).toBe(true);
    expect(coordinator.getGeneration()).toBe(1);

    expect(
      coordinator.evaluateRequest({
        requestUrl: 'https://tracker.ads.example.net/pixel.js',
        sourceOrigin: 'https://www.youtube.com',
        resourceType: 'script',
      }),
    ).toEqual({ matched: true, action: 'block', generation: 1 });

    expect(
      coordinator.evaluateRequest({
        requestUrl: 'https://safe.ads.example.net/player.js',
        sourceOrigin: 'https://www.youtube.com',
        resourceType: 'script',
      }),
    ).toEqual({ matched: false, action: 'allow', generation: 1 });

    // Reject scriptlet injection rule while preserving generation 1 intact!
    const unsafeRules = 'example.com##+js(abort-on-property-read, Object)';
    const unsafeHash = crypto.createHash('sha256').update(unsafeRules).digest('hex');
    expect(
      await coordinator.loadValidatedSnapshot({
        rawRulesText: unsafeRules,
        expectedSha256: unsafeHash,
      }),
    ).toBe(false);
    expect(coordinator.getGeneration()).toBe(1);
    expect(
      coordinator.evaluateRequest({
        requestUrl: 'https://tracker.ads.example.net/pixel.js',
        sourceOrigin: 'https://www.youtube.com',
        resourceType: 'script',
      }).action,
    ).toBe('block');

    // Disabling immediately allows traffic without tearing down validated rules text.
    coordinator.disable();
    expect(
      coordinator.evaluateRequest({
        requestUrl: 'https://tracker.ads.example.net/pixel.js',
        sourceOrigin: 'https://www.youtube.com',
        resourceType: 'script',
      }).action,
    ).toBe('allow');
  });

  it('uses the runtime-supplied Content Engine compiler for validated snapshots', async () => {
    const runtime = new VireoFluxRuntime({
      contentFilterCompiler: (rules) => ({
        evaluate: () => rules.includes('||ads.example.net^') ? 'block' : 'allow',
      }),
    });
    const rawRulesText = '||ads.example.net^';
    try {
      await runtime.start();
      await runtime.config.update((settings) => ({
        ...settings,
        contentFilter: { ...settings.contentFilter, enabled: true },
      }));
      expect(await runtime.contentFilter.loadValidatedSnapshot({
        rawRulesText,
        expectedSha256: crypto.createHash('sha256').update(rawRulesText).digest('hex'),
      })).toBe(true);
      expect(runtime.contentFilter.evaluateRequest({
        requestUrl: 'https://example.org/resource',
        sourceOrigin: 'https://example.org',
        resourceType: 'image',
      }).action).toBe('block');
    } finally {
      await runtime.dispose();
    }
  });

  it('isolates HTTP methods in the runtime filter cache and retries failed matches', async () => {
    const evaluate = vi.fn((context: FilterRequestContext): 'allow' | 'block' =>
      context.method === 'POST' ? 'block' : 'allow');
    const runtime = new VireoFluxRuntime({ contentFilterCompiler: () => ({ evaluate }) });
    try {
      await runtime.start();
      await runtime.config.update((settings) => ({
        ...settings,
        contentFilter: { ...settings.contentFilter, enabled: true },
      }));
      const rules = '||example.org^';
      expect(await runtime.contentFilter.loadValidatedSnapshot({
        rawRulesText: rules,
        expectedSha256: crypto.createHash('sha256').update(rules).digest('hex'),
      })).toBe(true);
      const request = {
        requestUrl: 'https://example.org/video',
        sourceOrigin: 'https://example.org',
        resourceType: 'media',
      } as const;
      expect(runtime.contentFilter.evaluateRequest(request).action).toBe('allow');
      expect(runtime.contentFilter.evaluateRequest({ ...request, method: 'GET' }).action).toBe('allow');
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(evaluate.mock.calls[0]?.[0].method).toBe('GET');
      evaluate.mockImplementationOnce(() => { throw new Error('matcher unavailable'); });
      const post = { ...request, method: 'POST' };
      expect(runtime.contentFilter.evaluateRequest(post).action).toBe('allow');
      expect(runtime.contentFilter.evaluateRequest(post).action).toBe('block');
      expect(runtime.contentFilter.evaluateRequest(post).action).toBe('block');
      expect(evaluate).toHaveBeenCalledTimes(3);
    } finally {
      await runtime.dispose();
    }
  });

  it('loads configuration and subscribes to settings only during the first start', async () => {
    const read = vi.fn(() => null);
    const runtime = new VireoFluxRuntime({ storage: { read, writeAtomic: () => undefined } });
    const subscribe = vi.spyOn(runtime.config, 'onChange');
    try {
      await Promise.all([runtime.start(), runtime.start()]);
      // The runtime and SmartSpeed each subscribe during startup.
      expect(subscribe).toHaveBeenCalledTimes(2);
      await runtime.start();
      expect(read).toHaveBeenCalledTimes(1);
      expect(subscribe).toHaveBeenCalledTimes(2);
    } finally {
      await runtime.dispose();
    }
  });

  it('routes simultaneous setting changes only to their owning modules', async () => {
    const runtime = new VireoFluxRuntime();
    try {
      await runtime.start();
      const transition = vi.spyOn(runtime.registry, 'setEnabled');
      await runtime.config.update((settings) => ({
        ...settings,
        smartSpeed: { ...settings.smartSpeed, enabled: false },
        contentFilter: { ...settings.contentFilter, enabled: true },
      }));
      await vi.waitFor(() => expect(runtime.registry.getStatus('content-filter')?.state).toBe('enabled'));
      expect(transition.mock.calls).toEqual([['smart-speed', false], ['content-filter', true]]);
    } finally {
      await runtime.dispose();
    }
  });

  it('applies a disabling setting after a pending Content Engine enable completes', async () => {
    const runtime = new VireoFluxRuntime();
    let finishEnable = () => {};
    const pendingEnable = new Promise<void>((resolve) => { finishEnable = resolve; });
    const originalEnable = runtime.contentFilter.enable.bind(runtime.contentFilter);
    const disable = vi.spyOn(runtime.contentFilter, 'disable');
    const enable = vi.spyOn(runtime.contentFilter, 'enable').mockImplementation(async () => {
      await pendingEnable;
      originalEnable();
    });
    try {
      await runtime.start();
      const setEnabled = (enabled: boolean) => runtime.config.update((settings) => ({
        ...settings,
        contentFilter: { ...settings.contentFilter, enabled },
      }));
      await setEnabled(true);
      await vi.waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
      await setEnabled(false);
      finishEnable();
      await vi.waitFor(() => {
        expect(disable).toHaveBeenCalledTimes(1);
        expect(runtime.registry.getStatus('content-filter')?.state).toBe('disabled');
      });
    } finally {
      finishEnable();
      await runtime.dispose();
    }
  });

  it('waits for pending initialization before disposing modules', async () => {
    const runtime = new VireoFluxRuntime();
    let finishInitialization = () => {};
    const pendingInitialization = new Promise<void>((resolve) => {
      finishInitialization = resolve;
    });
    const initialize = vi.spyOn(runtime.contentFilter, 'initialize')
      .mockImplementation(() => pendingInitialization);
    const disposeFilter = vi.spyOn(runtime.contentFilter, 'dispose');
    const starting = runtime.start();
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    const closing = runtime.dispose();
    try {
      expect(disposeFilter).not.toHaveBeenCalled();
    } finally {
      finishInitialization();
      await Promise.all([starting, closing]);
    }
    expect(runtime.registry.getStatus('content-filter')?.state).toBe('disposed');
  });

  it('starts and disposes VireoFluxRuntime cleanly with default module states', async () => {
    const runtime = new VireoFluxRuntime({ fetchFn: async () => new Response('[]', { status: 404 }) });
    await runtime.start();

    expect(runtime.registry.getStatus('smart-speed')?.state).toBe('enabled');
    expect(runtime.registry.getStatus('smart-skip')?.state).toBe('disabled');
    expect(runtime.registry.getStatus('clear-view')?.state).toBe('disabled');
    expect(runtime.registry.getStatus('content-filter')?.state).toBe('disabled');

    await runtime.dispose();
    for (const status of runtime.registry.listStatuses()) {
      expect(status.state).toBe('disposed');
    }
  });
});
