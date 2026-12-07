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
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import { FluxDim } from '../../modules/display/flux-dim.js';
import { encodeQr, QR_MAX_BYTES } from '../../modules/interface/flux-qr.js';
import { FluxShareOverlay, shareUrlFor } from '../../modules/interface/flux-share.js';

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

      // Pausing cancels dimming; the black screen survives pauses but not the end of playback.
      playback.updateSession({ sessionId, phase: 'paused' });
      vi.advanceTimersByTime(10 * 60_000);
      expect(dim.getState()).toBe('off');
      expect(dim.showBlackScreen()).toBe(true);
      playback.updateSession({ sessionId, phase: 'playing' });
      expect(dim.getState()).toBe('black');
      playback.updateSession({ sessionId, phase: 'ended' });
      expect(dim.getState()).toBe('off');

      // Turning the setting off cancels a pending dim.
      playback.updateSession({ sessionId, phase: 'playing' });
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
    const runtime = new VireoFluxRuntime({ onSeekTo: (time) => seeks.push(time) });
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
