import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { FLUX_ICONS } from '../../modules/interface/flux-icons.js';
import { actionItem, FluxUIModule, MENU_ROW_IDS, ROW_ICONS } from '../../modules/interface/flux-ui.js';

/** Menu redesign 2026-12-24: six categories always in view, selectors changed in place. */

const CATEGORIES = ['Ads', 'Home', 'Video', 'Audio', 'Playback', 'System'];
const SUBPAGES = [
  'Activity', 'Hidden', 'VideoMore', 'AudioMore', 'CaptionStyle', 'SkipMore', 'PlaybackMore',
  'Accessibility', 'Updates', 'Backup', 'Support',
];
const PAGES = [...CATEGORIES, ...SUBPAGES];

type FakeEl = {
  id: string;
  className: string;
  type: string;
  textContent: string;
  tabIndex: number;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  removed: boolean;
  readonly isConnected: boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: () => void;
  appendChild: (child: FakeEl) => void;
  focus: () => void;
  remove: () => void;
};

function fakeDocument(): { doc: Document; body: FakeEl } {
  let active: FakeEl | null = null;
  const makeEl = (): FakeEl => {
    const el: FakeEl = {
      id: '', className: '', type: '', textContent: '', tabIndex: 0, dataset: {}, style: {}, attrs: {}, children: [], removed: false,
      get isConnected() { return !el.removed; },
      setAttribute(k, v) { el.attrs[k] = v; },
      getAttribute(k) { return el.attrs[k] ?? null; },
      removeAttribute(k) { el.attrs = Object.fromEntries(Object.entries(el.attrs).filter(([name]) => name !== k)); },
      addEventListener: () => undefined,
      appendChild(child) { el.children.push(child); },
      focus() { active = el; },
      remove() { el.removed = true; },
    };
    return el;
  };
  const body = makeEl();
  const doc = {
    documentElement: makeEl(), head: makeEl(), body,
    get activeElement() { return active; },
    createElement: () => makeEl(),
    addEventListener: () => undefined,
  } as unknown as Document;
  return { doc, body };
}

const walk = (node: FakeEl | undefined): FakeEl[] =>
  node && !node.removed ? [node, ...node.children.flatMap((child) => walk(child))] : [];

const press = async (ui: FluxUIModule, ...keys: string[]): Promise<void> => {
  for (const key of keys) ui.routeKey(key);
  await ui.settled();
};

/** Moves focus inside the open page to the row with this id. */
function focusRow(ui: FluxUIModule, id: string): void {
  const position = ui.pageRows(ui.getView()).indexOf(id);
  expect(position, id).toBeGreaterThanOrEqual(0);
  // Tab walks every card in order, also the ones that share a line.
  while (ui.getFocusedIndex() !== position) ui.routeKey('Tab');
}

function panelRows(body: FakeEl): FakeEl[] {
  return walk(body).filter((c) => c.className.split(' ').includes('vireoplay-setting-row'));
}

describe('FluxUI menu layout', () => {
  it('places every row once, on its page, with one kind of control', async () => {
    const { doc, body } = fakeDocument();
    const runtime = new VireoPlayRuntime({ document: doc, hardwareVideoCodecs: ['vp9'] });
    const ui = runtime.ui;
    ui.enable();
    ui.open();
    expect(new Set(MENU_ROW_IDS).size).toBe(MENU_ROW_IDS.length);
    const shown: string[] = [];
    for (const page of PAGES) {
      const rows = ui.pageRows(page);
      expect(rows.length).toBeGreaterThan(0);
      shown.push(...rows);
      expect(ui.openPage(page)).toBe(true);
      const rendered = panelRows(body);
      expect(rendered.map((row) => row.dataset['id'])).toEqual(rows);
      for (const row of rendered) {
        expect(['switch', 'choice', 'action', 'info', 'page']).toContain(row.dataset['kind']);
        const segments = walk(row).filter((c) => c.className === 'vf-segment');
        expect(row.getAttribute('role') === 'slider', row.dataset['id']).toBe(segments.length > 0);
        // A selector never has more options than fit in its row.
        expect(segments.length).toBeLessThanOrEqual(7);
      }
    }
    // Every row the runtime defines has its place in the layout, and the layout names no
    // row that does not exist.
    expect([...shown].sort()).toEqual([...MENU_ROW_IDS].sort());
    // Each subpage is reached from one row, and every category fits in at most seven rows.
    for (const page of SUBPAGES) expect(shown.filter((id) => id === `page.${page}`), page).toHaveLength(1);
    for (const page of CATEGORIES) expect(ui.pageRows(page).length, page).toBeLessThanOrEqual(7);
    ui.dispose();
    await runtime.dispose();
  });

  it('draws an icon on every card, one that exists in the bundled font', () => {
    expect(Object.keys(ROW_ICONS).sort()).toEqual([...MENU_ROW_IDS].sort());
    const used = new Set<string>(Object.values(ROW_ICONS));
    for (const icon of used) expect(Object.keys(FLUX_ICONS)).toContain(icon);
    // The font carries nothing that is not drawn.
    const frame = ['shield', 'home', 'high_quality', 'volume_up', 'speed', 'tune', 'arrow_back', 'check', 'chevron_right'];
    expect(Object.keys(FLUX_ICONS).filter((icon) => !used.has(icon) && !frame.includes(icon))).toEqual([]);
  });

  it('reaches every card with the arrows, and moves between the two of a line', async () => {
    const { doc, body } = fakeDocument();
    const runtime = new VireoPlayRuntime({ document: doc, hardwareVideoCodecs: ['vp9'] });
    const { ui } = runtime;
    ui.enable();
    ui.open();
    for (const page of PAGES) {
      ui.openPage(page);
      const sides = panelRows(body).map((row) => row.dataset['side']);
      const reached = new Set([0]);
      for (let presses = 0; presses < 40; presses += 1) {
        const from = ui.getFocusedIndex();
        reached.add(from);
        // A card on the left hands focus to the one on its right, and Left brings it back.
        if (sides[from] === 'start' && sides[from + 1] === 'end') {
          ui.routeKey('ArrowRight');
          expect(ui.getFocusedIndex(), page).toBe(from + 1);
          reached.add(from + 1);
          ui.routeKey('ArrowLeft');
          expect(ui.getFocusedIndex(), page).toBe(from);
        }
        ui.routeKey('ArrowDown');
      }
      expect(reached.size, page).toBe(sides.length);
      expect(ui.getView()).toBe(page);
      // Selectors and information never share a line.
      for (const row of panelRows(body)) {
        if (row.getAttribute('role') === 'slider' || row.dataset['kind'] === 'info') expect(row.dataset['side']).toBe('full');
      }
    }
    // Up and Down keep to their side across a full-width card.
    ui.openPage('Video');
    const hdr = ui.pageRows('Video').indexOf('smartSpeed.preferHdr');
    while (ui.getFocusedIndex() !== hdr) ui.routeKey('ArrowDown');
    ui.routeKey('ArrowRight');
    ui.routeKey('ArrowDown');
    ui.routeKey('ArrowUp');
    expect(ui.getFocusedIndex()).toBe(hdr + 1);
    // A held key does not cross, and Left from the left card leaves the page.
    ui.routeKey('ArrowLeft', { repeat: true });
    expect(ui.getFocusedIndex()).toBe(hdr + 1);
    await press(ui, 'ArrowLeft', 'ArrowLeft');
    expect(ui.getView()).toBe('menu');
    ui.dispose();
    await runtime.dispose();
  });

  it('names what a hiding switch does to its content, on the card and in speech', async () => {
    const { ui, store, body } = await openUi();
    await store.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: true, hideShorts: false } }));
    ui.openPage('Home');
    const state = () => walk(panelRows(body).find((row) => row.dataset['id'] === 'contentFilter.hideShorts'))
      .find((c) => c.className === 'vf-row-state')?.textContent;
    expect(state()).toBe('Shown');
    await press(ui, 'Enter');
    expect(state()).toBe('Hidden');
    ui.dispose();
  });

  it('asks before an action replaces settings, focused on Cancel', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    let runs = 0;
    const ui = new FluxUIModule({
      config: store,
      document: null,
      extraItems: [actionItem('ui.resetSettings', 'Backup', 'Reset settings', 'Returns to the initial values', async () => {
        runs += 1;
        return null;
      }, { keepOpen: true, confirm: true })],
    });
    ui.enable();
    ui.open();
    expect(ui.openPage('Backup')).toBe(true);
    const position = ui.pageRows('Backup').indexOf('ui.resetSettings');
    for (let i = 0; i < position; i += 1) await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBe('ui.resetSettings');
    expect(ui.getFocusedIndex()).toBe(0);
    // Cancel returns to the row without running the action.
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBeNull();
    expect(ui.getFocusedIndex()).toBe(position);
    expect(runs).toBe(0);
    // Confirm runs it once.
    await ui.handleKeyDown('Enter');
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(runs).toBe(1);
    expect(ui.getView()).toBe('Backup');
    ui.dispose();
  });

  it('draws a per-channel action as a switch with its state', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    let saved = false;
    const { doc, body } = fakeDocument();
    const ui = new FluxUIModule({
      config: store,
      document: doc,
      extraItems: [actionItem('display.test', 'Video', 'For this channel', 'Test', async () => {
        saved = !saved;
        return null;
      }, { keepOpen: true, getSwitch: () => saved })],
    });
    ui.enable();
    ui.open();
    expect(ui.openPage('Video')).toBe(true);
    const row = () => panelRows(body).find((r) => r.dataset['id'] === 'display.test');
    expect(row()?.getAttribute('role')).toBe('switch');
    expect(row()?.getAttribute('aria-checked')).toBe('false');
    expect(await ui.activateRow(ui.getItemIndex('display.test'))).toBe(true);
    expect(row()?.getAttribute('aria-checked')).toBe('true');
    expect(row()?.getAttribute('data-state')).toBe('on');
    ui.dispose();
  });

  async function openUi(options: Partial<ConstructorParameters<typeof FluxUIModule>[0]> = {}) {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const { doc, body } = fakeDocument();
    const ui = new FluxUIModule({ config: store, document: doc, ...options });
    ui.enable();
    ui.open();
    return { ui, store, body };
  }

  it('keeps the categories in view and moves between them, their page and its subpages with the D-pad', async () => {
    const { ui, body } = await openUi();
    const tabs = () => walk(body).filter((c) => c.className === 'vf-nav-row');
    const seen: string[] = [];
    for (let i = 0; i < CATEGORIES.length; i += 1) {
      expect(ui.getView()).toBe('menu');
      expect(tabs().map((tab) => tab.dataset['page'])).toEqual(CATEGORIES);
      const selected = tabs().filter((tab) => tab.getAttribute('aria-selected') === 'true');
      expect(selected).toHaveLength(1);
      seen.push(selected[0]?.dataset['page'] ?? '');
      // The page on the right already shows its rows before it is entered.
      expect(panelRows(body).map((row) => row.dataset['id'])).toEqual(ui.pageRows(seen[i] ?? ''));
      ui.routeKey('ArrowDown');
    }
    expect(seen).toEqual(CATEGORIES);
    ui.routeKey('ArrowUp');
    ui.routeKey('ArrowRight');
    expect(ui.getView()).toBe('Playback');
    focusRow(ui, 'page.SkipMore');
    ui.routeKey('Enter');
    expect(ui.getView()).toBe('SkipMore');
    // Back returns to the row that opened the subpage, then to its category, then closes.
    ui.routeKey('Escape');
    expect(ui.getView()).toBe('Playback');
    expect(ui.getFocusedIndex()).toBe(ui.pageRows('Playback').indexOf('page.SkipMore'));
    ui.routeKey('Escape');
    expect(ui.getView()).toBe('menu');
    expect(ui.getFocusedIndex()).toBe(CATEGORIES.indexOf('Playback'));
    ui.routeKey('Escape');
    expect(ui.isOpen()).toBe(false);
    ui.dispose();
  });

  it('changes a selector in place and stores the option it rests on once', async () => {
    vi.useFakeTimers();
    try {
      const { ui, store, body } = await openUi();
      let writes = 0;
      store.onChange(() => { writes += 1; });
      ui.openPage('Audio');
      focusRow(ui, 'captions.fontSizePercent');
      const chosen = () => walk(panelRows(body).find((row) => row.dataset['id'] === 'captions.fontSizePercent'))
        .filter((c) => c.className === 'vf-segment' && c.getAttribute('data-on') === 'true').map((c) => c.textContent);
      const sample = () => walk(body).find((c) => c.className === 'vf-sample-text')?.style['fontSize'];
      expect(chosen()).toEqual(['100%']);
      ui.routeKey('ArrowRight');
      ui.routeKey('ArrowRight');
      // The row and the caption sample show the new option at once; nothing is stored in between.
      expect(chosen()).toEqual(['150%']);
      expect(sample()).toBe('150%');
      expect(store.get().captions.fontSizePercent).toBe(100);
      await vi.advanceTimersByTimeAsync(399);
      expect(writes).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(writes).toBe(1);
      expect(store.get().captions.fontSizePercent).toBe(150);
      expect(chosen()).toEqual(['150%']);
      // Leaving the row stores it without the wait.
      ui.routeKey('ArrowRight');
      ui.routeKey('ArrowDown');
      await ui.settled();
      expect(store.get().captions.fontSizePercent).toBe(175);
      expect(writes).toBe(2);
      ui.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a selector with Left only from its first option, and never changes it with Back or a held key', async () => {
    const { ui, store } = await openUi();
    ui.openPage('Audio');
    focusRow(ui, 'captions.fontSizePercent');
    await press(ui, 'ArrowLeft');
    expect(store.get().captions.fontSizePercent).toBe(75);
    expect(ui.getView()).toBe('Audio');
    await press(ui, 'ArrowLeft');
    expect(ui.getView()).toBe('menu');
    ui.routeKey('ArrowRight');
    focusRow(ui, 'captions.fontSizePercent');
    // The last option stays put, and Back leaves with the value as it is.
    await press(ui, 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight');
    expect(store.get().captions.fontSizePercent).toBe(200);
    for (const key of ['ArrowLeft', 'ArrowRight', 'Enter', 'Escape']) expect(ui.routeKey(key, { repeat: true })).toBe(true);
    await ui.settled();
    expect(ui.getView()).toBe('Audio');
    await press(ui, 'Escape');
    expect(ui.getView()).toBe('menu');
    expect(store.get().captions.fontSizePercent).toBe(200);
    // OK on a selector that shows every option goes to the next one, and around the end.
    ui.routeKey('ArrowRight');
    focusRow(ui, 'captions.fontSizePercent');
    await press(ui, 'Enter');
    expect(ui.getOpenChoice()).toBeNull();
    expect(store.get().captions.fontSizePercent).toBe(75);
    ui.dispose();
  });

  it('keeps HDR as its own switch, and both in the entries of the player\'s own quality list', async () => {
    let supportsHdr = true;
    const { ui, store } = await openUi({ getChoiceEnv: () => ({ outputLines: 2160, supportsHdr }) });
    ui.openPage('Video');
    focusRow(ui, 'smartSpeed.preferredQuality');
    await store.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferHdr: true } }));
    await press(ui, 'ArrowLeft');
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '1440p', preferHdr: true });
    // OK opens every level, without HDR forms and without an automatic entry.
    ui.routeKey('Enter');
    expect(ui.getOpenChoice()).toBe('smartSpeed.preferredQuality');
    const levels = ui.choiceOptions('smartSpeed.preferredQuality');
    expect(levels).toHaveLength(10);
    expect(levels.filter((level) => !/^\d+p$/.test(level))).toEqual([]);
    ui.routeKey('Escape');
    focusRow(ui, 'smartSpeed.preferHdr');
    await press(ui, 'Enter');
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '1440p', preferHdr: false });
    expect(await ui.applyChoice('smartSpeed.preferredQuality', '2160p-hdr')).toBe(true);
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '2160p', preferHdr: true });
    // A TV without HDR cannot turn it on, and the player's list has no HDR entry.
    supportsHdr = false;
    expect(await ui.activateRow(ui.getItemIndex('smartSpeed.preferHdr'))).toBe(false);
    expect(await ui.applyChoice('smartSpeed.preferredQuality', '2160p-hdr')).toBe(false);
    ui.dispose();
  });

  it('shows the clock, the title options and the side menu entries as one control each, over the stored settings', async () => {
    const { ui, store } = await openUi();
    ui.openPage('System');
    focusRow(ui, 'ui.clock');
    expect(ui.choiceOptions('ui.clock')).toEqual(['off', 'clock-12', 'clock-24']);
    expect(await ui.applyChoice('ui.clock', 'clock-12')).toBe(true);
    expect(store.get().ui).toMatchObject({ showClock: true, clock24Hour: false });
    expect(await ui.applyChoice('ui.clock', 'clock-24')).toBe(true);
    expect(store.get().ui).toMatchObject({ showClock: true, clock24Hour: true });
    expect(await ui.applyChoice('ui.clock', 'off')).toBe(true);
    expect(store.get().ui.showClock).toBe(false);

    // Titles and thumbnails work without a master switch: the last one off turns ClearView off.
    await store.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: false, replaceTitles: true, replaceThumbnails: true } }));
    await ui.activateRow(ui.getItemIndex('clearView.replaceTitles'));
    expect(store.get().clearView).toMatchObject({ enabled: true, replaceTitles: true, replaceThumbnails: false });
    await ui.activateRow(ui.getItemIndex('clearView.replaceThumbnails'));
    expect(store.get().clearView).toMatchObject({ enabled: true, replaceTitles: true, replaceThumbnails: true });
    await ui.activateRow(ui.getItemIndex('clearView.replaceThumbnails'));
    await ui.activateRow(ui.getItemIndex('clearView.replaceTitles'));
    expect(store.get().clearView.enabled).toBe(false);

    await store.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: true } }));
    const guide = ui.pageRows('Hidden').filter((id) => id.startsWith('contentFilter.guide.'));
    expect(guide).toHaveLength(5);
    for (const id of guide) expect(await ui.activateRow(ui.getItemIndex(id))).toBe(true);
    expect([...store.get().contentFilter.hiddenGuideEntries].sort()).toEqual(guide.map((id) => id.slice(20)).sort());
    ui.dispose();
  });

  it('adds the bundled font from bytes with the first surface, and removes it on disable', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const { doc } = fakeDocument();
    const fonts = new Set<unknown>();
    let ready: () => void = () => undefined;
    class Face {
      load(): Promise<void> { return new Promise((resolve) => { ready = resolve; }); }
      constructor(readonly family: string, readonly source: Uint8Array, readonly descriptors: { weight: string }) {}
    }
    Object.assign(doc, { fonts, defaultView: { FontFace: Face, addEventListener: () => undefined } });
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    expect(fonts.size).toBe(0);
    ui.open();
    ui.close();
    ui.open();
    expect(fonts.size).toBe(2);
    const [icons, face] = [...fonts] as [Face, Face];
    expect(face.family).toBe('VireoPlay Sans');
    expect(face.descriptors.weight).toBe('400 600');
    // Icons stay hidden until their font can draw them: their characters mean nothing in another.
    expect(icons.family).toBe('VireoPlay Symbols');
    expect(String.fromCharCode(...icons.source.slice(0, 4))).toBe('wOF2');
    expect(doc.documentElement.getAttribute('data-vireoplay-icons')).toBeNull();
    ready();
    await Promise.resolve();
    expect(doc.documentElement.getAttribute('data-vireoplay-icons')).toBe('');
    // WOFF2 signature: the page's font-src refuses data: URLs, so the bytes go in directly.
    expect(String.fromCharCode(...face.source.slice(0, 4))).toBe('wOF2');
    ui.disable();
    expect(fonts.size).toBe(0);
  });
});
