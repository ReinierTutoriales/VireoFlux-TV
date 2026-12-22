import { VIDEO_LEVELS, outputLevel } from '../../core/configuration/video-quality.js';
import {
  ALL_SPONSOR_CATEGORIES,
  DISCOVERY_DAYS,
  effectiveAudioCodec,
  AUDIO_LANGUAGES,
  VIDEO_FPS_LIMITS,
  DIM_AFTER_MINUTES_STEPS,
  SWITCH_HOLD_MS_STEPS,
  WATCHED_PERCENT_STEPS,
  GUIDE_ENTRIES,
  type AudioChannels,
  type CaptionEdgeStyle,
  type ConfigurationStore,
  type SkipPolicy,
  type SponsorCategory,
  type VireoFluxSettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import { createDocumentStylesheet, type DocumentStylesheet } from '../../core/runtime/document-stylesheet.js';
import { keyRepeatTracker, type KeyRepeatTracker } from '../../core/runtime/key-repeat.js';
import type { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { FLUX_EMBLEM_RING, FLUX_EMBLEM_V } from './flux-brand.js';
import { FLUX_ICONS, type FluxIcon } from './flux-icons.js';
import {
  formatMessage,
  hasMessage,
  localizeItemText,
  resolveLocale,
  type FluxLocale,
  type FluxMessageKey,
} from './flux-strings.js';

export type FluxUISettingCategory =
  | 'Protection'
  | 'Playback'
  | 'Video'
  | 'Discovery'
  | 'Audio'
  | 'Skip'
  | 'Clarity'
  | 'Display'
  | 'Captions'
  | 'Interface'
  | 'Updates'
  | 'Support';

/**
 * One row of a settings page. Rows use only the controls of TV Material 3 settings lists: a
 * switch for on or off, a list of options (radio buttons, or checkboxes for `multi`) for every
 * other value, a one-shot action and a read-only line of information. There are no left and
 * right value steppers.
 */
export interface FluxUISettingItem {
  readonly id: string;
  readonly category?: FluxUISettingCategory | string;
  readonly label: string;
  readonly description: string;
  readonly kind?: 'switch' | 'action' | 'choice' | 'info';
  readonly getValue: (settings: VireoFluxSettings) => boolean;
  readonly getDisplayValue?: (settings: VireoFluxSettings, env: FluxChoiceEnv) => string;
  /** For `choice` rows: the options of the list that OK opens, in display order. */
  readonly getChoices?: (settings: VireoFluxSettings, env: FluxChoiceEnv) => readonly FluxChoice[];
  /** For `choice` rows: several options can be on; choosing one toggles it and keeps the list open. */
  readonly multi?: boolean;
  readonly toggle: (current: VireoFluxSettings) => VireoFluxSettings;
  /**
   * For `action` rows: runs once per activation and returns optional feedback. The overlay
   * closes first unless the action only manages settings or shows feedback.
   */
  readonly run?: (signal?: AbortSignal) => Promise<string | null>;
  readonly keepOpen?: boolean;
  readonly exclusive?: boolean;
  /** For `action` rows that replace settings: OK opens Confirm and Cancel first. */
  readonly confirm?: boolean;
  /** For `action` rows that switch something for the current video or channel: its state now. */
  readonly getSwitch?: (settings: VireoFluxSettings) => boolean;
  /** For `info` rows: the text shown under the label, read each time the page is shown. */
  readonly getInfo?: () => string | null | Promise<string | null>;
  /** Why the row cannot be used now, shown under its description; null when it can. */
  readonly unavailable?: (settings: VireoFluxSettings) => FluxMessageKey | null;
}

/** One option of a `choice` row's list; its label is the message `value.<value>`. */
export interface FluxChoice {
  readonly value: string;
  readonly selected: boolean;
  readonly apply: (settings: VireoFluxSettings) => VireoFluxSettings;
}

/** What this TV can show, for lists and values that depend on it. */
export interface FluxChoiceEnv {
  /** Lines of the current output mode, when native reports it. */
  readonly outputLines?: number;
  readonly supportsHdr: boolean;
}

/** Builds a row that opens a list of options and shows the chosen one. */
export function choiceItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  getDisplayValue: (s: VireoFluxSettings, env: FluxChoiceEnv) => string,
  getChoices: (s: VireoFluxSettings, env: FluxChoiceEnv) => readonly FluxChoice[],
): FluxUISettingItem {
  return { id, category, kind: 'choice', label, description, getValue, getDisplayValue, getChoices, toggle: (s) => s };
}

/**
 * A `choice` row over a fixed list of values. `show` names a value: it is the option's label
 * (through `value.<name>` when such a message exists) and the value the row displays.
 */
export function listItem<T extends string | number>(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  values: (s: VireoFluxSettings) => readonly T[],
  current: (s: VireoFluxSettings) => T,
  show: (value: T) => string,
  set: (s: VireoFluxSettings, value: T) => VireoFluxSettings,
): FluxUISettingItem {
  return choiceItem(id, category, label, description, getValue, (s) => show(current(s)), (s) => {
    const now = current(s);
    return values(s).map((value): FluxChoice => ({ value: show(value), selected: value === now, apply: (c) => set(c, value) }));
  });
}

/** Builds a one-shot action row that never changes settings by itself. */
export function actionItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  run: (signal?: AbortSignal) => Promise<string | null>,
  behavior?: Pick<FluxUISettingItem, 'keepOpen' | 'exclusive' | 'confirm' | 'getSwitch' | 'unavailable'>,
): FluxUISettingItem {
  return {
    id,
    category,
    kind: 'action',
    label,
    description,
    getValue: (s) => behavior?.getSwitch?.(s) ?? false,
    toggle: (s) => s,
    run,
    ...behavior,
  };
}

/** Builds a read-only row: its text under the label is what `getInfo` reports now. */
export function infoItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getInfo: () => string | null | Promise<string | null>,
): FluxUISettingItem {
  return { id, category, kind: 'info', label, description, getValue: () => false, toggle: (s) => s, getInfo };
}

export interface FluxPlayerHudState {
  readonly active: boolean;
  readonly playbackRate?: number;
  readonly queueIndex?: number;
  readonly queueTotal?: number;
  readonly requestedFrameRate?: number | null;
  readonly qualityLabel?: string | null;
  readonly audioLabel?: string | null;
}

export function shownQuality(s: VireoFluxSettings, env: FluxChoiceEnv): string {
  const stored = s.smartSpeed.preferredQuality ?? 'auto';
  const level = stored === 'auto' ? outputLevel(env.outputLines)?.[1] ?? 'auto' : stored;
  return level !== 'auto' && s.smartSpeed.preferHdr && env.supportsHdr ? `${level}-hdr` : level;
}

function qualityChoices(s: VireoFluxSettings, env: FluxChoiceEnv): readonly FluxChoice[] {
  const current = shownQuality(s, env);
  return VIDEO_LEVELS.flatMap(([, level]) =>
    (env.supportsHdr ? [true, false] : [false]).map((hdr): FluxChoice => {
      const value = hdr ? `${level}-hdr` : level;
      return {
        value,
        selected: value === current,
        apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, preferredQuality: level, preferHdr: hdr } }),
      };
    }));
}

/**
 * Audio formats the native filter can apply (channels, codec, bitrate), as one list. The first
 * leaves the video's audio untouched.
 */
const AUDIO_FORMATS: readonly (readonly [string, AudioChannels, string, string])[] = [
  ['audio-original', 'auto', 'auto', 'auto'],
  ['audio-eac3', '5.1', 'eac3', 'highest'],
  ['audio-ac3', '5.1', 'ac3', 'highest'],
  ['audio-opus-high', 'stereo', 'opus', 'highest'],
  ['audio-opus-low', 'stereo', 'opus', 'lowest'],
  ['audio-aac', 'stereo', 'aac', 'highest'],
];

/** The stored audio preferences as one of AUDIO_FORMATS, or `audio-custom` for another mix. */
export function audioFormatValue(s: VireoFluxSettings): string {
  const { audioChannels, audioBitrate } = s.smartSpeed;
  const codec = effectiveAudioCodec(s.smartSpeed);
  const found = AUDIO_FORMATS.find(([, channels, c, bitrate]) =>
    channels === audioChannels && c === codec && bitrate === audioBitrate);
  return found?.[0] ?? 'audio-custom';
}

function audioFormatChoices(s: VireoFluxSettings): readonly FluxChoice[] {
  const current = audioFormatValue(s);
  return AUDIO_FORMATS.map(([value, audioChannels, audioCodec, audioBitrate]): FluxChoice => ({
    value,
    selected: value === current,
    apply: (c) => ({
      ...c,
      smartSpeed: {
        ...c.smartSpeed,
        audioChannels,
        audioCodec: audioCodec as VireoFluxSettings['smartSpeed']['audioCodec'],
        audioBitrate: audioBitrate as VireoFluxSettings['smartSpeed']['audioBitrate'],
      },
    }),
  }));
}

const CAPTION_SIZES: readonly number[] = [75, 100, 125, 150, 175, 200];
const SKIP_POLICIES: readonly SkipPolicy[] = ['auto', 'manual', 'off'];
const MENU_LOCALES: readonly string[] = ['auto', 'es', 'en'];

/** Caption colors by name, as stored CSS values. */
const CAPTION_TEXT_COLORS: readonly (readonly [string, string])[] = [
  ['white', '#FFFFFF'], ['yellow', '#FFFF00'], ['cyan', '#00FFFF'], ['green', '#00FF00'],
];
const CAPTION_BACKGROUNDS: readonly (readonly [string, string])[] = [
  ['bg0', 'rgba(0, 0, 0, 0)'], ['bg50', 'rgba(0, 0, 0, 0.5)'], ['bg75', 'rgba(0, 0, 0, 0.75)'], ['bg100', 'rgba(0, 0, 0, 1)'],
];
const CAPTION_EDGES: readonly CaptionEdgeStyle[] = ['none', 'drop-shadow', 'raised', 'depressed', 'uniform'];

/** The named choice for a stored value; an unlisted custom value reads as the first name. */
function namedChoice(table: readonly (readonly [string, string])[], value: string): string {
  return table.find(([, css]) => css.replace(/\s/g, '').toLowerCase() === value.replace(/\s/g, '').toLowerCase())?.[0] ??
    table[0]?.[0] ?? '';
}

function namedValue(table: readonly (readonly [string, string])[], name: string, fallback: string): string {
  return table.find(([entry]) => entry === name)?.[1] ?? fallback;
}

/** English row text per skip category; Spanish lives in flux-strings. */
const SKIP_CATEGORY_TEXT: Readonly<Record<SponsorCategory, { label: string; description: string }>> = {
  sponsor: { label: 'Sponsors', description: 'Paid promotion inside the video' },
  selfpromo: { label: 'Self-promotion', description: 'Merch, other channels and unpaid shout-outs' },
  interaction: { label: 'Interaction reminders', description: 'Requests to like, subscribe or comment' },
  intro: { label: 'Intros', description: 'Opening animations and title cards' },
  outro: { label: 'Endings', description: 'End cards and credits' },
  preview: { label: 'Previews and recaps', description: 'What is coming up or what happened before' },
  hook: { label: 'Hooks and greetings', description: 'Teasers of the video, greetings and goodbyes' },
  music_offtopic: { label: 'Non-music sections', description: 'Talking or scenes in music videos' },
  filler: { label: 'Filler', description: 'Tangents and jokes off the main topic' },
};

/**
 * Returns the list offset that keeps a row of `height` at `top` fully visible in a `view`-tall
 * window over `content`, with `margin` of room around it; it moves only as far as needed.
 */
export function listScrollOffset(
  current: number,
  top: number,
  height: number,
  view: number,
  content: number,
  margin: number,
): number {
  let next = current;
  if (top - margin < next) {
    next = top - margin;
  } else if (top + height + margin > next + view) {
    next = top + height + margin - view;
  }
  return Math.round(Math.min(Math.max(0, content - view), Math.max(0, next)));
}

export function listScrollIndicator(
  view: number,
  content: number,
  offset: number,
): { readonly visible: boolean; readonly thumbHeight: number; readonly thumbOffset: number } {
  if (view <= 0 || content <= view) {
    return { visible: false, thumbHeight: 0, thumbOffset: 0 };
  }
  const thumbHeight = Math.max(Math.min(view, 24), Math.round((view * view) / content));
  const maxOffset = content - view;
  const maxTravel = Math.max(0, view - thumbHeight);
  const clamped = Math.max(0, Math.min(maxOffset, offset));
  const thumbOffset = maxOffset > 0 ? Math.round((clamped / maxOffset) * maxTravel) : 0;
  return { visible: true, thumbHeight, thumbOffset };
}

/** Rows that apply only through FluxShield's native engine. */
const SHIELD_ROWS: ReadonlySet<string> = new Set([
  'contentFilter.cosmeticFiltering',
  'contentFilter.hideShorts',
  'contentFilter.hidePaidPromotionOverlay',
  'contentFilter.hideEndScreens',
  'contentFilter.hideSignInReminders',
  'contentFilter.fastForwardPlayerAds',
  'contentFilter.suppressStillWatching',
  'contentFilter.hideWatchedAtPercent',
  'contentFilter.hiddenGuideEntries',
  'contentFilter.hideChannel',
]);

/** The switch a row depends on when that switch is off; such a row is shown disabled. */
export function disabledDependency(id: string, settings: VireoFluxSettings): FluxMessageKey | null {
  if (SHIELD_ROWS.has(id) && !settings.contentFilter.enabled) return 'dependency.shield';
  if (id.startsWith('smartSkip.policy.') && !settings.smartSkip.enabled) return 'dependency.skip';
  if (id === 'smartSkip.channelExemption' && !settings.smartSkip.enabled) return 'dependency.skip';
  if (id.startsWith('clearView.replace') && !settings.clearView.enabled) return 'dependency.clarity';
  if (id.startsWith('captions.') && id !== 'captions.enabled' && !settings.captions.enabled) return 'dependency.captions';
  // Pitch and channel speeds apply only through the speed module.
  if ((id === 'smartSpeed.defaultRate' || id === 'smartSpeed.preservesPitch' || id === 'smartSpeed.channelRate') &&
      !settings.smartSpeed.enabled) return 'dependency.speed';
  // Local history only feeds Fresh autoplay; without it nothing reads the history.
  if ((id === 'ui.discoveryEnabled' || id === 'ui.discoveryDays') && !settings.ui.freshAutoplay) return 'dependency.freshAutoplay';
  if (id === 'ui.discoveryDays' && !settings.ui.discoveryEnabled) return 'dependency.discovery';
  if ((id === 'display.seamlessOnly' || id === 'display.switchHoldMs') &&
      !(settings.display.enabled && settings.display.autoFrameRate)) return 'dependency.display';
  if (id === 'ui.clock24Hour' && !settings.ui.showClock) return 'dependency.clock';
  return null;
}

/** Structural equality of plain settings values (objects, arrays and primitives). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * Applies an option against the settings current when the queued write runs. Choosing what is
 * already stored returns the same object, so nothing is serialized or written.
 */
function applyIfChanged(current: VireoFluxSettings, choice: FluxChoice): VireoFluxSettings {
  const next = choice.apply(current);
  return sameValue(next, current) ? current : next;
}

function boolItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  toggle: (s: VireoFluxSettings) => VireoFluxSettings,
): FluxUISettingItem {
  return { id, category, label, description, getValue, toggle };
}

function languageItem(choices: () => readonly string[]): FluxUISettingItem {
  return listItem(
    'smartSpeed.audioLanguage',
    'Audio',
    'Preferred language',
    'On the next title, when a single matching track exists',
    (s) => s.smartSpeed.audioLanguage !== 'auto',
    () => choices(),
    (s) => s.smartSpeed.audioLanguage,
    (value) => value,
    (s, audioLanguage) => ({ ...s, smartSpeed: { ...s.smartSpeed, audioLanguage } }),
  );
}

const offOr = (value: number, text: string): string => (value > 0 ? text : 'off');

const DEFAULT_SETTINGS_ITEMS: readonly FluxUISettingItem[] = [
  boolItem(
    'contentFilter.enabled',
    'Protection',
    'FluxShield',
    'Blocks ads in videos and on the home screen',
    (s) => s.contentFilter.enabled,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }),
  ),
  boolItem(
    'contentFilter.cosmeticFiltering',
    'Protection',
    'Hide promoted content',
    'Removes sponsored cards and shelves',
    (s) => s.contentFilter.cosmeticFiltering,
    (s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, cosmeticFiltering: !s.contentFilter.cosmeticFiltering },
    }),
  ),
  boolItem(
    'contentFilter.hideShorts',
    'Protection',
    'Hide Shorts',
    'Removes Shorts shelves, tiles and the side menu entry',
    (s) => s.contentFilter.hideShorts,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideShorts: !s.contentFilter.hideShorts } }),
  ),
  boolItem(
    'contentFilter.hidePaidPromotionOverlay',
    'Protection',
    'Hide paid promotion notice',
    'Removes the paid promotion label shown over videos',
    (s) => s.contentFilter.hidePaidPromotionOverlay,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hidePaidPromotionOverlay: !s.contentFilter.hidePaidPromotionOverlay } }),
  ),
  boolItem(
    'contentFilter.hideEndScreens',
    'Protection',
    'Hide end screens',
    'Removes the cards shown over the last seconds of a video',
    (s) => s.contentFilter.hideEndScreens,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideEndScreens: !s.contentFilter.hideEndScreens } }),
  ),
  boolItem(
    'contentFilter.hideSignInReminders',
    'Protection',
    'Hide sign-in reminders',
    'Removes prompts that ask you to sign in, including the signed-out Home prompt',
    (s) => s.contentFilter.hideSignInReminders,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideSignInReminders: !s.contentFilter.hideSignInReminders } }),
  ),
  boolItem(
    'contentFilter.fastForwardPlayerAds',
    'Protection',
    'Fast-forward video ads',
    'Plays video ads muted at top speed instead of removing them; try it if videos stay black',
    (s) => s.contentFilter.fastForwardPlayerAds,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, fastForwardPlayerAds: !s.contentFilter.fastForwardPlayerAds } }),
  ),
  boolItem(
    'contentFilter.suppressStillWatching',
    'Protection',
    'Skip idle prompt',
    'Keeps playback going without asking if you are still watching',
    (s) => s.contentFilter.suppressStillWatching,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, suppressStillWatching: !s.contentFilter.suppressStillWatching } }),
  ),
  listItem(
    'contentFilter.hideWatchedAtPercent',
    'Protection',
    'Hide watched videos',
    'Removes feed videos watched at least this much',
    (s) => s.contentFilter.hideWatchedAtPercent > 0,
    () => WATCHED_PERCENT_STEPS,
    (s) => s.contentFilter.hideWatchedAtPercent,
    (value) => offOr(value, `${value}%`),
    (s, hideWatchedAtPercent) => ({ ...s, contentFilter: { ...s.contentFilter, hideWatchedAtPercent } }),
  ),
  {
    ...choiceItem(
      'contentFilter.hiddenGuideEntries',
      'Protection',
      'Hide in side menu',
      'Entries removed from the side menu',
      (s) => s.contentFilter.hiddenGuideEntries.length > 0,
      (s) => s.contentFilter.hiddenGuideEntries.length > 0
        ? `${s.contentFilter.hiddenGuideEntries.length}/${GUIDE_ENTRIES.length}` : 'none',
      (s) => GUIDE_ENTRIES.map((entry): FluxChoice => ({
        value: `guide-${entry}`,
        selected: s.contentFilter.hiddenGuideEntries.includes(entry),
        // Rebuilt in GUIDE_ENTRIES order so the stored list stays canonical.
        apply: (c) => ({
          ...c,
          contentFilter: {
            ...c.contentFilter,
            hiddenGuideEntries: GUIDE_ENTRIES.filter((e) => (e === entry) !== c.contentFilter.hiddenGuideEntries.includes(e)),
          },
        }),
      })),
    ),
    multi: true,
  },
  boolItem(
    'smartSpeed.enabled',
    'Playback',
    'Custom speed',
    'Remembers speed and per-channel presets',
    (s) => s.smartSpeed.enabled,
    (s) => ({ ...s, smartSpeed: { ...s.smartSpeed, enabled: !s.smartSpeed.enabled } }),
  ),
  listItem(
    'smartSpeed.defaultRate',
    'Playback',
    'Default speed',
    'Applied when each video starts',
    (s) => s.smartSpeed.defaultRate !== 1,
    (s) => s.smartSpeed.presets,
    (s) => s.smartSpeed.defaultRate,
    (value) => `${value}x`,
    (s, defaultRate) => ({ ...s, smartSpeed: { ...s.smartSpeed, defaultRate } }),
  ),
  choiceItem(
    'smartSpeed.preferredQuality',
    'Video',
    'Preferred quality',
    'Plays this quality, or the highest the video offers below it, and adapts if playback stalls. HDR from the next video, when the TV and the video have it',
    (s) => (s.smartSpeed.preferredQuality ?? 'auto') !== 'auto' || s.smartSpeed.preferHdr,
    shownQuality,
    qualityChoices,
  ),
  listItem(
    'smartSpeed.videoFpsLimit', 'Video', 'Preferred frame rate limit',
    'Prefer levels within this frame rate when the video lists them',
    (s) => (s.smartSpeed.videoFpsLimit ?? 'auto') !== 'auto',
    () => VIDEO_FPS_LIMITS,
    (s) => s.smartSpeed.videoFpsLimit ?? 'auto',
    (value) => value,
    (s, videoFpsLimit) => ({ ...s, smartSpeed: { ...s.smartSpeed, videoFpsLimit } }),
  ),
  boolItem(
    'ui.showResolution',
    'Video',
    'Show resolution on screen',
    "Shows the playing video's resolution while it plays",
    (s) => s.ui.showResolution,
    (s) => ({ ...s, ui: { ...s.ui, showResolution: !s.ui.showResolution } }),
  ),
  boolItem(
    'smartSpeed.preservesPitch',
    'Playback',
    'Keep audio pitch',
    'Natural voices at other speeds',
    (s) => s.smartSpeed.preservesPitch,
    (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preservesPitch: !s.smartSpeed.preservesPitch },
    }),
  ),
  boolItem(
    'ui.numberKeySeek',
    'Playback',
    'Number keys jump',
    'Keys 0 to 9 jump to 0% to 90% of the video',
    (s) => s.ui.numberKeySeek,
    (s) => ({ ...s, ui: { ...s.ui, numberKeySeek: !s.ui.numberKeySeek } }),
  ),
  choiceItem(
    'smartSpeed.audioFormat',
    'Audio',
    'Preferred audio',
    'From the next video, when the video offers it and the TV plays it',
    (s) => audioFormatValue(s) !== 'audio-original',
    audioFormatValue,
    audioFormatChoices,
  ),
  boolItem(
    'smartSpeed.preferOriginalAudio',
    'Audio',
    'Original audio',
    'Avoid automatic dubbing when no preferred language matches',
    (s) => s.smartSpeed.preferOriginalAudio,
    (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preferOriginalAudio: !s.smartSpeed.preferOriginalAudio },
    }),
  ),
  boolItem(
    'ui.showAudio',
    'Audio',
    'Show audio on screen',
    'Shows the playing audio format while a video plays',
    (s) => s.ui.showAudio,
    (s) => ({ ...s, ui: { ...s.ui, showAudio: !s.ui.showAudio } }),
  ),
  boolItem(
    'smartSkip.enabled',
    'Skip',
    'Skip segments',
    'Sponsors and intros marked by the SponsorBlock community',
    (s) => s.smartSkip.enabled,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }),
  ),
  ...ALL_SPONSOR_CATEGORIES.map((category) =>
    listItem(
      `smartSkip.policy.${category}`,
      'Skip',
      SKIP_CATEGORY_TEXT[category].label,
      SKIP_CATEGORY_TEXT[category].description,
      (s) => s.smartSkip.categoryPolicies[category] !== 'off',
      () => SKIP_POLICIES,
      (s) => s.smartSkip.categoryPolicies[category],
      (value) => value,
      (s, policy) => ({
        ...s,
        smartSkip: { ...s.smartSkip, categoryPolicies: { ...s.smartSkip.categoryPolicies, [category]: policy } },
      }),
    ),
  ),
  boolItem(
    'clearView.enabled',
    'Clarity',
    'Clear titles',
    'Titles and thumbnails from the DeArrow community',
    (s) => s.clearView.enabled,
    (s) => ({ ...s, clearView: { ...s.clearView, enabled: !s.clearView.enabled } }),
  ),
  boolItem(
    'clearView.replaceTitles',
    'Clarity',
    'Replace titles',
    'Descriptive titles instead of exaggerated ones',
    (s) => s.clearView.replaceTitles,
    (s) => ({ ...s, clearView: { ...s.clearView, replaceTitles: !s.clearView.replaceTitles } }),
  ),
  boolItem(
    'clearView.replaceThumbnails',
    'Clarity',
    'Replace thumbnails',
    'A real frame from the video, chosen by the community',
    (s) => s.clearView.replaceThumbnails,
    (s) => ({ ...s, clearView: { ...s.clearView, replaceThumbnails: !s.clearView.replaceThumbnails } }),
  ),
  boolItem(
    'display.autoFrameRate',
    'Display',
    'Match frame rate',
    "The display follows the video's frame rate",
    (s) => s.display.enabled && s.display.autoFrameRate,
    (s) => {
      const next = !(s.display.enabled && s.display.autoFrameRate);
      return { ...s, display: { ...s.display, enabled: next, autoFrameRate: next } };
    },
  ),
  boolItem(
    'display.seamlessOnly',
    'Display',
    'Seamless switches only',
    'Avoids switches that blank the screen. When off, the TV may blank briefly to switch for any video',
    (s) => s.display.seamlessOnly,
    (s) => ({ ...s, display: { ...s.display, seamlessOnly: !s.display.seamlessOnly } }),
  ),
  listItem(
    'display.switchHoldMs',
    'Display',
    'Pause while switching',
    'Holds the video while the TV changes refresh rate',
    (s) => s.display.switchHoldMs > 0,
    () => SWITCH_HOLD_MS_STEPS,
    (s) => s.display.switchHoldMs,
    (value) => offOr(value, `${value / 1000} s`),
    (s, switchHoldMs) => ({ ...s, display: { ...s.display, switchHoldMs } }),
  ),
  listItem(
    'display.dimAfterMinutes',
    'Display',
    'Dim while watching',
    'Darkens the screen after this long without using the remote',
    (s) => s.display.dimAfterMinutes > 0,
    () => DIM_AFTER_MINUTES_STEPS,
    (s) => s.display.dimAfterMinutes,
    (value) => offOr(value, `${value} min`),
    (s, dimAfterMinutes) => ({ ...s, display: { ...s.display, dimAfterMinutes } }),
  ),
  boolItem(
    'captions.enabled',
    'Captions',
    'Caption style',
    'Applies the chosen caption style; language stays with the player',
    (s) => s.captions.enabled,
    (s) => ({ ...s, captions: { ...s.captions, enabled: !s.captions.enabled } }),
  ),
  listItem(
    'captions.fontSizePercent',
    'Captions',
    'Caption size',
    'Easier to read from a distance',
    (s) => s.captions.fontSizePercent !== 100,
    () => CAPTION_SIZES,
    (s) => s.captions.fontSizePercent,
    (value) => `${value}%`,
    (s, fontSizePercent) => ({ ...s, captions: { ...s.captions, fontSizePercent } }),
  ),
  listItem(
    'captions.textColor',
    'Captions',
    'Text color',
    'Color of caption text',
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor) !== 'white',
    () => CAPTION_TEXT_COLORS.map(([name]) => name),
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor),
    (value) => value,
    (s, name) => ({ ...s, captions: { ...s.captions, textColor: namedValue(CAPTION_TEXT_COLORS, name, s.captions.textColor) } }),
  ),
  listItem(
    'captions.backgroundColor',
    'Captions',
    'Background',
    'Black box behind captions',
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor) !== 'bg75',
    () => CAPTION_BACKGROUNDS.map(([name]) => name),
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor),
    (value) => value,
    (s, name) => ({
      ...s,
      captions: { ...s.captions, backgroundColor: namedValue(CAPTION_BACKGROUNDS, name, s.captions.backgroundColor) },
    }),
  ),
  listItem(
    'captions.edgeStyle',
    'Captions',
    'Text edge',
    'Outline or shadow around the letters',
    (s) => s.captions.edgeStyle !== 'drop-shadow',
    () => CAPTION_EDGES,
    (s) => s.captions.edgeStyle,
    (value) => `edge-${value}`,
    (s, edgeStyle) => ({ ...s, captions: { ...s.captions, edgeStyle } }),
  ),
  boolItem(
    'ui.theme',
    'Interface',
    'AMOLED black',
    'Pure black VireoFlux panels; saves power on OLED screens',
    (s) => s.ui.theme === 'amoled',
    (s) => ({ ...s, ui: { ...s.ui, theme: s.ui.theme === 'amoled' ? 'standard' : 'amoled' } }),
  ),
  boolItem(
    'ui.showClock',
    'Interface',
    'Clock',
    'Shows the time in a corner',
    (s) => s.ui.showClock,
    (s) => ({ ...s, ui: { ...s.ui, showClock: !s.ui.showClock } }),
  ),
  boolItem(
    'ui.clock24Hour',
    'Interface',
    '24-hour format',
    '13:00 instead of 1:00 PM',
    (s) => s.ui.clock24Hour,
    (s) => ({ ...s, ui: { ...s.ui, clock24Hour: !s.ui.clock24Hour } }),
  ),
  boolItem(
    'ui.reduceMotion',
    'Interface',
    'Reduce motion',
    'Turns off animations',
    (s) => s.ui.reduceMotion,
    (s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }),
  ),
  listItem(
    'ui.locale',
    'Interface',
    'Menu language',
    'Auto follows the TV language',
    (s) => s.ui.locale !== 'auto',
    () => MENU_LOCALES,
    (s) => (MENU_LOCALES.includes(s.ui.locale) ? s.ui.locale : 'auto'),
    (value) => value,
    (s, locale) => ({ ...s, ui: { ...s.ui, locale } }),
  ),
  boolItem(
    'update.autoCheck',
    'Updates',
    'Update notices',
    'Checks official releases',
    (s) => s.update.enabled && s.update.autoCheck,
    (s) => ({
      ...s,
      update: { ...s.update, enabled: true, autoCheck: !(s.update.enabled && s.update.autoCheck) },
    }),
  ),
  boolItem(
    'ui.freshAutoplay', 'Discovery', 'Fresh autoplay',
    'When autoplay repeats a video, play a new one from this screen instead',
    (s) => s.ui.freshAutoplay,
    (s) => ({ ...s, ui: { ...s.ui, freshAutoplay: !s.ui.freshAutoplay } }),
  ),
  boolItem(
    'ui.discoveryEnabled', 'Discovery', 'Local playback history',
    'Remember videos after 30 seconds on this TV across accounts',
    (s) => s.ui.discoveryEnabled,
    (s) => ({ ...s, ui: { ...s.ui, discoveryEnabled: !s.ui.discoveryEnabled } }),
  ),
  listItem(
    'ui.discoveryDays', 'Discovery', 'Avoid repeats', 'Also count videos played on earlier days',
    (s) => s.ui.discoveryEnabled,
    () => DISCOVERY_DAYS,
    (s) => s.ui.discoveryDays,
    (value) => (value === 1 ? '24 h' : `${value} d`),
    (s, discoveryDays) => ({ ...s, ui: { ...s.ui, discoveryDays } }),
  ),
];
const OVERLAY_ID = 'vireoflux-tv-settings-overlay';
const CLOCK_ID = 'vireoflux-tv-clock';
const HUD_ID = 'vireoflux-player-hud';
const ACTION_TOAST_ID = 'vireoflux-action-toast';
const SKIP_TOAST_ID = 'vireoflux-skip-toast';
const STYLE_ID = 'vireoflux-tv-ui-styles';

const CLOSE_KEYS = new Set(['Escape', 'Backspace', 'GoBack', 'BrowserBack']);
const ACTIVATE_KEYS = new Set(['Enter', ' ', 'Select']);

/** A titled group of rows in a page, as TV Material 3 settings lists group them. */
interface FluxUISectionLayout {
  /** Section header message; null for the rows at the top of the page. */
  readonly title: FluxMessageKey | null;
  readonly rows: readonly string[];
}

/**
 * One technology page: brand name, icon, the row the main menu summarizes it with (a switch reads
 * On or Off, a list its chosen value) and its sections in display order.
 */
interface FluxUIPageLayout {
  readonly category: FluxUISettingCategory;
  readonly title: string;
  readonly icon: FluxIcon;
  readonly summaryId?: string;
  readonly sections: readonly FluxUISectionLayout[];
}

/**
 * The whole menu in display order: the only place that orders pages, sections and rows. Rows
 * defined elsewhere (runtime actions) are placed here by id; a row a page does not list is
 * appended to the end of its page.
 */
const MENU_LAYOUT: readonly FluxUIPageLayout[] = [
  {
    category: 'Protection', title: 'FluxShield', icon: 'shield', summaryId: 'contentFilter.enabled',
    sections: [
      { title: null, rows: ['contentFilter.enabled'] },
      { title: 'section.ads', rows: ['contentFilter.cosmeticFiltering', 'contentFilter.fastForwardPlayerAds', 'contentFilter.hidePaidPromotionOverlay'] },
      { title: 'section.home', rows: ['contentFilter.hideShorts', 'contentFilter.hideWatchedAtPercent', 'contentFilter.hideEndScreens', 'contentFilter.hiddenGuideEntries'] },
      { title: 'section.prompts', rows: ['contentFilter.hideSignInReminders', 'contentFilter.suppressStillWatching'] },
      { title: 'section.channels', rows: ['contentFilter.hideChannel', 'contentFilter.showHiddenChannels'] },
      { title: 'section.about', rows: ['contentFilter.ruleVersion'] },
    ],
  },
  {
    category: 'Video', title: 'FluxVideo', icon: 'quality', summaryId: 'smartSpeed.preferredQuality',
    sections: [
      { title: null, rows: ['smartSpeed.preferredQuality', 'smartSpeed.preferredCodec', 'smartSpeed.videoFpsLimit'] },
      { title: 'section.onScreen', rows: ['ui.showResolution', 'playback.info'] },
      { title: 'section.nowPlaying', rows: ['playback.videoState'] },
    ],
  },
  {
    category: 'Audio', title: 'FluxAudio', icon: 'audio', summaryId: 'smartSpeed.audioFormat',
    sections: [
      { title: null, rows: ['smartSpeed.audioFormat', 'smartSpeed.audioLanguage', 'smartSpeed.preferOriginalAudio'] },
      { title: 'section.onScreen', rows: ['ui.showAudio'] },
      { title: 'section.nowPlaying', rows: ['playback.audioInfo'] },
    ],
  },
  {
    category: 'Playback', title: 'FluxPlayback', icon: 'speed', summaryId: 'smartSpeed.enabled',
    sections: [
      { title: null, rows: ['smartSpeed.enabled', 'smartSpeed.defaultRate', 'smartSpeed.channelRate', 'smartSpeed.preservesPitch'] },
      { title: 'section.controls', rows: ['ui.numberKeySeek', 'playback.share'] },
    ],
  },
  {
    category: 'Skip', title: 'FluxSkip', icon: 'skip', summaryId: 'smartSkip.enabled',
    sections: [
      { title: null, rows: ['smartSkip.enabled', 'smartSkip.channelExemption'] },
      { title: 'section.categories', rows: ALL_SPONSOR_CATEGORIES.map((category) => `smartSkip.policy.${category}`) },
      { title: 'section.activity', rows: ['smartSkip.savedTime'] },
    ],
  },
  {
    category: 'Captions', title: 'FluxCaptions', icon: 'captions', summaryId: 'captions.enabled',
    sections: [
      { title: null, rows: ['captions.enabled'] },
      { title: 'section.style', rows: ['captions.fontSizePercent', 'captions.textColor', 'captions.backgroundColor', 'captions.edgeStyle'] },
    ],
  },
  {
    category: 'Display', title: 'FluxDisplay', icon: 'display', summaryId: 'display.autoFrameRate',
    sections: [
      { title: null, rows: ['display.autoFrameRate', 'display.seamlessOnly', 'display.switchHoldMs'] },
      { title: 'section.screen', rows: ['display.dimAfterMinutes', 'display.pictureInPicture', 'display.blackScreen'] },
    ],
  },
  {
    category: 'Clarity', title: 'FluxClarity', icon: 'clarity', summaryId: 'clearView.enabled',
    sections: [{ title: null, rows: ['clearView.enabled', 'clearView.replaceTitles', 'clearView.replaceThumbnails'] }],
  },
  {
    category: 'Discovery', title: 'FluxDiscovery', icon: 'generic', summaryId: 'ui.freshAutoplay',
    sections: [{ title: null, rows: ['ui.freshAutoplay', 'ui.discoveryEnabled', 'ui.discoveryDays', 'discover.clear'] }],
  },
  {
    category: 'Interface', title: 'FluxUI', icon: 'interface', summaryId: 'ui.locale',
    sections: [
      { title: null, rows: ['ui.locale', 'ui.theme', 'ui.reduceMotion'] },
      { title: 'section.clock', rows: ['ui.showClock', 'ui.clock24Hour'] },
      { title: 'section.backup', rows: ['ui.restoreSettings', 'ui.resetSettings'] },
    ],
  },
  {
    category: 'Updates', title: 'FluxUpdate', icon: 'update', summaryId: 'update.autoCheck',
    sections: [{ title: null, rows: ['update.autoCheck', 'update.checkNow'] }],
  },
  {
    category: 'Support', title: 'FluxSupport', icon: 'support',
    sections: [{ title: null, rows: ['support.donate', 'support.repository'] }],
  },
];

/** Every row id the menu layout places, for checks that each defined row has a place. */
export const MENU_ROW_IDS: readonly string[] = MENU_LAYOUT.flatMap((page) => page.sections.flatMap((section) => section.rows));

interface FluxUIPage {
  readonly category: string;
  readonly title: string;
  readonly icon: FluxIcon;
  readonly summaryIndex: number;
  /** Rows in display order. */
  readonly itemIndexes: readonly number[];
  /** Header to draw before the row at each position, when a section starts there. */
  readonly headers: ReadonlyMap<number, FluxMessageKey>;
}

/** Cobalt's `window.h5vcc.accessibility` (27.lts `h_5_vcc_accessibility.idl`) and Web Speech. */
type SpeechWindow = Window & {
  readonly h5vcc?: { readonly accessibility?: { readonly textToSpeech?: boolean } };
  readonly speechSynthesis?: SpeechSynthesis;
  readonly SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
};

/** A rendered menu page or setting row. */
interface RowView {
  readonly row: HTMLButtonElement;
  readonly pageIndex: number | null;
  readonly itemIndex: number | null;
  readonly value: HTMLElement | null;
  /** For a row of an open list: the option's value. */
  readonly choice?: string;
  /** For an `info` row: the text read for it, once it has arrived. */
  info?: string | undefined;
}


/**
 * Writes only when the value differs. Rewriting equal text replaces the text node, which wakes
 * every page `MutationObserver` watching the subtree (ClearView, the TV page) for nothing.
 */
function setText(el: Node, text: string): boolean {
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}

function setAttr(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * FluxUI: the VireoFlux TV settings surface, drawn over the TV client.
 * - A right-side panel. The main menu lists each page with its icon and summary (its switch, or
 *   its main list's value). OK opens the page: TV Material 3 list items under section headers, with
 *   switches, lists of options (radio buttons or checkboxes), actions and information rows. Rows
 *   whose switch is off are drawn disabled. The focused card is inverted for 10-foot legibility.
 * - D-pad: Up/Down move, OK or Right opens a page or a list, OK toggles or chooses, Left and Back
 *   return one level (list, page, menu); Back then closes, restoring the previous focus.
 * - Opened from the remote Menu key (native hand-off) or the in-player VireoFlux entry; there is
 *   no permanently visible button.
 * - Text follows the TV language (English or Spanish) unless `ui.locale` pins one. The AMOLED
 *   setting turns VireoFlux surfaces pure black and never paints TV client surfaces.
 * - Player HUD, action toasts, skip prompt and the optional clock hold no timers while hidden.
 */
export class FluxUIModule implements FeatureModule {
  public readonly id = 'flux-ui';

  private readonly config: ConfigurationStore;
  private readonly bridge: FluxBridgeClient | undefined;
  private readonly getContext: (() => BridgeCallContext) | undefined;
  private readonly doc: Document | null;
  private audioLanguages: readonly string[] = AUDIO_LANGUAGES;
  private readonly getAudioLanguages: (() => readonly string[]) | undefined;
  private readonly items: readonly FluxUISettingItem[];
  private readonly pages: readonly FluxUIPage[];
  private readonly inflightWork = new Set<Promise<void>>();
  private readonly activeActions = new Map<string, AbortController>();
  private readonly isInputBlocked: (() => boolean) | undefined;
  private readonly getChoiceEnv: (() => FluxChoiceEnv) | undefined;
  private shieldToggle: Promise<void> = Promise.resolve();

  private enabled = false;
  private isOpenState = false;
  /** null: main menu; otherwise the index of the open technology page. */
  private pageIndex: number | null = null;
  private choices: readonly FluxChoice[] = [];
  /** The open list came from the player's own menu: choosing or Back closes the panel. */
  private choiceDirect = false;
  private choiceIndex: number | null = null;
  private cursor = 0;
  private previousFocus: Element | null = null;
  private overlayEl: HTMLElement | null = null;
  private panelEl: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private trackEl: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private scrollThumbEl: HTMLElement | null = null;
  private scrollOffset = 0;
  private enteredWithRight = false;
  private listObserver: ResizeObserver | null = null;
  private clockEl: HTMLElement | null = null;
  private hudEl: HTMLElement | null = null;
  private actionToastEl: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private toastEl: HTMLButtonElement | null = null;
  private keyController: AbortController | null = null;
  private keyRepeat: KeyRepeatTracker | null = null;
  private skipPromptPreviousFocus: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private actionToastTimer: ReturnType<typeof setTimeout> | null = null;
  private clockTimer: ReturnType<typeof setTimeout> | null = null;
  private rows: RowView[] = [];
  private lastSpoken = '';
  private panelController: AbortController | null = null;
  private overlayConfigSub: DisposeFn | null = null;
  private surfaceConfigSub: DisposeFn | null = null;
  private readonly closeListeners = new Set<() => void>();

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly bridge?: FluxBridgeClient;
    readonly getContext?: () => BridgeCallContext;
    readonly document?: Document | null;
    readonly items?: readonly FluxUISettingItem[];
    readonly isInputBlocked?: () => boolean;
    readonly getAudioLanguages?: () => readonly string[];
    readonly getChoiceEnv?: () => FluxChoiceEnv;
    readonly extraItems?: readonly FluxUISettingItem[];
  }) {
    this.isInputBlocked = deps.isInputBlocked;
    this.getChoiceEnv = deps.getChoiceEnv;
    this.config = deps.config;
    this.bridge = deps.bridge;
    this.getContext = deps.getContext;
    this.doc =
      deps.document !== undefined
        ? deps.document
        : typeof document !== 'undefined'
          ? document
          : null;
    this.getAudioLanguages = deps.getAudioLanguages;
    const extra = deps.extraItems ?? [];
    this.items = deps.items ? [...deps.items, ...extra]
      : [...DEFAULT_SETTINGS_ITEMS, languageItem(() => this.audioLanguages), ...extra];
    this.pages = buildPages(this.items);
  }

  public initialize(): void {
    // DOM elements are attached only when enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    if (this.doc) {
      // Keep one capture position across panel and skip prompt transitions.
      this.keyController = new AbortController();
      const target: EventTarget = this.doc.defaultView ?? this.doc;
      // The engine never marks held keys as repeats; the tracker does, ahead of this listener.
      this.keyRepeat = keyRepeatTracker(target);
      target.addEventListener('keydown', this.handleRemoteKey, {
        capture: true,
        signal: this.keyController.signal,
      });
      // Only the settings these surfaces show: other changes leave the page root and clock alone.
      this.surfaceConfigSub = this.config.onChange(({ previous, current }) => {
        const before = previous.ui;
        const after = current.ui;
        if (before.theme !== after.theme || before.reduceMotion !== after.reduceMotion) {
          this.syncSurfaceAttributes();
        }
        if (before.showClock !== after.showClock || before.clock24Hour !== after.clock24Hour || before.locale !== after.locale) {
          this.syncClock();
        }
      });
      this.syncSurfaceAttributes();
      this.syncClock();
    }
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.keyController?.abort();
    this.keyController = null;
    this.surfaceConfigSub?.();
    this.surfaceConfigSub = null;
    this.close();
    this.clearSurfaceAttributes();
    this.unmountDom();
  }

  public dispose(): void {
    this.disable();
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  /** Position of the focused row in the current view. */
  public getFocusedIndex(): number {
    return this.cursor;
  }

  /** `menu`, or the category of the open technology page. */
  public getView(): string {
    return this.pageIndex === null ? 'menu' : (this.pages[this.pageIndex]?.category ?? 'menu');
  }

  /** The id of the row whose list of options is open, or null. */
  public getOpenChoice(): string | null {
    return this.choiceIndex === null ? null : (this.items[this.choiceIndex]?.id ?? null);
  }

  private choiceEnv(): FluxChoiceEnv {
    return this.getChoiceEnv?.() ?? { supportsHdr: false };
  }

  private currentChoices(): readonly FluxChoice[] {
    const item = this.choiceIndex === null ? undefined : this.items[this.choiceIndex];
    if (item?.confirm) {
      // Confirmation of an action that replaces settings: Cancel is focused first.
      return ['cancel', 'confirm'].map((value) => ({ value, selected: false, apply: (s) => s }));
    }
    return item?.getChoices?.(this.config.get(), this.choiceEnv()) ?? [];
  }

  /** Why a row cannot be used now: its own condition, then the switch it depends on. */
  private unavailable(item: FluxUISettingItem, settings: VireoFluxSettings): FluxMessageKey | null {
    return item.unavailable?.(settings) ?? disabledDependency(item.id, settings);
  }

  /** Opens the list of a `choice` row (or a confirmation), focused on the chosen option. */
  private openChoice(itemIndex: number): void {
    const item = this.items[itemIndex];
    if (this.pageIndex === null || !item || !(item.getChoices || item.confirm)) return;
    this.choiceIndex = itemIndex;
    this.choices = this.currentChoices();
    this.cursor = item.multi ? 0 : Math.max(0, this.choices.findIndex((choice) => choice.selected));
    if (this.doc && this.overlayEl) this.renderPanel(this.doc, this.overlayEl, false);
  }

  public refreshDisplayChoices(): void {
    if (!this.isOpenState) return;
    if (this.getOpenChoice() === 'smartSpeed.preferredQuality') {
      const focused = this.choices[this.cursor]?.value;
      this.choices = this.currentChoices();
      const match = this.choices.findIndex((choice) => choice.value === focused);
      this.cursor = match >= 0 ? match : Math.max(0, this.choices.findIndex(
        (choice) => choice.value === focused?.replace(/-hdr$/, ''),
      ));
      if (this.doc && this.overlayEl) this.renderPanel(this.doc, this.overlayEl, false);
    } else if (this.refreshRows()) {
      const row = this.rows[this.cursor]?.row;
      if (row) this.keepRowVisible(row);
    }
  }

  /** Back to the page, focused on the row that opened the list. */
  private closeChoice(): void {
    if (this.choiceDirect) {
      this.close();
      return;
    }
    const itemIndex = this.choiceIndex;
    const page = this.pageIndex === null ? null : this.pages[this.pageIndex];
    if (itemIndex === null || !page) return;
    this.showView(this.pageIndex, Math.max(0, page.itemIndexes.indexOf(itemIndex)));
  }

  private async selectChoice(position: number): Promise<void> {
    const visible = this.choices[position];
    const itemIndex = this.choiceIndex;
    const item = itemIndex === null ? undefined : this.items[itemIndex];
    if (!visible || !item || itemIndex === null) return;
    if (item.confirm) {
      this.closeChoice();
      if (visible.value === 'confirm') await this.runAction(item);
      return;
    }
    const choice = this.currentChoices().find((entry) => entry.value === visible.value);
    if (!choice) return this.refreshDisplayChoices();
    // A list of several options stays open; each choice toggles one of them.
    if (!item.multi) this.closeChoice();
    await this.config.update((current) => applyIfChanged(current, choice));
  }

  public getItemIndex(id: string): number {
    return this.items.findIndex((item) => item.id === id);
  }

  /** Opens the panel on the list of a `choice` row, for the player's own settings menu. */
  public openChoiceList(id: string): boolean {
    const itemIndex = this.getItemIndex(id);
    const pageIndex = this.pages.findIndex((page) => page.itemIndexes.includes(itemIndex));
    const page = this.pages[pageIndex];
    if (!this.enabled || !page || !this.items[itemIndex]?.getChoices) return false;
    if (this.isOpenState) return false;
    this.beginOpen(pageIndex, itemIndex);
    return this.isOpenState;
  }

  /** The row ids of a page in display order, or an empty list for an unknown page. */
  public pageRows(category: string): readonly string[] {
    const page = this.pages.find((entry) => entry.category === category);
    return page?.itemIndexes.map((index) => this.items[index]?.id ?? '') ?? [];
  }

  /** The options a `choice` row's list offers now, in display order; empty for another row. */
  public choiceOptions(id: string): readonly string[] {
    const item = this.items[this.getItemIndex(id)];
    return item?.getChoices?.(this.config.get(), this.choiceEnv()).map((choice) => choice.value) ?? [];
  }

  /** The text an `info` row shows now, or null for another row or when nothing is known. */
  public async rowInfo(id: string): Promise<string | null> {
    const item = this.items[this.getItemIndex(id)];
    return item?.kind === 'info' && item.getInfo ? await item.getInfo() : null;
  }

  /** The stored value of a `choice` row, as its list names it, or null for another row. */
  public choiceValue(id: string): string | null {
    const item = this.items[this.getItemIndex(id)];
    if (item?.kind !== 'choice' || !item.getDisplayValue) return null;
    return item.getDisplayValue(this.config.get(), this.choiceEnv());
  }

  /** Stores an option of a `choice` row's list; false when the list has no such option. */
  public async applyChoice(id: string, value: string): Promise<boolean> {
    if (id === 'smartSpeed.audioChannels') {
      // The player's surround toggle: channels only, so the saved codec and bitrate return later.
      if (value !== 'stereo' && value !== '5.1') return false;
      await this.config.update((c) => c.smartSpeed.audioChannels === value
        ? c : { ...c, smartSpeed: { ...c.smartSpeed, audioChannels: value } });
      if (this.isOpenState) this.refreshDisplayChoices();
      return true;
    }
    const item = this.items[this.getItemIndex(id)];
    const choice = item?.getChoices?.(this.config.get(), this.choiceEnv()).find((entry) => entry.value === value);
    if (!choice) return false;
    await this.config.update((current) => applyIfChanged(current, choice));
    if (this.isOpenState) this.refreshDisplayChoices();
    return true;
  }

  /** The value a `choice` row shows, in the menu language, or null for another row. */
  public choiceValueText(id: string): string | null {
    const item = this.items[this.getItemIndex(id)];
    if (item?.kind !== 'choice' || !item.getDisplayValue) return null;
    return this.valueText(item.getDisplayValue(this.config.get(), this.choiceEnv()), this.getLocale());
  }

  private valueText(raw: string, locale: FluxLocale): string {
    const key = `value.${raw}`;
    return hasMessage(key) ? formatMessage(locale, key) : raw;
  }

  /** Active text language: an explicit `ui.locale` of en/es, otherwise the TV system language. */
  public getLocale(): FluxLocale {
    const view = this.doc?.defaultView as (Window & { navigator?: Navigator }) | null | undefined;
    const systemLanguage =
      view?.navigator?.language ??
      (typeof navigator !== 'undefined' ? navigator.language : undefined);
    return resolveLocale(this.config.get().ui.locale, systemLanguage);
  }

  public text(key: FluxMessageKey, params?: Readonly<Record<string, string | number>>): string {
    return formatMessage(this.getLocale(), key, params);
  }

  public open(): void {
    this.beginOpen(null, null);
  }

  private beginOpen(pageIndex: number | null, itemIndex: number | null): void {
    if (!this.enabled || this.isOpenState || this.isInputBlocked?.()) {
      return;
    }
    this.clearSkipPrompt();
    this.isOpenState = true;
    this.pageIndex = pageIndex;
    this.choiceDirect = itemIndex !== null;
    this.cursor = 0;
    if (itemIndex !== null) this.openChoice(itemIndex);
    this.overlayConfigSub = this.config.onChange(({ previous, current }) => {
      if (previous.ui.locale !== current.ui.locale && this.doc && this.overlayEl) {
        this.showView(this.pageIndex, this.cursor);
      } else {
        // A longer description can move the focused row without a window resize.
        const row = this.rows[this.cursor]?.row;
        if (this.refreshRows() && row) this.keepRowVisible(row);
      }
    });
    if (this.doc) {
      this.previousFocus = this.doc.activeElement;
      this.mountOverlay(this.doc);
    }
  }

  public close(): void {
    if (!this.isOpenState) {
      return;
    }
    this.cancelPageActions();
    this.isOpenState = false;
    this.pageIndex = null;
    this.choiceIndex = null;
    this.choices = [];
    this.choiceDirect = false;
    this.overlayConfigSub?.();
    this.overlayConfigSub = null;
    this.panelController?.abort();
    this.panelController = null;
    this.listObserver?.disconnect();
    this.listObserver = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.panelEl = null;
    this.listEl = null;
    this.trackEl = null;
    this.scrollEl = null;
    this.scrollThumbEl = null;
    this.rows = [];
    this.lastSpoken = '';
    this.speech()?.cancel();
    const previousFocus = this.previousFocus as HTMLElement | null;
    this.previousFocus = null;
    if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus({ preventScroll: true });
    }
    for (const listener of [...this.closeListeners]) listener();
  }

  /** Settles once the settings writes started from the panel, native writes included, are done. */
  public settled(): Promise<void> {
    return this.settleTrackedWork();
  }

  /** Runs `listener` each time the panel closes, after focus has returned to the page. */
  public onClose(listener: () => void): DisposeFn {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  public toggle(): void {
    if (this.isOpenState) {
      this.close();
    } else {
      this.open();
    }
  }

  /** Opens a technology page by category (for example `Protection`). */
  public openPage(category: string): boolean {
    const index = this.pages.findIndex((page) => page.category === category);
    if (!this.isOpenState || index < 0) return false;
    this.showView(index, 0);
    return true;
  }

  /** Awaits the key's side effects; the handled decision itself is synchronous (see routeKey). */
  public async handleKeyDown(
    key: string,
    options?: { readonly repeat?: boolean },
  ): Promise<boolean> {
    const handled = this.routeKey(key, options);
    await this.settleTrackedWork();
    return handled;
  }

  /**
   * Decides synchronously whether the panel consumes a key, so the DOM listener can call
   * preventDefault() before the event finishes dispatching. Side effects run as tracked work.
   * While open, navigation keys never reach the TV client underneath.
   */
  public routeKey(key: string, options?: { readonly repeat?: boolean; readonly shiftKey?: boolean }): boolean {
    if (!this.enabled || !this.isOpenState) {
      return false;
    }
    if (/^[0-9]$/.test(key)) return true;
    // Right opens a page. Its repeats must not open that page's first list.
    if (key === 'ArrowRight') {
      if (options?.repeat && this.enteredWithRight) return true;
      this.enteredWithRight = this.pageIndex === null;
    }
    // A held OK key must not toggle the same row repeatedly.
    if (options?.repeat && (ACTIVATE_KEYS.has(key) || CLOSE_KEYS.has(key))) {
      return true;
    }
    if (this.choiceIndex !== null) {
      if (CLOSE_KEYS.has(key) || key === 'ArrowLeft') {
        this.closeChoice();
        return true;
      }
      if (key === 'Tab' || key === 'ArrowDown' || key === 'ArrowUp') {
        this.moveCursor(key === 'ArrowUp' || (key === 'Tab' && options?.shiftKey) ? -1 : 1, key === 'Tab', !options?.repeat);
        return true;
      }
      if (ACTIVATE_KEYS.has(key)) {
        this.trackWork(this.selectChoice(this.cursor));
        return true;
      }
      return key === 'ArrowRight';
    }
    const page = this.pageIndex === null ? null : this.pages[this.pageIndex];
    if (CLOSE_KEYS.has(key)) {
      if (page && this.pageIndex !== null) this.showView(null, this.pageIndex);
      else this.close();
      return true;
    }
    if (key === 'Tab' || key === 'ArrowDown' || key === 'ArrowUp') {
      this.moveCursor(key === 'ArrowUp' || (key === 'Tab' && options?.shiftKey) ? -1 : 1, key === 'Tab', !options?.repeat);
      return true;
    }
    if (!page) {
      if (ACTIVATE_KEYS.has(key) || key === 'ArrowRight') {
        if (this.pages[this.cursor]) this.showView(this.cursor, 0);
        return true;
      }
      return key === 'ArrowLeft';
    }
    const itemIndex = page.itemIndexes[this.cursor];
    const item = itemIndex === undefined ? undefined : this.items[itemIndex];
    if (itemIndex === undefined || !item) {
      if (key === 'ArrowLeft' && this.pageIndex !== null) this.showView(null, this.pageIndex);
      return ACTIVATE_KEYS.has(key) || key === 'ArrowLeft' || key === 'ArrowRight';
    }
    if (ACTIVATE_KEYS.has(key)) {
      this.trackWork(this.activateRow(itemIndex));
      return true;
    }
    // Right opens a list, as OK does; Left returns to the main menu, as in TV settings.
    if (key === 'ArrowRight') {
      if (item.kind === 'choice') this.trackWork(this.activateRow(itemIndex));
      return true;
    }
    if (key === 'ArrowLeft') {
      if (this.pageIndex !== null) this.showView(null, this.pageIndex);
      return true;
    }
    return false;
  }

  private trackWork(work: Promise<unknown>): void {
    // Rejections are contained here so a failed settings write never becomes an unhandled rejection;
    // the config store keeps its last-known-good state in that case.
    const tracked: Promise<void> = work
      .then(
        () => undefined,
        () => this.showActionToast(this.text('panel.actionFailed')),
      )
      .finally(() => {
        this.inflightWork.delete(tracked);
      });
    this.inflightWork.add(tracked);
  }

  private async settleTrackedWork(): Promise<void> {
    while (this.inflightWork.size > 0) {
      await Promise.all([...this.inflightWork]);
    }
  }

  public async activateRow(index: number): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item || item.kind === 'info' || this.unavailable(item, this.config.get())) {
      return false;
    }
    if (item.kind === 'choice' || (item.kind === 'action' && item.confirm && this.isOpenState)) {
      this.openChoice(index);
      return true;
    }
    if (item.kind === 'action') return this.runAction(item);
    if (item.id === 'contentFilter.enabled' && this.bridge && this.getContext) {
      const bridge = this.bridge;
      const getContext = this.getContext;
      // One press at a time: each press reads the state the previous press left, so a rejected
      // native write restores the value the engine still has.
      const press = this.shieldToggle.then(async () => {
        let before = false;
        const updated = await this.config.update((current) => {
          before = current.contentFilter.enabled;
          return item.toggle(current);
        });
        const native = await bridge.writeSettings(getContext(), {
          contentEngineEnabled: updated.contentFilter.enabled,
        });
        // Native is authoritative for FluxShield: keep the UI in step with what was actually applied.
        if (!native.ok || native.data !== true) {
          await this.config.update((current) => ({
            ...current,
            contentFilter: { ...current.contentFilter, enabled: before },
          }));
          this.showActionToast(this.text('panel.actionFailed'));
        }
      });
      this.shieldToggle = press.catch(() => undefined);
      await press;
    } else {
      await this.config.update((current) => item.toggle(current));
    }
    return true;
  }

  private async runAction(item: FluxUISettingItem): Promise<boolean> {
    if (!item.run || (item.exclusive && this.activeActions.has(item.id))) return false;
    if (!item.keepOpen) this.close();
    const controller = item.exclusive ? new AbortController() : undefined;
    if (controller) this.activeActions.set(item.id, controller);
    try {
      const feedback = await item.run(controller?.signal);
      // Longer messages stay up longer, so a list can be read.
      if (feedback && !controller?.signal.aborted) {
        this.showActionToast(feedback, Math.min(8000, Math.max(2800, feedback.length * 70)));
      }
      // A switch drawn from runtime state (the current channel) is read again after it runs.
      if (item.getSwitch && this.isOpenState) this.refreshRows();
      return true;
    } finally {
      if (controller && this.activeActions.get(item.id) === controller) this.activeActions.delete(item.id);
    }
  }

  public updatePlayerHud(state: FluxPlayerHudState): void {
    if (!this.enabled || !this.doc?.body) {
      return;
    }
    const parts: string[] = [];
    if (state.active) {
      if (state.playbackRate !== undefined && Math.abs(state.playbackRate - 1) > 0.001) {
        parts.push(`${Number(state.playbackRate.toFixed(2))}x`);
      }
      if (state.queueTotal !== undefined && state.queueTotal > 0) {
        const index = state.queueIndex ?? -1;
        parts.push(index < 0
          ? this.text('hud.pending', { total: state.queueTotal })
          : this.text('hud.queue', { position: index + 1, total: state.queueTotal }));
      }
      if (state.requestedFrameRate !== undefined && state.requestedFrameRate !== null && state.requestedFrameRate > 0) {
        // The rate requested for the video; the display mode Android chose is not read back.
        parts.push(this.text('hud.frameRate', { fps: Number(state.requestedFrameRate.toFixed(3)) }));
      }
      if (state.qualityLabel) {
        parts.push(state.qualityLabel);
      }
      if (state.audioLabel) {
        parts.push(state.audioLabel);
      }
    }
    if (parts.length === 0) {
      this.hudEl?.remove();
      this.hudEl = null;
      return;
    }
    this.ensureStyles(this.doc);
    if (!this.hudEl) {
      const hud = this.doc.createElement('div');
      hud.id = HUD_ID;
      hud.setAttribute('role', 'status');
      hud.setAttribute('aria-live', 'polite');
      this.doc.body.appendChild(hud);
      this.hudEl = hud;
    }
    // Unchanged text is not rewritten: the HUD is a live region, and every write is DOM work.
    const text = parts.join('  ·  ');
    if (this.hudEl.textContent !== text) {
      this.hudEl.textContent = text;
    }
  }

  public showActionToast(message: string, durationMs = 2800): void {
    if (!this.enabled || !this.doc?.body || !message.trim()) {
      return;
    }
    this.clearActionToast();
    this.ensureStyles(this.doc);
    const toast = this.doc.createElement('div');
    toast.id = ACTION_TOAST_ID;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    (this.overlayEl ?? this.doc.body).appendChild(toast);
    this.actionToastEl = toast;
    this.actionToastTimer = setTimeout(() => this.clearActionToast(), durationMs);
  }

  public clearActionToast(): void {
    if (this.actionToastTimer !== null) {
      clearTimeout(this.actionToastTimer);
      this.actionToastTimer = null;
    }
    this.actionToastEl?.remove();
    this.actionToastEl = null;
  }

  private viewLength(): number {
    if (this.choiceIndex !== null) return this.choices.length;
    if (this.pageIndex === null) return this.pages.length;
    return this.pages[this.pageIndex]?.itemIndexes.length ?? 0;
  }

  private moveCursor(delta: 1 | -1, wrap: boolean, glide = false): void {
    const length = this.viewLength();
    if (length === 0) return;
    const next = wrap
      ? (this.cursor + delta + length) % length
      : Math.max(0, Math.min(length - 1, this.cursor + delta));
    if (next === this.cursor) {
      const row = this.rows[next]?.row;
      if (row && this.doc?.activeElement !== row) row.focus({ preventScroll: true });
      return;
    }
    this.cursor = next;
    this.focusCursor(glide);
  }

  private focusCursor(glide = false): void {
    const row = this.rows[this.cursor]?.row;
    if (!row) return;
    row.focus({ preventScroll: true });
    this.keepRowVisible(row, glide);
    this.announceFocused();
  }

  /**
   * Cobalt gives TalkBack no view of the page (27.lts `CobaltA11yHelper` exposes nine empty d-pad
   * cells), so the TV page speaks for itself when `h5vcc.accessibility.textToSpeech` reports the
   * system screen reader on. FluxUI does the same for the focused row: its label, then its state.
   * Nothing is spoken when the screen reader is off or the engine has no speech synthesis.
   */
  private announceFocused(): void {
    const view = this.rows[this.cursor];
    const synth = this.speech();
    const Utterance = (this.doc?.defaultView as SpeechWindow | null | undefined)?.SpeechSynthesisUtterance;
    if (!view || !synth || typeof Utterance !== 'function') return;
    const locale = this.getLocale();
    const checked = view.row.getAttribute(view.choice === undefined ? 'aria-checked' : 'aria-selected');
    const state =
      view.value?.textContent ||
      (checked === null ? '' : formatMessage(locale, checked === 'true' ? 'status.on' : 'status.off'));
    const text = [view.row.getAttribute('aria-label'), state].filter(Boolean).join('. ');
    if (!text || text === this.lastSpoken) return;
    this.lastSpoken = text;
    const utterance = new Utterance(text);
    utterance.lang = locale;
    synth.cancel();
    synth.speak(utterance);
  }

  /** The page's speech synthesis, only while the system screen reader is on. */
  private speech(): SpeechSynthesis | null {
    const view = this.doc?.defaultView as SpeechWindow | null | undefined;
    if (view?.h5vcc?.accessibility?.textToSpeech !== true) return null;
    const synth = view.speechSynthesis;
    return synth && typeof synth.speak === 'function' && typeof synth.cancel === 'function' ? synth : null;
  }

  /**
   * Moves the list track so the focused row stays inside the panel. The page engine does not
   * scroll the panel's list when focus moves to a row below it (seen on the device), so FluxUI
   * scrolls the list itself with a transform; layout is read once per key press. A single press
   * glides the list; a held key (repeat) and every other move snap, so the list never trails input.
   */
  private keepRowVisible(row: HTMLElement, glide = false): void {
    const list = this.listEl;
    const track = this.trackEl;
    if (!list || !track) return;
    const view = list.clientHeight;
    const content = track.offsetHeight;
    if (!Number.isFinite(view) || !Number.isFinite(content) || view <= 0) return;
    let next = 0;
    if (content > view) {
      // A section header above the row comes into view with it.
      const header = row.previousElementSibling as HTMLElement | null;
      const top = header?.classList?.contains('vf-section') ? header.offsetTop : row.offsetTop;
      const height = row.offsetTop + row.offsetHeight - top;
      if (!Number.isFinite(top) || !Number.isFinite(height)) return;
      next = listScrollOffset(this.scrollOffset, top, height, view, content, Math.round(row.offsetHeight / 4));
    }
    // Focus may still scroll a clipped container on some engines; the track transform is the only scroll.
    if (list.scrollTop !== 0) list.scrollTop = 0;
    if (next !== this.scrollOffset) {
      // Set before the transform so this move takes (or drops) the transition.
      setAttr(list, 'data-glide', String(glide));
      this.scrollOffset = next;
      track.style.transform = next > 0 ? `translateY(${-next}px)` : '';
    }
    setAttr(list, 'data-more-above', String(next > 0));
    setAttr(list, 'data-more-below', String(next + view < content));
    this.updateScrollIndicator(view, content, next);
  }

  private updateScrollIndicator(view: number, content: number, offset: number): void {
    const scroll = this.scrollEl;
    const thumb = this.scrollThumbEl;
    if (!scroll || !thumb) return;
    const indicator = listScrollIndicator(view, content, offset);
    setAttr(scroll, 'data-visible', indicator.visible ? 'true' : 'false');
    if (!indicator.visible) return;
    const height = `${indicator.thumbHeight}px`;
    const transform = indicator.thumbOffset > 0 ? `translateY(${indicator.thumbOffset}px)` : '';
    if (thumb.style.height !== height) thumb.style.height = height;
    if (thumb.style.transform !== transform) thumb.style.transform = transform;
  }

  private cancelPageActions(): void {
    if (!this.activeActions.size) return;
    for (const controller of this.activeActions.values()) controller.abort();
    this.activeActions.clear();
    this.clearActionToast();
  }

  /** Switches between the main menu (null) and a technology page, then focuses `cursor`. */
  private showView(pageIndex: number | null, cursor: number): void {
    if (this.pageIndex !== pageIndex) this.cancelPageActions();
    this.choiceIndex = null;
    this.choices = [];
    this.choiceDirect = false;
    if (pageIndex !== null && this.pages[pageIndex]?.category === 'Audio') {
      this.audioLanguages = [...new Set([...AUDIO_LANGUAGES, ...(this.getAudioLanguages?.() ?? []),
        this.config.get().smartSpeed.audioLanguage])];
    }
    this.pageIndex = pageIndex;
    this.cursor = cursor;
    if (this.doc && this.overlayEl) {
      this.renderPanel(this.doc, this.overlayEl, false);
    }
  }

  private syncSurfaceAttributes(): void {
    if (!this.doc) return;
    this.ensureStyles(this.doc);
    const root = this.doc.documentElement as HTMLElement | undefined;
    if (!root || typeof root.setAttribute !== 'function') return;
    const uiSettings = this.config.get().ui;
    setAttr(root, 'data-vireoflux-theme', uiSettings.theme);
    setAttr(root, 'data-vireoflux-reduce-motion', String(uiSettings.reduceMotion));
  }

  private clearSurfaceAttributes(): void {
    const root = this.doc?.documentElement as HTMLElement | undefined;
    if (!root || typeof root.removeAttribute !== 'function') return;
    root.removeAttribute('data-vireoflux-theme');
    root.removeAttribute('data-vireoflux-reduce-motion');
  }

  private span(doc: Document, className: string, text = ''): HTMLElement {
    const el = doc.createElement('span');
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  private icon(doc: Document, icon: FluxIcon, extraClass = ''): HTMLElement {
    const el = this.span(doc, extraClass ? `vf-icon ${extraClass}` : 'vf-icon');
    el.dataset['icon'] = icon;
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  private mountOverlay(doc: Document): void {
    if (!doc.body || this.overlayEl) {
      return;
    }
    this.ensureStyles(doc);
    const locale = this.getLocale();
    const overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', formatMessage(locale, 'panel.label'));
    // Both supported locales read left to right even when the host page uses RTL.
    overlay.dir = 'ltr';
    overlay.setAttribute('lang', locale);

    this.panelController = new AbortController();
    const keyTarget: EventTarget = doc.defaultView ?? overlay;
    const align = (): void => {
      const row = this.rows[this.cursor]?.row;
      if (row) this.keepRowVisible(row);
    };
    // Font loading can change the track height without resizing the window.
    const Observer = doc.defaultView?.ResizeObserver;
    if (Observer) this.listObserver = new Observer(align);
    else doc.defaultView?.addEventListener?.('resize', align, { signal: this.panelController.signal });

    const signal = this.panelController.signal;
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) event.preventDefault();
    }, { signal });
    keyTarget.addEventListener('focusin', (event) => {
      if (!overlay.contains(event.target as Node)) this.focusCursor();
    }, { capture: true, signal });
    doc.body.appendChild(overlay);
    this.overlayEl = overlay;
    this.renderPanel(doc, overlay, true);
  }

  /** Builds the panel for the current view; the previous panel node is replaced. */
  private renderPanel(doc: Document, overlay: HTMLElement, entering: boolean): void {
    this.listObserver?.disconnect();
    this.panelEl?.remove();
    const locale = this.getLocale();
    setAttr(overlay, 'lang', locale);
    setAttr(overlay, 'aria-label', formatMessage(locale, 'panel.label'));
    const page = this.pageIndex === null ? null : this.pages[this.pageIndex];
    const panel = doc.createElement('div');
    panel.className = entering ? 'vf-panel vf-enter' : 'vf-panel';
    const choiceItem = this.choiceIndex === null ? undefined : this.items[this.choiceIndex];
    panel.dataset['view'] = choiceItem ? 'choice' : page ? page.category : 'menu';

    const header = doc.createElement('div');
    header.className = 'vf-header';
    const brand = this.span(doc, 'vf-brand');
    if (page) {
      brand.appendChild(this.icon(doc, 'back', 'vf-back'));
      brand.appendChild(this.icon(doc, page.icon));
      brand.appendChild(this.span(doc, 'vf-title',
        choiceItem ? localizeItemText(locale, choiceItem.id, choiceItem).label : page.title));
    } else {
      const mark = this.span(doc, 'vf-mark');
      mark.setAttribute('aria-hidden', 'true');
      brand.appendChild(mark);
      brand.appendChild(this.span(doc, 'vf-title', formatMessage(locale, 'panel.title')));
    }
    header.appendChild(brand);
    panel.appendChild(header);

    const list = doc.createElement('div');
    list.className = 'vf-list';
    const track = doc.createElement('div');
    track.className = 'vf-track';
    track.setAttribute('role', choiceItem ? 'listbox' : 'list');
    if (choiceItem) track.setAttribute('aria-label', localizeItemText(locale, choiceItem.id, choiceItem).label);
    list.appendChild(track);
    const scroll = doc.createElement('div');
    scroll.className = 'vf-scroll';
    scroll.setAttribute('aria-hidden', 'true');
    const thumb = doc.createElement('div');
    thumb.className = 'vf-scroll-thumb';
    scroll.appendChild(thumb);
    list.appendChild(scroll);
    panel.appendChild(list);
    this.listEl = list;
    this.trackEl = track;
    this.scrollEl = scroll;
    this.scrollThumbEl = thumb;
    this.scrollOffset = 0;

    this.rows = choiceItem
      ? this.choices.map((choice) => this.buildChoiceRow(doc, track, locale, choice, choiceItem))
      : page
      ? page.itemIndexes.map((itemIndex, position) => {
        const header = page.headers.get(position);
        if (header) {
          const title = this.span(doc, 'vf-section', formatMessage(locale, header));
          title.setAttribute('role', 'heading');
          title.setAttribute('aria-level', '2');
          track.appendChild(title);
        }
        return this.buildItemRow(doc, track, locale, itemIndex);
      })
      : this.pages.map((entry, pageIndex) => this.buildPageRow(doc, track, locale, entry, pageIndex));

    const hint = doc.createElement('div');
    hint.className = 'vf-hint';
    hint.textContent = formatMessage(
      locale,
      choiceItem ? (choiceItem.multi ? 'panel.hintMulti' : 'panel.hintChoice') : page ? 'panel.hintPage' : 'panel.hintMenu',
    );
    panel.appendChild(hint);

    overlay.appendChild(panel);
    this.panelEl = panel;
    this.listObserver?.observe(list);
    this.listObserver?.observe(track);
    this.refreshRows(false);
    this.focusCursor();
  }

  private createRow(doc: Document): HTMLButtonElement {
    const row = doc.createElement('button');
    row.type = 'button';
    row.tabIndex = -1;
    row.addEventListener('focus', () => {
      if (this.rows[this.cursor]?.row === row) return;
      const position = this.rows.findIndex((view) => view.row === row);
      if (position < 0) return;
      this.cursor = position;
      this.keepRowVisible(row);
      this.announceFocused();
    });
    return row;
  }

  private buildPageRow(
    doc: Document,
    list: HTMLElement,
    locale: FluxLocale,
    page: FluxUIPage,
    pageIndex: number,
  ): RowView {
    const row = this.createRow(doc);
    row.className = 'vireoflux-setting-row vf-page-row';
    row.dataset['page'] = page.category;
    const chip = this.span(doc, 'vf-icon-chip');
    chip.appendChild(this.icon(doc, page.icon));
    row.appendChild(chip);
    const tagKey = `page.${page.category}`;
    const tagline = hasMessage(tagKey) ? formatMessage(locale, tagKey) : '';
    const textBox = this.span(doc, 'vf-row-text');
    textBox.appendChild(this.span(doc, 'vf-row-label', page.title));
    if (tagline) textBox.appendChild(this.span(doc, 'vf-row-desc', tagline));
    row.appendChild(textBox);
    row.setAttribute('aria-label', tagline ? `${page.title}. ${tagline}` : page.title);
    const control = this.span(doc, 'vf-control');
    control.setAttribute('aria-hidden', 'true');
    const value = page.summaryIndex >= 0 ? this.span(doc, 'vf-value vf-state') : null;
    if (value) control.appendChild(value);
    control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    row.appendChild(control);
    row.addEventListener('click', () => this.showView(pageIndex, 0));
    list.appendChild(row);
    return { row, pageIndex, itemIndex: null, value };
  }

  private buildItemRow(
    doc: Document,
    list: HTMLElement,
    locale: FluxLocale,
    itemIndex: number,
  ): RowView {
    const item = this.items[itemIndex] as FluxUISettingItem;
    // An action that switches something for the current channel is drawn and announced as a switch.
    const kind = item.kind === 'action' && item.getSwitch ? 'switch' : (item.kind ?? 'switch');
    const row = this.createRow(doc);
    row.className = 'vireoflux-setting-row';
    row.dataset['index'] = String(itemIndex);
    row.dataset['id'] = item.id;
    row.dataset['kind'] = kind;
    row.setAttribute('role', kind === 'switch' ? 'switch' : kind === 'info' ? 'note' : 'button');
    if (kind === 'choice' || item.confirm) row.setAttribute('aria-haspopup', 'listbox');
    const copy = localizeItemText(locale, item.id, item);
    const textBox = this.span(doc, 'vf-row-text');
    textBox.appendChild(this.span(doc, 'vf-row-label', copy.label));
    textBox.appendChild(this.span(doc, 'vf-row-desc', copy.description));
    row.appendChild(textBox);
    row.setAttribute('aria-label', `${copy.label}. ${copy.description}`);

    const control = this.span(doc, `vf-control vf-control-${kind}`);
    control.setAttribute('aria-hidden', 'true');
    let value: HTMLElement | null = null;
    if (kind === 'choice') {
      value = this.span(doc, 'vf-value');
      control.appendChild(value);
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    } else if (kind === 'action') {
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    } else if (kind === 'switch') {
      // TV Material 3 switch: the selected handle carries a check icon.
      const track = this.span(doc, 'vf-switch');
      const knob = this.span(doc, 'vf-knob');
      knob.appendChild(this.icon(doc, 'check', 'vf-knob-icon'));
      track.appendChild(knob);
      control.appendChild(track);
    }
    row.appendChild(control);
    row.addEventListener('click', () => {
      if (row.isConnected === false) return;
      if (this.doc?.activeElement !== row) row.focus({ preventScroll: true });
      this.trackWork(this.activateRow(itemIndex));
    });
    list.appendChild(row);
    const view: RowView = { row, pageIndex: null, itemIndex, value };
    if (kind === 'info') this.loadInfo(view, item);
    return view;
  }

  /**
   * Reads an `info` row's text. A late answer is shown only while its row is still on screen,
   * so leaving the page before a native read returns changes nothing.
   */
  private loadInfo(view: RowView, item: FluxUISettingItem): void {
    const show = (text: string | null): void => {
      if (!text || !this.rows.includes(view)) return;
      view.info = text;
      this.refreshRows(false);
      if (this.rows[this.cursor] === view) this.keepRowVisible(view.row);
    };
    let result: string | null | Promise<string | null>;
    try {
      result = item.getInfo?.() ?? null;
    } catch {
      return;
    }
    if (typeof result === 'string' || result === null) {
      view.info = result ?? undefined;
      return;
    }
    this.trackWork(result.then(show, () => undefined));
  }

  /**
   * One option of an open list, as a TV Material 3 list item: a radio button leading the name, or
   * a checkbox when several options can be on. A confirmation lists Cancel and Confirm only.
   */
  private buildChoiceRow(
    doc: Document,
    list: HTMLElement,
    locale: FluxLocale,
    choice: FluxChoice,
    item: FluxUISettingItem,
  ): RowView {
    const row = this.createRow(doc);
    row.className = 'vireoflux-setting-row vf-choice-row';
    row.dataset['value'] = choice.value;
    row.setAttribute('role', 'option');
    const label = this.valueText(choice.value, locale);
    if (!item.confirm) {
      const mark = this.span(doc, item.multi ? 'vf-checkbox' : 'vf-radio');
      mark.setAttribute('aria-hidden', 'true');
      if (item.multi) mark.appendChild(this.icon(doc, 'check', 'vf-checkbox-icon'));
      row.appendChild(mark);
    }
    const textBox = this.span(doc, 'vf-row-text');
    textBox.appendChild(this.span(doc, 'vf-row-label', label));
    row.appendChild(textBox);
    row.setAttribute('aria-label', label);
    row.addEventListener('click', () => {
      const position = this.rows.findIndex((view) => view.row === row);
      if (position >= 0) this.trackWork(this.selectChoice(position));
    });
    list.appendChild(row);
    return { row, pageIndex: null, itemIndex: null, value: null, choice: choice.value };
  }

  /** Updates rows in place and reports whether the visible text changed. */
  private refreshRows(announce = true): boolean {
    if (!this.panelEl) return false;
    let textChanged = false;
    const settings = this.config.get();
    const locale = this.getLocale();
    const env = this.choiceEnv();
    const chosen = new Set(this.choiceIndex === null ? [] :
      this.currentChoices().filter((choice) => choice.selected).map((choice) => choice.value));
    for (const view of this.rows) {
      if (view.choice !== undefined) {
        const on = chosen.has(view.choice);
        setAttr(view.row, 'data-state', on ? 'on' : 'off');
        setAttr(view.row, 'aria-selected', String(on));
        continue;
      }
      if (view.pageIndex !== null) {
        const page = this.pages[view.pageIndex];
        const summary = page ? this.items[page.summaryIndex] : undefined;
        if (summary && view.value) {
          // A switch reads On or Off; a list its chosen value.
          const on = summary.getValue(settings);
          const shown = summary.kind === 'choice' && summary.getDisplayValue
            ? this.valueText(summary.getDisplayValue(settings, env), locale)
            : formatMessage(locale, on ? 'status.on' : 'status.off');
          setAttr(view.row, 'data-state', on ? 'on' : 'off');
          if (setText(view.value, shown)) textChanged = true;
        }
        continue;
      }
      const item = view.itemIndex === null ? undefined : this.items[view.itemIndex];
      if (!item) continue;
      const copy = localizeItemText(locale, item.id, item);
      const reason = this.unavailable(item, settings);
      setAttr(view.row, 'aria-disabled', String(reason !== null));
      // Show the shared prerequisite once, but keep it in each category's spoken label.
      const summary = item.id === 'smartSkip.enabled' && !settings.smartSkip.enabled
        ? formatMessage(locale, 'skip.inactive') : (view.info ?? copy.description);
      const description = reason ? `${summary} · ${formatMessage(locale, reason)}` : summary;
      const textBox = view.row.children[0];
      const desc = textBox?.children[1] as HTMLElement | undefined;
      if (desc && setText(desc, reason === 'dependency.skip' ? summary : description)) {
        textChanged = true;
      }
      setAttr(view.row, 'aria-label', `${copy.label}. ${description}`);
      const checked = item.getValue(settings);
      setAttr(view.row, 'data-state', checked ? 'on' : 'off');
      if (item.kind === 'choice' && item.getDisplayValue && view.value) {
        const shown = this.valueText(item.getDisplayValue(settings, env), locale);
        if (setText(view.value, shown)) textChanged = true;
        setAttr(view.row, 'aria-label', `${copy.label}: ${shown}. ${description}`);
      } else if (item.kind !== 'info' && (item.kind !== 'action' || item.getSwitch)) {
        setAttr(view.row, 'aria-checked', String(checked));
      }
    }
    if (announce) this.announceFocused();
    return textChanged;
  }

  public showSkipPrompt(label: string, onSelect: () => void, durationMs = 6000): void {
    if (!this.enabled || !this.doc?.body || this.isOpenState || this.isInputBlocked?.()) {
      return;
    }
    this.clearSkipPrompt();
    this.ensureStyles(this.doc);
    const toast = this.doc.createElement('button');
    toast.type = 'button';
    toast.id = SKIP_TOAST_ID;
    toast.textContent = label;
    toast.addEventListener('click', () => {
      this.clearSkipPrompt();
      onSelect();
    });
    const focused = this.doc.activeElement;
    this.skipPromptPreviousFocus = focused instanceof HTMLElement ? focused : null;
    this.doc.body.appendChild(toast);
    this.toastEl = toast;
    toast.focus({ preventScroll: true });
    this.toastTimer = setTimeout(() => this.clearSkipPrompt(), durationMs);
  }

  private readonly handleRemoteKey = (event: Event): void => {
    const input = event as KeyboardEvent;
    if (!this.keyRepeat) return;
    const repeat = this.keyRepeat.isRepeat(input);
    if (this.isOpenState) {
      if (this.routeKey(input.key, { repeat, shiftKey: input.shiftKey })) {
        const canRepeat = input.key.startsWith('Arrow') || input.key === 'Tab';
        this.keyRepeat.consume(input, canRepeat ? this.panelController?.signal : undefined);
      }
      return;
    }
    const toast = this.toastEl;
    if (!toast || this.doc?.activeElement !== toast) return;
    const { key } = input;
    if (!ACTIVATE_KEYS.has(key) && !CLOSE_KEYS.has(key)) return;
    this.keyRepeat.consume(input);
    if (CLOSE_KEYS.has(key)) this.clearSkipPrompt();
    else if (!repeat) toast.click();
  };

  public clearSkipPrompt(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    const restore = this.toastEl !== null && this.doc?.activeElement === this.toastEl;
    this.toastEl?.remove();
    this.toastEl = null;
    const previous = this.skipPromptPreviousFocus;
    this.skipPromptPreviousFocus = null;
    if (restore && previous?.isConnected) previous.focus({ preventScroll: true });
  }

  public syncClock(): void {
    this.clearClockTimer();
    const uiSettings = this.config.get().ui;
    if (!this.enabled || !this.doc?.body || !uiSettings.showClock) {
      this.clockEl?.remove();
      this.clockEl = null;
      return;
    }
    if (this.doc.visibilityState === 'hidden') return;
    this.ensureStyles(this.doc);
    if (!this.clockEl) {
      const clock = this.doc.createElement('div');
      clock.id = CLOCK_ID;
      clock.setAttribute('aria-live', 'off');
      this.doc.body.appendChild(clock);
      this.clockEl = clock;
    }
    const now = new Date();
    setText(this.clockEl, formatClockText(now, uiSettings.clock24Hour, this.getLocale()));
    const delay = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
    this.clockTimer = setTimeout(() => this.syncClock(), delay);
  }

  private clearClockTimer(): void {
    if (this.clockTimer === null) return;
    clearTimeout(this.clockTimer);
    this.clockTimer = null;
  }

  private ensureStyles(doc: Document): void {
    if (this.sheet) {
      return;
    }
    this.sheet = createDocumentStylesheet(doc, STYLE_ID);
    this.sheet?.replace(FLUX_UI_CSS);
  }

  private unmountDom(): void {
    this.clearSkipPrompt();
    this.clearActionToast();
    this.clearClockTimer();
    this.clockEl?.remove();
    this.clockEl = null;
    this.hudEl?.remove();
    this.hudEl = null;
    this.sheet?.remove();
    this.sheet = null;
  }
}

/**
 * Places items on the pages of MENU_LAYOUT. Rows a page does not list follow its listed rows;
 * a category without a layout becomes its own page after the others, in item order.
 */
function buildPages(items: readonly FluxUISettingItem[]): FluxUIPage[] {
  const indexById = new Map(items.map((item, index) => [item.id, index] as const));
  const placed = new Set<number>();
  const pages: FluxUIPage[] = [];
  const extraFor = (category: string): number[] => items.flatMap((item, index) =>
    (item.category ?? 'General') === category && !placed.has(index) ? [index] : []);
  for (const layout of MENU_LAYOUT) {
    const itemIndexes: number[] = [];
    const headers = new Map<number, FluxMessageKey>();
    for (const section of layout.sections) {
      const rows = section.rows.flatMap((id) => {
        const index = indexById.get(id);
        return index === undefined || placed.has(index) || (items[index]?.category ?? 'General') !== layout.category
          ? [] : [index];
      });
      if (rows.length === 0) continue;
      if (section.title && itemIndexes.length > 0) headers.set(itemIndexes.length, section.title);
      for (const index of rows) placed.add(index);
      itemIndexes.push(...rows);
    }
    const extra = extraFor(layout.category);
    for (const index of extra) placed.add(index);
    itemIndexes.push(...extra);
    if (itemIndexes.length === 0) continue;
    const summaryIndex = layout.summaryId === undefined ? -1 : (indexById.get(layout.summaryId) ?? -1);
    pages.push({ category: layout.category, title: layout.title, icon: layout.icon, summaryIndex, itemIndexes, headers });
  }
  for (const item of items) {
    const category = item.category ?? 'General';
    if (pages.some((page) => page.category === category)) continue;
    const itemIndexes = extraFor(category);
    for (const index of itemIndexes) placed.add(index);
    pages.push({ category, title: category, icon: 'generic', summaryIndex: -1, itemIndexes, headers: new Map() });
  }
  return pages;
}

/** Material Symbols Rounded paths as CSS masks, drawn in the current text color. */
/**
 * An SVG as a CSS `url("data:…")`. Only the characters that would end the CSS string or change
 * the URL (`%`, `#`, `"`, `<`, `>`) are escaped; percent-encoding every space and quote, as
 * `encodeURIComponent` does, made the icon CSS about a third larger.
 */
function svgUrl(svg: string): string {
  return `url("data:image/svg+xml,${svg.replace(/[%#"<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}")`;
}

function iconMask(path: string): string {
  return svgUrl(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 -960 960 960'><path d='${path}'/></svg>`);
}

function brandMask(): string {
  return svgUrl(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='${FLUX_EMBLEM_RING}'/><path d='${FLUX_EMBLEM_V}'/></svg>`,
  );
}

const O = `#${OVERLAY_ID}`;

/**
 * Only VireoFlux elements are styled; AMOLED only changes VireoFlux surface colors. Sizes derive
 * from one viewport-relative base: 1em is 16dp of the 960 x 540 dp Android TV layout (32px at
 * 1920 x 1080, 64px at 3840 x 2160), so 720p, 1080p and 4K keep the same proportions. Surfaces sit
 * inside the 5% overscan margins of the Android TV layout guide (48dp sides, 27dp top and bottom).
 * Material 3 for TV: the system typeface (Roboto on Android TV, nothing bundled or downloaded),
 * Material Symbols Rounded icons (filled when focused),
 * tonal surfaces, TV Material 3 list items (1.05 focus scale) and switches. Colors are the Material 3 dark
 * Fidelity scheme of the logo cyan #15C3D3 (material-color-utilities 0.4.0); on the light focused
 * row, accents use its inverse primary. Text sizes follow the Material 3 type scale with 1em as
 * 16sp: title large, title medium labels, body small descriptions, label large values, label
 * medium chips and label small hints, with the weights (400 and 500, which every Android Roboto
 * has) and tracking of androidx tv-material TypeScaleTokens; chips keep no tracking so row text wraps
 * as before. The 24sp label line and the 16sp description line fill a 64dp two-line list item
 * with its 12dp padding. Entry and focus animate separately.
 */
export const FLUX_UI_CSS = [
  `:root{--vf-base:max(14px,min(calc(100vw / 60),calc(100vh / 33.75)));--vf-font:Roboto,"Noto Sans",sans-serif;--vf-panel:#1a2122;--vf-line:#3c494b;--vf-track:#2f3637;--vf-outline:#859395;--vf-text:#dde4e4;--vf-muted:#bbc9cb;--vf-faint:#859395;--vf-focus-bg:#dde4e4;--vf-focus-text:#2b3232;--vf-focus-muted:#3c494b;--vf-accent:#4bdfef;--vf-on-accent:#00363c;--vf-accent-soft:rgba(75,223,239,.16);--vf-focus-accent:#006972;--vf-on-focus-accent:#fff;--vf-ease:cubic-bezier(.2,0,0,1);--vf-safe-x:5vw;--vf-safe-y:5vh}`,
  // AMOLED: pure black VireoFlux surfaces only. TV client surfaces are never painted: the engine
  // shows video on a punch-through surface behind the page, so an opaque client layer hides it.
  `html[data-vireoflux-theme="amoled"]{--vf-panel:#000;--vf-line:#252b2c;--vf-track:#252b2c}`,
  // CSS containment keeps layout and paint of VireoFlux surfaces from invalidating the TV page.
  // Panel: Material 3 large shape and tonal surfaces. Per Cobalt's clients performance guide
  // (cobalt/doc/clients_performance_guide.md, 27.lts.22): no overflow clipping under rounded
  // corners, no opacity animation of the panel subtree (it needs an offscreen surface), no shadows.
  `${O}{position:fixed;inset:0;z-index:2147483647;font-family:var(--vf-font);font-size:var(--vf-base);color:var(--vf-text);pointer-events:auto;contain:strict}`,
  `${O} .vf-panel{position:absolute;inset-block-start:var(--vf-safe-y);max-height:calc(100vh - 2 * var(--vf-safe-y));inset-inline-end:var(--vf-safe-x);width:min(24em,40vw);display:flex;flex-direction:column;background:var(--vf-panel);border-radius:1.4em;pointer-events:auto}`,
  `${O} .vf-panel.vf-enter{animation:vf-panel-in .24s var(--vf-ease)}`,
  `@keyframes vf-panel-in{from{transform:translateX(1.5em)}to{transform:none}}`,
  `${O} .vf-header{display:flex;align-items:center;padding:1.2em 1.3em .9em}`,
  `${O} .vf-brand{display:flex;align-items:center;gap:.6em;min-width:0}`,
  `${O} .vf-back{width:1.2em;height:1.2em;color:var(--vf-muted)}`,
  // The VireoFlux TV emblem (tooling/build-brand-assets.py) in the logo's cyan.
  `${O} .vf-mark{display:inline-block;flex-shrink:0;width:1.75em;height:1.75em;background:#05f1f5;mask:${brandMask()} center/contain no-repeat}`,
  `${O} .vf-title{font-size:1.375em;line-height:1.27;white-space:nowrap}`,
  // Track and thumb move together. A single press glides; a held key snaps so the list never trails input.
  `${O} .vf-list{position:relative;flex:1 1 auto;min-height:0;overflow:hidden}`,
  // Fade only the edge with more rows. Keep the scrollbar clear and the fade inside the focus margin.
  `${O} .vf-list[data-more-above="true"]::before,${O} .vf-list[data-more-below="true"]::after{content:"";position:absolute;inset-inline:0 .65em;height:.65em;z-index:1;pointer-events:none;background:linear-gradient(var(--vf-panel),transparent)}`,
  `${O} .vf-list::before{top:0}`,
  `${O} .vf-list::after{bottom:0;transform:rotate(180deg)}`,
  `${O} .vf-track{position:relative;display:flex;flex-direction:column;gap:.35em;padding:.35em 1em .5em}`,
  `${O} .vf-list[data-glide="true"] .vf-track,${O} .vf-list[data-glide="true"] .vf-scroll-thumb{transition:transform .15s var(--vf-ease)}`,
  `${O} .vf-scroll{position:absolute;inset-block:0;inset-inline-end:.2em;width:.22em;border-radius:.11em;background:var(--vf-line);pointer-events:none;opacity:0;transition:opacity .15s var(--vf-ease)}`,
  `${O} .vf-scroll[data-visible="true"]{opacity:1}`,
  `${O} .vf-scroll-thumb{width:100%;border-radius:.11em;background:var(--vf-accent)}`,
  // Rows are TV Material 3 list items (androidx tv-material ListItemDefaults): transparent at rest,
  // inverse surface and a 1.05 scale on focus, 8dp corners, 16dp x 12dp padding, 8dp between leading,
  // text and trailing content, 48dp one-line and 64dp two-line minimum heights. Only transform and
  // colors change.
  `${O} .vireoflux-setting-row{display:flex;align-items:center;gap:.5em;width:100%;min-height:3em;flex-shrink:0;margin:0;padding:.75em 1em;border:0;border-radius:.5em;background:transparent;color:inherit;font:inherit;text-align:start;outline:none;cursor:pointer;transition:transform .15s var(--vf-ease),background-color .15s var(--vf-ease)}`,
  `${O} .vireoflux-setting-row:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.05)}`,
  `${O} .vf-icon{display:inline-block;flex-shrink:0;width:1.2em;height:1.2em;background:currentColor;mask:var(--vf-icon) center/contain no-repeat}`,
  // Outline at rest, filled on focus and in the header (Material 3); one rule when both are equal.
  ...(Object.keys(FLUX_ICONS) as FluxIcon[]).map((name) => {
    const icon: { readonly outline: string; readonly filled?: string } = FLUX_ICONS[name];
    const rest = `.vf-icon[data-icon="${name}"]{--vf-icon:${iconMask(icon.outline)}}`;
    return icon.filled === undefined
      ? rest
      : `${rest}${O} .vireoflux-setting-row:focus .vf-icon[data-icon="${name}"],${O} .vf-header .vf-icon[data-icon="${name}"]{--vf-icon:${iconMask(icon.filled)}}`;
  }),
  `${O} .vf-icon-chip{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;width:2.1em;height:2.1em;border-radius:50%;background:var(--vf-accent-soft);color:var(--vf-accent)}`,
  `${O} .vireoflux-setting-row:focus .vf-icon-chip{background:var(--vf-focus-accent);color:var(--vf-on-focus-accent)}`,
  `${O} .vf-header .vf-icon{width:1.35em;height:1.35em;color:var(--vf-accent)}`,
  `${O} .vf-header .vf-back{color:var(--vf-muted)}`,
  `${O} .vf-row-text{display:flex;flex-direction:column;flex:1;min-width:0}`,
  `${O} .vf-row-label{font-size:1em;font-weight:500;line-height:1.5;letter-spacing:.0125em}`,
  `${O} .vf-row-desc{font-size:.75em;line-height:1.33;letter-spacing:.0167em;color:var(--vf-muted)}`,
  `${O} .vireoflux-setting-row:focus .vf-row-desc{color:var(--vf-focus-muted)}`,
  `${O} .vf-control{display:inline-flex;align-items:center;gap:.3em;flex-shrink:0;color:var(--vf-muted)}`,
  `${O} .vireoflux-setting-row:focus .vf-control{color:var(--vf-focus-text)}`,
  `${O} .vf-value{font-size:.875em;font-weight:500;line-height:1.429;letter-spacing:.007em;min-width:2.6em;text-align:center;font-variant-numeric:tabular-nums}`,
  `${O} .vf-state{font-size:.75em;font-weight:500;line-height:1.333;min-width:0;padding:.3em .6em;border-radius:1em;background:var(--vf-track)}`,
  `${O} .vireoflux-setting-row:focus .vf-state{background:rgba(43,50,50,.1)}`,
  `${O} .vf-page-row[data-state="on"] .vf-state{background:var(--vf-accent-soft);color:var(--vf-accent)}`,
  `${O} .vf-page-row:focus[data-state="on"] .vf-state{background:var(--vf-focus-accent);color:var(--vf-on-focus-accent)}`,
  `${O} .vf-chevron{width:1.1em;height:1.1em;opacity:.65}`,
  // Section headers: TV Material 3 list headers, title small in the accent tone, not focusable.
  `${O} .vf-section{display:block;flex-shrink:0;padding:.9em .8em .15em;font-size:.875em;font-weight:500;line-height:1.43;letter-spacing:.007em;color:var(--vf-accent)}`,
  // Disabled rows (their switch is off): content at the Material 3 disabled opacity, still focusable
  // so the reason under the label can be read.
  `${O} .vireoflux-setting-row[aria-disabled="true"] .vf-row-label,${O} .vireoflux-setting-row[aria-disabled="true"] .vf-control{opacity:.38}`,
  // Lists of options: one-line rows (48dp, TV one-line list item) led by a radio button, or a
  // checkbox where several options can be on (androidx tv-material RadioButtonTokens: 20dp icon,
  // 2dp ring; CheckboxTokens: 18dp box, 2dp outline, 2dp corners).
  `${O} .vf-radio{position:relative;flex-shrink:0;box-sizing:border-box;width:1.25em;height:1.25em;border-radius:50%;border:.125em solid var(--vf-outline)}`,
  `${O} .vf-radio::after{content:"";position:absolute;inset:.1875em;border-radius:50%;background:currentColor;transform:scale(0);transition:transform .15s var(--vf-ease)}`,
  `${O} .vf-choice-row[data-state="on"] .vf-radio{border-color:var(--vf-accent);color:var(--vf-accent)}`,
  `${O} .vf-choice-row[data-state="on"] .vf-radio::after{transform:none}`,
  `${O} .vf-checkbox{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;box-sizing:border-box;width:1.125em;height:1.125em;border-radius:.125em;border:.125em solid var(--vf-outline);color:var(--vf-on-accent)}`,
  `${O} .vf-checkbox-icon{width:.875em;height:.875em;visibility:hidden}`,
  `${O} .vf-choice-row[data-state="on"] .vf-checkbox{border-color:var(--vf-accent);background:var(--vf-accent)}`,
  `${O} .vf-choice-row[data-state="on"] .vf-checkbox-icon{visibility:visible}`,
  `${O} .vf-choice-row:focus .vf-radio,${O} .vf-choice-row:focus .vf-checkbox{border-color:var(--vf-focus-muted)}`,
  `${O} .vf-choice-row:focus[data-state="on"] .vf-radio{border-color:var(--vf-focus-accent);color:var(--vf-focus-accent)}`,
  `${O} .vf-choice-row:focus[data-state="on"] .vf-checkbox{border-color:var(--vf-focus-accent);background:var(--vf-focus-accent);color:var(--vf-on-focus-accent)}`,
  // TV Material 3 switch (androidx tv-material SwitchTokens): 40 x 24dp track with a 1.5dp outline,
  // 12dp handle off, 18dp handle with a 12dp check icon on.
  `${O} .vf-switch{position:relative;display:inline-block;box-sizing:border-box;width:2.5em;height:1.5em;border-radius:.75em;border:.094em solid var(--vf-outline);background:var(--vf-track);transition:background-color .15s var(--vf-ease),border-color .15s var(--vf-ease)}`,
  `${O} .vf-knob{position:absolute;inset-block-start:50%;inset-inline-start:.281em;display:flex;align-items:center;justify-content:center;width:.75em;height:.75em;margin-block-start:-.375em;border-radius:50%;background:var(--vf-outline);color:var(--vf-accent);transition:transform .15s var(--vf-ease)}`,
  `${O} .vf-knob-icon{width:.5em;height:.5em;visibility:hidden}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-switch{background:var(--vf-accent);border-color:var(--vf-accent)}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-knob{background:var(--vf-on-accent);transform:translateX(1em) scale(1.5)}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-knob-icon{visibility:visible}`,
  `${O} .vireoflux-setting-row:focus[data-state="on"] .vf-switch{background:var(--vf-focus-accent);border-color:var(--vf-focus-accent)}`,
  `${O} .vireoflux-setting-row:focus[data-state="on"] .vf-knob{background:var(--vf-on-focus-accent);color:var(--vf-focus-accent)}`,
  `${O} .vireoflux-setting-row:focus[data-state="off"] .vf-switch{border-color:var(--vf-focus-muted);background:transparent}`,
  `${O} .vireoflux-setting-row:focus[data-state="off"] .vf-knob{background:var(--vf-focus-muted)}`,
  `${O} .vf-hint{font-size:.6875em;font-weight:500;line-height:1.455;letter-spacing:.045em;color:var(--vf-faint);padding:.85em 1.9em 1.1em;border-top:1px solid var(--vf-line)}`,
  // Ambient surfaces
  `#${CLOCK_ID}{position:fixed;inset-block-start:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);z-index:2147483646;font:500 calc(var(--vf-base)*.95)/1 var(--vf-font);font-variant-numeric:tabular-nums;color:rgba(255,255,255,.85);letter-spacing:.02em;pointer-events:none}`,
  `#${HUD_ID},#${ACTION_TOAST_ID},#${SKIP_TOAST_ID}{position:fixed;z-index:2147483646;contain:layout paint style;font:500 calc(var(--vf-base)*.8)/1.3 var(--vf-font);color:var(--vf-text);background:var(--vf-panel);border-radius:2em;padding:.65em 1.3em}`,
  `#${HUD_ID}{inset-block-end:var(--vf-safe-y);inset-inline-start:var(--vf-safe-x);color:var(--vf-muted);pointer-events:none}`,
  // Action messages are Material 3 snackbars: inverse surface, centered. Over the page they sit at
  // the top, clear of the clock and the player controls; with the panel open they sit at the bottom
  // and are centered in the free area left of it: the panel is at most 40vw wide from the 5vw right
  // safe margin, so its left edge is at 55vw or more.
  `#${ACTION_TOAST_ID}{inset:calc(var(--vf-safe-y) + 2.2em) auto auto 50%;box-sizing:border-box;transform:translateX(-50%);max-width:45vw;font-size:var(--vf-base);text-align:center;background:var(--vf-focus-bg);color:var(--vf-focus-text);pointer-events:none}`,
  `${O} #${ACTION_TOAST_ID}{inset:auto auto var(--vf-safe-y) 30vw;max-width:46vw}`,
  // The skip prompt is a TV Material 3 button (androidx tv-material ButtonDefaults): surface variant
  // at 80% at rest, on surface with a 1.1 scale on focus.
  `#${SKIP_TOAST_ID}{inset-block-end:calc(var(--vf-safe-y)*2.2);inset-inline-end:var(--vf-safe-x);padding:.75em 1.5em;border:0;outline:none;background:rgba(60,73,75,.8);color:rgba(221,228,228,.8);transition:transform .15s var(--vf-ease)}`,
  `#${SKIP_TOAST_ID}:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.1)}`,
  // Reduce motion: the user setting also quiets the TV client; the system preference covers VireoFlux surfaces.
  `html[data-vireoflux-reduce-motion="true"] *{transition:none!important;animation:none!important}`,
  `@media (prefers-reduced-motion:reduce){${O} *,#${SKIP_TOAST_ID}{transition:none!important;animation:none!important}}`,
].join('');

export function formatClockText(date: Date, use24Hour: boolean, locale: FluxLocale = 'en'): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  if (use24Hour) {
    return `${String(hours).padStart(2, '0')}:${minutes}`;
  }
  const period = locale === 'es' ? (hours >= 12 ? 'p. m.' : 'a. m.') : (hours >= 12 ? 'PM' : 'AM');
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${minutes} ${period}`;
}
