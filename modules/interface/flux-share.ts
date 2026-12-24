import { VIDEO_ID } from '../../core/validation/media-input.js';
import {
  createDocumentStylesheet,
  type DocumentStylesheet,
} from '../../core/runtime/document-stylesheet.js';
import { keyRepeatTracker, type KeyRepeatTracker } from '../../core/runtime/key-repeat.js';
import { encodeQr } from './flux-qr.js';

const OVERLAY_ID = 'vireoplay-share-overlay';
const STYLE_ID = 'vireoplay-share-styles';
const MODULE_PX = 8;
const QUIET_ZONE = 4;
const AUTO_CLOSE_MS = 60_000;
// Sized from the FluxUI base unit (1em = 16dp of the 960 x 540 dp TV layout), so the code reads the
// same at 720p, 1080p and 4K. The fallback repeats FluxUI's definition for a page without its sheet.
export const FLUX_SHARE_CSS =
  `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;` +
  'align-items:center;justify-content:center;gap:.75em;background:rgba(0,0,0,.85);color:#fff;' +
  'font:500 var(--vf-base,max(14px,min(calc(100vw / 60),calc(100vh / 33.75))))/1.3 var(--vf-font,Roboto,"Noto Sans",sans-serif);' +
  'text-align:center}' +
  `#${OVERLAY_ID} canvas{width:min(11em,50vh);height:auto;image-rendering:pixelated}`;

/** Owner donation page (PayPal.Me), shown as given by the owner. */
export const SUPPORT_URL = 'https://www.paypal.com/paypalme/ReinierTutoriales';
/** Official repository: source, releases and the update channel. */
export const REPOSITORY_URL = 'https://github.com/ReinierTutoriales/VireoPlayTV';
/** The only fixed links FluxUI shows as a QR code. */
const FIXED_LINKS: ReadonlySet<string> = new Set([SUPPORT_URL, REPOSITORY_URL]);

/** Canonical short link for a video, or null for an invalid id. */
export function shareUrlFor(videoId: string): string | null {
  return VIDEO_ID.test(videoId) ? `https://youtu.be/${videoId}` : null;
}

/**
 * FluxShare shows the current video, or one of the fixed VireoPlayTV links, as a QR code generated
 * on the TV, so a phone camera can open it. No network request is made. Any remote key, a
 * click or one minute closes it; the key is consumed.
 */
export class FluxShareOverlay {
  private overlay: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private keyController: AbortController | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private returnFocus: HTMLElement | null = null;

  private readonly keyRepeat: KeyRepeatTracker | null;

  public constructor(private readonly doc: Document | null) {
    // Attached with the runtime, so it has seen the key-down that chose Share.
    const view = doc?.defaultView;
    this.keyRepeat = typeof view?.addEventListener === 'function' ? keyRepeatTracker(view) : null;
  }

  public isOpen(): boolean {
    return this.overlay !== null;
  }

  /** Returns false when there is no document, the id is invalid or the TV cannot draw. */
  public show(videoId: string, caption: string): boolean {
    const url = shareUrlFor(videoId);
    return url ? this.present(url, caption) : false;
  }

  /** Shows a fixed VireoPlayTV link (donation or repository); any other URL is refused. */
  public showLink(url: string, caption: string): boolean {
    return FIXED_LINKS.has(url) ? this.present(url, caption) : false;
  }

  private present(url: string, caption: string): boolean {
    const doc = this.doc;
    const modules = encodeQr(url);
    if (!doc?.body || !modules) return false;
    const canvas = doc.createElement('canvas');
    const context = canvas.getContext?.('2d');
    if (!context) return false;

    const side = (modules.length + QUIET_ZONE * 2) * MODULE_PX;
    canvas.width = side;
    canvas.height = side;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, side, side);
    context.fillStyle = '#000';
    modules.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) {
          context.fillRect(
            (x + QUIET_ZONE) * MODULE_PX,
            (y + QUIET_ZONE) * MODULE_PX,
            MODULE_PX,
            MODULE_PX,
          );
        }
      }),
    );
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', url);

    this.close();
    this.sheet ??= createDocumentStylesheet(doc, STYLE_ID);
    this.sheet?.replace(FLUX_SHARE_CSS);
    const overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', caption);
    overlay.tabIndex = -1;
    const text = doc.createElement('div');
    text.textContent = caption;
    const link = doc.createElement('div');
    link.textContent = url;
    overlay.append(canvas, text, link);
    doc.body.appendChild(overlay);
    this.overlay = overlay;
    // Focus the dialog so a screen reader announces it; the closing key returns focus.
    const active = doc.activeElement;
    this.returnFocus = active && active !== doc.body ? (active as HTMLElement) : null;
    overlay.focus?.({ preventScroll: true });

    this.keyController = new AbortController();
    // The key that chose Share may still be held; the engine never marks its repeats.
    const keyRepeat = this.keyRepeat;
    if (keyRepeat) doc.defaultView?.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        keyRepeat.consume(event);
        if (!keyRepeat.isRepeat(event)) this.close();
      },
      { capture: true, signal: this.keyController.signal },
    );
    overlay.onclick = () => this.close();
    this.closeTimer = setTimeout(() => this.close(), AUTO_CLOSE_MS);
    return true;
  }

  public close(): void {
    this.keyController?.abort();
    this.keyController = null;
    if (this.closeTimer !== null) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    const hadFocus = this.overlay !== null && this.overlay.ownerDocument.activeElement === this.overlay;
    this.overlay?.remove();
    this.overlay = null;
    const returnFocus = this.returnFocus;
    this.returnFocus = null;
    if (hadFocus && returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
  }

  public dispose(): void {
    this.close();
    this.sheet?.remove();
    this.sheet = null;
  }
}
