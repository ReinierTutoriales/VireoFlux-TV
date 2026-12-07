import {
  createDocumentStylesheet,
  type DocumentStylesheet,
} from '../../core/runtime/document-stylesheet.js';
import { encodeQr } from './flux-qr.js';

const OVERLAY_ID = 'vireoflux-share-overlay';
const STYLE_ID = 'vireoflux-share-styles';
const MODULE_PX = 8;
const QUIET_ZONE = 4;
const AUTO_CLOSE_MS = 60_000;
const CSS =
  `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;` +
  'align-items:center;justify-content:center;gap:24px;background:rgba(0,0,0,.85);color:#fff;' +
  'font:500 28px/1.3 sans-serif;text-align:center}' +
  `#${OVERLAY_ID} canvas{width:${(29 + QUIET_ZONE * 2) * MODULE_PX}px;image-rendering:pixelated}`;

/** Video ids are 11 URL-safe characters; anything else is not shared. */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Canonical short link for a video, or null for an invalid id. */
export function shareUrlFor(videoId: string): string | null {
  return VIDEO_ID.test(videoId) ? `https://youtu.be/${videoId}` : null;
}

/**
 * FluxShare shows the current video as a QR code generated on the TV, so a phone camera can open
 * it. No network request is made. Any remote key, or one minute, closes it; the key is consumed.
 */
export class FluxShareOverlay {
  private overlay: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private keyController: AbortController | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private returnFocus: HTMLElement | null = null;

  public constructor(private readonly doc: Document | null) {}

  /** Returns false when there is no document, the id is invalid or the TV cannot draw. */
  public show(videoId: string, caption: string): boolean {
    const doc = this.doc;
    const url = shareUrlFor(videoId);
    const modules = url ? encodeQr(url) : null;
    if (!doc?.body || !url || !modules) return false;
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
    this.sheet?.replace(CSS);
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
    doc.defaultView?.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close();
      },
      { capture: true, signal: this.keyController.signal },
    );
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
