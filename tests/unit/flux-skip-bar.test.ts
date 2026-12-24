import { describe, expect, it, vi } from 'vitest';
import { markPlacement, FluxSkipBar, type BarMark } from '../../modules/playback/flux-skip-bar.js';

const MARKS: readonly BarMark[] = [
  { category: 'sponsor', startSec: 60, endSec: 120 },
  { category: 'outro', startSec: 560, endSec: 700 },
  { category: 'highlight', startSec: 300, endSec: null },
  { category: 'filler', startSec: 650, endSec: 660 },
];

describe('markPlacement', () => {
  it('places each part as a share of the video and ends the last one with it', () => {
    expect(markPlacement(MARKS, 600).map(({ mark, left, width }) => [mark.category, left, Number(width.toFixed(2))]))
      .toEqual([['sponsor', 10, 10], ['outro', (560 / 600) * 100, 6.67], ['highlight', 50, 0]]);
  });

  it('draws nothing without a finite length, as in a live stream', () => {
    for (const length of [null, 0, Number.NaN, Number.POSITIVE_INFINITY]) expect(markPlacement(MARKS, length)).toEqual([]);
  });
});

describe('FluxSkipBar', () => {
  it('does no page work without marks, and stops looking for the bar when they go', () => {
    const observers: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
    let frames: (() => void)[] = [];
    const querySelectorAll = vi.fn(() => []);
    const doc = {
      body: {},
      documentElement: { clientWidth: 1920 },
      querySelectorAll,
      defaultView: {
        requestAnimationFrame: (run: () => void) => frames.push(run),
        cancelAnimationFrame: () => { frames = []; },
        MutationObserver: class {
          public readonly observe = vi.fn();
          public readonly disconnect = vi.fn();
          public constructor() { observers.push(this); }
        },
      },
    } as unknown as Document;
    const flush = (): void => { for (const run of frames.splice(0)) run(); };
    const bar = new FluxSkipBar({ document: doc, isAdShowing: () => false });
    bar.onPlayback({ durationSec: 600 });
    expect(frames).toHaveLength(0);

    bar.setMarks(MARKS);
    bar.onPlayback({ durationSec: 600 });
    expect(frames).toHaveLength(1); // one pass per frame
    flush();
    expect(querySelectorAll).toHaveBeenCalled();
    expect(observers).toHaveLength(1);
    bar.onPlayback({ durationSec: 600 });
    flush();
    expect(observers).toHaveLength(1); // the same watch until the bar appears

    bar.setMarks([]);
    expect(observers[0]?.disconnect).toHaveBeenCalled();
    bar.onPlayback({ durationSec: 600 });
    expect(frames).toHaveLength(0);
    bar.dispose();
  });
});
