import { describe, expect, it } from 'vitest';
import {
  StitchedAdSkipper, findAdStateElement, readStitchedAd, type StitchedAdProgress,
} from '../../modules/playback/stitched-ad-skipper.js';

class FakeRoot {
  public readonly classes = new Set<string>();
  public readonly classList = { contains: (name: string): boolean => this.classes.has(name) };
}

class FakeMedia {
  public muted = false;
  private rate = 1.5;
  public constructor(private readonly maxRate = 16) {}
  public get playbackRate(): number {
    return this.rate;
  }
  public set playbackRate(value: number) {
    if (value > this.maxRate) throw new Error('NotSupportedError');
    this.rate = value;
  }
}

function harness(options: { enabled?: boolean; maxRate?: number } = {}) {
  let enabled = options.enabled ?? true;
  const holds: boolean[] = [];
  let fire: (() => void) | null = null;
  let observing = 0;
  const skipper = new StitchedAdSkipper({
    isEnabled: () => enabled,
    holdSpeed: (held) => holds.push(held),
    createObserver: (callback) => {
      fire = callback;
      return { observe: () => { observing += 1; }, disconnect: () => { observing -= 1; } };
    },
  });
  const root = new FakeRoot();
  const media = new FakeMedia(options.maxRate);
  return {
    skipper, root, media, holds,
    showAd: (on: boolean) => { if (on) root.classes.add('ad-showing'); else root.classes.delete('ad-showing'); fire?.(); },
    setEnabled: (value: boolean) => { enabled = value; skipper.sync(); },
    observing: () => observing,
  };
}

describe('StitchedAdSkipper', () => {
  it('releases an applied ad rate when protection arrives late and leaves later player changes alone', () => {
    const h = harness();
    const media = Object.assign(h.media, { mediaKeys: null as MediaKeys | null });
    h.skipper.attach(media, h.root as unknown as Element);
    h.showAd(true);
    expect(media.playbackRate).toBe(4);
    media.mediaKeys = {} as MediaKeys;
    h.skipper.sync();
    expect(media.playbackRate).toBe(1.5);
    media.playbackRate = 1;
    h.showAd(false);
    expect(media.playbackRate).toBe(1);
    expect(media.muted).toBe(false);
  });

  it('recognizes a TV-only ancestor without selecting a different player', () => {
    const root = new FakeRoot();
    const video = { closest: (selector: string) =>
      selector === '#ytlr-player__player-container-player' ? root : null };
    expect(findAdStateElement(video as unknown as Element)).toBe(root);
  });

  it('restores the original state after the player resets a running ad', () => {
    const h = harness();
    h.skipper.attach(h.media, h.root as unknown as Element);
    h.showAd(true);
    h.media.muted = false;
    h.media.playbackRate = 1;
    h.skipper.attach(h.media, h.root as unknown as Element);
    expect(h.media.muted).toBe(true);
    expect(h.media.playbackRate).toBe(4);
    expect(h.observing()).toBe(1);
    h.showAd(false);
    expect(h.media.muted).toBe(false);
    expect(h.media.playbackRate).toBe(1.5);
    expect(h.holds).toEqual([true, false]);
  });

  it('mutes and fast-forwards only while the player shows an ad, then restores the user state', () => {
    const h = harness();
    h.skipper.attach(h.media, h.root as unknown as Element);
    expect(h.observing()).toBe(1);
    expect(h.media.playbackRate).toBe(1.5);

    h.showAd(true);
    expect(h.skipper.isActive()).toBe(true);
    expect(h.media.muted).toBe(true);
    expect(h.media.playbackRate).toBe(4);
    expect(h.holds).toEqual([true]);

    h.showAd(false);
    expect(h.skipper.isActive()).toBe(false);
    expect(h.media.muted).toBe(false);
    expect(h.media.playbackRate).toBe(1.5);
    expect(h.holds).toEqual([true, false]);
  });

  it('never requests more than the engine plays, even where the element accepts more', () => {
    const h = harness({ maxRate: 16 });
    h.skipper.attach(h.media, h.root as unknown as Element);
    h.showAd(true);
    expect(h.media.playbackRate).toBe(4);
  });

  it('falls back to the fastest rate the media element accepts', () => {
    const h = harness({ maxRate: 2 });
    h.skipper.attach(h.media, h.root as unknown as Element);
    h.showAd(true);
    expect(h.media.playbackRate).toBe(2);
  });

  it('keeps a user mute and holds no observer while FluxShield is off', () => {
    const h = harness({ enabled: false });
    h.media.muted = true;
    h.root.classes.add('ad-showing');
    h.skipper.attach(h.media, h.root as unknown as Element);
    expect(h.observing()).toBe(0);
    expect(h.skipper.isActive()).toBe(false);

    h.setEnabled(true);
    expect(h.observing()).toBe(1);
    expect(h.skipper.isActive()).toBe(true);
    h.setEnabled(false);
    expect(h.observing()).toBe(0);
    expect(h.media.muted).toBe(true);
    expect(h.media.playbackRate).toBe(1.5);
  });

  it('restores state and disconnects when the session ends mid-ad', () => {
    const h = harness();
    h.skipper.attach(h.media, h.root as unknown as Element);
    h.showAd(true);
    h.skipper.detach();
    expect(h.observing()).toBe(0);
    expect(h.media.muted).toBe(false);
    expect(h.media.playbackRate).toBe(1.5);
    expect(h.holds).toEqual([true, false]);
  });

  it('does nothing outside a player root', () => {
    const h = harness();
    h.skipper.attach(h.media, null);
    expect(h.observing()).toBe(0);
    expect(findAdStateElement(null)).toBeNull();
  });

  it('counts each ad break on screen once, with acceleration off and without touching playback', () => {
    let counting = true;
    let observers = 0;
    let reported = 0;
    const skipper = new StitchedAdSkipper({
      isEnabled: () => false,
      isCounting: () => counting,
      onAdBreak: () => { reported += 1; },
      holdSpeed: () => { throw new Error('the rate must stay with the player'); },
      createObserver: () => { observers += 1; return null; },
    });
    const root = new FakeRoot();
    const video = Object.assign(new FakeMedia(), { closest: () => root }) as unknown as HTMLVideoElement;
    const tick = (ad: boolean): void => {
      if (ad) root.classes.add('ad-showing'); else root.classes.delete('ad-showing');
      skipper.onTimeUpdate();
    };
    skipper.syncVideo(video);
    for (const ad of [false, true, true, false, true]) tick(ad);
    expect(skipper.adBreaksShown).toBe(2);
    // The same break goes on after the session is bound again.
    skipper.detach();
    skipper.syncVideo(video);
    tick(true);
    expect(skipper.adBreaksShown).toBe(2);
    tick(false);
    counting = false;
    tick(true);
    expect(skipper.adBreaksShown).toBe(2);
    expect([video.muted, video.playbackRate, observers]).toEqual([false, 1.5, 0]);
    expect(reported).toBe(2);
  });
});

describe('ads with a source of their own', () => {
  function player(source: Partial<HTMLVideoElement>, length: number | undefined = 600) {
    const root = new FakeRoot();
    let managed = false;
    const video = {
      duration: 30, currentTime: 0.2, seeking: false, mediaKeys: null, ...source, closest: () => root,
    } as unknown as HTMLVideoElement;
    const skipper = new StitchedAdSkipper({
      isEnabled: () => false,
      isCounting: () => true,
      contentLength: () => length,
      playerManaged: () => managed,
      holdSpeed: () => undefined,
    });
    skipper.syncVideo(video);
    root.classes.add('ad-showing');
    return { root, video, skipper, protect: () => { managed = true; } };
  }

  it('ends each ad of a break and leaves the video alone afterwards', () => {
    const h = player({});
    h.skipper.onTimeUpdate();
    expect(h.video.currentTime).toBe(30);
    expect(h.skipper.deferContentActions()).toBe(true);
    Object.assign(h.video, { duration: 15, currentTime: 0 });
    h.skipper.onTimeUpdate();
    expect(h.video.currentTime).toBe(15);
    expect(h.skipper.adBreaksShown).toBe(1);
    h.root.classes.delete('ad-showing');
    Object.assign(h.video, { duration: 600, currentTime: 4 });
    h.skipper.onTimeUpdate();
    expect(h.video.currentTime).toBe(4);
    expect(h.skipper.deferContentActions()).toBe(false);
  });

  it('never jumps where the source can be the video', () => {
    const cases: [Partial<HTMLVideoElement>, number | undefined][] = [
      [{ duration: 600 }, 600], [{ duration: 100 }, 101], [{ duration: 130 }, 100],
      [{ duration: 30 }, undefined], [{ duration: NaN }, 600], [{ duration: Infinity }, 600], [{ duration: 400 }, 3000],
      [{ mediaKeys: {} as MediaKeys }, 600], [{ seeking: true }, 600],
    ];
    for (const [source, length] of cases) {
      const h = player(source, length);
      if (length === undefined) h.protect();
      h.skipper.onTimeUpdate();
      expect(h.video.currentTime).toBe(0.2);
    }
  });

  it('gives up on a player that returns to its ad', () => {
    const h = player({});
    let jumps = 0;
    for (let i = 0; i < 20; i += 1) {
      h.video.currentTime = 1;
      h.skipper.onTimeUpdate();
      if (h.video.currentTime === 30) jumps += 1;
    }
    expect(jumps).toBe(6);
  });
});

describe('ads joined to the video', () => {
  /** A 600-second video with two 15-second ads joined at 100 on the element's timeline. */
  function joined(options: { length?: number; duration?: number; lag?: number; protectedMedia?: boolean } = {}) {
    const root = new FakeRoot();
    const ads = [{ start: 100, length: 15 }, { start: 115, length: 15 }];
    const adAt = (time: number) => ads.find((ad) => time >= ad.start && time < ad.start + ad.length);
    const video = {
      duration: options.duration ?? 630, currentTime: 100, seeking: false,
      mediaKeys: options.protectedMedia ? {} : null, closest: () => root,
    };
    const jumps: [number, number][] = [];
    let report: StitchedAdProgress | undefined;
    let stale = 0;
    let reads = 0;
    const skipper = new StitchedAdSkipper({
      isEnabled: () => false,
      isCounting: () => true,
      contentLength: () => 'length' in options ? options.length : 600,
      stitchedAd: () => { reads += 1; return report; },
      holdSpeed: () => undefined,
    });
    skipper.syncVideo(video as unknown as HTMLVideoElement);
    const play = (seconds: number): void => {
      for (let i = 0; i < seconds * 4; i += 1) {
        const ad = adAt(video.currentTime);
        if (stale > 0) stale -= 1;
        else report = ad && { position: video.currentTime - ad.start, length: ad.length };
        // The class goes away with the report.
        if (report) root.classes.add('ad-showing'); else root.classes.delete('ad-showing');
        const before = video.currentTime;
        skipper.onTimeUpdate();
        if (video.currentTime !== before) {
          jumps.push([before, video.currentTime]);
          stale = options.lag ?? 0;
        }
        video.currentTime += 0.25;
      }
    };
    return { video, jumps, play, reads: () => reads };
  }

  it('passes over each ad after a second and lands where the video goes on', () => {
    const h = joined();
    h.play(10);
    expect(h.jumps).toEqual([[101, 115], [116.25, 130]]);
  });

  it('loses no video when the player report stays behind after a jump', () => {
    const h = joined({ lag: 12 });
    h.play(20);
    expect(h.jumps.length).toBeGreaterThan(0);
    expect(Math.max(...h.jumps.map(([, to]) => to))).toBeLessThanOrEqual(130);
  });

  it('lets the ad play when the video length is unknown, the ad is outside the timeline, or it is protected', () => {
    for (const options of [{ length: undefined }, { duration: 600 }, { duration: Infinity }, { length: 18 },
      { protectedMedia: true }] as Parameters<typeof joined>[0][]) {
      const h = joined(options);
      h.play(10);
      expect(h.jumps).toEqual([]);
    }
  });

  it('asks the player nothing while no ad shows', () => {
    const h = joined();
    h.video.currentTime = 200;
    h.play(5);
    expect(h.reads()).toBe(0);
  });

  it('reads a joined ad only from a complete player report', () => {
    const progress = { current: 3, duration: 15, loaded: 15 };
    expect(readStitchedAd({ debug_info: 'SSAP, AD, 1 of 2' }, progress)).toEqual({ position: 3, length: 15 });
    for (const [stats, value] of [
      [{ debug_info: 'SSAP, CONTENT' }, progress], [{}, progress], [undefined, progress],
      [{ debug_info: 'SSAP, AD' }, undefined], [{ debug_info: 'SSAP, AD' }, { current: 20, duration: 15 }],
      [{ debug_info: 'SSAP, AD' }, { current: NaN, duration: 15 }], [{ debug_info: 'SSAP, AD' }, { current: 0, duration: 0 }],
    ]) expect(readStitchedAd(stats, value)).toBeUndefined();
  });
});
