import { expect, it, vi } from 'vitest';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';

function videoFixture(): HTMLVideoElement {
  return Object.assign(new EventTarget(), {
    duration: 120, currentTime: 0, playbackRate: 1, defaultPlaybackRate: 1,
    readyState: 4, seeking: false, paused: false, ended: false, error: null,
  }) as HTMLVideoElement;
}

it('follows the bound video and ignores obsolete media events and seek commands', async () => {
  const runtime = new VireoPlayRuntime();
  await runtime.start();
  const first = videoFixture();
  const next = videoFixture();
  try {
    runtime.player.bind(first, { videoId: 'first' });
    const id = runtime.playback.getSnapshot().sessionId;
    runtime.player.bind(first, { videoId: 'first' });
    expect(runtime.playback.getSnapshot()).toMatchObject({ sessionId: id, phase: 'playing' });
    const signal = runtime.playback.getActiveSignal();
    runtime.player.bind(first, { videoId: 'first', channelId: 'channel' });
    expect(runtime.playback.getSnapshot()).toMatchObject({ sessionId: id, channelId: 'channel' });
    expect(runtime.playback.getActiveSignal()).toBe(signal);
    expect(signal?.aborted).toBe(false);
    runtime.player.bind(first, { videoId: 'first' });
    expect(runtime.playback.getSnapshot().channelId).toBe('channel');
    first.dispatchEvent(new Event('waiting'));
    expect(runtime.playback.getSnapshot().phase).toBe('buffering');
    runtime.player.bind(next, { videoId: 'second' });
    first.dispatchEvent(new Event('emptied'));
    runtime.player.seek(8, id);
    expect(next.currentTime).toBe(0);
    runtime.player.seek(9, runtime.playback.getSnapshot().sessionId);
    next.dispatchEvent(new Event('seeked'));
    expect(runtime.playback.getSnapshot()).toMatchObject({ videoId: 'second', currentTimeSec: 9 });
    next.dispatchEvent(new Event('emptied'));
    next.dispatchEvent(new Event('playing'));
    expect(runtime.playback.getSnapshot().phase).toBe('idle');
  } finally {
    await runtime.dispose();
  }
});

it('plays queued videos one at a time while the element still holds the finished one', async () => {
  // Live TV client, 2026-12-22: at the route change the player already reports the new video and
  // the element still has `ended` set, so each new session ended at once and drained the queue.
  const opened: string[] = [];
  const video = Object.assign(videoFixture(), { ended: false });
  const runtime = new VireoPlayRuntime({
    onOpenQueuedVideo: ({ videoId }) => {
      opened.push(videoId);
      runtime.player.bind(video, { videoId });
      return true;
    },
  });
  await runtime.start();
  try {
    runtime.player.bind(video, { videoId: 'vid_0000000' });
    for (const videoId of ['vid_aaaaaaa', 'vid_bbbbbbb', 'vid_ccccccc']) runtime.queue.add({ videoId });
    Object.assign(video, { ended: true });
    video.dispatchEvent(new Event('ended'));
    expect(opened).toEqual(['vid_aaaaaaa']);
    expect(runtime.playback.getSnapshot()).toMatchObject({ videoId: 'vid_aaaaaaa', phase: 'loading' });
    // The queued video loads into the same element, plays and ends for real.
    Object.assign(video, { ended: false });
    video.dispatchEvent(new Event('playing'));
    Object.assign(video, { ended: true });
    video.dispatchEvent(new Event('ended'));
    expect(opened).toEqual(['vid_aaaaaaa', 'vid_bbbbbbb']);
  } finally {
    await runtime.dispose();
  }
});

it('measures standard frame rates from media times rounded to the millisecond', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { FluxDisplayModule } = await import('../../modules/display/flux-display.js');
  const wants = vi.spyOn(FluxDisplayModule.prototype, 'wantsVideoFrameRate').mockReturnValue(true);
  const apply = vi.spyOn(FluxDisplayModule.prototype, 'applyVideoFrameRate').mockResolvedValue(true);
  try {
    for (const fps of [24, 25, 30, 50, 60]) {
      apply.mockClear();
      const video = videoFixture();
      const callbacks: Array<(now: number, meta: { mediaTime: number; presentedFrames: number }) => void> = [];
      Object.assign(video, {
        closest: () => ({ getStatsForNerds: () => ({ resolution: '' }) }),
        requestVideoFrameCallback: (cb: (typeof callbacks)[number]) => callbacks.push(cb),
        cancelVideoFrameCallback: () => undefined,
      });
      const { view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
      Object.assign(view.document, { querySelector: () => null });
      activateTvDocument(view as unknown as Window);
      await vi.waitFor(() => expect(callbacks).toHaveLength(1));
      for (let index = 0; index < 30 && callbacks.length > 0; index += 1) {
        callbacks.shift()?.(0, { mediaTime: Math.round((index * 1000) / fps) / 1000, presentedFrames: index });
      }
      expect(apply).toHaveBeenCalledTimes(1);
      // Within the 1% that FluxDisplay rounds to the standard rate.
      expect(Math.abs((apply.mock.calls[0]?.[0] ?? 0) - fps)).toBeLessThan(fps * 0.01);
      view.dispatchEvent(new Event('pagehide'));
    }
  } finally {
    wants.mockRestore();
    apply.mockRestore();
  }
});

it('binds a single video on a TV watch route and releases it on navigation', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = videoFixture();
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  video.playbackRate = 1.5;
  activateTvDocument(view as unknown as Window);
  await vi.waitFor(() => expect(video.playbackRate).toBe(1));
  view.location.href = 'https://www.youtube.com/tv#/home';
  view.dispatchEvent(new Event('hashchange'));
  video.playbackRate = 1.5;
  doc.dispatchEvent(new Event('playing'));
  expect(video.playbackRate).toBe(1.5);
  view.dispatchEvent(new Event('pagehide'));
  view.location.href = 'https://www.youtube.com/tv#/watch?v=abcDEF12345';
  doc.dispatchEvent(new Event('playing'));
  expect(video.playbackRate).toBe(1.5);
});

it('applies quality to a late or replaced player and restores automatic selection', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const getConfig = ConfigurationStore.prototype.get;
  let preferredQuality: '720p' | 'auto' | '4320p' | '2880p' | '360p' | '144p' = '720p';
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const current = getConfig.call(this);
    return { ...current, smartSpeed: { ...current.smartSpeed, preferredQuality } };
  });
  const video = videoFixture();
  const first = { setPlaybackQualityRange: vi.fn() };
  const second = { setPlaybackQualityRange: vi.fn() };
  let player: typeof first | null = null;
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  video.playbackRate = 1.5;
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(video.playbackRate).toBe(1));

    player = first;
    doc.dispatchEvent(new Event('playing'));
    doc.dispatchEvent(new Event('playing'));
    expect(first.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd720']]);

    player = second;
    doc.dispatchEvent(new Event('playing'));
    expect(second.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd720']]);

    preferredQuality = 'auto';
    doc.dispatchEvent(new Event('playing'));
    doc.dispatchEvent(new Event('playing'));
    expect(second.setPlaybackQualityRange.mock.calls).toEqual([
      ['tiny', 'hd720'],
      ['auto', 'auto'],
    ]);

    preferredQuality = '720p';
    doc.dispatchEvent(new Event('playing'));
    view.location.href = 'https://www.youtube.com/tv#/watch?v=xyzDEF12345';
    view.dispatchEvent(new Event('hashchange'));
    expect(second.setPlaybackQualityRange.mock.calls.slice(2)).toEqual([
      ['tiny', 'hd720'],
      ['tiny', 'hd720'],
    ]);

    view.location.href = 'https://www.youtube.com/tv#/home';
    view.dispatchEvent(new Event('hashchange'));
    preferredQuality = 'auto';
    doc.dispatchEvent(new Event('playing'));
    expect(second.setPlaybackQualityRange).toHaveBeenCalledTimes(4);

    // The ends of the ladder reach the player's own level names (tv-player-es6, player 32ecd6ef).
    view.location.href = 'https://www.youtube.com/tv#/watch?v=abcDEF12345';
    view.dispatchEvent(new Event('hashchange'));
    for (const [choice, level] of [['4320p', 'highres'], ['2880p', 'hd2880'], ['360p', 'medium'], ['144p', 'tiny']] as const) {
      preferredQuality = choice;
      doc.dispatchEvent(new Event('playing'));
      expect(second.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', level]);
    }
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('keeps the bound video when a preview appears and releases it when it disappears', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { MediaSessionBinding } = await import('../../core/runtime/media-session-binding.js');
  const unbind = vi.spyOn(MediaSessionBinding.prototype, 'unbind');
  const video = videoFixture();
  const preview = videoFixture();
  const videos = [video];
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: videos.length, item: (index: number) => videos[index] }),
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  video.playbackRate = 1.5;
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(video.playbackRate).toBe(1));
    videos.push(preview);
    doc.dispatchEvent(new Event('playing'));
    expect(unbind).not.toHaveBeenCalled();
    videos.splice(0, 1, videoFixture());
    doc.dispatchEvent(new Event('playing'));
    expect(unbind).toHaveBeenCalledOnce();
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    unbind.mockRestore();
  }
});

it('binds the video inside the player when a preview is already playing', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = videoFixture();
  const preview = videoFixture();
  video.playbackRate = 1.5;
  preview.playbackRate = 1.75;
  const videos = [preview, video];
  const playerVideos = [video];
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: videos.length, item: (index: number) => videos[index] }),
    querySelectorAll: () => ({ length: playerVideos.length, item: (index: number) => playerVideos[index] }),
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(video.playbackRate).toBe(1));
    expect(preview.playbackRate).toBe(1.75);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('bounds Auto quality by the display mode and keeps a chosen maximum as chosen', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const getConfig = ConfigurationStore.prototype.get;
  let preferredQuality: '2160p' | 'auto' | '4320p' = 'auto';
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const current = getConfig.call(this);
    return { ...current, smartSpeed: { ...current.smartSpeed, preferredQuality } };
  });
  const video = videoFixture();
  const levels: string[] = [];
  const player = {
    setPlaybackQualityRange: vi.fn(), getAvailableQualityLevels: () => levels,
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' } }),
  };
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player, getElementById: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 1920, height: 1080 } }),
    },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(player.setPlaybackQualityRange).toHaveBeenCalled());
    expect(player.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd1080']]);

    preferredQuality = '2160p';
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd2160']);

    preferredQuality = 'auto';
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd1080']);

    levels.push('hd1080', 'hd2160', 'medium');
    preferredQuality = '4320p';
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['hd2160', 'hd2160']);
    video.currentTime = 15;
    doc.dispatchEvent(Object.defineProperty(new Event('waiting'), 'target', { value: video }));
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'highres']);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('reads the output mode again when the app returns, so Auto follows a resolution change', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = videoFixture();
  const player = { setPlaybackQualityRange: vi.fn() };
  Object.assign(video, { closest: () => player });
  let visibilityState = 'visible';
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player,
  });
  Object.defineProperty(doc, 'visibilityState', { get: () => visibilityState });
  let mode = { width: 1920, height: 1080 };
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: { getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: mode }) },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(player.setPlaybackQualityRange).toHaveBeenCalled());
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd1080']);

    visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    mode = { width: 1280, height: 720 };
    visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd720']);

    const calls = player.setPlaybackQualityRange.mock.calls.length;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(calls);

    // A 1080p UI on a UHD output must use the physical UHD ceiling on resume.
    Object.assign(view, { innerWidth: 1920, innerHeight: 1080 });
    mode = { width: 3840, height: 2160 };
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd2160']);
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(calls + 1);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('retries the Auto bound on the next playing event when the player refuses the first call', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = videoFixture();
  let refuse = true;
  const player = {
    setPlaybackQualityRange: vi.fn(() => {
      if (refuse) throw new Error('player not ready');
    }),
  };
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 1920, height: 1080 } }),
    },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(1));

    refuse = false;
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(2);
    expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd1080']);

    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(2);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('follows a late or replaced ad container on the same video without restarting the session', async () => {
  const runtime = new VireoPlayRuntime();
  let root: { classList: { contains: (name: string) => boolean } } | null = null;
  const video = Object.assign(videoFixture(), { muted: false, closest: () => root });
  await runtime.start();
  try {
    await runtime.config.update((c) => ({
      ...c, contentFilter: { ...c.contentFilter, enabled: true, fastForwardPlayerAds: true },
    }));
    const clear = vi.spyOn(runtime.ui, 'clearSkipPrompt');
    const hud = vi.spyOn(runtime.ui, 'updatePlayerHud');
    const bind = () => runtime.player.bind(video, { videoId: 'same' });
    bind();
    const session = runtime.playback.getSnapshot().sessionId;
    root = { classList: { contains: (name) => name === 'ad-showing' } };
    bind();
    expect(video.muted).toBe(true);
    expect(video.playbackRate).toBe(4);
    expect(clear).toHaveBeenCalled();
    expect(hud).toHaveBeenLastCalledWith(expect.objectContaining({ active: false }));
    root = { classList: { contains: () => false } };
    bind();
    expect(video.muted).toBe(false);
    expect(video.playbackRate).toBe(runtime.smartSpeed.resolveTargetRate());
    expect(runtime.playback.getSnapshot().sessionId).toBe(session);
  } finally {
    await runtime.dispose();
  }
});

it('mutes a detected protected ad without writing a playback rate', async () => {
  const runtime = new VireoPlayRuntime();
  const root = { classList: { contains: (name: string) => name === 'ad-showing' } };
  const video = Object.assign(videoFixture(), { muted: false, closest: () => root });
  const write = vi.fn();
  Object.defineProperty(video, 'playbackRate', { get: () => 1, set: write });
  await runtime.start();
  try {
    await runtime.config.update((c) => ({
      ...c, contentFilter: { ...c.contentFilter, enabled: true, fastForwardPlayerAds: true },
    }));
    runtime.smartSpeed.setPlayerManaged(true);
    runtime.player.bind(video, { videoId: 'protected' });
    expect(video.muted).toBe(true);
    runtime.player.unbind();
    expect(video.muted).toBe(false);
    expect(write).not.toHaveBeenCalled();
  } finally {
    await runtime.dispose();
  }
});

it('changes ad playback only when opted in and restores the rate when opted out', async () => {
  const callbacks: Array<() => void> = [];
  vi.stubGlobal('MutationObserver', class {
    public constructor(callback: () => void) { callbacks.push(callback); }
    public observe(): void {}
    public disconnect(): void {}
  });
  const classes = new Set<string>();
  const root = { classList: { contains: (name: string) => classes.has(name) } };
  const video = Object.assign(videoFixture(), { muted: false, closest: () => root });
  const runtime = new VireoPlayRuntime();
  await runtime.start();
  try {
    await runtime.config.update((c) => ({ ...c, contentFilter: { ...c.contentFilter, enabled: true } }));
    runtime.player.bind(video, { videoId: 'stitched' });
    classes.add('ad-showing');
    expect(callbacks).toHaveLength(0);
    expect(video.muted).toBe(false);
    expect(video.playbackRate).toBe(runtime.smartSpeed.resolveTargetRate());

    await runtime.config.update((c) => ({
      ...c, contentFilter: { ...c.contentFilter, fastForwardPlayerAds: true },
    }));
    expect(callbacks).toHaveLength(1);
    expect(video.muted).toBe(true);
    expect(video.playbackRate).toBe(4);
    // FluxSpeed does not fight the ad rate while it is held.
    video.dispatchEvent(new Event('ratechange'));
    expect(video.playbackRate).toBe(4);
    await runtime.config.update((c) => ({
      ...c, contentFilter: { ...c.contentFilter, fastForwardPlayerAds: false },
    }));
    expect(video.muted).toBe(false);
    expect(video.playbackRate).toBe(runtime.smartSpeed.resolveTargetRate());
  } finally {
    await runtime.dispose();
    vi.unstubAllGlobals();
  }
});

function watchDocument(video: HTMLVideoElement, href: string) {
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
  });
  const view = Object.assign(new EventTarget(), { location: { href }, document: doc });
  Object.assign(view, { top: view });
  return { doc, view };
}

function eventFrom(type: string, target: object): Event {
  const event = new Event(type);
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

it('reports only the matching native frame-rate completion', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { view } = watchDocument(videoFixture(), 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  const setFrameRateHint = vi.fn((_fps: number, _seamless: boolean, _token: number) => true);
  const restoreFrameRate = vi.fn((_token: number) => true);
  Object.assign(view, { VireoPlayNativeBridge: { setFrameRateHint, restoreFrameRate } });
  const instances: VireoPlayRuntime[] = [];
  const start = vi.spyOn(VireoPlayRuntime.prototype, 'start').mockImplementation(async function (
    this: VireoPlayRuntime,
  ) {
    instances.push(this);
  });
  const ctx = { origin: 'https://www.youtube.com', isTopFrame: true, documentVisibilityState: 'visible' as const };
  const send = (token: number, result: string): void => {
    view.dispatchEvent(new CustomEvent('vireoplay:frame-rate-result', { detail: { token, result } }));
  };
  try {
    activateTvDocument(view as unknown as Window);
    const runtime = instances[0];
    if (!runtime) throw new Error('TV runtime did not start');
    const hint = runtime.bridge.setFrameRateHint(ctx, 24, true);
    const token = setFrameRateHint.mock.calls[0]?.[2];
    if (!token) throw new Error('Missing native hint token');
    send(token + 1, 'accepted');
    send(token, 'rejected');
    await expect(hint).resolves.toMatchObject({ ok: true, data: false });
    const restore = runtime.bridge.restoreFrameRate(ctx);
    const restoreToken = restoreFrameRate.mock.calls[0]?.[0];
    if (!restoreToken) throw new Error('Missing native restore token');
    send(restoreToken, 'accepted');
    await expect(restore).resolves.toMatchObject({ ok: true, data: true });
    // A seamless-only hint the display cannot follow without blanking is reported as such.
    const unseamless = runtime.bridge.setFrameRateHint(ctx, 25, true);
    const unseamlessToken = setFrameRateHint.mock.calls[1]?.[2];
    if (!unseamlessToken) throw new Error('Missing second native hint token');
    send(unseamlessToken, 'accepted-not-seamless');
    await expect(unseamless).resolves.toMatchObject({ ok: true, data: 'not-seamless' });
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    start.mockRestore();
  }
});

it('does not bind the next video while the player still reports the previous one', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { MediaSessionBinding } = await import('../../core/runtime/media-session-binding.js');
  const bind = vi.spyOn(MediaSessionBinding.prototype, 'bind');
  const unbind = vi.spyOn(MediaSessionBinding.prototype, 'unbind');
  const video = videoFixture();
  let reported: string | null = 'aaaaaaaaaaa';
  Object.assign(video, { closest: () => ({ getVideoData: () => ({ video_id: reported }) }) });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  const lastBound = () => bind.mock.calls.at(-1)?.[1]?.videoId;
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(bind).toHaveBeenCalledTimes(1));

    // The route moves on while the element still plays the previous video.
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    doc.dispatchEvent(new Event('playing'));
    expect(bind).toHaveBeenCalledTimes(1);
    expect(unbind).toHaveBeenCalled();

    // Once the player reports the next video, it is bound.
    reported = 'bbbbbbbbbbb';
    doc.dispatchEvent(new Event('loadedmetadata'));
    expect(lastBound()).toBe('bbbbbbbbbbb');

    // Loaded before the route changes (the other order): bound under the old route, then moved.
    reported = 'ccccccccccc';
    doc.dispatchEvent(new Event('loadedmetadata'));
    expect(lastBound()).toBe('bbbbbbbbbbb');
    view.location.href = 'https://www.youtube.com/tv#/watch?v=ccccccccccc';
    view.dispatchEvent(new Event('hashchange'));
    expect(lastBound()).toBe('ccccccccccc');

    // Without the player's report, binding follows the route as before.
    reported = null;
    view.location.href = 'https://www.youtube.com/tv#/watch?v=ddddddddddd';
    view.dispatchEvent(new Event('hashchange'));
    expect(lastBound()).toBe('ddddddddddd');
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    bind.mockRestore();
    unbind.mockRestore();
  }
});

it('records a load that fails before its metadata', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { VireoPlayRuntime: Runtime } = await import('../../core/runtime/vireoplay-runtime.js');
  const states: string[] = [];
  const start = vi.spyOn(Runtime.prototype, 'start').mockImplementation(async function (this: InstanceType<typeof Runtime>) {
    this.playback.on('stateChanged', ({ current }) => states.push(`${current.phase}:${current.errorCode ?? ''}`));
  });
  const video = Object.assign(videoFixture(), { readyState: 0 });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states).toEqual([]);
    // An image error is not a playback error.
    doc.dispatchEvent(eventFrom('error', { complete: true }));
    expect(states).toEqual([]);
    Object.assign(video, { error: { code: 4 } });
    doc.dispatchEvent(eventFrom('error', video));
    expect(states.at(-1)).toBe('error:4');
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    start.mockRestore();
  }
});

it('reports a seek as not done once no video is bound', async () => {
  const runtime = new VireoPlayRuntime();
  await runtime.start();
  const video = videoFixture();
  try {
    runtime.player.bind(video, { videoId: 'first' });
    expect(await runtime.commands.execute('playback.seekBy', 10)).toMatchObject({ handled: true, result: true });
    expect(video.currentTime).toBe(10);
    runtime.player.unbind();
    expect(await runtime.commands.execute('playback.seekBy', 10)).toMatchObject({ handled: true, result: false });
    expect(video.currentTime).toBe(10);
  } finally {
    await runtime.dispose();
  }
});

it('keeps working when the player API throws, and binds once it answers again', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { MediaSessionBinding } = await import('../../core/runtime/media-session-binding.js');
  const bind = vi.spyOn(MediaSessionBinding.prototype, 'bind');
  const video = videoFixture();
  let broken = true;
  Object.assign(video, {
    closest: () => ({
      getVideoData: () => {
        if (broken) throw new Error('player not ready');
        return { video_id: 'aaaaaaaaaaa' };
      },
      getStatsForNerds: () => {
        throw new Error('player not ready');
      },
    }),
  });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  try {
    activateTvDocument(view as unknown as Window);
    // The throwing reads count as no report: the video is bound by its route.
    await vi.waitFor(() => expect(bind).toHaveBeenCalledTimes(1));
    broken = false;
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    // The runtime is still running: the answering player now holds the binding back.
    expect(bind).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(new Event('playing'));
    expect(bind).toHaveBeenCalledTimes(1);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    bind.mockRestore();
  }
});

it('does not bind a quickly skipped video to the next route', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { MediaSessionBinding } = await import('../../core/runtime/media-session-binding.js');
  const bind = vi.spyOn(MediaSessionBinding.prototype, 'bind');
  const video = videoFixture();
  let reported = 'aaaaaaaaaaa';
  Object.assign(video, { closest: () => ({ getVideoData: () => ({ video_id: reported }) }) });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  const lastBound = () => bind.mock.calls.at(-1)?.[1]?.videoId;
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(bind).toHaveBeenCalledTimes(1));
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    view.location.href = 'https://www.youtube.com/tv#/watch?v=ccccccccccc';
    view.dispatchEvent(new Event('hashchange'));
    // The player has reached B while the route already asks for C.
    reported = 'bbbbbbbbbbb';
    doc.dispatchEvent(new Event('loadedmetadata'));
    expect(bind).toHaveBeenCalledTimes(1);
    reported = 'ccccccccccc';
    doc.dispatchEvent(new Event('loadedmetadata'));
    expect(lastBound()).toBe('ccccccccccc');
    // An id the route never showed, such as an ad's, does not hold binding back.
    view.location.href = 'https://www.youtube.com/tv#/watch?v=ddddddddddd';
    view.dispatchEvent(new Event('hashchange'));
    reported = 'adadadadada';
    doc.dispatchEvent(new Event('playing'));
    expect(lastBound()).toBe('ddddddddddd');
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    bind.mockRestore();
  }
});

it('records the failure of the next video while the player still reports the previous one', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { VireoPlayRuntime: Runtime } = await import('../../core/runtime/vireoplay-runtime.js');
  const states: string[] = [];
  const start = Runtime.prototype.start;
  const spy = vi.spyOn(Runtime.prototype, 'start').mockImplementation(function (this: InstanceType<typeof Runtime>) {
    this.playback.on('stateChanged', ({ current }) =>
      states.push(`${current.videoId ?? '-'}:${current.phase}:${current.errorCode ?? ''}`));
    return start.call(this);
  });
  const video = videoFixture();
  Object.assign(video, { closest: () => ({ getVideoData: () => ({ video_id: 'aaaaaaaaaaa' }) }) });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(states.at(-1)).toBe('aaaaaaaaaaa:playing:'));
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    expect(states.at(-1)).toBe('-:idle:');
    Object.assign(video, { readyState: 0, error: { code: 2 } });
    doc.dispatchEvent(eventFrom('error', video));
    expect(states.at(-1)).toBe('bbbbbbbbbbb:error:2');
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    spy.mockRestore();
  }
});

it('leaves the error phase when the player recovers in place, and seeks again', async () => {
  const runtime = new VireoPlayRuntime();
  await runtime.start();
  const video = videoFixture();
  try {
    runtime.player.bind(video, { videoId: 'retryVid001' });
    Object.assign(video, { error: { code: 2 } });
    video.dispatchEvent(new Event('error'));
    expect(runtime.playback.getSnapshot()).toMatchObject({ phase: 'error', errorCode: '2' });
    expect(await runtime.commands.execute('playback.seekBy', 15)).toMatchObject({ result: false });

    Object.assign(video, { error: null, paused: false });
    video.dispatchEvent(new Event('playing'));
    expect(runtime.playback.getSnapshot()).toMatchObject({ phase: 'playing', errorCode: null });
    expect(await runtime.commands.execute('playback.seekBy', 15)).toMatchObject({ result: true });
    expect(video.currentTime).toBe(15);
  } finally {
    await runtime.dispose();
  }
});

it('reads the player API from an ancestor without the player class markers', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { MediaSessionBinding } = await import('../../core/runtime/media-session-binding.js');
  const bind = vi.spyOn(MediaSessionBinding.prototype, 'bind');
  const video = videoFixture();
  const container = { parentElement: null, getVideoData: () => ({ video_id: 'aaaaaaaaaaa' }) };
  Object.assign(video, { closest: () => null, parentElement: { parentElement: container } });
  const { view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(bind).toHaveBeenCalledTimes(1));
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    // The container reports that the element still holds A.
    expect(bind).toHaveBeenCalledTimes(1);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    bind.mockRestore();
  }
});

it('applies a remembered channel speed when metadata arrives in the same session', async () => {
  const runtime = new VireoPlayRuntime();
  await runtime.start();
  try {
    await runtime.smartSpeed.setPlaybackRate(1.5, 'channel');
    const video = videoFixture();
    runtime.player.bind(video, { videoId: 'abcDEF12345' });
    const sessionId = runtime.playback.getSnapshot().sessionId;
    runtime.player.bind(video, { videoId: 'abcDEF12345', channelId: 'channel' });
    expect(runtime.playback.getSnapshot().sessionId).toBe(sessionId);
    expect(video.playbackRate).toBe(1.5);
  } finally {
    await runtime.dispose();
  }
});

it('cancels pending sponsor skips when late metadata identifies an exempt channel', async () => {
  const seek = vi.fn();
  const fetchFn = vi.fn(async () => new Response(JSON.stringify([{
    videoID: 'abcDEF12345',
    segments: [{ UUID: 'sponsor-1', category: 'sponsor', actionType: 'skip', segment: [10, 20] }],
  }])));
  const timers = new Set<() => void>();
  const runtime = new VireoPlayRuntime({
    fetchFn, onSeekTo: seek,
    scheduler: {
      nowMs: () => 0,
      setTimer: (callback) => { timers.add(callback); return callback; },
      clearTimer: (handle) => { timers.delete(handle as () => void); },
    },
  });
  await runtime.start();
  try {
    await runtime.config.update((current) => ({
      ...current,
      smartSkip: { ...current.smartSkip, enabled: true, channelAllowlist: ['channel'],
        categoryPolicies: { ...current.smartSkip.categoryPolicies, sponsor: 'auto' } },
    }));
    const video = videoFixture();
    runtime.player.bind(video, { videoId: 'abcDEF12345', channelId: 'other-channel' });
    const sessionId = runtime.playback.getSnapshot().sessionId;
    await vi.waitFor(() => expect(timers.size).toBe(1));
    const stale = [...timers][0];
    runtime.player.bind(video, { videoId: 'abcDEF12345', channelId: 'channel' });
    expect(runtime.playback.getSnapshot().sessionId).toBe(sessionId);
    expect(timers.size).toBe(0);
    stale?.();
    expect(seek).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.dispose();
  }
});

it.each([
  { channelId: 'channel', shouldSkip: false },
  { channelId: 'other-channel', shouldSkip: true },
])('waits for channel identity before an immediate skip ($channelId)', async ({ channelId, shouldSkip }) => {
  const seek = vi.fn();
  const fetchFn = vi.fn(async () => new Response(JSON.stringify([{
    videoID: 'abcDEF12345',
    segments: [{ UUID: 'sponsor-1', category: 'sponsor', actionType: 'skip', segment: [0, 20] }],
  }])));
  const runtime = new VireoPlayRuntime({ fetchFn, onSeekTo: seek });
  await runtime.start();
  try {
    await runtime.config.update((current) => ({
      ...current,
      smartSkip: { ...current.smartSkip, enabled: true, channelAllowlist: ['channel'],
        categoryPolicies: { ...current.smartSkip.categoryPolicies, sponsor: 'auto' } },
    }));
    const video = videoFixture();
    runtime.player.bind(video, { videoId: 'abcDEF12345' });
    const sessionId = runtime.playback.getSnapshot().sessionId;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchFn).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();

    runtime.player.bind(video, { videoId: 'abcDEF12345', channelId });
    expect(runtime.playback.getSnapshot().sessionId).toBe(sessionId);
    if (shouldSkip) {
      await vi.waitFor(() => expect(seek).toHaveBeenCalledWith(20, sessionId));
      expect(fetchFn).toHaveBeenCalledTimes(1);
    } else {
      expect(fetchFn).not.toHaveBeenCalled();
      expect(seek).not.toHaveBeenCalled();
    }
  } finally {
    await runtime.dispose();
  }
});

it('measures the frame rate once more when the first try found no value', async () => {
  // Audit 2026-12-16 (H04): a session was marked measured before any value, so stats that were not
  // ready at loadedmetadata left the video without a frame rate request.
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { FluxDisplayModule } = await import('../../modules/display/flux-display.js');
  const wants = vi.spyOn(FluxDisplayModule.prototype, 'wantsVideoFrameRate').mockReturnValue(true);
  const apply = vi.spyOn(FluxDisplayModule.prototype, 'applyVideoFrameRate').mockResolvedValue(true);
  const video = videoFixture();
  let resolution = '';
  const stats = vi.fn(() => ({ resolution }));
  Object.assign(video, { closest: () => ({ getStatsForNerds: stats }) });
  const { doc, view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  Object.assign(doc, { querySelector: () => null });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(stats).toHaveBeenCalledTimes(1));
    resolution = '1920x1080@24';
    doc.dispatchEvent(new Event('playing'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]).toBe(24);
    doc.dispatchEvent(new Event('playing'));
    expect(stats).toHaveBeenCalledTimes(2);

    // Still no value on the second try: no third read for the same video.
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    resolution = '';
    view.dispatchEvent(new Event('hashchange'));
    doc.dispatchEvent(new Event('playing'));
    doc.dispatchEvent(new Event('playing'));
    doc.dispatchEvent(new Event('playing'));
    expect(stats).toHaveBeenCalledTimes(4);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    wants.mockRestore();
    apply.mockRestore();
  }
});

it('measures again at once when the frame callbacks ran out during a buffering start', async () => {
  // Audit of PR 192 (H04): the retry waited for a loadedmetadata or playing event that a video
  // already playing may never send.
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { FluxDisplayModule } = await import('../../modules/display/flux-display.js');
  const wants = vi.spyOn(FluxDisplayModule.prototype, 'wantsVideoFrameRate').mockReturnValue(true);
  const apply = vi.spyOn(FluxDisplayModule.prototype, 'applyVideoFrameRate').mockResolvedValue(true);
  const video = videoFixture();
  const callbacks: Array<(now: number, meta: { mediaTime: number; presentedFrames?: number }) => void> = [];
  Object.assign(video, {
    closest: () => ({ getStatsForNerds: () => ({ resolution: '' }) }),
    requestVideoFrameCallback: (cb: (typeof callbacks)[number]) => {
      registered += 1;
      return callbacks.push(cb);
    },
    cancelVideoFrameCallback: () => undefined,
    readyState: 2,
  });
  const { view } = watchDocument(video, 'https://www.youtube.com/tv#/watch?v=aaaaaaaaaaa');
  Object.assign(view.document, { querySelector: () => null });
  let registered = 0;
  // Each registered callback runs once, as with a real video frame.
  const frame = (index: number) => {
    const callback = callbacks.shift();
    callback?.(0, { mediaTime: index / 25, presentedFrames: index });
  };
  try {
    activateTvDocument(view as unknown as Window);
    // readyState 2 does not bind; the video becomes ready and keeps buffering frames.
    Object.assign(video, { readyState: 4 });
    view.document.dispatchEvent(new Event('playing'));
    await vi.waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    Object.assign(video, { readyState: 2 });
    for (let index = 0; index < 49; index += 1) frame(index);
    // No event follows: the second measurement started by itself.
    expect(callbacks).toHaveLength(1);
    Object.assign(video, { readyState: 4 });
    for (let index = 0; index < 20 && callbacks.length > 0; index += 1) frame(index);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]).toBeCloseTo(25);

    expect(callbacks).toHaveLength(0);
    expect(registered).toBeGreaterThan(49);

    // Next video: both rounds run out while buffering, and no third round starts.
    apply.mockClear();
    view.location.href = 'https://www.youtube.com/tv#/watch?v=bbbbbbbbbbb';
    view.dispatchEvent(new Event('hashchange'));
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    Object.assign(video, { readyState: 2 });
    for (let round = 0; round < 3; round += 1) {
      for (let index = 0; index < 49 && callbacks.length > 0; index += 1) frame(index);
    }
    expect(callbacks).toHaveLength(0);
    expect(apply).not.toHaveBeenCalled();
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    wants.mockRestore();
    apply.mockRestore();
  }
});

it.each(['2160p', '144p'] as const)('restores %s and HDR from either storage copy', async (preferredQuality) => {
  const { ConfigurationStore, InMemoryStorageAdapter, MirroredSettingsStorage } = await import('../../core/configuration/configuration-store.js');
  let snapshot = '';
  const mirror = { read: () => snapshot, write: (value: string) => { snapshot = value; return true; } };
  const primary = new InMemoryStorageAdapter();
  const storage = new MirroredSettingsStorage(primary, mirror);
  const store = new ConfigurationStore(storage);
  await store.update((s) => ({
    ...s, smartSpeed: { ...s.smartSpeed, preferredQuality, preferHdr: true },
  }));
  storage.flush();
  const recovered = new MirroredSettingsStorage(new InMemoryStorageAdapter(), mirror);
  for (const source of [primary, recovered]) {
    expect((await new ConfigurationStore(source).load()).smartSpeed).toMatchObject({
      preferredQuality, preferHdr: true,
    });
  }
});

it('uses only current HDR levels in Auto and keeps a chosen maximum on resume', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const get = ConfigurationStore.prototype.get;
  let preferredQuality: '2160p' | '1440p' | 'auto' = 'auto';
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const s = get.call(this);
    return { ...s, smartSpeed: { ...s.smartSpeed, preferHdr: true, preferredQuality } };
  });
  const video = videoFixture();
  let supportsHdr = true;
  let mixed = false;
  let height = 2160;
  const player = {
    setPlaybackQualityRange: vi.fn(),
    getPlayerResponse: () => ({
      videoDetails: { videoId: 'abcDEF12345' },
      streamingData: { adaptiveFormats: [
        { quality: 'hd2160', qualityLabel: '2160p' },
        { quality: 'hd1080', qualityLabel: '1080p60 HDR' },
        ...(mixed ? [{ quality: 'hd1080', qualityLabel: '1080p60' }] : []),
      ] },
    }),
  };
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ supportsHdr, displayMode: { width: 3840, height } }),
    },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    const calls = player.setPlaybackQualityRange.mock.calls;
    await vi.waitFor(() => expect(calls).toEqual([['tiny', 'hd1080']]));
    doc.dispatchEvent(new Event('playing'));
    expect(calls).toHaveLength(1);
    mixed = true;
    doc.dispatchEvent(new Event('playing'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd2160']);
    // A chosen level is a maximum the player adapts below, whatever the output mode.
    preferredQuality = '1440p';
    doc.dispatchEvent(new Event('playing'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd1440']);
    height = 1080;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd1440']);
    height = 2160;
    mixed = false;
    preferredQuality = 'auto';
    supportsHdr = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd2160']);
    supportsHdr = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd1080']);
    view.location.href = 'https://www.youtube.com/tv#/watch?v=xyzDEF12345';
    view.dispatchEvent(new Event('hashchange'));
    expect(calls.at(-1)).toEqual(['tiny', 'hd2160']);
    preferredQuality = '2160p';
    doc.dispatchEvent(new Event('playing'));
    supportsHdr = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(calls.slice(-2)).toEqual([['tiny', 'hd2160'], ['tiny', 'hd2160']]);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('sends the restored channel choice once through the document bridge', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const config = new ConfigurationStore();
  await config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, audioChannels: '5.1', audioCodec: 'eac3', audioBitrate: 'highest' } }));
  const setAudioPreference = vi.fn(() => true);
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementsByTagName: () => ({ length: 0 }), querySelector: () => null,
  });
  const view = Object.assign(new EventTarget(), {
    location: new URL('https://www.youtube.com/tv#/home'), document: doc,
    VireoPlayNativeBridge: {
      readSettingsSnapshot: () => JSON.stringify(config.get()),
      storeSettingsSnapshot: () => true,
      setAudioPreference,
    },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(setAudioPreference.mock.calls).toEqual([['5.1:eac3:highest']]));
    doc.dispatchEvent(new Event('playing'));
    expect(setAudioPreference).toHaveBeenCalledTimes(1);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('sends Prefer HDR to native at any quality only when the TV supports HDR', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  for (const [supportsHdr, expected] of [[true, 'vp9:hdr'], [false, 'vp9']] as const) {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: '1080p', preferHdr: true, preferredCodec: 'vp9' } }));
    const setVideoCodecPreference = vi.fn(() => true);
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible', getElementsByTagName: () => ({ length: 0 }), querySelector: () => null,
    });
    const view = Object.assign(new EventTarget(), {
      location: new URL('https://www.youtube.com/tv#/home'), document: doc,
      VireoPlayNativeBridge: {
        readSettingsSnapshot: () => JSON.stringify(config.get()),
        storeSettingsSnapshot: () => true,
        getDeviceCapabilitiesJson: () => JSON.stringify({ hardwareVideoCodecs: ['vp9', 'avc'], supportsHdr }),
        setVideoCodecPreference,
      },
    });
    Object.assign(view, { top: view });
    try {
      activateTvDocument(view as unknown as Window);
      await vi.waitFor(() => expect(setVideoCodecPreference.mock.calls).toEqual([[expected]]));
    } finally {
      view.dispatchEvent(new Event('pagehide'));
    }
  }
});

it('shows the playing audio only while its switch is on', async () => {
  const getPlayingAudio = vi.fn(() => 'E-AC-3 5.1');
  const runtime = new VireoPlayRuntime({ document: null, getPlayingAudio });
  await runtime.start();
  try {
    const hud = vi.spyOn(runtime.ui, 'updatePlayerHud');
    const video = Object.assign(videoFixture(), { videoWidth: 1920, videoHeight: 1080 });
    runtime.player.bind(video, { videoId: 'first' });
    expect(hud.mock.calls.at(-1)?.[0].audioLabel).toBeNull();
    expect(getPlayingAudio).not.toHaveBeenCalled();
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, showAudio: true } }));
    expect(hud.mock.calls.at(-1)?.[0]).toMatchObject({ audioLabel: 'E-AC-3 5.1', qualityLabel: null });
    expect(getPlayingAudio).toHaveBeenLastCalledWith(video, 'first');
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, showAudio: false } }));
    expect(hud.mock.calls.at(-1)?.[0].audioLabel).toBeNull();
  } finally {
    await runtime.dispose();
  }
});

it('keeps the HUD clear of the client screens: watch route, playing and a resting remote', async () => {
  // Owner device photos (0.1.16): the resolution HUD stayed over the home rows while a preview
  // played and over the watch-next shelf while the player controls were open.
  vi.useFakeTimers();
  const { PLAYER_HUD_REST_MS } = await import('../../core/runtime/vireoplay-runtime.js');
  const runtime = new VireoPlayRuntime({ document: null });
  await runtime.start();
  try {
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, showResolution: true } }));
    const hud = vi.spyOn(runtime.ui, 'updatePlayerHud');
    const active = (): boolean | undefined => hud.mock.calls.at(-1)?.[0].active;
    const video = Object.assign(videoFixture(), { videoWidth: 3840, videoHeight: 2160 });
    runtime.player.bind(video, { videoId: 'first' });
    video.dispatchEvent(new Event('playing'));
    expect(active()).toBe(true);

    runtime.setPlayerHudRoute(false);
    expect(active()).toBe(false);
    runtime.setPlayerHudRoute(true);
    expect(active()).toBe(true);

    runtime.notePlayerHudInput();
    expect(active()).toBe(false);
    vi.advanceTimersByTime(PLAYER_HUD_REST_MS - 1);
    runtime.notePlayerHudInput();
    vi.advanceTimersByTime(PLAYER_HUD_REST_MS - 1);
    expect(active()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(active()).toBe(true);

    video.dispatchEvent(new Event('pause'));
    expect(runtime.playback.getSnapshot().phase).toBe('paused');
    expect(active()).toBe(false);
  } finally {
    await runtime.dispose();
    vi.useRealTimers();
  }
});

it('shows intrinsic video dimensions on resize, never the requested quality or stale video', async () => {
  const runtime = new VireoPlayRuntime({ document: null });
  await runtime.start();
  try {
    await runtime.config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: '2160p' } }));
    const hud = vi.spyOn(runtime.ui, 'updatePlayerHud');
    const video = Object.assign(videoFixture(), { videoWidth: 1920, videoHeight: 1080 });
    runtime.player.bind(video, { videoId: 'first' });
    // A fixed quality alone no longer shows the resolution: only the on-screen switch does.
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBeNull();
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, showResolution: true } }));
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBe('1920×1080');
    Object.assign(video, { videoWidth: 1280, videoHeight: 720 });
    video.dispatchEvent(new Event('resize'));
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBe('1280×720');
    runtime.player.bind(videoFixture(), { videoId: 'next' });
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBeNull();
    hud.mockClear();
    video.dispatchEvent(new Event('resize'));
    expect(hud).not.toHaveBeenCalled();
    // In Auto too, and switching it off hides it again.
    await runtime.config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: 'auto' } }));
    const third = Object.assign(videoFixture(), { videoWidth: 3840, videoHeight: 2160 });
    runtime.player.bind(third, { videoId: 'third' });
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBe('3840×2160');
    await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, showResolution: false } }));
    expect(hud.mock.calls.at(-1)?.[0].qualityLabel).toBeNull();
  } finally {
    await runtime.dispose();
  }
});

it.each(['stall', 'drops', 'progress', 'pause', 'dispose', 'seek'] as const)(
  'bounds fixed playback recovery on %s and keeps the FPS preference', async (scenario) => {
    const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
    const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
    const read = ConfigurationStore.prototype.get;
    const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
      this: InstanceType<typeof ConfigurationStore>,
    ) {
      const current = read.call(this);
      return { ...current, smartSpeed: { ...current.smartSpeed, preferredQuality: '4320p', videoFpsLimit: '30' } };
    });
    const video = videoFixture();
    const player = {
      setPlaybackQualityRange: vi.fn(),
      getAvailableQualityLevels: () => ['hd1080', 'hd2160', 'hd720'],
      getPlayerResponse: () => ({
        videoDetails: { videoId: 'abcDEF12345' },
        streamingData: { adaptiveFormats: [
          { quality: 'hd2160', fps: 30, mimeType: 'video/webm' },
          { quality: 'hd2160', fps: 60, mimeType: 'video/webm' },
          { quality: 'hd1080', fps: 30, mimeType: 'video/webm' },
        ] },
      }),
    };
    let frames = 0;
    let drops = 0;
    Object.assign(video, {
      closest: () => player,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: frames, droppedVideoFrames: drops }),
    });
    const doc = Object.assign(new EventTarget(), {
      getElementsByTagName: () => ({ length: 1, item: () => video }),
      getElementById: () => player, querySelector: () => player,
    });
    const view = Object.assign(new EventTarget(), {
      location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    });
    Object.assign(view, { top: view });
    const send = (name: string) => doc.dispatchEvent(Object.defineProperty(new Event(name), 'target', { value: video }));
    vi.useFakeTimers();
    try {
      activateTvDocument(view as unknown as Window);
      await vi.advanceTimersByTimeAsync(50);
      expect(player.setPlaybackQualityRange.mock.calls).toEqual([['hd1080', 'hd1080']]);
      send('waiting');
      send('stalled');
      if (scenario === 'dispose') view.dispatchEvent(new Event('pagehide'));
      if (scenario === 'pause') send('pause');
      if (scenario === 'seek') send('seeking');
      if (scenario === 'progress' || scenario === 'drops') {
        frames = 200;
        drops = scenario === 'drops' ? 40 : 1;
        video.currentTime = 7;
      }
      await vi.advanceTimersByTimeAsync(7500);
      expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      send('playing');
      if (scenario === 'stall' || scenario === 'drops') {
        expect(player.setPlaybackQualityRange.mock.calls).toEqual([['hd1080', 'hd1080'], ['tiny', 'hd1080']]);
        send('waiting');
        await vi.advanceTimersByTimeAsync(9000);
        expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(2);
      } else {
        expect(player.setPlaybackQualityRange).toHaveBeenCalledTimes(1);
      }
    } finally {
      view.dispatchEvent(new Event('pagehide'));
      vi.useRealTimers();
      config.mockRestore();
    }
  },
);

it.each(['earlyFormats', 'licenseInfos', 'drmParams', 'drmFamilies', 'mediaKeys', 'encrypted', 'waitingforkey'])(
  'leaves protected playback to the player on %s and resumes preferences on the next clear title',
  async (marker) => {
    const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
    const audio = vi.spyOn(VireoPlayRuntime.prototype, 'applyOriginalAudio');
    const { FluxDisplayModule } = await import('../../modules/display/flux-display.js');
    const wantsRate = vi.spyOn(FluxDisplayModule.prototype, 'wantsVideoFrameRate').mockReturnValue(true);
    const frameRate = vi.spyOn(FluxDisplayModule.prototype, 'applyVideoFrameRate').mockResolvedValue(true);
    const video = videoFixture();
    let videoId = 'abcDEF12345';
    let streamingData: Record<string, unknown> = {};
    const player = {
      setPlaybackQualityRange: vi.fn(),
      getPlayerResponse: () => ({ videoDetails: { videoId }, streamingData }),
      getStatsForNerds: () => ({ resolution: '1920x1080@24' }),
    };
    Object.assign(video, { closest: () => player });
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      getElementsByTagName: () => ({ length: 1, item: () => video }),
      querySelector: () => player, getElementById: () => player,
    });
    const view = Object.assign(new EventTarget(), {
      location: { get href() { return 'https://www.youtube.com/tv#/watch?v=' + videoId; } }, document: doc,
      VireoPlayNativeBridge: {
        getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 1920, height: 1080 } }),
      },
    });
    const saved = JSON.stringify({ schemaVersion: 6, smartSpeed: { defaultRate: 1.5 } });
    Object.assign(view, {
      top: view,
      localStorage: { getItem: (key: string) => key === 'vireoplay.settings' ? saved : null, setItem: vi.fn(), removeItem: vi.fn() },
    });
    try {
      activateTvDocument(view as unknown as Window);
      await vi.waitFor(() => expect(player.setPlaybackQualityRange).toHaveBeenCalled());
      await vi.waitFor(() => expect(video.playbackRate).toBe(1.5));
      expect(frameRate).toHaveBeenCalled();
      audio.mockClear();
      frameRate.mockClear();
      if (marker === 'encrypted' || marker === 'waitingforkey') {
        doc.dispatchEvent(Object.defineProperty(new Event(marker), 'target', { value: video }));
      } else {
        videoId = 'newDEF12345';
        if (marker === 'earlyFormats') {
          Object.assign(video, { readyState: 0 });
          streamingData = { formats: [{ drmFamilies: ['WIDEVINE'] }] };
          view.dispatchEvent(new Event('hashchange'));
          streamingData = {};
          Object.assign(video, { readyState: 4 });
        } else if (marker === 'mediaKeys') Object.assign(video, { mediaKeys: {} });
        else streamingData = marker === 'drmFamilies' ? { adaptiveFormats: [{ drmFamilies: [1] }] } : { [marker]: [] };
        doc.dispatchEvent(new Event('loadedmetadata'));
      }
      streamingData = {};
      doc.dispatchEvent(new Event('playing'));
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(audio).not.toHaveBeenCalled();
      expect(frameRate).not.toHaveBeenCalled();
      expect([video.playbackRate, video.defaultPlaybackRate]).toEqual([1, 1]);
      // A speed chosen in the player stays.
      Object.assign(video, { playbackRate: 1.25 });
      video.dispatchEvent(new Event('ratechange'));
      doc.dispatchEvent(new Event('playing'));
      expect(video.playbackRate).toBe(1.25);
      expect(player.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd1080'], ['auto', 'auto']]);
      Object.assign(video, { mediaKeys: null });
      videoId = 'xyzDEF12345';
      doc.dispatchEvent(new Event('playing'));
      expect(player.setPlaybackQualityRange.mock.calls.at(-1)).toEqual(['tiny', 'hd1080']);
      expect(audio).toHaveBeenCalledOnce();
      expect(video.playbackRate).toBe(1.5);
      expect(frameRate).toHaveBeenCalled();
    } finally {
      view.dispatchEvent(new Event('pagehide'));
      audio.mockRestore();
      wantsRate.mockRestore();
      frameRate.mockRestore();
    }
  },
);

it.each([false, true])(
  'decides protection from DRM markers alone on an oversized format list (drmFamilies %s)',
  async (drm) => {
    const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
    const video = videoFixture();
    const formats: Record<string, unknown>[] = Array.from({ length: 200 }, (_, itag) => ({ itag }));
    if (drm) formats[150] = { itag: 150, drmFamilies: ['WIDEVINE'] };
    const streamingData = { adaptiveFormats: formats };
    const player = {
      setPlaybackQualityRange: vi.fn(),
      getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' }, streamingData }),
    };
    Object.assign(video, { closest: () => player });
    const doc = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      getElementsByTagName: () => ({ length: 1, item: () => video }),
      querySelector: () => player, getElementById: () => player,
    });
    const view = Object.assign(new EventTarget(), {
      location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
      VireoPlayNativeBridge: {
        getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 1920, height: 1080 } }),
      },
    });
    Object.assign(view, { top: view });
    const bind = vi.spyOn(VireoPlayRuntime.prototype, 'syncPlayerHud');
    try {
      activateTvDocument(view as unknown as Window);
      await vi.waitFor(() => expect(bind).toHaveBeenCalled());
      doc.dispatchEvent(new Event('playing'));
      expect(player.setPlaybackQualityRange.mock.calls).toEqual(drm ? [] : [['tiny', 'hd1080']]);
    } finally {
      view.dispatchEvent(new Event('pagehide'));
      bind.mockRestore();
    }
  },
);

it('reads HDR levels and audio formats from a large clear list and bounds an oversized one', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument, availableAudioFormats } = await import('../../core/runtime/tv-document.js');
  const get = ConfigurationStore.prototype.get;
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const s = get.call(this);
    return { ...s, smartSpeed: { ...s.smartSpeed, preferHdr: true, preferredQuality: 'auto' } };
  });
  // Dubbed titles add audio formats per language; 300 entries exceed the previous 128 bound.
  const dubbed = Array.from({ length: 298 }, (_, i) => ({
    itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2, bitrate: 128000 + i,
  }));
  const formats: Record<string, unknown>[] = [
    { quality: 'hd2160', qualityLabel: '2160p' },
    { quality: 'hd1080', qualityLabel: '1080p60 HDR' },
    ...dubbed,
  ];
  expect(availableAudioFormats({ adaptiveFormats: formats })).toEqual(['Opus 2.0']);
  expect(availableAudioFormats({ adaptiveFormats: [...formats, ...dubbed] })).toEqual([]);
  const video = videoFixture();
  const player = {
    setPlaybackQualityRange: vi.fn(),
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' }, streamingData: { adaptiveFormats: formats } }),
  };
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ supportsHdr: true, displayMode: { width: 3840, height: 2160 } }),
    },
  });
  Object.assign(view, { top: view });
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(player.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd1080']]));
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('remembers encryption before binding without writing even an automatic range on a fresh player', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = videoFixture();
  const player = { setPlaybackQualityRange: vi.fn() };
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player, getElementById: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 1920, height: 1080 } }),
    },
  });
  Object.assign(view, { top: view });
  const bind = vi.spyOn(VireoPlayRuntime.prototype, 'syncPlayerHud');
  try {
    activateTvDocument(view as unknown as Window);
    doc.dispatchEvent(Object.defineProperty(new Event('encrypted'), 'target', { value: video }));
    await vi.waitFor(() => expect(bind).toHaveBeenCalled());
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange).not.toHaveBeenCalled();
    view.location.href = 'https://www.youtube.com/tv#/watch?v=xyzDEF12345';
    doc.dispatchEvent(Object.defineProperty(new Event('encrypted'), 'target', { value: videoFixture() }));
    doc.dispatchEvent(new Event('playing'));
    expect(player.setPlaybackQualityRange.mock.calls).toEqual([['tiny', 'hd1080']]);
  } finally {
    view.dispatchEvent(new Event('pagehide'));
    bind.mockRestore();
  }
});

async function fixedQualityDocument() {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const read = ConfigurationStore.prototype.get;
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const current = read.call(this);
    return { ...current, smartSpeed: { ...current.smartSpeed, preferredQuality: '2160p' } };
  });
  const video = Object.assign(videoFixture(), { readyState: 0, tagName: 'VIDEO', isConnected: true });
  const title = { id: 'abcDEF12345', streamingData: {} as Record<string, unknown> };
  const player = Object.assign(new EventTarget(), {
    setPlaybackQualityRange: vi.fn(),
    getAvailableQualityLevels: () => ['hd2160', 'hd1080'],
    getPlayerResponse: () => ({ videoDetails: { videoId: title.id }, streamingData: title.streamingData }),
    querySelector: () => video,
  });
  Object.assign(video, { closest: () => player });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    getElementsByTagName: () => ({ length: 1, item: () => video }),
    querySelector: () => player, getElementById: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { get href() { return 'https://www.youtube.com/tv#/watch?v=' + title.id; } }, document: doc,
  });
  Object.assign(view, { top: view });
  vi.useFakeTimers();
  activateTvDocument(view as unknown as Window);
  await vi.advanceTimersByTimeAsync(50);
  return {
    video, title, player, view, calls: player.setPlaybackQualityRange.mock.calls,
    send: (name: string) => doc.dispatchEvent(Object.defineProperty(new Event(name), 'target', { value: video })),
    dispose: () => {
      view.dispatchEvent(new Event('pagehide'));
      vi.useRealTimers();
      config.mockRestore();
    },
  };
}

it('sets a clear title and frees a protected one before the first metadata', async () => {
  const page = await fixedQualityDocument();
  try {
    expect(page.calls).toEqual([]);
    page.player.dispatchEvent(new Event('onPlaybackQualityChange'));
    expect(page.calls).toEqual([['hd2160', 'hd2160']]);
    page.title.id = 'newDEF12345';
    page.title.streamingData = { adaptiveFormats: [{ drmFamilies: ['WIDEVINE'] }] };
    page.view.dispatchEvent(new Event('hashchange'));
    page.player.dispatchEvent(new Event('onPlaybackQualityChange'));
    expect(page.calls).toEqual([['hd2160', 'hd2160'], ['auto', 'auto']]);
    page.send('loadstart');
    await vi.advanceTimersByTimeAsync(9000);
    expect(page.calls).toHaveLength(2);
  } finally {
    page.dispose();
  }
});

it('lets a title that never starts at the fixed quality adapt, also after its source reloads', async () => {
  const page = await fixedQualityDocument();
  try {
    page.player.dispatchEvent(new Event('videodatachange'));
    page.send('loadstart');
    await vi.advanceTimersByTimeAsync(7900);
    expect(page.calls).toEqual([['hd2160', 'hd2160']]);
    await vi.advanceTimersByTimeAsync(200);
    expect(page.calls.at(-1)).toEqual(['tiny', 'hd2160']);
    // The range change reloads the source: a new session of the same title keeps adapting.
    for (let reload = 0; reload < 2; reload += 1) {
      Object.assign(page.video, { readyState: 4 });
      page.send('loadedmetadata');
      page.video.dispatchEvent(new Event('emptied'));
    }
    expect(page.calls.slice(1).every(([min]) => min === 'tiny')).toBe(true);
    // The next title starts at the chosen quality again.
    page.title.id = 'newDEF12345';
    page.view.dispatchEvent(new Event('hashchange'));
    page.send('loadedmetadata');
    expect(page.calls.at(-1)).toEqual(['hd2160', 'hd2160']);
  } finally {
    page.dispose();
  }
});

it.each(['highlight', 'manual', 'expired'])('defers FluxSkip until content resumes (%s)', async (kind) => {
  let ad = true;
  const root = { classList: { contains: (name: string) => name === 'ad-showing' && ad } };
  const video = Object.assign(videoFixture(), { muted: false, closest: () => root });
  const manual = vi.fn();
  const runtime = new VireoPlayRuntime({
    onManualSkipPrompt: manual,
    fetchFn: async () => Response.json([{ videoID: 'abcDEF12345', segments: [
      { UUID: 'poi', category: 'poi_highlight', actionType: 'poi', segment: [60, 60] },
      ...(kind === 'highlight' ? [] : [{ UUID: 'intro', category: 'intro', actionType: 'skip', segment: [0, 8] }]),
    ] }]),
  });
  await runtime.start();
  try {
    const highlight = vi.spyOn(runtime.ui, 'showSkipPrompt').mockImplementation(() => {});
    await runtime.config.update((c) => ({
      ...c, contentFilter: { ...c.contentFilter, enabled: true, fastForwardPlayerAds: true },
      smartSkip: { ...c.smartSkip, enabled: true, highlight: true,
        categoryPolicies: { ...c.smartSkip.categoryPolicies, intro: 'manual' } },
    }));
    runtime.player.bind(video, { videoId: 'abcDEF12345' });
    await vi.waitFor(() => expect(runtime.smartSkip.canGoToHighlight()).toBe(true));
    expect(runtime.stitchedAds.isActive()).toBe(true);
    ad = false;
    runtime.stitchedAds.sync();
    video.dispatchEvent(new Event('ratechange'));
    expect(manual).not.toHaveBeenCalled();
    expect(highlight).not.toHaveBeenCalled();
    for (const time of kind === 'expired' ? [65, 66] : [1, 2]) {
      video.currentTime = time;
      video.dispatchEvent(new Event('timeupdate'));
    }
    expect(manual).toHaveBeenCalledTimes(kind === 'manual' ? 1 : 0);
    expect(highlight).toHaveBeenCalledTimes(kind === 'highlight' ? 1 : 0);
  } finally {
    await runtime.dispose();
  }
});

it('lowers a level the TV cannot decode at the chosen speed and returns to it at normal speed', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const video = Object.assign(videoFixture(), { closest: () => player, isConnected: true });
  const format = (quality: string, height: number, width: number) =>
    ({ quality, height, width, fps: 60, mimeType: 'video/webm; codecs="vp9"' });
  const player = {
    setPlaybackQualityRange: vi.fn(),
    getPlayerResponse: () => ({
      videoDetails: { videoId: 'abcDEF12345' },
      streamingData: { adaptiveFormats: [format('hd2160', 2160, 3840), format('hd1440', 1440, 2560)] },
    }),
  };
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }), querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    MediaSource: { isTypeSupported: (type: string) =>
      Number(/framerate=(\d+)/.exec(type)?.[1]) <= (type.includes('height=2160') ? 60 : 150) },
    VireoPlayNativeBridge: {
      getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode: { width: 3840, height: 2160 } }),
    },
  });
  Object.assign(view, { top: view });
  const calls = player.setPlaybackQualityRange.mock.calls;
  const setRate = (rate: number): void => {
    video.playbackRate = rate;
    doc.dispatchEvent(Object.defineProperty(new Event('ratechange'), 'target', { value: video }));
  };
  try {
    activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(calls).toEqual([['tiny', 'hd2160']]));
    vi.useFakeTimers();
    setRate(1.25);
    setRate(2);
    vi.advanceTimersByTime(1100);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(calls).toEqual([['tiny', 'hd2160'], ['tiny', 'hd1440']]);
    setRate(1);
    vi.advanceTimersByTime(1300);
    expect(calls.at(-1)).toEqual(['tiny', 'hd2160']);
    expect(calls).toHaveLength(3);
  } finally {
    vi.useRealTimers();
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('keeps watching a fixed level and lets it adapt when frames are lost later in the video', async () => {
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const get = ConfigurationStore.prototype.get;
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const s = get.call(this);
    return { ...s, smartSpeed: { ...s.smartSpeed, preferredQuality: '2160p' as const } };
  });
  const frames = { totalVideoFrames: 0, droppedVideoFrames: 0 };
  const video = Object.assign(videoFixture(), {
    closest: () => player, isConnected: true, getVideoPlaybackQuality: () => ({ ...frames }),
  });
  const player = {
    setPlaybackQualityRange: vi.fn(), getAvailableQualityLevels: () => ['hd2160', 'hd1080'],
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' } }),
  };
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }), querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  const calls = player.setPlaybackQualityRange.mock.calls;
  const play = (seconds: number, dropped: number): void => {
    video.currentTime += seconds;
    frames.totalVideoFrames += seconds * 60;
    frames.droppedVideoFrames += dropped;
    vi.advanceTimersByTime(seconds * 1000);
  };
  vi.useFakeTimers();
  try {
    activateTvDocument(view as unknown as Window);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([['hd2160', 'hd2160']]);
    play(8, 0);
    play(30, 0);
    play(30, 600); // one bad stretch is not a reason
    play(30, 0);
    play(30, 600);
    expect(calls).toHaveLength(1);
    play(30, 600);
    expect(calls).toEqual([['hd2160', 'hd2160'], ['tiny', 'hd2160']]);
  } finally {
    vi.useRealTimers();
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('gets the title on screen out of a load that never ends, and leaves ads and pauses alone', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const classes = new Set<string>();
  const player = {
    seekTo: vi.fn(), loadVideoById: vi.fn(),
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' } }),
    classList: { contains: (name: string) => classes.has(name) },
  };
  const video = Object.assign(videoFixture(), {
    closest: () => player, isConnected: true, parentElement: player, currentTime: 42,
  });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }), querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  const send = (name: string): void => {
    doc.dispatchEvent(Object.defineProperty(new Event(name), 'target', { value: video }));
  };
  const state = video as unknown as { readyState: number; paused: boolean };
  vi.useFakeTimers();
  try {
    activateTvDocument(view as unknown as Window);
    await vi.advanceTimersByTimeAsync(0);
    state.readyState = 2;
    classes.add('ad-showing');
    send('waiting');
    vi.advanceTimersByTime(30_000);
    classes.clear();
    send('waiting');
    vi.advanceTimersByTime(5000);
    state.paused = true;
    send('pause');
    vi.advanceTimersByTime(30_000);
    expect(player.seekTo).not.toHaveBeenCalled();
    state.paused = false;
    send('waiting');
    vi.advanceTimersByTime(12_000);
    expect(player.seekTo.mock.calls).toEqual([[42, true]]);
    expect(player.loadVideoById).not.toHaveBeenCalled();
    vi.advanceTimersByTime(12_000);
    expect(player.loadVideoById.mock.calls).toEqual([['abcDEF12345', 42]]);
  } finally {
    vi.useRealTimers();
    view.dispatchEvent(new Event('pagehide'));
  }
});

it('passes over an ad joined to the video with the position the player reports', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const { ConfigurationStore } = await import('../../core/configuration/configuration-store.js');
  const getConfig = ConfigurationStore.prototype.get;
  const config = vi.spyOn(ConfigurationStore.prototype, 'get').mockImplementation(function (
    this: InstanceType<typeof ConfigurationStore>,
  ) {
    const current = getConfig.call(this);
    return { ...current, contentFilter: { ...current.contentFilter, enabled: true } };
  });
  const player = {
    getStatsForNerds: () => ({ debug_info: 'SSAP, AD, 1 of 1' }),
    getProgressState: () => ({ current: video.currentTime, duration: 15, loaded: 15 }),
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345', lengthSeconds: '600' } }),
    classList: { contains: (name: string) => name === 'ad-showing' },
  };
  const video: ReturnType<typeof videoFixture> = Object.assign(videoFixture(), {
    closest: () => player, isConnected: true, parentElement: player, currentTime: 0, duration: 615,
  });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }), querySelector: () => player,
  });
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
  });
  Object.assign(view, { top: view });
  vi.useFakeTimers();
  try {
    activateTvDocument(view as unknown as Window);
    await vi.advanceTimersByTimeAsync(0);
    for (const time of [0.25, 0.75, 1.75]) {
      video.currentTime = time;
      video.dispatchEvent(new Event('timeupdate'));
    }
    expect(video.currentTime).toBe(15);
  } finally {
    vi.useRealTimers();
    view.dispatchEvent(new Event('pagehide'));
    config.mockRestore();
  }
});

it('reloads a stuck title with the client command when the player has no load method', async () => {
  const { activateTvDocument } = await import('../../core/runtime/tv-document.js');
  const player = {
    getPlayerResponse: () => ({ videoDetails: { videoId: 'abcDEF12345' } }),
    classList: { contains: () => false },
  };
  const seeks: number[] = [];
  const video = Object.assign(videoFixture(), {
    closest: () => player, isConnected: true, parentElement: player,
  });
  Object.defineProperty(video, 'currentTime', { get: () => 42.7, set: (value: number) => { seeks.push(value); } });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => player,
    getElementsByTagName: () => ({ length: 1, item: () => video }), querySelector: () => player,
  });
  const resolveCommand = vi.fn(() => true);
  const view = Object.assign(new EventTarget(), {
    location: { href: 'https://www.youtube.com/tv#/watch?v=abcDEF12345' }, document: doc,
    _yttv: { main: { instance: { resolveCommand } } },
  });
  Object.assign(doc, { defaultView: view });
  Object.assign(view, { top: view });
  vi.useFakeTimers();
  try {
    activateTvDocument(view as unknown as Window);
    await vi.advanceTimersByTimeAsync(0);
    (video as unknown as { readyState: number }).readyState = 2;
    doc.dispatchEvent(Object.defineProperty(new Event('waiting'), 'target', { value: video }));
    vi.advanceTimersByTime(12_000);
    expect(seeks).toEqual([42.7]);
    expect(resolveCommand).not.toHaveBeenCalled();
    vi.advanceTimersByTime(12_000);
    expect(resolveCommand.mock.calls).toEqual([[{ watchEndpoint: { videoId: 'abcDEF12345', startTimeSeconds: 42 } }]]);
  } finally {
    vi.useRealTimers();
    view.dispatchEvent(new Event('pagehide'));
  }
});
