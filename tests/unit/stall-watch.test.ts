import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STALL_STEP_MS, StallWatch } from '../../core/runtime/stall-watch.js';

function harness(state: Partial<Record<'readyState' | 'currentTime', number>> = {}) {
  let end = 10;
  const video = {
    readyState: 2, currentTime: 10, seeking: false, ...state,
    buffered: { length: 1, start: () => 0, end: () => end },
  };
  const calls: string[] = [];
  let allowed = true;
  const watch = new StallWatch({
    canRecover: () => allowed,
    seek: () => { calls.push('seek'); },
    reload: () => { calls.push('reload'); return true; },
    onStep: () => undefined,
  });
  return {
    watch, video, calls,
    element: video as unknown as HTMLVideoElement,
    receive: () => { end += 1; },
    deny: () => { allowed = false; },
  };
}

describe('StallWatch', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('asks for the position, then loads the title again, once', () => {
    const h = harness();
    h.watch.noteWaiting(h.element);
    vi.advanceTimersByTime(STALL_STEP_MS - 1);
    expect(h.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.calls).toEqual(['seek']);
    h.watch.noteWaiting(h.element); // the seek reports itself as another wait
    vi.advanceTimersByTime(STALL_STEP_MS);
    expect(h.calls).toEqual(['seek', 'reload']);
    h.watch.noteWaiting(h.element);
    vi.advanceTimersByTime(STALL_STEP_MS * 5);
    expect(h.calls).toEqual(['seek', 'reload']);
    expect(vi.getTimerCount()).toBe(0);
    h.watch.newTitle();
    h.watch.noteWaiting(h.element);
    vi.advanceTimersByTime(STALL_STEP_MS * 2);
    expect(h.calls).toEqual(['seek', 'reload', 'seek', 'reload']);
  });

  it('leaves a slow connection that still receives data alone', () => {
    const h = harness();
    h.watch.noteWaiting(h.element);
    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(STALL_STEP_MS - 1);
      h.receive();
      vi.advanceTimersByTime(1);
    }
    expect(h.calls).toEqual([]);
  });

  it('stops when playback goes on or recovery is not allowed', () => {
    const h = harness();
    h.watch.noteWaiting(h.element);
    h.watch.settle();
    expect(vi.getTimerCount()).toBe(0);
    h.watch.noteWaiting(h.element);
    h.deny();
    vi.advanceTimersByTime(STALL_STEP_MS * 3);
    expect(h.calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips the seek before the first metadata', () => {
    const h = harness({ readyState: 0, currentTime: 0 });
    h.watch.noteWaiting(h.element);
    vi.advanceTimersByTime(STALL_STEP_MS);
    expect(h.calls).toEqual([]);
    vi.advanceTimersByTime(STALL_STEP_MS);
    expect(h.calls).toEqual(['reload']);
  });
});
