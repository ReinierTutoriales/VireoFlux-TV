import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { disabledDependency, FluxUIModule } from '../../modules/interface/flux-ui.js';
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
    // Prefer HDR acts only in Auto quality.
    expect(disabledDependency('smartSpeed.preferHdr', { ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: '2160p' } }))
      .toBe('dependency.autoQuality');
    expect(disabledDependency('smartSpeed.preferHdr', { ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: 'auto' } })).toBeNull();
    expect(disabledDependency('ui.discoveryDays', { ...s, ui: { ...s.ui, discoveryEnabled: false } })).toBe('dependency.discovery');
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
    // Captions: style, size, text color, background, edge (positions on the page).
    const step = async (position: number): Promise<void> => {
      for (let i = 0; i < 12 && ui.getFocusedIndex() < position; i += 1) await ui.handleKeyDown('ArrowDown');
      expect(ui.getFocusedIndex()).toBe(position);
      await ui.handleKeyDown('ArrowRight');
    };
    await step(2);
    expect(store.get().captions.textColor).toBe('#FFFF00');
    await step(3);
    expect(store.get().captions.backgroundColor).toBe('rgba(0, 0, 0, 1)');
    await step(4);
    expect(store.get().captions.edgeStyle).toBe('raised');
    const css = captionStyleCss(store.get().captions);
    expect(css).toContain('color:#FFFF00');
    expect(css).toContain('background-color:rgba(0, 0, 0, 1)');
    await ui.handleKeyDown('BrowserBack');
    expect(ui.openPage('Interface')).toBe(true);
    // FluxUI: AMOLED, clock, 24-hour, reduce motion, menu language.
    await step(4);
    expect(store.get().ui.locale).toBe('es');
    await ui.handleKeyDown('ArrowRight');
    expect(store.get().ui.locale).toBe('en');
    await ui.handleKeyDown('ArrowRight');
    expect(store.get().ui.locale).toBe('auto');
    ui.dispose();
  });
});
