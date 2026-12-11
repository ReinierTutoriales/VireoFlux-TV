import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigurationStore,
  InMemoryStorageAdapter,
} from '../../core/configuration/configuration-store.js';
import { FluxUIModule } from '../../modules/interface/flux-ui.js';

// Regression (code review, 2026-12-09): every setting change rewrote the theme attributes on the
// TV page root and restarted the clock timers, even for settings neither surface shows. Each write
// wakes the page's MutationObservers. FluxUI now touches them only when their own settings change.
function fakeDocument() {
  const rootWrites: string[] = [];
  const attrs: Record<string, string> = {};
  const node = () => ({ id: '', textContent: '', remove: () => undefined, setAttribute: () => undefined });
  const doc = {
    documentElement: {
      setAttribute: (k: string, v: string) => {
        rootWrites.push(k);
        attrs[k] = v;
      },
      getAttribute: (k: string) => attrs[k] ?? null,
      removeAttribute: () => undefined,
    },
    head: { appendChild: () => undefined },
    body: { appendChild: () => undefined },
    getElementById: () => null,
    addEventListener: () => undefined,
    createElement: node,
  } as unknown as Document;
  return { doc, rootWrites, attrs };
}

describe('FluxUI idle writes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves the page root and the clock alone when unrelated settings change', async () => {
    vi.useFakeTimers();
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
    const { doc, rootWrites, attrs } = fakeDocument();
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    expect(rootWrites).toEqual(['data-vireoflux-theme', 'data-vireoflux-reduce-motion']);
    const timers = vi.getTimerCount();

    await store.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }));
    expect(rootWrites).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(timers);

    // Its own setting still applies; the unchanged attribute is not written again.
    await store.update((s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }));
    expect(rootWrites).toEqual([
      'data-vireoflux-theme',
      'data-vireoflux-reduce-motion',
      'data-vireoflux-reduce-motion',
    ]);
    expect(attrs['data-vireoflux-reduce-motion']).toBe(String(store.get().ui.reduceMotion));
    ui.dispose();
  });
});
