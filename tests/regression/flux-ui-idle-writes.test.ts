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
  const body = { appendChild: vi.fn() };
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
    body,
    getElementById: () => null,
    addEventListener: () => undefined,
    createElement: node,
  } as unknown as Document;
  return { doc, rootWrites, attrs, body };
}

describe('FluxUI idle writes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('suspends the clock while hidden and realigns a single timer on return', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 13, 9, 15, 30));
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true, clock24Hour: true } }));
    const { doc, body } = fakeDocument();
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    const clock = body.appendChild.mock.calls[0]?.[0] as HTMLElement;
    expect(clock.textContent).toBe('09:15');
    vi.advanceTimersByTime(30_000);
    expect(clock.textContent).toBe('09:16');

    Object.assign(doc, { visibilityState: 'hidden' });
    ui.syncClock();
    await store.update((s) => ({ ...s, ui: { ...s.ui, locale: 'es' } }));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(185_000);
    Object.assign(doc, { visibilityState: 'visible' });
    ui.syncClock();
    ui.syncClock();
    expect(clock.textContent).toBe('09:19');
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(55_000);
    expect(clock.textContent).toBe('09:20');
    ui.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves the page root and the clock alone when unrelated settings change', async () => {
    vi.useFakeTimers();
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
    const { doc, rootWrites, attrs } = fakeDocument();
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    expect(rootWrites).toEqual(['data-vireoplay-theme', 'data-vireoplay-reduce-motion']);
    const timers = vi.getTimerCount();

    await store.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }));
    expect(rootWrites).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(timers);

    // Its own setting still applies; the unchanged attribute is not written again.
    await store.update((s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }));
    expect(rootWrites).toEqual([
      'data-vireoplay-theme',
      'data-vireoplay-reduce-motion',
      'data-vireoplay-reduce-motion',
    ]);
    expect(attrs['data-vireoplay-reduce-motion']).toBe(String(store.get().ui.reduceMotion));

    // Size and contrast mark the root only while they differ from the initial look.
    await store.update((s) => ({ ...s, ui: { ...s.ui, menuSize: 'large', highContrast: true } }));
    expect(attrs).toMatchObject({ 'data-vireoplay-size': 'large', 'data-vireoplay-contrast': 'high' });
    expect(rootWrites).toHaveLength(5);
    ui.dispose();
  });
});
