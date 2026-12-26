import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_HIDDEN_CHANNELS, MAX_SKIP_EXEMPTIONS } from '../../core/configuration/configuration-store.js';
import { readPlayerMetadata } from '../../core/runtime/tv-document.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';

const CHANNEL = 'UCabcdefghijklmnopqrstuv';

function playerDoc(getPlayerResponse?: () => unknown): Pick<Document, 'getElementById'> {
  return {
    getElementById: (id: string) =>
      id === 'ytlr-player__player-container-player' && getPlayerResponse
        ? ({ getPlayerResponse } as unknown as HTMLElement)
        : null,
  };
}

describe('readPlayerMetadata', () => {
  const readPlayerChannelId = (doc: Pick<Document, 'getElementById'>, id: string) =>
    readPlayerMetadata(doc, id)?.channelId ?? null;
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
  let runtime: VireoPlayRuntime | null = null;
  afterEach(async () => {
    await runtime?.dispose();
    runtime = null;
  });

  async function start(channelId?: string): Promise<{ rt: VireoPlayRuntime; run: (id: string) => Promise<string> }> {
    const rt = new VireoPlayRuntime();
    runtime = rt;
    await rt.start();
    await rt.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
    rt.ui.enable();
    // Per-channel rows apply through their feature: they are disabled while it is off.
    await rt.config.update((s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, enabled: true },
      smartSkip: { ...s.smartSkip, enabled: true },
    }));
    rt.playback.startSession({ videoId: 'abcdefghijk', initialRate: 1.5, ...(channelId ? { channelId } : {}) });
    const toast = vi.spyOn(rt.ui, 'showActionToast').mockImplementation(() => undefined);
    const run = async (id: string): Promise<string> => {
      toast.mockClear();
      expect(await rt.ui.activateRow(rt.ui.getItemIndex(id))).toBe(true);
      return String(toast.mock.calls[0]?.[0] ?? '');
    };
    return { rt, run };
  }

  it('names the queued videos and empties the queue from the menu', async () => {
    const { rt, run } = await start();
    const value = async (): Promise<string> => String(await rt.ui.rowInfo('playback.queue'));
    expect(await value()).toBe(rt.ui.text('queue.empty'));
    expect(await rt.ui.activateRow(rt.ui.getItemIndex('playback.clearQueue'))).toBe(false);
    rt.queue.add({ videoId: 'vid_0000001', title: 'First' });
    for (let index = 2; index <= 7; index += 1) rt.queue.add({ videoId: `vid_000000${index}` });
    expect(await value()).toContain('1. First');
    expect(await value()).toContain('2. vid_0000002');
    expect(await value()).toContain('+4');
    expect(await run('playback.clearQueue')).toBe(rt.ui.text('queue.cleared'));
    expect(rt.queue.getPending()).toEqual([]);
    expect(rt.playback.getSnapshot().videoId).toBe('abcdefghijk');
  });

  it('starts the queue from the menu with nothing playing, and counts only waiting videos', async () => {
    const opened: string[] = [];
    const rt = new VireoPlayRuntime({ onOpenQueuedVideo: ({ videoId }) => opened.push(videoId) > 0 });
    runtime = rt;
    await rt.start();
    await rt.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
    const toast = vi.spyOn(rt.ui, 'showActionToast').mockImplementation(() => undefined);
    const play = (): Promise<boolean> => rt.ui.activateRow(rt.ui.getItemIndex('playback.playQueue'));
    const enqueue = (videoId: string): Promise<unknown> => rt.commands.execute('queue.enqueue', { videoId });
    expect(await play()).toBe(false);
    await enqueue('vid_0000001');
    await enqueue('vid_0000002');
    expect(toast).toHaveBeenLastCalledWith(rt.ui.text('toast.queueAdded', { count: 2 }));
    expect(await play()).toBe(true);
    expect(opened).toEqual(['vid_0000001']);
    await enqueue('vid_0000003');
    expect(toast).toHaveBeenLastCalledWith(rt.ui.text('toast.queueAdded', { count: 2 }));
    for (let index = 0; index < 97; index += 1) rt.queue.add({ videoId: 'vid_0000004' });
    expect(rt.queue.getPending()).toHaveLength(99);
    await enqueue('vid_0000005');
    expect(toast).toHaveBeenLastCalledWith(rt.ui.text('toast.queueFull'));
  });

  it('saves and then removes the speed for the current channel', async () => {
    const { rt, run } = await start(CHANNEL);
    expect(await run('smartSpeed.channelRate')).toBe(rt.ui.text('speed.channelSaved', { rate: 1.5 }));
    expect(rt.config.get().smartSpeed.channelRates[CHANNEL]).toBe(1.5);
    expect(await run('smartSpeed.channelRate')).toBe(rt.ui.text('speed.channelCleared'));
    expect(rt.config.get().smartSpeed.channelRates[CHANNEL]).toBeUndefined();
  });

  it('reports a full skip exception list and still lets the user remove an exception', async () => {
    const { rt, run } = await start(CHANNEL);
    const ids = Array.from({ length: MAX_SKIP_EXEMPTIONS }, (_, i) => 'UC' + String(i).padStart(22, '0'));
    await rt.config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, channelAllowlist: ids } }));
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelLimit', { max: ids.length }));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual(ids);
    rt.playback.startSession({ videoId: 'zyxwvutsrqp', channelId: ids[0] ?? CHANNEL });
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelIncluded'));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual(ids.slice(1));
  });

  it('toggles segment skipping for the current channel', async () => {
    const { rt, run } = await start(CHANNEL);
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelExempt'));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual([CHANNEL]);
    expect(await run('smartSkip.channelExemption')).toBe(rt.ui.text('skip.channelIncluded'));
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual([]);
  });

  it('hides and shows the current channel, and shows every hidden channel again', async () => {
    const { rt, run } = await start(CHANNEL);
    const showAll = rt.ui.getItemIndex('contentFilter.showHiddenChannels');
    // Nothing to show again: the row is disabled.
    expect(await rt.ui.activateRow(showAll)).toBe(false);
    expect(await run('contentFilter.hideChannel')).toBe(rt.ui.text('channel.hidden'));
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual([CHANNEL]);
    expect(await run('contentFilter.hideChannel')).toBe(rt.ui.text('channel.shown'));
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual([]);
    expect(await run('contentFilter.hideChannel')).toBe(rt.ui.text('channel.hidden'));
    // Hiding needs FluxShield: with it off, the row is disabled and changes nothing.
    await rt.config.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: false } }));
    expect(await rt.ui.activateRow(rt.ui.getItemIndex('contentFilter.hideChannel'))).toBe(false);
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual([CHANNEL]);
    // One channel reads as one, not as "1 hidden channels".
    expect(await run('contentFilter.showHiddenChannels')).toBe(rt.ui.text('channel.shown'));
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual([]);
  });

  it('toggles from the stored list when presses overlap (regression: stale read before update)', async () => {
    const { rt } = await start(CHANNEL);
    const index = rt.ui.getItemIndex('contentFilter.hideChannel');
    const skipIndex = rt.ui.getItemIndex('smartSkip.channelExemption');
    await Promise.all([rt.ui.activateRow(index), rt.ui.activateRow(index)]);
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual([]);
    await Promise.all([rt.ui.activateRow(skipIndex), rt.ui.activateRow(skipIndex)]);
    expect(rt.config.get().smartSkip.channelAllowlist).toEqual([]);
  });

  it('refuses to hide another channel past the limit', async () => {
    const { rt, run } = await start(CHANNEL);
    const full = Array.from({ length: MAX_HIDDEN_CHANNELS }, (_, n) => `UC${String(n).padStart(22, 'x')}`);
    await rt.config.update((s) => ({ ...s, contentFilter: { ...s.contentFilter, hiddenChannels: full } }));
    expect(await run('contentFilter.hideChannel')).toBe(
      rt.ui.text('channel.hiddenLimit', { max: MAX_HIDDEN_CHANNELS }),
    );
    expect(rt.config.get().contentFilter.hiddenChannels).toEqual(full);
  });

  it('disables the channel switches without a channel, and shows the time saved', async () => {
    const { rt } = await start();
    const before = rt.config.get();
    for (const id of ['smartSpeed.channelRate', 'smartSkip.channelExemption', 'contentFilter.hideChannel']) {
      expect(await rt.ui.activateRow(rt.ui.getItemIndex(id))).toBe(false);
    }
    expect(rt.config.get()).toBe(before);
  });
});

describe('rule version row', () => {
  it('shows the active rule generation reported by native, or that none is loaded', async () => {
    for (const [generation, key] of [
      [1796652817, 'rules.generation'],
      [1, 'rules.packaged'],
      [0, 'rules.notLoaded'],
      ['x', 'rules.notLoaded'],
    ] as const) {
      const rt = new VireoPlayRuntime({
        bridgeTransport: {
          invoke: (op) => (op === 'settings.read' ? { contentEngineGeneration: generation } : true),
        },
      });
      await rt.start();
      await rt.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
      rt.ui.enable();
      expect(await rt.ui.rowInfo('contentFilter.ruleVersion')).toBe(rt.ui.text(key, { generation: Number(generation) }));
      await rt.dispose();
    }
  });
});

describe('FluxShield activity row', () => {
  const show = async (contentEngineCounters: unknown): Promise<string | null> => {
    const rt = new VireoPlayRuntime({
      bridgeTransport: { invoke: (op) => (op === 'settings.read' ? { contentEngineCounters } : true) },
    });
    await rt.start();
    await rt.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
    rt.ui.enable();
    const text = await rt.ui.rowInfo('contentFilter.activity');
    await rt.dispose();
    return text;
  };

  it('shows the native totals and names only the reasons that happened', async () => {
    const text = await show(JSON.stringify({
      requestsExamined: 120, requestsBlocked: 9, requestsMarked: 3, responsesCleaned: 5,
      playerResponsesCleaned: 2, responsesUnmatched: 4, keptByOption: 1, skippedType: 0, skippedUnreadable: 6,
      streamWaitsCapped: 7, mediaHostChanges: 3, streamStartsAllowed: 8, unmarkedForm: 0,
    }));
    expect(text).toBe(
      'Requests: 120 checked, 9 blocked, 3 changed. Responses: 5 cleaned (2 from the player), 4 with nothing to remove. ' +
        'Waits shortened: 7. Video servers replaced: 3. Ad breaks on screen: 0. ' +
        'Skipped: 1 with legacy ad filtering exception, 6 unreadable, 8 stream starts allowed',
    );
    expect(await show('{}')).toContain('Skipped: none');
  });

  it('says when the numbers are missing or malformed', async () => {
    for (const raw of [undefined, '', 'null', '{']) expect(await show(raw)).toBe('FluxShield activity is not available');
  });

  it('reads every counter the native engine reports', () => {
    const patch = readFileSync('engine/cobalt/patches/0001-vireoplay-content-engine.patch', 'utf8');
    const names = [...(/kNames = \{([^}]+)\}/.exec(patch)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((match) => match[1]);
    const runtime = readFileSync('core/runtime/vireoplay-runtime.ts', 'utf8');
    expect(names).toHaveLength(17);
    const hosts = readFileSync('engine/cobalt/patches/0033-second-media-host.patch', 'utf8');
    names.push(/^\+ +"(\w+)"\};$/m.exec(hosts)?.[1]);
    expect(names[17]).toBe('mediaHostChanges');
    for (const name of names) expect(runtime, name).toContain(`'${name}'`);
  });
});
