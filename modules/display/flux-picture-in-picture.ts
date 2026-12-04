/**
 * FluxDisplay picture-in-picture.
 *
 * Uses the standard HTMLVideoElement Picture-in-Picture API, which the pinned engine maps to
 * its native Android TV PiP activity. No native bridge method is involved: the engine applies
 * its own policy and the device decides whether PiP is available. Calls must originate from a
 * user key press so the browser's activation requirement is met.
 */

/** Outcome of a toggle request, used for user feedback and tests. */
export type PictureInPictureResult = 'entered' | 'exited' | 'unsupported' | 'no-video' | 'failed';

/** HAVE_METADATA: the API rejects elements that have not loaded metadata yet. */
const HAVE_METADATA = 1;

type PictureInPictureDocument = Pick<
  Document,
  'pictureInPictureEnabled' | 'pictureInPictureElement' | 'exitPictureInPicture'
>;

export class FluxPictureInPicture {
  private readonly doc: PictureInPictureDocument | null;
  private readonly getVideo: () => HTMLVideoElement | null;
  private pending: Promise<PictureInPictureResult> | null = null;

  public constructor(deps: {
    readonly document: PictureInPictureDocument | null;
    readonly getVideo: () => HTMLVideoElement | null;
  }) {
    this.doc = deps.document;
    this.getVideo = deps.getVideo;
  }

  /** True when the engine and device expose picture-in-picture for documents. */
  public isSupported(): boolean {
    return this.doc?.pictureInPictureEnabled === true;
  }

  public isActive(): boolean {
    return Boolean(this.doc?.pictureInPictureElement);
  }

  /** Enters picture-in-picture for the active video, or leaves it if already active. */
  public toggle(): Promise<PictureInPictureResult> {
    // Repeated presses while a transition is in flight share one request.
    this.pending ??= this.runToggle().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async runToggle(): Promise<PictureInPictureResult> {
    const doc = this.doc;
    if (!doc || !this.isSupported()) {
      return 'unsupported';
    }
    try {
      if (doc.pictureInPictureElement) {
        await doc.exitPictureInPicture();
        return 'exited';
      }
      const video = this.getVideo();
      if (!video || !video.isConnected || video.readyState < HAVE_METADATA) {
        return 'no-video';
      }
      if (video.disablePictureInPicture || typeof video.requestPictureInPicture !== 'function') {
        return 'unsupported';
      }
      await video.requestPictureInPicture();
      return 'entered';
    } catch {
      return 'failed';
    }
  }
}

/** Short user-facing feedback for each outcome. */
export function describePictureInPictureResult(result: PictureInPictureResult): string {
  switch (result) {
    case 'entered':
      return 'Picture-in-picture on';
    case 'exited':
      return 'Picture-in-picture off';
    case 'unsupported':
      return 'Picture-in-picture is not available on this device';
    case 'no-video':
      return 'Start a video to use picture-in-picture';
    case 'failed':
      return 'Picture-in-picture could not start';
  }
}
