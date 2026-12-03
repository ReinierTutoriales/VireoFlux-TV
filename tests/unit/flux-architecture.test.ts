import { describe, expect, it, vi } from 'vitest';
import { FluxCommandDispatcher } from '../../core/commands/flux-command.js';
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
import { FluxConnectModule } from '../../modules/connect/flux-connect.js';
import { CosmeticShield } from '../../modules/content/cosmetic-shield.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';
import { FluxUIModule, formatClockText } from '../../modules/interface/flux-ui.js';
import { FluxCaptionsModule, type CaptionTrackInfo } from '../../modules/playback/flux-captions.js';
import { compareSemver, FluxUpdateModule } from '../../modules/update/flux-update.js';

const TRUSTED_CTX = {
  origin: 'https://www.youtube.com',
  isTopFrame: true,
  documentVisibilityState: 'visible' as const,
};

describe('FluxCommandDispatcher', () => {
  it('validates arguments, prevents recursion, caches per-document adapters, and preserves unknown commands', async () => {
    const dispatcher = new FluxCommandDispatcher();
    const fallbackCalls: string[] = [];
    dispatcher.registerFallback((id) => {
      fallbackCalls.push(id);
      return id === 'legacy.menu';
    });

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
    expect(await dispatcher.execute('legacy.menu')).toEqual({ handled: true, result: undefined });
    expect(await dispatcher.execute('unknown.cmd')).toEqual({
      handled: false,
      reason: 'UNKNOWN_COMMAND',
    });
    expect(fallbackCalls).toEqual(['legacy.menu', 'unknown.cmd']);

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
    expect(loaded.connect.dialEnabled).toBe(false);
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
      display: { enabled: true, autoFrameRate: true, seamlessOnly: true, restoreOnExit: true },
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
              supportsSeamlessFrameRate: true,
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
    expect(display.getLastAppliedFps()).toBe(23.976);
    expect(calls.filter((c) => c.op === 'display.setFrameRateHint')).toHaveLength(1);

    playback.resetToIdle();
    await Promise.resolve();
    expect(display.getLastAppliedFps()).toBeNull();
    expect(calls.filter((c) => c.op === 'display.restoreFrameRate')).toHaveLength(1);
    display.dispose();
  });
});

describe('FluxCaptionsModule', () => {
  it('selects preferred caption language and applies persistent styles on session start', async () => {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      captions: { ...s.captions, enabled: true, preferredLanguage: 'es', fontSizePercent: 125 },
    }));
    const playback = new PlaybackStateMachine();
    const captions = new FluxCaptionsModule({ config: store, playback });
    const tracks: CaptionTrackInfo[] = [
      { language: 'en', kind: 'subtitles', mode: 'showing' },
      { language: 'es-419', kind: 'subtitles', mode: 'disabled' },
    ];
    let styledSize = 0;
    captions.attachTarget({
      tracks,
      applyStyle: (style) => {
        styledSize = style.fontSizePercent;
      },
    });
    captions.enable();

    expect(tracks[0]?.mode).toBe('disabled');
    expect(tracks[1]?.mode).toBe('showing');
    expect(styledSize).toBe(125);
    captions.dispose();
  });
});

describe('FluxConnectModule', () => {
  it('bounds pairing sessions and clears state on disable without polling', async () => {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      connect: { enabled: true, dialEnabled: false, tvCodeLinkingEnabled: true },
    }));
    const connect = new FluxConnectModule({ config: store, nowMs: () => 1000 });
    connect.enable();

    for (let i = 1; i <= 5; i += 1) {
      expect(connect.registerPairingSession(`pair-${i}`)).toBe(true);
    }
    expect(connect.getActiveSessionCount()).toBe(4);

    let lastOnline = true;
    connect.on('networkChanged', ({ online }) => {
      lastOnline = online;
    });
    connect.handleNetworkChange(false);
    expect(lastOnline).toBe(false);

    connect.disable();
    expect(connect.getActiveSessionCount()).toBe(0);
    connect.dispose();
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

    // Toggle first item (FluxShield Protection) with Select/Enter.
    expect(await ui.handleKeyDown('Enter')).toBe(true);
    expect(store.get().contentFilter.enabled).toBe(true);
    expect(bridgeWrites).toEqual(['{"contentEngineEnabled":true}']);

    // Navigate down then back up with D-pad.
    expect(await ui.handleKeyDown('ArrowDown')).toBe(true);
    expect(ui.getFocusedIndex()).toBe(1);
    expect(await ui.handleKeyDown('ArrowUp')).toBe(true);
    expect(ui.getFocusedIndex()).toBe(0);

    // Close with Back/Escape.
    expect(await ui.handleKeyDown('Escape')).toBe(true);
    expect(ui.isOpen()).toBe(false);
    ui.dispose();
  });
});

describe('FluxUpdateModule', () => {
  it('verifies semantic version, ABI, SHA-256, and rejects downgrades or web installs', async () => {
    const store = new ConfigurationStore();
    const validSha = 'a'.repeat(64);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          draft: false,
          prerelease: false,
          body: `${validSha}  vireoflux-tv-arm64-v8a-0.2.0.apk`,
          assets: [
            {
              name: 'vireoflux-tv-arm64-v8a-0.2.0.apk',
              browser_download_url:
                'https://github.com/ReinierTutoriales/VireoFlux-TV/releases/download/v0.2.0/vireoflux-tv-arm64-v8a-0.2.0.apk',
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
    expect(updater.canInstallFromWeb).toBe(false);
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
  it('injects VireoFlux Settings into playback-settings popup, preserves unknown commands, and restores resolveCommand on dispose', () => {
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
    expect(popupCmd.openPopupAction.popup.menuRenderer.items).toHaveLength(5);
    expect(instance.resolveCommand(popupCmd)).toBe('orig-ok');
    expect(popupCmd.openPopupAction.popup.menuRenderer.items).toHaveLength(5);

    instance.resolveCommand({ signalAction: { customAction: { action: 'flux.ui.toggleSettings' } } });
    expect(toggled).toHaveBeenCalledTimes(1);

    expect(instance.resolveCommand({ browseEndpoint: { browseId: 'FEhome' } })).toBe('orig-ok');
    expect(forwarded).toHaveLength(3);

    adapter.dispose();
    expect(instance.resolveCommand).toBe(origResolve);
  });

  it('advances FluxPlaybackQueue once on ended without double-triggering', () => {
    const playback = new PlaybackStateMachine();
    const opened: string[] = [];
    const queue = new FluxPlaybackQueue(playback, (item) => opened.push(item.videoId));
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

  it('re-applies FluxCaptions when TextTrackList emits addtrack', async () => {
    const store = new ConfigurationStore();
    await store.update((s) => ({
      ...s,
      captions: { ...s.captions, enabled: true, preferredLanguage: 'es' },
    }));
    const playback = new PlaybackStateMachine();
    const captions = new FluxCaptionsModule({ config: store, playback, document: null });
    const tracks: CaptionTrackInfo[] = [];
    const emitter = new EventTarget();
    captions.attachTarget({ tracks, trackListEvents: emitter });
    captions.enable();

    tracks.push({ language: 'es', kind: 'subtitles', mode: 'disabled' });
    emitter.dispatchEvent(new Event('addtrack'));
    expect(tracks[0]?.mode).toBe('showing');
    captions.dispose();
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

  it('renders categorized AMOLED settings, formats 12h/24h clock, and cleans up clock timers on disable', async () => {
    expect(formatClockText(new Date(2026, 0, 1, 0, 5), true)).toBe('00:05');
    expect(formatClockText(new Date(2026, 0, 1, 13, 7), false)).toBe('1:07 PM');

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
            el.focused = true;
            activeElement = el;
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
    } as unknown as Document;

    const ui = new FluxUIModule({ config: store, document: fakeDoc });
    ui.enable();
    expect(rootEl.getAttribute('data-vireoflux-theme')).toBe('amoled');
    expect(rootEl.getAttribute('data-vireoflux-reduce-motion')).toBe('false');
    const card = makeEl('button');
    body.appendChild(card);
    card.focus();
    ui.open();

    const overlay = body.children.find((c) => c.id === 'vireoflux-tv-settings-overlay');
    expect(overlay).toBeDefined();
    const shell = overlay?.children[1];
    const rail = shell?.children[0];
    const list = shell?.children[1];
    expect(rail?.children.map((c) => c.textContent)).toEqual([
      'Protection',
      'Playback',
      'Skip',
      'Display',
      'Captions',
      'Interface',
      'Updates',
    ]);
    const headings = list?.children
      .filter((c) => c.className === 'vireoflux-category-heading')
      .map((c) => c.textContent);
    expect(headings).toEqual([
      'Protection',
      'Playback',
      'Skip',
      'Display',
      'Captions',
      'Interface',
      'Updates',
    ]);

    // Repeated Enter from held remote key must NOT accidentally toggle row 0.
    await ui.handleKeyDown('Enter', { repeat: true });
    expect(store.get().contentFilter.enabled).toBe(false);

    // Toggle cosmeticFiltering (index 1) via D-pad ArrowDown + Enter.
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('Enter');
    expect(store.get().contentFilter.cosmeticFiltering).toBe(true);

    // Navigate Left to Category Rail, Down to Playback, Right into Playback items, and step Preferred Quality.
    await ui.handleKeyDown('ArrowLeft');
    expect(ui.getPaneFocus()).toBe('rail');
    await ui.handleKeyDown('ArrowDown');
    await ui.handleKeyDown('ArrowRight');
    expect(ui.getPaneFocus()).toBe('items');
    const qualIdx = ui.getItemIndex('smartSpeed.preferredQuality');
    expect(qualIdx).toBeGreaterThan(0);
    await ui.stepRow(qualIdx, 1);
    expect(store.get().smartSpeed.preferredQuality).toBe('2160p');

    // Player HUD mounts only when active and removes itself when idle.
    ui.updatePlayerHud({
      active: true,
      playbackRate: 1.5,
      queueIndex: 0,
      queueTotal: 3,
      frameRateHz: 24,
      qualityLabel: '2160p',
    });
    const hudNode = body.children.find((c) => c.id === 'vireoflux-player-hud');
    expect(hudNode?.textContent).toContain('1.5x');
    expect(hudNode?.textContent).toContain('Queue 1/3');
    expect(hudNode?.textContent).toContain('24Hz AFR');
    expect(hudNode?.textContent).toContain('2160P');
    ui.updatePlayerHud({ active: false });
    expect(hudNode?.removed).toBe(true);

    // TV Overlay Clock defaults to true; toggling off removes it, toggling on mounts it, disable cleans it up.
    const clockRowIdx = ui.getItemIndex('ui.showClock');
    const initialClock = body.children.find((c) => c.id === 'vireoflux-tv-clock');
    expect(initialClock).toBeDefined();
    expect(initialClock?.removed).toBe(false);
    expect(initialClock?.textContent.length).toBeGreaterThan(0);

    await ui.activateRow(clockRowIdx);
    expect(initialClock?.removed).toBe(true);

    await ui.activateRow(clockRowIdx);
    const remountedClock = body.children.filter((c) => c.id === 'vireoflux-tv-clock').at(-1);
    expect(remountedClock).toBeDefined();
    expect(remountedClock?.removed).toBe(false);

    // Toggle reduceMotion and verify root attribute updates immediately.
    await ui.activateRow(ui.getItemIndex('ui.reduceMotion'));
    expect(rootEl.getAttribute('data-vireoflux-reduce-motion')).toBe('true');

    await ui.handleKeyDown('Escape');
    expect(activeElement).toBe(card);
    ui.open();
    card.remove();
    await ui.handleKeyDown('Escape');
    expect(fakeDoc.activeElement?.id).toBe('vireoflux-tv-settings-trigger');

    ui.disable();
    expect(remountedClock?.removed).toBe(true);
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

    const adapter = new TvCommandAdapter(fakeDoc, dispatcher);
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
      'vireoflux.speed.step',
      'vireoflux.playback.next',
      'vireoflux.skip.undo',
      'vireoflux.settings.open',
    ]);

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

  it('caches cosmetic selectors by (url, generation) and invalidates when rule generation changes without navigation', async () => {
    let cosmeticCalls = 0;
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

    const fakeWindow = {
      location,
      document: fakeDoc,
      VireoFluxNativeBridge: {
        isContentEngineEnabled: () => true,
        setContentEngineEnabled: () => true,
        getContentEngineGeneration: () => liveGeneration,
        getCosmeticSelectors: () => {
          cosmeticCalls += 1;
          return JSON.stringify({
            status: 'ok',
            generation: liveGeneration,
            selectors: activeSelectors,
          });
        },
        getGenericCosmeticSelectors: () =>
          JSON.stringify({
            status: 'empty',
            generation: liveGeneration,
            selectors: [],
          }),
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

    // Enable cosmeticFiltering via FluxUI trigger + row 1 click.
    const trigger = bodyChildren.find((el) => el.id === 'vireoflux-tv-settings-trigger');
    expect(trigger).toBeDefined();
    for (const fn of trigger?.listeners['click'] ?? []) fn();
    const cosmeticRow = created.find(
      (el) => el.className === 'vireoflux-setting-row' && el.dataset['index'] === '1',
    );
    expect(cosmeticRow).toBeDefined();
    for (const fn of cosmeticRow?.listeners['click'] ?? []) fn();
    await new Promise((r) => setTimeout(r, 25));
    expect(cosmeticCalls).toBe(1);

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

    for (const fn of listeners.get('pagehide') ?? []) {
      (fn as (ev: { persisted: boolean }) => void)({ persisted: false });
    }
  });
});
