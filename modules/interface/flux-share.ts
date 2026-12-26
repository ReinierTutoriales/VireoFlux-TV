import { VIDEO_ID } from '../../core/validation/media-input.js';
import {
  createDocumentStylesheet,
  type DocumentStylesheet,
} from '../../core/runtime/document-stylesheet.js';
import { keyRepeatTracker, type KeyRepeatTracker } from '../../core/runtime/key-repeat.js';
import { encodeQr, QR_MAX_BYTES } from './flux-qr.js';
import { FLUX_CATEGORY_COLORS, FLUX_SURFACES } from './flux-tokens.js';

const OVERLAY_ID = 'vireoplay-share-overlay';
const STYLE_ID = 'vireoplay-share-styles';
const MODULE_PX = 8;
const QUIET_ZONE = 4;
const AUTO_CLOSE_MS = 60_000;
// Sized from the FluxUI base unit (1em = 16dp of the 960 x 540 dp TV layout), so the code reads the
// same at 720p, 1080p and 4K. The fallback repeats FluxUI's definition for a page without its sheet.
export const FLUX_SHARE_CSS =
  `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483646;display:flex;` +
  'align-items:center;justify-content:center;background:rgba(0,0,0,.85);color:' + FLUX_SURFACES.onSurface + ';' +
  'font:500 var(--vf-base,max(14px,min(calc(100vw / 60),calc(100vh / 33.75))))/1.3 var(--vf-font,Roboto,"Noto Sans",sans-serif);' +
  'text-align:start}' +
  `#${OVERLAY_ID} .vf-share-card{display:flex;align-items:center;gap:1.75em;max-width:90vw;box-sizing:border-box;` +
  `padding:1.5em 2em 1.5em 1.5em;border-radius:1.75em;background:${FLUX_SURFACES.surface}}` +
  `#${OVERLAY_ID} canvas{width:min(12em,50vh);height:auto;border-radius:.75em;flex-shrink:0;image-rendering:pixelated}` +
  `#${OVERLAY_ID} .vf-share-text{display:flex;flex-direction:column;gap:.75em;width:19em;min-width:0}` +
  `#${OVERLAY_ID} .vf-share-title{font-size:1.4375em;font-weight:600;line-height:1.15}` +
  `#${OVERLAY_ID} .vf-share-body{font-weight:400}` +
  `#${OVERLAY_ID} .vf-share-link{font-size:.8125em;color:${FLUX_CATEGORY_COLORS.Ads.primary};overflow-wrap:anywhere}` +
  `#${OVERLAY_ID} .vf-share-hint{font-size:.78125em;font-weight:400;color:${FLUX_SURFACES.onSurfaceVariant}}`;

/** Owner donation page (PayPal.Me), shown as given by the owner. */
export const SUPPORT_URL = 'https://www.paypal.com/paypalme/ReinierTutoriales';
/** Official repository: source, releases and the update channel. */
export const REPOSITORY_URL = 'https://github.com/ReinierTutoriales/VireoPlayTV';
/** Where anyone downloads the published APK. */
export const RELEASE_URL = `${REPOSITORY_URL}/releases/latest`;
const ISSUE_URL = `${REPOSITORY_URL}/issues/new`;
/** The only fixed links FluxUI shows as a QR code. */
const FIXED_LINKS: ReadonlySet<string> = new Set([SUPPORT_URL, REPOSITORY_URL, RELEASE_URL]);

/** What a problem report says about this installation. Nothing in it identifies the viewer. */
export interface ReportFacts {
  readonly version?: string | undefined;
  readonly android?: string | undefined;
  readonly abi?: string | undefined;
}

/**
 * The new-issue page with the facts already in its title, through GitHub's documented `title`
 * parameter. Anything that is not a plain fact is left out.
 */
export function reportUrlFor({ version, android, abi }: ReportFacts): string {
  const facts = [version, android, abi].filter((fact) => fact !== undefined && /^[\w. -]{1,16}$/.test(fact));
  const url = `${ISSUE_URL}?title=${facts.join(', ').replaceAll(' ', '+')}:+`;
  return facts.length > 0 && url.length <= QR_MAX_BYTES ? url : ISSUE_URL;
}

export interface ShareDetails {
  readonly text?: string;
  readonly hint?: string;
  /** Called when the viewer closes the code, not when it closes by itself. */
  readonly onDismiss?: () => void;
}

/** Canonical short link for a video, or null for an invalid id. */
export function shareUrlFor(videoId: string): string | null {
  return VIDEO_ID.test(videoId) ? `https://youtu.be/${videoId}` : null;
}

/**
 * FluxShare shows the current video, or one of the VireoPlayTV links, as a QR code generated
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
  public show(videoId: string, title: string, details?: ShareDetails): boolean {
    const url = shareUrlFor(videoId);
    return url ? this.present(url, title, details) : false;
  }

  /** Shows a fixed VireoPlayTV link; any other URL is refused. */
  public showLink(url: string, title: string, details?: ShareDetails): boolean {
    return FIXED_LINKS.has(url) ? this.present(url, title, details) : false;
  }

  /** Shows the page to report a problem, with these facts filled in. */
  public showReport(facts: ReportFacts, title: string, details?: ShareDetails): boolean {
    return this.present(reportUrlFor(facts), title, details);
  }

  private present(url: string, title: string, details: ShareDetails = {}): boolean {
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
    overlay.setAttribute('aria-label', [title, details.text].filter(Boolean).join('. '));
    overlay.tabIndex = -1;
    const part = (name: string, text = ''): HTMLElement => {
      const el = doc.createElement('div');
      el.className = `vf-share-${name}`;
      el.textContent = text;
      return el;
    };
    const card = part('card');
    const text = part('text');
    text.append(part('title', title));
    if (details.text) text.append(part('body', details.text));
    // Short enough to type by hand; the code carries the rest.
    text.append(part('link', url.replace(/^https:\/\/(www\.)?/, '').replace(/(\/new)?(\?.*)?$/, '')));
    if (details.hint) text.append(part('hint', details.hint));
    card.append(canvas, text);
    overlay.append(card);
    doc.body.appendChild(overlay);
    this.overlay = overlay;
    // Focus the dialog so a screen reader announces it; the closing key returns focus.
    const active = doc.activeElement;
    this.returnFocus = active && active !== doc.body ? (active as HTMLElement) : null;
    overlay.focus?.({ preventScroll: true });

    this.keyController = new AbortController();
    // The key that chose Share may still be held; the engine never marks its repeats.
    const keyRepeat = this.keyRepeat;
    const dismiss = (): void => {
      this.close();
      details.onDismiss?.();
    };
    if (keyRepeat) doc.defaultView?.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        keyRepeat.consume(event);
        if (!keyRepeat.isRepeat(event)) dismiss();
      },
      { capture: true, signal: this.keyController.signal },
    );
    overlay.onclick = dismiss;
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
