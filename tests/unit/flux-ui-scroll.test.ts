import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import {
  FLUX_UI_CSS,
  FluxUIModule,
  listScrollIndicator,
  listScrollOffset,
} from '../../modules/interface/flux-ui.js';

// Regression (device, 2026-12-09): on the TV, moving focus below the last visible row of a page
// (FluxSkip, nine categories) left the focused row outside the panel; the list never scrolled.
// FluxUI now moves the list track itself so the focused row stays visible.
describe('FluxUI list scrolling', () => {
  // A 500 px window over 1000 px of rows, 60 px rows, 15 px of room.
  const view = 500;
  const content = 1000;
  const margin = 15;

  it('does not move while the focused row is visible', () => {
    expect(listScrollOffset(0, 10, 60, view, content, margin)).toBe(0);
    expect(listScrollOffset(0, 420, 60, view, content, margin)).toBe(0);
  });

  it('follows focus down just far enough to show the row with room below it', () => {
    expect(listScrollOffset(0, 480, 60, view, content, margin)).toBe(480 + 60 + margin - view);
  });

  it('follows focus back up, showing the row with room above it', () => {
    expect(listScrollOffset(300, 200, 60, view, content, margin)).toBe(200 - margin);
  });

  it('stops at both ends of the list', () => {
    expect(listScrollOffset(100, 5, 60, view, content, margin)).toBe(0);
    expect(listScrollOffset(0, 950, 60, view, content, margin)).toBe(content - view);
    // A list that fits never moves.
    expect(listScrollOffset(0, 300, 60, view, 400, margin)).toBe(0);
  });

  it('computes scroll indicator size and position without extra DOM reads', () => {
    expect(listScrollIndicator(500, 400, 0)).toEqual({ visible: false, thumbHeight: 0, thumbOffset: 0 });
    expect(listScrollIndicator(500, 1000, 0)).toEqual({ visible: true, thumbHeight: 250, thumbOffset: 0 });
    expect(listScrollIndicator(500, 1000, 500)).toEqual({ visible: true, thumbHeight: 250, thumbOffset: 250 });
  });

  it('clips the list, moves the track with a transform, and styles the scroll indicator', () => {
    expect(FLUX_UI_CSS).toMatch(/\.vf-list\{[^}]*overflow:hidden/);
    expect(FLUX_UI_CSS).not.toMatch(/\.vf-list\{[^}]*overflow-y:auto/);
    // Repeated D-pad movement must not restart a transition behind the focus.
    for (const selector of ['.vf-track', '.vf-scroll-thumb']) {
      const rule = FLUX_UI_CSS.split(`#vireoflux-tv-settings-overlay ${selector}{`)[1]?.split('}')[0];
      expect(rule).toBeDefined();
      expect(rule).not.toContain('transition');
    }
    // Only a single press glides the track and thumb, so a held key never trails the focus.
    expect(FLUX_UI_CSS).toContain(
      '.vf-list[data-glide="true"] .vf-track,#vireoflux-tv-settings-overlay .vf-list[data-glide="true"] .vf-scroll-thumb{transition:transform .15s var(--vf-ease)}',
    );
    expect(FLUX_UI_CSS).toMatch(/\.vf-scroll\[data-visible="true"\]\{opacity:1\}/);
  });

  it.each([true, false])('keeps focus visible after resize without reads at bounds (observer: %s)', async (supported) => {
    let scale = 1;
    let rowPitch = 70;
    let layoutReads = 0;
    let rowReads = 0;
    const listeners = new Map<string, Array<(event: unknown) => void>>();

    const makeEl = () => {
      const el: Record<string, unknown> = {
        id: '',
        className: '',
        type: '',
        textContent: '',
        scrollTop: 0,
        dataset: {} as Record<string, string>,
        attrs: {} as Record<string, string>,
        children: [] as Array<Record<string, unknown>>,
        style: {} as Record<string, string>,
        isConnected: true,
        setAttribute(k: string, v: string) {
          (this.attrs as Record<string, string>)[k] = v;
        },
        getAttribute(k: string) {
          return (this.attrs as Record<string, string>)[k] ?? null;
        },
        removeAttribute(k: string) {
          this.attrs = Object.fromEntries(
            Object.entries(this.attrs as Record<string, string>).filter(([name]) => name !== k),
          );
        },
        addEventListener: () => undefined,
        appendChild(child: Record<string, unknown>) {
          (this.children as Array<Record<string, unknown>>).push(child);
        },
        focus: () => undefined,
        remove() {
          this.isConnected = false;
        },
      };
      return el;
    };

    let reflow: () => void = () => undefined;
    const observed = new Set<unknown>();
    const viewObj = {
      ResizeObserver: supported ? class {
        constructor(callback: () => void) { reflow = callback; }
        observe(node: unknown) { observed.add(node); }
        disconnect() { observed.clear(); }
      } : undefined,
      navigator: { language: 'es-ES' },
      addEventListener: (type: string, fn: (event: unknown) => void, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal?.aborted) return;
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };

    let listNode: Record<string, unknown> | undefined;
    let trackNode: Record<string, unknown> | undefined;

    const getStyle = (node: Record<string, unknown> | undefined) =>
      node?.style as Record<string, string> | undefined;
    const getChildren = (node: Record<string, unknown> | undefined) =>
      node?.children as Array<Record<string, unknown>> | undefined;

    const doc = {
      documentElement: makeEl(),
      head: makeEl(),
      body: makeEl(),
      activeElement: null,
      defaultView: viewObj,
      createElement: () => {
        const el = makeEl();
        return new Proxy(el, {
          set(target, prop, value) {
            target[prop as string] = value;
            if (prop === 'className' && value === 'vf-list') {
              listNode = target;
              Object.defineProperty(target, 'clientHeight', {
                get: () => {
                  layoutReads += 1;
                  return Math.round(420 * scale);
                },
                configurable: true,
              });
            }
            if (prop === 'className' && value === 'vf-track') {
              trackNode = target;
              Object.defineProperty(target, 'offsetHeight', {
                get: () => {
                  layoutReads += 1;
                  const rows = (target.children as Array<Record<string, unknown>>).length;
                  return rows * Math.round(rowPitch * scale);
                },
                configurable: true,
              });
            }
            if (prop === 'className' && typeof value === 'string' && value.includes('vireoflux-setting-row')) {
              const rowIndex = getChildren(trackNode)?.length ?? 0;
              Object.defineProperty(target, 'offsetTop', {
                get: () => { rowReads++; return rowIndex * Math.round(rowPitch * scale); },
                configurable: true,
              });
              Object.defineProperty(target, 'offsetHeight', {
                get: () => { rowReads++; return Math.round(62 * scale); },
                configurable: true,
              });
            }
            return true;
          },
        });
      },
    } as unknown as Document;

    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    ui.open();

    // 100 ArrowUp presses at row 0 must perform 0 layout reads.
    layoutReads = 0;
    const keyDownListeners = listeners.get('keydown') ?? [];
    for (let i = 0; i < 100; i += 1) {
      for (const fn of keyDownListeners) {
        fn({ key: 'ArrowUp', repeat: false, preventDefault: () => undefined, stopImmediatePropagation: () => undefined });
      }
    }
    expect(layoutReads).toBe(0);

    // Open FluxSkip (10 rows and the Categories header at 720p) and move to the last row.
    expect(ui.openPage('Skip')).toBe(true);
    const rows = () => getChildren(trackNode)?.filter((node) => String(node.className).includes('vireoflux-setting-row'));
    expect(getChildren(trackNode)?.filter((node) => node.className === 'vf-section')).toHaveLength(1);
    const descriptions = () => rows()?.map((row) =>
      getChildren(getChildren(row)?.[0])?.[1]?.textContent);
    const edges = () => listNode?.attrs;
    expect(edges()).toMatchObject({ 'data-more-above': 'false', 'data-more-below': 'true' });
    expect(descriptions()?.[0]).toContain('Activa');
    expect(descriptions()?.slice(1).join(' ')).not.toContain('Requiere Saltar segmentos');
    const categoryLabel = () => (rows()?.[1]?.attrs as Record<string, string> | undefined)?.['aria-label'];
    expect(categoryLabel()).toContain('Requiere Saltar segmentos');
    for (let i = 0; i < 12; i += 1) {
      for (const fn of keyDownListeners) {
        fn({ key: 'ArrowDown', repeat: false, preventDefault: () => undefined, stopImmediatePropagation: () => undefined });
      }
    }
    expect(getStyle(trackNode)?.transform).toBe('translateY(-350px)');
    expect(edges()).toMatchObject({ 'data-more-above': 'true', 'data-more-below': 'false', 'data-glide': 'true' });

    // A held key (repeat) snaps the list instead of gliding behind the focus.
    const press = (key: string, repeat: boolean, times: number) => {
      for (let i = 0; i < times; i += 1) {
        for (const fn of keyDownListeners) {
          fn({ key, repeat, preventDefault: () => undefined, stopImmediatePropagation: () => undefined });
        }
      }
    };
    press('ArrowUp', true, 12);
    expect(getStyle(trackNode)?.transform).toBe('');
    expect(edges()).toMatchObject({ 'data-more-above': 'false', 'data-glide': 'false' });
    press('ArrowDown', false, 12);
    expect(getStyle(trackNode)?.transform).toBe('translateY(-350px)');
    expect(edges()).toMatchObject({ 'data-glide': 'true' });

    // On the TV the engine never sets repeat: key-downs with no key-up in between are a held key.
    let now = 1000;
    const tvKey = (type: string, key: string) => {
      const event = { key, repeat: false, timeStamp: (now += 50), preventDefault: () => undefined, stopImmediatePropagation: () => undefined };
      for (const fn of listeners.get(type) ?? []) fn(event);
    };
    for (let i = 0; i < 12; i += 1) tvKey('keydown', 'ArrowUp');
    tvKey('keyup', 'ArrowUp');
    expect(getStyle(trackNode)?.transform).toBe('');
    expect(edges()).toMatchObject({ 'data-glide': 'false' });
    for (let i = 0; i < 12; i += 1) {
      tvKey('keydown', 'ArrowDown');
      tvKey('keyup', 'ArrowDown');
    }
    expect(getStyle(trackNode)?.transform).toBe('translateY(-350px)');
    expect(edges()).toMatchObject({ 'data-glide': 'true' });

    // Resize from 720p to 1080p (1.5x): scroll offset must recalculate so the last row stays inside the list.
    scale = 1.5;
    if (supported) reflow();
    else for (const fn of listeners.get('resize') ?? []) fn({});
    expect(getStyle(trackNode)?.transform).toBe('translateY(-525px)');
    expect(edges()).toMatchObject({ 'data-glide': 'false' });
    const scrollEl = getChildren(listNode)?.[1];
    expect((scrollEl?.attrs as Record<string, string> | undefined)?.['data-visible']).toBe('true');

    layoutReads = 0;
    await store.update((s) => ({ ...s, ui: { ...s.ui, clock24Hour: !s.ui.clock24Hour } }));
    expect(layoutReads).toBe(0);

    // Changing Skip adds or removes dependency text without a viewport resize.
    const thumb = getChildren(scrollEl)?.[0];
    expect(getStyle(thumb)?.height).toBe('344px');
    rowPitch = 90;
    await store.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }));
    expect(descriptions()?.[0]).not.toContain('Activa');
    expect(categoryLabel()).not.toContain('Requiere Saltar segmentos');
    expect(getStyle(thumb)?.height).toBe('267px');
    expect(getStyle(trackNode)?.transform).toBe('translateY(-836px)');
    rowPitch = 70;
    await store.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }));
    expect(getStyle(thumb)?.height).toBe('344px');
    expect(getStyle(trackNode)?.transform).toBe('translateY(-525px)');

    // A font substitution changes row heights with no resize or settings event.
    if (supported) {
      expect(observed.size).toBe(2);
      rowPitch = 90;
      reflow();
      expect(getStyle(trackNode)?.transform).toBe('translateY(-836px)');
    }
    // The short Clarity page fits, even after a long page was scrolled.
    rowReads = 0;
    expect(ui.openPage('Clarity')).toBe(true);
    expect(edges()).toMatchObject({ 'data-more-above': 'false', 'data-more-below': 'false' });
    ui.routeKey('ArrowDown');
    expect(rowReads).toBe(0);
    ui.dispose();
    expect(observed.size).toBe(0);
  });
});
