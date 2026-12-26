import type { BarMark } from '../../modules/playback/flux-skip-bar.js';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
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
  it('keeps the starting speed when the player sets 1x while the video starts', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, defaultRate: 1.5 } }));
    const playback = new PlaybackStateMachine();
    const speed = new SmartSpeedModule({ config, playback });
    const media = createFakeMedia();
    const setByPlayer = (rate: number): number => {
      media.playbackRate = rate;
      media.emitRateChange();
      return media.playbackRate;
    };
    vi.useFakeTimers();
    try {
      speed.enable();
      speed.attachMediaElement(media);
      const { sessionId } = playback.startSession({ videoId: 'speed_start1', durationSec: 60 }).snapshot;
      expect(setByPlayer(1)).toBe(1.5);
      playback.updateSession({ sessionId, phase: 'playing' });
      expect(setByPlayer(1)).toBe(1.5);
      // Another rate is a choice made in the player, and so is 1x once the video is under way.
      expect(setByPlayer(2)).toBe(2);
      vi.advanceTimersByTime(3000);
      expect(setByPlayer(1)).toBe(1);

      // A player that keeps insisting wins instead of being answered for ever.
      playback.startSession({ videoId: 'speed_start2', durationSec: 60 });
      expect([1, 2, 3, 4].map(() => setByPlayer(1))).toEqual([1.5, 1.5, 1.5, 1]);
    } finally {
      vi.useRealTimers();
      speed.dispose();
    }
  });

  it('preserves a player-selected rate when changing quality or another channel', async () => {
    const config = new ConfigurationStore();
    const playback = new PlaybackStateMachine();
    const speed = new SmartSpeedModule({ config, playback });
    const media = createFakeMedia();
    playback.startSession({ videoId: 'speed_video', channelId: 'UC_CURRENT' });
    speed.enable();
    speed.attachMediaElement(media);
    media.playbackRate = 1.5;
    media.emitRateChange();

    await config.update((s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preferredQuality: '720p', channelRates: { UC_OTHER: 1.75 } },
    }));
    expect(media.playbackRate).toBe(1.5);
    expect(playback.getSnapshot().playbackRate).toBe(1.5);

    await config.update((s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, channelRates: { ...s.smartSpeed.channelRates, UC_CURRENT: 1.25 } },
    }));
    expect(media.playbackRate).toBe(1.25);
    speed.dispose();
  });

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
    const runtime = new VireoPlayRuntime({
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

  it('uses the current duration when metadata changes during a segment lookup', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
    const playback = new PlaybackStateMachine();
    const scheduler = new FakeManualScheduler();
    const response = Promise.withResolvers<Response>();
    const fetchFn = vi.fn(() => response.promise);
    const onSeekTo = vi.fn();
    const skip = new SmartSkipModule({ config, playback, scheduler, fetchFn, onSeekTo });
    const videoId = 'abcDEF12345';
    skip.enable();
    try {
      const { snapshot } = playback.startSession({ videoId, durationSec: 120 });
      await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
      playback.updateSession({ sessionId: snapshot.sessionId, durationSec: 20, phase: 'playing' });
      const reads = vi.spyOn(config, 'get');
      for (let i = 1; i <= 20; i++) {
        playback.updateSession({ sessionId: snapshot.sessionId, currentTimeSec: i / 10 });
      }
      expect(reads).not.toHaveBeenCalled();
      reads.mockRestore();
      response.resolve(Response.json([{
        videoID: videoId,
        segments: [{ UUID: 'sponsor', category: 'sponsor', actionType: 'skip', segment: [10, 25] }],
      }]));
      await vi.waitFor(() => expect(scheduler.activeTimerCount()).toBe(1));
      // Wall time advances during a silent stall. Only media progress can authorize the skip.
      scheduler.advanceBy(10_000);
      expect(onSeekTo).not.toHaveBeenCalled();
      expect(scheduler.activeTimerCount()).toBe(0);
      playback.updateSession({ sessionId: snapshot.sessionId, currentTimeSec: 10 });
      expect(onSeekTo).toHaveBeenCalledExactlyOnceWith(20, snapshot.sessionId);
    } finally {
      skip.dispose();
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

  it('reuses segments on 304 only for the same video and category set', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
    const videoId = 'abcDEF12345';
    const playback = new PlaybackStateMachine();
    const scheduler = new FakeManualScheduler();
    const headers: Array<string | null> = [];
    const onSeekTo = vi.fn();
    const skip = new SmartSkipModule({ config, playback, scheduler, onSeekTo, fetchFn: async (_, init) => {
      headers.push(new Headers(init?.headers).get('if-none-match'));
      return headers.length === 1 ? Response.json([{ videoID: videoId, segments: [
        { UUID: 's', category: 'sponsor', actionType: 'skip', segment: [1, 8] },
      ] }], { headers: { ETag: 'W/"tag"' } }) : new Response(null, { status: 304 });
    } });
    skip.enable();
    try {
      for (const count of [1, 2]) {
        const { snapshot } = playback.startSession({ videoId, durationSec: 120 });
        playback.updateSession({ sessionId: snapshot.sessionId, currentTimeSec: 2, phase: 'playing' });
        await vi.waitFor(() => expect(onSeekTo).toHaveBeenCalledTimes(count));
        scheduler.advanceBy(11 * 60_000);
      }
      await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip,
        categoryPolicies: { ...s.smartSkip.categoryPolicies, intro: 'off' },
      } }));
      await vi.waitFor(() => expect(headers).toEqual([null, 'W/"tag"', null]));
      expect(onSeekTo).toHaveBeenCalledTimes(2);
    } finally {
      skip.dispose();
    }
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

    let mediaTime = 6;
    const announced: string[] = [];
    const skip = new SmartSkipModule({
      readMediaTime: () => mediaTime,
      config,
      playback,
      fetchFn,
      scheduler,
      onSeekTo: (to, sessionId) => seeks.push({ to, sessionId }),
      onAutoSkip: (category) => announced.push(category),
    });
    skip.enable();

    const { snapshot } = playback.startSession({
      videoId,
      durationSec: 120,
      initialRate: 2,
    });
    await vi.waitFor(() => expect(requestedUrls).toHaveLength(1));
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

    // The player clock still lags when the wall timer fires.
    mediaTime = 9.9;
    scheduler.advanceBy(150);
    expect(seeks).toHaveLength(0);
    expect(scheduler.activeTimerCount()).toBe(0);
    playback.updateSession({ sessionId: snapshot.sessionId, currentTimeSec: mediaTime });
    mediaTime = 10;
    scheduler.advanceBy(50);
    expect(seeks).toEqual([{ to: 25, sessionId: snapshot.sessionId }]);

    expect(announced).toEqual(['sponsor']);
    expect(skip.canUndoSkip()).toBe(true);

    // Undo restores prior position and does not trap user in an immediate auto-skip loop.
    expect(skip.undoLastSkip()).toBe(true);
    expect(seeks[1]).toEqual({ to: 10, sessionId: snapshot.sessionId });
    expect(skip.canUndoSkip()).toBe(false);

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
        { uuid: 'a1', category: 'intro', startSec: 0, endSec: 12 },
        { uuid: 'a2', category: 'sponsor', startSec: 10, endSec: 20 },
        { uuid: 'm1', category: 'selfpromo', startSec: 18, endSec: 30 },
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
    const prompted = Promise.withResolvers<undefined>();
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
      onManualPrompt: (p) => {
        prompts.push(p);
        prompted.resolve(undefined);
      },
    });
    skip.enable();

    const { snapshot } = playback.startSession({ videoId, durationSec: 90 });
    playback.updateSession({
      sessionId: snapshot.sessionId,
      phase: 'playing',
      currentTimeSec: 0.2,
    });

    expect(seeks).toHaveLength(0);
    await prompted.promise;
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

  it('names a video that is promotion from start to end, once, by the choice for its kind', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
    const playback = new PlaybackStateMachine();
    const labels: string[] = [];
    const seeks: number[] = [];
    let category = 'sponsor';
    const skip = new SmartSkipModule({
      config,
      playback,
      fetchFn: (url) => {
        const videoId = playback.getSnapshot().videoId;
        expect(decodeURIComponent(url)).toContain('exclusive_access');
        return Promise.resolve(new Response(JSON.stringify([{
          videoID: videoId, segments: [{ UUID: 'full-1', category, actionType: 'full', segment: [0, 0] }],
        }]), { status: 200 }));
      },
      onSeekTo: (t) => seeks.push(t),
      onWholeVideo: (label) => labels.push(label),
    });
    skip.enable();
    const play = async (videoId: string): Promise<void> => {
      const { sessionId } = playback.startSession({ videoId, durationSec: 90 }).snapshot;
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      playback.updateSession({ sessionId, phase: 'playing', currentTimeSec: 1 });
      playback.updateSession({ sessionId, phase: 'playing', currentTimeSec: 2 });
    };
    await play('wholeVideo1');
    category = 'exclusive_access';
    await play('wholeVideo2');
    category = 'filler';
    await play('wholeVideo3');
    category = 'selfpromo';
    await config.update((s) => ({
      ...s, smartSkip: { ...s.smartSkip, categoryPolicies: { ...s.smartSkip.categoryPolicies, selfpromo: 'off' } },
    }));
    await play('wholeVideo4');
    expect(labels).toEqual(['sponsor', 'exclusive_access']);
    expect(seeks).toEqual([]);
  });

  it('offers the community highlight once, on request only, and can undo the jump', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
    const playback = new PlaybackStateMachine();
    const urls: string[] = [];
    const prompts: string[] = [];
    const seeks: number[] = [];
    let marks: readonly BarMark[] = [];
    let now = 0;
    const videoId = 'highlight001';
    const skip = new SmartSkipModule({
      config,
      playback,
      scheduler: { nowMs: () => now, setTimer: () => 1, clearTimer: () => undefined },
      fetchFn: async (url) => {
        urls.push(decodeURIComponent(url));
        return new Response(JSON.stringify([{
          videoID: videoId,
          segments: [
            { UUID: 'intro-1', category: 'intro', actionType: 'skip', segment: [0, 8] },
            { UUID: 'poi-1', category: 'poi_highlight', actionType: 'poi', segment: [60, 60] },
            { UUID: 'filler-1', category: 'filler', actionType: 'skip', segment: [70, 75] },
          ],
        }]), { status: 200 });
      },
      onSeekTo: (t) => seeks.push(t),
      onManualPrompt: () => prompts.push('intro'),
      onHighlightPrompt: () => prompts.push('highlight'),
      onMarks: (next) => { marks = next; },
    });
    skip.enable();
    const play = (sessionId: number, currentTimeSec: number): void => {
      playback.updateSession({ sessionId, phase: 'playing', currentTimeSec });
    };

    // Off by default: neither requested nor offered.
    const first = playback.startSession({ videoId, durationSec: 90 }).snapshot.sessionId;
    play(first, 0.2);
    await vi.waitFor(() => expect(prompts).toEqual(['intro']));
    expect(urls[0]).toContain('actionTypes=["skip","full"]');
    expect(urls[0]).not.toContain('poi_highlight');
    expect(skip.canGoToHighlight()).toBe(false);

    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, highlight: true } }));
    const { sessionId } = playback.startSession({ videoId, durationSec: 90 }).snapshot;
    play(sessionId, 0.2);
    await vi.waitFor(() => expect(skip.canGoToHighlight()).toBe(true));
    expect(urls.at(-1)).toContain('actionTypes=["skip","full","poi"]');
    // The progress bar gets the parts of the categories in use, and none once it is turned off.
    expect(marks.map(({ category, startSec, endSec }) => [category, startSec, endSec]))
      .toEqual([['intro', 0, 8], ['highlight', 60, null]]);
    // It waits until the intro prompt is gone, then appears once.
    play(sessionId, 1);
    expect(prompts).toEqual(['intro', 'intro']);
    now = 7000;
    play(sessionId, 7);
    play(sessionId, 9);
    expect(prompts).toEqual(['intro', 'intro', 'highlight']);

    // A prompt of an earlier video does nothing.
    expect(skip.goToHighlight(first)).toBe(false);
    expect(skip.goToHighlight(sessionId)).toBe(true);
    expect(skip.undoLastSkip()).toBe(true);
    expect(seeks).toEqual([60, 9]);
    // Past or about to play: nothing to offer.
    play(sessionId, 55);
    expect(skip.canGoToHighlight()).toBe(false);
    expect(skip.goToHighlight()).toBe(false);
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, showOnBar: false } }));
    expect(marks).toEqual([]);
    play(sessionId, 20);
    await vi.waitFor(() => expect(skip.canGoToHighlight()).toBe(true));
    expect(marks).toEqual([]);
    skip.dispose();
  });
});

describe('ClearViewModule acceptance', () => {
  it('revalidates expired branding and drops the validator on a provider change', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: true, replaceTitles: true } }));
    let now = 0;
    const headers: Array<string | null> = [];
    const module = new ClearViewModule({ config, nowMs: () => now, fetchFn: async (_, init) => {
      headers.push(new Headers(init?.headers).get('if-none-match'));
      return headers.length === 1
        ? Response.json({ titles: [{ title: 'New', votes: 10 }] }, { headers: { ETag: '"a"' } })
        : new Response(null, { status: 304 });
    } });
    const card = { videoId: 'abcdefghijk', originalTitle: 'Original', originalThumbnailUrl: '' };
    module.enable();
    try {
      expect((await module.resolveCard(card)).title).toBe('New');
      now += 16 * 60_000;
      expect((await module.resolveCard(card)).title).toBe('New');
      expect((await module.resolveCard(card)).title).toBe('New');
      await config.update((s) => ({ ...s, clearView: { ...s.clearView, apiBaseUrl: 'https://other.invalid' } }));
      expect((await module.resolveCard(card)).title).toBe('Original');
      expect(headers).toEqual([null, '"a"', null]);
    } finally {
      module.dispose();
    }
  });

  it('reuses branding until the vote threshold or provider changes', async () => {
    const config = new ConfigurationStore();
    const card = { videoId: 'abcdefghijk', originalTitle: 'Original', originalThumbnailUrl: '' };
    const fetchFn = vi.fn(async () => Response.json({ titles: [{ title: 'Alternative', votes: 1 }] }));
    const module = new ClearViewModule({ config, fetchFn });
    const select = (minVotesThreshold: number, apiBaseUrl = 'https://first.invalid') =>
      config.update((s) => ({
        ...s, clearView: { ...s.clearView, enabled: true, replaceTitles: true, minVotesThreshold, apiBaseUrl },
      }));
    await select(0);
    module.enable();
    try {
      expect((await module.resolveCard(card)).title).toBe('Alternative');
      await config.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
      expect((await module.resolveCard(card)).title).toBe('Alternative');
      expect(fetchFn).toHaveBeenCalledTimes(1);
      await select(5);
      expect((await module.resolveCard(card)).title).toBe('Original');
      await select(5, 'https://second.invalid');
      expect((await module.resolveCard(card)).title).toBe('Original');
      expect(fetchFn).toHaveBeenCalledTimes(3);
    } finally {
      module.dispose();
    }
  });

  it('discards a late branding reply after switching providers', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: true, replaceTitles: true } }));
    const started = Promise.withResolvers<AbortSignal | null | undefined>();
    const pending = Promise.withResolvers<Response>();
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValue(new Response(null, { status: 404 }))
      .mockImplementationOnce((_url, init) => {
        started.resolve(init?.signal);
        return pending.promise;
      });
    const module = new ClearViewModule({ config, fetchFn });
    const card = { videoId: 'abcdefghijk', originalTitle: 'Original', originalThumbnailUrl: '' };
    module.enable();
    try {
      const first = module.resolveCard(card);
      const signal = await started.promise;
      await config.update((s) => ({ ...s, clearView: { ...s.clearView, apiBaseUrl: 'https://new.invalid' } }));
      expect(signal?.aborted).toBe(true);
      pending.resolve(Response.json({ titles: [{ title: 'Stale', votes: 10 }] }));
      expect((await first).title).toBe('Original');
      expect((await module.resolveCard(card)).title).toBe('Original');
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally {
      module.dispose();
    }
  });

  it('retains the original presentation of each repeated card when disabled', async () => {
    const runtime = new VireoPlayRuntime();
    try {
      await runtime.start();
      const cards = ['first', 'second'].map((originalTitle) => ({
        videoId: 'abcDEF12345', originalTitle, originalThumbnailUrl: originalTitle,
      }));
      const results = await Promise.all(cards.map((card) => runtime.clearView.resolveCard(card)));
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

describe('VireoPlayRuntime acceptance', () => {
  it('loads configuration and subscribes to settings only during the first start', async () => {
    const read = vi.fn(() => null);
    const runtime = new VireoPlayRuntime({ storage: { read, writeAtomic: () => undefined } });
    const subscribe = vi.spyOn(runtime.config, 'onChange');
    try {
      await Promise.all([runtime.start(), runtime.start()]);
      // The runtime, SmartSpeed and FluxCaptions each subscribe during startup.
      expect(subscribe).toHaveBeenCalledTimes(3);
      await runtime.start();
      expect(read).toHaveBeenCalledTimes(1);
      expect(subscribe).toHaveBeenCalledTimes(3);
    } finally {
      await runtime.dispose();
    }
  });

  it('routes simultaneous setting changes only to their owning modules', async () => {
    const runtime = new VireoPlayRuntime();
    try {
      await runtime.start();
      const transition = vi.spyOn(runtime.registry, 'setEnabled');
      await runtime.config.update((settings) => ({
        ...settings,
        smartSkip: { ...settings.smartSkip, enabled: true },
        clearView: { ...settings.clearView, enabled: true },
      }));
      await vi.waitFor(() => expect(runtime.registry.getStatus('clear-view')?.state).toBe('enabled'));
      expect(transition.mock.calls).toEqual([['smart-skip', true], ['clear-view', true]]);
    } finally {
      await runtime.dispose();
    }
  });

  it('applies a disabling setting after a pending module enable completes', async () => {
    const runtime = new VireoPlayRuntime();
    let finishEnable = () => {};
    const pendingEnable = new Promise<void>((resolve) => { finishEnable = resolve; });
    const originalEnable = runtime.clearView.enable.bind(runtime.clearView);
    const disable = vi.spyOn(runtime.clearView, 'disable');
    const enable = vi.spyOn(runtime.clearView, 'enable').mockImplementation(async () => {
      await pendingEnable;
      originalEnable();
    });
    try {
      await runtime.start();
      const setEnabled = (enabled: boolean) => runtime.config.update((settings) => ({
        ...settings,
        clearView: { ...settings.clearView, enabled },
      }));
      await setEnabled(true);
      await vi.waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
      await setEnabled(false);
      finishEnable();
      await vi.waitFor(() => {
        expect(disable).toHaveBeenCalledTimes(1);
        expect(runtime.registry.getStatus('clear-view')?.state).toBe('disabled');
      });
    } finally {
      finishEnable();
      await runtime.dispose();
    }
  });

  it('waits for pending initialization before disposing modules', async () => {
    const runtime = new VireoPlayRuntime();
    let finishInitialization = () => {};
    const pendingInitialization = new Promise<void>((resolve) => {
      finishInitialization = resolve;
    });
    const initialize = vi.spyOn(runtime.clearView, 'initialize')
      .mockImplementation(() => pendingInitialization);
    const disposeFilter = vi.spyOn(runtime.clearView, 'dispose');
    const starting = runtime.start();
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    const closing = runtime.dispose();
    try {
      expect(disposeFilter).not.toHaveBeenCalled();
    } finally {
      finishInitialization();
      await Promise.all([starting, closing]);
    }
    expect(runtime.registry.getStatus('clear-view')?.state).toBe('disposed');
  });

  it('starts and disposes VireoPlayRuntime cleanly with default module states', async () => {
    const runtime = new VireoPlayRuntime({ fetchFn: async () => new Response('[]', { status: 404 }) });
    await runtime.start();

    expect(runtime.registry.getStatus('smart-speed')?.state).toBe('enabled');
    expect(runtime.registry.getStatus('smart-skip')?.state).toBe('disabled');
    expect(runtime.registry.getStatus('clear-view')?.state).toBe('disabled');

    await runtime.dispose();
    for (const status of runtime.registry.listStatuses()) {
      expect(status.state).toBe('disposed');
    }
  });
});
