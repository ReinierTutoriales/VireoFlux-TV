import { describe, expect, it } from 'vitest';
import { HELD_KEY_GAP_MS, keyRepeatTracker } from '../../core/runtime/key-repeat.js';

function fakeWindow() {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const target = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
  } as unknown as EventTarget;
  const fire = (type: string, event: object = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
    return event as KeyboardEvent;
  };
  return { target, fire, listeners };
}

const down = (key: string, timeStamp: number, repeat = false) => ({ key, timeStamp, repeat });

describe('keyRepeatTracker', () => {
  it('marks a key-down while the same key is still down as a repeat, as the engine never does', () => {
    const { target, fire } = fakeWindow();
    const tracker = keyRepeatTracker(target);
    expect(keyRepeatTracker(target)).toBe(tracker);

    const first = fire('keydown', down('ArrowDown', 0));
    expect(tracker.isRepeat(first)).toBe(false);
    // Android repeats a held key after the long-press delay, then about every 50 ms.
    const held = [400, 450, 500].map((t) => fire('keydown', down('ArrowDown', t)));
    expect(held.map((event) => tracker.isRepeat(event))).toEqual([true, true, true]);
    // The same event always gets the same answer, whoever asks first.
    expect(tracker.isRepeat(first)).toBe(false);

    fire('keyup', { key: 'ArrowDown' });
    expect(tracker.isRepeat(fire('keydown', down('ArrowDown', 520)))).toBe(false);
    // Another key does not count as holding this one.
    expect(tracker.isRepeat(fire('keydown', down('Enter', 530)))).toBe(false);
    expect(tracker.isRepeat(fire('keydown', down('Enter', 900)))).toBe(true);
  });

  it('decides before its own listener when a consumer asks first, and keeps the engine flag', () => {
    const { target, fire } = fakeWindow();
    const tracker = keyRepeatTracker(target);
    const event = down('Enter', 0, true) as unknown as KeyboardEvent;
    expect(tracker.isRepeat(event)).toBe(true);
    fire('keydown', event);
    expect(tracker.isRepeat(event)).toBe(true);
  });

  it('forgets a key whose key-up was lost, after the gap, on blur or when the page is hidden', () => {
    const { target, fire } = fakeWindow();
    const tracker = keyRepeatTracker(target);
    fire('keydown', down('Enter', 0));
    expect(tracker.isRepeat(fire('keydown', down('Enter', HELD_KEY_GAP_MS)))).toBe(false);
    // Focus moving between rows blurs elements; that is not the window losing focus.
    fire('keydown', down('Enter', 5_000));
    fire('blur', { target: {} });
    expect(tracker.isRepeat(fire('keydown', down('Enter', 5_050)))).toBe(true);
    fire('keyup', { key: 'Enter' });
    for (const type of ['blur', 'pagehide', 'visibilitychange']) {
      fire('keydown', down('Enter', 10_000));
      fire(type, { target });
      expect(tracker.isRepeat(fire('keydown', down('Enter', 10_050)))).toBe(false);
      fire('keyup', { key: 'Enter' });
    }
  });
});
