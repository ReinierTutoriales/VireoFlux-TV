import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { readStartupCapabilities } from '../../core/runtime/tv-document.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import {
  FluxPictureInPicture,
  type EnterPictureInPicture,
} from '../../modules/display/flux-picture-in-picture.js';
import { FluxUIModule, actionItem } from '../../modules/interface/flux-ui.js';
import { formatMessage } from '../../modules/interface/flux-strings.js';

// Regression (owner report, 2026-12-24): picture-in-picture did nothing useful even when it was on.
// It used the web API, whose window shows only videos decoded to a texture; the TV client's videos
// play on the hardware video surface. The app now asks Android to shrink the app itself.
const video = (overrides: Partial<HTMLVideoElement> = {}): HTMLVideoElement =>
  ({ isConnected: true, readyState: 4, videoWidth: 1920, videoHeight: 1080, ...overrides }) as HTMLVideoElement;

const controller = (current: HTMLVideoElement | null, enter?: EnterPictureInPicture): FluxPictureInPicture =>
  new FluxPictureInPicture({ getVideo: () => current, enter });

describe('FluxDisplay picture-in-picture', () => {
  it('asks Android for a window with the shape of the video and never the web API', async () => {
    const enter = vi.fn(async () => true);
    const requestPictureInPicture = vi.fn();
    const pip = controller(video({ requestPictureInPicture }), enter);
    expect(pip.isSupported()).toBe(true);
    expect(await pip.enter()).toBe('entered');
    expect(enter).toHaveBeenCalledWith(1920, 1080);
    expect(requestPictureInPicture).not.toHaveBeenCalled();
  });

  it('is unsupported when Android reports no picture-in-picture', async () => {
    const pip = controller(video());
    expect(pip.isSupported()).toBe(false);
    expect(await pip.enter()).toBe('unsupported');
    expect(readStartupCapabilities({ getDeviceCapabilitiesJson: () => '{"pictureInPicture":true}' }).pictureInPicture).toBe(true);
    expect(readStartupCapabilities({ getDeviceCapabilitiesJson: () => '{"pictureInPicture":"yes"}' }).pictureInPicture).toBeUndefined();
  });

  it('requires a connected video with metadata', async () => {
    const enter = vi.fn(async () => true);
    for (const current of [null, video({ readyState: 0 }), video({ isConnected: false })]) {
      expect(await controller(current, enter).enter()).toBe('no-video');
    }
    expect(enter).not.toHaveBeenCalled();
  });

  it('reports a refusal and shares one request across rapid presses', async () => {
    expect(await controller(video(), async () => false).enter()).toBe('failed');
    expect(await controller(video(), async () => { throw new Error('bridge gone'); }).enter()).toBe('failed');
    const enter = vi.fn(async () => true);
    const pip = controller(video(), enter);
    expect(await Promise.all([pip.enter(), pip.enter()])).toEqual(['entered', 'entered']);
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('describes every problem for the user in English and Spanish', () => {
    for (const result of ['unsupported', 'no-video', 'failed'] as const) {
      expect(formatMessage('es', `pip.${result}`)).not.toBe(formatMessage('en', `pip.${result}`));
    }
  });
});

describe('FluxUI action rows', () => {
  it('closes the overlay, runs the action once and keeps settings untouched', async () => {
    const config = new ConfigurationStore();
    await config.load();
    const before = config.get();
    const run = vi.fn(async () => 'done');
    const ui = new FluxUIModule({
      config,
      document: null,
      extraItems: [actionItem('display.test', 'Video', 'Test action', 'Runs a test', run)],
    });
    ui.enable();
    ui.open();
    const index = ui.getItemIndex('display.test');
    expect(index).toBeGreaterThan(0);

    expect(await ui.activateRow(index)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(ui.isOpen()).toBe(false);
    expect(config.get()).toEqual(before);
    ui.dispose();
  });

  it('places a row the menu layout does not list at the end of its page', () => {
    const config = new ConfigurationStore();
    const ui = new FluxUIModule({
      config,
      document: null,
      extraItems: [actionItem('display.test', 'Video', 'Test action', 'Runs a test', async () => null)],
    });
    const rows = ui.pageRows('Video');
    expect(rows[0]).toBe('smartSpeed.preferredQuality');
    expect(rows.at(-1)).toBe('display.test');
  });

  it('offers picture-in-picture only when this TV has it', async () => {
    const without = new VireoPlayRuntime({ document: null });
    await without.start();
    // The row stays visible and gives the reason in place of its description.
    expect(await without.ui.runActionById('display.pictureInPicture')).toBe(false);
    await without.dispose();

    const enterPictureInPicture = vi.fn(async () => false);
    const runtime = new VireoPlayRuntime({ document: null, enterPictureInPicture });
    await runtime.start();
    vi.spyOn(runtime.player, 'getActiveVideo').mockReturnValue(video());
    const toast = vi.spyOn(runtime.ui, 'showActionToast');
    expect(await runtime.ui.runActionById('display.pictureInPicture')).toBe(true);
    expect(toast).toHaveBeenCalledWith(runtime.ui.text('pip.failed'), expect.any(Number));

    // Nothing is written over the small window when it works.
    toast.mockClear();
    enterPictureInPicture.mockResolvedValue(true);
    await runtime.ui.runActionById('display.pictureInPicture');
    expect(toast).not.toHaveBeenCalled();
    await runtime.dispose();
  });
});
