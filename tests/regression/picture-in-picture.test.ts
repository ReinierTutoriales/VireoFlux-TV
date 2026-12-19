import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import {
  FluxPictureInPicture,
} from '../../modules/display/flux-picture-in-picture.js';
import { FluxUIModule, actionItem } from '../../modules/interface/flux-ui.js';
import { formatMessage } from '../../modules/interface/flux-strings.js';

interface FakeVideo {
  isConnected: boolean;
  readyState: number;
  disablePictureInPicture: boolean;
  requestPictureInPicture?: () => Promise<unknown>;
}

function fakeDocument(enabled: boolean) {
  const doc = {
    pictureInPictureEnabled: enabled,
    pictureInPictureElement: null as Element | null,
    exitPictureInPicture: vi.fn(async () => {
      doc.pictureInPictureElement = null;
    }),
  };
  return doc;
}

function fakeVideo(doc: ReturnType<typeof fakeDocument>, overrides: Partial<FakeVideo> = {}) {
  const video: FakeVideo = {
    isConnected: true,
    readyState: 4,
    disablePictureInPicture: false,
    requestPictureInPicture: vi.fn(async () => {
      doc.pictureInPictureElement = video as unknown as Element;
    }),
    ...overrides,
  };
  return video;
}

function controller(doc: ReturnType<typeof fakeDocument> | null, video: FakeVideo | null) {
  return new FluxPictureInPicture({
    document: doc as unknown as Document | null,
    getVideo: () => video as unknown as HTMLVideoElement | null,
  });
}

describe('FluxDisplay picture-in-picture', () => {
  it('enters and then leaves picture-in-picture for the active video', async () => {
    const doc = fakeDocument(true);
    const video = fakeVideo(doc);
    const pip = controller(doc, video);

    expect(pip.isSupported()).toBe(true);
    expect(await pip.toggle()).toBe('entered');
    expect(video.requestPictureInPicture).toHaveBeenCalledTimes(1);
    expect(pip.isActive()).toBe(true);

    expect(await pip.toggle()).toBe('exited');
    expect(doc.exitPictureInPicture).toHaveBeenCalledTimes(1);
    expect(pip.isActive()).toBe(false);
  });

  it('reports unsupported devices and videos without calling the API', async () => {
    const off = fakeDocument(false);
    const offVideo = fakeVideo(off);
    expect(await controller(off, offVideo).toggle()).toBe('unsupported');
    expect(offVideo.requestPictureInPicture).not.toHaveBeenCalled();
    expect(await controller(null, null).toggle()).toBe('unsupported');

    const doc = fakeDocument(true);
    const blocked = fakeVideo(doc, { disablePictureInPicture: true });
    expect(await controller(doc, blocked).toggle()).toBe('unsupported');
    expect(blocked.requestPictureInPicture).not.toHaveBeenCalled();

    const noApi = fakeVideo(doc);
    delete noApi.requestPictureInPicture;
    expect(await controller(doc, noApi).toggle()).toBe('unsupported');
  });

  it('requires a connected video with metadata', async () => {
    const doc = fakeDocument(true);
    expect(await controller(doc, null).toggle()).toBe('no-video');
    const loading = fakeVideo(doc, { readyState: 0 });
    expect(await controller(doc, loading).toggle()).toBe('no-video');
    const detached = fakeVideo(doc, { isConnected: false });
    expect(await controller(doc, detached).toggle()).toBe('no-video');
    expect(loading.requestPictureInPicture).not.toHaveBeenCalled();
  });

  it('contains engine rejections and shares one request across rapid presses', async () => {
    const doc = fakeDocument(true);
    const rejecting = fakeVideo(doc, {
      requestPictureInPicture: vi.fn(async () => {
        throw new Error('NotAllowedError');
      }),
    });
    expect(await controller(doc, rejecting).toggle()).toBe('failed');

    const video = fakeVideo(doc);
    const pip = controller(doc, video);
    const [first, second] = await Promise.all([pip.toggle(), pip.toggle()]);
    expect(first).toBe('entered');
    expect(second).toBe('entered');
    expect(video.requestPictureInPicture).toHaveBeenCalledTimes(1);
  });

  it('describes every outcome for the user in English and Spanish', () => {
    for (const result of ['entered', 'exited', 'unsupported', 'no-video', 'failed'] as const) {
      const english = formatMessage('en', `pip.${result}`);
      const spanish = formatMessage('es', `pip.${result}`);
      expect(english.length).toBeGreaterThan(0);
      expect(spanish.length).toBeGreaterThan(0);
      expect(spanish).not.toBe(english);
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
      extraItems: [actionItem('display.test', 'Display', 'Test action', 'Runs a test', run)],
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

  it('inserts extra rows after the last row of their category', () => {
    const config = new ConfigurationStore();
    const ui = new FluxUIModule({
      config,
      document: null,
      extraItems: [actionItem('display.test', 'Display', 'Test action', 'Runs a test', async () => null)],
    });
    const index = ui.getItemIndex('display.test');
    expect(ui.getItemIndex('display.autoFrameRate')).toBeGreaterThanOrEqual(0);
    expect(ui.getItemIndex('display.dimAfterMinutes')).toBe(index - 1);
  });

  it('exposes picture-in-picture as a menu action', async () => {
    const runtime = new VireoFluxRuntime({ document: null });
    expect(runtime.ui.getItemIndex('display.pictureInPicture')).toBeGreaterThanOrEqual(0);
    await runtime.start();
    const toast = vi.spyOn(runtime.ui, 'showActionToast');
    await runtime.ui.activateRow(runtime.ui.getItemIndex('display.pictureInPicture'));
    expect(toast).toHaveBeenCalledWith(runtime.ui.text('pip.unsupported'), expect.any(Number));
    await runtime.dispose();
  });
});
