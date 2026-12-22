import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import * as discoveryModule from '../../modules/interface/flux-discovery.js';
import { FluxDiscovery } from '../../modules/interface/flux-discovery.js';

const cards = ['a', 'a', 'b', 'c', 'd', 'e', 'f'].map((channel, i) => ({
  videoId: String(i).repeat(11), channel,
}));

describe('FluxDiscovery', () => {
  const withRuntime = async (body: (runtime: VireoFluxRuntime, open: ReturnType<typeof vi.fn>) => void | Promise<void>) => {
    const scan = vi.spyOn(discoveryModule, 'discoveryCards').mockReturnValue(cards);
    const open = vi.fn(() => true);
    const runtime = new VireoFluxRuntime({ document: {} as Document, onOpenQueuedVideo: open });
    try {
      await runtime.start();
      runtime.captureDiscoveryPool();
      await body(runtime, open);
    } finally {
      scan.mockRestore();
      await runtime.dispose();
    }
  };
  const autoplay = (runtime: VireoFluxRuntime, from: string, to: string) => {
    runtime.noteAutoplayEnd(from);
    runtime.playback.startSession({ videoId: to });
  };

  it('replaces an autoplay repeat with a fresh card from another channel and keeps fresh autoplay', async () => {
    await withRuntime((runtime, open) => {
      runtime.playback.startSession({ videoId: '00000000000' });
      autoplay(runtime, '00000000000', '22222222222');
      expect(open).not.toHaveBeenCalled();
      autoplay(runtime, '22222222222', '00000000000');
      // 0 and 2 were played; 1 shares channel a with 0, so the first other channel wins.
      expect(open).toHaveBeenCalledExactlyOnceWith({ videoId: '33333333333' });
      // The replacement itself is never replaced, so there is no loop.
      runtime.playback.startSession({ videoId: '33333333333' });
      expect(open).toHaveBeenCalledOnce();
    });
  });

  it('leaves user choices, pending queues, late sessions and the disabled setting alone', async () => {
    await withRuntime((runtime, open) => {
      runtime.playback.startSession({ videoId: '00000000000' });
      runtime.playback.startSession({ videoId: '11111111111' });
      runtime.noteAutoplayEnd('11111111111');
      runtime.noteDiscoveryInput();
      runtime.playback.startSession({ videoId: '00000000000' });
      runtime.queue.add({ videoId: 'queuedvideo' });
      autoplay(runtime, '00000000000', '11111111111');
      expect(runtime.queue.getItems()).toHaveLength(1);
      runtime.queue.dispose();
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      runtime.noteAutoplayEnd('11111111111');
      clock.mockReturnValue(now + 60_001);
      runtime.playback.startSession({ videoId: '00000000000' });
      clock.mockRestore();
      expect(open).not.toHaveBeenCalled();
    });
    await withRuntime(async (runtime, open) => {
      await runtime.ui.activateRow(runtime.ui.getItemIndex('ui.freshAutoplay'));
      runtime.playback.startSession({ videoId: '00000000000' });
      autoplay(runtime, '00000000000', '11111111111');
      autoplay(runtime, '11111111111', '00000000000');
      expect(open).not.toHaveBeenCalled();
    });
  });

  it('excludes played, duplicate and invalid IDs and falls back to the kept pool', () => {
    const discovery = new FluxDiscovery(new InMemoryStorageAdapter());
    const items = [...cards, ...cards, { videoId: 'bad', channel: 'x' }];
    expect(discovery.pick(items, ['00000000000'], 7, false)).toBe('11111111111');
    discovery.notePlay('11111111111');
    expect(discovery.pick(items, ['00000000000'], 7, false)).toBe('22222222222');
    expect(discovery.pick([], [], 7, false)).toBeNull();
    discovery.capturePool(cards.slice(5));
    expect(discovery.pick([], [], 7, false)).toBe('55555555555');
  });

  it('ignores damaged data and separates unseen, expired and cooling titles', async () => {
    const now = Date.now();
    const discovery = new FluxDiscovery({
      read: async () => JSON.stringify([null, ['00000000000', now - 2 * 86400000], ['11111111111', now]]),
      writeAtomic: async () => undefined,
    });
    await discovery.load();
    expect(discovery.pick(cards.slice(0, 3), [], 1, true)).toBe('22222222222');
    expect(discovery.pick(cards.slice(0, 2), [], 1, true)).toBe('00000000000');
    expect(discovery.pick(cards.slice(0, 2), [], 7, true)).toBeNull();
    // Without local history only this session's plays count.
    expect(discovery.pick(cards.slice(0, 2), [], 7, false)).toBe('00000000000');
  });

  it('requires opt-in, ignores seeks and persists settings and plays separately until cleared', async () => {
    const storage = new InMemoryStorageAdapter();
    const runtime = new VireoFluxRuntime({ storage });
    await runtime.start();
    const play = (videoId: string, seconds: number) => {
      runtime.playback.startSession({ videoId });
      const { sessionId } = runtime.playback.getSnapshot();
      runtime.playback.updateSession({ sessionId, phase: 'playing' });
      for (let i = 0; i <= seconds; i++) {
        runtime.playback.updateSession({ sessionId, currentTimeSec: 120 + i });
      }
    };
    play('00000000000', 31);
    await runtime.ui.activateRow(runtime.ui.getItemIndex('ui.discoveryEnabled'));
    expect(await runtime.ui.applyChoice('ui.discoveryDays', '30 d')).toBe(true);
    play('11111111111', 29);
    play('22222222222', 30);
    await runtime.dispose();
    const restore = async () => {
      const discovery = new FluxDiscovery(storage);
      await discovery.load();
      return cards.slice(0, 3).filter(({ videoId }) => !discovery.isRepeat(videoId, 30, true)).map(({ videoId }) => videoId);
    };
    expect(await restore()).toEqual(['00000000000', '11111111111']);
    const next = new VireoFluxRuntime({ storage });
    await next.start();
    expect(next.config.get().ui).toMatchObject({ discoveryEnabled: true, discoveryDays: 30 });
    await next.ui.activateRow(next.ui.getItemIndex('ui.discoveryEnabled'));
    await next.ui.activateRow(next.ui.getItemIndex('discover.clear'));
    expect(await restore()).toHaveLength(3);
    await next.dispose();
  });
  it('records no local history while Fresh autoplay, its only reader, is off', async () => {
    const storage = new InMemoryStorageAdapter();
    const runtime = new VireoFluxRuntime({ storage });
    await runtime.start();
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, freshAutoplay: false, discoveryEnabled: true } }));
    runtime.playback.startSession({ videoId: '00000000000' });
    const { sessionId } = runtime.playback.getSnapshot();
    runtime.playback.updateSession({ sessionId, phase: 'playing' });
    for (let i = 0; i <= 31; i++) runtime.playback.updateSession({ sessionId, currentTimeSec: 120 + i });
    await runtime.dispose();
    const discovery = new FluxDiscovery(storage);
    await discovery.load();
    expect(discovery.isRepeat('00000000000', 30, true)).toBe(false);
  });
});
