import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { FluxCommandDispatcher } from '../../core/commands/flux-command.js';
import { TvCommandAdapter } from '../../core/commands/tv-command-adapter.js';

// The native engine adds a "VireoFlux TV" category as the first item of the TV client's
// Settings page (engine/content-filter/src/settings_entry.rs). OK on its action makes the client
// resolve the action's serviceEndpoint; that command must open the VireoFlux TV panel and must not
// reach the client. The endpoint is read from the Rust source so both sides stay in step.
function nativeCategory(): Record<string, unknown> {
  const source = readFileSync(
    new URL('../../engine/content-filter/src/settings_entry.rs', import.meta.url),
    'utf8',
  );
  const match = /ENTRY_JSON: &\[u8\] = br#"(.*?)"#;/s.exec(source);
  if (!match?.[1]) throw new Error('ENTRY_JSON not found');
  return JSON.parse(match[1]) as Record<string, unknown>;
}

describe('VireoFlux TV category in the TV Settings page', () => {
  it('is a single first-level category with one action', () => {
    const category = nativeCategory()['settingCategoryCollectionRenderer'] as {
      title: { runs: Array<{ text: string }> };
      categoryId: string;
      items: Array<Record<string, unknown>>;
    };
    expect(category.title.runs[0]?.text).toBe('VireoFlux TV');
    expect(category.categoryId).toBe('SETTING_CAT_VIREOFLUX_TV');
    expect(category.items).toHaveLength(1);
  });

  it('opens the panel when the client resolves the action and keeps it from the client', () => {
    const category = nativeCategory()['settingCategoryCollectionRenderer'] as {
      items: Array<{ settingActionRenderer: { serviceEndpoint: Record<string, unknown> } }>;
    };
    const endpoint = category.items[0]?.settingActionRenderer.serviceEndpoint;
    expect(endpoint).toBeDefined();

    const dispatcher = new FluxCommandDispatcher();
    const toggles: number[] = [];
    dispatcher.register<undefined, boolean>({
      id: 'ui.toggleSettings',
      description: 'toggle',
      execute: () => {
        toggles.push(1);
        return true;
      },
    });
    const original = vi.fn(() => 'client');
    const view = { _yttv: { main: { instance: { resolveCommand: original } } } };
    const adapter = new TvCommandAdapter({ defaultView: view } as unknown as Document, dispatcher);
    const resolve = view._yttv.main.instance.resolveCommand as (cmd: unknown) => unknown;

    expect(resolve(endpoint)).toBe(true);
    expect(toggles).toEqual([1]);
    expect(original).not.toHaveBeenCalled();
    adapter.dispose();
  });
});
