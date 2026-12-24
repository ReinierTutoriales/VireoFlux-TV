import type { SponsorCategory } from '../../core/configuration/configuration-store.js';
import {
  createDocumentStylesheet,
  type DocumentStylesheet,
} from '../../core/runtime/document-stylesheet.js';

/** One part to draw on the progress bar; a highlight is a moment, so it has no end. */
export interface BarMark {
  readonly category: SponsorCategory | 'highlight';
  readonly startSec: number;
  readonly endSec: number | null;
}

/** The part of the playback state the bar follows. */
export interface SegmentBarPlayback {
  readonly durationSec: number | null;
}

export interface SegmentBarOptions {
  readonly document: Document | null;
  /** True while an ad plays: the bar then shows the ad's time, not the video's. */
  readonly isAdShowing: () => boolean;
}

/** SponsorBlock's default category colors, so the marks read the same as in its other clients. */
const COLORS: Readonly<Record<BarMark['category'], string>> = {
  sponsor: '#00d400',
  selfpromo: '#ffff00',
  interaction: '#cc00ff',
  intro: '#00ffff',
  outro: '#0202ed',
  preview: '#008fd6',
  hook: '#395699',
  music_offtopic: '#ff9900',
  filler: '#7300ff',
  highlight: '#ff1684',
};

const LAYER_ID = 'vireoplay-segment-bar';
const STYLE_ID = 'vireoplay-segment-bar-styles';
/** The client hides its bar with this class and keeps the element. */
const HIDDEN_CLASS = 'zylon-hidden';
const CSS =
  `#${LAYER_ID}{position:absolute;pointer-events:none;overflow:hidden;z-index:1}` +
  `.${HIDDEN_CLASS}~#${LAYER_ID},#${LAYER_ID}[hidden]{display:none}` +
  `#${LAYER_ID}>i{position:absolute;top:0;bottom:0;min-width:.3%;opacity:.8}`;

const BAR = 'ytlr-progress-bar';
/** Wraps the bar of videos with chapters; it removes children it did not create. */
const RENDERER = 'ytlr-multi-markers-player-bar-renderer';
/** The line itself: the slider, or the whole track when chapters split it. */
const TRACKS = [`${BAR} [idomkey="slider"]`, `${RENDERER} [idomkey="progress-bar"]`];
/** A narrower element is not the full line, and marks on it would point at the wrong time. */
const MIN_TRACK_SHARE = 0.5;
/** Taller elements are the area around the line; the marks stay a thin strip in its middle. */
const MAX_HEIGHT_SHARE = 0.008;

interface Bar {
  readonly anchor: Element;
  readonly track: HTMLElement;
}

/** Share of the video each mark covers, in percent; marks outside the video are left out. */
export function markPlacement(
  marks: readonly BarMark[], durationSec: number | null,
): readonly { readonly mark: BarMark; readonly left: number; readonly width: number }[] {
  if (durationSec === null || !Number.isFinite(durationSec) || durationSec <= 0) return [];
  return marks.filter((mark) => mark.startSec < durationSec).map((mark) => ({
    mark,
    left: (mark.startSec / durationSec) * 100,
    width: mark.endSec === null
      ? 0 : ((Math.min(mark.endSec, durationSec) - mark.startSec) / durationSec) * 100,
  }));
}

/**
 * Draws the community's marked parts over the TV client's progress bar.
 *
 * The layer is a sibling of the client's bar, takes no focus or input and changes none of the
 * client's elements, so remote navigation stays as it was. It appears and hides with the bar.
 * Without marks nothing is observed. If the client's bar is not recognized, nothing is drawn.
 */
export class SegmentBar {
  private marks: readonly BarMark[] = [];
  private durationSec: number | null = null;
  private bar: Bar | null = null;
  private layer: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private observer: MutationObserver | null = null;
  private transitions: AbortController | null = null;
  private frame: number | null = null;
  private adShowing = false;

  public constructor(private readonly options: SegmentBarOptions) {}

  /** Shows the marks of the playing video, or removes them with an empty list. */
  public setMarks(marks: readonly BarMark[]): void {
    this.reset();
    this.marks = marks;
    if (marks.length > 0) this.schedule();
  }

  /** Follows the video's length, ads and a bar the client rebuilt; cheap enough for each update. */
  public onPlayback(state: SegmentBarPlayback): void {
    const changed = state.durationSec !== this.durationSec;
    this.durationSec = state.durationSec;
    if (this.marks.length === 0) return;
    if (changed) this.removeLayer();
    const missing = !this.bar?.track.isConnected;
    if (changed || missing || this.options.isAdShowing() !== this.adShowing) this.schedule();
  }

  public dispose(): void {
    this.reset();
    this.sheet?.remove();
    this.sheet = null;
  }

  private reset(): void {
    this.marks = [];
    if (this.frame !== null) this.options.document?.defaultView?.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.unwatch();
    this.removeLayer();
  }

  private removeLayer(): void {
    this.layer?.remove();
    this.layer = null;
  }

  private unwatch(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.transitions?.abort();
    this.transitions = null;
    this.bar = null;
  }

  /** One pass per frame, however many changes the client makes. */
  private schedule = (): void => {
    const view = this.options.document?.defaultView;
    if (!view || this.frame !== null) return;
    this.frame = view.requestAnimationFrame(() => {
      this.frame = null;
      this.sync();
    });
  };

  private sync(): void {
    const doc = this.options.document;
    if (!doc?.body || this.marks.length === 0) return;
    this.adShowing = this.options.isAdShowing();
    const placed = markPlacement(this.marks, this.durationSec);
    if (placed.length === 0) return; // A live stream, or a video whose length is not known yet.

    const bar = this.findBar(doc);
    if (!bar) {
      this.removeLayer();
      this.watchForBar(doc);
      return;
    }
    if (bar.track !== this.bar?.track || bar.anchor !== this.bar.anchor) this.watchBar(bar);
    const parent = bar.anchor.parentNode;
    if (!parent) return;
    if (!this.layer) this.layer = this.buildLayer(doc, placed);
    if (this.layer.parentNode !== parent) parent.insertBefore(this.layer, bar.anchor.nextSibling);
    this.layer.hidden = this.adShowing;
    if (!this.adShowing && !bar.anchor.classList.contains(HIDDEN_CLASS)) this.place(this.layer, bar.track);
  }

  private findBar(doc: Document): Bar | null {
    const minWidth = doc.documentElement.clientWidth * MIN_TRACK_SHARE;
    for (const selector of TRACKS) {
      for (const track of doc.querySelectorAll<HTMLElement>(selector)) {
        if (track.offsetWidth < minWidth || track.offsetHeight === 0) continue;
        const anchor = track.closest(RENDERER) ?? track.closest(BAR);
        if (anchor) return { anchor, track };
      }
    }
    return null;
  }

  private buildLayer(doc: Document, placed: ReturnType<typeof markPlacement>): HTMLElement {
    this.sheet ??= createDocumentStylesheet(doc, STYLE_ID);
    this.sheet?.replace(CSS);
    const layer = doc.createElement('div');
    layer.id = LAYER_ID;
    layer.setAttribute('aria-hidden', 'true');
    for (const { mark, left, width } of placed) {
      const part = doc.createElement('i');
      part.style.setProperty('left', `${left}%`);
      part.style.setProperty('width', `${width}%`);
      part.style.setProperty('background', COLORS[mark.category]);
      layer.appendChild(part);
    }
    return layer;
  }

  /** Puts the layer over the line. Rects are scaled back in case the client scales its layout. */
  private place(layer: HTMLElement, track: HTMLElement): void {
    const origin = layer.offsetParent ?? layer.ownerDocument.documentElement;
    const from = origin.getBoundingClientRect();
    const to = track.getBoundingClientRect();
    const scale = to.width / track.offsetWidth || 1;
    const height = Math.min(track.offsetHeight,
      Math.max(2, layer.ownerDocument.documentElement.clientHeight * MAX_HEIGHT_SHARE));
    const top = (to.top - from.top) / scale - origin.clientTop + (track.offsetHeight - height) / 2;
    layer.style.setProperty('left', `${(to.left - from.left) / scale - origin.clientLeft}px`);
    layer.style.setProperty('top', `${top}px`);
    layer.style.setProperty('width', `${track.offsetWidth}px`);
    layer.style.setProperty('height', `${height}px`);
  }

  private createObserver(): MutationObserver | null {
    const view = this.options.document?.defaultView as (Window & typeof globalThis) | null | undefined;
    return view?.MutationObserver ? new view.MutationObserver(this.schedule) : null;
  }

  /** Until the client builds its bar; the narrow watch replaces it once the bar is found. */
  private watchForBar(doc: Document): void {
    if (this.observer && !this.bar) return;
    this.unwatch();
    this.observer = this.createObserver();
    this.observer?.observe(doc.body, { childList: true, subtree: true });
  }

  private watchBar(bar: Bar): void {
    this.unwatch();
    this.bar = bar;
    this.observer = this.createObserver();
    const attributes = { attributes: true, attributeFilter: ['class', 'style', 'hidden'] };
    this.observer?.observe(bar.anchor, attributes);
    const inner = bar.track.closest(BAR);
    if (inner && inner !== bar.anchor) this.observer?.observe(inner, attributes);
    if (bar.track !== inner) this.observer?.observe(bar.track, attributes);
    const parent = bar.anchor.parentNode;
    if (!parent) return;
    this.observer?.observe(parent, { childList: true });
    // The line grows with focus; the size after that transition is the one to follow.
    this.transitions = new AbortController();
    parent.addEventListener('transitionend', this.schedule, { signal: this.transitions.signal });
  }
}
