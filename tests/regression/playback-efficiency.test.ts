import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';
import { FluxShareOverlay } from '../../modules/interface/flux-share.js';

const TRUSTED_CTX = { origin: 'https://www.youtube.com', isTopFrame: true, documentVisibilityState: 'visible' as const };

describe('Playback session ownership', () => {
  it('refuses updates for a reset session and preserves increasing session ids', () => {
    const playback = new PlaybackStateMachine();
    const first = playback.startSession({ videoId: 'first' });
    playback.resetToIdle();
    expect(playback.updateSession({ sessionId: first.snapshot.sessionId, currentTimeSec: 12 })).toBe(false);
    expect(playback.getSnapshot()).toMatchObject({ phase: 'idle', currentTimeSec: 0 });
    const second = playback.startSession({ videoId: 'second' });
    expect(second.snapshot.sessionId).toBeGreaterThan(first.snapshot.sessionId);
    expect(playback.updateSession({ sessionId: second.snapshot.sessionId, currentTimeSec: 3 })).toBe(true);
    playback.dispose();
  });

  it('skips HUD work on clock-only events while preserving playback rate updates', async () => {
    const runtime = new VireoPlayRuntime({ document: null });
    await runtime.start();
    try {
      const hud = vi.spyOn(runtime, 'syncPlayerHud');
      const { snapshot } = runtime.playback.startSession({ videoId: 'active' });
      hud.mockClear();
      for (let time = 1; time <= 10; time += 1) {
        runtime.playback.updateSession({ sessionId: snapshot.sessionId, currentTimeSec: time });
      }
      expect(runtime.playback.getSnapshot().currentTimeSec).toBe(10);
      expect(hud).not.toHaveBeenCalled();
      runtime.playback.updateSession({ sessionId: snapshot.sessionId, playbackRate: 1.5 });
      expect(hud).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.dispose();
    }
  });
});

describe('Next video', () => {
  it('comes from the queue and then from the channel, and is named only near the end', async () => {
    const opened: string[] = [];
    const channel = [{ videoId: 'channel0001', title: 'From the channel' }];
    const runtime = new VireoPlayRuntime({
      document: null,
      onOpenQueuedVideo: ({ videoId }) => { opened.push(videoId); return true; },
      continuation: {
        upcoming: (count) => channel.slice(0, count),
        next: () => { opened.push(channel.shift()?.videoId ?? ''); return true; },
        clear: () => { channel.length = 0; },
      },
    });
    await runtime.start();
    try {
      const show = vi.spyOn(runtime.ui, 'showUpNext');
      const clear = vi.spyOn(runtime.ui, 'clearUpNext');
      const { snapshot: { sessionId } } = runtime.playback.startSession({ videoId: 'current0001', durationSec: 200 });
      const at = (currentTimeSec: number): boolean =>
        runtime.playback.updateSession({ sessionId, phase: 'playing', currentTimeSec });
      at(100);
      expect(show).not.toHaveBeenCalled();
      at(190);
      at(191);
      expect(show).toHaveBeenCalledExactlyOnceWith(channel[0]);
      runtime.queue.add({ videoId: 'queued00001' });
      at(192);
      expect(show).toHaveBeenLastCalledWith({ videoId: 'queued00001' });
      clear.mockClear();
      at(20);
      expect(clear).toHaveBeenCalledTimes(1);
      runtime.playNext();
      runtime.playNext();
      expect(opened).toEqual(['queued00001', 'channel0001']);
      expect(runtime.hasNext()).toBe(false);
    } finally {
      await runtime.dispose();
    }
  });
});

describe('Frame rate measurement', () => {
  it('is wanted only while frame rate matching is on', async () => {
    const store = new ConfigurationStore();
    const display = new FluxDisplayModule({
      config: store,
      playback: new PlaybackStateMachine(),
      bridge: new FluxBridgeClient({ transport: { invoke: () => true } }),
      getContext: () => TRUSTED_CTX,
    });
    display.enable();
    await store.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: false } }));
    expect(display.wantsVideoFrameRate()).toBe(false);
    expect(await display.applyVideoFrameRate(24)).toBe(false);
    await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: true } }));
    expect(display.wantsVideoFrameRate()).toBe(true);
    display.disable();
    expect(display.wantsVideoFrameRate()).toBe(false);
    display.dispose();
  });
});

describe('Frame rate request', () => {
  it('is not sent when matching is turned off, the video changes or playback stops during the capability query', async () => {
    for (const change of ['setting', 'video', 'idle'] as const) {
      const store = new ConfigurationStore();
      await store.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: true } }));
      const playback = new PlaybackStateMachine();
      playback.startSession({ videoId: 'video_fps_01', durationSec: 120 });
      let answerCapabilities: (value: unknown) => void = () => undefined;
      const hints: string[] = [];
      const display = new FluxDisplayModule({
        config: store,
        playback,
        bridge: new FluxBridgeClient({
          transport: {
            invoke: (op) => {
              if (op === 'capabilities.query') {
                return new Promise((resolve) => {
                  answerCapabilities = resolve;
                });
              }
              if (op === 'display.setFrameRateHint') hints.push(op);
              return true;
            },
          },
        }),
        getContext: () => TRUSTED_CTX,
      });
      display.enable();

      const request = display.applyVideoFrameRate(24);
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (change === 'setting') {
        await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: false } }));
      } else if (change === 'video') {
        playback.startSession({ videoId: 'video_fps_02', durationSec: 120 });
      } else {
        playback.resetToIdle();
      }
      answerCapabilities({ platform: 'android-tv', supportsFrameRateHint: true });

      expect(await request).toBe(false);
      expect(hints).toEqual([]);
      display.dispose();
    }
  });
});

describe('Frame rate between consecutive videos', () => {
  afterEach(() => vi.useRealTimers());

  async function setup() {
    vi.useFakeTimers();
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s, display: { ...s.display, enabled: true, autoFrameRate: true, seamlessOnly: false, switchHoldMs: 1000 },
    }));
    const playback = new PlaybackStateMachine();
    const world = { watching: true, accept: true };
    const ops: string[] = [];
    const display = new FluxDisplayModule({
      config: store,
      playback,
      bridge: new FluxBridgeClient({
        transport: {
          invoke: (op, payload) => {
            if (op === 'capabilities.query') {
              return { platform: 'android-tv', supportsFrameRateHint: true, supportedRefreshRates: [24, 60] };
            }
            if (op === 'display.restoreFrameRate') ops.push('restore');
            if (op === 'display.setFrameRateHint') {
              ops.push(String((JSON.parse(payload) as { fps: number }).fps));
              return world.accept;
            }
            return true;
          },
        },
      }),
      getContext: () => TRUSTED_CTX,
      isWatching: () => world.watching,
    });
    display.enable();
    const media = Object.assign(new EventTarget(), { paused: false, pause: vi.fn(), play: vi.fn() });
    const start = (videoId: string) => playback.startSession({ videoId, durationSec: 120 });
    start('video_carry_1');
    expect(await display.applyVideoFrameRate(24, media)).toBe(true);
    media.pause.mockClear();
    return { playback, display, world, ops, media, start };
  }

  it('keeps the rate from one video to the next, without a restore or a second pause', async () => {
    const { playback, display, ops, media, start } = await setup();
    playback.resetToIdle();
    await vi.advanceTimersByTimeAsync(2000);
    start('video_carry_2');
    expect(await display.applyVideoFrameRate(24, media)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    // Sent again, because the new video can have a new surface.
    expect(ops).toEqual(['24', '24']);
    expect(media.pause).not.toHaveBeenCalled();
    // Another rate goes straight to it.
    start('video_carry_3');
    expect(await display.applyVideoFrameRate(60, media)).toBe(true);
    expect(ops).toEqual(['24', '24', '60']);
    expect(media.pause).toHaveBeenCalled();
    display.dispose();
    expect(ops.at(-1)).toBe('restore');
  });

  it('restores it when no measured video follows, when the new request fails and on leaving playback', async () => {
    const idle = await setup();
    idle.playback.resetToIdle();
    await vi.advanceTimersByTimeAsync(4999);
    expect(idle.ops).toEqual(['24']);
    await vi.advanceTimersByTimeAsync(1);
    expect(idle.ops).toEqual(['24', 'restore']);
    idle.display.dispose();

    const failed = await setup();
    failed.world.accept = false;
    failed.start('video_carry_2');
    expect(await failed.display.applyVideoFrameRate(60)).toBe(false);
    expect(failed.ops).toEqual(['24', '60', 'restore']);
    failed.display.dispose();

    const left = await setup();
    left.playback.resetToIdle();
    left.display.leavePlayback();
    expect(left.ops).toEqual(['24', 'restore']);
    left.display.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(left.ops).toEqual(['24', 'restore']);

    const away = await setup();
    away.world.watching = false;
    away.playback.resetToIdle();
    expect(away.ops).toEqual(['24', 'restore']);
    away.display.dispose();
  });
});

describe('Refresh rate switch hold', () => {
  class FakeMedia extends EventTarget {
    public paused = false;
    /** A movie: long enough for a switch that may blank the screen. */
    public duration = 3600;
    public pauses = 0;
    public plays = 0;
    public pause(): void {
      this.pauses += 1;
      this.paused = true;
    }
    public play(): void {
      this.plays += 1;
      this.paused = false;
      this.dispatchEvent(new Event('play'));
    }
  }

  async function setup(
    display: Partial<{ switchHoldMs: number; seamlessOnly: boolean }>,
    rates: readonly number[] = [50, 60, 24],
  ) {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      display: { ...s.display, enabled: true, autoFrameRate: true, switchHoldMs: 1000, seamlessOnly: false, ...display },
    }));
    const playback = new PlaybackStateMachine();
    playback.startSession({ videoId: 'video_hold_01', durationSec: 120 });
    const module = new FluxDisplayModule({
      config: store,
      playback,
      bridge: new FluxBridgeClient({
        transport: {
          invoke: (op) =>
            op === 'capabilities.query'
              ? { platform: 'android-tv', supportsFrameRateHint: true, supportedRefreshRates: rates }
              : true,
        },
      }),
      getContext: () => TRUSTED_CTX,
    });
    module.enable();
    return { store, playback, module, media: new FakeMedia() };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pauses a playing video for the chosen time and then resumes it once', async () => {
    vi.useFakeTimers();
    const { module, media } = await setup({});
    expect(await module.applyVideoFrameRate(24, media)).toBe(true);
    expect(media.pauses).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(media.plays).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(media.plays).toBe(1);
    // The same rate again asks nothing and holds nothing.
    expect(await module.applyVideoFrameRate(24, media)).toBe(true);
    expect(media.pauses).toBe(1);
    module.dispose();
  });

  it('does not pause when off, seamless only, on a single refresh rate, or for a video that never starts', async () => {
    vi.useFakeTimers();
    for (const [settings, rates, paused] of [
      [{ switchHoldMs: 0 }, undefined, false],
      [{ seamlessOnly: true }, undefined, false],
      [{}, [60, 60.0001], false],
      [{}, undefined, true],
    ] as const) {
      const { module, media } = await setup(settings, rates);
      media.paused = paused;
      expect(await module.applyVideoFrameRate(24, media)).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect([media.pauses, media.plays]).toEqual([0, 0]);
      module.dispose();
    }
  });

  it('holds a video that starts during the switch only for the time left', async () => {
    vi.useFakeTimers();
    const early = await setup({});
    early.media.paused = true;
    await early.module.applyVideoFrameRate(24, early.media);
    expect(early.media.pauses).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    early.media.play();
    expect([early.media.pauses, early.media.paused]).toEqual([1, true]);
    await vi.advanceTimersByTimeAsync(599);
    expect(early.media.plays).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect([early.media.plays, early.media.paused]).toEqual([2, false]);
    early.module.dispose();

    const late = await setup({});
    late.media.paused = true;
    await late.module.applyVideoFrameRate(24, late.media);
    await vi.advanceTimersByTimeAsync(1000);
    late.media.play();
    await vi.advanceTimersByTimeAsync(3000);
    expect([late.media.pauses, late.media.plays]).toEqual([0, 1]);
    late.module.dispose();
  });

  it('keeps a video held across a second switch and resumes it once', async () => {
    vi.useFakeTimers();
    const { module, media } = await setup({});
    await module.applyVideoFrameRate(24, media);
    await vi.advanceTimersByTimeAsync(500);
    expect(await module.applyVideoFrameRate(60, media)).toBe(true);
    expect(media.paused).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(media.plays).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect([media.plays, media.paused]).toEqual([1, false]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(media.plays).toBe(1);
    module.dispose();
  });

  it('leaves a viewer resume alone and does not resume a video of an ended playback', async () => {
    vi.useFakeTimers();
    const resumed = await setup({});
    await resumed.module.applyVideoFrameRate(24, resumed.media);
    resumed.media.play();
    resumed.media.pause();
    await vi.advanceTimersByTimeAsync(3000);
    expect(resumed.media.plays).toBe(1);
    resumed.module.dispose();

    const ended = await setup({});
    await ended.module.applyVideoFrameRate(24, ended.media);
    ended.playback.startSession({ videoId: 'video_hold_02', durationSec: 120 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(ended.media.plays).toBe(0);
    ended.module.dispose();
  });

  it('resumes at once when frame rate matching is turned off during the hold', async () => {
    vi.useFakeTimers();
    const { store, module, media } = await setup({});
    await module.applyVideoFrameRate(24, media);
    await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: false } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(media.plays).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(media.plays).toBe(1);
    module.dispose();
  });
});

describe('FluxShare focus', () => {
  it('moves focus to the dialog and returns it when a key closes it', () => {
    const view = new EventTarget();
    const doc = {
      defaultView: view,
      activeElement: null as unknown,
      body: { appendChild: () => undefined },
      createElement: (tag: string) => {
        const element = {
          tagName: tag,
          id: '',
          tabIndex: 0,
          textContent: '',
          isConnected: true,
          ownerDocument: undefined as unknown,
          attrs: {} as Record<string, string>,
          setAttribute(name: string, value: string) {
            this.attrs[name] = value;
          },
          append: () => undefined,
          remove() {
            this.isConnected = false;
          },
          focus() {
            doc.activeElement = element;
          },
          getContext: () => ({ fillRect: () => undefined, fillStyle: '' }),
        };
        element.ownerDocument = doc;
        return element;
      },
    };
    const previous = doc.createElement('button');
    doc.activeElement = previous;
    const share = new FluxShareOverlay(doc as unknown as Document);

    expect(share.show('dQw4w9WgXcQ', 'Scan to watch')).toBe(true);
    const dialog = doc.activeElement as { attrs: Record<string, string>; tabIndex: number };
    expect(dialog).not.toBe(previous);
    expect(dialog.attrs['role']).toBe('dialog');
    expect(dialog.attrs['aria-modal']).toBe('true');
    expect(dialog.tabIndex).toBe(-1);
    const held = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter', repeat: true });
    view.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(dialog);
    // On the TV the engine never sets repeat: the key that chose Share is held while no key-up came.
    view.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
    expect(doc.activeElement).toBe(dialog);
    view.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Enter' }));

    view.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
    expect(doc.activeElement).toBe(previous);
    const repeat = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' });
    expect(view.dispatchEvent(repeat)).toBe(false);
    share.dispose();
  });
});

describe('Frame rate matching turned on with Display', () => {
  it('is accepted once the runtime has enabled the Display module', async () => {
    // Regression: turning Display on probed before its module was enabled, so nothing was measured
    // until the next playing event.
    const { VireoPlayRuntime } = await import('../../core/runtime/vireoplay-runtime.js');
    const rt = new VireoPlayRuntime({ bridgeTransport: { invoke: () => true } });
    await rt.start();
    try {
      const seen: boolean[] = [];
      let settled: Promise<void> = Promise.resolve();
      rt.config.onChange(() => {
        seen.push(rt.display.wantsVideoFrameRate());
        settled = rt.whenModulesSettled().then(() => {
          seen.push(rt.display.wantsVideoFrameRate());
        });
      });
      await rt.config.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: true } }));
      await settled;
      expect(seen).toEqual([false, true]);
    } finally {
      await rt.dispose();
    }
  });
});

describe('Frame rate request in flight', () => {
  async function setupInFlight() {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      display: { ...s.display, enabled: true, autoFrameRate: true, switchHoldMs: 1000, seamlessOnly: false },
    }));
    const playback = new PlaybackStateMachine();
    playback.startSession({ videoId: 'video_inflight_01', durationSec: 120 });
    const answers: ((value: unknown) => void)[] = [];
    const ops: string[] = [];
    const display = new FluxDisplayModule({
      config: store,
      playback,
      bridge: new FluxBridgeClient({
        transport: {
          invoke: (op) => {
            ops.push(op);
            if (op === 'capabilities.query') {
              return { platform: 'android-tv', supportsFrameRateHint: true, supportedRefreshRates: [60, 24] };
            }
            if (op === 'display.setFrameRateHint') {
              return new Promise((resolve) => answers.push(resolve));
            }
            return true;
          },
        },
      }),
      getContext: () => TRUSTED_CTX,
    });
    const media = Object.assign(new EventTarget(), { paused: false, pause: vi.fn(), play: vi.fn() });
    display.enable();
    return { store, playback, display, media, ops, answers };
  }

  it('is undone, without a hold, when matching is turned off or the playback ends while it is pending', async () => {
    for (const change of ['disable', 'setting', 'ended'] as const) {
      const { store, playback, display, media, ops, answers } = await setupInFlight();
      const pending = display.applyVideoFrameRate(24, media);
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      if (change === 'disable') display.disable();
      else if (change === 'setting') await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: false } }));
      else playback.resetToIdle();
      answers[0]?.(true);

      expect(await pending).toBe(false);
      expect(media.pause).not.toHaveBeenCalled();
      expect(display.getRequestedFps()).toBeNull();
      expect(ops.filter((op) => op === 'display.restoreFrameRate')).toHaveLength(1);
      display.dispose();
    }
  });

  it.each([true, false])('respects the pending next video hint (accepted: %s)', async (accepted) => {
    const { display, playback, media, ops, answers } = await setupInFlight();
    const first = display.applyVideoFrameRate(24, media);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    playback.startSession({ videoId: 'video_inflight_02', durationSec: 120 });
    const next = display.applyVideoFrameRate(60, media);
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    answers[0]?.(true);
    expect(await first).toBe(false);
    expect(ops).not.toContain('display.restoreFrameRate');
    expect(media.pause).not.toHaveBeenCalled();
    answers[1]?.(accepted);
    expect(await next).toBe(accepted);
    expect(display.getRequestedFps()).toBe(accepted ? 60 : null);
    playback.resetToIdle();
    expect(ops.filter((op) => op === 'display.restoreFrameRate')).toHaveLength(1);
    display.dispose();
  });

  it('restores the previous hint if playback ends while foreground capabilities reload', async () => {
    const { display, playback, media, ops, answers } = await setupInFlight();
    const first = display.applyVideoFrameRate(24, media);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.(true);
    expect(await first).toBe(true);
    const resumed = display.reapplyAfterResume();
    playback.resetToIdle();
    await resumed;
    expect(display.getRequestedFps()).toBeNull();
    expect(ops.filter((op) => op === 'display.restoreFrameRate')).toHaveLength(1);
    display.dispose();
  });

  it('retries a rejected foreground hint without restoring during the same video', async () => {
    const { display, media, ops, answers } = await setupInFlight();
    const first = display.applyVideoFrameRate(24, media);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.(true);
    expect(await first).toBe(true);
    const resumed = display.reapplyAfterResume();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(answers).toHaveLength(2);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2]?.(true);
    await resumed;
    expect(display.getRequestedFps()).toBe(24);
    expect(ops).not.toContain('display.restoreFrameRate');
    display.dispose();
  });

  it('replays the same session hint after the first request fails before the surface is ready', async () => {
    const { display, media, ops, answers } = await setupInFlight();
    const first = display.applyVideoFrameRate(24, media);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.(false);
    expect(await first).toBe(false);
    expect(display.getRequestedFps()).toBeNull();

    const resumed = display.reapplyAfterResume();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.(true);
    await resumed;
    expect(display.getRequestedFps()).toBe(24);
    expect(ops).not.toContain('display.restoreFrameRate');
    display.dispose();
  });

  it('sends the same rate again after the app returns to the foreground, without a hold', async () => {
    const { display, media, ops, answers } = await setupInFlight();
    const first = display.applyVideoFrameRate(24, media);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.(true);
    expect(await first).toBe(true);
    const pauses = media.pause.mock.calls.length;

    const resumed = display.reapplyAfterResume();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.(true);
    await resumed;
    expect(ops.filter((op) => op === 'display.setFrameRateHint')).toHaveLength(2);
    expect(display.getRequestedFps()).toBe(24);
    expect(media.pause.mock.calls.length).toBe(pauses);
    display.dispose();
  });
});
