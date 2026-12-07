import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { FluxCommandDispatcher } from '../../core/commands/flux-command.js';
import { TvCommandAdapter } from '../../core/commands/tv-command-adapter.js';
import { formatMessage } from '../../modules/interface/flux-strings.js';

// The native engine adds a category with one "VireoFlux TV settings" action as the first item of
// the TV client's Settings page (engine/content-filter/src/settings_entry.rs). OK on the action
// makes the client resolve its serviceEndpoint; that command must open the VireoFlux TV panel and
// must not reach the client. The entry is read from the Rust source so both sides stay in step.
const RUST_SOURCE = readFileSync(
  new URL('../../engine/content-filter/src/settings_entry.rs', import.meta.url),
  'utf8',
);

function entryTexts(constant: 'ENTRY_EN' | 'ENTRY_ES'): string[] {
  const match = new RegExp(`const ${constant}: &\\[u8\\] = entry_json!\\(([^)]*)\\)`, 's').exec(
    RUST_SOURCE,
  );
  if (!match?.[1]) throw new Error(`${constant} not found`);
  return [...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? '');
}

function serviceEndpoint(): Record<string, unknown> {
  const match = /"serviceEndpoint":(\{"signalAction":\{"customAction":\{"action":"[^"]+"\}\}\})/.exec(
    RUST_SOURCE,
  );
  if (!match?.[1]) throw new Error('serviceEndpoint not found');
  return JSON.parse(match[1]) as Record<string, unknown>;
}

describe('VireoFlux TV category in the TV Settings page', () => {
  it('names the action like the panel it opens, in each panel language', () => {
    for (const [constant, locale] of [
      ['ENTRY_EN', 'en'],
      ['ENTRY_ES', 'es'],
    ] as const) {
      const [title, summary, action] = entryTexts(constant);
      expect(title).toBe(formatMessage(locale, 'panel.label'));
      expect(summary).toBeTruthy();
      expect(action).toBeTruthy();
    }
  });

  it('opens the panel when the client resolves the action and keeps it from the client', () => {
    const endpoint = serviceEndpoint();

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
