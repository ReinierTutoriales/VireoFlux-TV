import { describe, expect, it, vi } from 'vitest';
import {
  ConfigurationStore,
  InMemoryStorageAdapter,
  SETTINGS_BACKUP_KEY,
  SETTINGS_STORAGE_KEY,
  type StorageAdapter,
} from '../../core/configuration/configuration-store.js';
import { DocumentCommandAdapter } from '../../core/commands/document-command-adapter.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { BLACK_SCREEN_WAIT_MS, FluxDim } from '../../modules/display/flux-dim.js';
import { encodeQr, QR_MAX_BYTES } from '../../modules/interface/flux-qr.js';
import {
  FluxShareOverlay,
  REPOSITORY_URL,
  reportUrlFor,
  shareUrlFor,
  SUPPORT_URL,
} from '../../modules/interface/flux-share.js';

/** Decoded with OpenCV's QRCodeDetector when this golden was recorded (2026-12-05). */
const GOLDEN_URL = 'https://youtu.be/dQw4w9WgXcQ';
const GOLDEN = [
    '11111110110011110101001111111',
    '10000010110011001100001000001',
    '10111010001010001010101011101',
    '10111010101100110000101011101',
    '10111010011100101111001011101',
    '10000010001001011111001000001',
    '11111110101010101010101111111',
    '00000000100000011110000000000',
    '10110111000111010111101001011',
    '11000001011011110011001110001',
    '11011111100111001010010100110',
    '01111000011000001010111100001',
    '00101011011010110000110101100',
    '10011101101000101011001000111',
    '00101111011011011001110100111',
    '11001100010010101010011110010',
    '10000110111100111010010011010',
    '01100001101110101001100101110',
    '10100010110011111110010100100',
    '00110001011011100110001010100',
    '01111110011111101011111111100',
    '00000000101010011000100011111',
    '11111110100010110101101011010',
    '10000010101011110010100011001',
    '10111010010110001010111110101',
    '10111010110110000001010111010',
    '10111010100000100110100100101',
    '10000010001011010110100111010',
    '11111110101010000110110111010'
];

/** Version 4-L symbol of the repository link, decoded with jsQR 1.4.0 when recorded (2026-12-09). */
const GOLDEN_V4 = [
  '111111100100000111111111001111111',
  '100000101101100000000110101000001',
  '101110100111001010100110001011101',
  '101110101101000011001010001011101',
  '101110100010111100101110001011101',
  '100000101010011110101110101000001',
  '111111101010101010101010101111111',
  '000000000000110100011101100000000',
  '111110111110101101010010010101010',
  '001110000100000111011001001000111',
  '101000111101100000101010000111010',
  '110000001111001010001110011010100',
  '000101101101000010000010110111000',
  '100101011110111100011111001100011',
  '111101100100011110000000011110010',
  '010100010010110100110100111100100',
  '010001110000101100001011110110010',
  '101000010000000110011001001001011',
  '101100111011100001001100111001010',
  '111011010101001010100111010000100',
  '100100111011000010110011100010010',
  '111110000110111101111101001001011',
  '100110111000011111000100011101010',
  '100011010100110101111110111111100',
  '100011110110101100001011111110001',
  '000000001010000110101000100011101',
  '111111101011100000101111101011010',
  '100000100111001010011101100011100',
  '101110101001000010110010111110000',
  '101110101100111101010101110110011',
  '101110101110011111001111110001100',
  '100000101000110101110110000101100',
  '111111101110101100001011101001010',
];

describe('FluxVault (regression CFG-01: memory and storage diverged after a failed write)', () => {
  it('keeps memory equal to storage when a write fails, and accepts later writes', async () => {
    const backing = new InMemoryStorageAdapter();
    let fail = false;
    const storage: StorageAdapter = {
      read: (key) => backing.read(key),
      writeAtomic: (key, value) => {
        if (fail) throw new Error('QuotaExceededError');
        backing.writeAtomic(key, value);
      },
    };
    const store = new ConfigurationStore(storage);
    await store.load();
    const changed = vi.fn();
    store.onChange(changed);

    fail = true;
    await expect(
      store.update((s) => ({ ...s, ui: { ...s.ui, clock24Hour: true } })),
    ).rejects.toThrow('QuotaExceededError');
    expect(store.get().ui.clock24Hour).toBe(false);
    expect(backing.read(SETTINGS_STORAGE_KEY)).toBeNull();
    expect(changed).not.toHaveBeenCalled();

    fail = false;
    await store.update((s) => ({ ...s, ui: { ...s.ui, clock24Hour: true } }));
    expect(store.get().ui.clock24Hour).toBe(true);
    expect(JSON.parse(backing.read(SETTINGS_STORAGE_KEY) ?? '{}').ui.clock24Hour).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('serializes each settings snapshot once per write and skips unchanged notifications', async () => {
    const store = new ConfigurationStore();
    await store.load();
    const changed = vi.fn();
    store.onChange(changed);
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
      expect(stringify).toHaveBeenCalledTimes(2);
      stringify.mockClear();
      await store.reset();
      expect(stringify).toHaveBeenCalledTimes(2);
      stringify.mockClear();
      await store.restoreBackup();
      expect(stringify).toHaveBeenCalledTimes(2);
    } finally {
      stringify.mockRestore();
    }
    await store.load();
    await store.update((s) => ({ ...s }));
    expect(store.get().ui.showClock).toBe(true);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('applies concurrent updates in order without losing either', async () => {
    const store = new ConfigurationStore();
    await store.load();
    await Promise.all([
      store.update((s) => ({ ...s, ui: { ...s.ui, clock24Hour: true } })),
      store.update((s) => ({ ...s, ui: { ...s.ui, reduceMotion: true } })),
    ]);
    expect(store.get().ui).toMatchObject({ clock24Hour: true, reduceMotion: true });
  });

  it('backs up unreadable or migrated data and swaps it back on restore', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(SETTINGS_STORAGE_KEY, '{broken');
    const store = new ConfigurationStore(storage);
    await store.load();
    expect(storage.read(SETTINGS_BACKUP_KEY)).toBe('{broken');
    expect(await store.restoreBackup()).toBe(false);

    const old = JSON.stringify({ schemaVersion: 3, ui: { clock24Hour: true } });
    storage.writeAtomic(SETTINGS_STORAGE_KEY, old);
    await new ConfigurationStore(storage).load();
    expect(storage.read(SETTINGS_BACKUP_KEY)).toBe(old);
  });

  it('resets to defaults, keeps the native-owned FluxShield switch, and restore undoes it', async () => {
    const store = new ConfigurationStore();
    await store.load();
    await store.update((s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, enabled: true, hideShorts: true },
      ui: { ...s.ui, clock24Hour: true },
    }));
    await store.reset();
    await store.reset();
    expect(store.get().ui.clock24Hour).toBe(false);
    expect(store.get().contentFilter).toMatchObject({ enabled: true, hideShorts: false });

    await store.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: false } }));
    expect(await store.restoreBackup()).toBe(true);
    expect(store.get().ui.clock24Hour).toBe(true);
    expect(store.get().contentFilter).toMatchObject({ enabled: false, hideShorts: true });
  });
});

describe('FluxShare QR', () => {
  it('encodes the canonical link exactly as the decoded golden', () => {
    const rows = encodeQr(GOLDEN_URL)?.map((row) => row.map((d) => (d ? '1' : '0')).join(''));
    expect(rows).toEqual(GOLDEN);
  });

  it('uses version 3-M up to 42 bytes, 4-L up to 78 and 5-L up to 106', () => {
    expect(encodeQr('x'.repeat(42))).toHaveLength(29);
    expect(encodeQr('x'.repeat(43))).toHaveLength(33);
    expect(encodeQr('x'.repeat(78))).toHaveLength(33);
    expect(encodeQr('x'.repeat(79))).toHaveLength(37);
    expect(QR_MAX_BYTES).toBe(106);
    expect(encodeQr(SUPPORT_URL)).toHaveLength(33);
    const rows = encodeQr(REPOSITORY_URL)?.map((row) => row.map((d) => (d ? '1' : '0')).join(''));
    expect(rows).toEqual(GOLDEN_V4);
  });

  it('shows only the fixed VireoPlayTV links', () => {
    const appended: unknown[] = [];
    const doc = {
      defaultView: new EventTarget(),
      activeElement: null,
      body: { appendChild: (node: unknown) => appended.push(node) },
      createElement: (tag: string) => ({
        tagName: tag,
        ownerDocument: { activeElement: null },
        setAttribute: () => undefined,
        append: () => undefined,
        remove: () => undefined,
        getContext: () => ({ fillRect: () => undefined, fillStyle: '' }),
      }),
    } as unknown as Document;
    const share = new FluxShareOverlay(doc);
    expect(share.showLink('https://example.com/', 'x')).toBe(false);
    expect(share.showLink(`${SUPPORT_URL}?x=1`, 'x')).toBe(false);
    expect(appended).toHaveLength(0);
    expect(share.showLink(SUPPORT_URL, 'Donate')).toBe(true);
    expect(share.showLink(REPOSITORY_URL, 'Source')).toBe(true);
    share.dispose();
  });

  it('fills the report page with plain facts that fit in the code, and nothing else', () => {
    const base = `${REPOSITORY_URL}/issues/new`;
    const full = reportUrlFor({ version: '12.34.56', android: 'Android 8.1', abi: 'armeabi-v7a' });
    expect(full).toBe(`${base}?title=12.34.56,+Android+8.1,+armeabi-v7a:+`);
    expect(new URL(full).searchParams.get('title')).toBe('12.34.56, Android 8.1, armeabi-v7a: ');
    expect(encodeQr(full)).toHaveLength(37);
    expect(reportUrlFor({ version: '0.1.25' })).toBe(`${base}?title=0.1.25:+`);
    expect(reportUrlFor({})).toBe(base);
    expect(reportUrlFor({ version: '1&labels=x', android: '\u00f1' })).toBe(base);
  });

  it('rejects text over capacity and invalid video ids', () => {
    expect(encodeQr('x'.repeat(QR_MAX_BYTES))).not.toBeNull();
    expect(encodeQr('x'.repeat(QR_MAX_BYTES + 1))).toBeNull();
    expect(shareUrlFor('dQw4w9WgXcQ')).toBe(GOLDEN_URL);
    for (const bad of ['', 'short', 'dQw4w9WgXcQ1', 'dQw4w9WgXc/', 'javascript:x']) {
      expect(shareUrlFor(bad)).toBeNull();
    }
    expect(new FluxShareOverlay(null).show('dQw4w9WgXcQ', 'x')).toBe(false);
  });
});

interface FakeElement {
  id: string;
  attrs: Record<string, string>;
  removed: boolean;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

function fakeDocument(): { doc: Document; view: EventTarget; children: FakeElement[] } {
  const view = new EventTarget();
  const children: FakeElement[] = [];
  const doc = {
    defaultView: view,
    body: { appendChild: (el: FakeElement) => children.push(el) },
    createElement: (): FakeElement => ({
      id: '',
      attrs: {},
      removed: false,
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      remove() {
        this.removed = true;
      },
    }),
  };
  return { doc: doc as unknown as Document, view, children };
}

function key(view: EventTarget, name: string): KeyboardEvent {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key: name });
  view.dispatchEvent(event);
  return event as KeyboardEvent;
}

describe('FluxDim', () => {
  it('does not query idle preferences per key when dimming is disabled', () => {
    const { doc, view } = fakeDocument();
    const playback = new PlaybackStateMachine();
    const getDimAfterMinutes = vi.fn(() => 0);
    const dim = new FluxDim({ document: doc, playback, getDimAfterMinutes });
    const { snapshot } = playback.startSession({ videoId: 'abcDEF12345', durationSec: 60 });
    playback.updateSession({ sessionId: snapshot.sessionId, phase: 'playing' });
    getDimAfterMinutes.mockClear();
    for (let i = 0; i < 100; i++) key(view, 'ArrowDown');
    expect(getDimAfterMinutes).not.toHaveBeenCalled();
    dim.dispose();
  });

  it('counts the idle time through buffering and from one video to the next', () => {
    // Before 2026-12-24 every stall and every new video started the count again, so a list of
    // videos shorter than the chosen time never dimmed.
    vi.useFakeTimers();
    try {
      const { doc } = fakeDocument();
      const playback = new PlaybackStateMachine();
      const dim = new FluxDim({ document: doc, playback, getDimAfterMinutes: () => 5 });
      const start = (videoId: string): number => {
        const { sessionId } = playback.startSession({ videoId, durationSec: 180 }).snapshot;
        playback.updateSession({ sessionId, phase: 'playing' });
        return sessionId;
      };
      const first = start('abcDEF12345');
      vi.advanceTimersByTime(2 * 60_000);
      playback.updateSession({ sessionId: first, phase: 'buffering' });
      vi.advanceTimersByTime(5000);
      playback.updateSession({ sessionId: first, phase: 'playing' });
      vi.advanceTimersByTime(55_000);
      playback.updateSession({ sessionId: first, phase: 'ended' });
      const second = start('zyxWVU98765');
      vi.advanceTimersByTime(2 * 60_000 - 1);
      expect(dim.getState()).toBe('off');
      vi.advanceTimersByTime(1);
      expect(dim.getState()).toBe('dimmed');

      // The next video keeps the dimmed picture; with nothing left to play it returns.
      playback.updateSession({ sessionId: second, phase: 'ended' });
      const third = start('abcDEF12345');
      vi.advanceTimersByTime(BLACK_SCREEN_WAIT_MS);
      expect(dim.getState()).toBe('dimmed');
      playback.updateSession({ sessionId: third, phase: 'paused' });
      vi.advanceTimersByTime(BLACK_SCREEN_WAIT_MS);
      expect(dim.getState()).toBe('off');

      // Resumed from a phone after a long pause: the idle time starts again.
      playback.updateSession({ sessionId: third, phase: 'playing' });
      vi.advanceTimersByTime(5 * 60_000 - 1);
      expect(dim.getState()).toBe('off');
      dim.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the black screen while the key that chose it is still held', () => {
    const { doc, view } = fakeDocument();
    const dim = new FluxDim({ document: doc, playback: new PlaybackStateMachine(), getDimAfterMinutes: () => 0 });
    // The client's menu acts on key-down, and the engine sends repeats as plain key-downs.
    key(view, 'Enter');
    expect(dim.showBlackScreen()).toBe(true);
    expect(key(view, 'Enter').defaultPrevented).toBe(true);
    expect(dim.getState()).toBe('black');
    view.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Enter' }));
    key(view, 'Enter');
    expect(dim.getState()).toBe('off');
    dim.dispose();
  });

  it('changes the volume without waking a dimmed or black screen', () => {
    vi.useFakeTimers();
    try {
      const { doc, view } = fakeDocument();
      const playback = new PlaybackStateMachine();
      const dim = new FluxDim({ document: doc, playback, getDimAfterMinutes: () => 5 });
      const { sessionId } = playback.startSession({ videoId: 'abcDEF12345', durationSec: 600 }).snapshot;
      playback.updateSession({ sessionId, phase: 'playing' });
      vi.advanceTimersByTime(5 * 60_000);
      for (const state of ['dimmed', 'black'] as const) {
        if (state === 'black') dim.showBlackScreen();
        for (const name of ['AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute']) {
          expect(key(view, name).defaultPrevented).toBe(false);
          expect(dim.getState()).toBe(state);
        }
        view.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Unidentified', keyCode: 175 }));
        expect(dim.getState()).toBe(state);
      }
      expect(key(view, 'Enter').defaultPrevented).toBe(true);
      expect(dim.getState()).toBe('off');
      dim.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('dims after idle playback, wakes on a consumed key, and follows the playback phase', () => {
    vi.useFakeTimers();
    try {
      const { doc, view, children } = fakeDocument();
      const playback = new PlaybackStateMachine();
      let minutes = 5;
      const dim = new FluxDim({ document: doc, playback, getDimAfterMinutes: () => minutes });
      const later = vi.fn();
      view.addEventListener('keydown', later);

      const { snapshot: { sessionId } } = playback.startSession({ videoId: 'abcDEF12345', durationSec: 600 });
      playback.updateSession({ sessionId, phase: 'playing' });
      vi.advanceTimersByTime(4 * 60_000);
      key(view, 'ArrowUp'); // remote input restarts the idle time
      vi.advanceTimersByTime(4 * 60_000);
      expect(dim.getState()).toBe('off');
      vi.advanceTimersByTime(60_000);
      expect(dim.getState()).toBe('dimmed');
      expect(children[0]?.attrs['data-state']).toBe('dimmed');

      const wake = key(view, 'Enter');
      expect(wake.defaultPrevented).toBe(true);
      expect(later).toHaveBeenCalledTimes(1); // only the earlier ArrowUp reached the page
      expect(dim.getState()).toBe('off');
      expect(children[0]?.removed).toBe(true);
      expect(key(view, 'Enter').defaultPrevented).toBe(true);
      view.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Enter' }));
      expect(key(view, 'Enter').defaultPrevented).toBe(false);

      // Pausing cancels dimming; the black screen survives pauses and the change to another video.
      playback.updateSession({ sessionId, phase: 'paused' });
      vi.advanceTimersByTime(10 * 60_000);
      expect(dim.getState()).toBe('off');
      expect(dim.showBlackScreen()).toBe(true);
      playback.updateSession({ sessionId, phase: 'playing' });
      expect(dim.getState()).toBe('black');
      playback.updateSession({ sessionId, phase: 'ended' });
      vi.advanceTimersByTime(BLACK_SCREEN_WAIT_MS - 1);
      expect(dim.getState()).toBe('black');
      const next = playback.startSession({ videoId: 'zyxWVU98765', durationSec: 600 }).snapshot.sessionId;
      playback.updateSession({ sessionId: next, phase: 'playing' });
      vi.advanceTimersByTime(10 * 60_000);
      expect(dim.getState()).toBe('black');

      // Nothing follows: the picture returns, also when the element is released in between.
      playback.updateSession({ sessionId: next, phase: 'ended' });
      vi.advanceTimersByTime(BLACK_SCREEN_WAIT_MS / 2);
      playback.resetToIdle();
      vi.advanceTimersByTime(BLACK_SCREEN_WAIT_MS / 2);
      expect(dim.getState()).toBe('off');

      // Turning the setting off cancels a pending dim.
      const last = playback.startSession({ videoId: 'abcDEF12345', durationSec: 600 }).snapshot.sessionId;
      playback.updateSession({ sessionId: last, phase: 'playing' });
      minutes = 0;
      dim.refresh();
      vi.advanceTimersByTime(60 * 60_000);
      expect(dim.getState()).toBe('off');
      dim.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FluxSeek', () => {
  it('jumps to a percentage only when enabled and a video with a duration is bound', async () => {
    const seeks: number[] = [];
    const runtime = new VireoPlayRuntime({ onSeekTo: (time) => seeks.push(time) });
    await runtime.start();
    try {
      const { snapshot: { sessionId } } = runtime.playback.startSession({ videoId: 'abcDEF12345', durationSec: 200 });
      runtime.playback.updateSession({ sessionId, phase: 'playing' });
      expect(await runtime.commands.execute('seek.toPercent', 40)).toEqual({ handled: true, result: false });

      await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, numberKeySeek: true } }));
      expect(await runtime.commands.execute('seek.toPercent', 40)).toEqual({ handled: true, result: true });
      expect(seeks).toEqual([80]);
      expect((await runtime.commands.execute('seek.toPercent', 95)).handled).toBe(false);

      // The remote's number key reaches the command through the document adapter.
      const { doc, view } = fakeDocument();
      const adapter = new DocumentCommandAdapter(doc, runtime.commands);
      // The key is consumed while it is being dispatched, before any later listener runs.
      let seenByLaterListener: boolean | null = null;
      view.addEventListener('keydown', (event) => {
        seenByLaterListener = event.defaultPrevented;
      });
      expect(key(view, '7').defaultPrevented).toBe(true);
      expect(seenByLaterListener).toBe(true);
      expect(seeks).toEqual([80, 140]);
      // A key the command declines stays with the page.
      await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, numberKeySeek: false } }));
      expect(key(view, '3').defaultPrevented).toBe(false);
      expect(seeks).toEqual([80, 140]);
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });
});
