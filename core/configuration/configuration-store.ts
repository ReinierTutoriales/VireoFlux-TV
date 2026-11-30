import { TypedEventBus, type DisposeFn } from '../events/typed-event-bus.js';

export const SETTINGS_STORAGE_KEY = 'vireoflux.settings';
export const CURRENT_SETTINGS_SCHEMA_VERSION = 2;

export type SkipPolicy = 'auto' | 'manual' | 'off';

export type SponsorCategory =
  | 'sponsor'
  | 'selfpromo'
  | 'interaction'
  | 'intro'
  | 'outro'
  | 'preview'
  | 'music_offtopic'
  | 'filler';

export interface SmartSpeedSettings {
  readonly enabled: boolean;
  readonly defaultRate: number;
  readonly preservesPitch: boolean;
  readonly presets: readonly number[];
  readonly channelRates: Readonly<Record<string, number>>;
}

export interface SmartSkipSettings {
  readonly enabled: boolean;
  readonly apiBaseUrl: string;
  readonly categoryPolicies: Readonly<Record<SponsorCategory, SkipPolicy>>;
  readonly channelAllowlist: readonly string[];
  readonly trackSavedTime: boolean;
}

export interface ClearViewSettings {
  readonly enabled: boolean;
  readonly apiBaseUrl: string;
  readonly replaceTitles: boolean;
  readonly replaceThumbnails: boolean;
  readonly minVotesThreshold: number;
}

export interface ContentFilterSettings {
  readonly enabled: boolean;
  readonly cosmeticFiltering: boolean;
}

export interface VireoFluxSettings {
  readonly schemaVersion: typeof CURRENT_SETTINGS_SCHEMA_VERSION;
  readonly smartSpeed: SmartSpeedSettings;
  readonly smartSkip: SmartSkipSettings;
  readonly clearView: ClearViewSettings;
  readonly contentFilter: ContentFilterSettings;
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

export const DEFAULT_SETTINGS: VireoFluxSettings = {
  schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
  smartSpeed: {
    enabled: true,
    defaultRate: 1,
    preservesPitch: true,
    presets: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    channelRates: {},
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
      music_offtopic: 'off',
      filler: 'off',
    },
    channelAllowlist: [],
    trackSavedTime: true,
  },
  clearView: {
    enabled: false,
    apiBaseUrl: 'https://sponsor.ajay.app',
    replaceTitles: true,
    replaceThumbnails: false,
    minVotesThreshold: 0,
  },
  contentFilter: {
    enabled: false,
    cosmeticFiltering: false,
  },
};

interface SettingsEvents {
  readonly changed: {
    readonly previous: VireoFluxSettings;
    readonly current: VireoFluxSettings;
  };
}

/**
 * Single source of truth for owned VireoFlux TV settings with schema migration and serialized writes.
 */
export class ConfigurationStore {
  private readonly storage: StorageAdapter;
  private readonly bus = new TypedEventBus<SettingsEvents>();
  private current: VireoFluxSettings = DEFAULT_SETTINGS;
  private writeChain: Promise<void> = Promise.resolve();
  private disposed = false;

  public constructor(storage?: StorageAdapter) {
    this.storage = storage ?? new InMemoryStorageAdapter();
  }

  public async load(): Promise<VireoFluxSettings> {
    const raw = await this.storage.read(SETTINGS_STORAGE_KEY);
    if (!raw) {
      this.current = DEFAULT_SETTINGS;
      return this.current;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.current = DEFAULT_SETTINGS;
      return this.current;
    }

    const migrated = migrateSettings(parsed);
    const previous = this.current;
    this.current = migrated.settings;
    if (migrated.didMigrate) {
      await this.enqueueWrite(this.current);
    }
    if (JSON.stringify(previous) !== JSON.stringify(this.current)) {
      this.bus.emit('changed', { previous, current: this.current });
    }
    return this.current;
  }

  public get(): VireoFluxSettings {
    return this.current;
  }

  public onChange(
    listener: (payload: {
      readonly previous: VireoFluxSettings;
      readonly current: VireoFluxSettings;
    }) => void,
  ): DisposeFn {
    return this.bus.subscribe('changed', listener);
  }

  public async update(
    updater: (current: VireoFluxSettings) => VireoFluxSettings,
  ): Promise<VireoFluxSettings> {
    if (this.disposed) {
      throw new Error('ConfigurationStore is disposed');
    }
    const previous = this.current;
    const candidate = updater(previous);
    const validated = migrateSettings(candidate).settings;
    this.current = validated;
    await this.enqueueWrite(validated);
    if (JSON.stringify(previous) !== JSON.stringify(validated)) {
      this.bus.emit('changed', { previous, current: validated });
    }
    return validated;
  }

  public dispose(): void {
    this.disposed = true;
    this.bus.dispose();
  }

  private enqueueWrite(snapshot: VireoFluxSettings): Promise<void> {
    const serialized = JSON.stringify(snapshot);
    const nextWrite = this.writeChain.then(async () => {
      await this.storage.writeAtomic(SETTINGS_STORAGE_KEY, serialized);
    });
    // Keep chain alive even if an earlier write rejected.
    this.writeChain = nextWrite.catch(() => undefined);
    return nextWrite;
  }
}

export function migrateSettings(raw: unknown): {
  readonly settings: VireoFluxSettings;
  readonly didMigrate: boolean;
} {
  if (!isObjectRecord(raw)) {
    return { settings: DEFAULT_SETTINGS, didMigrate: true };
  }

  const rawVersion = typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 1;
  let working: Record<string, unknown> = { ...raw };
  let didMigrate = rawVersion !== CURRENT_SETTINGS_SCHEMA_VERSION;

  // v1 -> v2 migration: flat `playbackSpeed` / `sponsorBlockEnabled` legacy keys into scoped module blocks.
  if (rawVersion < 2) {
    const legacyRate =
      typeof working['playbackSpeed'] === 'number' ? working['playbackSpeed'] : undefined;
    const existingSpeed = isObjectRecord(working['smartSpeed']) ? working['smartSpeed'] : {};
    working = {
      ...working,
      schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
      smartSpeed: {
        ...existingSpeed,
        ...(legacyRate !== undefined ? { defaultRate: legacyRate } : {}),
      },
    };
    didMigrate = true;
  }

  const smartSpeedRaw = isObjectRecord(working['smartSpeed']) ? working['smartSpeed'] : {};
  const smartSkipRaw = isObjectRecord(working['smartSkip']) ? working['smartSkip'] : {};
  const clearViewRaw = isObjectRecord(working['clearView']) ? working['clearView'] : {};
  const contentFilterRaw = isObjectRecord(working['contentFilter'])
    ? working['contentFilter']
    : {};

  const settings: VireoFluxSettings = {
    schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
    smartSpeed: {
      enabled: readBoolean(smartSpeedRaw['enabled'], DEFAULT_SETTINGS.smartSpeed.enabled),
      defaultRate: clampRate(smartSpeedRaw['defaultRate'], DEFAULT_SETTINGS.smartSpeed.defaultRate),
      preservesPitch: readBoolean(
        smartSpeedRaw['preservesPitch'],
        DEFAULT_SETTINGS.smartSpeed.preservesPitch,
      ),
      presets: sanitizePresets(smartSpeedRaw['presets'], DEFAULT_SETTINGS.smartSpeed.presets),
      channelRates: sanitizeChannelRates(smartSpeedRaw['channelRates']),
    },
    smartSkip: {
      enabled: readBoolean(smartSkipRaw['enabled'], DEFAULT_SETTINGS.smartSkip.enabled),
      apiBaseUrl: sanitizeHttpsOriginUrl(
        smartSkipRaw['apiBaseUrl'],
        DEFAULT_SETTINGS.smartSkip.apiBaseUrl,
      ),
      categoryPolicies: sanitizeCategoryPolicies(smartSkipRaw['categoryPolicies']),
      channelAllowlist: sanitizeIdList(smartSkipRaw['channelAllowlist']),
      trackSavedTime: readBoolean(
        smartSkipRaw['trackSavedTime'],
        DEFAULT_SETTINGS.smartSkip.trackSavedTime,
      ),
    },
    clearView: {
      enabled: readBoolean(clearViewRaw['enabled'], DEFAULT_SETTINGS.clearView.enabled),
      apiBaseUrl: sanitizeHttpsOriginUrl(
        clearViewRaw['apiBaseUrl'],
        DEFAULT_SETTINGS.clearView.apiBaseUrl,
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
    },
  };

  return { settings, didMigrate };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

const ALL_SPONSOR_CATEGORIES: readonly SponsorCategory[] = [
  'sponsor',
  'selfpromo',
  'interaction',
  'intro',
  'outro',
  'preview',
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
    if (result.length >= 256) break;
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
