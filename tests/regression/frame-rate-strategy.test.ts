import { describe, expect, it, vi } from 'vitest';
import {
  ConfigurationStore,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  InMemoryStorageAdapter,
} from '../../core/configuration/configuration-store.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { FluxBridgeClient, type FrameRateHintResult, type NativeCapabilities } from '../../core/security/flux-bridge.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';

// Regression (device audit, onn 4K and onn 4K Pro, Android 14, 2026-12-09): with a 24 fps video the
// HUD showed 24 fps but the HDMI mode stayed at 60 Hz. The request was always seamless-only (the
// default), and 60 to 24 Hz over HDMI is not seamless. Android's frame rate guide recommends
// CHANGE_FRAME_RATE_ALWAYS for long videos, and the switch also needs the TV's "match content
// frame rate" setting at Always, which the viewer is now told about.
const TRUSTED_CTX = { origin: 'https://www.youtube.com', isTopFrame: true, documentVisibilityState: 'visible' as const };

async function setup(
  caps: Partial<NativeCapabilities> = {},
  seamlessOnly = false,
  hintResult: FrameRateHintResult = true,
  /** When given, native answers each hint only when the test calls the stored answer. */
  answers?: Array<() => void>,
) {
  const store = new ConfigurationStore();
  await store.update((s) => ({ ...s, display: { ...s.display, enabled: true, autoFrameRate: true, seamlessOnly } }));
  const playback = new PlaybackStateMachine();
  playback.startSession({ videoId: 'video_fps_strategy', durationSec: 734 });
  const hints: Array<{ fps: number; seamlessOnly: boolean }> = [];
  const blocked: number[] = [];
  const notSeamless: number[] = [];
  const noMode: number[] = [];
  const display = new FluxDisplayModule({
    config: store,
    playback,
    bridge: new FluxBridgeClient({
      transport: {
        invoke: (op, payloadJson) => {
          if (op === 'capabilities.query') {
            return { platform: 'android-tv', supportsFrameRateHint: true, ...caps };
          }
          if (op === 'display.setFrameRateHint') {
            hints.push(JSON.parse(payloadJson) as { fps: number; seamlessOnly: boolean });
            if (answers) return new Promise((resolve) => answers.push(() => resolve(hintResult)));
            return hintResult;
          }
          return true;
        },
      },
    }),
    getContext: () => TRUSTED_CTX,
    onSwitchBlocked: (fps) => blocked.push(fps),
    onSeamlessUnavailable: (fps) => notSeamless.push(fps),
    onRateUnavailable: (fps) => noMode.push(fps),
  });
  display.enable();
  return { display, hints, blocked, notSeamless, noMode, store, playback };
}

const media = (duration: number) => ({
  paused: true,
  duration,
  pause: () => undefined,
  play: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
});

describe('FluxDisplay switch strategy', () => {
  it('lets videos of any length switch when the viewer allows switches that blank the screen', async () => {
    // Device run P3 (2026-12-15): a 4:38 25 fps video kept the 60 Hz mode and juddered on
    // 2,440 of 2,980 frames because short videos were forced to seamless-only switches.
    const long = await setup({ matchContentFrameRate: 'always' });
    expect(await long.display.applyVideoFrameRate(24, media(7200))).toBe(true);
    expect(long.blocked).toEqual([]);

    const short = await setup({ matchContentFrameRate: 'always' });
    expect(await short.display.applyVideoFrameRate(25, media(278))).toBe(true);
    // Unknown or live duration follows the same choice.
    expect(await short.display.applyVideoFrameRate(24, media(Number.NaN))).toBe(true);
    expect([...long.hints, ...short.hints].map((h) => h.seamlessOnly)).toEqual([false, false, false]);
  });

  it('sends the hint and omits the hold when native reports the current mode matches', async () => {
    const { display, hints, store } = await setup(
      { matchContentFrameRate: 'always', supportedRefreshRates: [24, 60] },
      false,
      'already-matched',
    );
    await store.update((s) => ({ ...s, display: { ...s.display, switchHoldMs: 1000 } }));
    const playing = { ...media(7200), paused: false, pause: vi.fn() };
    expect(await display.applyVideoFrameRate(60, playing)).toBe(true);
    expect(playing.pause).not.toHaveBeenCalled();
    expect(hints).toEqual([{ fps: 60, seamlessOnly: false }]);
    display.dispose();
  });

  it('tells the viewer once when a seamless-only request cannot change the display', async () => {
    // Owner audit of 0.1.13 (TV B, 2026-12-16): with "Seamless switches only" on, 25 fps videos were
    // accepted by Android but stayed at 60 Hz (82 % and 70 % judder) and nothing said why.
    const { display, notSeamless, playback } = await setup({ matchContentFrameRate: 'always' }, true, 'not-seamless');
    expect(await display.applyVideoFrameRate(25, media(7200))).toBe(true);
    playback.startSession({ videoId: 'video_fps_second', durationSec: 600 });
    expect(await display.applyVideoFrameRate(25, media(600))).toBe(true);
    expect(notSeamless).toEqual([25]);
    display.dispose();
  });

  it('stays quiet when the seamless-only request fits the display', async () => {
    const { display, notSeamless, blocked } = await setup({ matchContentFrameRate: 'always' }, true, true);
    expect(await display.applyVideoFrameRate(30, media(7200))).toBe(true);
    expect(notSeamless).toEqual([]);
    expect(blocked).toEqual([]);
    display.dispose();
  });

  it('sends the active request again when the viewer changes the switch type', async () => {
    // Audit 2026-12-16 (H03): the request kept the switch type it was sent with until the next video.
    const { display, hints, store } = await setup({ matchContentFrameRate: 'always' });
    await display.applyVideoFrameRate(24, media(7200));
    await store.update((s) => ({ ...s, display: { ...s.display, seamlessOnly: true } }));
    await vi.waitFor(() => expect(hints).toEqual([
      { fps: 24, seamlessOnly: false },
      { fps: 24, seamlessOnly: true },
    ]));
    display.dispose();
  });

  describe('switch type changed while native has not answered yet', () => {
    // Audit of PR 192 (F02): the first request was waiting for its answer, so no answered request
    // existed yet and the change was not sent; the late answer then kept the earlier type.
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const seamless = (store: ConfigurationStore, value: boolean) =>
      store.update((s) => ({ ...s, display: { ...s.display, seamlessOnly: value } }));

    it('sends the new type and keeps it when the earlier answer arrives', async () => {
      const answers: Array<() => void> = [];
      const { display, hints, store } = await setup({ matchContentFrameRate: 'always' }, false, true, answers);
      const first = display.applyVideoFrameRate(24, media(7200));
      await vi.waitFor(() => expect(hints).toHaveLength(1));
      await seamless(store, true);
      await vi.waitFor(() => expect(hints.map((h) => h.seamlessOnly)).toEqual([false, true]));
      answers.forEach((answer) => answer());
      expect(await first).toBe(false);
      await settle();
      // The answered request is the seamless one: the same video asks nothing new.
      expect(await display.applyVideoFrameRate(24, media(7200))).toBe(true);
      expect(hints).toHaveLength(2);
      display.dispose();
    });

    it('follows two changes in a row and ignores answers that arrive out of order', async () => {
      const answers: Array<() => void> = [];
      const { display, hints, store } = await setup({ matchContentFrameRate: 'always' }, false, true, answers);
      void display.applyVideoFrameRate(24, media(7200));
      await vi.waitFor(() => expect(hints).toHaveLength(1));
      await seamless(store, true);
      await seamless(store, false);
      await vi.waitFor(() => expect(hints.map((h) => h.seamlessOnly)).toEqual([false, true, false]));
      [...answers].reverse().forEach((answer) => answer());
      await settle();
      await settle();
      expect(display.getRequestedFps()).toBe(24);
      expect(await display.applyVideoFrameRate(24, media(7200))).toBe(true);
      expect(hints).toHaveLength(3);
      display.dispose();
    });

    it('sends nothing for a video whose playback has ended', async () => {
      const answers: Array<() => void> = [];
      const { display, hints, store, playback } = await setup({ matchContentFrameRate: 'always' }, false, true, answers);
      void display.applyVideoFrameRate(24, media(7200));
      await vi.waitFor(() => expect(hints).toHaveLength(1));
      playback.resetToIdle();
      await seamless(store, true);
      answers.forEach((answer) => answer());
      await settle();
      expect(hints).toHaveLength(1);
      display.dispose();
    });
  });

  it('sends the switch type chosen while the capabilities were read', async () => {
    const { display, hints, store } = await setup({ matchContentFrameRate: 'always' });
    const pending = display.applyVideoFrameRate(24, media(7200));
    await store.update((s) => ({ ...s, display: { ...s.display, seamlessOnly: true } }));
    await pending;
    await vi.waitFor(() => expect(hints.at(-1)).toEqual({ fps: 24, seamlessOnly: true }));
    expect(hints.every((h) => h.seamlessOnly)).toBe(true);
    display.dispose();
  });

  it('keeps the viewer choice of seamless switches only', async () => {
    const { display, hints } = await setup({}, true);
    await display.applyVideoFrameRate(24, media(7200));
    expect(hints.map((h) => h.seamlessOnly)).toEqual([true]);
  });

  it('switches with the TV setting as it comes from the factory, and holds the video', async () => {
    // Android ignores a frame rate that needs a blank unless the setting is "Always". Both of the
    // owner's TVs have no seamless rates and the setting unchanged, so the option never acted.
    // Native now asks for the display mode there (patch 0022) and answers 'mode-switch'.
    const { display, blocked, noMode, store } = await setup(
      { matchContentFrameRate: 'seamless', supportedRefreshRates: [24, 60] }, false, 'mode-switch');
    await store.update((s) => ({ ...s, display: { ...s.display, switchHoldMs: 1000 } }));
    const playing = { ...media(7200), paused: false, pause: vi.fn() };
    expect(await display.applyVideoFrameRate(24, playing)).toBe(true);
    expect(playing.pause).toHaveBeenCalledOnce();
    expect([blocked, noMode]).toEqual([[], []]);
    display.dispose();
  });

  it('tells the viewer once when the TV has no rate for the video', async () => {
    const { display, blocked, noMode } = await setup({ matchContentFrameRate: 'always' }, false, 'no-mode');
    await display.applyVideoFrameRate(24, media(7200));
    await display.applyVideoFrameRate(25, media(7200));
    expect(noMode).toEqual([24]);
    expect(blocked).toEqual([]);
    display.dispose();
  });

  it('tells the viewer once when the TV setting keeps the switch from happening', async () => {
    const { display, blocked } = await setup({ matchContentFrameRate: 'never' });
    await display.applyVideoFrameRate(24, media(7200));
    await display.applyVideoFrameRate(23.976, media(7200));
    expect(blocked).toEqual([24]);
  });

  it('resets a stored seamless-only choice once, on migration to schema 6', async () => {
    expect(new ConfigurationStore().get().display.seamlessOnly).toBe(false);
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic('vireoplay.settings', JSON.stringify({ schemaVersion: 5, display: { seamlessOnly: true } }));
    expect((await new ConfigurationStore(storage).load()).display.seamlessOnly).toBe(false);
    storage.writeAtomic(
      'vireoplay.settings',
      JSON.stringify({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION, display: { seamlessOnly: true } }),
    );
    expect((await new ConfigurationStore(storage).load()).display.seamlessOnly).toBe(true);
  });
});
