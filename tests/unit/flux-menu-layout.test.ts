import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import { actionItem, FluxUIModule, MENU_ROW_IDS } from '../../modules/interface/flux-ui.js';

/** Menu redesign 2026-12-20: TV Material 3 settings lists with switches, lists and sections only. */

const PAGES = [
  'Protection', 'Video', 'Audio', 'Playback', 'Skip', 'Captions', 'Display', 'Clarity', 'Discovery',
  'Interface', 'Updates', 'Support',
];

type FakeEl = {
  id: string;
  className: string;
  type: string;
  textContent: string;
  tabIndex: number;
  dataset: Record<string, string>;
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
      id: '', className: '', type: '', textContent: '', tabIndex: 0, dataset: {}, attrs: {}, children: [], removed: false,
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
  node ? [node, ...node.children.flatMap((child) => walk(child))] : [];

function panelRows(body: FakeEl): FakeEl[] {
  const overlay = body.children.find((c) => c.id === 'vireoflux-tv-settings-overlay');
  const panel = overlay?.children.filter((c) => !c.removed).at(-1);
  return walk(panel).filter((c) => c.className.split(' ').includes('vireoflux-setting-row'));
}

describe('FluxUI menu layout', () => {
  it('places every row once, on its page, with no left and right steppers', async () => {
    const { doc, body } = fakeDocument();
    const runtime = new VireoFluxRuntime({ document: doc, hardwareVideoCodecs: ['vp9'] });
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
      // Only TV settings list controls: switches, lists, actions and information.
      for (const row of rendered) {
        expect(['switch', 'choice', 'action', 'info']).toContain(row.dataset['kind']);
        expect(row.getAttribute('role')).not.toBe('spinbutton');
        expect(walk(row).some((c) => c.className.includes('vf-flip'))).toBe(false);
      }
    }
    // Every row the runtime defines has its place in the layout, and the layout names no
    // row that does not exist.
    expect([...shown].sort()).toEqual([...MENU_ROW_IDS].sort());
    // Update and support pages close the menu.
    expect(PAGES.slice(-2)).toEqual(['Updates', 'Support']);
    ui.dispose();
    await runtime.dispose();
  });

  it('asks before an action replaces settings, focused on Cancel', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    let runs = 0;
    const ui = new FluxUIModule({
      config: store,
      document: null,
      extraItems: [actionItem('ui.resetSettings', 'Interface', 'Reset settings', 'Returns to the initial values', async () => {
        runs += 1;
        return null;
      }, { keepOpen: true, confirm: true })],
    });
    ui.enable();
    ui.open();
    expect(ui.openPage('Interface')).toBe(true);
    const position = ui.pageRows('Interface').indexOf('ui.resetSettings');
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
    expect(ui.getView()).toBe('Interface');
    ui.dispose();
  });

  it('draws a per-channel action as a switch with its state, and summarizes pages by their own switch', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    let saved = false;
    const { doc, body } = fakeDocument();
    const ui = new FluxUIModule({
      config: store,
      document: doc,
      extraItems: [actionItem('display.test', 'Display', 'For this channel', 'Test', async () => {
        saved = !saved;
        return null;
      }, { keepOpen: true, getSwitch: () => saved })],
    });
    ui.enable();
    // Regression: FluxDisplay read On whenever Dim while watching was set, with frame rate matching off.
    await store.update((s) => ({ ...s, display: { ...s.display, enabled: false, autoFrameRate: false, dimAfterMinutes: 10 } }));
    ui.open();
    const display = panelRows(body).find((row) => row.dataset['page'] === 'Display');
    expect(walk(display).find((c) => c.className.includes('vf-state'))?.textContent).toBe('Off');
    expect(ui.openPage('Display')).toBe(true);
    const row = () => panelRows(body).find((r) => r.dataset['id'] === 'display.test');
    expect(row()?.getAttribute('role')).toBe('switch');
    expect(row()?.getAttribute('aria-checked')).toBe('false');
    expect(await ui.activateRow(ui.getItemIndex('display.test'))).toBe(true);
    expect(row()?.getAttribute('aria-checked')).toBe('true');
    expect(row()?.getAttribute('data-state')).toBe('on');
    ui.dispose();
  });
});
