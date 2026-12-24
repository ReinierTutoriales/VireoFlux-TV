import type { PlaybackPhase, PlaybackStateMachine, StartSessionInput } from '../lifecycle/playback-state-machine.js';
import type { SmartSpeedModule } from '../../modules/playback/smart-speed.js';
import type { StitchedAdSkipper } from '../../modules/playback/stitched-ad-skipper.js';

const phases = {
  playing: 'playing', pause: 'paused', waiting: 'buffering', seeking: 'seeking',
  ended: 'ended', error: 'error',
} as const satisfies Record<string, PlaybackPhase>;

export class MediaSessionBinding {
  private video: HTMLVideoElement | null = null;
  private sessionId = 0;

  public constructor(
    private readonly playback: PlaybackStateMachine,
    private readonly speed: SmartSpeedModule,
    private readonly adSkipper: StitchedAdSkipper | null = null,
    private readonly onVideoResize?: () => void,
  ) {}

  public bind(video: HTMLVideoElement, identity: Pick<StartSessionInput, 'videoId' | 'channelId'>): void {
    const current = this.playback.getSnapshot();
    if (video === this.video && current.videoId === identity.videoId) {
      this.adSkipper?.syncVideo(video);
      if (identity.channelId != null && current.channelId !== identity.channelId) {
        this.playback.updateSession({ sessionId: current.sessionId, channelId: identity.channelId });
      }
      return;
    }

    const { snapshot, signal } = this.playback.startSession({
      ...identity, durationSec: video.duration, initialRate: video.playbackRate,
    });
    this.video = video;
    this.sessionId = snapshot.sessionId;
    this.speed.attachMediaElement(video);
    this.adSkipper?.syncVideo(video);
    signal.addEventListener('abort', () => {
      this.video = null;
      this.sessionId = 0;
      this.adSkipper?.detach();
      this.speed.attachMediaElement(null);
    }, { once: true });

    const update = (phase?: PlaybackPhase): void => {
      this.playback.updateSession({
        sessionId: snapshot.sessionId, currentTimeSec: video.currentTime,
        durationSec: video.duration, playbackRate: video.playbackRate,
        ...(phase === undefined ? {} : { phase }),
        ...(video.error ? { errorCode: String(video.error.code) } : {}),
      });
    };
    const mediaPhase = (): PlaybackPhase => {
      if (video.error) return 'error';
      if (video.ended) return 'ended';
      if (video.seeking) return 'seeking';
      if (video.paused) return 'paused';
      return video.readyState >= 3 ? 'playing' : 'buffering';
    };
    for (const [event, phase] of Object.entries(phases)) {
      video.addEventListener(event, () => update(phase), { signal });
    }
    video.addEventListener('seeked', () => update(mediaPhase()), { signal });
    for (const event of ['timeupdate', 'durationchange', 'ratechange']) {
      video.addEventListener(event, () => {
        if (event === 'timeupdate') this.adSkipper?.onTimeUpdate();
        update();
      }, { signal });
    }
    if (this.onVideoResize) video.addEventListener('resize', this.onVideoResize, { signal });
    video.addEventListener('emptied', () => this.unbind(), { signal });
    // The client changes the route, and its player reports the new id, while the element still holds
    // the finished media of the previous video. That end belongs to the replaced session.
    if (!video.ended) update(mediaPhase());
  }

  /** The video element of the active playback session, if any. */
  public getActiveVideo(): HTMLVideoElement | null {
    return this.video;
  }

  public getBoundVideo(videoId: string): HTMLVideoElement | null {
    return this.playback.getSnapshot().videoId === videoId ? this.video : null;
  }

  public seek(time: number, sessionId: number): void {
    if (this.video && this.sessionId === sessionId && Number.isFinite(time) && time >= 0) {
      this.video.currentTime = time;
    }
  }

  public unbind(): void {
    if (this.video) this.playback.resetToIdle();
  }
}
