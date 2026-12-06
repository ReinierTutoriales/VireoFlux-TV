import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPlayerChannelId } from '../../core/runtime/tv-document.js';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';

const CHANNEL = 'UCabcdefghijklmnopqrstuv';

function playerDoc(getPlayerResponse?: () => unknown): Pick<Document, 'getElementById'> {
  return {
    getElementById: (id: string) =>
      id === 'ytlr-player__player-container-player' && getPlayerResponse
        ? ({ getPlayerResponse } as unknown as HTMLElement)
        : null,
  };
}

describe('readPlayerChannelId', () => {
  it('reads the channel of the playing video from the TV player response', () => {
    const doc = playerDoc(() => ({ videoDetails: { videoId: 'abcdefghijk', channelId: CHANNEL } }));
    expect(readPlayerChannelId(doc, 'abcdefghijk')).toBe(CHANNEL);
  });

  it('returns null for another video, malformed ids, a missing player or a throwing player', () => {
    const response = { videoDetails: { videoId: 'abcdefghijk', channelId: CHANNEL } };
    expect(readPlayerChannelId(playerDoc(() => response), 'zzzzzzzzzzz')).toBeNull();
    expect(
      readPlayerChannelId(
        playerDoc(() => ({ videoDetails: { videoId: 'abcdefghijk', channelId: 'UC<script>' } })),
        'abcdefghijk',
      ),
    ).toBeNull();
    expect(readPlayerChannelId(playerDoc(() => null), 'abcdefghijk')).toBeNull();
    expect(readPlayerChannelId(playerDoc(), 'abcdefghijk')).toBeNull();
    expect(
      readPlayerChannelId(
        playerDoc(() => {
          throw new Error('player not ready');
        }),
        'abcdefghijk',
      ),
    ).toBeNull();
  });
});

describe('per-channel actions', () => {
  let runtime: VireoFluxRuntime | null = null;
  afterEach(async () => {
    await runtime?.dispose();
    runtime = null;
  });

  async function start(channelId?: string): Promise<{ rt: VireoFluxRuntime; run: (id: string) => Promise<string> }> {
    const rt = new VireoFluxRuntime();
    runtime = rt;
    await rt.start();
    await rt.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
    rt.ui.enable();
    rt.playback.startSession({ videoId: 'abcdefghijk', initialRate: 1.5, ...(channelId ? { channelId } : {}) });
    const toast = vi.spyOn(rt.ui, 'showActionToast').mockImplementation(() => undefined);
    const run = async (id: string): Promise<string> => {
      toast.mockClear();
      expect(await rt.ui.activateRow(rt.ui.getItemIndex(id))).toBe(true);
      return String(toast.mock.calls[0]?.[0] ?? '');
    };
    return { rt, run };
  }

  it('saves and then removes the speed for the current channel', async () => {
    const { rt, run } = await start(CHANNEL);
    expect(await run('smartSpeed.channelRate')).toBe(rt.ui.text('speed.channelSaved', { rate: 1.5 }));
    expect(rt.config.get().smartSpeed.channelRates[CHANNEL]).toBe(1.5);
    expect(await run('smartSpeed.channelRate')).toBe(rt.ui.text('speed.channelCleared'));
    expect(rt.config.get().smartSpeed.channelRates[CHANNEL]).toBeUndefined();
  });

  it('toggles segment skipping for the current channel', async () => {
    const { rt, run } = await start(CHANNEL);
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelExempt'));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual([CHANNEL]);
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelIncluded'));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual([]);
  });

  it('reports an unknown channel without changing settings, and shows the time saved', async () => {
    const { rt, run } = await start();
    const before = rt.config.get();
    expect(await run('smartSpeed.channelRate')).toBe(rt.ui.text('channel.unknown'));
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('channel.unknown'));
    expect(rt.config.get()).toBe(before);
    expect(await run('smartSkip.savedTime')).toBe(rt.ui.text('skip.savedTime', { minutes: 0, seconds: 0 }));
  });
});
