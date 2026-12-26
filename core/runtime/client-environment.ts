/**
 * Turns off the TV client's player resize animation through the client's own switch.
 *
 * The TV document assigns `window.environment` in an inline script, and the client reads
 * `environment.flags.supports_player_resize_animation` once at start. When it is true, opening
 * the description or a side panel animates the player between full screen and its inset size
 * (transform transition on `ytlr-player`, `player-has-transition` class, squeezeback timing). The
 * engine follows each animation frame with `SbPlayerSetBounds`, and Cobalt `27.lts.30` applies
 * every bounds change as new layout params on the video `SurfaceView`, so one transition resized
 * the video surface 33 to 40 times on two devices. With the flag false the client skips all of
 * those paths and moves the player in one step, as it does when the server omits the flag.
 *
 * The flag hook only works at document start, before the inline script runs. It removes itself
 * on the first assignment and leaves every other field of the environment untouched. The first
 * test build kept 37 resizes per transition on the device, so the bundle can arrive after the
 * client has read the flag (the native side falls back to load-time injection for a document that
 * started before the bundle was verified). `stopPlayerResizeTransition` therefore also removes the
 * transition from the player host and its direct children, which works at any time: the "Reduce
 * motion" option, which removes every transition, brought the same transition down to one resize
 * on both TVs. The client waits for the transition with a timeout, so it still completes.
 */

import { createDocumentStylesheet, type DocumentStylesheet } from './document-stylesheet.js';

const RESIZE_ANIMATION_FLAG = 'supports_player_resize_animation';
/** Rows left below the focus when the client asks for the next ones; it ships one. */
const ROWS_AHEAD_FLAG = 'section_list_continuation_threshold';
const ROWS_AHEAD = 4;

function resizeAnimationFlags(environment: unknown): object | null {
  if (typeof environment !== 'object' || environment === null) return null;
  const flags: unknown = Reflect.get(environment, 'flags');
  return typeof flags === 'object' && flags !== null ? flags : null;
}

/** The flag as the client sees it now: true, false, or absent (no environment or no flag). */
export function readResizeAnimationFlag(view: object): boolean | 'absent' {
  const flags = resizeAnimationFlags(Reflect.get(view, 'environment'));
  const value: unknown = flags ? Reflect.get(flags, RESIZE_ANIMATION_FLAG) : undefined;
  return typeof value === 'boolean' ? value : 'absent';
}

/**
 * Installs the one-shot hook and returns true, or returns false when the environment is already
 * set. `onAssigned` receives the flag the server sent, before the hook turns it off.
 */
export function disablePlayerResizeAnimation(
  view: object,
  onAssigned?: (serverFlag: boolean | 'absent') => void,
): boolean {
  if (Object.prototype.hasOwnProperty.call(view, 'environment')) return false;
  Object.defineProperty(view, 'environment', {
    configurable: true,
    enumerable: true,
    get: () => undefined,
    set(value: unknown) {
      const flags = resizeAnimationFlags(value);
      const serverFlag: unknown = flags ? Reflect.get(flags, RESIZE_ANIMATION_FLAG) : undefined;
      if (flags && serverFlag === true) Reflect.set(flags, RESIZE_ANIMATION_FLAG, false);
      // Asked for earlier, the next rows are there when the focus reaches them. A client that does
      // not send the number keeps its own.
      const rowsAhead: unknown = flags ? Reflect.get(flags, ROWS_AHEAD_FLAG) : undefined;
      if (flags && typeof rowsAhead === 'number' && rowsAhead < ROWS_AHEAD) Reflect.set(flags, ROWS_AHEAD_FLAG, ROWS_AHEAD);
      Object.defineProperty(view, 'environment', {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
      onAssigned?.(typeof serverFlag === 'boolean' ? serverFlag : 'absent');
    },
  });
  return true;
}

const PLAYER_STYLE_ID = 'vireoplay-tv-player-resize';

/** The player host (`ytlr-player`) carries the inline transition; its first child the class one. */
export const PLAYER_RESIZE_CSS = 'ytlr-player,ytlr-player>div{transition:none!important}';

export function stopPlayerResizeTransition(doc: Document): DocumentStylesheet | null {
  const sheet = createDocumentStylesheet(doc, PLAYER_STYLE_ID);
  sheet?.replace(PLAYER_RESIZE_CSS);
  return sheet;
}

/**
 * Computed transition durations of the player host and its first child, for diagnostics; "0s"
 * on both means the rule above applies. Null when the player is not in the document.
 */
export function readPlayerTransition(doc: Document): { readonly host: string; readonly child: string } | null {
  const host = doc.querySelector('ytlr-player');
  const view = doc.defaultView;
  if (!host || !view) return null;
  const child = host.firstElementChild;
  return {
    host: view.getComputedStyle(host).transitionDuration,
    child: child ? view.getComputedStyle(child).transitionDuration : 'none',
  };
}
