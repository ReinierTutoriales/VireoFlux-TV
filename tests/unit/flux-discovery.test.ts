import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import * as sequenceModule from '../../core/runtime/channel-sequence.js';
import { FluxDiscovery } from '../../modules/interface/flux-discovery.js';

const ids = Array.from({ length: 7 }, (_, i) => String(i).repeat(11));

describe('FluxDiscovery', () => {
  const withRuntime = async (body: (runtime: VireoPlayRuntime, open: ReturnType<typeof vi.fn>) => void | Promise<void>, suggested = ids) => {
    const read = vi.spyOn(sequenceModule, 'suggestedVideos').mockReturnValue(suggested.map((videoId) => ({ videoId })));
    const open = vi.fn(() => true);
    const runtime = new VireoPlayRuntime({ document: {} as Document, onOpenQueuedVideo: open });
    try {
      await runtime.start();
      await body(runtime, open);
    } finally {
      read.mockRestore();
      await runtime.dispose();
    }
  };
  const autoplay = (runtime: VireoPlayRuntime, from: string, to: string) => {
    runtime.noteAutoplayEnd(from);
    runtime.playback.startSession({ videoId: to });
  };

  it('replaces an autoplay repeat with the first unplayed suggestion and keeps fresh autoplay', async () => {
    await withRuntime((runtime, open) => {
      runtime.playback.startSession({ videoId: '00000000000' });
      autoplay(runtime, '00000000000', '22222222222');
      expect(open).not.toHaveBeenCalled();
      autoplay(runtime, '22222222222', '00000000000');
      expect(open).toHaveBeenCalledExactlyOnceWith({ videoId: '11111111111' });
      // The replacement itself is never replaced, so there is no loop.
      runtime.playback.startSession({ videoId: '11111111111' });
      expect(open).toHaveBeenCalledOnce();
    });
  });

  it("keeps the client's repeat when it suggested nothing else", async () => {
    await withRuntime((runtime, open) => {
      runtime.playback.startSession({ videoId: '00000000000' });
      runtime.playback.startSession({ videoId: '11111111111' });
      autoplay(runtime, '11111111111', '00000000000');
      expect(open).not.toHaveBeenCalled();
    }, []);
  });

  it('leaves user choices, pending queues, and late sessions alone', async () => {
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
  });

  it('excludes played, named and invalid IDs', () => {
    const discovery = new FluxDiscovery(new InMemoryStorageAdapter());
    expect(discovery.pick(['bad', ...ids], ['00000000000'])).toBe('11111111111');
    discovery.notePlay('11111111111');
    expect(discovery.pick(ids, ['00000000000'])).toBe('22222222222');
    expect(discovery.pick([], [])).toBeNull();
  });

  it('ignores damaged data and separates unseen, expired and cooling titles', async () => {
    const now = Date.now();
    const discovery = new FluxDiscovery({
      read: async () => JSON.stringify([null, ['00000000000', now - 8 * 86400000], ['11111111111', now]]),
      writeAtomic: async () => undefined,
    });
    await discovery.load();
    // One played more than a week ago can return; one played today is a repeat.
    expect(discovery.pick(ids.slice(0, 3), [])).toBe('00000000000');
    expect(discovery.pick(ids.slice(1, 3), [])).toBe('22222222222');
    expect(discovery.pick(ids.slice(1, 2), [])).toBeNull();
  });

  it('records plays after 30 seconds without a setting, ignores seeks and keeps them until cleared', async () => {
    const storage = new InMemoryStorageAdapter();
    const runtime = new VireoPlayRuntime({ storage });
    await runtime.start();
    const play = (videoId: string, seconds: number) => {
      runtime.playback.startSession({ videoId });
      const { sessionId } = runtime.playback.getSnapshot();
      runtime.playback.updateSession({ sessionId, phase: 'playing' });
      for (let i = 0; i <= seconds; i++) {
        runtime.playback.updateSession({ sessionId, currentTimeSec: 120 + i });
      }
    };
    play('00000000000', 29);
    play('11111111111', 29);
    play('22222222222', 30);
    await runtime.dispose();
    const restore = async () => {
      const discovery = new FluxDiscovery(storage);
      await discovery.load();
      return ids.slice(0, 3).filter((videoId) => !discovery.isRepeat(videoId));
    };
    expect(await restore()).toEqual(['00000000000', '11111111111']);
    const next = new VireoPlayRuntime({ storage });
    await next.start();
    await next.ui.activateRow(next.ui.getItemIndex('discover.clear'));
    expect(await restore()).toHaveLength(3);
    await next.dispose();
  });
});
