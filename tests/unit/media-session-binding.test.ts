import { expect, it, vi } from 'vitest';
import { VireoFluxRuntime } from '../../core/runtime/vireoflux-runtime.js';

function videoFixture(): HTMLVideoElement {
  return Object.assign(new EventTarget(), {
    duration: 120, currentTime: 0, playbackRate: 1, defaultPlaybackRate: 1,
    readyState: 4, seeking: false, paused: false, ended: false, error: null,
  }) as HTMLVideoElement;
}

it('follows the bound video and ignores obsolete media events and seek commands', async () => {
  const runtime = new VireoFluxRuntime();
  await runtime.start();
  const first = videoFixture();
  const next = videoFixture();
  try {
    runtime.player.bind(first, { videoId: 'first' });
    const id = runtime.playback.getSnapshot().sessionId;
    runtime.player.bind(first, { videoId: 'first' });
    expect(runtime.playback.getSnapshot()).toMatchObject({ sessionId: id, phase: 'playing' });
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
