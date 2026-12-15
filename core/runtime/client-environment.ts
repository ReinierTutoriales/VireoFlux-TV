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

function withoutResizeAnimation(environment: unknown): unknown {
  if (typeof environment !== 'object' || environment === null) return environment;
  const flags: unknown = Reflect.get(environment, 'flags');
  if (typeof flags === 'object' && flags !== null && Reflect.get(flags, RESIZE_ANIMATION_FLAG) === true) {
    Reflect.set(flags, RESIZE_ANIMATION_FLAG, false);
  }
  return environment;
}

/** Installs the one-shot hook; does nothing when the environment is already set. */
export function disablePlayerResizeAnimation(view: object): void {
  if (Object.prototype.hasOwnProperty.call(view, 'environment')) return;
  Object.defineProperty(view, 'environment', {
    configurable: true,
    enumerable: true,
    get: () => undefined,
    set(value: unknown) {
      Object.defineProperty(view, 'environment', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: withoutResizeAnimation(value),
      });
    },
  });
}

const PLAYER_STYLE_ID = 'vireoflux-tv-player-resize';

/** The player host (`ytlr-player`) carries the inline transition; its first child the class one. */
export const PLAYER_RESIZE_CSS = 'ytlr-player,ytlr-player>div{transition:none!important}';

export function stopPlayerResizeTransition(doc: Document): DocumentStylesheet | null {
  const sheet = createDocumentStylesheet(doc, PLAYER_STYLE_ID);
  sheet?.replace(PLAYER_RESIZE_CSS);
  return sheet;
}
