/**
 * FluxDisplay picture-in-picture.
 *
 * Android shrinks the whole app into its picture-in-picture window (patch 0021), so the video keeps
 * the hardware surface it already plays on. The web Picture-in-Picture API is not used: the engine
 * copies only videos decoded to a texture into its window, and the TV client's videos are not.
 * Android decides whether the TV has the mode, and the viewer returns or closes it from there.
 */

/** Outcome of a request, used for user feedback and tests. */
export type PictureInPictureResult = 'entered' | 'unsupported' | 'no-video' | 'failed';

/** Asks Android for the window with the video's shape; false when it refuses. */
export type EnterPictureInPicture = (width: number, height: number) => Promise<boolean>;

/** HAVE_METADATA: the video's size is known. */
const HAVE_METADATA = 1;

export class FluxPictureInPicture {
  private readonly getVideo: () => HTMLVideoElement | null;
  private readonly request: EnterPictureInPicture | undefined;
  private pending: Promise<PictureInPictureResult> | null = null;

  public constructor(deps: {
    readonly getVideo: () => HTMLVideoElement | null;
    /** Absent when this TV has no picture-in-picture. */
    readonly enter?: EnterPictureInPicture | undefined;
  }) {
    this.getVideo = deps.getVideo;
    this.request = deps.enter;
  }

  /** True when Android reports picture-in-picture on this TV. */
  public isSupported(): boolean {
    return this.request !== undefined;
  }

  /** Moves the app to the small window. Repeated presses while Android answers share one request. */
  public enter(): Promise<PictureInPictureResult> {
    this.pending ??= this.run().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async run(): Promise<PictureInPictureResult> {
    if (!this.request) return 'unsupported';
    const video = this.getVideo();
    if (!video || !video.isConnected || video.readyState < HAVE_METADATA) return 'no-video';
    try {
      return (await this.request(video.videoWidth, video.videoHeight)) ? 'entered' : 'failed';
    } catch {
      return 'failed';
    }
  }
}
