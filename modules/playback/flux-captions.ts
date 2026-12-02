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
  applyStyle?(style: Omit<FluxCaptionsSettings, 'enabled' | 'preferredLanguage'>): void;
}

/**
 * FluxCaptions: manages subtitle track selection, persistent styling, and automatic
 * restoration on session replacement without polling.
 */
export class FluxCaptionsModule implements FeatureModule {
  public readonly id = 'flux-captions';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private readonly cleanups: DisposeFn[] = [];

  private target: CaptionTrackTarget | null = null;
  private enabled = false;
  private lastAppliedSignature = '';

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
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
    this.applyPreferences();
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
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
    this.target = target;
    this.lastAppliedSignature = '';
    if (this.enabled && target) {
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

    this.target.applyStyle?.({
      fontSizePercent: settings.fontSizePercent,
      textColor: settings.textColor,
      backgroundColor: settings.backgroundColor,
      edgeStyle: settings.edgeStyle,
    });
    this.lastAppliedSignature = signature;
    return matched;
  }
}
