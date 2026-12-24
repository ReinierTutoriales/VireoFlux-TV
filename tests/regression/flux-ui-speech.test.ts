import { describe, expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { FluxUIModule } from '../../modules/interface/flux-ui.js';

// Regression (device audit, onn 4K Pro, 2026-12-09): with TalkBack on, the FluxUI panel was silent.
// Cobalt 27.lts gives TalkBack no view of the page (CobaltA11yHelper exposes nine empty d-pad
// cells); the page speaks through Web Speech when `h5vcc.accessibility.textToSpeech` is true.
type El = {
  id: string;
  className: string;
  type: string;
  textContent: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: El[];
  removed: boolean;
  style: Record<string, string>;
  readonly isConnected: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  addEventListener(): void;
  appendChild(child: El): void;
  focus(): void;
  remove(): void;
};

function harness(textToSpeech: boolean) {
  const makeEl = (): El => {
    const el: El = {
      id: '',
      className: '',
      type: '',
      textContent: '',
      dataset: {},
      attrs: {},
      children: [],
      removed: false,
      style: {},
      get isConnected() {
        return !el.removed;
      },
      setAttribute(k, v) {
        el.attrs[k] = v;
      },
      getAttribute(k) {
        return el.attrs[k] ?? null;
      },
      removeAttribute(k) {
        el.attrs = Object.fromEntries(Object.entries(el.attrs).filter(([name]) => name !== k));
      },
      addEventListener: () => undefined,
      appendChild(child) {
        el.children.push(child);
      },
      focus: () => undefined,
      remove() {
        el.removed = true;
      },
    };
    return el;
  };
  const spoken: string[] = [];
  let cancels = 0;
  const keyListeners: Array<(event: unknown) => void> = [];
  class Utterance {
    public lang = '';
    public constructor(public readonly text: string) {}
  }
  const view = {
    h5vcc: { accessibility: { textToSpeech } },
    speechSynthesis: {
      speak: (u: Utterance) => spoken.push(u.text),
      cancel: () => {
        cancels += 1;
      },
    },
    SpeechSynthesisUtterance: Utterance,
    navigator: { language: 'en-US' },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (type === 'keydown') keyListeners.push(fn);
    },
  };
  const doc = {
    documentElement: makeEl(),
    head: makeEl(),
    body: makeEl(),
    activeElement: null,
    defaultView: view,
    createElement: makeEl,
  } as unknown as Document;
  const press = (key: string) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
    for (const listener of keyListeners) listener(event);
    return event;
  };
  return { doc, spoken, press, keyListeners, cancels: () => cancels };
}

describe('FluxUI speech with the system screen reader', () => {
  it('speaks the focused row and its state, once per change', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const { doc, spoken, press } = harness(true);
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    ui.open();
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/^Ads\. \S/);
    press('ArrowDown');
    expect(spoken).toHaveLength(2);
    expect(spoken[1]).toMatch(/^Home and lists\. \S/);
    // Focus that cannot move does not repeat the row.
    press('ArrowUp');
    press('ArrowUp');
    expect(spoken).toHaveLength(3);
    // Rows add their state: a switch, then a selector's option and each step of it.
    press('Enter');
    expect(spoken.at(-1)).toMatch(/^Block ads\. .*\. Off$/);
    ui.openPage('Playback');
    expect(spoken.at(-1)).toMatch(/\. 1x$/);
    press('ArrowRight');
    expect(spoken.at(-1)).toMatch(/\. 1\.25x$/);
    ui.dispose();
  });

  it('shares one capture listener and leaves unowned keys to the client', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const { doc, keyListeners, press } = harness(false);
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    // The panel's listener plus the shared held-key tracker.
    expect(keyListeners).toHaveLength(2);
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    ui.open();
    expect(keyListeners).toHaveLength(2);
    const target = new EventTarget();
    const later: string[] = [];
    for (const listener of keyListeners) target.addEventListener('keydown', listener);
    target.addEventListener('keydown', (event) => later.push((event as KeyboardEvent).key));
    for (const key of ['ArrowDown', 'Enter', 'BrowserBack', 'MediaPlayPause']) {
      target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
    }
    expect(later).toEqual(['MediaPlayPause']);
    expect(press('MediaPlayPause').defaultPrevented).toBe(false);
    ui.dispose();
  });

  it('keeps Back repeats and release away from the player after closing', () => {
    const { doc } = harness(false);
    const view = Object.assign(new EventTarget(), { navigator: { language: 'en' } });
    Object.assign(doc, { defaultView: view });
    const ui = new FluxUIModule({ config: new ConfigurationStore(), document: doc });
    ui.enable();
    ui.open();
    const send = (type: string, key = 'BrowserBack') =>
      view.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { key, repeat: false }));
    expect(send('keydown', 'ArrowDown')).toBe(false);
    expect(send('keydown', 'ArrowDown')).toBe(false);
    expect(ui.getFocusedIndex()).toBe(2);
    expect(send('keydown')).toBe(false);
    expect(ui.isOpen()).toBe(false);
    expect(send('keydown', 'ArrowDown')).toBe(false);
    expect(send('keyup', 'ArrowDown')).toBe(false);
    expect(send('keydown', 'ArrowDown')).toBe(true);
    expect(send('keydown')).toBe(false);
    expect(send('keydown', 'MediaPlayPause')).toBe(true);
    expect(send('keyup')).toBe(false);
    expect(send('keydown')).toBe(true);
    ui.dispose();
  });

  it('stays silent when the screen reader is off', async () => {
    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();
    const { doc, spoken, press, cancels } = harness(false);
    const ui = new FluxUIModule({ config: store, document: doc });
    ui.enable();
    ui.open();
    press('ArrowDown');
    ui.close();
    expect(spoken).toEqual([]);
    expect(cancels()).toBe(0);
    ui.dispose();
  });
});
