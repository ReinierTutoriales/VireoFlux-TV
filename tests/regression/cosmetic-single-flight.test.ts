import { afterEach, describe, expect, it, vi } from 'vitest';
import { CosmeticShield } from '../../modules/content/cosmetic-shield.js';

// Regression (code review, 2026-12-09): the pending flag was cleared before the generic selector
// request was awaited, so page changes during a request started a second request in parallel, and
// a malformed native answer (no selector array) threw out of the flush as an unhandled rejection.
// Now one request runs at a time; tokens seen meanwhile go out together when it settles.

type Deferred = { classes: string; resolve: (value: unknown) => void; reject: (error: unknown) => void };

function harness() {
  let onRecords: MutationCallback | null = null;
  class FakeObserver {
    public constructor(callback: MutationCallback) {
      onRecords = callback;
    }
    public observe(): void {}
    public disconnect(): void {
      onRecords = null;
    }
  }
  vi.stubGlobal('MutationObserver', FakeObserver);
  const styles: Array<{ id: string; textContent: string; removed: boolean }> = [];
  const doc = {
    documentElement: { nodeType: 1, id: '', className: '', querySelectorAll: () => ({ length: 0, item: () => null }) },
    head: { appendChild: (el: (typeof styles)[number]) => styles.push(el) },
    getElementById: (id: string) => styles.find((el) => !el.removed && el.id === id) ?? null,
    createElement: () => {
      const node = { id: '', textContent: '', removed: false, remove: () => { node.removed = true; } };
      return node;
    },
  } as unknown as Document;
  const requests: Deferred[] = [];
  const shield = new CosmeticShield(doc);
  shield.setGenericResolver(
    (classes) =>
      new Promise<unknown>((resolve, reject) => requests.push({ classes, resolve, reject })) as Promise<string[]>,
  );
  shield.setSelectors(['ytlr-ad-slot-renderer']);
  shield.setEnabled(true);
  shield.setGenericHiding(true);
  const add = (className: string): void => {
    const node = { nodeType: 1, id: '', className, querySelectorAll: () => ({ length: 0, item: () => null }) };
    onRecords?.([{ type: 'childList', addedNodes: { length: 1, 0: node, item: () => node } } as unknown as MutationRecord], {} as MutationObserver);
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { shield, requests, add, settle };
}

describe('CosmeticShield generic selector requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps one request in flight and sends the tokens seen meanwhile in one batch', async () => {
    const { shield, requests, add, settle } = harness();
    add('first');
    await settle();
    expect(requests.map((r) => r.classes)).toEqual(['first']);

    add('second');
    add('third');
    await settle();
    expect(requests).toHaveLength(1);

    requests[0]?.resolve(['.first']);
    await settle();
    expect(requests.map((r) => r.classes)).toEqual(['first', 'second third']);
    requests[1]?.resolve(['.third']);
    await settle();
    expect(shield.getActiveSelectors()).toEqual(['ytlr-ad-slot-renderer', '.first', '.third']);
    shield.dispose();
  });

  it('survives a failed request and a malformed answer, and goes on with later tokens', async () => {
    const { shield, requests, add, settle } = harness();
    add('first');
    await settle();
    add('second');
    requests[0]?.reject(new Error('bridge gone'));
    await settle();
    expect(requests.map((r) => r.classes)).toEqual(['first', 'second']);
    requests[1]?.resolve(undefined);
    await settle();
    add('third');
    await settle();
    requests[2]?.resolve(['.third', 7]);
    await settle();
    expect(shield.getActiveSelectors()).toEqual(['ytlr-ad-slot-renderer', '.third']);
    shield.dispose();
  });

  it('drops an answer from before a reset and does not let it hold back the new page', async () => {
    const { shield, requests, add, settle } = harness();
    add('old-page');
    await settle();
    shield.resetDynamicState();
    add('new-page');
    await settle();
    expect(requests.map((r) => r.classes)).toEqual(['old-page', 'new-page']);
    requests[0]?.resolve(['.old-page']);
    requests[1]?.resolve(['.new-page']);
    await settle();
    expect(shield.getActiveSelectors()).toEqual(['ytlr-ad-slot-renderer', '.new-page']);
    shield.dispose();
  });
});
