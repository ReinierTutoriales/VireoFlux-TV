import { describe, expect, it } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';
import { FluxShareOverlay } from '../../modules/interface/flux-share.js';
import { FluxCaptionsModule, type CaptionTrackInfo } from '../../modules/playback/flux-captions.js';

const TRUSTED_CTX = { origin: 'https://www.youtube.com', isTopFrame: true, documentVisibilityState: 'visible' as const };

describe('Frame rate measurement', () => {
  it('is wanted only while frame rate matching is on', async () => {
    const store = new ConfigurationStore();
    const display = new FluxDisplayModule({
      config: store,
      playback: new PlaybackStateMachine(),
      bridge: new FluxBridgeClient({ transport: { invoke: () => true } }),
      getContext: () => TRUSTED_CTX,
    });
    display.enable();
    await store.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: false } }));
    expect(display.wantsVideoFrameRate()).toBe(false);
    expect(await display.applyVideoFrameRate(24)).toBe(false);
    await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: true } }));
    expect(display.wantsVideoFrameRate()).toBe(true);
    display.disable();
    expect(display.wantsVideoFrameRate()).toBe(false);
    display.dispose();
  });
});

describe('Frame rate request', () => {
  it('is not sent when matching is turned off, the video changes or playback stops during the capability query', async () => {
    for (const change of ['setting', 'video', 'idle'] as const) {
      const store = new ConfigurationStore();
      await store.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: true } }));
      const playback = new PlaybackStateMachine();
      playback.startSession({ videoId: 'video_fps_01', durationSec: 120 });
      let answerCapabilities: (value: unknown) => void = () => undefined;
      const hints: string[] = [];
      const display = new FluxDisplayModule({
        config: store,
        playback,
        bridge: new FluxBridgeClient({
          transport: {
            invoke: (op) => {
              if (op === 'capabilities.query') {
                return new Promise((resolve) => {
                  answerCapabilities = resolve;
                });
              }
              if (op === 'display.setFrameRateHint') hints.push(op);
              return true;
            },
          },
        }),
        getContext: () => TRUSTED_CTX,
      });
      display.enable();

      const request = display.applyVideoFrameRate(24);
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (change === 'setting') {
        await store.update((s) => ({ ...s, display: { ...s.display, autoFrameRate: false } }));
      } else if (change === 'video') {
        playback.startSession({ videoId: 'video_fps_02', durationSec: 120 });
      } else {
        playback.resetToIdle();
      }
      answerCapabilities({ platform: 'android-tv', supportsFrameRateHint: true, supportsSeamlessFrameRate: true });

      expect(await request).toBe(false);
      expect(hints).toEqual([]);
      display.dispose();
    }
  });
});

describe('Caption target', () => {
  it('applies the preferred language to a track added after the target was attached', async () => {
    const store = new ConfigurationStore();
    await store.update((s) => ({ ...s, captions: { ...s.captions, enabled: true, preferredLanguage: 'es' } }));
    const captions = new FluxCaptionsModule({ config: store, playback: new PlaybackStateMachine(), document: null });
    captions.enable();
    const list: CaptionTrackInfo[] = [{ language: 'en', kind: 'subtitles', mode: 'showing' }];
    const events = new EventTarget();
    captions.attachTarget({
      get tracks() {
        return [...list];
      },
      trackListEvents: events,
    });
    expect(list[0]?.mode).toBe('disabled'); // English is not the preferred language.

    const spanish: CaptionTrackInfo = { language: 'es', kind: 'subtitles', mode: 'disabled' };
    list.push(spanish);
    events.dispatchEvent(new Event('addtrack'));

    expect(spanish.mode).toBe('showing');
    captions.dispose();
  });
});

describe('FluxShare focus', () => {
  it('moves focus to the dialog and returns it when a key closes it', () => {
    const view = new EventTarget();
    const doc = {
      defaultView: view,
      activeElement: null as unknown,
      body: { appendChild: () => undefined },
      createElement: (tag: string) => {
        const element = {
          tagName: tag,
          id: '',
          tabIndex: 0,
          textContent: '',
          isConnected: true,
          ownerDocument: undefined as unknown,
          attrs: {} as Record<string, string>,
          setAttribute(name: string, value: string) {
            this.attrs[name] = value;
          },
          append: () => undefined,
          remove() {
            this.isConnected = false;
          },
          focus() {
            doc.activeElement = element;
          },
          getContext: () => ({ fillRect: () => undefined, fillStyle: '' }),
        };
        element.ownerDocument = doc;
        return element;
      },
    };
    const previous = doc.createElement('button');
    doc.activeElement = previous;
    const share = new FluxShareOverlay(doc as unknown as Document);

    expect(share.show('dQw4w9WgXcQ', 'Scan to watch')).toBe(true);
    const dialog = doc.activeElement as { attrs: Record<string, string>; tabIndex: number };
    expect(dialog).not.toBe(previous);
    expect(dialog.attrs['role']).toBe('dialog');
    expect(dialog.attrs['aria-modal']).toBe('true');
    expect(dialog.tabIndex).toBe(-1);

    view.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
    expect(doc.activeElement).toBe(previous);
    share.dispose();
  });
});

describe('Frame rate matching turned on with Display', () => {
  it('is accepted once the runtime has enabled the Display module', async () => {
    // Regression: turning Display on probed before its module was enabled, so nothing was measured
    // until the next playing event.
    const { VireoFluxRuntime } = await import('../../core/runtime/vireoflux-runtime.js');
    const rt = new VireoFluxRuntime({ bridgeTransport: { invoke: () => true } });
    await rt.start();
    try {
      const seen: boolean[] = [];
      let settled: Promise<void> = Promise.resolve();
      rt.config.onChange(() => {
        seen.push(rt.display.wantsVideoFrameRate());
        settled = rt.whenModulesSettled().then(() => {
          seen.push(rt.display.wantsVideoFrameRate());
        });
      });
      await rt.config.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: true } }));
      await settled;
      expect(seen).toEqual([false, true]);
    } finally {
      await rt.dispose();
    }
  });
});
