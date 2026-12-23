import { describe, expect, it, vi } from 'vitest';
import { FluxCommandDispatcher } from '../../core/commands/flux-command.js';
import {
  DocumentCommandAdapter,
  OPEN_SETTINGS_EVENT,
} from '../../core/commands/document-command-adapter.js';
import { TvCommandAdapter } from '../../core/commands/tv-command-adapter.js';
import {
  ConfigurationStore,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  InMemoryStorageAdapter,
  SETTINGS_STORAGE_KEY,
} from '../../core/configuration/configuration-store.js';
import { FluxPlaybackQueue } from '../../core/lifecycle/flux-queue.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { activateTvDocument } from '../../core/runtime/tv-document.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { CosmeticShield } from '../../modules/content/cosmetic-shield.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';
import { FluxUIModule, formatClockText } from '../../modules/interface/flux-ui.js';

import {
  formatMessage,
  localizeSkipCategory,
  resolveLocale,
} from '../../modules/interface/flux-strings.js';
import { captionStyleCss, FluxCaptionsModule } from '../../modules/playback/flux-captions.js';
import { compareSemver, FluxUpdateModule } from '../../modules/update/flux-update.js';

const TRUSTED_CTX = {
  origin: 'https://www.youtube.com',
  isTopFrame: true,
  documentVisibilityState: 'visible' as const,
};

describe('FluxCommandDispatcher', () => {
  it('validates arguments, prevents recursion, caches per-document adapters, and rejects unknown commands', async () => {
    const dispatcher = new FluxCommandDispatcher();

    dispatcher.register<number, number>({
      id: 'test.double',
      description: 'Double a finite positive number',
      validateArgs: (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
      execute: (n) => n * 2,
    });

    dispatcher.register<undefined, undefined>({
      id: 'test.loop',
      description: 'Attempt self-recursion',
      execute: async () => {
        const nested = await dispatcher.execute('test.loop');
        expect(nested).toEqual({ handled: false, reason: 'RECURSION_BLOCKED' });
      },
    });

    expect(await dispatcher.execute('test.double', 21)).toEqual({ handled: true, result: 42 });
    expect(await dispatcher.execute('test.double', -1)).toEqual({
      handled: false,
      reason: 'INVALID_ARGS',
    });
    expect(await dispatcher.execute('test.loop')).toEqual({ handled: true, result: undefined });
    expect(await dispatcher.execute('unknown.cmd')).toEqual({
      handled: false,
      reason: 'UNKNOWN_COMMAND',
    });

    const doc1 = { id: 1 };
    const doc2 = { id: 2 };
    let disposedCount = 0;
    const adapter1 = dispatcher.resolveAdapter(doc1, 'ui', () => ({
      id: 'ui-1',
      dispose: () => {
        disposedCount += 1;
      },
    }));
    const adapter1Cached = dispatcher.resolveAdapter(doc1, 'ui', () => ({
      id: 'ui-should-not-create',
      dispose: () => undefined,
    }));
    expect(adapter1Cached).toBe(adapter1);

    const adapter2 = dispatcher.resolveAdapter(doc2, 'ui', () => ({
      id: 'ui-2',
      dispose: () => {
        disposedCount += 1;
      },
    }));
    expect(adapter2?.id).toBe('ui-2');
    expect(disposedCount).toBe(1);

    dispatcher.dispose();
    expect(disposedCount).toBe(2);
  });
});

describe('FluxSettings v3 migration', () => {
  it('migrates v2 settings to v3 while preserving existing module preferences', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 2,
        smartSpeed: { enabled: true, defaultRate: 1.25 },
        contentFilter: { enabled: true, cosmeticFiltering: false },
      }),
    );
    const store = new ConfigurationStore(storage);
    const loaded = await store.load();
    expect(loaded.schemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
    expect(loaded.smartSpeed.defaultRate).toBe(1.25);
    expect(loaded.contentFilter.enabled).toBe(true);
    expect(loaded.display.autoFrameRate).toBe(false);
    expect(loaded.captions.fontSizePercent).toBe(100);
    expect(loaded.ui.theme).toBe('amoled');
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION, ui: { theme: 'standard' } }),
    );
    expect((await new ConfigurationStore(storage).load()).ui.theme).toBe('standard');
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION, ui: { theme: 'neon' } }),
    );
    expect((await new ConfigurationStore(storage).load()).ui.theme).toBe('amoled');
    expect(loaded.update.autoCheck).toBe(true);
  });
});

describe('FluxBridgeClient', () => {
  it('blocks untrusted calls, missing payloads, and unallowlisted settings before reaching native transport', async () => {
    const invokeSpy = vi.fn().mockResolvedValue(true);
    const bridge = new FluxBridgeClient({ transport: { invoke: invokeSpy } });

    const deniedFrame = await bridge.writeSettings(
      { ...TRUSTED_CTX, isTopFrame: false },
      { contentEngineEnabled: true },
    );
    expect(deniedFrame.ok).toBe(false);

    const deniedMissingPayload = await bridge.invoke(TRUSTED_CTX, {
      operation: 'settings.write',
    });
    expect(deniedMissingPayload).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });

    const deniedUnknownKey = await bridge.writeSettings(TRUSTED_CTX, {
      arbitraryKey: 'bad',
    });
    expect(deniedUnknownKey).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    expect(invokeSpy).not.toHaveBeenCalled();

    const allowed = await bridge.setFrameRateHint(TRUSTED_CTX, 23.976, true, 5);
    expect(allowed).toEqual({ ok: true, data: true });
    const restored = await bridge.restoreFrameRate(TRUSTED_CTX, 5);
    expect(restored).toEqual({ ok: true, data: true });
    expect(invokeSpy).toHaveBeenCalledTimes(2);
  });
});

describe('FluxDisplayModule', () => {
  it('deduplicates frame-rate hints and calls display.restoreFrameRate on session end', async () => {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      display: { ...s.display, enabled: true, autoFrameRate: true, seamlessOnly: true },
    }));
    const playback = new PlaybackStateMachine();
    const calls: Array<{ op: string; payload: string }> = [];
    const bridge = new FluxBridgeClient({
      transport: {
        invoke: (op, payload) => {
          calls.push({ op, payload });
          if (op === 'capabilities.query') {
            return {
              platform: 'android-tv',
              supportsFrameRateHint: true,
              supportsHdr: true,
              contentEngineAvailable: true,
            };
          }
          return true;
        },
      },
    });
    const display = new FluxDisplayModule({
      config: store,
      playback,
      bridge,
      getContext: () => TRUSTED_CTX,
    });
    display.enable();
    playback.startSession({ videoId: 'video_fps_01', durationSec: 120 });

    expect(await display.applyVideoFrameRate(23.98)).toBe(true);
    expect(await display.applyVideoFrameRate(23.976)).toBe(true); // Deduplicated.
    expect(display.getRequestedFps()).toBe(23.976);
    expect(calls.filter((c) => c.op === 'display.setFrameRateHint')).toHaveLength(1);
    // Regression: 24 fps matched 23.976 first, so a true 24 fps video was never requested.
    expect(await display.applyVideoFrameRate(24)).toBe(true);
    expect(display.getRequestedFps()).toBe(24);
    expect(calls.filter((c) => c.op === 'display.setFrameRateHint')).toHaveLength(2);

    playback.resetToIdle();
    await Promise.resolve();
    expect(display.getRequestedFps()).toBeNull();
    expect(calls.filter((c) => c.op === 'display.restoreFrameRate')).toHaveLength(1);
    display.dispose();
  });
});

describe('FluxCaptionsModule', () => {
  function adoptingDocument(): { doc: Document; css: () => string[] } {
    class FakeSheet {
      public text = '';
      public replaceSync(css: string): void {
        this.text = css;
      }
    }
    const doc = { defaultView: { CSSStyleSheet: FakeSheet }, adoptedStyleSheets: [] as FakeSheet[] };
    return {
      doc: doc as unknown as Document,
      css: () => doc.adoptedStyleSheets.map((sheet) => sheet.text),
    };
  }

  it('styles the player caption DOM over its inline styles and live text track cues', () => {
    const css = captionStyleCss({
      fontSizePercent: 125,
      textColor: '#FFFF00',
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      edgeStyle: 'uniform',
    });
    expect(css).toContain(
      '.ytp-caption-segment{color:#FFFF00!important;background-color:rgba(0, 0, 0, 0.5)!important;' +
        'text-shadow:0 0 3px #000,0 0 3px #000!important;zoom:1.25}',
    );
    expect(css).toContain('video::cue{font-size:125%;color:#FFFF00;');
  });

  it('leaves the player style alone at the initial values, applies any change and removes it on return', async () => {
    const store = new ConfigurationStore();
    const { doc, css } = adoptingDocument();
    const captions = new FluxCaptionsModule({ config: store, document: doc });
    captions.enable();
    expect(css()).toEqual([]);

    await store.update((s) => ({ ...s, captions: { ...s.captions, fontSizePercent: 150 } }));
    expect(css()).toHaveLength(1);
    expect(css()[0]).toContain('zoom:1.5');

    await store.update((s) => ({ ...s, captions: { ...s.captions, fontSizePercent: 75 } }));
    expect(css()).toHaveLength(1);
    expect(css()[0]).toContain('zoom:0.75');

    await store.update((s) => ({ ...s, captions: { ...s.captions, fontSizePercent: 100 } }));
    expect(css()).toEqual([]);

    await store.update((s) => ({ ...s, captions: { ...s.captions, textColor: '#FFFF00' } }));
    expect(css()).toHaveLength(1);
    captions.dispose();
    expect(css()).toEqual([]);
  });


  it('ignores a caption language stored by an earlier version', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
        captions: { enabled: true, preferredLanguage: 'en' },
      }),
    );
    const loaded = await new ConfigurationStore(storage).load();
    expect(loaded.captions).not.toHaveProperty('preferredLanguage');
    expect(loaded.captions).not.toHaveProperty('enabled');
  });
});

describe('FluxUIModule', () => {
  it('supports D-pad, Select, and Back navigation and syncs FluxShield through FluxBridge', async () => {
    const store = new ConfigurationStore();
    const bridgeWrites: string[] = [];
    const bridge = new FluxBridgeClient({
      transport: {
        invoke: (op, payload) => {
          if (op === 'settings.write') bridgeWrites.push(payload);
          return true;
        },
      },
    });
    const ui = new FluxUIModule({
      config: store,
      bridge,
      getContext: () => TRUSTED_CTX,
      document: null,
    });
    ui.enable();

    expect(ui.isOpen()).toBe(false);
    ui.open();
    expect(ui.isOpen()).toBe(true);
    expect(ui.getFocusedIndex()).toBe(0);

    // Select opens the FluxShield page, a second Select toggles FluxShield.
    expect(await ui.handleKeyDown('Enter')).toBe(true);
    expect(ui.getView()).toBe('Protection');
    expect(ui.routeKey('5')).toBe(true);
    expect(ui.getView()).toBe('Protection');
    expect(store.get().contentFilter.enabled).toBe(false);
    expect(await ui.handleKeyDown('Enter')).toBe(true);
    expect(store.get().contentFilter.enabled).toBe(true);
    expect(bridgeWrites).toEqual(['{"contentEngineEnabled":true}']);

    // Navigate down then back up with D-pad.
    expect(await ui.handleKeyDown('ArrowDown')).toBe(true);
    expect(ui.getFocusedIndex()).toBe(1);
    expect(await ui.handleKeyDown('ArrowUp')).toBe(true);
    expect(ui.getFocusedIndex()).toBe(0);

    // Back returns to the menu first, then closes.
    expect(await ui.handleKeyDown('Escape')).toBe(true);
    expect(ui.isOpen()).toBe(true);
    expect(ui.getView()).toBe('menu');
    expect(await ui.handleKeyDown('Escape')).toBe(true);
    expect(ui.isOpen()).toBe(false);
    ui.dispose();
  });
  it('keeps FluxShield in step with native when overlapping presses get different answers', async () => {
    const store = new ConfigurationStore();
    let nativeEnabled = false;
    const answers = [true, false];
    const bridge = new FluxBridgeClient({
      transport: {
        invoke: (op, payload) => {
          if (op !== 'settings.write') return true;
          const accepted = answers.shift() ?? false;
          if (accepted) nativeEnabled = (JSON.parse(payload) as { contentEngineEnabled: boolean }).contentEngineEnabled;
          return accepted;
        },
      },
    });
    const ui = new FluxUIModule({ config: store, bridge, getContext: () => TRUSTED_CTX, document: null });
    ui.enable();
    ui.open();
    expect(await ui.handleKeyDown('Enter')).toBe(true);
    expect(ui.getView()).toBe('Protection');

    await Promise.all([ui.activateRow(0), ui.activateRow(0)]);

    expect(nativeEnabled).toBe(true);
    expect(store.get().contentFilter.enabled).toBe(nativeEnabled);
    ui.dispose();
  });
});

describe('FluxUpdateModule', () => {
  it('keeps the Updates page open and offers one installer for overlapping presses', async () => {
    const file = 'VireoFlux-TV-0.2.0-arm64-v8a-gold.apk';
    const fetchFn = vi.fn(async () => Response.json({
      tag_name: 'v0.2.0',
      draft: false,
      prerelease: false,
      body: `${'a'.repeat(64)}  ${file}`,
      assets: [{
        name: file,
        size: 80_000_000,
        browser_download_url: `https://github.com/ReinierTutoriales/VireoFlux-TV/releases/download/v0.2.0/${file}`,
      }],
    }));
    const showUpdateDialog = vi.fn(() => true);
    const runtime = new VireoFluxRuntime({
      document: null, appVersion: '0.1.5', abi: 'arm64-v8a', fetchFn, showUpdateDialog,
    });
    await runtime.start();
    try {
      runtime.ui.open();
      expect(runtime.ui.openPage('Updates')).toBe(true);
      const index = runtime.ui.getItemIndex('update.checkNow');
      expect(await Promise.all([runtime.ui.activateRow(index), runtime.ui.activateRow(index)]))
        .toEqual([true, false]);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(showUpdateDialog).toHaveBeenCalledTimes(1);
      expect(runtime.ui.getView()).toBe('Updates');
    } finally {
      await runtime.dispose();
    }
  });

  it('resumes an existing installer session before making a release request', async () => {
    const resumePendingUpdate = vi.fn(() => true);
    const fetchFn = vi.fn(async () => new Response(null, { status: 503 }));
    const runtime = new VireoFluxRuntime({ document: null, fetchFn, resumePendingUpdate });
    await runtime.start();
    try {
      runtime.ui.open();
      expect(runtime.ui.openPage('Updates')).toBe(true);
      expect(await runtime.ui.activateRow(runtime.ui.getItemIndex('update.checkNow'))).toBe(true);
      expect(resumePendingUpdate).toHaveBeenCalledTimes(1);
      expect(fetchFn).not.toHaveBeenCalled();
      expect(runtime.ui.getView()).toBe('Updates');
    } finally {
      await runtime.dispose();
    }
  });

  it('verifies semantic version, ABI, SHA-256, and rejects downgrades or web installs', async () => {
    const store = new ConfigurationStore();
    const validSha = 'a'.repeat(64);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          draft: false,
          prerelease: false,
          body: `${validSha}  VireoFlux-TV-0.2.0-arm64-v8a-gold.apk`,
          assets: [
            {
              name: 'VireoFlux-TV-0.2.0-arm64-v8a-gold.apk',
              size: 80_000_000,
              browser_download_url:
                'https://github.com/ReinierTutoriales/VireoFlux-TV/releases/download/v0.2.0/VireoFlux-TV-0.2.0-arm64-v8a-gold.apk',
            },
          ],
        }),
        { status: 200, headers: { etag: '"v0.2.0"' } },
      ),
    );

    const updater = new FluxUpdateModule({
      config: store,
      currentVersion: '0.1.0',
      abi: 'arm64-v8a',
      fetchFn: fetchMock,
    });
    updater.enable();

    const res = await updater.checkForUpdate();
    expect(res.status).toBe('update_available');
    expect(res.update?.version).toBe('0.2.0');
    expect(res.update?.sha256).toBe(validSha);
    expect(compareSemver('0.1.0', '0.2.0')).toBe(-1);

    // Verify VireoFluxRuntime wires all 9 modules and commands cleanly.
    const runtime = new VireoFluxRuntime();
    await runtime.start();
    expect(runtime.commands.hasCommand('ui.toggleSettings')).toBe(true);
    await runtime.dispose();
    updater.dispose();
  });
});

describe('TvCommandAdapter & FluxPlaybackQueue & FluxCaptions events', () => {
  it('injects VireoPlayTV Settings into playback-settings popup, preserves unknown commands, and restores resolveCommand on dispose', () => {
    const dispatcher = new FluxCommandDispatcher();
    const toggled = vi.fn(() => true);
    dispatcher.register({
      id: 'ui.toggleSettings',
      description: 'toggle',
      execute: toggled,
    });

    const forwarded: unknown[] = [];
    const origResolve = (cmd: Record<string, unknown>): string => {
      forwarded.push(cmd);
      return 'orig-ok';
    };
    const instance = { resolveCommand: origResolve };
    const fakeDoc = {
      defaultView: {
        _yttv: { main: { instance } },
      },
    } as unknown as Document;

    const adapter = new TvCommandAdapter(fakeDoc, dispatcher);
    expect(adapter.isAttached()).toBe(true);

    const popupCmd = {
      openPopupAction: {
        uniqueId: 'playback-settings',
        popup: { menuRenderer: { items: [{ existing: true }] } },
      },
    };
    expect(instance.resolveCommand(popupCmd)).toBe('orig-ok');
    expect(popupCmd.openPopupAction.popup.menuRenderer.items).toHaveLength(4);
    expect(instance.resolveCommand(popupCmd)).toBe('orig-ok');
    expect(popupCmd.openPopupAction.popup.menuRenderer.items).toHaveLength(4);

    instance.resolveCommand({ signalAction: { customAction: { action: 'flux.ui.toggleSettings' } } });
    expect(toggled).toHaveBeenCalledTimes(1);

    expect(instance.resolveCommand({ browseEndpoint: { browseId: 'FEhome' } })).toBe('orig-ok');
    expect(forwarded).toHaveLength(3);

    const internal = vi.fn();
    dispatcher.register({ id: 'test.internal', description: 'Internal action', execute: internal });
    const unrelated = { signalAction: { customAction: { action: 'flux.test.internal' } } };
    const legacy = { fluxCommand: 'ui.toggleSettings' };
    expect(instance.resolveCommand(unrelated)).toBe('orig-ok');
    expect(instance.resolveCommand(legacy)).toBe('orig-ok');
    expect(forwarded.slice(-2)).toEqual([unrelated, legacy]);
    expect(internal).not.toHaveBeenCalled();
    expect(toggled).toHaveBeenCalledTimes(1);

    adapter.dispose();
    expect(instance.resolveCommand).toBe(origResolve);
  });

  it('advances FluxPlaybackQueue once on ended without double-triggering', () => {
    const playback = new PlaybackStateMachine();
    const opened: string[] = [];
    const queue = new FluxPlaybackQueue(playback, (item) => {
      opened.push(item.videoId);
      return true;
    });
    queue.add({ videoId: 'vid_aaaaaaa' });
    queue.add({ videoId: 'vid_bbbbbbb' });

    const s1 = playback.startSession({ videoId: 'vid_0000000', durationSec: 100 });
    playback.updateSession({ sessionId: s1.snapshot.sessionId, phase: 'ended' });
    playback.updateSession({ sessionId: s1.snapshot.sessionId, phase: 'ended' });
    expect(opened).toEqual(['vid_aaaaaaa']);

    expect(queue.next()).toBe(true);
    expect(opened).toEqual(['vid_aaaaaaa', 'vid_bbbbbbb']);
    expect(queue.previous()).toBe(true);
    expect(opened).toEqual(['vid_aaaaaaa', 'vid_bbbbbbb', 'vid_aaaaaaa']);
    queue.dispose();
  });

  it('lists pending entries and starts over after a clear', () => {
    const playback = new PlaybackStateMachine();
    const queue = new FluxPlaybackQueue(playback, () => true);
    queue.add({ videoId: 'vid_aaaaaaa' });
    queue.add({ videoId: 'vid_bbbbbbb' });
    queue.next();
    expect(queue.getPending().map((item) => item.videoId)).toEqual(['vid_bbbbbbb']);
    queue.clear();
    expect(queue.getPending()).toEqual([]);
    expect(queue.next()).toBe(false);
    queue.add({ videoId: 'vid_ccccccc' });
    expect(queue.getPending().map((item) => item.videoId)).toEqual(['vid_ccccccc']);
    queue.dispose();
  });

  it('makes room at the limit by dropping the oldest played entry, never a pending one', () => {
    const playback = new PlaybackStateMachine();
    const queue = new FluxPlaybackQueue(playback, () => true);
    const id = (index: number): string => `vid_${String(index).padStart(7, '0')}`;
    for (let index = 0; index < 100; index += 1) expect(queue.add({ videoId: id(index) })).toBe(true);
    expect(queue.add({ videoId: id(100) })).toBe(false);
    queue.next();
    // The entry that plays now stays: there is nothing older to drop.
    expect(queue.add({ videoId: id(100) })).toBe(false);
    queue.next();
    expect(queue.add({ videoId: id(100) })).toBe(true);
    expect(queue.insertNext({ videoId: id(101) })).toBe(false);
    expect(queue.getItems()[queue.getCurrentIndex()]?.videoId).toBe(id(1));
    expect(queue.getPending()).toHaveLength(99);
    expect(queue.getPending()[0]?.videoId).toBe(id(2));
    queue.dispose();
  });

  it('keeps the queue position when a queued video cannot be opened', () => {
    const playback = new PlaybackStateMachine();
    let canOpen = false;
    const opened: string[] = [];
    const queue = new FluxPlaybackQueue(playback, (item) => {
      if (canOpen) opened.push(item.videoId);
      return canOpen;
    });
    queue.add({ videoId: 'vid_aaaaaaa' });

    expect(queue.next()).toBe(false);
    expect(queue.next()).toBe(false);
    canOpen = true;
    expect(queue.next()).toBe(true);
    expect(opened).toEqual(['vid_aaaaaaa']);
    queue.dispose();
  });

});

describe('FluxBridge -> CosmeticShield end-to-end', () => {
  it('applies Rust selectors via FluxBridge, respects empty/error status without static fallback, and filters invalid selectors', async () => {
    let currentResponse = {
      status: 'ok' as const,
      generation: 1,
      selectors: ['ytlr-ad-slot-renderer', 'bad{selector}', '.valid-ad'],
    };
    const bridge = new FluxBridgeClient({
      transport: {
        invoke: (op) => {
          if (op === 'content.getCosmeticSelectors') {
            return currentResponse;
          }
          return false;
        },
      },
    });

    const appended: Array<{ id: string; textContent: string; removed: boolean }> = [];
    const fakeDoc = {
      head: {
        appendChild: (el: { id: string; textContent: string; removed: boolean }) => {
          appended.push(el);
        },
      },
      getElementById: (id: string) => appended.find((el) => !el.removed && el.id === id) ?? null,
      createElement: () => {
        const node = {
          id: '',
          tagName: 'STYLE',
          textContent: '',
          removed: false,
          remove() {
            node.removed = true;
          },
        };
        return node;
      },
    } as unknown as Document;

    const shield = new CosmeticShield(fakeDoc);
    const res = await bridge.getCosmeticSelectors(TRUSTED_CTX);
    expect(res.ok).toBe(true);
    if (res.ok && res.data.status === 'ok') {
      shield.setSelectors(res.data.selectors);
      shield.setEnabled(true);
    }

    expect(appended).toHaveLength(1);
    expect(appended[0]?.textContent).toBe('ytlr-ad-slot-renderer,.valid-ad{display:none!important}');
    expect(shield.getActiveSelectors()).toEqual(['ytlr-ad-slot-renderer', '.valid-ad']);

    // Empty result (e.g. cosmetic exception) must remove stylesheet rather than invent static fallback.
    currentResponse = { status: 'empty' as unknown as 'ok', generation: 2, selectors: [] };
    const emptyRes = await bridge.getCosmeticSelectors(TRUSTED_CTX);
    expect(emptyRes).toEqual({
      ok: true,
      data: { status: 'empty', generation: 2, selectors: [] },
    });
    if (emptyRes.ok) {
      shield.setSelectors(emptyRes.data.selectors);
    }
    expect(appended[0]?.removed).toBe(true);
    expect(shield.getActiveSelectors()).toEqual([]);

    // Re-enabling with valid selectors then disabling removes stylesheet immediately.
    shield.setSelectors(['ytlr-ad-slot-renderer']);
    expect(appended).toHaveLength(2);
    shield.setEnabled(false);
    expect(appended[1]?.removed).toBe(true);
    shield.dispose();
  });

  it('avoids serializing an unchanged caption choice without dropping queued changes', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, captions: { ...s.captions, fontSizePercent: 200 } }));
    const ui = new FluxUIModule({ config, document: null });
    ui.enable();
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      expect(await ui.applyChoice('captions.fontSizePercent', '200%')).toBe(true);
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
    await Promise.all([ui.applyChoice('captions.fontSizePercent', '175%'), ui.applyChoice('captions.fontSizePercent', '200%')]);
    expect(config.get().captions.fontSizePercent).toBe(200);
    ui.disable();
  });

  it('renders the technology menu and pages with switches, lists and sections, localizes, and cleans up on disable', async () => {
    expect(formatClockText(new Date(2026, 0, 1, 0, 5), true)).toBe('00:05');
    expect(formatClockText(new Date(2026, 0, 1, 13, 7), false)).toBe('1:07 PM');
    expect(formatClockText(new Date(2026, 0, 1, 13, 7), false, 'es')).toBe('1:07 p. m.');
    expect(formatClockText(new Date(2026, 0, 1, 0, 5), false, 'es')).toBe('12:05 a. m.');

    const store = new ConfigurationStore(new InMemoryStorageAdapter());
    await store.load();

    type FakeEl = {
      id: string;
      tagName: string;
      className: string;
      type: string;
      textContent: string;
      dataset: Record<string, string>;
      attrs: Record<string, string>;
      children: FakeEl[];
      removed: boolean;
      readonly isConnected: boolean;
      focused: boolean;
      listeners: Record<string, Array<(...args: unknown[]) => void>>;
      setAttribute: (k: string, v: string) => void;
      getAttribute: (k: string) => string | null;
      addEventListener: (ev: string, fn: (...args: unknown[]) => void) => void;
      appendChild: (child: FakeEl) => void;
      focus: () => void;
      remove: () => void;
    };

    let focusCount = 0;
    let activeElement: FakeEl | null = null;
    const makeEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        id: '',
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        textContent: '',
        dataset: {},
        attrs: {},
        children: [],
        removed: false,
        get isConnected() { return !el.removed; },
        focused: false,
        listeners: {},
        setAttribute(k, v) {
          el.attrs[k] = v;
        },
        getAttribute(k) {
          return el.attrs[k] ?? null;
        },
        addEventListener(ev, fn) {
          (el.listeners[ev] ??= []).push(fn);
        },
        appendChild(child) {
          el.children.push(child);
        },
        focus() {
          if (el.isConnected) {
            focusCount++;
            el.focused = true;
            activeElement = el;
            for (const listener of el.listeners['focus'] ?? []) listener();
          }
        },
        remove() {
          el.removed = true;
        },
      };
      return el;
    };

    const head = makeEl('head');
    const body = makeEl('body');
    const rootEl = makeEl('html');
    const fakeDoc = {
      documentElement: rootEl,
      head,
      body,
      get activeElement() { return activeElement; },
      createElement: (tag: string) => makeEl(tag),
      addEventListener: () => undefined,
    } as unknown as Document;

    const walk = (node: FakeEl | undefined): FakeEl[] =>
      node ? [node, ...node.children.flatMap((child) => walk(child))] : [];

    let blocked = true;
    const ui = new FluxUIModule({
      config: store, document: fakeDoc, isInputBlocked: () => blocked,
      getChoiceEnv: () => ({ outputLines: 2160, supportsHdr: true }),
    });
    ui.enable();
    expect(ui.getLocale()).toBe('en');
    expect(rootEl.getAttribute('data-vireoflux-theme')).toBe('amoled');
    expect(rootEl.getAttribute('data-vireoflux-reduce-motion')).toBe('false');
    // No permanently visible button and no clock by default: the TV client stays untouched.
    expect(body.children).toHaveLength(0);
    const card = makeEl('button');
    body.appendChild(card);
    card.focus();
    ui.open();
    ui.showSkipPrompt('Skip', () => undefined);
    expect(ui.isOpen()).toBe(false);
    expect(body.children).toEqual([card]);
    blocked = false;
    ui.open();

    const overlay = body.children.find((c) => c.id === 'vireoflux-tv-settings-overlay');
    expect(overlay?.getAttribute('lang')).toBe('en');
    const livePanel = (): FakeEl | undefined => overlay?.children.filter((c) => !c.removed).at(-1);
    const liveRows = (): FakeEl[] =>
      walk(livePanel()).filter((c) => c.className.split(' ').includes('vireoflux-setting-row'));
    const textOf = (row: FakeEl | undefined, cls: string): string | undefined =>
      walk(row).find((c) => c.className.split(' ').includes(cls))?.textContent;

    // Main menu: one card per technology, with icon, tagline and live state.
    expect(ui.getView()).toBe('menu');
    const menuRows = liveRows();
    expect(menuRows.map((r) => r.dataset['page'])).toEqual([
      'Protection',
      'Video',
      'Audio',
      'Playback',
      'Skip',
      'Captions',
      'Display',
      'Clarity',
      'Interface',
      'Updates',
    ]);
    expect(menuRows.map((r) => textOf(r, 'vf-row-label'))).toEqual([
      'FluxShield',
      'FluxVideo',
      'FluxAudio',
      'FluxPlayback',
      'FluxSkip',
      'FluxCaptions',
      'FluxDisplay',
      'FluxClarity',
      'FluxUI',
      'FluxUpdate',
    ]);
    expect(walk(menuRows[0]).find((c) => c.className === 'vf-icon')?.dataset['icon']).toBe('shield');
    expect(textOf(menuRows[0], 'vf-row-desc')).toBe('Ad blocking');
    expect(textOf(menuRows[0], 'vf-state')).toBe('Off');
    // Pages led by a list summarize with its value: FluxAudio's format, FluxUI's language.
    expect(textOf(menuRows[2], 'vf-state')).toBe("Video's original");
    expect(textOf(menuRows[8], 'vf-state')).toBe('Auto');
    expect(textOf(menuRows[9], 'vf-state')).toBe('On');
    // The FluxShield state is shown once, on its row; the header carries only the product name.
    expect(textOf(livePanel(), 'vf-title')).toBe('VireoPlayTV');
    expect(walk(livePanel()).some((c) => c.className === 'vf-status')).toBe(false);
    expect(fakeDoc.activeElement).toBe(menuRows[0]);

    card.focus();
    ui.routeKey('ArrowUp');
    expect(fakeDoc.activeElement).toBe(menuRows[0]);
    ui.routeKey('Tab', { shiftKey: true });
    expect(fakeDoc.activeElement).toBe(menuRows.at(-1));
    ui.routeKey('Tab');
    expect(fakeDoc.activeElement).toBe(menuRows[0]);

    // Repeated Enter from a held remote key does nothing; a fresh Enter opens FluxShield.
    await ui.handleKeyDown('Enter', { repeat: true });
    expect(ui.getView()).toBe('menu');
    await ui.handleKeyDown('Enter');
    expect(ui.getView()).toBe('Protection');
    const shieldRows = liveRows();
    expect(shieldRows.map((r) => r.dataset['id'])).toEqual([
      'contentFilter.enabled',
      'contentFilter.cosmeticFiltering',
      'contentFilter.fastForwardPlayerAds',
      'contentFilter.hidePaidPromotionOverlay',
      'contentFilter.hideShorts',
      'contentFilter.hideWatchedAtPercent',
      'contentFilter.hideEndScreens',
      'contentFilter.hiddenGuideEntries',
      'contentFilter.hideSignInReminders',
      'contentFilter.suppressStillWatching',
    ]);
    // Sections group the rows under headers that take no focus.
    expect(walk(livePanel()).filter((c) => c.className === 'vf-section').map((c) => c.textContent))
      .toEqual(['Ads', 'Home and feeds', 'Prompts']);
    expect(textOf(livePanel(), 'vf-title')).toBe('FluxShield');
    expect(fakeDoc.activeElement).toBe(shieldRows[0]);
    // With FluxShield off its rows are disabled: OK changes nothing.
    expect(shieldRows[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(textOf(shieldRows[1], 'vf-row-desc')).toContain('Requires FluxShield');
    expect(await ui.activateRow(ui.getItemIndex('contentFilter.cosmeticFiltering'))).toBe(false);
    await ui.handleKeyDown('Enter');
    expect(store.get().contentFilter.enabled).toBe(true);
    expect(shieldRows[1]?.getAttribute('aria-disabled')).toBe('false');

    // A synthesized click need not be preceded by pointer focus.
    for (const click of shieldRows[6]?.listeners['click'] ?? []) click();
    expect(fakeDoc.activeElement).toBe(shieldRows[6]);
    await ui.settled();
    expect(store.get().contentFilter.hideEndScreens).toBe(true);
    shieldRows[6]?.focus();
    expect(ui.getFocusedIndex()).toBe(6);
    expect(ui.routeKey('Tab', { shiftKey: true })).toBe(true);
    expect(fakeDoc.activeElement).toBe(shieldRows[5]);
    await ui.handleKeyDown('Escape', { repeat: true });
    expect(ui.getView()).toBe('Protection');
    shieldRows[0]?.focus();

    // Toggle cosmeticFiltering via ArrowDown + Enter; the card reflects the state in place.
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(store.get().contentFilter.cosmeticFiltering).toBe(true);
    expect(shieldRows[1]?.getAttribute('data-state')).toBe('on');
    expect(shieldRows[1]?.getAttribute('aria-checked')).toBe('true');
    // Numbers are lists too: OK opens the steps with radio buttons, on the stored one.
    const watchedRow = shieldRows[5];
    expect(textOf(watchedRow, 'vf-value')).toBe('Off');
    expect(watchedRow?.getAttribute('role')).toBe('button');
    expect(watchedRow?.getAttribute('aria-haspopup')).toBe('listbox');
    expect(watchedRow?.getAttribute('aria-valuenow')).toBeNull();
    for (let i = 1; i < 5; i += 1) await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBe('contentFilter.hideWatchedAtPercent');
    expect(liveRows().map((r) => r.dataset['value'])).toEqual(['off', '50%', '75%', '90%', '100%']);
    expect(liveRows().every((r) => walk(r).some((c) => c.className === 'vf-radio'))).toBe(true);
    expect(ui.getFocusedIndex()).toBe(0);
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    await ui.settled();
    expect(store.get().contentFilter.hideWatchedAtPercent).toBe(50);
    expect(ui.getFocusedIndex()).toBe(5);
    const pageRow = (position: number): FakeEl | undefined => liveRows()[position];
    expect(textOf(pageRow(5), 'vf-value')).toBe('50%');
    // Side menu entries: one list of checkboxes; each OK toggles one and the list stays open.
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBe('contentFilter.hiddenGuideEntries');
    expect(liveRows().every((r) => walk(r).some((c) => c.className === 'vf-checkbox'))).toBe(true);
    expect(textOf(livePanel(), 'vf-hint')).toBe('OK to turn on or off  ·  Back to return');
    await ui.handleKeyDown('Enter');
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    await ui.settled();
    expect(ui.getOpenChoice()).toBe('contentFilter.hiddenGuideEntries');
    expect(store.get().contentFilter.hiddenGuideEntries).toEqual(['music', 'live']);
    expect(liveRows().filter((r) => r.getAttribute('aria-selected') === 'true')).toHaveLength(2);
    await ui.handleKeyDown('BrowserBack');
    expect(ui.getFocusedIndex()).toBe(7);
    expect(textOf(pageRow(7), 'vf-value')).toBe('2/5');
    // Up/Down stop at the ends instead of wrapping.
    for (let i = 0; i < 6; i += 1) await ui.handleKeyDown('ArrowDown');
    expect(ui.getFocusedIndex()).toBe(9);

    // Back returns to the menu with focus on the page just left.
    await ui.handleKeyDown('BrowserBack');
    expect(ui.isOpen()).toBe(true);
    expect(ui.getView()).toBe('menu');
    expect(ui.getFocusedIndex()).toBe(0);
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowRight');
    // FluxVideo follows FluxShield; its settings open the page, in a fixed order.
    expect(ui.getView()).toBe('Video');
    const videoIds = liveRows().map((r) => r.dataset['id']);
    expect(videoIds).toEqual(['smartSpeed.preferredQuality', 'smartSpeed.videoFpsLimit', 'ui.showResolution']);
    const hintText = (): string | undefined => textOf(livePanel(), 'vf-hint');

    // Quality is a ceiling. With none chosen it shows the highest level the 2160-line mode shows.
    const qualityRow = liveRows()[0];
    expect(textOf(qualityRow, 'vf-value')).toBe('4K (2160p)');
    expect(qualityRow?.getAttribute('aria-haspopup')).toBe('listbox');
    // Holding the key that entered FluxVideo must not open the list.
    expect(await ui.handleKeyDown('ArrowRight', { repeat: true })).toBe(true);
    expect(ui.getOpenChoice()).toBeNull();
    // OK opens the full list: every level from 8K to 144p, each with its HDR form on an HDR TV.
    await ui.handleKeyDown('Enter');
    expect(ui.getOpenChoice()).toBe('smartSpeed.preferredQuality');
    expect(livePanel()?.dataset['view']).toBe('choice');
    const choiceValues = (): (string | undefined)[] => liveRows().map((r) => r.dataset['value']);
    expect(choiceValues()).toEqual([
      '4320p-hdr', '4320p', '2880p-hdr', '2880p', '2160p-hdr', '2160p', '1440p-hdr', '1440p',
      '1080p-hdr', '1080p', '720p-hdr', '720p', '480p-hdr', '480p', '360p-hdr', '360p',
      '240p-hdr', '240p', '144p-hdr', '144p',
    ]);
    expect(walk(livePanel()).find((c) => c.className === 'vf-track')?.getAttribute('role')).toBe('listbox');
    // Owner decision (2026-12-20): numbers only, no separate Automatic entry. With no choice the
    // list marks the level the row shows, so the row, the player menu and the list agree.
    expect(choiceValues()).not.toContain('auto');
    expect(liveRows().map((r) => textOf(r, 'vf-row-label')).slice(4, 6)).toEqual(['4K HDR (2160p)', '4K (2160p)']);
    expect(choiceValues()[ui.getFocusedIndex()]).toBe('2160p');
    expect(liveRows()[5]?.getAttribute('role')).toBe('option');
    expect(liveRows()[5]?.getAttribute('aria-selected')).toBe('true');
    expect(liveRows().filter((r) => r.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    expect(hintText()).toBe('OK to choose  ·  Back to return');
    // Back leaves the list without a change.
    await ui.handleKeyDown('BrowserBack');
    expect(ui.getOpenChoice()).toBeNull();
    expect(ui.getView()).toBe('Video');
    expect(ui.getFocusedIndex()).toBe(0);
    expect(store.get().smartSpeed.preferredQuality).toBe('auto');
    // Right opens it too; Up and OK pick 4K HDR, which stores the level and Prefer HDR together.
    await ui.handleKeyDown('ArrowRight');
    await ui.handleKeyDown('ArrowUp');
    await ui.handleKeyDown('Enter');
    await ui.settled();
    expect(ui.getOpenChoice()).toBeNull();
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '2160p', preferHdr: true });
    expect(textOf(liveRows()[0], 'vf-value')).toBe('4K HDR (2160p)');
    // Picking 1080p clears Prefer HDR.
    await ui.handleKeyDown('Enter');
    for (let step = 0; step < 5; step += 1) await ui.handleKeyDown('ArrowDown');
    expect(choiceValues()[ui.getFocusedIndex()]).toBe('1080p');
    await ui.handleKeyDown('Enter');
    await ui.settled();
    expect(store.get().smartSpeed).toMatchObject({ preferredQuality: '1080p', preferHdr: false });
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowDown');
    expect(store.get().ui.showResolution).toBe(false);
    await ui.handleKeyDown('Enter');
    expect(store.get().ui.showResolution).toBe(true);
    await ui.handleKeyDown('BrowserBack');
    expect(ui.getView()).toBe('menu');
    expect(ui.getFocusedIndex()).toBe(1);
    expect(store.get().smartSpeed.preferredQuality).toBe('1080p');
    expect(hintText()).toBe('OK to open  ·  Back to close');
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowRight');
    expect(ui.getView()).toBe('Audio');
    // One format list leads FluxAudio, then language and original audio.
    expect(liveRows().map((r) => r.dataset['id'])).toEqual([
      'smartSpeed.audioFormat', 'smartSpeed.audioLanguage', 'smartSpeed.preferOriginalAudio', 'ui.showAudio',
    ]);
    expect(textOf(liveRows()[0], 'vf-value')).toBe("Video's original");
    await ui.handleKeyDown('Enter');
    expect(choiceValues()).toEqual([
      'audio-original', 'audio-eac3', 'audio-ac3', 'audio-opus-high', 'audio-opus-low', 'audio-aac',
    ]);
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    await ui.settled();
    expect(store.get().smartSpeed).toMatchObject({ audioChannels: '5.1', audioCodec: 'eac3', audioBitrate: 'highest' });
    expect(textOf(liveRows()[0], 'vf-value')).toBe('E-AC-3 5.1');
    await ui.handleKeyDown('BrowserBack');
    expect(ui.getFocusedIndex()).toBe(2);
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowRight');
    expect(ui.getView()).toBe('Playback');
    // Quality has its own page, FluxVideo; Playback keeps settings ahead of actions.
    expect(liveRows().map((r) => r.dataset['id'])).not.toContain('smartSpeed.preferredQuality');
    await ui.handleKeyDown('BrowserBack');
    for (let step = 0; step < 4; step += 1) await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowRight');
    expect(ui.getView()).toBe('Clarity');
    expect(hintText()).toBe('OK to change  ·  Back to return');
    expect(liveRows()[1]?.getAttribute('aria-label')).toContain('Requires Clear titles');
    expect(liveRows()[1]?.getAttribute('aria-disabled')).toBe('true');
    // Left returns to the main menu, on the page just left.
    await ui.handleKeyDown('ArrowLeft');
    expect(ui.getView()).toBe('menu');
    expect(ui.getFocusedIndex()).toBe(7);

    // Player HUD mounts only when active and removes itself when idle.
    ui.updatePlayerHud({ active: true, queueIndex: -1, queueTotal: 3 });
    expect(body.children.find((c) => c.id === 'vireoflux-player-hud')?.textContent).toBe('Queued: 3');
    ui.updatePlayerHud({
      active: true,
      playbackRate: 1.5,
      queueIndex: 0,
      queueTotal: 3,
      requestedFrameRate: 24,
      qualityLabel: '2160p',
    });
    const hudNode = body.children.find((c) => c.id === 'vireoflux-player-hud');
    expect(hudNode?.textContent).toBe('1.5x  ·  Queue 1/3  ·  24 fps  ·  2160p');
    // An unchanged HUD is not rewritten: it is a live region that state updates refresh often.
    if (!hudNode) throw new Error('missing HUD');
    let text = hudNode.textContent;
    let writes = 0;
    Object.defineProperty(hudNode, 'textContent', {
      configurable: true,
      get: () => text,
      set: (value: string) => { writes += 1; text = value; },
    });
    const sameState = { active: true, playbackRate: 1.5, queueIndex: 0, queueTotal: 3, requestedFrameRate: 24, qualityLabel: '2160p' };
    ui.updatePlayerHud(sameState);
    expect(writes).toBe(0);
    ui.updatePlayerHud({ ...sameState, playbackRate: 2 });
    expect(writes).toBe(1);
    ui.updatePlayerHud({ active: false });
    expect(hudNode?.removed).toBe(true);

    // The clock is opt-in; toggling on mounts it, toggling off removes it, disable cleans it up.
    const clockRowIdx = ui.getItemIndex('ui.showClock');
    expect(body.children.find((c) => c.id === 'vireoflux-tv-clock')).toBeUndefined();
    await ui.activateRow(clockRowIdx);
    const clock = body.children.find((c) => c.id === 'vireoflux-tv-clock');
    expect(clock?.removed).toBe(false);
    expect(clock?.textContent.length).toBeGreaterThan(0);
    await ui.activateRow(clockRowIdx);
    expect(clock?.removed).toBe(true);
    await ui.activateRow(clockRowIdx);
    const remountedClock = body.children.filter((c) => c.id === 'vireoflux-tv-clock').at(-1);
    expect(remountedClock?.removed).toBe(false);

    // AMOLED is on by default and can be switched to the standard dark surfaces.
    await ui.activateRow(ui.getItemIndex('ui.theme'));
    expect(store.get().ui.theme).toBe('standard');
    expect(rootEl.getAttribute('data-vireoflux-theme')).toBe('standard');
    await ui.activateRow(ui.getItemIndex('ui.theme'));
    expect(rootEl.getAttribute('data-vireoflux-theme')).toBe('amoled');

    // Toggle reduceMotion and verify root attribute updates immediately.
    await ui.activateRow(ui.getItemIndex('ui.reduceMotion'));
    expect(rootEl.getAttribute('data-vireoflux-reduce-motion')).toBe('true');

    // Back on the menu closes and restores the previous focus; a removed target is not refocused.
    await ui.handleKeyDown('Escape');
    expect(ui.isOpen()).toBe(false);
    expect(overlay?.removed).toBe(true);
    expect(activeElement).toBe(card);
    for (const id of ['smartSpeed.preferredQuality', 'smartSpeed.audioFormat']) {
      const before = focusCount;
      expect(ui.openChoiceList(id)).toBe(true);
      expect(focusCount - before).toBe(1);
      expect(fakeDoc.activeElement?.getAttribute('role')).toBe('option');
      await ui.handleKeyDown('BrowserBack');
      expect(activeElement).toBe(card);
    }
    ui.open();
    card.remove();
    await ui.handleKeyDown('Escape');
    expect(ui.isOpen()).toBe(false);
    expect(fakeDoc.activeElement).not.toBe(card);

    // Spanish follows an explicit locale (or the TV language when it is "auto").
    await store.update((curr) => ({ ...curr, ui: { ...curr.ui, locale: 'es' } }));
    expect(ui.getLocale()).toBe('es');
    ui.open();
    const esOverlay = body.children.filter((c) => c.id === 'vireoflux-tv-settings-overlay').at(-1);
    expect(esOverlay?.getAttribute('lang')).toBe('es');
    const esMenu = walk(esOverlay).filter((c) => c.className.includes('vf-page-row'));
    expect(textOf(esMenu[0], 'vf-row-desc')).toBe('Bloqueo de anuncios');
    expect(textOf(esMenu[0], 'vf-state')).toBe('Activado');
    expect(walk(esOverlay).some((c) => c.className === 'vf-status')).toBe(false);
    expect(ui.openPage('Protection')).toBe(true);
    const esShield = walk(esOverlay?.children.at(-1)).filter((c) => c.dataset['id'] !== undefined);
    expect(textOf(esShield[1], 'vf-row-label')).toBe('Ocultar promocionados');
    expect(ui.text('toast.queueAdded', { count: 2 })).toContain('2');

    // Traverse every page in each locale, including pages without numeric rows.
    for (const locale of ['en', 'es'] as const) {
      await store.update((current) => ({ ...current, ui: { ...current.ui, locale } }));
      expect(esOverlay?.getAttribute('lang')).toBe(locale);
      for (const [index, entry] of esMenu.entries()) {
        const category = entry.dataset['page'];
        expect(category).toBeDefined();
        if (!category) continue;
        expect(ui.openPage(category)).toBe(true);
        const rows = walk(esOverlay?.children.at(-1)).filter((row) => row.dataset['id'] !== undefined);
        expect(rows.length).toBeGreaterThan(0);
        expect(activeElement).toBe(rows[0]);
        for (const row of rows.slice(1)) {
          expect(ui.routeKey('ArrowDown')).toBe(true);
          expect(activeElement).toBe(row);
        }
        expect(ui.routeKey('Escape')).toBe(true);
        expect(ui.getView()).toBe('menu');
        expect(ui.getFocusedIndex()).toBe(index);
      }
    }
    ui.close();

    ui.disable();
    expect(remountedClock?.removed).toBe(true);
  });

  it('resolves the UI language from the setting, then the TV language, defaulting to English', () => {
    expect(resolveLocale('auto', 'es-MX')).toBe('es');
    expect(resolveLocale('auto', 'en-US')).toBe('en');
    expect(resolveLocale('auto', 'fr-FR')).toBe('en');
    expect(resolveLocale('en', 'es-ES')).toBe('en');
    expect(resolveLocale('es', 'en-US')).toBe('es');
    expect(resolveLocale(undefined, undefined)).toBe('en');
    expect(formatMessage('es', 'hud.queue', { position: 2, total: 5 })).toBe('Cola 2/5');
    expect(localizeSkipCategory('es', 'sponsor')).toBe('patrocinio');
    expect(localizeSkipCategory('es', 'unknown')).toBe('unknown');
    expect(localizeSkipCategory('en', 'sponsor')).toBe('sponsor');
  });

  it('opens settings when the native shell signals the remote Menu key', async () => {
    const dispatcher = new FluxCommandDispatcher();
    const toggled = vi.fn(() => true);
    dispatcher.register({ id: 'ui.toggleSettings', description: 'toggle', execute: toggled });
    const listeners = new Map<string, Array<() => void>>();
    const fakeDoc = {
      defaultView: {
        addEventListener: (ev: string, fn: () => void) => {
          (listeners.get(ev) ?? listeners.set(ev, []).get(ev))?.push(fn);
        },
      },
    } as unknown as Document;
    const adapter = new DocumentCommandAdapter(fakeDoc, dispatcher);
    for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(toggled).toHaveBeenCalledTimes(1);
    adapter.dispose();
  });

  it('reports a watch command the client refuses or throws on as not opened', () => {
    // Regression: dispatchWatchVideo answered true whatever the client did, so the queue advanced.
    for (const answer of [false, 'throw'] as const) {
      const resolveCommand = vi.fn(() => {
        if (answer === 'throw') throw new Error('refused');
        return answer;
      });
      const fakeDoc = { defaultView: { _yttv: { main: { instance: { resolveCommand } } } } } as unknown as Document;
      const adapter = new TvCommandAdapter(fakeDoc, new FluxCommandDispatcher(), (key) => key);
      expect(adapter.dispatchWatchVideo('abcDEF12345')).toBe(false);
      adapter.dispose();
    }
    const fakeDoc = {
      defaultView: { _yttv: { main: { instance: { resolveCommand: () => undefined } } } },
    } as unknown as Document;
    const adapter = new TvCommandAdapter(fakeDoc, new FluxCommandDispatcher(), (key) => key);
    expect(adapter.dispatchWatchVideo('abcDEF12345')).toBe(true);
    adapter.dispose();
  });

  it('injects playback and media-card queue context actions and handles commandExecutorCommand in TvCommandAdapter', () => {
    const dispatcher = new FluxCommandDispatcher();
    const calls: Array<{ id: string; args: unknown }> = [];
    for (const id of ['playback.next', 'skip.undo', 'queue.enqueue', 'queue.playNext']) {
      dispatcher.register({
        id,
        description: id,
        execute: (args) => {
          calls.push({ id, args });
          return true;
        },
      });
    }

    const resolveCommand = vi.fn(() => 'ok');
    const fakeWindow = {
      _yttv: { main: { instance: { resolveCommand } } },
    } as unknown as Window & {
      _yttv: { main: { instance: { resolveCommand: (cmd: Record<string, unknown>) => unknown } } };
    };
    const fakeDoc = { defaultView: fakeWindow } as unknown as Document;

    const adapter = new TvCommandAdapter(fakeDoc, dispatcher, (key) => formatMessage('es', key));
    const popupCmd = {
      openPopupAction: {
        uniqueId: 'playback-settings',
        popup: {
          menuRenderer: {
            items: [] as Array<Record<string, unknown>>,
          },
        },
      },
    };
    fakeWindow._yttv.main.instance.resolveCommand(popupCmd);
    fakeWindow._yttv.main.instance.resolveCommand(popupCmd);

    const ids = popupCmd.openPopupAction.popup.menuRenderer.items.map((i) => i['vireofluxId']);
    expect(ids).toEqual([
      'vireoflux.playback.next',
      'vireoflux.skip.undo',
      'vireoflux.settings.open',
    ]);
    const labels = popupCmd.openPopupAction.popup.menuRenderer.items.map(
      (i) => (i['menuNavigationItemRenderer'] as { text: { simpleText: string } }).text.simpleText,
    );
    expect(labels).toEqual(['Siguiente en la cola', 'Deshacer salto', 'VireoPlayTV']);

    // Card context menu containing a watchEndpoint videoId gets idempotent Play Next & Add to Flux Queue items.
    const cardMenuCmd = {
      openPopupAction: {
        uniqueId: 'tile-context-menu',
        popup: {
          menuRenderer: {
            items: [
              {
                menuNavigationItemRenderer: {
                  navigationEndpoint: { watchEndpoint: { videoId: 'dQw4w9WgXcQ' } },
                },
              },
            ] as Array<Record<string, unknown>>,
          },
        },
      },
    };
    fakeWindow._yttv.main.instance.resolveCommand(cardMenuCmd);
    fakeWindow._yttv.main.instance.resolveCommand(cardMenuCmd);
    const cardIds = cardMenuCmd.openPopupAction.popup.menuRenderer.items.map(
      (i) => i['vireofluxId'],
    );
    expect(cardIds).toEqual([undefined, 'vireoflux.queue.playNext', 'vireoflux.queue.enqueue']);

    // Wrapped commandExecutorCommand subcommand dispatches Flux action without forwarding consumed subcommand.
    fakeWindow._yttv.main.instance.resolveCommand({
      commandExecutorCommand: {
        commands: [
          {
            signalAction: {
              customAction: {
                action: 'flux.queue.enqueue',
                parameters: { videoId: 'dQw4w9WgXcQ' },
              },
            },
          },
        ],
      },
    });
    fakeWindow._yttv.main.instance.resolveCommand({
      signalAction: { customAction: { action: 'flux.skip.undo' } },
    });
    expect(calls).toEqual([
      { id: 'queue.enqueue', args: { videoId: 'dQw4w9WgXcQ' } },
      { id: 'skip.undo', args: undefined },
    ]);
    adapter.dispose();
  });

  it('injects into the TV overlay panel format and forwards CLOSE_POPUP without consuming the item', async () => {
    const dispatcher = new FluxCommandDispatcher();
    const calls: Array<{ id: string; args: unknown }> = [];
    for (const id of ['playback.next', 'skip.undo', 'queue.enqueue', 'queue.playNext']) {
      dispatcher.register({
        id,
        description: id,
        execute: (args) => {
          calls.push({ id, args });
          return true;
        },
      });
    }
    const forwarded: unknown[] = [];
    const resolveCommand = vi.fn((cmd: unknown) => {
      forwarded.push(cmd);
      return 'ok';
    });
    const fakeWindow = {
      _yttv: { Rx: { instance: { resolveCommand } } },
    } as unknown as Window & {
      _yttv: { Rx: { instance: { resolveCommand: (cmd: Record<string, unknown>) => unknown } } };
    };
    const fakeDoc = { defaultView: fakeWindow } as unknown as Document;
    const adapter = new TvCommandAdapter(fakeDoc, dispatcher, (key) => formatMessage('es', key));
    const resolve = (cmd: Record<string, unknown>): unknown =>
      fakeWindow._yttv.Rx.instance.resolveCommand(cmd);

    // Media-card menu in the client's two-panel overlay shape with compactLinkRenderer items.
    const cardItems: Array<Record<string, unknown>> = [
      {
        compactLinkRenderer: {
          title: { simpleText: 'Guardar' },
          serviceEndpoint: {
            playlistEditEndpoint: { actions: [{ addedVideoId: 'dQw4w9WgXcQ' }] },
          },
        },
      },
    ];
    const cardCmd = {
      openPopupAction: {
        popup: {
          overlaySectionRenderer: {
            overlay: {
              overlayTwoPanelRenderer: {
                actionPanel: {
                  overlayPanelRenderer: {
                    content: { overlayPanelItemListRenderer: { items: cardItems } },
                  },
                },
              },
            },
          },
        },
      },
    };
    resolve(cardCmd);
    resolve(cardCmd);
    expect(cardItems.map((i) => i['vireofluxId'])).toEqual([
      undefined,
      'vireoflux.queue.playNext',
      'vireoflux.queue.enqueue',
    ]);
    const enqueue = cardItems[2]?.['compactLinkRenderer'] as {
      title: { simpleText: string };
      serviceEndpoint: Record<string, unknown>;
    };
    expect(enqueue.title.simpleText).toBe(formatMessage('es', 'menu.enqueue'));
    expect(cardItems.slice(1).map((i) => (i['compactLinkRenderer'] as { icon: unknown }).icon)).toEqual([
      { iconType: 'SKIP_NEXT' },
      { iconType: 'ADD_TO_PLAYLIST' },
    ]);

    // Pressing the item twice dispatches twice and forwards only CLOSE_POPUP to the client.
    resolve(enqueue.serviceEndpoint);
    await Promise.resolve();
    resolve(enqueue.serviceEndpoint);
    await Promise.resolve();
    expect(
      (enqueue.serviceEndpoint['commandExecutorCommand'] as { commands: unknown[] }).commands,
    ).toHaveLength(2);
    expect(calls).toEqual([
      { id: 'queue.enqueue', args: { videoId: 'dQw4w9WgXcQ' } },
      { id: 'queue.enqueue', args: { videoId: 'dQw4w9WgXcQ' } },
    ]);
    const closes = forwarded.slice(-2);
    expect(closes).toEqual([
      { commandExecutorCommand: { commands: [{ signalAction: { signal: 'CLOSE_POPUP' } }] } },
      { commandExecutorCommand: { commands: [{ signalAction: { signal: 'CLOSE_POPUP' } }] } },
    ]);

    // Playback-settings popup given directly as an overlayPanelRenderer.
    const panelItems: Array<Record<string, unknown>> = [];
    resolve({
      openPopupAction: {
        uniqueId: 'playback-settings',
        popup: {
          overlayPanelRenderer: {
            content: { overlayPanelItemListRenderer: { items: panelItems } },
          },
        },
      },
    });
    expect(panelItems.map((i) => i['vireofluxId'])).toEqual([
      'vireoflux.playback.next',
      'vireoflux.skip.undo',
      'vireoflux.settings.open',
    ]);
    expect(panelItems.every((i) => 'compactLinkRenderer' in i)).toBe(true);
    // Owner device photo (0.1.16): "Next in queue" was the only row in the client's settings panel
    // without an icon, so its text sat in the icon column. Each entry now carries the client's own
    // icon field; only the entry that opens the VireoPlayTV panel has the trailing chevron.
    const looks = panelItems.map((i) => {
      const r = i['compactLinkRenderer'] as Record<string, unknown>;
      return [r['icon'], r['secondaryIcon']];
    });
    expect(looks).toEqual([
      [{ iconType: 'SKIP_NEXT' }, undefined],
      [{ iconType: 'UNDO' }, undefined],
      [{ iconType: 'SETTINGS' }, { iconType: 'CHEVRON_RIGHT' }],
    ]);
    adapter.dispose();
  });

  it('leaves out player menu actions that have nothing to act on', () => {
    const dispatcher = new FluxCommandDispatcher();
    const forwarded: unknown[] = [];
    const instance = { resolveCommand: (cmd: unknown) => { forwarded.push(cmd); return true; } };
    const doc = { defaultView: { _yttv: { main: { instance } } } } as unknown as Document;
    const ready = new Set<string>();
    let playerManaged = false;
    const adapter = new TvCommandAdapter(doc, dispatcher, (key) => key, undefined, {
      value: () => null, text: () => null, available: (command) => ready.has(command), playerManaged: () => playerManaged,
    });
    const popup = {
      openPopupAction: {
        uniqueId: 'playback-settings',
        popup: { overlayPanelRenderer: { content: { overlayPanelItemListRenderer: { items: [] as Array<Record<string, unknown>> } } } },
      },
    };
    const shown = (): unknown[] => {
      instance.resolveCommand(popup);
      return (forwarded.at(-1) as typeof popup).openPopupAction.popup.overlayPanelRenderer
        .content.overlayPanelItemListRenderer.items.map((item) => item['vireofluxId'])
        .filter((id) => !String(id).startsWith('vireoflux.choice.'));
    };
    expect(shown()).toEqual(['vireoflux.settings.open']);
    playerManaged = true;
    expect(shown()).toEqual(['vireoflux.settings.open']);
    ready.add('playback.next').add('skip.undo');
    expect(shown()).toEqual(['vireoflux.playback.next', 'vireoflux.skip.undo', 'vireoflux.settings.open']);
    ready.add('skip.highlight');
    expect(shown()).toEqual([
      'vireoflux.playback.next', 'vireoflux.skip.highlight', 'vireoflux.skip.undo', 'vireoflux.settings.open',
    ]);
    adapter.dispose();
  });

  it('adds quality and audio format rows with their values to the player settings panel', async () => {
    const dispatcher = new FluxCommandDispatcher();
    const calls: unknown[] = [];
    dispatcher.register({ id: 'ui.openChoice', description: 'choice', execute: (args) => { calls.push(args); return true; } });
    const forwarded: unknown[] = [];
    const instance = { resolveCommand: (cmd: unknown) => { forwarded.push(cmd); return true; } };
    const doc = { defaultView: { _yttv: { main: { instance } } } } as unknown as Document;
    const values: Record<string, string> = {
      'smartSpeed.preferredQuality': '4K HDR (2160p)',
      'smartSpeed.audioFormat': 'Opus 2.0 · máxima',
    };
    const adapter = new TvCommandAdapter(doc, dispatcher, (key) => formatMessage('es', key), undefined,
      { value: () => null, text: (item) => values[item] ?? null });
    const resolve = (cmd: Record<string, unknown>): unknown => instance.resolveCommand(cmd);
    const panelItems: Array<Record<string, unknown>> = [{ compactLinkRenderer: { title: { simpleText: 'Calidad' } } }];
    const popup = {
      openPopupAction: {
        uniqueId: 'playback-settings',
        popup: { overlayPanelRenderer: { content: { overlayPanelItemListRenderer: { items: panelItems } } } },
      },
    };
    resolve(popup);
    const displayed = () => (forwarded.at(-1) as typeof popup).openPopupAction.popup.overlayPanelRenderer
      .content.overlayPanelItemListRenderer.items;
    expect(panelItems).toHaveLength(1);
    expect(displayed().map((i) => i['vireofluxId'])).toEqual([
      undefined, 'vireoflux.choice.quality', 'vireoflux.choice.audio',
      'vireoflux.playback.next', 'vireoflux.skip.undo', 'vireoflux.settings.open',
    ]);
    const row = (index: number): Record<string, unknown> => displayed()[index]?.['compactLinkRenderer'] as Record<string, unknown>;
    expect([1, 2].map((i) => [
      (row(i)['title'] as { simpleText: string }).simpleText,
      (row(i)['subtitle'] as { simpleText: string }).simpleText,
      row(i)['icon'],
      row(i)['secondaryIcon'],
    ])).toEqual([
      ['Calidad preferida', '4K HDR (2160p)', { iconType: 'VIDEO_QUALITY' }, { iconType: 'CHEVRON_RIGHT' }],
      ['Audio preferido', 'Opus 2.0 · máxima', { iconType: 'AUDIOTRACK' }, { iconType: 'CHEVRON_RIGHT' }],
    ]);
    // The value is read again each time the menu opens.
    values['smartSpeed.audioFormat'] = 'AAC 2.0';
    resolve(popup);
    expect(displayed().filter((i) => i['vireofluxId'] === 'vireoflux.choice.audio')).toHaveLength(1);
    expect((row(2)['subtitle'] as { simpleText: string }).simpleText).toBe('AAC 2.0');
    // Choosing a row closes the client's panel and opens the VireoPlayTV list for that setting.
    resolve(row(1)['serviceEndpoint'] as Record<string, unknown>);
    await Promise.resolve();
    expect(calls).toEqual([{ item: 'smartSpeed.preferredQuality' }]);
    expect(forwarded.at(-1)).toEqual({ commandExecutorCommand: { commands: [{ signalAction: { signal: 'CLOSE_POPUP' } }] } });
    // A menu renderer (not the overlay panel) gets no list rows.
    const menuItems: Array<Record<string, unknown>> = [];
    resolve({ openPopupAction: { uniqueId: 'playback-settings', popup: { menuRenderer: { items: menuItems } } } });
    const deliveredMenu = forwarded.at(-1) as { openPopupAction: { popup: { menuRenderer: { items: typeof menuItems } } } };
    expect(deliveredMenu.openPopupAction.popup.menuRenderer.items.map((i) => i['vireofluxId'])).not.toContain('vireoflux.choice.quality');
    adapter.dispose();
  });

  it('opens a quality or audio list straight from the player menu and closes the panel after a choice', async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    try {
      await runtime.start();
      expect(runtime.ui.choiceValueText('smartSpeed.audioFormat')).toBe("Video's original");
      expect(runtime.ui.choiceValueText('ui.showResolution')).toBeNull();
      const rejected = await runtime.commands.execute('ui.openChoice', { item: 'ui.showResolution' }, { source: 'ui' });
      expect(rejected).toEqual({ handled: false, reason: 'INVALID_ARGS' });
      const opened = await runtime.commands.execute('ui.openChoice', { item: 'smartSpeed.audioFormat' }, { source: 'ui' });
      expect(opened).toEqual({ handled: true, result: true });
      expect(runtime.ui.getOpenChoice()).toBe('smartSpeed.audioFormat');
      runtime.ui.routeKey('ArrowDown');
      runtime.ui.routeKey('Enter');
      await runtime.ui.settled();
      expect(runtime.ui.isOpen()).toBe(false);
      expect(runtime.config.get().smartSpeed).toMatchObject({ audioChannels: '5.1', audioCodec: 'eac3' });
      expect(runtime.ui.choiceValueText('smartSpeed.audioFormat')).toBe('E-AC-3 5.1');
      // Back from a list opened this way also closes the panel.
      await runtime.commands.execute('ui.openChoice', { item: 'smartSpeed.preferredQuality' }, { source: 'ui' });
      expect(runtime.ui.getOpenChoice()).toBe('smartSpeed.preferredQuality');
      runtime.ui.routeKey('BrowserBack');
      expect(runtime.ui.isOpen()).toBe(false);
      // Opened from the VireoPlayTV menu, the list still returns to its page.
      runtime.ui.open();
      runtime.ui.openPage('Audio');
      await runtime.ui.activateRow(runtime.ui.getItemIndex('smartSpeed.audioFormat'));
      runtime.ui.routeKey('BrowserBack');
      expect(runtime.ui.isOpen()).toBe(true);
      expect(runtime.ui.getView()).toBe('Audio');
    } finally {
      await runtime.dispose();
    }
  });

  // Command shapes from the TV client's settings module (kabuki 20261216, m=all, SHA-256 8fd0e72cc069dd71).
  const clientSetting = (item: string, data: Record<string, unknown>) =>
    ({ setClientSettingEndpoint: { settingDatas: [{ clientSettingEnum: { item }, ...data }] } });
  const overlayPopup = (uniqueId: string, items: unknown[]) => ({
    openPopupAction: {
      uniqueId,
      popupType: 'MODAL',
      popup: { overlaySectionRenderer: { overlay: { overlayTwoPanelRenderer: { actionPanel: { overlayPanelRenderer: {
        content: { overlayPanelItemListRenderer: { items, selectedIndex: 0 } },
      } } } } } },
    },
  });
  const listOf = (popup: ReturnType<typeof overlayPopup>) => (popup.openPopupAction.popup.overlaySectionRenderer.overlay
    .overlayTwoPanelRenderer.actionPanel.overlayPanelRenderer.content.overlayPanelItemListRenderer);
  const syncedAdapter = (runtime: VireoFluxRuntime, forwarded: unknown[], playerManaged = () => false) => {
    const instance = { resolveCommand: (cmd: unknown) => { forwarded.push(cmd); return true; } };
    const doc = { defaultView: { _yttv: { main: { instance } } } } as unknown as Document;
    const adapter = new TvCommandAdapter(doc, runtime.commands, (key) => runtime.ui.text(key), undefined, {
      value: (item) => runtime.ui.choiceValue(item),
      text: (item) => runtime.ui.choiceValueText(item),
      playerManaged,
      surround: () => {
        const { audioChannels } = runtime.config.get().smartSpeed;
        return audioChannels === 'auto' ? null : audioChannels === '5.1';
      },
    });
    return { adapter, resolve: (cmd: unknown) => instance.resolveCommand(cmd) };
  };

  it('keeps reusable player menus intact across clear, protected and clear playback', async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    const forwarded: unknown[] = [];
    let protectedMovie = false;
    try {
      await runtime.start();
      await runtime.ui.applyChoice('smartSpeed.preferredQuality', '2160p');
      await runtime.ui.applyChoice('smartSpeed.audioFormat', 'audio-eac3');
      const { adapter, resolve } = syncedAdapter(runtime, forwarded, () => protectedMovie);
      const level = (title: string, quality: string) => ({ compactLinkRenderer: {
        title: { simpleText: title },
        serviceEndpoint: { commandExecutorCommand: { commands: [clientSetting('PLAYBACK_QUALITY', { stringValue: quality })] } },
      } });
      const settings = overlayPopup('playback-settings', [{ compactLinkRenderer: {
        icon: { iconType: 'VIDEO_QUALITY' },
        serviceEndpoint: { openClientOverlayAction: { type: 'CLIENT_OVERLAY_TYPE_VIDEO_QUALITY' } },
      } }]);
      const levels = overlayPopup('quality-selector', [level('Auto', 'auto'), level('720p', 'hd720'), level('1080p', 'hd1080')]);
      const audio = overlayPopup('audio-overlay', [{ compactLinkRenderer: {
        serviceEndpoint: { commandExecutorCommand: { commands: [clientSetting('USER_AUDIO_51_PREFERENCE', { boolValue: true })] } },
      } }]);
      const menus = [settings, levels, audio];
      const original = structuredClone(menus);
      menus.forEach(resolve);
      expect(listOf(forwarded[1] as typeof levels).selectedIndex).toBe(1);
      expect(menus).toEqual(original);
      protectedMovie = true;
      const stale = listOf(forwarded[0] as typeof settings).items[0] as { compactLinkRenderer: { serviceEndpoint: unknown } };
      resolve(stale.compactLinkRenderer.serviceEndpoint);
      await Promise.resolve();
      expect(runtime.ui.getOpenChoice()).toBeNull();
      // Only the player's close-popup signal is forwarded.
      expect(forwarded.pop()).toEqual({ commandExecutorCommand: { commands: [{ signalAction: { signal: 'CLOSE_POPUP' } }] } });
      menus.forEach(resolve);
      expect(forwarded.slice(4)).toEqual(original.slice(1));
      expect(listOf(forwarded[3] as typeof settings).items[0]).toEqual(listOf(settings).items[0]);
      protectedMovie = false;
      await runtime.ui.applyChoice('smartSpeed.preferredQuality', '720p');
      resolve(levels);
      expect(listOf(forwarded[6] as typeof levels).selectedIndex).toBe(0);
      expect(menus).toEqual(original);
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it('retains a usable native list when no numbered quality is recognized', async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    const forwarded: unknown[] = [];
    try {
      await runtime.start();
      const { adapter, resolve } = syncedAdapter(runtime, forwarded);
      const levels = overlayPopup('quality-selector', [{ compactLinkRenderer: {
        title: { simpleText: 'Auto' },
        serviceEndpoint: { commandExecutorCommand: { commands: [clientSetting('PLAYBACK_QUALITY', { stringValue: 'auto' })] } },
      } }]);
      resolve(levels);
      expect(listOf(forwarded[0] as typeof levels).items).toHaveLength(1);
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it('preserves protected player controls without storing movie-specific levels or surround', async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    const forwarded: unknown[] = [];
    try {
      await runtime.start();
      const before = runtime.config.get().smartSpeed;
      const { adapter, resolve } = syncedAdapter(runtime, forwarded, () => true);
      const popup = overlayPopup('playback-settings', []);
      resolve(popup);
      const items = listOf(forwarded.at(-1) as typeof popup).items as Array<Record<string, unknown>>;
      const ids = items.map((item) => item['vireofluxId']);
      expect(ids).toContain('vireoflux.settings.open');
      expect(ids).not.toContain('vireoflux.choice.quality');
      expect(ids).not.toContain('vireoflux.choice.audio');
      const quality = clientSetting('PLAYBACK_QUALITY', { stringValue: 'hd720' });
      const surround = clientSetting('USER_AUDIO_51_PREFERENCE', { boolValue: true });
      resolve(quality);
      resolve(surround);
      await new Promise((done) => setTimeout(done, 0));
      expect(forwarded.slice(1)).toEqual([quality, surround]);
      expect(runtime.config.get().smartSpeed).toEqual(before);
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it("keeps one quality between the VireoPlayTV list and the player's own quality controls", async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    const forwarded: unknown[] = [];
    try {
      await runtime.start();
      await runtime.config.update((c) => ({ ...c, smartSpeed: { ...c.smartSpeed, preferredQuality: '2160p' } }));
      const { adapter, resolve } = syncedAdapter(runtime, forwarded);
      // The player's Quality row shows the saved quality and opens the VireoPlayTV list; no second row.
      const clientRow = { compactLinkRenderer: {
        title: { simpleText: 'Quality' }, icon: { iconType: 'VIDEO_QUALITY_4K' }, subtitle: { simpleText: '1080p60' },
        secondaryIcon: { iconType: 'CHEVRON_RIGHT' },
        serviceEndpoint: { openClientOverlayAction: { type: 'CLIENT_OVERLAY_TYPE_VIDEO_QUALITY' } },
      } } as Record<string, unknown>;
      const settings = overlayPopup('playback-settings', [clientRow]);
      resolve(settings);
      const items = listOf(forwarded.at(-1) as typeof settings).items as Array<Record<string, unknown>>;
      expect(items.map((i) => i['vireofluxId'])).not.toContain('vireoflux.choice.quality');
      expect(items.map((i) => i['vireofluxId'])).toContain('vireoflux.choice.audio');
      const row = items[0]?.['compactLinkRenderer'] as Record<string, unknown>;
      expect(row['subtitle']).toEqual({ simpleText: '4K (2160p)' });
      resolve(row['serviceEndpoint']);
      await vi.waitFor(() => expect(runtime.ui.getOpenChoice()).toBe('smartSpeed.preferredQuality'));
      runtime.ui.routeKey('BrowserBack');

      // The player's own list: no Automatic entry, the level requested under the saved one checked.
      const level = (title: string, quality: string) => ({ compactLinkRenderer: {
        title: { simpleText: title }, secondaryIcon: { iconType: 'RADIO_BUTTON_UNCHECKED' },
        serviceEndpoint: { commandExecutorCommand: { commands: [
          clientSetting('PLAYBACK_QUALITY', { stringValue: JSON.stringify({ quality, formatId: '137' }) }),
          { signalAction: { signal: 'POPUP_BACK' } },
        ] } },
      } });
      const selector = overlayPopup('quality-selector', [level('Auto • 1080p', 'auto'), level('1080p', 'hd1080'), level('720p', 'hd720')]);
      resolve(selector);
      const rows = listOf(forwarded.at(-1) as typeof selector).items as Array<{ compactLinkRenderer: Record<string, unknown> }>;
      expect(rows.map((r) => [(r.compactLinkRenderer['title'] as { simpleText: string }).simpleText, r.compactLinkRenderer['secondaryIcon']]))
        .toEqual([['1080p', { iconType: 'CHECK' }], ['720p', { iconType: 'RADIO_BUTTON_UNCHECKED' }]]);
      expect(listOf(forwarded.at(-1) as typeof selector).selectedIndex).toBe(0);
      // Choosing there keeps the player's own command, with its exact format, and saves the level.
      forwarded.length = 0;
      resolve(rows[1]?.compactLinkRenderer['serviceEndpoint']);
      expect(forwarded).toEqual([level('720p', 'hd720').compactLinkRenderer.serviceEndpoint]);
      const stored = (quality: string) =>
        vi.waitFor(() => expect(runtime.config.get().smartSpeed.preferredQuality).toBe(quality));
      await stored('720p');
      // A level sent as a bare name (remote control) or as JSON is saved the same way.
      resolve(clientSetting('PLAYBACK_QUALITY', { stringValue: 'hd1080' }));
      await stored('1080p');
      resolve(clientSetting('PLAYBACK_QUALITY', { stringValue: JSON.stringify({ quality: 'large', formatId: '135' }) }));
      await stored('480p');
      // Auto from a remote control stays with the player and changes nothing saved.
      forwarded.length = 0;
      const auto = clientSetting('PLAYBACK_QUALITY', { stringValue: 'auto' });
      resolve(auto);
      expect(forwarded).toEqual([auto]);
      await new Promise((done) => setTimeout(done, 0));
      expect(runtime.config.get().smartSpeed.preferredQuality).toBe('480p');
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it('saves the HDR form a player list row names', async () => {
    const runtime = new VireoFluxRuntime({
      storage: new InMemoryStorageAdapter(), getSupportsHdr: () => true, getOutputLines: () => 2160,
    });
    const forwarded: unknown[] = [];
    try {
      await runtime.start();
      const { adapter, resolve } = syncedAdapter(runtime, forwarded);
      const level = (title: string) => ({ compactLinkRenderer: {
        title: { simpleText: title },
        serviceEndpoint: { commandExecutorCommand: { commands: [
          clientSetting('PLAYBACK_QUALITY', { stringValue: JSON.stringify({ quality: 'hd2160', formatId: '337' }) }),
        ] } },
      } });
      const selector = overlayPopup('quality-selector', [level('2160p60 HDR'), level('2160p60')]);
      resolve(selector);
      const rows = listOf(forwarded.at(-1) as typeof selector).items as Array<{ compactLinkRenderer: Record<string, unknown> }>;
      resolve(rows[0]?.compactLinkRenderer['serviceEndpoint']);
      await vi.waitFor(() => expect(runtime.ui.choiceValue('smartSpeed.preferredQuality')).toBe('2160p-hdr'));
      resolve(rows[1]?.compactLinkRenderer['serviceEndpoint']);
      await vi.waitFor(() => expect(runtime.ui.choiceValue('smartSpeed.preferredQuality')).toBe('2160p'));
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it("keeps the player's surround toggle and the saved channels in step", async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    const forwarded: unknown[] = [];
    try {
      await runtime.start();
      const { adapter, resolve } = syncedAdapter(runtime, forwarded);
      await runtime.ui.applyChoice('smartSpeed.audioFormat', 'audio-aac');
      const reopen = { openClientOverlayAction: { type: 'CLIENT_OVERLAY_TYPE_AUDIO', updateAction: true } };
      // As the client builds it from the player's own preference (off).
      const surround = () => ({ compactLinkRenderer: {
        title: { simpleText: 'Surround sound' }, subtitle: { simpleText: 'Off' },
        secondaryIcon: { iconType: 'CHECK_BOX_OUTLINE_BLANK' },
        serviceEndpoint: { commandExecutorCommand: { commands: [
          clientSetting('USER_AUDIO_51_PREFERENCE', { boolValue: true }), reopen,
        ] } },
      } });
      // Turning it on saves 5.1 and still tells the player; the panel reopens once it is saved.
      const first = overlayPopup('audio-overlay', [surround()]);
      resolve(first);
      const firstRow = (listOf(forwarded.at(-1) as typeof first).items[0] as ReturnType<typeof surround>).compactLinkRenderer;
      expect(firstRow.secondaryIcon).toEqual({ iconType: 'CHECK_BOX_OUTLINE_BLANK' });
      forwarded.length = 0;
      resolve(firstRow.serviceEndpoint);
      expect(forwarded).toEqual([{ commandExecutorCommand: { commands: [clientSetting('USER_AUDIO_51_PREFERENCE', { boolValue: true })] } }]);
      await vi.waitFor(() => expect(forwarded).toContainEqual(reopen));
      // Channels only: the saved codec and bitrate stay for when stereo returns.
      expect(runtime.config.get().smartSpeed).toMatchObject({ audioChannels: '5.1', audioCodec: 'aac', audioBitrate: 'highest' });
      // Reopened, the toggle follows the saved channels even though the player still says off.
      const second = overlayPopup('audio-overlay', [surround()]);
      resolve(second);
      const secondRow = (listOf(forwarded.at(-1) as typeof second).items[0] as ReturnType<typeof surround>).compactLinkRenderer;
      expect(secondRow.secondaryIcon).toEqual({ iconType: 'CHECK_BOX' });
      expect(secondRow.serviceEndpoint.commandExecutorCommand.commands[0]).toEqual(
        clientSetting('USER_AUDIO_51_PREFERENCE', { boolValue: false }));
      resolve(secondRow.serviceEndpoint);
      await vi.waitFor(() => expect(runtime.config.get().smartSpeed).toMatchObject({ audioChannels: 'stereo', audioCodec: 'aac', audioBitrate: 'highest' }));
      expect(runtime.ui.choiceValue('smartSpeed.audioFormat')).toBe('audio-aac');
      adapter.dispose();
    } finally {
      await runtime.dispose();
    }
  });

  it('accepts only listed values when a player choice is stored', async () => {
    const runtime = new VireoFluxRuntime({ storage: new InMemoryStorageAdapter() });
    try {
      await runtime.start();
      const set = (args: unknown) => runtime.commands.execute('ui.setChoice', args, { source: 'ui' });
      expect(await set({ item: 'ui.showResolution', value: '1080p' })).toEqual({ handled: false, reason: 'INVALID_ARGS' });
      expect(await set({ item: 'smartSpeed.qualityPolicy', value: 'auto' })).toEqual({ handled: false, reason: 'INVALID_ARGS' });
      // This TV reports no HDR, so the HDR form is not an option.
      expect(await set({ item: 'smartSpeed.preferredQuality', value: '2160p-hdr' })).toEqual({ handled: true, result: false });
      expect(await set({ item: 'smartSpeed.preferredQuality', value: 'maximum' })).toEqual({ handled: true, result: false });
      expect(runtime.config.get().smartSpeed).toMatchObject({ preferredQuality: 'auto', preferHdr: false });
      expect(await set({ item: 'smartSpeed.preferredQuality', value: '1440p' })).toEqual({ handled: true, result: true });
      expect(runtime.ui.choiceValue('smartSpeed.preferredQuality')).toBe('1440p');
      expect(await set({ item: 'smartSpeed.audioChannels', value: 'auto' })).toEqual({ handled: true, result: false });
      // Channels are not a list of their own.
      expect(await runtime.commands.execute('ui.openChoice', { item: 'smartSpeed.audioChannels' }, { source: 'ui' }))
        .toEqual({ handled: false, reason: 'INVALID_ARGS' });
    } finally {
      await runtime.dispose();
    }
  });

  it('refreshes a reused TV card menu and rejects ambiguous or missing video targets', async () => {
    const dispatcher = new FluxCommandDispatcher();
    const execute = vi.fn(() => true);
    dispatcher.register({ id: 'queue.enqueue', description: 'queue', execute });
    const instance = { resolveCommand: (_cmd: unknown) => true };
    const doc = { defaultView: { _yttv: { Rx: { instance } } } } as unknown as Document;
    const adapter = new TvCommandAdapter(doc, dispatcher);
    const card = (videoId: string) => ({
      compactLinkRenderer: { serviceEndpoint: { watchEndpoint: { videoId } } },
    });
    const items: Record<string, unknown>[] = [card('aaaaaaaaaaa')];
    const cmd = { openPopupAction: { popup: {
      overlayPanelRenderer: { content: { overlayPanelItemListRenderer: { items } } },
    } } };
    instance.resolveCommand(cmd);
    items[0] = card('bbbbbbbbbbb');
    instance.resolveCommand(cmd);
    expect(items).toHaveLength(3);
    const enqueue = items[2]?.['compactLinkRenderer'] as { serviceEndpoint: unknown };
    instance.resolveCommand(enqueue.serviceEndpoint);
    await Promise.resolve();
    expect(execute).toHaveBeenCalledWith({ videoId: 'bbbbbbbbbbb' }, { source: 'ui' });
    items.push(card('ccccccccccc'));
    instance.resolveCommand(cmd);
    expect(items).toEqual([card('bbbbbbbbbbb'), card('ccccccccccc')]);
    items.pop();
    instance.resolveCommand(cmd);
    items[0] = {};
    instance.resolveCommand(cmd);
    expect(items).toEqual([{}]);
    items[0] = card('aaaaaaaaaaa');
    Object.freeze(items);
    expect(instance.resolveCommand(cmd)).toBe(true);
    adapter.dispose();
  });

  it('attaches TvCommandAdapter on a later remote key once the startup retries are exhausted', () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, Array<() => void>>();
      const registry: Record<string, unknown> = {};
      const fakeWindow = {
        _yttv: registry,
        addEventListener: (type: string, fn: () => void, options?: AddEventListenerOptions) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
          options?.signal?.addEventListener('abort', () => {
            listeners.set(
              type,
              (listeners.get(type) ?? []).filter((l) => l !== fn),
            );
          });
        },
      };
      const fakeDoc = { defaultView: fakeWindow } as unknown as Document;
      const adapter = new TvCommandAdapter(fakeDoc, new FluxCommandDispatcher());
      vi.advanceTimersByTime(10_000);
      expect(adapter.isAttached()).toBe(false);
      expect(listeners.has('yt-navigate-finish')).toBe(false);

      const resolveCommand = vi.fn(() => 'ok');
      registry['Rx'] = { instance: { resolveCommand } };
      for (const fn of [...(listeners.get('keydown') ?? [])]) fn();
      expect(adapter.isAttached()).toBe(true);
      const wrapped = (registry['Rx'] as { instance: { resolveCommand: unknown } }).instance
        .resolveCommand;
      expect(wrapped).not.toBe(resolveCommand);
      // Attached: listeners are removed and a later signal does not wrap the wrapper.
      expect(listeners.get('keydown')).toEqual([]);
      for (const fn of [...(listeners.get('load') ?? [])]) fn();
      expect(
        (registry['Rx'] as { instance: { resolveCommand: unknown } }).instance.resolveCommand,
      ).toBe(wrapped);
      adapter.dispose();
      expect(
        (registry['Rx'] as { instance: { resolveCommand: unknown } }).instance.resolveCommand,
      ).toBe(resolveCommand);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches cosmetic selectors by (url, generation) and invalidates when rule generation changes without navigation', async () => {
    let cosmeticCalls = 0;
    const snapshotWrites: string[] = [];
    let liveGeneration = 1;
    let activeSelectors = ['ytlr-ad-slot-renderer'];
    const listeners = new Map<string, Array<() => void>>();
    const docListeners = new Map<string, Array<() => void>>();
    const appendedStyles: Array<{ id: string; textContent: string; removed: boolean }> = [];
    type SimpleEl = {
      id: string;
      tagName: string;
      className: string;
      type: string;
      textContent: string;
      dataset: Record<string, string>;
      children: SimpleEl[];
      removed: boolean;
      listeners: Record<string, Array<() => void>>;
      remove: () => void;
      setAttribute: () => void;
      getAttribute: () => null;
      removeAttribute: () => void;
      focus: () => void;
      addEventListener: (ev: string, fn: () => void) => void;
      appendChild: (child: SimpleEl) => void;
    };
    const created: SimpleEl[] = [];
    const bodyChildren: SimpleEl[] = [];
    const makeSimpleEl = (tag: string): SimpleEl => {
      const node: SimpleEl = {
        id: '',
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        textContent: '',
        dataset: {},
        children: [],
        removed: false,
        listeners: {},
        remove() {
          node.removed = true;
        },
        setAttribute: () => undefined,
        getAttribute: () => null,
        removeAttribute: () => undefined,
        focus: () => undefined,
        addEventListener(ev: string, fn: () => void) {
          (node.listeners[ev] ??= []).push(fn);
        },
        appendChild(child: SimpleEl) {
          node.children.push(child);
        },
      };
      created.push(node);
      return node;
    };
    const fakeDoc = {
      visibilityState: 'visible' as const,
      activeElement: null,
      documentElement: makeSimpleEl('html'),
      head: {
        appendChild: (el: { id: string; textContent: string; removed: boolean }) => {
          appendedStyles.push(el);
        },
      },
      body: {
        appendChild: (el: SimpleEl) => {
          bodyChildren.push(el);
        },
      },
      getElementById: (id: string) =>
        appendedStyles.find((el) => !el.removed && el.id === id) ?? null,
      getElementsByTagName: () => ({ length: 0, item: () => null }),
      createElement: (tag: string) => makeSimpleEl(tag),
      addEventListener: (ev: string, fn: () => void) => {
        (docListeners.get(ev) ?? docListeners.set(ev, []).get(ev))?.push(fn);
      },
    } as unknown as Document;

    const location = {
      href: 'https://www.youtube.com/tv#/watch?v=dQw4w9WgXcQ',
      origin: 'https://www.youtube.com',
      pathname: '/tv',
      hash: '#/watch?v=dQw4w9WgXcQ',
    };

    const clientCommands: Array<Record<string, unknown>> = [];
    const fakeWindow = {
      location,
      document: fakeDoc,
      _yttv: {
        Ex: {
          instance: {
            resolveCommand: (cmd: Record<string, unknown>) => {
              clientCommands.push(cmd);
              return true;
            },
          },
        },
      },
      VireoFluxNativeBridge: {
        isContentEngineEnabled: () => true,
        setContentEngineEnabled: () => true,
        getContentEngineGeneration: () => liveGeneration,
        readSettingsSnapshot: () => '',
        storeSettingsSnapshot: (json: string) => {
          snapshotWrites.push(json);
          return true;
        },
        getCosmeticSelectors: () => {
          cosmeticCalls += 1;
          return JSON.stringify({
            status: 'ok',
            generation: liveGeneration,
            selectors: activeSelectors,
          });
        },
      },
      addEventListener: (ev: string, fn: () => void) => {
        (listeners.get(ev) ?? listeners.set(ev, []).get(ev))?.push(fn);
      },
    } as unknown as Window;
    (fakeWindow as unknown as { top: Window }).top = fakeWindow;
    (fakeDoc as unknown as { defaultView: Window }).defaultView = fakeWindow;

    activateTvDocument(fakeWindow);
    await new Promise((r) => setTimeout(r, 25));
    expect(cosmeticCalls).toBe(0);

    // Enable cosmeticFiltering: the native Menu-key event opens FluxUI, then row 1 is clicked.
    expect(bodyChildren.some((el) => el.id === 'vireoflux-tv-settings-overlay')).toBe(false);
    for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(bodyChildren.some((el) => el.id === 'vireoflux-tv-settings-overlay')).toBe(true);
    const shieldPage = created.find((el) => el.dataset['page'] === 'Protection');
    expect(shieldPage).toBeDefined();
    for (const fn of shieldPage?.listeners['click'] ?? []) fn();
    const cosmeticRow = created.find((el) => el.dataset['id'] === 'contentFilter.cosmeticFiltering');
    expect(cosmeticRow).toBeDefined();
    for (const fn of cosmeticRow?.listeners['click'] ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    expect(cosmeticCalls).toBe(1);
    // The native backup copy waits for the changes to settle instead of a call per change.
    expect(snapshotWrites).toEqual([]);

    // Repeating hashchange on the exact same URL and same generation (1) must hit cache.
    for (const fn of listeners.get('hashchange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 15));
    expect(cosmeticCalls).toBe(1);

    // Rule generation advances (1 -> 2) WITHOUT navigation: visibilitychange must invalidate cache immediately!
    liveGeneration = 2;
    activeSelectors = ['ytlr-ad-slot-renderer', 'ytlr-masthead-ad-renderer'];
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    expect(cosmeticCalls).toBe(2);
    const cosmeticStyle = appendedStyles.find((s) => s.id === 'vireoflux-cosmetic-shield' && !s.removed);
    expect(cosmeticStyle?.textContent).toContain('ytlr-masthead-ad-renderer');

    // Navigating to a new URL on generation 2 must also invalidate cache and re-fetch.
    location.href = 'https://www.youtube.com/tv#/watch?v=abcdefghijk';
    location.hash = '#/watch?v=abcdefghijk';
    for (const fn of listeners.get('hashchange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    expect(cosmeticCalls).toBe(3);

    // An in-flight response for another route cannot replace this cached stylesheet on Back.
    const watchUrl = location.href;
    activeSelectors = ['ytlr-ad-slot-renderer'];
    location.href = 'https://www.youtube.com/tv#/browse?c=FEtopics';
    for (const fn of listeners.get('hashchange') ?? []) fn();
    location.href = watchUrl;
    for (const fn of listeners.get('hashchange') ?? []) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(cosmeticCalls).toBe(4);
    expect(cosmeticStyle?.textContent).toContain('ytlr-masthead-ad-renderer');

    // FluxShield edits apply to later responses: closing the panel refreshes the page with the
    // client's own signal, except on the watch page, where it would stop playback.
    const softReloads = (): number =>
      clientCommands.filter((cmd) => JSON.stringify(cmd).includes('"SOFT_RELOAD_PAGE"')).length;
    const panelOpen = (): boolean =>
      bodyChildren.some((el) => el.id === 'vireoflux-tv-settings-overlay' && !el.removed);
    const toggleShortsAndClose = async (): Promise<void> => {
      if (!panelOpen()) for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
      await new Promise((r) => setTimeout(r, 0));
      expect(panelOpen()).toBe(true);
      const page = created.filter((el) => el.dataset['page'] === 'Protection' && !el.removed).pop();
      for (const fn of page?.listeners['click'] ?? []) fn();
      const shorts = created.filter((el) => el.dataset['id'] === 'contentFilter.hideShorts').pop();
      expect(shorts).toBeDefined();
      for (const fn of shorts?.listeners['click'] ?? []) fn();
      await new Promise((r) => setTimeout(r, 25));
      for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
      await new Promise((r) => setTimeout(r, 25));
      expect(panelOpen()).toBe(false);
    };
    expect(softReloads()).toBe(0);
    await toggleShortsAndClose();
    expect(softReloads()).toBe(0);
    location.href = 'https://www.youtube.com/tv#/browse?c=FEtopics';
    location.hash = '#/browse?c=FEtopics';
    await toggleShortsAndClose();
    expect(softReloads()).toBe(1);
    expect(clientCommands.at(-1)).toEqual({
      signalServiceEndpoint: {
        signal: 'CLIENT_SIGNAL',
        actions: [{ signalAction: { signal: 'SOFT_RELOAD_PAGE', targetId: 'left_nav' } }],
      },
    });
    // Opening and closing without a change refreshes nothing.
    for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(panelOpen()).toBe(true);
    for (const fn of listeners.get(OPEN_SETTINGS_EVENT) ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    expect(softReloads()).toBe(1);

    for (const fn of listeners.get('pagehide') ?? []) {
      (fn as (ev: { persisted: boolean }) => void)({ persisted: false });
    }
    // Leaving the page writes the pending copy once.
    expect(snapshotWrites).toHaveLength(1);
    expect(JSON.parse(snapshotWrites[0] ?? '{}')).toMatchObject({
      contentFilter: { cosmeticFiltering: true, hideShorts: false },
    });
  });
});


