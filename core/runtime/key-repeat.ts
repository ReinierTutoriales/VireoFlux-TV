/**
 * Tells a held remote key from a fresh press. On Android TV the pinned engine never sets
 * `KeyboardEvent.repeat`: `CobaltActivity.onKeyDown` forwards every key, auto-repeats included,
 * as a new `KeyEvent` with repeat count 0, and `ImeAdapterImpl.getModifiers` maps only the meta
 * state, never `kIsAutoRepeat`. Android keeps sending key-down while a key is held and sends one
 * key-up on release, so a key-down for a key that is still down is a repeat.
 *
 * The tracker listens at window capture from the first call for that window. A key counts as held
 * only up to `HELD_KEY_GAP_MS` after its last key-down, so a key-up lost to another window (a
 * system dialog) cannot turn a later fresh press into a repeat; blur and hiding also clear it.
 */

/** Longer than Android's slowest key-repeat start (the 1.5 s accessibility touch-and-hold delay). */
export const HELD_KEY_GAP_MS = 1600;

export interface KeyRepeatTracker {
  /** True when `event` repeats a key that is still held; the same event always gets the same answer. */
  isRepeat(event: KeyboardEvent): boolean;
  /** Own the press through release, even when this key dismisses its overlay. */
  consume(event: KeyboardEvent, repeatUntil?: AbortSignal): void;
}

const trackers = new WeakMap<EventTarget, KeyRepeatTracker>();

function createTracker(target: EventTarget): KeyRepeatTracker {
  const held = new Map<string, number>();
  // A held arrow can repeat inside its panel, but never into the player after close.
  const owned = new Map<string, AbortSignal | null>();
  const decided = new WeakMap<Event, boolean>();
  const isRepeat = (event: KeyboardEvent): boolean => {
    let repeat = decided.get(event);
    if (repeat === undefined) {
      const last = held.get(event.key);
      repeat = event.repeat || (last !== undefined && event.timeStamp - last < HELD_KEY_GAP_MS);
      decided.set(event, repeat);
      held.set(event.key, event.timeStamp);
    }
    return repeat;
  };
  const options = { capture: true } as const;
  const stop = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  target.addEventListener('keydown', (event) => {
    const input = event as KeyboardEvent;
    if (!isRepeat(input)) owned.delete(input.key);
    else {
      const owner = owned.get(input.key);
      if (owner === null || owner?.aborted) stop(event);
    }
  }, options);
  target.addEventListener('keyup', (event) => {
    const { key } = event as KeyboardEvent;
    held.delete(key);
    if (owned.delete(key)) stop(event);
  }, options);
  const clear = (): void => {
    held.clear();
    owned.clear();
  };
  // Capture also sees every element's blur as focus moves between rows; only the window's counts.
  target.addEventListener('blur', (event) => event.target === target && clear(), options);
  target.addEventListener('pagehide', clear, options);
  target.addEventListener('visibilitychange', clear, options);
  return {
    isRepeat,
    consume(event, repeatUntil) {
      owned.set(event.key, repeatUntil ?? null);
      stop(event);
    },
  };
}

/** The window's tracker, created and attached on first use; it lives as long as the window. */
export function keyRepeatTracker(target: EventTarget): KeyRepeatTracker {
  let tracker = trackers.get(target);
  if (!tracker) {
    tracker = createTracker(target);
    trackers.set(target, tracker);
  }
  return tracker;
}
