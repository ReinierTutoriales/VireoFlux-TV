import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { disabledDependency, FluxUIModule, shownQuality } from '../../modules/interface/flux-ui.js';
import { captionStyleCss } from '../../modules/playback/flux-captions.js';

describe('FluxUI menu audit 2026-12-19', () => {
  it('marks rows that have no effect until their prerequisite is on', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const s = store.get();
    // Pitch and channel speeds are applied only by the speed module.
    for (const id of ['smartSpeed.preservesPitch', 'smartSpeed.channelRate', 'smartSpeed.defaultRate']) {
      expect(disabledDependency(id, { ...s, smartSpeed: { ...s.smartSpeed, enabled: false } })).toBe('dependency.speed');
      expect(disabledDependency(id, { ...s, smartSpeed: { ...s.smartSpeed, enabled: true } })).toBeNull();
    }
    expect(disabledDependency('ui.discoveryDays', { ...s, ui: { ...s.ui, discoveryEnabled: false } })).toBe('dependency.discovery');
    // Local history only feeds Fresh autoplay (menu review 2026-12-22).
    for (const id of ['ui.discoveryEnabled', 'ui.discoveryDays']) {
      expect(disabledDependency(id, { ...s, ui: { ...s.ui, freshAutoplay: false, discoveryEnabled: true } })).toBe('dependency.freshAutoplay');
    }
    expect(disabledDependency('ui.discoveryEnabled', { ...s, ui: { ...s.ui, freshAutoplay: true } })).toBeNull();
    expect(disabledDependency('discover.clear', { ...s, ui: { ...s.ui, freshAutoplay: false } })).toBeNull();
    for (const id of ['captions.textColor', 'captions.backgroundColor', 'captions.edgeStyle']) {
      expect(disabledDependency(id, { ...s, captions: { ...s.captions, enabled: false } })).toBe('dependency.captions');
    }
  });

  it('offers caption color, background, edge and menu language, and stores what the style uses', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const ui = new FluxUIModule({ config: store, document: null });
    ui.enable();
    ui.open();
    expect(ui.openPage('Captions')).toBe(true);
    // Style rows are disabled until Caption style is on: OK opens nothing.
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBeNull();
    await ui.handleKeyDown('ArrowUp');
    await ui.handleKeyDown('Enter');
    expect(store.get().captions.enabled).toBe(true);
    // Every value is a list: OK opens it on the stored option, Down moves, OK stores and returns.
    const choose = async (id: string, value: string): Promise<void> => {
      const position = ui.pageRows(ui.getView()).indexOf(id);
      for (let i = 0; i < 12 && ui.getFocusedIndex() !== position; i += 1) {
        await ui.handleKeyDown(ui.getFocusedIndex() < position ? 'ArrowDown' : 'ArrowUp');
      }
      expect(ui.getFocusedIndex()).toBe(position);
      await ui.handleKeyDown('Enter');
      expect(ui.getOpenChoice()).toBe(id);
      const target = ui.choiceOptions(id).indexOf(value);
      for (let i = 0; i < 12 && ui.getFocusedIndex() !== target; i += 1) {
        await ui.handleKeyDown(ui.getFocusedIndex() < target ? 'ArrowDown' : 'ArrowUp');
      }
      await ui.handleKeyDown('Enter');
      expect(ui.getOpenChoice()).toBeNull();
      expect(ui.getFocusedIndex()).toBe(position);
    };
    await choose('captions.textColor', 'yellow');
    expect(store.get().captions.textColor).toBe('#FFFF00');
    await choose('captions.backgroundColor', 'bg100');
    expect(store.get().captions.backgroundColor).toBe('rgba(0, 0, 0, 1)');
    await choose('captions.edgeStyle', 'edge-raised');
    expect(store.get().captions.edgeStyle).toBe('raised');
    const css = captionStyleCss(store.get().captions);
    expect(css).toContain('color:#FFFF00');
    expect(css).toContain('background-color:rgba(0, 0, 0, 1)');
    // Left returns to the main menu, as Back does.
    await ui.handleKeyDown('ArrowLeft');
    expect(ui.getView()).toBe('menu');
    expect(ui.openPage('Interface')).toBe(true);
    for (const locale of ['es', 'en', 'auto']) {
      await choose('ui.locale', locale);
      expect(store.get().ui.locale).toBe(locale);
    }
    ui.dispose();
  });

  it('lists numbered quality levels only, adds HDR forms only on HDR TVs, and reads the old Screen max as the default', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.writeAtomic('vireoflux.settings', JSON.stringify({ schemaVersion: 5, smartSpeed: { preferredQuality: 'screen', preferHdr: true } }));
    const store = new ConfigurationStore(storage);
    await store.load();
    const s = store.get();
    expect(s.smartSpeed.preferredQuality).toBe('auto');
    let env: { outputLines?: number; supportsHdr: boolean } = { outputLines: 1080, supportsHdr: false };
    const ui = new FluxUIModule({ config: store, document: null, getChoiceEnv: () => env });
    ui.initialize();
    ui.enable();
    try {
      // No choice yet: the row names the highest level the output mode shows, never "Auto".
      expect(shownQuality(s, env)).toBe('1080p');
      expect(shownQuality(s, { outputLines: 1200, supportsHdr: true })).toBe('1080p-hdr');
      ui.open();
      expect(ui.openPage('Video')).toBe(true);
      const row = ui.getItemIndex('smartSpeed.preferredQuality');
      expect(await ui.activateRow(row)).toBe(true);
      // An SDR TV gets ten numbered levels, focused on the one the row shows.
      expect(ui.getFocusedIndex()).toBe(4);
      for (let step = 0; step < 10; step += 1) ui.routeKey('ArrowDown');
      expect(ui.getFocusedIndex()).toBe(9);
      ui.routeKey('Enter');
      await ui.settled();
      expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '144p', preferHdr: false });
      // On an HDR TV each level has an HDR form ahead of it.
      env = { outputLines: 2160, supportsHdr: true };
      expect(await ui.activateRow(row)).toBe(true);
      expect(ui.getFocusedIndex()).toBe(19);
      ui.routeKey('ArrowUp');
      ui.routeKey('Enter');
      await ui.settled();
      expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '144p', preferHdr: true });
    } finally {
      ui.dispose();
    }
  });
});

it('keeps the focused resolution across HDR changes', async () => {
  const store = new ConfigurationStore();
  await store.load();
  let hdr = true;
  const ui = new FluxUIModule({ config: store, document: null,
    getChoiceEnv: () => ({ outputLines: 2160, supportsHdr: hdr }) });
  ui.initialize();
  ui.enable();
  const open = (): boolean => ui.openChoiceList('smartSpeed.preferredQuality');
  const focused = (): string | undefined => ['4320p', '2880p', '2160p', '1440p'][ui.getFocusedIndex()];
  try {
    // Opened with no choice, the list focuses the level of the 2160-line mode (after its HDR form).
    expect(open()).toBe(true);
    expect(ui.getFocusedIndex()).toBe(5);
    // HDR goes away before OK: the focused 4K entry is still the one stored.
    hdr = false;
    ui.routeKey('Enter');
    await ui.settled();
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '2160p', preferHdr: false });
    // Reopened on an SDR list, then HDR returns: focus stays on 4K, now after 4K HDR.
    expect(open()).toBe(true);
    expect(focused()).toBe('2160p');
    hdr = true;
    ui.refreshDisplayChoices();
    expect(ui.getFocusedIndex()).toBe(5);
    ui.routeKey('ArrowUp');
    // HDR goes away with 4K HDR focused: focus falls back to 4K.
    hdr = false;
    ui.refreshDisplayChoices();
    expect(focused()).toBe('2160p');
    for (let i = 0; i < 2; i++) ui.routeKey('ArrowUp');
    ui.routeKey('Enter');
    await ui.settled();
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '4320p', preferHdr: false });
  } finally {
    ui.dispose();
  }
});
