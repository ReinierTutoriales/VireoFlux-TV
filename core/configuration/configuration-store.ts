import { CHANNEL_ID } from '../validation/media-input.js';
import { TypedEventBus, type DisposeFn } from '../events/typed-event-bus.js';

export const SETTINGS_STORAGE_KEY = 'vireoplay.settings';
/** Previous settings text, kept before a migration, a restore or a reset. */
export const SETTINGS_BACKUP_KEY = 'vireoplay.settings.backup';
const MAX_BACKUP_CHARS = 64 * 1024;
export const CURRENT_SETTINGS_SCHEMA_VERSION = 6;

export type SkipPolicy = 'auto' | 'manual' | 'off';

export type SponsorCategory =
  | 'sponsor'
  | 'selfpromo'
  | 'interaction'
  | 'intro'
  | 'outro'
  | 'preview'
  | 'hook'
  | 'music_offtopic'
  | 'filler';

export type PreferredVideoQuality =
  | 'auto' | '4320p' | '2880p' | '2160p' | '1440p' | '1080p' | '720p' | '480p' | '360p' | '240p' | '144p';

export const VIDEO_FPS_LIMITS = ['auto', '24', '30', '60'] as const;
export const AUDIO_CHANNELS = ['auto', 'stereo', '5.1'] as const;
const AUDIO_CODECS = ['auto', 'opus', 'aac', 'ac3', 'eac3'] as const;
export const AUDIO_BITRATES = ['auto', 'highest', 'lowest'] as const;
export const AUDIO_LANGUAGES = ['auto', 'es', 'en', 'pt', 'fr', 'de', 'it', 'ja'] as const;
export type AudioChannels = (typeof AUDIO_CHANNELS)[number];

// Only expose combinations recognized by Format::audio. Keep the saved codec
// dormant when channels change so switching back restores the user's choice.
type AudioCodec = (typeof AUDIO_CODECS)[number];
export const CODECS_BY_CHANNELS: Readonly<Record<AudioChannels, readonly AudioCodec[]>> = {
  auto: AUDIO_CODECS,
  stereo: ['auto', 'opus', 'aac'],
  '5.1': ['auto', 'ac3', 'eac3'],
};

export function effectiveAudioCodec(settings: SmartSpeedSettings): AudioCodec {
  return CODECS_BY_CHANNELS[settings.audioChannels].includes(settings.audioCodec) ? settings.audioCodec : 'auto';
}

export function audioLanguageCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z]{2,3}$/.test(value) &&
    value !== 'und' && value !== 'mul' && value !== 'zxx' ? value : undefined;
}

/** Video codec the user prefers; native applies it only where this TV decodes it in hardware. */
export const VIDEO_CODEC_PREFERENCES = ['auto', 'av1', 'vp9', 'avc'] as const;
export type VideoCodecPreference = (typeof VIDEO_CODEC_PREFERENCES)[number];

export interface SmartSpeedSettings {
  readonly defaultRate: number;
  readonly presets: readonly number[];
  readonly channelRates: Readonly<Record<string, number>>;
  readonly videoFpsLimit?: (typeof VIDEO_FPS_LIMITS)[number];
  readonly preferredQuality?: PreferredVideoQuality;
  readonly preferHdr: boolean;
  readonly audioChannels: AudioChannels;
  readonly audioCodec: AudioCodec;
  readonly audioBitrate: (typeof AUDIO_BITRATES)[number];
  readonly audioLanguage: string;
  readonly preferredCodec: VideoCodecPreference;
  /** Replace an automatically dubbed audio track with the original one. */
  readonly preferOriginalAudio: boolean;
}

export interface SmartSkipSettings {
  readonly enabled: boolean;
  readonly apiBaseUrl: string;
  readonly categoryPolicies: Readonly<Record<SponsorCategory, SkipPolicy>>;
  /** Offers a jump to the moment the community marked as the point of the video. */
  readonly highlight: boolean;
  /** Draws the parts of the active categories on the progress bar. */
  readonly showOnBar: boolean;
  readonly channelAllowlist: readonly string[];
}

export interface ClearViewSettings {
  readonly enabled: boolean;
  readonly apiBaseUrl: string;
  /** Origin of the thumbnail rendering service, separate from the branding API. */
  readonly thumbnailBaseUrl: string;
  readonly replaceTitles: boolean;
  readonly replaceThumbnails: boolean;
  readonly minVotesThreshold: number;
}

export interface ContentFilterSettings {
  readonly enabled: boolean;
  readonly cosmeticFiltering: boolean;
  readonly hidePaidPromotionOverlay: boolean;
  readonly hideEndScreens: boolean;
  readonly hideSignInReminders: boolean;
  readonly suppressStillWatching: boolean;
  /** Mutes residual ads and speeds them up on clear playback. Native blocking stays active. */
  readonly fastForwardPlayerAds: boolean;
  readonly hideShorts: boolean;
  /** Live streams in feeds, search and suggestions. */
  readonly hideLive: boolean;
  /** Premieres and streams that have not started. */
  readonly hideUpcoming: boolean;
  /** Thanks, shopping and question buttons in the player controls. */
  readonly hidePlayerExtras: boolean;
  /** Hides feed items watched at least this percent; 0 keeps every item. */
  readonly hideWatchedAtPercent: number;
  /** Side menu entries to hide; Shorts follows `hideShorts`. */
  readonly hiddenGuideEntries: readonly GuideEntry[];
  /** Channel ids whose videos are removed from feeds, search and suggestions. */
  readonly hiddenChannels: readonly string[];
}

/** Most channels that can be hidden; the native bridge enforces the same bound. */
export const MAX_HIDDEN_CHANNELS = 200;
export const MAX_SKIP_EXEMPTIONS = 256;

/** True for a channel id in the form the TV client reports (`UC` and 22 more characters). */
export function isChannelId(value: unknown): value is string {
  return typeof value === 'string' && CHANNEL_ID.test(value);
}

/** Side menu entries that can be hidden, as observed in the TV client's guide response. */
export const GUIDE_ENTRIES = ['music', 'live', 'gaming', 'news', 'sports'] as const;
export type GuideEntry = (typeof GUIDE_ENTRIES)[number];

/** Steps offered for hiding watched feed items; 0 means off. */
export const WATCHED_PERCENT_STEPS: readonly number[] = [0, 50, 75, 90, 100];

export interface FluxDisplaySettings {
  readonly enabled: boolean;
  readonly autoFrameRate: boolean;
  readonly seamlessOnly: boolean;
  /** Dims the screen after this many minutes of playback without remote input; 0 is off. */
  readonly dimAfterMinutes: number;
  /**
   * Pauses a playing video for this long after a refresh rate switch that may blank the screen,
   * so the picture does not run ahead while the TV changes mode; 0 is off.
   */
  readonly switchHoldMs: number;
}

/** Steps offered for FluxDim; 0 means off. */
export const DIM_AFTER_MINUTES_STEPS: readonly number[] = [0, 5, 10, 15, 30];

/** Steps offered for the pause after a refresh rate switch, in milliseconds; 0 means off. */
export const SWITCH_HOLD_MS_STEPS: readonly number[] = [0, 500, 1000, 1500, 2000, 3000];

export type CaptionEdgeStyle = 'none' | 'drop-shadow' | 'raised' | 'depressed' | 'uniform';

export interface FluxCaptionsSettings {
  readonly fontSizePercent: number;
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly edgeStyle: CaptionEdgeStyle;
}

/** Pages the app can open with, as the client's side menu names them. */
export const START_PAGES = ['home', 'subscriptions', 'library', 'music', 'live'] as const;
export type StartPage = (typeof START_PAGES)[number];

export type FluxUITheme = 'amoled' | 'standard';

export const MENU_SIZES = ['normal', 'large', 'larger'] as const;
export type MenuSize = (typeof MENU_SIZES)[number];

export interface FluxUISettings {
  readonly enabled: boolean;
  /** `amoled`: pure black VireoPlayTV surfaces; TV client surfaces are never painted (they would hide the video). */
  readonly theme: FluxUITheme;
  readonly showClock: boolean;
  /** Shows the playing video's intrinsic resolution in the player HUD. */
  readonly showResolution: boolean;
  /** Shows the playing audio format (codec, layout, DRC) in the player HUD. */
  readonly showAudio: boolean;
  readonly clock24Hour: boolean;
  readonly reduceMotion: boolean;
  /** Scale of every VireoPlayTV surface. */
  readonly menuSize: MenuSize;
  readonly highContrast: boolean;
  readonly locale: string;
  /** FluxSeek: number keys 0-9 jump to 0-90% of the playing video. */
  readonly numberKeySeek: boolean;
  /** FluxResume: continues a long video where this TV left it. */
  readonly resumePosition: boolean;
  readonly startPage: StartPage;
  /** Starts with the last account instead of asking who is watching. */
  readonly skipAccountQuestion: boolean;
  /** Loads the next thumbnail size for each card. */
  readonly sharpThumbnails: boolean;
}

export interface FluxUpdateSettings {
  readonly enabled: boolean;
  readonly autoCheck: boolean;
}

export interface VireoPlaySettings {
  readonly schemaVersion: typeof CURRENT_SETTINGS_SCHEMA_VERSION;
  readonly smartSpeed: SmartSpeedSettings;
  readonly smartSkip: SmartSkipSettings;
  readonly clearView: ClearViewSettings;
  readonly contentFilter: ContentFilterSettings;
  readonly display: FluxDisplaySettings;
  readonly captions: FluxCaptionsSettings;
  readonly ui: FluxUISettings;
  readonly update: FluxUpdateSettings;
}

export interface StorageAdapter {
  read(key: string): Promise<string | null> | string | null;
  writeAtomic(key: string, value: string): Promise<void> | void;
}

export class InMemoryStorageAdapter implements StorageAdapter {
  private readonly map = new Map<string, string>();

  public read(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  public writeAtomic(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** Persists settings in a Web Storage area (localStorage on the TV origin). */
export class WebStorageAdapter implements StorageAdapter {
  public constructor(private readonly area: Pick<Storage, 'getItem' | 'setItem'>) {}

  public read(key: string): string | null {
    return this.area.getItem(key);
  }

  public writeAtomic(key: string, value: string): void {
    this.area.setItem(key, value);
  }
}

/** Native copy of the settings that Android backup carries to a new or reset TV. */
export interface SettingsSnapshotMirror {
  read(): string;
  write(json: string): boolean;
}

/** Quiet time after the last settings change before the native backup copy is written. */
export const SETTINGS_MIRROR_DELAY_MS = 1000;

/**
 * Keeps the native backup copy of the current settings in step with the primary storage.
 * The copy seeds settings only when the primary storage has none, which is the restored-TV case;
 * the store's normal migration and validation then apply to it.
 *
 * Writing the copy is a synchronous native call on the page's main thread, and only a restore
 * reads it, so a burst of changes (several quick choices) writes it once: after
 * `delayMs` without changes, or at `flush()` when the page is hidden or unloaded.
 */
export class MirroredSettingsStorage implements StorageAdapter {
  private pending: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    private readonly primary: StorageAdapter,
    private readonly mirror: SettingsSnapshotMirror,
    private readonly delayMs = SETTINGS_MIRROR_DELAY_MS,
  ) {}

  /**
   * Writes a pending copy now. A copy native refuses or fails to store stays pending, without a
   * timer, so the next change or the next hidden or unloaded page tries again.
   */
  public flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const value = this.pending;
    if (value === null) return;
    this.pending = null;
    let stored = false;
    try {
      stored = this.mirror.write(value);
    } catch {
      // The backup copy is best effort; the primary write already succeeded.
    }
    if (!stored) this.pending = value;
  }

  public async read(key: string): Promise<string | null> {
    const value = await this.primary.read(key);
    if (value !== null || key !== SETTINGS_STORAGE_KEY) return value;
    try {
      const snapshot = this.mirror.read();
      return snapshot !== '' ? snapshot : null;
    } catch {
      return null;
    }
  }

  public async writeAtomic(key: string, value: string): Promise<void> {
    await this.primary.writeAtomic(key, value);
    if (key !== SETTINGS_STORAGE_KEY) return;
    this.pending = value;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }
}

export function createSettingsStorage(
  view: { readonly localStorage?: Storage } | null,
  mirror?: SettingsSnapshotMirror,
): StorageAdapter {
  const primary = createPrimarySettingsStorage(view);
  return mirror ? new MirroredSettingsStorage(primary, mirror) : primary;
}

function createPrimarySettingsStorage(view: { readonly localStorage?: Storage } | null): StorageAdapter {
  try {
    const area = view?.localStorage;
    if (area) {
      const probeKey = `${SETTINGS_STORAGE_KEY}.probe`;
      area.setItem(probeKey, '1');
      area.removeItem(probeKey);
      return new WebStorageAdapter(area);
    }
  } catch {
    // Storage access denied or quota exhausted: degrade to in-memory settings.
  }
  return new InMemoryStorageAdapter();
}

const DEFAULT_SETTINGS: VireoPlaySettings = {
  schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
  smartSpeed: {
    defaultRate: 1,
    presets: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    channelRates: {},
    videoFpsLimit: 'auto',
    preferredQuality: 'auto',
    preferHdr: false,
    audioChannels: 'auto',
    audioCodec: 'auto',
    audioBitrate: 'auto',
    audioLanguage: 'auto',
    preferredCodec: 'auto',
    preferOriginalAudio: true,
  },
  // External community providers default to disabled (`enabled: false`) per ENGINEERING-GUIDE.md & FEATURES.md.
  smartSkip: {
    enabled: false,
    apiBaseUrl: 'https://sponsor.ajay.app',
    categoryPolicies: {
      sponsor: 'auto',
      selfpromo: 'manual',
      interaction: 'off',
      intro: 'manual',
      outro: 'manual',
      preview: 'off',
      hook: 'off',
      music_offtopic: 'off',
      filler: 'off',
    },
    highlight: false,
    showOnBar: true,
    channelAllowlist: [],
  },
  clearView: {
    enabled: false,
    apiBaseUrl: 'https://sponsor.ajay.app',
    thumbnailBaseUrl: 'https://dearrow-thumb.ajay.app',
    replaceTitles: true,
    replaceThumbnails: false,
    minVotesThreshold: 0,
  },
  contentFilter: {
    enabled: false,
    cosmeticFiltering: false,
    hidePaidPromotionOverlay: false,
    hideEndScreens: false,
    hideSignInReminders: false,
    suppressStillWatching: false,
    fastForwardPlayerAds: false,
    hideShorts: false,
    hideLive: false,
    hideUpcoming: false,
    hidePlayerExtras: false,
    hideWatchedAtPercent: 0,
    hiddenGuideEntries: [],
    hiddenChannels: [],
  },
  display: {
    enabled: false,
    autoFrameRate: false,
    seamlessOnly: false,
    dimAfterMinutes: 0,
    switchHoldMs: 0,
  },
  captions: {
    fontSizePercent: 100,
    textColor: '#FFFFFF',
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    edgeStyle: 'drop-shadow',
  },
  ui: {
    enabled: true,
    theme: 'amoled',
    showClock: false,
    showResolution: false,
    showAudio: false,
    clock24Hour: false,
    reduceMotion: false,
    menuSize: 'normal',
    highContrast: false,
    locale: 'auto',
    numberKeySeek: false,
    resumePosition: false,
    startPage: 'home',
    skipAccountQuestion: false,
    sharpThumbnails: false,
  },
  update: {
    enabled: true,
    autoCheck: true,
  },
};

/** Initial caption values; while they are stored, the player's own caption style applies. */
export const DEFAULT_CAPTION_STYLE: FluxCaptionsSettings = DEFAULT_SETTINGS.captions;

interface SettingsEvents {
  readonly changed: {
    readonly previous: VireoPlaySettings;
    readonly current: VireoPlaySettings;
  };
}

/**
 * Single source of truth for owned VireoPlayTV settings with schema migration and serialized writes.
 *
 * Every change runs in one queue: it is computed from the latest committed settings, written, and
 * only then becomes visible through `get()` and the `changed` event. A failed write leaves memory
 * equal to storage. Before a migration or after unreadable data, the stored text is kept under
 * SETTINGS_BACKUP_KEY so the user can restore it.
 */
export class ConfigurationStore {
  private readonly storage: StorageAdapter;
  private readonly bus = new TypedEventBus<SettingsEvents>();
  private current: VireoPlaySettings = DEFAULT_SETTINGS;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  public constructor(storage?: StorageAdapter) {
    this.storage = storage ?? new InMemoryStorageAdapter();
  }

  public load(): Promise<VireoPlaySettings> {
    return this.enqueue(async () => {
      const raw = await this.storage.read(SETTINGS_STORAGE_KEY);
      let next = DEFAULT_SETTINGS;
      if (raw) {
        let parsed: unknown = null;
        let readable = true;
        try {
          parsed = JSON.parse(raw);
        } catch {
          readable = false;
        }
        const migrated = readable ? migrateSettings(parsed) : null;
        if (!migrated || migrated.didMigrate) {
          await this.keepBackup(raw);
        }
        if (migrated) {
          next = migrated.settings;
          if (migrated.didMigrate) {
            try {
              await this.storage.writeAtomic(SETTINGS_STORAGE_KEY, JSON.stringify(next));
            } catch {
              // The migration is derived from stored data and runs again on the next load.
            }
          }
        }
      }
      if (next !== this.current && JSON.stringify(next) !== JSON.stringify(this.current)) {
        this.commit(next);
      }
      return this.current;
    });
  }

  public get(): VireoPlaySettings {
    return this.current;
  }

  public onChange(
    listener: (payload: {
      readonly previous: VireoPlaySettings;
      readonly current: VireoPlaySettings;
    }) => void,
  ): DisposeFn {
    return this.bus.subscribe('changed', listener);
  }

  public update(
    updater: (current: VireoPlaySettings) => VireoPlaySettings,
  ): Promise<VireoPlaySettings> {
    if (this.disposed) {
      return Promise.reject(new Error('ConfigurationStore is disposed'));
    }
    return this.enqueue(async () => {
      const next = updater(this.current);
      if (next === this.current) return this.current;
      await this.persist(migrateSettings(next).settings, false);
      return this.current;
    });
  }

  /**
   * Swaps the current settings with the backup, so a second restore undoes the first. FluxShield's
   * on/off state stays as it is, because the native engine owns it. Returns false when no
   * readable backup exists.
   */
  public restoreBackup(): Promise<boolean> {
    return this.enqueue(async () => {
      const raw = await this.storage.read(SETTINGS_BACKUP_KEY);
      let parsed: unknown;
      try {
        parsed = raw === null ? null : JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (!isObjectRecord(parsed)) return false;
      await this.replaceKeepingBackup(migrateSettings(parsed).settings);
      return true;
    });
  }

  /** Returns every setting to its default and keeps the replaced settings as the backup. */
  public reset(): Promise<VireoPlaySettings> {
    return this.enqueue(async () => {
      await this.replaceKeepingBackup(DEFAULT_SETTINGS);
      return this.current;
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.bus.dispose();
  }

  private async replaceKeepingBackup(replacement: VireoPlaySettings): Promise<void> {
    const next = migrateSettings({
      ...replacement,
      contentFilter: { ...replacement.contentFilter, enabled: this.current.contentFilter.enabled },
    }).settings;
    await this.persist(next, true);
  }

  private async persist(next: VireoPlaySettings, keepBackup: boolean): Promise<void> {
    const serialized = JSON.stringify(next);
    const previous = JSON.stringify(this.current);
    if (serialized === previous) return;
    if (keepBackup) await this.storage.writeAtomic(SETTINGS_BACKUP_KEY, previous);
    await this.storage.writeAtomic(SETTINGS_STORAGE_KEY, serialized);
    this.commit(next);
  }

  private async keepBackup(raw: string): Promise<void> {
    if (raw.length > MAX_BACKUP_CHARS) return;
    try {
      await this.storage.writeAtomic(SETTINGS_BACKUP_KEY, raw);
    } catch {
      // A backup is best effort; loading continues without it.
    }
  }

  private commit(next: VireoPlaySettings): void {
    const previous = this.current;
    this.current = next;
    this.bus.emit('changed', { previous, current: next });
  }

  /** Runs `task` after every earlier task; a failed task does not block later ones. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function migrateSettings(raw: unknown): {
  readonly settings: VireoPlaySettings;
  readonly didMigrate: boolean;
} {
  if (!isObjectRecord(raw)) {
    return { settings: DEFAULT_SETTINGS, didMigrate: true };
  }

  // Schema 3 is the first schema any build persisted: the runtime bridge and schema 3 landed
  // together. Schema 4 adds the FluxShield response options and schema 5 FluxDim and FluxSeek, all
  // off by default. Schema 6 makes `display.seamlessOnly` false by default and resets stored values
  // once: with true, a TV connected over HDMI never switched to the video's refresh rate. Another
  // version or a missing field is sanitized field by field to defaults.
  const didMigrate = raw['schemaVersion'] !== CURRENT_SETTINGS_SCHEMA_VERSION;

  const smartSpeedRaw = isObjectRecord(raw['smartSpeed']) ? raw['smartSpeed'] : {};
  const smartSkipRaw = isObjectRecord(raw['smartSkip']) ? raw['smartSkip'] : {};
  const clearViewRaw = isObjectRecord(raw['clearView']) ? raw['clearView'] : {};
  const contentFilterRaw = isObjectRecord(raw['contentFilter'])
    ? raw['contentFilter']
    : {};
  const displayRaw = isObjectRecord(raw['display']) ? raw['display'] : {};
  const captionsRaw = isObjectRecord(raw['captions']) ? raw['captions'] : {};
  const uiRaw = isObjectRecord(raw['ui']) ? raw['ui'] : {};
  const updateRaw = isObjectRecord(raw['update']) ? raw['update'] : {};

  const settings: VireoPlaySettings = {
    schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
    smartSpeed: {
      defaultRate: clampRate(smartSpeedRaw['defaultRate'], DEFAULT_SETTINGS.smartSpeed.defaultRate),
      presets: sanitizePresets(smartSpeedRaw['presets'], DEFAULT_SETTINGS.smartSpeed.presets),
      channelRates: sanitizeChannelRates(smartSpeedRaw['channelRates']),
      videoFpsLimit: VIDEO_FPS_LIMITS.find((v) => v === smartSpeedRaw['videoFpsLimit']) ?? 'auto',
      preferredQuality: sanitizePreferredQuality(smartSpeedRaw['preferredQuality']),
      preferHdr: readBoolean(smartSpeedRaw['preferHdr'], DEFAULT_SETTINGS.smartSpeed.preferHdr),
      audioChannels: AUDIO_CHANNELS.find((c) => c === smartSpeedRaw['audioChannels']) ?? 'auto',
      audioCodec: AUDIO_CODECS.find((c) => c === smartSpeedRaw['audioCodec']) ?? 'auto',
      audioBitrate: AUDIO_BITRATES.find((c) => c === smartSpeedRaw['audioBitrate']) ?? 'auto',
      audioLanguage: audioLanguageCode(smartSpeedRaw['audioLanguage']) ?? 'auto',
      preferredCodec: VIDEO_CODEC_PREFERENCES.find((c) => c === smartSpeedRaw['preferredCodec']) ?? 'auto',
      preferOriginalAudio: readBoolean(
        smartSpeedRaw['preferOriginalAudio'],
        DEFAULT_SETTINGS.smartSpeed.preferOriginalAudio,
      ),
    },
    smartSkip: {
      enabled: readBoolean(smartSkipRaw['enabled'], DEFAULT_SETTINGS.smartSkip.enabled),
      apiBaseUrl: sanitizeHttpsOriginUrl(
        smartSkipRaw['apiBaseUrl'],
        DEFAULT_SETTINGS.smartSkip.apiBaseUrl,
      ),
      categoryPolicies: sanitizeCategoryPolicies(smartSkipRaw['categoryPolicies']),
      highlight: readBoolean(smartSkipRaw['highlight'], DEFAULT_SETTINGS.smartSkip.highlight),
      showOnBar: readBoolean(smartSkipRaw['showOnBar'], DEFAULT_SETTINGS.smartSkip.showOnBar),
      channelAllowlist: sanitizeIdList(smartSkipRaw['channelAllowlist']),
    },
    clearView: {
      enabled: readBoolean(clearViewRaw['enabled'], DEFAULT_SETTINGS.clearView.enabled),
      apiBaseUrl: sanitizeHttpsOriginUrl(
        clearViewRaw['apiBaseUrl'],
        DEFAULT_SETTINGS.clearView.apiBaseUrl,
      ),
      thumbnailBaseUrl: sanitizeHttpsOriginUrl(
        clearViewRaw['thumbnailBaseUrl'],
        DEFAULT_SETTINGS.clearView.thumbnailBaseUrl,
      ),
      replaceTitles: readBoolean(
        clearViewRaw['replaceTitles'],
        DEFAULT_SETTINGS.clearView.replaceTitles,
      ),
      replaceThumbnails: readBoolean(
        clearViewRaw['replaceThumbnails'],
        DEFAULT_SETTINGS.clearView.replaceThumbnails,
      ),
      minVotesThreshold: clampInt(
        clearViewRaw['minVotesThreshold'],
        -5,
        1000,
        DEFAULT_SETTINGS.clearView.minVotesThreshold,
      ),
    },
    contentFilter: {
      enabled: readBoolean(contentFilterRaw['enabled'], DEFAULT_SETTINGS.contentFilter.enabled),
      cosmeticFiltering: readBoolean(
        contentFilterRaw['cosmeticFiltering'],
        DEFAULT_SETTINGS.contentFilter.cosmeticFiltering,
      ),
      hidePaidPromotionOverlay: readBoolean(
        contentFilterRaw['hidePaidPromotionOverlay'],
        DEFAULT_SETTINGS.contentFilter.hidePaidPromotionOverlay,
      ),
      hideEndScreens: readBoolean(
        contentFilterRaw['hideEndScreens'],
        DEFAULT_SETTINGS.contentFilter.hideEndScreens,
      ),
      hideSignInReminders: readBoolean(
        contentFilterRaw['hideSignInReminders'],
        DEFAULT_SETTINGS.contentFilter.hideSignInReminders,
      ),
      suppressStillWatching: readBoolean(
        contentFilterRaw['suppressStillWatching'],
        DEFAULT_SETTINGS.contentFilter.suppressStillWatching,
      ),
      fastForwardPlayerAds: readBoolean(
        contentFilterRaw['fastForwardPlayerAds'],
        DEFAULT_SETTINGS.contentFilter.fastForwardPlayerAds,
      ),
      hideShorts: readBoolean(
        contentFilterRaw['hideShorts'],
        DEFAULT_SETTINGS.contentFilter.hideShorts,
      ),
      hideLive: readBoolean(contentFilterRaw['hideLive'], DEFAULT_SETTINGS.contentFilter.hideLive),
      hideUpcoming: readBoolean(contentFilterRaw['hideUpcoming'], DEFAULT_SETTINGS.contentFilter.hideUpcoming),
      hidePlayerExtras: readBoolean(
        contentFilterRaw['hidePlayerExtras'],
        DEFAULT_SETTINGS.contentFilter.hidePlayerExtras,
      ),
      hideWatchedAtPercent: readStep(
        contentFilterRaw['hideWatchedAtPercent'],
        WATCHED_PERCENT_STEPS,
        DEFAULT_SETTINGS.contentFilter.hideWatchedAtPercent,
      ),
      hiddenGuideEntries: readGuideEntries(contentFilterRaw['hiddenGuideEntries']),
      hiddenChannels: readChannelIds(contentFilterRaw['hiddenChannels']),
    },
    display: {
      enabled: readBoolean(displayRaw['enabled'], DEFAULT_SETTINGS.display.enabled),
      autoFrameRate: readBoolean(
        displayRaw['autoFrameRate'],
        DEFAULT_SETTINGS.display.autoFrameRate,
      ),
      seamlessOnly:
        typeof raw['schemaVersion'] === 'number' && raw['schemaVersion'] >= 6
          ? readBoolean(displayRaw['seamlessOnly'], DEFAULT_SETTINGS.display.seamlessOnly)
          : DEFAULT_SETTINGS.display.seamlessOnly,
      dimAfterMinutes: readStep(
        displayRaw['dimAfterMinutes'],
        DIM_AFTER_MINUTES_STEPS,
        DEFAULT_SETTINGS.display.dimAfterMinutes,
      ),
      switchHoldMs: readStep(
        displayRaw['switchHoldMs'],
        SWITCH_HOLD_MS_STEPS,
        DEFAULT_SETTINGS.display.switchHoldMs,
      ),
    },
    captions: {
      fontSizePercent: clampInt(
        captionsRaw['fontSizePercent'],
        50,
        300,
        DEFAULT_SETTINGS.captions.fontSizePercent,
      ),
      textColor: sanitizeColorToken(
        captionsRaw['textColor'],
        DEFAULT_SETTINGS.captions.textColor,
      ),
      backgroundColor: sanitizeColorToken(
        captionsRaw['backgroundColor'],
        DEFAULT_SETTINGS.captions.backgroundColor,
      ),
      edgeStyle: sanitizeEdgeStyle(
        captionsRaw['edgeStyle'],
        DEFAULT_SETTINGS.captions.edgeStyle,
      ),
    },
    ui: {
      enabled: readBoolean(uiRaw['enabled'], DEFAULT_SETTINGS.ui.enabled),
      theme: uiRaw['theme'] === 'standard' ? 'standard' : 'amoled',
      showClock: readBoolean(uiRaw['showClock'], DEFAULT_SETTINGS.ui.showClock),
      showResolution: readBoolean(uiRaw['showResolution'], DEFAULT_SETTINGS.ui.showResolution),
      showAudio: readBoolean(uiRaw['showAudio'], DEFAULT_SETTINGS.ui.showAudio),
      clock24Hour: readBoolean(uiRaw['clock24Hour'], DEFAULT_SETTINGS.ui.clock24Hour),
      reduceMotion: readBoolean(uiRaw['reduceMotion'], DEFAULT_SETTINGS.ui.reduceMotion),
      menuSize: MENU_SIZES.find((size) => size === uiRaw['menuSize']) ?? DEFAULT_SETTINGS.ui.menuSize,
      highContrast: readBoolean(uiRaw['highContrast'], DEFAULT_SETTINGS.ui.highContrast),
      locale: sanitizeShortToken(uiRaw['locale'], 16, DEFAULT_SETTINGS.ui.locale),
      numberKeySeek: readBoolean(uiRaw['numberKeySeek'], DEFAULT_SETTINGS.ui.numberKeySeek),
      resumePosition: readBoolean(uiRaw['resumePosition'], DEFAULT_SETTINGS.ui.resumePosition),
      startPage: START_PAGES.find((page) => page === uiRaw['startPage']) ?? DEFAULT_SETTINGS.ui.startPage,
      skipAccountQuestion: readBoolean(uiRaw['skipAccountQuestion'], DEFAULT_SETTINGS.ui.skipAccountQuestion),
      sharpThumbnails: readBoolean(uiRaw['sharpThumbnails'], DEFAULT_SETTINGS.ui.sharpThumbnails),
    },
    update: {
      enabled: readBoolean(updateRaw['enabled'], DEFAULT_SETTINGS.update.enabled),
      autoCheck: readBoolean(updateRaw['autoCheck'], DEFAULT_SETTINGS.update.autoCheck),
    },
  };

  return { settings, didMigrate };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStep(value: unknown, steps: readonly number[], fallback: number): number {
  return typeof value === 'number' && steps.includes(value) ? value : fallback;
}

function readGuideEntries(value: unknown): readonly GuideEntry[] {
  if (!Array.isArray(value)) return [];
  return GUIDE_ENTRIES.filter((entry) => value.includes(entry));
}

function readChannelIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isChannelId))].slice(0, MAX_HIDDEN_CHANNELS);
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function clampRate(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.25 || value > 4) {
    return fallback;
  }
  return Math.round(value * 100) / 100;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(min, rounded));
}

function sanitizePresets(value: unknown, fallback: readonly number[]): readonly number[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const valid = Array.from(
    new Set(
      value
        .filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
        .filter((item) => item >= 0.25 && item <= 4)
        .map((item) => Math.round(item * 100) / 100),
    ),
  ).sort((a, b) => a - b);
  return valid.length > 0 && valid.length <= 16 ? valid : fallback;
}

function sanitizeChannelRates(value: unknown): Readonly<Record<string, number>> {
  if (!isObjectRecord(value)) {
    return {};
  }
  const out: Record<string, number> = {};
  let count = 0;
  for (const [channelId, rawRate] of Object.entries(value)) {
    if (count >= 256) break;
    if (
      channelId.length > 0 &&
      channelId.length <= 64 &&
      channelId !== '__proto__' &&
      typeof rawRate === 'number' &&
      Number.isFinite(rawRate) &&
      rawRate >= 0.25 &&
      rawRate <= 4
    ) {
      out[channelId] = Math.round(rawRate * 100) / 100;
      count += 1;
    }
  }
  return out;
}

function sanitizeHttpsOriginUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
      return fallback;
    }
    return parsed.origin;
  } catch {
    return fallback;
  }
}

/** Skip categories of the SponsorBlock server `categoryList`, in its order. */
export const ALL_SPONSOR_CATEGORIES: readonly SponsorCategory[] = [
  'sponsor',
  'selfpromo',
  'interaction',
  'intro',
  'outro',
  'preview',
  'hook',
  'music_offtopic',
  'filler',
];

function sanitizeCategoryPolicies(
  value: unknown,
): Readonly<Record<SponsorCategory, SkipPolicy>> {
  const source = isObjectRecord(value) ? value : {};
  const out = { ...DEFAULT_SETTINGS.smartSkip.categoryPolicies };
  for (const category of ALL_SPONSOR_CATEGORIES) {
    const candidate = source[category];
    if (candidate === 'auto' || candidate === 'manual' || candidate === 'off') {
      out[category] = candidate;
    }
  }
  return out;
}

function sanitizeIdList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (result.length >= MAX_SKIP_EXEMPTIONS) break;
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed.length > 0 && trimmed.length <= 64 && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function sanitizeShortToken(value: unknown, maxLen: number, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function sanitizeColorToken(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (
    /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(trimmed) ||
    /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(trimmed)
  ) {
    return trimmed;
  }
  return fallback;
}

function sanitizeEdgeStyle(value: unknown, fallback: CaptionEdgeStyle): CaptionEdgeStyle {
  if (
    value === 'none' ||
    value === 'drop-shadow' ||
    value === 'raised' ||
    value === 'depressed' ||
    value === 'uniform'
  ) {
    return value;
  }
  return fallback;
}

// The former Screen max ('screen', up to 0.1.16) reads as Auto, which is bounded by the output mode.
function sanitizePreferredQuality(value: unknown): PreferredVideoQuality {
  if (
    value === 'auto' ||
    value === '4320p' ||
    value === '2880p' ||
    value === '2160p' ||
    value === '1440p' ||
    value === '1080p' ||
    value === '720p' ||
    value === '480p' ||
    value === '360p' ||
    value === '240p' ||
    value === '144p'
  ) {
    return value;
  }
  return 'auto';
}
