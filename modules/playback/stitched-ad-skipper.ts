/**
 * FluxShield, for the ads that still reach the player.
 *
 * 1. Always, with FluxShield on: an ad that plays from its own source is taken to its end, so the
 *    player goes on with the video. See `endAd` for what tells it from the video itself.
 * 2. Always too: an ad joined to the video's own timeline is passed over when the player declares it
 *    and gives its position and length. See `passStitchedAd`; without that the ad plays.
 * 3. "Speed up remaining ads", off by default: plays the ad muted at the engine's top speed. It
 *    covers what the two jumps leave.
 *
 * Native blocking stays enabled. Ads stitched into the stream cannot be
 * pruned from a response. The TV player marks its root element with `ad-showing` while an ad plays. Only
 * while that class is present, this module mutes the video and plays it at the fastest rate the
 * engine actually plays unless playback is protected. It then restores the user's mute state and lets FluxSpeed reapply its
 * rate. It observes one attribute of one element, and only while `isEnabled` holds (FluxShield and
 * the option both on). It never touches content outside an ad.
 *
 * Separately, and with the option on or off, it counts the ad breaks the player showed, from the
 * time updates the session already receives.
 */

import { isRecord } from '../../core/validation/media-input.js';

/**
 * Rates tried in order; the first one the media element keeps is used. Cobalt's Blink accepts up
 * to 16, but its Starboard player clamps every rate to 4 (`PlayerWorker::SetPlaybackRate`,
 * `kMaximumPlaybackRate`, starboard/shared/starboard/player/player_worker.h at 5b112bd). A
 * higher request would play at 4 while the page reads a rate the video never runs at.
 */
const AD_RATES = [4, 2] as const;

export interface StitchedAdMedia {
  muted: boolean;
  playbackRate: number;
  readonly mediaKeys?: MediaKeys | null;
}

export interface StitchedAdSkipperDeps {
  /** FluxShield and "Speed up remaining ads" both on; the skipper acts only while it returns true. */
  readonly isEnabled: () => boolean;
  /** FluxShield on: ad breaks that reach the screen are counted. */
  readonly isCounting?: () => boolean;
  /** Runs once per counted break, when it reaches the screen. */
  readonly onAdBreak?: () => void;
  /** Protected titles keep the player rate even during an ad. */
  readonly playerManaged?: () => boolean;
  /** Seconds the requested video lasts, from its own metadata; undefined while unknown. */
  readonly contentLength?: () => number | undefined;
  /** The joined ad the player declares now; read only while an ad shows. */
  readonly stitchedAd?: (video: HTMLVideoElement) => StitchedAdProgress | undefined;
  /** Asks FluxSpeed to stop managing the rate (true) or to reapply it (false). */
  readonly holdSpeed: (held: boolean) => void;
  readonly createObserver?: (callback: () => void) => Pick<MutationObserver, 'observe' | 'disconnect'> | null;
}

/** Where the player is inside an ad joined to the video, in seconds. */
export interface StitchedAdProgress {
  readonly position: number;
  readonly length: number;
}

const STITCHED_AD_MARK = 'SSAP, AD';

/** Reads the joined ad from the player's own report, or undefined when it declares none. */
export function readStitchedAd(stats: unknown, progress: unknown): StitchedAdProgress | undefined {
  if (!isRecord(stats) || !isRecord(progress)) return undefined;
  const mark = stats['debug_info'];
  if (typeof mark !== 'string' || !mark.startsWith(STITCHED_AD_MARK)) return undefined;
  const { current, duration } = progress;
  if (typeof current !== 'number' || typeof duration !== 'number' ||
      !(current >= 0 && duration > 0 && current <= duration)) return undefined;
  return { position: current, length: duration };
}

/** The longest source taken for an ad. */
const MAX_AD_SEC = 180;
/** How much shorter than the video a source must be to be an ad; lengths are rounded to seconds. */
const AD_LENGTH_MARGIN_SEC = 5;
/** Jumps in one break. A player that refuses them keeps its ad instead of a loop. */
const MAX_AD_JUMPS = 6;
/** Playback that must confirm where a joined ad starts, and how far its two readings may differ. */
const STITCHED_CONFIRM_SEC = 1;
const STITCHED_DRIFT_SEC = 0.5;

export const TV_PLAYER_ELEMENT_ID = 'ytlr-player__player-container-player';

/** The player root that carries the `ad-showing` class, or null outside the player. */
export function findAdStateElement(video: Element | null | undefined): Element | null {
  return video?.closest?.('.html5-video-player') ?? video?.closest?.('#' + TV_PLAYER_ELEMENT_ID) ?? null;
}

export class StitchedAdSkipper {
  private media: StitchedAdMedia | null = null;
  private root: Element | null = null;
  private observer: Pick<MutationObserver, 'observe' | 'disconnect'> | null = null;
  private awaitingContentTime = false;
  private countedRoot: Element | null = null;
  private countedVideo: HTMLVideoElement | null = null;
  private jumps = 0;
  private stitched: { start: number; length: number; seenAt: number } | null = null;
  private adOnScreen = false;
  private breaks = 0;
  private saved: { muted: boolean; rate: number; applied?: number } | null = null;

  public constructor(private readonly deps: StitchedAdSkipperDeps) {}

  /** Recheck the live container on binding or preference changes, including a reused video. */
  public syncVideo(video: HTMLVideoElement | null): void {
    if (video && this.deps.isEnabled()) this.attach(video, findAdStateElement(video));
    else this.detach();
    this.countedRoot = findAdStateElement(video);
    this.countedVideo = video;
  }

  /** Starts watching the player root of a new playback session; detaches the previous one. */
  public attach(media: StitchedAdMedia, root: Element | null): void {
    if (this.media === media && this.root === root) {
      this.sync();
      return;
    }
    this.detach();
    if (!root) return;
    this.media = media;
    this.root = root;
    this.sync();
  }

  /** Re-evaluates after a settings change (FluxShield turned on or off). */
  public sync(): void {
    const enabled = this.media !== null && this.root !== null && this.deps.isEnabled();
    if (enabled && !this.observer) {
      this.observer = this.createObserver();
      this.observer?.observe(this.root as Element, { attributes: true, attributeFilter: ['class'] });
    } else if (!enabled && this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    const showing = enabled && (this.root?.classList?.contains('ad-showing') ?? false);
    if (showing) this.applyAdState();
    else if (this.saved) this.stop();
  }

  public detach(): void {
    if (this.saved) this.stop();
    this.observer?.disconnect();
    this.observer = null;
    this.awaitingContentTime = false;
    this.media = null;
    this.root = null;
    this.countedRoot = null;
    this.countedVideo = null;
  }

  // Restoring playback speed can emit a rate change with the ad's last position.
  public deferContentActions(): boolean {
    return this.isActive() || this.awaitingContentTime || this.jumps > 0;
  }

  public onTimeUpdate(): void {
    if (!this.isActive()) this.awaitingContentTime = false;
    // One read per time update; a break of several ads keeps the class and counts once.
    const showing = this.countedRoot?.classList?.contains('ad-showing') ?? false;
    const began = showing && !this.adOnScreen;
    this.adOnScreen = showing;
    if (!showing) {
      this.jumps = 0;
      this.stitched = null;
    }
    if (!showing || !(this.deps.isCounting?.() ?? false)) return;
    if (began) {
      this.breaks += 1;
      this.deps.onAdBreak?.();
    }
    if (this.countedVideo) this.endAd(this.countedVideo);
  }

  /**
   * Takes an ad to its end. Only a source clearly shorter than the video, as the video's own
   * metadata gives it, is an ad with a source of its own. A source as long as the video, or
   * longer, can be the video with the ad inside: a jump there would skip the video.
   */
  private endAd(video: HTMLVideoElement): void {
    const { duration, currentTime } = video;
    const length = this.deps.contentLength?.() ?? 0;
    if (video.mediaKeys || this.deps.playerManaged?.() || this.jumps >= MAX_AD_JUMPS) return;
    if (video.seeking) {
      this.stitched = null;
      return;
    }
    if (!(duration > 0 && duration <= MAX_AD_SEC && duration < length - AD_LENGTH_MARGIN_SEC)) {
      this.passStitchedAd(video, length);
      return;
    }
    if (duration - currentTime < 1) return;
    this.jumps += 1;
    video.currentTime = duration;
  }

  /**
   * Passes over an ad joined to the video. The jump is the part of the ad still to play, on the
   * element's own timeline, so it lands where the ad ends. It needs all of this:
   * - the player declares a joined ad, short and shorter than the video;
   * - the timeline is as long as the video plus that ad, so the ad is inside it;
   * - after a second of playback the ad still starts at the same point. A report left over from the
   *   ad already passed stands still while the video moves, and would otherwise skip the video.
   */
  private passStitchedAd(video: HTMLVideoElement, contentLength: number): void {
    const { duration, currentTime } = video;
    const ad = contentLength > 0 && Number.isFinite(duration) ? this.deps.stitchedAd?.(video) : undefined;
    if (!ad || ad.length > MAX_AD_SEC || ad.length >= contentLength - AD_LENGTH_MARGIN_SEC ||
        duration < contentLength + ad.length - AD_LENGTH_MARGIN_SEC) {
      this.stitched = null;
      return;
    }
    const start = currentTime - ad.position;
    const known = this.stitched;
    if (!known || known.length !== ad.length || Math.abs(known.start - start) > STITCHED_DRIFT_SEC ||
        currentTime < known.seenAt) {
      this.stitched = { start, length: ad.length, seenAt: currentTime };
      return;
    }
    const end = Math.min(currentTime + ad.length - ad.position, duration);
    if (currentTime - known.seenAt < STITCHED_CONFIRM_SEC || end - currentTime < 1) return;
    this.stitched = null;
    this.jumps += 1;
    video.currentTime = end;
  }

  /** Ad breaks the player showed since the app started while FluxShield was on. */
  public get adBreaksShown(): number {
    return this.breaks;
  }

  /** True during a detected residual ad, including protected mute-only playback. */
  public isActive(): boolean {
    return this.saved !== null;
  }

  private createObserver(): Pick<MutationObserver, 'observe' | 'disconnect'> | null {
    if (this.deps.createObserver) return this.deps.createObserver(() => this.sync());
    return typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => this.sync());
  }

  private applyAdState(): void {
    const media = this.media;
    if (!media) return;
    // A new source can reset the same element without ending the ad break.
    if (!this.saved) {
      this.saved = { muted: media.muted, rate: media.playbackRate };
      this.deps.holdSpeed(true);
    }
    if (!media.muted) media.muted = true;
    if (media.mediaKeys || this.deps.playerManaged?.()) {
      this.releaseRate(media);
      return;
    }
    if (media.playbackRate === this.saved.applied) return;
    for (const rate of AD_RATES) {
      try {
        media.playbackRate = rate;
      } catch {
        continue;
      }
      if (media.playbackRate === rate) {
        this.saved.applied = rate;
        break;
      }
    }
  }

  private releaseRate(media: StitchedAdMedia): void {
    const saved = this.saved;
    if (!saved || saved.applied === undefined) return;
    const applied = saved.applied;
    delete saved.applied;
    if (media.playbackRate !== applied || saved.rate === applied) return;
    try {
      media.playbackRate = saved.rate;
    } catch {
      // The player can reject a rate after switching sources.
    }
  }

  private stop(): void {
    const media = this.media;
    const saved = this.saved;
    if (media && saved) {
      this.releaseRate(media);
      media.muted = saved.muted;
    }
    this.awaitingContentTime = true;
    this.saved = null;
    this.deps.holdSpeed(false);
  }
}
