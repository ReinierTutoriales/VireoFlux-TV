import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelSequence, suggestedVideos } from '../../core/runtime/channel-sequence.js';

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
function page(rows: Card[][], row: number, index: number, text = '3:45'): Element {
  const instance = (data: unknown): unknown => ({ props: { data } });
  const items = rows[row] ?? [];
  const pageNode = {
    __instance: instance({ contents: rows.map((part) => ({ shelfRenderer: { content: { horizontalListRenderer: { items: part } } } })) }),
    children: [], querySelectorAll: () => [],
  };
  const section = { __instance: instance({ items }), closest: () => pageNode, querySelectorAll: () => [] };
  const tile = {
    __instance: instance(items[index]?.tileRenderer),
    textContent: text,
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

  const MUSIC = new URL('https://www.youtube.com/browse?c=FEtopics_music');
  const names = (count = 9): string[] => sequence.upcoming(count).map((video) => video.videoId.replace(/_+$/, ''));
  const collection = (list: string): Card => ({ tileRenderer: { onSelectCommand: { watchPlaylistEndpoint: { playlistId: list } } } });

  it('follows the row chosen in Music, never another row, and then leaves the client a related video', () => {
    const rows = [[card('m1'), card('m2'), card('m3')], [card('subscription1'), card('subscription2')]];
    sequence.capture(MUSIC, page(rows, 0, 1));
    sequence.follow(watch('m2'), id('m2'));
    expect(names()).toEqual(['m3']);
    expect(end('m2')).toBe(true);
    expect(opened).toEqual(['m3']);
    expect(end('m3')).toBe(false);
    expect(opened).toEqual(['m3']);
  });

  it('leaves Home and search to the client', () => {
    for (const path of ['/', '/browse?c=FEtopics', '/browse?c=default', '/search?q=x']) {
      sequence.capture(new URL(path, MUSIC), page([[card('h1'), card('h2')]], 0, 0));
      sequence.follow(watch('h1'), id('h1'));
      expect(sequence.finish(id('h1'), open)).toBe(false);
    }
    expect(opened).toEqual([]);
  });

  it("keeps the channel's order when a song's card carries a hidden mix, and plays a mix that was chosen", () => {
    const rows = [[card('a1', { playlistId: 'RDa1' }), card('a2', { playlistId: 'RDa2' })], [card('b1')]];
    sequence.capture(CHANNEL, page(rows, 0, 0));
    sequence.notePlaylist('RDa1');
    sequence.follow(watch('a1', 'RDa1'), id('a1'));
    sequence.follow(watch('a1', 'RDa1'), id('a1'));
    expect(names()).toEqual(['a2', 'b1']);
    expect(end('a1')).toBe(true);
    expect(end('a2')).toBe(true);
    expect(opened).toEqual(['a2', 'b1']);

    sequence.capture(CHANNEL, page(rows, 0, 0, 'Mix'));
    sequence.follow(watch('a1', 'RDa1'), id('a1'));
    expect(sequence.finish(id('a1'), open)).toBe(false);
    expect(sequence.follow(watch('mixed', 'RDa1'), id('mixed'))).toBe(false);
    expect(opened).toEqual(['a2', 'b1']);
  });

  it('goes on with the channel after an album, played from its card or from its own page', () => {
    const rows = [[collection('OL1'), collection('OL2')], [card('b1'), card('b2')]];
    sequence.capture(CHANNEL, page(rows, 0, 0, 'Album'));
    sequence.follow(watch('t1', 'OL1'), id('t1'));
    expect(sequence.finish(id('t1'), open)).toBe(false);
    expect(sequence.follow(watch('random'), id('random'))).toBe(true);
    sequence.next(id('random'), open);
    expect(opened).toEqual(['b1']);

    sequence.capture(CHANNEL, page(rows, 0, 0, 'Album'));
    const album = new URL('/browse?c=VLOL1', CHANNEL);
    sequence.follow(album, null);
    for (let visit = 0; visit < 2; visit += 1) {
      opened = [];
      sequence.capture(album, page([[card('t1', { playlistId: 'OL1' }), card('t2', { playlistId: 'OL1' })]], 0, 1));
      sequence.follow(watch('t2', 'OL1'), id('t2'));
      expect(sequence.finish(id('t2'), open)).toBe(false);
      expect(sequence.follow(watch('random'), id('random'))).toBe(true);
      sequence.next(id('random'), open);
      expect(opened).toEqual(['t1']);
      sequence.follow(watch('t1'), id('t1'));
      expect(names()).toEqual(['b1', 'b2']);
      sequence.follow(album, null);
    }
  });

  it('opens the next album of a row whole, and passes over one that does not play', () => {
    const rows = [[card('a1', { playlistId: 'OL1' }), card('a2', { playlistId: 'OL2' }), card('a3', { playlistId: 'OL3' })]];
    const lists: (string | undefined)[] = [];
    const openList = (video: { videoId: string; playlistId?: string }): boolean => { lists.push(video.playlistId); return open(video); };
    sequence.capture(CHANNEL, page(rows, 0, 0, 'Album'));
    sequence.follow(watch('a1', 'OL1'), id('a1'));
    sequence.finish(id('a1'), openList);
    expect(sequence.follow(watch('random'), id('random'))).toBe(true);
    sequence.next(id('random'), openList);
    sequence.follow(watch('a2', 'OL2'), id('a2'));
    expect(names()).toEqual([]);
    sequence.leaveList();
    sequence.next(id('a2'), openList);
    expect(opened).toEqual(['a2', 'a3']);
    expect(lists).toEqual(['OL2', 'OL3']);
  });

  it("reads suggestions only from the watch page's first row of videos", () => {
    const section = (cards: Card[]): unknown =>
      ({ __instance: { props: { data: { items: cards } } }, querySelectorAll: () => [] });
    const watchPage = { querySelectorAll: () => [section([]), section([card('r1'), card('r2')]), section([card('other')])] };
    const doc = (pages: unknown[]): Document =>
      ({ querySelectorAll: (selector: string) => selector.includes('ytlr-watch') ? pages : [section([card('home')])] }) as unknown as Document;
    expect(suggestedVideos(doc([watchPage])).map((video) => video.videoId)).toEqual([id('r1'), id('r2')]);
    expect(suggestedVideos(doc([]))).toEqual([]);
  });
});
