import { describe, expect, it, vi } from 'vitest';
import {
  uniqueAudioLanguages,
  findPlayerApi,
  selectOriginalAudio,
  type PlayerAudioTrack,
} from '../../core/runtime/player-api.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';

function track(id: string, isDefault: boolean, isAutoDubbed: boolean): PlayerAudioTrack {
  return { getId: () => id, getIsDefault: () => isDefault, getIsAutoDubbed: () => isAutoDubbed };
}

const ORIGINAL = track('en.4', true, false);
const DUBBED = track('es.3', false, true);
const OTHER_LANGUAGE = track('fr.2', false, false);

function playerApi(current: unknown, available: unknown) {
  return {
    getAudioTrack: vi.fn(() => current),
    getAvailableAudioTracks: vi.fn(() => available),
    setAudioTrack: vi.fn<(selected: PlayerAudioTrack) => unknown>((selected) => {
      current = selected;
    }),
  };
}

describe('original audio', () => {
  it('replaces an automatically dubbed track with the original one', () => {
    const api = playerApi(DUBBED, [DUBBED, ORIGINAL, OTHER_LANGUAGE]);
    expect(selectOriginalAudio(api)).toBe('switched');
    expect(api.setAudioTrack).toHaveBeenCalledExactlyOnceWith(ORIGINAL);
  });

  it('distinguishes a refused or unconfirmed request from an actual track switch', () => {
    const api = playerApi(DUBBED, [DUBBED, ORIGINAL]);
    api.setAudioTrack.mockReturnValueOnce(false).mockReturnValueOnce(undefined);
    expect(selectOriginalAudio(api)).toBe('unavailable');
    expect(selectOriginalAudio(api)).toBe('requested');
    expect(api.getAudioTrack()).toBe(DUBBED);
  });

  it('never changes a track that is not an automatic dub', () => {
    for (const current of [ORIGINAL, OTHER_LANGUAGE]) {
      const api = playerApi(current, [DUBBED, ORIGINAL, OTHER_LANGUAGE]);
      expect(selectOriginalAudio(api)).toBe('original');
      expect(api.setAudioTrack).not.toHaveBeenCalled();
    }
  });

  it('waits while the tracks are unknown and gives up without a single original track', () => {
    expect(selectOriginalAudio(playerApi(undefined, []))).toBe('pending');
    expect(selectOriginalAudio(playerApi(DUBBED, []))).toBe('pending');
    const twoOriginals = playerApi(DUBBED, [DUBBED, ORIGINAL, track('en.5', true, false)]);
    expect(selectOriginalAudio(twoOriginals)).toBe('unavailable');
    expect(twoOriginals.setAudioTrack).not.toHaveBeenCalled();
    expect(selectOriginalAudio(playerApi(DUBBED, [DUBBED]))).toBe('unavailable');
  });

  it('rejects hostile or missing player APIs without throwing', () => {
    expect(selectOriginalAudio(null)).toBe('unavailable');
    expect(selectOriginalAudio({ getAudioTrack: () => DUBBED })).toBe('unavailable');
    const malformed = playerApi({ getId: 'x' }, [{ getId: () => 'y' }]);
    expect(selectOriginalAudio(malformed)).toBe('pending');
    const throwing = playerApi(DUBBED, [ORIGINAL]);
    throwing.setAudioTrack.mockImplementation(() => {
      throw new Error('player error');
    });
    expect(selectOriginalAudio(throwing)).toBe('unavailable');
  });
});

describe('player API lookup and playback info', () => {
  it('finds the player API on an ancestor of the video, not on unrelated nodes', () => {
    const player = { parentElement: null, showVideoInfo: () => undefined } as unknown as Element;
    const wrapper = { parentElement: player } as unknown as Element;
    const video = { parentElement: wrapper } as unknown as Element;
    expect(findPlayerApi(video)).toBe(player);
    expect(findPlayerApi({ parentElement: { parentElement: null } } as unknown as Element)).toBeNull();
    expect(findPlayerApi(null)).toBeNull();
  });

});

describe('original audio in the runtime', () => {
  function boundVideo(api: object): HTMLVideoElement {
    const player = Object.assign({ parentElement: null }, api);
    return Object.assign(new EventTarget(), {
      parentElement: player,
      duration: 120, currentTime: 0, playbackRate: 1, defaultPlaybackRate: 1,
      readyState: 4, seeking: false, paused: false, ended: false, error: null,
    }) as unknown as HTMLVideoElement;
  }

  it('keeps the current track and applies a saved language once on the next title', async () => {
    const runtime = new VireoPlayRuntime();
    await runtime.start();
    try {
      const api = playerApi(DUBBED, [DUBBED, ORIGINAL, OTHER_LANGUAGE]);
      runtime.player.bind(boundVideo(api), { videoId: 'first' });
      expect(runtime.applyOriginalAudio()).toBe('switched');
      expect(await runtime.ui.applyChoice('smartSpeed.audioLanguage', 'fr')).toBe(true);
      expect(runtime.applyOriginalAudio()).toBeNull();
      expect(api.setAudioTrack).toHaveBeenCalledOnce();
      runtime.player.bind(boundVideo(api), { videoId: 'second' });
      expect(runtime.applyOriginalAudio()).toBe('switched');
      expect(api.setAudioTrack).toHaveBeenLastCalledWith(OTHER_LANGUAGE);
      expect(runtime.applyOriginalAudio()).toBeNull();
      expect(api.setAudioTrack).toHaveBeenCalledTimes(2);
    } finally {
      await runtime.dispose();
    }
  });

  it('acts once per session, retries while pending, and follows the setting', async () => {
    const runtime = new VireoPlayRuntime();
    await runtime.start();
    try {
      const api = playerApi(undefined, []);
      runtime.player.bind(boundVideo(api), { videoId: 'first' });
      expect(runtime.applyOriginalAudio()).toBe('pending');
      api.getAudioTrack.mockReturnValueOnce(DUBBED).mockReturnValueOnce(ORIGINAL);
      api.getAvailableAudioTracks.mockReturnValue([DUBBED, ORIGINAL]);
      expect(runtime.applyOriginalAudio()).toBe('switched');
      // The user may now pick the dubbed track in the player; it is kept for this session.
      expect(runtime.applyOriginalAudio()).toBeNull();
      expect(api.setAudioTrack).toHaveBeenCalledOnce();

      const next = playerApi(DUBBED, [DUBBED, ORIGINAL]);
      await runtime.config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferOriginalAudio: false } }));
      runtime.player.bind(boundVideo(next), { videoId: 'second' });
      expect(runtime.applyOriginalAudio()).toBeNull();
      expect(next.setAudioTrack).not.toHaveBeenCalled();
    } finally {
      await runtime.dispose();
    }
  });
});

it('selects a unique preferred language and never guesses between regional tracks', () => {
  const spanish = track('es-MX.3', false, true);
  const api = playerApi(ORIGINAL, [ORIGINAL, spanish]);
  expect(selectOriginalAudio(api, 'es')).toBe('switched');
  expect(api.setAudioTrack).toHaveBeenCalledWith(spanish);
  const ambiguous = playerApi(ORIGINAL, [ORIGINAL, DUBBED, spanish]);
  expect(selectOriginalAudio(ambiguous, 'es')).toBe('unavailable');
  expect(ambiguous.setAudioTrack).not.toHaveBeenCalled();
  const missing = playerApi(DUBBED, [ORIGINAL, DUBBED]);
  expect(selectOriginalAudio(missing, 'pt', false)).toBe('original');
  expect(missing.setAudioTrack).not.toHaveBeenCalled();
  expect(selectOriginalAudio(missing, 'pt', true)).toBe('switched');
});

it('offers only unambiguous extra languages and selects the same base code', () => {
  const hindi = track('hi-IN.4', false, false);
  const api = playerApi(ORIGINAL, [ORIGINAL, hindi, track('nl.1', false, false),
    track('nl.2', false, true), track('und.1', false, false), track('bad id', false, false)]);
  expect(uniqueAudioLanguages(api)).toEqual(['en', 'hi']);
  expect(selectOriginalAudio(api, 'hi')).toBe('switched');
  expect(api.setAudioTrack).toHaveBeenCalledWith(hindi);
  expect(uniqueAudioLanguages(playerApi(ORIGINAL, Array(129).fill(hindi)))).toEqual([]);
  expect(uniqueAudioLanguages({ getAvailableAudioTracks: () => { throw new Error('unloaded'); } })).toEqual([]);
});

it('respects explicit alternate roles during automatic language selection', () => {
  const extra = track('es.6', false, false);
  for (const flag of ['isVb', 'isDescriptive']) {
    const formats = [{ audioTrack: { id: extra.getId() }, [flag]: true }];
    const api = playerApi(ORIGINAL, [ORIGINAL, extra, DUBBED]);
    expect(selectOriginalAudio(api, 'es', false, formats)).toBe('switched');
    expect(api.setAudioTrack).toHaveBeenCalledWith(DUBBED);
    const manual = playerApi(extra, [ORIGINAL, extra]);
    expect(selectOriginalAudio(manual, 'en', true, formats)).toBe('original');
    expect(manual.setAudioTrack).not.toHaveBeenCalled();
  }
});
