import type {
  ConfigurationStore,
  FluxCaptionsSettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';

export interface CaptionTrackInfo {
  readonly language: string;
  readonly kind: string;
  mode: 'disabled' | 'hidden' | 'showing';
}

export interface CaptionTrackTarget {
  readonly tracks: readonly CaptionTrackInfo[];
  readonly trackListEvents?: EventTarget;
  applyStyle?(style: Omit<FluxCaptionsSettings, 'enabled' | 'preferredLanguage'>): void;
}

const CAPTION_STYLE_ID = 'vireoflux-caption-style';

/**
 * FluxCaptions: manages subtitle track selection, TextTrackList event updates,
 * persistent styling (`::cue` CSS or custom adapter), and session restoration.
 */
export class FluxCaptionsModule implements FeatureModule {
  public readonly id = 'flux-captions';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private readonly doc: Document | null;
  private readonly cleanups: DisposeFn[] = [];

  private target: CaptionTrackTarget | null = null;
  private trackEventsController: AbortController | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private enabled = false;
  private lastAppliedSignature = '';

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
    readonly document?: Document | null;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
    this.doc = deps.document !== undefined ? deps.document : typeof document !== 'undefined' ? document : null;
  }

  public initialize(): void {
    // Subscriptions attach only when enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    this.cleanups.push(
      this.playback.on('sessionStarted', () => {
        this.lastAppliedSignature = '';
        this.applyPreferences();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ previous, current }) => {
        if (JSON.stringify(previous.captions) !== JSON.stringify(current.captions)) {
          this.applyPreferences();
        }
      }),
    );
    this.bindTrackListEvents();
    this.applyPreferences();
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.trackEventsController?.abort();
    this.trackEventsController = null;
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.styleEl?.remove();
    this.styleEl = null;
    this.lastAppliedSignature = '';
  }

  public dispose(): void {
    this.disable();
    this.target = null;
  }

  public attachTarget(target: CaptionTrackTarget | null): void {
    if (this.target === target) {
      return;
    }
    this.trackEventsController?.abort();
    this.trackEventsController = null;
    this.target = target;
    this.lastAppliedSignature = '';
    if (this.enabled && target) {
      this.bindTrackListEvents();
      this.applyPreferences();
    }
  }

  public applyPreferences(): boolean {
    const settings = this.config.get().captions;
    if (!this.enabled || !settings.enabled || !this.target) {
      return false;
    }

    const signature = JSON.stringify([
      settings.preferredLanguage,
      settings.fontSizePercent,
      settings.textColor,
      settings.backgroundColor,
      settings.edgeStyle,
      this.target.tracks.map((t) => t.language),
    ]);
    if (signature === this.lastAppliedSignature) {
      return true;
    }

    const preferred = settings.preferredLanguage.toLowerCase();
    let matched = false;
    for (const track of this.target.tracks) {
      if (track.kind !== 'subtitles' && track.kind !== 'captions') {
        continue;
      }
      const lang = track.language.toLowerCase();
      if (!matched && (lang === preferred || lang.startsWith(`${preferred}-`))) {
        track.mode = 'showing';
        matched = true;
      } else if (track.mode === 'showing') {
        track.mode = 'disabled';
      }
    }

    const stylePayload: Omit<FluxCaptionsSettings, 'enabled' | 'preferredLanguage'> = {
      fontSizePercent: settings.fontSizePercent,
      textColor: settings.textColor,
      backgroundColor: settings.backgroundColor,
      edgeStyle: settings.edgeStyle,
    };
    if (this.target.applyStyle) {
      this.target.applyStyle(stylePayload);
    } else {
      this.applyDocumentCueStyle(stylePayload);
    }
    this.lastAppliedSignature = signature;
    return matched;
  }

  private bindTrackListEvents(): void {
    const emitter = this.target?.trackListEvents;
    if (!emitter || !this.enabled) {
      return;
    }
    this.trackEventsController?.abort();
    const controller = new AbortController();
    this.trackEventsController = controller;
    const onTrackChange = (): void => {
      this.lastAppliedSignature = '';
      this.applyPreferences();
    };
    for (const eventName of ['addtrack', 'removetrack', 'change']) {
      emitter.addEventListener(eventName, onTrackChange, { signal: controller.signal });
    }
  }

  private applyDocumentCueStyle(
    style: Omit<FluxCaptionsSettings, 'enabled' | 'preferredLanguage'>,
  ): void {
    if (!this.doc?.head) {
      return;
    }
    if (!this.styleEl) {
      const el = this.doc.createElement('style');
      el.id = CAPTION_STYLE_ID;
      this.doc.head.appendChild(el);
      this.styleEl = el;
    }
    const textShadow = edgeStyleToCss(style.edgeStyle);
    this.styleEl.textContent = `video::cue{font-size:${style.fontSizePercent}%;color:${style.textColor};background-color:${style.backgroundColor};text-shadow:${textShadow}}`;
  }
}

function edgeStyleToCss(edge: FluxCaptionsSettings['edgeStyle']): string {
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
