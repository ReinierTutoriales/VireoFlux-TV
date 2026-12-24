import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { FluxDim } from '../../modules/display/flux-dim.js';
import { FluxSleep } from '../../modules/display/flux-sleep.js';

type Listener = (event: KeyboardEvent) => void;

function setup() {
  const playback = new PlaybackStateMachine();
  const keys: Listener[] = [];
  const element = () => ({ setAttribute: () => undefined, remove: () => undefined });
  const doc = {
    defaultView: { addEventListener: (type: string, listener: Listener) => { if (type === 'keydown') keys.push(listener); } },
    head: { appendChild: () => undefined },
    body: { appendChild: () => undefined },
    getElementById: () => null,
    createElement: element,
  } as unknown as Document;
  const dim = new FluxDim({ document: doc, playback, getDimAfterMinutes: () => 0 });
  const video = { paused: true, pause: vi.fn(() => { video.paused = true; report('paused'); }) };
  let ad = false;
  const onWarning = vi.fn();
  const onDone = vi.fn();
  const sleep = new FluxSleep({
    playback, getVideo: () => video, isAdShowing: () => ad,
    darken: () => { dim.showBlackScreen(true); },
    isDark: () => dim.getState() === 'black',
    brighten: () => dim.restore(),
    onWarning, onDone,
  });
  const report = (phase: 'playing' | 'paused' | 'ended', currentTimeSec?: number, playbackRate?: number): void => {
    if (phase === 'playing') video.paused = false;
    if (phase === 'ended') video.paused = true;
    playback.updateSession({
      sessionId: playback.getSnapshot().sessionId, phase,
      ...(currentTimeSec === undefined ? {} : { currentTimeSec }),
      ...(playbackRate === undefined ? {} : { playbackRate }),
    });
  };
  const start = (videoId: string, durationSec: number | null = 600): void => {
    playback.startSession({ videoId, durationSec });
    report('playing', 0);
  };
  const press = (): void => {
    const event = { key: 'ArrowUp', timeStamp: 1, preventDefault: () => undefined, stopImmediatePropagation: () => undefined, stopPropagation: () => undefined };
    for (const listener of keys) listener(event as unknown as KeyboardEvent);
  };
  return { playback, dim, sleep, video, onWarning, onDone, report, start, press, setAd: (on: boolean) => { ad = on; } };
}

describe('FluxSleep', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('warns one minute before, then pauses and keeps the screen black until a key', () => {
    const t = setup();
    t.start('aaaaaaaaaaa', null);
    t.sleep.set(30);
    vi.advanceTimersByTime(29 * 60_000 - 1);
    expect(t.onWarning).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.onWarning).toHaveBeenCalledTimes(1);
    expect(t.video.pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(t.video.pause).toHaveBeenCalledTimes(1);
    expect(t.dim.getState()).toBe('black');
    expect(t.sleep.getChoice()).toBe('off');
    expect(t.onDone).toHaveBeenCalledTimes(1);
    // The player going away does not bring the picture back in the night.
    t.playback.resetToIdle();
    vi.advanceTimersByTime(8 * 3_600_000);
    expect(t.dim.getState()).toBe('black');
    // After a key, what the viewer starts plays.
    t.press();
    expect(t.dim.getState()).toBe('off');
    t.start('bbbbbbbbbbb');
    expect(t.video.pause).toHaveBeenCalledTimes(1);
  });

  it('replaces and cancels a pending time, leaving no timer', () => {
    const t = setup();
    t.start('aaaaaaaaaaa');
    t.sleep.set(30);
    t.sleep.set(60);
    vi.advanceTimersByTime(45 * 60_000);
    expect(t.onWarning).not.toHaveBeenCalled();
    t.sleep.set('off');
    expect(vi.getTimerCount()).toBe(0);
    t.sleep.set(90);
    t.sleep.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops at the end of the video before anything else can open, but not at the end of an ad', () => {
    const t = setup();
    t.start('aaaaaaaaaaa', 15);
    t.sleep.set('end');
    t.setAd(true);
    t.report('playing', 14.8);
    expect(t.video.pause).not.toHaveBeenCalled();
    t.setAd(false);
    t.start('bbbbbbbbbbb', 600);
    t.report('playing', 598);
    expect(t.video.pause).not.toHaveBeenCalled();
    // At twice the speed the last update can come earlier.
    t.report('playing', 598.2, 2);
    expect(t.video.pause).toHaveBeenCalledTimes(1);
    expect(t.playback.getSnapshot().phase).toBe('paused');
    expect(t.dim.getState()).toBe('black');
  });

  it('pauses the video that follows when a skip lands on the end, and lets a later resume play', () => {
    const t = setup();
    t.start('aaaaaaaaaaa', 600);
    t.sleep.set('end');
    t.report('ended', 600);
    expect(t.dim.getState()).toBe('black');
    expect(t.video.pause).not.toHaveBeenCalled();
    t.start('bbbbbbbbbbb', 600);
    expect(t.video.pause).toHaveBeenCalledTimes(1);
    expect(t.dim.getState()).toBe('black');
    // Resumed without a key, by voice or from a phone: the picture returns and it keeps playing.
    t.report('playing', 1);
    expect(t.video.pause).toHaveBeenCalledTimes(1);
    expect(t.dim.getState()).toBe('off');
  });

  it('never ends on its own in a live stream', () => {
    const t = setup();
    t.start('aaaaaaaaaaa', null);
    t.sleep.set('end');
    t.report('playing', 5000);
    expect(t.dim.getState()).toBe('off');
    expect(t.sleep.getChoice()).toBe('end');
  });

  it('is chosen in the menu and never stored', async () => {
    const runtime = new VireoPlayRuntime({ document: null });
    await runtime.config.load();
    runtime.ui.enable();
    runtime.ui.open();
    const before = JSON.stringify(runtime.config.get());
    expect(runtime.ui.choiceOptions('playback.sleep')).toEqual(['off', '30 min', '60 min', '90 min', 'sleep-end']);
    expect(runtime.ui.openPage('PlaybackMore')).toBe(true);
    const position = runtime.ui.pageRows('PlaybackMore').indexOf('playback.sleep');
    while (runtime.ui.getFocusedIndex() !== position) runtime.ui.routeKey('ArrowDown');
    // Passing over an option does not start it; resting on one does.
    runtime.ui.routeKey('ArrowRight');
    runtime.ui.routeKey('ArrowRight');
    expect(runtime.sleep.getChoice()).toBe('off');
    await runtime.ui.settled();
    expect(runtime.sleep.getChoice()).toBe(60);
    expect(runtime.ui.choiceValue('playback.sleep')).toBe('60 min');
    expect(JSON.stringify(runtime.config.get())).toBe(before);
    await runtime.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
