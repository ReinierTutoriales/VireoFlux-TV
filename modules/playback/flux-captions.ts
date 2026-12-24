import {
  DEFAULT_CAPTION_STYLE,
  type ConfigurationStore,
  type FluxCaptionsSettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import { createDocumentStylesheet, type DocumentStylesheet } from '../../core/runtime/document-stylesheet.js';

export type CaptionStyle = FluxCaptionsSettings;

const CAPTION_STYLE_ID = 'vireoplay-caption-style';

/**
 * The TV player draws on-demand captions in its own DOM (`.ytp-caption-segment` with inline
 * styles), and live HLS captions as `video` text tracks. One stylesheet covers both. Inline
 * styles win over a stylesheet, so the player-DOM rules need `!important`; the size uses `zoom`
 * because the player sets the font size in pixels. Track choice stays with the player.
 */
export function captionStyleCss(style: CaptionStyle): string {
  const shadow = edgeStyleToCss(style.edgeStyle);
  const zoom = style.fontSizePercent / 100;
  return (
    `.ytp-caption-segment{color:${style.textColor}!important;` +
    `background-color:${style.backgroundColor}!important;text-shadow:${shadow}!important;zoom:${zoom}}` +
    `video::cue{font-size:${style.fontSizePercent}%;color:${style.textColor};` +
    `background-color:${style.backgroundColor};text-shadow:${shadow}}`
  );
}

function sameStyle(a: CaptionStyle, b: CaptionStyle): boolean {
  return a.fontSizePercent === b.fontSizePercent && a.textColor === b.textColor &&
    a.backgroundColor === b.backgroundColor && a.edgeStyle === b.edgeStyle;
}

/** FluxCaptions: applies the stored caption style once any value differs from the initial ones. */
export class FluxCaptionsModule implements FeatureModule {
  public readonly id = 'flux-captions';

  private readonly config: ConfigurationStore;
  private readonly doc: Document | null;
  private unsubscribe: DisposeFn | null = null;
  private sheet: DocumentStylesheet | null = null;
  private lastCss = '';

  public constructor(deps: { readonly config: ConfigurationStore; readonly document?: Document | null }) {
    this.config = deps.config;
    this.doc = deps.document !== undefined ? deps.document : typeof document !== 'undefined' ? document : null;
  }

  public initialize(): void {
    // Subscriptions attach only when enabled.
  }

  public enable(): void {
    if (this.unsubscribe) {
      return;
    }
    this.unsubscribe = this.config.onChange(() => this.apply());
    this.apply();
  }

  public disable(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.clear();
  }

  public dispose(): void {
    this.disable();
  }

  private apply(): void {
    const style = this.config.get().captions;
    // The initial values leave the player's own caption style in place.
    if (sameStyle(style, DEFAULT_CAPTION_STYLE) || !this.doc) {
      this.clear();
      return;
    }
    const css = captionStyleCss(style);
    if (css === this.lastCss) {
      return;
    }
    this.sheet ??= createDocumentStylesheet(this.doc, CAPTION_STYLE_ID);
    this.sheet?.replace(css);
    this.lastCss = css;
  }

  private clear(): void {
    this.sheet?.remove();
    this.sheet = null;
    this.lastCss = '';
  }
}

/** The CSS shadow of a caption edge style. */
export function edgeStyleToCss(edge: FluxCaptionsSettings['edgeStyle']): string {
  switch (edge) {
    case 'drop-shadow':
      return '2px 2px 3px #000';
    case 'raised':
      return '1px 1px 0 #000';
    case 'depressed':
      return '-1px -1px 0 #000';
    case 'uniform':
      return '0 0 3px #000,0 0 3px #000';
    case 'none':
      return 'none';
  }
}
