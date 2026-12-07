import { describe, expect, it, vi } from 'vitest';
import { FluxCommandDispatcher } from '../../core/commands/flux-command.js';
import { GUIDE_ENTRY_ACTION, TvCommandAdapter } from '../../core/commands/tv-command-adapter.js';

// The TV client resolves a side menu entry's command as soon as the entry gains focus (observed on
// client 7.20261206 with the entry the native engine adds above Settings). Focus alone must never
// open the panel; OK on that focused entry must, on remotes without a Menu key.
type KeyListener = (event: KeyboardEvent) => void;

function setup() {
  const dispatcher = new FluxCommandDispatcher();
  const toggles: string[] = [];
  dispatcher.register<undefined, boolean>({
    id: 'ui.toggleSettings',
    description: 'toggle',
    execute: () => {
      toggles.push('toggle');
      return true;
    },
  });
  const original = vi.fn(() => 'client');
  let keydown: KeyListener | null = null;
  const view = {
    _yttv: { main: { instance: { resolveCommand: original } } },
    addEventListener: (type: string, listener: KeyListener) => {
      if (type === 'keydown') keydown = listener;
    },
  };
  const body = { isConnected: true };
  const entry = { isConnected: true };
  const other = { isConnected: true };
  const doc = { defaultView: view, body, activeElement: body as unknown } as unknown as Omit<
    Document,
    'activeElement'
  > & { activeElement: unknown };
  const adapter = new TvCommandAdapter(doc as unknown as Document, dispatcher);
  const resolve = (cmd: Record<string, unknown>) =>
    (view._yttv.main.instance.resolveCommand as (c: Record<string, unknown>) => unknown)(cmd);
  const press = (key: string) => {
    const event = {
      key,
      defaultPrevented: false,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    };
    keydown?.(event as unknown as KeyboardEvent);
    return event;
  };
  return { adapter, doc, entry, other, original, press, resolve, toggles };
}

const ENTRY_COMMAND = { signalAction: { customAction: { action: GUIDE_ENTRY_ACTION } } };

describe('VireoFlux TV side menu entry', () => {
  it('records focus without opening the panel and opens it on OK', () => {
    const { adapter, doc, entry, original, press, resolve, toggles } = setup();
    doc.activeElement = entry;
    expect(resolve(ENTRY_COMMAND)).toBe(true);
    // The entry's own command never reaches the client and focus alone opens nothing.
    expect(original).not.toHaveBeenCalled();
    expect(toggles).toEqual([]);

    expect(press('ArrowDown').preventDefault).not.toHaveBeenCalled();
    const ok = press('Enter');
    expect(toggles).toEqual(['toggle']);
    expect(ok.preventDefault).toHaveBeenCalled();
    expect(ok.stopImmediatePropagation).toHaveBeenCalled();
    adapter.dispose();
  });

  it('leaves OK to the client once focus has moved away from the entry', () => {
    const { adapter, doc, entry, other, press, resolve, toggles } = setup();
    doc.activeElement = entry;
    resolve(ENTRY_COMMAND);
    doc.activeElement = other;
    const ok = press('Enter');
    expect(toggles).toEqual([]);
    expect(ok.preventDefault).not.toHaveBeenCalled();
    // The record is dropped, so returning to the entry needs its command again.
    doc.activeElement = entry;
    press('Enter');
    expect(toggles).toEqual([]);
    adapter.dispose();
  });

  it('ignores OK after disposal and forwards other commands to the client', () => {
    const { adapter, doc, entry, original, press, resolve, toggles } = setup();
    resolve({ browseEndpoint: { browseId: 'FEtopics' } });
    expect(original).toHaveBeenCalledTimes(1);
    doc.activeElement = entry;
    resolve(ENTRY_COMMAND);
    adapter.dispose();
    press('Enter');
    expect(toggles).toEqual([]);
  });
});
