import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorageAdapter, type StorageAdapter } from '../../core/configuration/configuration-store.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { FluxResume } from '../../modules/playback/flux-resume.js';

const KEY = 'vireoplay.resume.v1';
const VIDEO = 'aaaaaaaaaaa';

function setup(storage: StorageAdapter = new InMemoryStorageAdapter()) {
  const playback = new PlaybackStateMachine();
  const state = { enabled: true, held: false, length: 600 as number | undefined };
  const seek = vi.fn();
  const resume = new FluxResume({
    storage, isEnabled: () => state.enabled, isHeld: () => state.held, getContentLength: () => state.length,
    seek, onResume: () => undefined,
  });
  playback.on('stateChanged', ({ previous, current }) => resume.observe(previous, current));
  const at = (phase: 'playing' | 'paused' | 'ended', currentTimeSec: number): void => {
    playback.updateSession({ sessionId: playback.getSnapshot().sessionId, phase, currentTimeSec });
  };
  const open = (videoId = VIDEO): void => { playback.startSession({ videoId, durationSec: state.length ?? null }); };
  const stored = (): unknown => JSON.parse(String(storage.read(KEY) ?? '[]'));
  return { playback, resume, state, seek, at, open, stored, storage };
}

/** Plays a video on one start of the app and leaves it at `seconds`. */
async function leftAt(seconds: number): Promise<InMemoryStorageAdapter> {
  const storage = new InMemoryStorageAdapter();
  const t = setup(storage);
  await t.resume.load();
  t.open();
  t.at('playing', 1);
  t.at('playing', seconds);
  t.playback.resetToIdle();
  await vi.waitFor(() => expect(storage.read(KEY)).not.toBeNull());
  return storage;
}

describe('FluxResume', () => {
  it('continues a long video on the next start of the app, once per visit', async () => {
    const t = setup(await leftAt(240));
    await t.resume.load();
    t.open();
    t.at('playing', 0.1);
    expect(t.seek).not.toHaveBeenCalled();
    t.at('playing', 0.8);
    expect(t.seek.mock.calls).toEqual([[240, t.playback.getSnapshot().sessionId]]);
    // The viewer goes back to the start, or the player loads the same video again.
    t.at('playing', 1);
    t.open();
    t.at('playing', 0);
    t.at('playing', 1);
    expect(t.seek).toHaveBeenCalledTimes(1);
  });

  it('leaves a start the player already chose, a live stream and a held video alone', async () => {
    for (const change of ['further', 'live', 'held', 'off'] as const) {
      const t = setup(await leftAt(240));
      await t.resume.load();
      if (change === 'live') t.state.length = undefined;
      if (change === 'held') t.state.held = true;
      if (change === 'off') t.state.enabled = false;
      t.open();
      t.at('playing', change === 'further' ? 90 : 1);
      if (change === 'live') t.at('playing', 6);
      expect(t.seek, change).not.toHaveBeenCalled();
    }
  });

  it('acts once the ad is over, not on the time of the ad', async () => {
    const t = setup(await leftAt(240));
    await t.resume.load();
    t.state.held = true;
    t.open();
    t.at('playing', 12);
    t.state.held = false;
    t.at('playing', 0.6);
    expect(t.seek).toHaveBeenCalledTimes(1);
  });

  it('keeps no position for a short video, a start or an end, and forgets a finished one', async () => {
    const t = setup();
    await t.resume.load();
    for (const [length, seconds] of [[120, 60], [600, 20], [600, 590]] as const) {
      t.state.length = length;
      t.open();
      t.at('playing', 1);
      t.at('playing', seconds);
      t.playback.resetToIdle();
      t.resume.leave();
    }
    expect(t.stored()).toEqual([]);
    t.state.length = 600;
    t.open();
    t.at('playing', 1);
    t.at('paused', 300);
    await vi.waitFor(() => expect(t.stored()).toEqual([[VIDEO, 300, expect.any(Number)]]));
    t.at('ended', 600);
    await vi.waitFor(() => expect(t.stored()).toEqual([]));
  });

  it('writes a position every 20 seconds at most, keeps 200, and clears them', async () => {
    const storage = new InMemoryStorageAdapter();
    const write = vi.spyOn(storage, 'writeAtomic');
    const t = setup(storage);
    await t.resume.load();
    t.open();
    for (let second = 1; second <= 200; second++) t.at('playing', second);
    await t.resume.clear();
    expect(write.mock.calls.length).toBeLessThanOrEqual(11);
    for (let n = 0; n < 205; n++) {
      t.open(`video${String(n).padStart(6, '0')}`);
      t.at('playing', 1);
      t.at('paused', 100);
    }
    await vi.waitFor(() => expect(t.stored()).toHaveLength(200));
    await t.resume.clear();
    expect(t.stored()).toEqual([]);
  });

  it('ignores a damaged or outdated store', async () => {
    const old = Date.now() - 61 * 86_400_000;
    for (const raw of ['{', '7', JSON.stringify([[VIDEO, 240, old], ['x', 240, Date.now()], [VIDEO, -1, Date.now()]])]) {
      const storage = new InMemoryStorageAdapter();
      storage.writeAtomic(KEY, raw);
      const t = setup(storage);
      await t.resume.load();
      t.open();
      t.at('playing', 1);
      expect(t.seek).not.toHaveBeenCalled();
    }
  });
});
