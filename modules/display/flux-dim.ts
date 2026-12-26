import { keyRepeatTracker } from '../../core/runtime/key-repeat.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { PlaybackPhase, PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import {
  createDocumentStylesheet,
  type DocumentStylesheet,
} from '../../core/runtime/document-stylesheet.js';

export type FluxDimState = 'off' | 'dimmed' | 'black';

export interface FluxDimTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface FluxDimOptions {
  readonly document: Document | null;
  readonly playback: PlaybackStateMachine;
  /** Minutes of playback without remote input before dimming; 0 turns dimming off. */
  readonly getDimAfterMinutes: () => number;
  readonly timers?: FluxDimTimers;
}

/** How long a dark screen waits for playback to go on, for buffering and the host's autoplay. */
export const BLACK_SCREEN_WAIT_MS = 60_000;

/** Keys that change only the sound. The TV answers them itself, and a dark screen stays dark. */
const VOLUME_KEYS: ReadonlySet<string> = new Set(['AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute']);
/** The same keys as Windows and DOM key codes, for an engine that leaves `key` unidentified. */
const VOLUME_KEY_CODES: ReadonlySet<number> = new Set([173, 174, 175, 447, 448, 449]);

function isVolumeKey(event: KeyboardEvent): boolean {
  return VOLUME_KEYS.has(event.key) || VOLUME_KEYS.has(event.code) || VOLUME_KEY_CODES.has(event.keyCode);
}

const OVERLAY_ID = 'vireoplay-dim-overlay';
const STYLE_ID = 'vireoplay-dim-styles';
const CSS =
  `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483647;background:#000;pointer-events:none}` +
  `#${OVERLAY_ID}[data-state="dimmed"]{opacity:.75}`;

const DEFAULT_TIMERS: FluxDimTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * FluxDim covers the TV client with a black layer: dimmed after the chosen idle time during
 * playback, or fully black on request (audio only). Any remote key but volume restores the picture
 * and is consumed, so waking the screen never also acts on the TV client. Both states, and the idle time
 * already counted, last through buffering and from one video to the next. Event driven: one timer,
 * re-armed by remote input and playback phase changes.
 */
export class FluxDim {
  private state: FluxDimState = 'off';
  private phase: PlaybackPhase;
  private timer: unknown = null;
  /** When the idle time began, and when playback last stopped, on the page's monotonic clock. */
  private idleSince = performance.now();
  private stoppedAt = 0;
  /** The black screen waits for a key even when nothing follows. */
  private untilKey = false;
  private overlay: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private readonly timers: FluxDimTimers;
  private readonly controller = new AbortController();
  private readonly playbackSub: DisposeFn;

  public constructor(private readonly options: FluxDimOptions) {
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.phase = options.playback.getSnapshot().phase;
    this.playbackSub = options.playback.on('stateChanged', ({ previous, current }) => {
      if (previous.phase !== current.phase) this.onPhase(current.phase);
    });
    if (this.phase === 'playing') this.arm();
    const view = options.document?.defaultView;
    if (!view) return;
    const keys = keyRepeatTracker(view);
    view.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        this.idleSince = performance.now();
        if (this.state === 'off') {
          if (this.timer !== null) this.arm();
          return;
        }
        if (isVolumeKey(event)) return;
        keys.consume(event);
        // The key that turned the screen off may still be held; its repeats must not wake it.
        if (!keys.isRepeat(event)) this.wake();
      },
      { capture: true, signal: this.controller.signal },
    );
  }

  public getState(): FluxDimState {
    return this.state;
  }

  /**
   * Turns the screen black until the next remote key; false when there is no document. The picture
   * also returns when playback stops for good, unless `untilKey` is set.
   */
  public showBlackScreen(untilKey = false): boolean {
    this.untilKey = untilKey;
    return this.show('black');
  }

  /** Brings the picture back without a key. */
  public restore(): void {
    if (this.state !== 'off') this.wake();
  }

  /** Applies a changed idle time. */
  public refresh(): void {
    if (this.state === 'dimmed' && this.options.getDimAfterMinutes() <= 0) this.wake();
    else this.arm();
  }

  public dispose(): void {
    this.controller.abort();
    this.playbackSub();
    this.clearTimer();
    this.hide();
    this.sheet?.remove();
    this.sheet = null;
  }

  private onPhase(phase: PlaybackPhase): void {
    const now = performance.now();
    if (this.phase === 'playing') this.stoppedAt = now;
    this.phase = phase;
    if (phase === 'playing') {
      // A long stop ended the watching the idle time was counted for.
      if (now - this.stoppedAt >= BLACK_SCREEN_WAIT_MS) this.idleSince = now;
      if (this.state === 'off') this.arm();
      else this.clearTimer();
      return;
    }
    if (this.state === 'off') {
      this.clearTimer();
      return;
    }
    // Most stops are short: buffering, or the change to the next video. When nothing follows, the
    // picture returns. A black screen also stays through a pause.
    const stopped = this.state === 'dimmed' || (!this.untilKey && (phase === 'ended' || phase === 'idle'));
    if (stopped && this.timer === null) {
      this.timer = this.timers.setTimeout(() => {
        this.timer = null;
        this.wake(false);
      }, BLACK_SCREEN_WAIT_MS);
    }
  }

  private arm(): void {
    this.clearTimer();
    const minutes = this.options.getDimAfterMinutes();
    if (minutes <= 0 || this.phase !== 'playing' || this.state !== 'off') return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.show('dimmed');
    }, Math.max(0, minutes * 60_000 - (performance.now() - this.idleSince)));
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private show(state: Exclude<FluxDimState, 'off'>): boolean {
    const doc = this.options.document;
    if (!doc?.body) return false;
    this.clearTimer();
    this.sheet ??= createDocumentStylesheet(doc, STYLE_ID);
    this.sheet?.replace(CSS);
    if (!this.overlay) {
      const overlay = doc.createElement('div');
      overlay.id = OVERLAY_ID;
      overlay.setAttribute('aria-hidden', 'true');
      doc.body.appendChild(overlay);
      this.overlay = overlay;
    }
    this.overlay.setAttribute('data-state', state);
    this.state = state;
    return true;
  }

  private wake(rearm = true): void {
    this.clearTimer();
    this.hide();
    this.state = 'off';
    if (rearm) this.arm();
  }

  private hide(): void {
    this.overlay?.remove();
    this.overlay = null;
  }
}
