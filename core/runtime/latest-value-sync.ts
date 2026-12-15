/**
 * Keeps native in step with the latest value of a setting.
 *
 * One send is in flight at a time. A change made while a send is in flight is sent once that
 * send settles, so native ends on the latest value even when the user changes it back before
 * native answered. A failed send is not retried by itself, so a failing native is not called in
 * a loop; a value chosen while it was in flight is still sent, and the next call retries.
 * Each call returns a promise that settles once the latest value has been sent or skipped.
 */
export function latestValueSync<T>(
  read: () => T,
  send: (value: T) => Promise<boolean>,
  signal: AbortSignal,
): () => Promise<void> {
  let applied: { value: T } | null = null;
  let running = false;
  let current: Promise<void> = Promise.resolve();
  let dirty = false;
  const run = async (): Promise<void> => {
    running = true;
    try {
      do {
        dirty = false;
        const value = read();
        if (signal.aborted || (applied && Object.is(applied.value, value))) return;
        const ok = await send(value);
        if (signal.aborted) return;
        if (ok) applied = { value };
      } while (dirty);
    } finally {
      running = false;
    }
  };
  return () => {
    if (running) {
      dirty = true;
      return current;
    }
    current = run();
    return current;
  };
}
