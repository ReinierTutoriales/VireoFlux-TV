import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelSequence } from '../../core/runtime/channel-sequence.js';

const CHANNEL = new URL('https://www.youtube.com/browse?c=UCabcdefghijklmnopqrstuv');
const id = (name: string): string => name.padEnd(11, '_');
const watch = (name: string, list?: string): URL =>
  new URL(`https://www.youtube.com/watch?v=${id(name)}${list ? `&list=${list}` : ''}`);

interface Card { tileRenderer: Record<string, unknown> }

function card(name: string, extra: Record<string, unknown> = {}): Card {
  return { tileRenderer: {
    metadata: { tileMetadataRenderer: { title: { simpleText: `Title ${name}` } } },
    onSelectCommand: { watchEndpoint: { videoId: id(name), ...extra } },
  } };
}

/** The elements the sequence reads: a tile in a row, in the page that keeps every row's data. */
function page(rows: Card[][], row: number, index: number): Element {
  const instance = (data: unknown): unknown => ({ props: { data } });
  const items = rows[row] ?? [];
  const pageNode = {
    __instance: instance({ contents: rows.map((part) => ({ shelfRenderer: { content: { horizontalListRenderer: { items: part } } } })) }),
    children: [], querySelectorAll: () => [],
  };
  const section = { __instance: instance({ items }), closest: () => pageNode, querySelectorAll: () => [] };
  const tile = {
    __instance: instance(items[index]?.tileRenderer),
    querySelector: () => null,
    getAttribute: () => null,
    closest: (selector: string): unknown =>
      selector.includes('ytlr-tile-renderer') ? tile : selector.includes('overlay-panel') ? null : section,
  };
  return tile as unknown as Element;
}

describe('ChannelSequence', () => {
  let sequence: ChannelSequence;
  let opened: string[];
  const open = (video: { videoId: string }): boolean => { opened.push(video.videoId.replace(/_+$/, '')); return true; };
  /** The video ends and the client opens what was asked for. */
  const end = (name: string): boolean => {
    const before = opened.length;
    const decided = sequence.finish(id(name), open);
    const next = opened[before];
    if (next) {
      expect(sequence.follow(watch(name), id(name))).toBe(false);
      sequence.follow(watch(next), id(next));
    }
    return decided;
  };

  beforeEach(() => {
    vi.useRealTimers();
    sequence = new ChannelSequence();
    opened = [];
  });

  it('plays the row from the chosen card, then the rest of the channel once, and stops', () => {
    const short = { tileRenderer: { onSelectCommand: { reelWatchEndpoint: { videoId: id('short') } } } };
    const premiere = card('soon');
    premiere.tileRenderer['header'] = { tileHeaderRenderer: { thumbnailOverlays: [
      { thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING' } }] } };
    const rows = [[card('a1'), card('a2'), short, premiere, card('a3')], [card('b1'), card('a2'), card('b2')]];
    sequence.capture(CHANNEL, page(rows, 0, 1));
    sequence.follow(watch('a2'), id('a2'));
    expect(sequence.upcoming(9).map((video) => video.title)).toEqual(['Title a3', 'Title a1', 'Title b1', 'Title b2']);
    for (const name of ['a2', 'a3', 'a1', 'b1', 'b2']) expect(end(name)).toBe(true);
    expect(opened).toEqual(['a3', 'a1', 'b1', 'b2']);
    expect(sequence.upcoming(1)).toEqual([]);
  });

  it("stays in the channel when the row's own playlist runs out", () => {
    const rows = [[card('a1', { playlistId: 'PL1' }), card('a2', { playlistId: 'PL1' })], [card('b1')]];
    sequence.capture(CHANNEL, page(rows, 0, 0));
    sequence.notePlaylist('PL1');
    sequence.follow(watch('a1', 'PL1'), id('a1'));
    expect(sequence.upcoming(1)).toEqual([]);
    // The client drives its own list, also to videos the page did not show.
    for (const name of ['a1', 'a2', 'a9']) {
      expect(sequence.follow(watch(name, 'PL1'), id(name))).toBe(false);
      expect(sequence.finish(id(name), open)).toBe(false);
    }
    expect(sequence.follow(watch('random'), id('random'))).toBe(true);
    expect(sequence.next(id('random'), open)).toBe(true);
    expect(opened).toEqual(['b1']);
    sequence.follow(watch('b1'), id('b1'));
    expect(sequence.finish(id('b1'), open)).toBe(true);
    expect(opened).toEqual(['b1']);
  });

  it('does not take over a video chosen after the playlist ended', () => {
    sequence.capture(CHANNEL, page([[card('a1', { playlistId: 'PL1' })], [card('b1')]], 0, 0));
    sequence.follow(watch('a1', 'PL1'), id('a1'));
    sequence.finish(id('a1'), open);
    sequence.noteInput();
    expect(sequence.follow(watch('other'), id('other'))).toBe(false);
    expect(sequence.upcoming(1)).toEqual([]);
  });

  it('resumes after queued videos and after the next button of the player', () => {
    sequence.capture(CHANNEL, page([[card('a1'), card('a2'), card('a3')]], 0, 0));
    sequence.follow(watch('a1'), id('a1'));
    sequence.noteQueued(id('queued'));
    sequence.follow(watch('queued'), id('queued'));
    expect(end('queued')).toBe(true);
    expect(opened).toEqual(['a2']);

    const control = { closest: () => null } as unknown as Element;
    sequence.capture(watch('a2'), control);
    sequence.follow(watch('a2'), id('a2'));
    sequence.follow(watch('host'), id('host'));
    expect(end('host')).toBe(true);
    expect(opened).toEqual(['a2', 'a3']);
  });

  it('goes back within the channel and leaves it for a chosen or unexplained video', () => {
    const start = (): void => {
      sequence.capture(CHANNEL, page([[card('a1'), card('a2'), card('a3')]], 0, 0));
      sequence.follow(watch('a1'), id('a1'));
    };
    start();
    end('a1');
    sequence.follow(watch('a1'), id('a1'));
    expect(sequence.upcoming(1)[0]?.videoId).toBe(id('a3'));

    sequence.follow(watch('voice'), id('voice'));
    expect(sequence.upcoming(1)).toEqual([]);
    start();
    sequence.capture(watch('a1'), page([[card('x')]], 0, 0));
    sequence.follow(watch('x'), id('x'));
    expect(sequence.upcoming(1)).toEqual([]);
    start();
    sequence.notePlaylist('PL2');
    expect(sequence.upcoming(1)).toEqual([]);
  });
});
