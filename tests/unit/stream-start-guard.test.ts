import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STREAM_START_TIMEOUT_MS, StreamStartGuard } from '../../modules/content/stream-start-guard.js';

describe('StreamStartGuard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const world = { started: false, visible: true };
    const changes: string[] = [];
    const guard = new StreamStartGuard({
      onChange: (state, reason) => changes.push(`${state}:${reason}`),
      hasStarted: () => world.started,
      isVisible: () => world.visible,
    });
    return { guard, world, changes };
  }

  it('changes nothing and sets no timer while no ad is seen', () => {
    const { guard, changes } = setup();
    guard.watch('a');
    guard.noteError();
    expect(vi.getTimerCount()).toBe(0);
    expect(guard.state).toBe('open');
    expect(changes).toEqual([]);
  });

  it('closes on the first ad and stays closed while videos start', () => {
    const { guard, world, changes } = setup();
    guard.noteAdBreak();
    world.started = true;
    for (const title of ['a', 'b', 'c']) {
      guard.watch(title);
      vi.advanceTimersByTime(STREAM_START_TIMEOUT_MS);
    }
    expect(changes).toEqual(['closed:ad']);
  });

  it('withdraws for good when a video does not start', () => {
    const { guard, changes } = setup();
    guard.noteAdBreak();
    guard.watch('a');
    vi.advanceTimersByTime(STREAM_START_TIMEOUT_MS - 1);
    expect(guard.state).toBe('closed');
    vi.advanceTimersByTime(1);
    guard.noteAdBreak();
    guard.watch('b');
    expect(vi.getTimerCount()).toBe(0);
    expect(changes).toEqual(['closed:ad', 'withdrawn:timeout']);
  });

  it('withdraws on a playback error', () => {
    const { guard, changes } = setup();
    guard.noteAdBreak();
    guard.watch('a');
    guard.noteError();
    guard.noteError();
    expect(vi.getTimerCount()).toBe(0);
    expect(changes).toEqual(['closed:ad', 'withdrawn:error']);
  });

  it('withdraws when ads keep appearing, because they arrive another way', () => {
    const { guard, changes } = setup();
    for (let i = 0; i < 3; i += 1) guard.noteAdBreak();
    expect(guard.state).toBe('closed');
    guard.noteAdBreak();
    expect(changes).toEqual(['closed:ad', 'withdrawn:no-effect']);
  });

  it('does not judge a video left before its time or while the app is hidden', () => {
    const { guard, world } = setup();
    guard.noteAdBreak();
    guard.watch('a');
    vi.advanceTimersByTime(STREAM_START_TIMEOUT_MS - 1);
    guard.watch(null);
    vi.advanceTimersByTime(STREAM_START_TIMEOUT_MS);
    world.visible = false;
    guard.watch('b');
    vi.advanceTimersByTime(STREAM_START_TIMEOUT_MS);
    expect(guard.state).toBe('closed');
  });
});
