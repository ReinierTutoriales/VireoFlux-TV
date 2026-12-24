import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { disabledDependency, FluxUIModule, MENU_ROW_IDS, shownQuality } from '../../modules/interface/flux-ui.js';
import { captionStyleCss } from '../../modules/playback/flux-captions.js';

describe('FluxUI menu audit 2026-12-19', () => {
  it('has no switch for behavior that is always on, and only rows a switch really gates are disabled', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const s = store.get();
    // Menu review 2026-12-22: speed, caption style and fresh autoplay apply without a switch.
    for (const id of ['smartSpeed.enabled', 'captions.enabled', 'ui.freshAutoplay', 'ui.discoveryEnabled', 'ui.discoveryDays', 'playback.info', 'smartSkip.savedTime']) {
      expect(MENU_ROW_IDS).not.toContain(id);
    }
    for (const id of ['smartSpeed.preservesPitch', 'smartSpeed.channelRate', 'smartSpeed.defaultRate', 'captions.textColor', 'discover.clear']) {
      expect(disabledDependency(id, s)).toBeNull();
    }
  });

  it('offers caption color, background, edge and menu language, and stores what the style uses', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const ui = new FluxUIModule({ config: store, document: null });
    ui.enable();
    ui.open();
    // Every value is a selector: Left and Right move over its options and it stores where it stops.
    const choose = async (id: string, value: string): Promise<void> => {
      const position = ui.pageRows(ui.getView()).indexOf(id);
      while (ui.getFocusedIndex() !== position) ui.routeKey(ui.getFocusedIndex() < position ? 'ArrowDown' : 'ArrowUp');
      const options = ui.choiceOptions(id);
      const from = options.indexOf(ui.choiceValue(id) ?? '');
      const target = options.indexOf(value);
      expect(Math.min(from, target), id).toBeGreaterThanOrEqual(0);
      for (let i = from; i !== target; i += Math.sign(target - from)) ui.routeKey(target > from ? 'ArrowRight' : 'ArrowLeft');
      await ui.settled();
      expect(ui.getFocusedIndex()).toBe(position);
    };
    expect(ui.openPage('CaptionStyle')).toBe(true);
    await choose('captions.textColor', 'yellow');
    expect(store.get().captions.textColor).toBe('#FFFF00');
    await choose('captions.edgeStyle', 'edge-raised');
    expect(store.get().captions.edgeStyle).toBe('raised');
    expect(ui.openPage('Audio')).toBe(true);
    await choose('captions.backgroundColor', 'bg100');
    expect(store.get().captions.backgroundColor).toBe('rgba(0, 0, 0, 1)');
    const css = captionStyleCss(store.get().captions);
    expect(css).toContain('color:#FFFF00');
    expect(css).toContain('background-color:rgba(0, 0, 0, 1)');
    expect(ui.openPage('System')).toBe(true);
    for (const locale of ['es', 'en', 'auto']) {
      await choose('ui.locale', locale);
      expect(store.get().ui.locale).toBe(locale);
    }
    ui.dispose();
  });

  it('lists numbered quality levels only, on SDR and HDR TVs, and reads the old Screen max as the default', async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.writeAtomic('vireoplay.settings', JSON.stringify({ schemaVersion: 5, smartSpeed: { preferredQuality: 'screen', preferHdr: true } }));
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
      expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '144p', preferHdr: true });
      // On an HDR TV the list is the same: HDR is a switch, and picking a level keeps it.
      env = { outputLines: 2160, supportsHdr: true };
      expect(await ui.activateRow(row)).toBe(true);
      expect(ui.getFocusedIndex()).toBe(9);
      ui.routeKey('ArrowUp');
      ui.routeKey('Enter');
      await ui.settled();
      expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '240p', preferHdr: true });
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
  try {
    // Opened with no choice, the list focuses the level of the 2160-line mode.
    expect(ui.openChoiceList('smartSpeed.preferredQuality')).toBe(true);
    expect(ui.getFocusedIndex()).toBe(2);
    // HDR goes away and returns while the list is open: focus and the stored level stay on 4K.
    for (hdr of [false, true, false]) {
      ui.refreshDisplayChoices();
      expect(ui.getFocusedIndex()).toBe(2);
    }
    const { preferHdr } = store.get().smartSpeed;
    ui.routeKey('Enter');
    await ui.settled();
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '2160p', preferHdr });
  } finally {
    ui.dispose();
  }
});
