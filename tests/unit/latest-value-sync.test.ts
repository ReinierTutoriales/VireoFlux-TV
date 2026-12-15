import { describe, expect, it } from 'vitest';
import { latestValueSync } from '../../core/runtime/latest-value-sync.js';

/** A send whose answers the test releases one by one. */
function controlledSend(): { sent: string[]; send: (value: string) => Promise<boolean>; answer: (ok?: boolean) => Promise<void> } {
  const sent: string[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  return {
    sent,
    send: (value) => {
      sent.push(value);
      return new Promise((resolve) => waiting.push(resolve));
    },
    answer: async (ok = true) => {
      waiting.shift()?.(ok);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe('latestValueSync', () => {
  it('settles each call once the latest value was sent, and keeps sending after a skipped value', async () => {
    let value = 'a';
    const native = controlledSend();
    const sync = latestValueSync(() => value, native.send, new AbortController().signal);
    let settled = false;
    void sync().then(() => {
      settled = true;
    });
    value = 'b';
    const latest = sync();
    await native.answer();
    expect(settled).toBe(false);
    await native.answer();
    await latest;
    expect(settled).toBe(true);
    expect(native.sent).toEqual(['a', 'b']);
    // An unchanged value settles at once without a send, and later values are still sent.
    await sync();
    value = 'c';
    const next = sync();
    await native.answer();
    await next;
    expect(native.sent).toEqual(['a', 'b', 'c']);
  });

  it('regression: sends Auto again when the user returns to it before native answered AV1', async () => {
    let value = 'auto';
    const native = controlledSend();
    const sync = latestValueSync(() => value, native.send, new AbortController().signal);
    sync();
    await native.answer();
    value = 'av1';
    sync();
    value = 'auto';
    sync();
    await native.answer();
    await native.answer();
    expect(native.sent).toEqual(['auto', 'av1', 'auto']);
  });

  it('regression: sends VP9 chosen while the AV1 send failed', async () => {
    let value = 'auto';
    const native = controlledSend();
    const sync = latestValueSync(() => value, native.send, new AbortController().signal);
    sync();
    await native.answer();
    value = 'av1';
    sync();
    value = 'vp9';
    sync();
    await native.answer(false);
    await native.answer();
    expect(native.sent).toEqual(['auto', 'av1', 'vp9']);
  });

  it('does not retry a failed value by itself', async () => {
    const native = controlledSend();
    const sync = latestValueSync(() => 'x', native.send, new AbortController().signal);
    sync();
    await native.answer(false);
    await native.answer(false);
    expect(native.sent).toEqual(['x']);
  });

  it('sends nothing for an unchanged value and only the latest of several changes', async () => {
    let value = 'a';
    const native = controlledSend();
    const sync = latestValueSync(() => value, native.send, new AbortController().signal);
    sync();
    value = 'b';
    sync();
    value = 'c';
    sync();
    await native.answer();
    await native.answer();
    sync();
    expect(native.sent).toEqual(['a', 'c']);
  });

  it('retries a failed value on the next call and stops after abort', async () => {
    const value = 'x';
    const native = controlledSend();
    const controller = new AbortController();
    const sync = latestValueSync(() => value, native.send, controller.signal);
    sync();
    await native.answer(false);
    sync();
    await native.answer();
    controller.abort();
    sync();
    expect(native.sent).toEqual(['x', 'x']);
  });
});
