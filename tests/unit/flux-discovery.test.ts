import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';
import * as discoveryModule from '../../modules/interface/flux-discovery.js';
import { FluxDiscovery } from '../../modules/interface/flux-discovery.js';

const cards = ['a', 'a', 'b', 'c', 'd', 'e', 'f'].map((channel, i) => ({
  videoId: String(i).repeat(11), channel,
}));

describe('FluxDiscovery', () => {
  it('does not replace a queue or enqueue after refusal and advances an accepted mix on ended', async () => {
    const scan = vi.spyOn(discoveryModule, 'discoveryCards').mockReturnValue(cards);
    const open = vi.fn(() => true).mockReturnValueOnce(false);
    const runtime = new VireoFluxRuntime({ document: {} as Document, onOpenQueuedVideo: open });
    try {
      await runtime.start();
      const mix = () => runtime.ui.activateRow(runtime.ui.getItemIndex('discover.mix'));
      await mix();
      expect(scan).not.toHaveBeenCalled();
      await runtime.ui.activateRow(runtime.ui.getItemIndex('ui.discoveryEnabled'));
      await mix();
      expect(runtime.queue.getItems()).toHaveLength(0);
      await mix();
      expect(runtime.queue.getItems()).toHaveLength(4);
      await mix();
      expect(open).toHaveBeenCalledTimes(2);
      const { snapshot } = runtime.playback.startSession({ videoId: '00000000000' });
      runtime.playback.updateSession({ sessionId: snapshot.sessionId, phase: 'ended' });
      expect(open).toHaveBeenLastCalledWith({ videoId: '22222222222' });
    } finally {
      scan.mockRestore();
      await runtime.dispose();
    }
  });

  it('drops an abandoned mix while keeping manually queued videos', async () => {
    const scan = vi.spyOn(discoveryModule, 'discoveryCards').mockReturnValue(cards);
    const open = vi.fn(() => true);
    const runtime = new VireoFluxRuntime({ document: {} as Document, onOpenQueuedVideo: open });
    try {
      await runtime.start();
      await runtime.ui.activateRow(runtime.ui.getItemIndex('ui.discoveryEnabled'));
      await runtime.ui.activateRow(runtime.ui.getItemIndex('discover.mix'));
      runtime.playback.startSession({ videoId: '00000000000' });
      runtime.queue.add({ videoId: 'manualqueue' });
      const { snapshot } = runtime.playback.startSession({ videoId: 'manualvideo' });
      expect(runtime.queue.getItems()).toEqual([{ videoId: 'manualqueue' }]);
      runtime.playback.updateSession({ sessionId: snapshot.sessionId, phase: 'ended' });
      expect(open.mock.calls).toEqual([[{ videoId: '00000000000' }], [{ videoId: 'manualqueue' }]]);
    } finally {
      scan.mockRestore();
      await runtime.dispose();
    }
  });

  it('keeps distinct channels first and excludes current, queued, duplicate and invalid IDs', () => {
    const discovery = new FluxDiscovery(new InMemoryStorageAdapter());
    const items = [...cards, ...cards, { videoId: 'bad', channel: 'x' }];
    expect(discovery.select(items, ['22222222222', '33333333333'], 7)).toEqual([
      '00000000000', '44444444444', '55555555555', '66666666666', '11111111111',
    ]);
    expect(discovery.select(items, [], 7)).toHaveLength(5);
  });

  it('ignores damaged data and separates unseen, expired and cooling titles', async () => {
    const now = Date.now();
    const discovery = new FluxDiscovery({
      read: async () => JSON.stringify([null, ['00000000000', now - 2 * 86400000], ['11111111111', now]]),
      writeAtomic: async () => undefined,
    });
    await discovery.load();
    expect(discovery.select(cards.slice(0, 3), [], 1)).toEqual(['22222222222', '00000000000']);
    expect(discovery.select(cards.slice(0, 2), [], 7)).toEqual([]);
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
      return discovery.select(cards.slice(0, 3), [], 30);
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
});
