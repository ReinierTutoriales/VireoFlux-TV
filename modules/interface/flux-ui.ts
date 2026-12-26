import { VIDEO_LEVELS, outputLevel } from '../../core/configuration/video-quality.js';
import {
  ALL_SPONSOR_CATEGORIES,
  effectiveAudioCodec,
  AUDIO_LANGUAGES,
  VIDEO_FPS_LIMITS,
  DIM_AFTER_MINUTES_STEPS,
  START_PAGES,
  SWITCH_HOLD_MS_STEPS,
  WATCHED_PERCENT_STEPS,
  MENU_SIZES,
  GUIDE_ENTRIES,
  type AudioChannels,
  type CaptionEdgeStyle,
  type ConfigurationStore,
  type MenuSize,
  type SkipPolicy,
  type SponsorCategory,
  type VireoPlaySettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import { createDocumentStylesheet, type DocumentStylesheet } from '../../core/runtime/document-stylesheet.js';
import { keyRepeatTracker, type KeyRepeatTracker } from '../../core/runtime/key-repeat.js';
import type { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { FLUX_EMBLEM_RING, FLUX_EMBLEM_V } from './flux-brand.js';
import { FLUX_FONT_WOFF2 } from './flux-font.js';
import { FLUX_ICON_FONT_WOFF2, FLUX_ICONS, type FluxIcon } from './flux-icons.js';
import { FLUX_CATEGORY_COLORS, FLUX_COOKIE, FLUX_SPRINGS, FLUX_SURFACES } from './flux-tokens.js';
import { edgeStyleToCss } from '../playback/flux-captions.js';
import {
  formatMessage,
  hasMessage,
  localizeItemText,
  resolveLocale,
  type FluxLocale,
  type FluxMessageKey,
} from './flux-strings.js';

/** A page of the menu: one of the six categories, or a page a category opens. */
export type FluxUIPageId =
  | 'Ads'
  | 'Home'
  | 'Video'
  | 'Audio'
  | 'Playback'
  | 'System'
  | 'Activity'
  | 'Hidden'
  | 'VideoMore'
  | 'AudioMore'
  | 'CaptionStyle'
  | 'SkipMore'
  | 'PlaybackMore'
  | 'Accessibility'
  | 'Updates'
  | 'Backup'
  | 'Support';

/**
 * One row of a settings page: a switch, a selector with its options in view (`segments`), a list
 * of options that OK opens, a one-shot action, a read-only line of information, or a link to
 * another page.
 */
export interface FluxUISettingItem {
  readonly id: string;
  readonly page: FluxUIPageId;
  readonly label: string;
  readonly description: string;
  readonly kind?: 'switch' | 'action' | 'choice' | 'info' | 'page';
  readonly getValue: (settings: VireoPlaySettings) => boolean;
  readonly getDisplayValue?: (settings: VireoPlaySettings, env: FluxChoiceEnv) => string;
  /** For `choice` rows: every option, in display order. */
  readonly getChoices?: (settings: VireoPlaySettings, env: FluxChoiceEnv) => readonly FluxChoice[];
  /**
   * For `choice` rows: the options drawn in the row, which Left and Right change in place. `all`
   * draws every option and OK moves to the next one; a function draws the usual ones and OK opens
   * the full list. Without it the row shows its value and OK opens the list.
   */
  readonly segments?: 'all' | ((settings: VireoPlaySettings, env: FluxChoiceEnv) => readonly FluxChoice[]);
  /** For rows with `segments`: the options take their own line under the label. */
  readonly wide?: boolean;
  /** For `choice` rows: the values the player's own menu may store, when they differ from the list. */
  readonly getPlayerChoices?: (settings: VireoPlaySettings, env: FluxChoiceEnv) => readonly FluxChoice[];
  /** For `page` rows: the page OK opens. */
  readonly target?: FluxUIPageId;
  readonly toggle: (current: VireoPlaySettings) => VireoPlaySettings;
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
  readonly getSwitch?: (settings: VireoPlaySettings) => boolean;
  /** For `action` rows whose next step depends on what is known now: replaces the row's text. */
  readonly getCopy?: () => { readonly label: string; readonly description: string } | null;
  /** For `info` rows: the text shown under the label, read each time the page is shown. */
  readonly getInfo?: () => string | null | Promise<string | null>;
  /** Why the row cannot be used now, shown instead of its description; null when it can. */
  readonly unavailable?: (settings: VireoPlaySettings, env: FluxChoiceEnv) => FluxMessageKey | null;
}

/** One option of a `choice` row; its label is the message `value.<value>`, or `short.<value>` in the row. */
export interface FluxChoice {
  readonly value: string;
  readonly selected: boolean;
  readonly apply: (settings: VireoPlaySettings) => VireoPlaySettings;
  /** For a choice that lasts until the app closes: runs in place of a stored setting. */
  readonly run?: () => void;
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
  page: FluxUIPageId,
  label: string,
  description: string,
  getValue: (s: VireoPlaySettings) => boolean,
  getDisplayValue: (s: VireoPlaySettings, env: FluxChoiceEnv) => string,
  getChoices: (s: VireoPlaySettings, env: FluxChoiceEnv) => readonly FluxChoice[],
): FluxUISettingItem {
  return { id, page, kind: 'choice', label, description, getValue, getDisplayValue, getChoices, toggle: (s) => s };
}

/**
 * A `choice` row over a fixed list of values. `show` names a value: it is the option's label
 * (through `value.<name>` when such a message exists) and the value the row displays.
 */
export function listItem<T extends string | number>(
  id: string,
  page: FluxUIPageId,
  label: string,
  description: string,
  getValue: (s: VireoPlaySettings) => boolean,
  values: (s: VireoPlaySettings) => readonly T[],
  current: (s: VireoPlaySettings) => T,
  show: (value: T) => string,
  set: (s: VireoPlaySettings, value: T) => VireoPlaySettings,
): FluxUISettingItem {
  return choiceItem(id, page, label, description, getValue, (s) => show(current(s)), (s) => {
    const now = current(s);
    return values(s).map((value): FluxChoice => ({ value: show(value), selected: value === now, apply: (c) => set(c, value) }));
  });
}

/** The row's text now, in the menu's language. */
function itemCopy(locale: FluxLocale, item: FluxUISettingItem): { readonly label: string; readonly description: string } {
  return item.getCopy?.() ?? localizeItemText(locale, item.id, item);
}

/** Builds a one-shot action row that never changes settings by itself. */
export function actionItem(
  id: string,
  page: FluxUIPageId,
  label: string,
  description: string,
  run: (signal?: AbortSignal) => Promise<string | null>,
  behavior?: Pick<FluxUISettingItem, 'keepOpen' | 'exclusive' | 'confirm' | 'getSwitch' | 'getCopy' | 'unavailable'>,
): FluxUISettingItem {
  return {
    id,
    page,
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
  page: FluxUIPageId,
  label: string,
  description: string,
  getInfo: () => string | null | Promise<string | null>,
): FluxUISettingItem {
  return { id, page, kind: 'info', label, description, getValue: () => false, toggle: (s) => s, getInfo };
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

/** The saved quality as the player names it: with none saved, the level the output mode shows. */
export function shownQuality(s: VireoPlaySettings, env: FluxChoiceEnv): string {
  const level = shownLevel(s, env);
  return level !== 'auto' && s.smartSpeed.preferHdr && env.supportsHdr ? `${level}-hdr` : level;
}

function shownLevel(s: VireoPlaySettings, env: FluxChoiceEnv): string {
  const stored = s.smartSpeed.preferredQuality ?? 'auto';
  return stored === 'auto' ? outputLevel(env.outputLines)?.[1] ?? 'auto' : stored;
}

/** The numbered levels, highest first. HDR is its own switch and keeps its value. */
function qualityChoices(s: VireoPlaySettings, env: FluxChoiceEnv): readonly FluxChoice[] {
  const current = shownLevel(s, env);
  return VIDEO_LEVELS.map(([, level]): FluxChoice => ({
    value: level,
    selected: level === current,
    apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, preferredQuality: level } }),
  }));
}

const USUAL_LEVELS: ReadonlySet<string> = new Set(['720p', '1080p', '1440p', '2160p', '4320p']);

/** The usual levels from low to high, with the chosen one when it is another. */
function qualitySegments(s: VireoPlaySettings, env: FluxChoiceEnv): readonly FluxChoice[] {
  return qualityChoices(s, env).filter((choice) => choice.selected || USUAL_LEVELS.has(choice.value)).reverse();
}

/** The player's own quality list names HDR in each level, so its choice stores both. */
function playerQualityChoices(s: VireoPlaySettings, env: FluxChoiceEnv): readonly FluxChoice[] {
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
  ['audio-surround', '5.1', 'auto', 'highest'],
  ['audio-stereo', 'stereo', 'auto', 'highest'],
  ['audio-eac3', '5.1', 'eac3', 'highest'],
  ['audio-ac3', '5.1', 'ac3', 'highest'],
  ['audio-opus-high', 'stereo', 'opus', 'highest'],
  ['audio-opus-low', 'stereo', 'opus', 'lowest'],
  ['audio-aac', 'stereo', 'aac', 'highest'],
];

/** The stored audio preferences as one of AUDIO_FORMATS, or `audio-custom` for another mix. */
export function audioFormatValue(s: VireoPlaySettings): string {
  const { audioChannels, audioBitrate } = s.smartSpeed;
  const codec = effectiveAudioCodec(s.smartSpeed);
  const found = AUDIO_FORMATS.find(([, channels, c, bitrate]) =>
    channels === audioChannels && c === codec && bitrate === audioBitrate);
  return found?.[0] ?? 'audio-custom';
}

function audioFormatChoices(s: VireoPlaySettings): readonly FluxChoice[] {
  const current = audioFormatValue(s);
  return AUDIO_FORMATS.map(([value, audioChannels, audioCodec, audioBitrate]): FluxChoice => ({
    value,
    selected: value === current,
    apply: (c) => ({
      ...c,
      smartSpeed: {
        ...c.smartSpeed,
        audioChannels,
        audioCodec: audioCodec as VireoPlaySettings['smartSpeed']['audioCodec'],
        audioBitrate: audioBitrate as VireoPlaySettings['smartSpeed']['audioBitrate'],
      },
    }),
  }));
}

/**
 * The usual audio choices, by what is heard. Surround and stereo leave the format to the video;
 * the full list names each one.
 */
function audioSegments(s: VireoPlaySettings): readonly FluxChoice[] {
  const { audioChannels } = s.smartSpeed;
  const plain = (channels: AudioChannels, value: string, bitrate: 'auto' | 'highest'): FluxChoice => ({
    value,
    selected: channels === audioChannels,
    apply: (c) => c.smartSpeed.audioChannels === channels
      ? c : { ...c, smartSpeed: { ...c.smartSpeed, audioChannels: channels, audioCodec: 'auto', audioBitrate: bitrate } },
  });
  return [plain('auto', 'audio-original', 'auto'), plain('5.1', 'audio-surround', 'highest'), plain('stereo', 'audio-stereo', 'highest')];
}

const CAPTION_SIZES: readonly number[] = [75, 100, 125, 150, 175, 200];
/** The categories in the main page; the others are one page further. */
const MAIN_SKIP_CATEGORIES: readonly SponsorCategory[] = ['sponsor', 'intro'];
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

/** Rows that apply only through FluxShield's native engine; so do the side menu entries. */
const SHIELD_ROWS: ReadonlySet<string> = new Set([
  'contentFilter.cosmeticFiltering',
  'contentFilter.hideShorts',
  'contentFilter.hidePaidPromotionOverlay',
  'contentFilter.hidePlayerExtras',
  'contentFilter.hideLive',
  'contentFilter.hideUpcoming',
  'contentFilter.hideEndScreens',
  'contentFilter.hideSignInReminders',
  'contentFilter.fastForwardPlayerAds',
  'contentFilter.suppressStillWatching',
  'contentFilter.hideWatchedAtPercent',
  'contentFilter.hideChannel',
  ...GUIDE_ENTRIES.map((entry) => `contentFilter.guide.${entry}`),
]);

/** The switch a row depends on when that switch is off; such a row is shown disabled. */
export function disabledDependency(id: string, settings: VireoPlaySettings): FluxMessageKey | null {
  if (SHIELD_ROWS.has(id) && !settings.contentFilter.enabled) return 'dependency.shield';
  if (id.startsWith('smartSkip.') && id !== 'smartSkip.enabled' && !settings.smartSkip.enabled) return 'dependency.skip';
  if ((id === 'display.seamlessOnly' || id === 'display.switchHoldMs') &&
      !(settings.display.enabled && settings.display.autoFrameRate)) return 'dependency.display';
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
function applyIfChanged(current: VireoPlaySettings, choice: FluxChoice): VireoPlaySettings {
  const next = choice.apply(current);
  return sameValue(next, current) ? current : next;
}

/** Draws a `choice` row's options in the row. */
export function inRow(
  item: FluxUISettingItem,
  segments: NonNullable<FluxUISettingItem['segments']> = 'all',
  wide = false,
): FluxUISettingItem {
  return { ...item, segments, wide };
}

/** A row that opens another page; `show` names what the page holds now. */
function pageItem(
  target: FluxUIPageId,
  page: FluxUIPageId,
  label: string,
  description: string,
  show?: (s: VireoPlaySettings) => string,
): FluxUISettingItem {
  return {
    id: `page.${target}`, page, kind: 'page', target, label, description, getValue: () => false, toggle: (s) => s,
    ...(show ? { getDisplayValue: show } : {}),
  };
}

function boolItem(
  id: string,
  page: FluxUIPageId,
  label: string,
  description: string,
  getValue: (s: VireoPlaySettings) => boolean,
  toggle: (s: VireoPlaySettings) => VireoPlaySettings,
): FluxUISettingItem {
  return { id, page, label, description, getValue, toggle };
}

function languageItem(choices: () => readonly string[]): FluxUISettingItem {
  return listItem(
    'smartSpeed.audioLanguage',
    'Audio',
    'Language',
    'From the next video, when it has a single track in it',
    (s) => s.smartSpeed.audioLanguage !== 'auto',
    () => choices(),
    (s) => s.smartSpeed.audioLanguage,
    (value) => value,
    (s, audioLanguage) => ({ ...s, smartSpeed: { ...s.smartSpeed, audioLanguage } }),
  );
}

const offOr = (value: number, text: string): string => (value > 0 ? text : 'off');

/** English side menu entry names; Spanish lives in flux-strings. */
const GUIDE_ENTRY_TEXT: Readonly<Record<(typeof GUIDE_ENTRIES)[number], string>> = {
  music: 'Music', live: 'Live', gaming: 'Gaming', news: 'News', sports: 'Sports',
};

/** The clock as one choice over its two stored fields. */
const CLOCK_MODES = ['off', 'clock-12', 'clock-24'] as const;

/** DeArrow runs while titles or thumbnails use it, so neither needs a switch of its own first. */
function toggleClearView(s: VireoPlaySettings, part: 'replaceTitles' | 'replaceThumbnails'): VireoPlaySettings {
  const { enabled, replaceTitles, replaceThumbnails } = s.clearView;
  const next = { replaceTitles: enabled && replaceTitles, replaceThumbnails: enabled && replaceThumbnails };
  next[part] = !next[part];
  return { ...s, clearView: { ...s.clearView, ...next, enabled: next.replaceTitles || next.replaceThumbnails } };
}

const DEFAULT_SETTINGS_ITEMS: readonly FluxUISettingItem[] = [
  boolItem(
    'contentFilter.enabled',
    'Ads',
    'Block ads',
    'In videos, on the home screen and in lists',
    (s) => s.contentFilter.enabled,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }),
  ),
  boolItem(
    'contentFilter.cosmeticFiltering',
    'Ads',
    'Promoted content',
    'Sponsored cards and shelves',
    (s) => s.contentFilter.cosmeticFiltering,
    (s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, cosmeticFiltering: !s.contentFilter.cosmeticFiltering },
    }),
  ),
  boolItem(
    'contentFilter.hideShorts',
    'Home',
    'Shorts',
    'Their shelves, cards and side menu entry',
    (s) => s.contentFilter.hideShorts,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideShorts: !s.contentFilter.hideShorts } }),
  ),
  boolItem(
    'contentFilter.hidePaidPromotionOverlay',
    'Ads',
    'Paid promotion notice',
    'The label shown over the video',
    (s) => s.contentFilter.hidePaidPromotionOverlay,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hidePaidPromotionOverlay: !s.contentFilter.hidePaidPromotionOverlay } }),
  ),
  boolItem(
    'contentFilter.hidePlayerExtras',
    'Ads',
    'Extra player buttons',
    'Thanks, shopping and questions to the AI',
    (s) => s.contentFilter.hidePlayerExtras,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hidePlayerExtras: !s.contentFilter.hidePlayerExtras } }),
  ),
  boolItem(
    'contentFilter.hideLive',
    'Hidden',
    'Live streams',
    'On the home screen, in search and in suggestions',
    (s) => s.contentFilter.hideLive,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideLive: !s.contentFilter.hideLive } }),
  ),
  boolItem(
    'contentFilter.hideUpcoming',
    'Hidden',
    'Upcoming premieres',
    'Videos and streams that have not started',
    (s) => s.contentFilter.hideUpcoming,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideUpcoming: !s.contentFilter.hideUpcoming } }),
  ),
  boolItem(
    'contentFilter.hideEndScreens',
    'Home',
    'End screens',
    'Cards over the last seconds of a video',
    (s) => s.contentFilter.hideEndScreens,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideEndScreens: !s.contentFilter.hideEndScreens } }),
  ),
  boolItem(
    'contentFilter.hideSignInReminders',
    'Home',
    'Sign-in reminders',
    'Prompts that ask you to sign in',
    (s) => s.contentFilter.hideSignInReminders,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, hideSignInReminders: !s.contentFilter.hideSignInReminders } }),
  ),
  boolItem(
    'contentFilter.fastForwardPlayerAds',
    'Ads',
    'Speed up remaining ads',
    'Mutes ads that get through and speeds them up when possible',
    (s) => s.contentFilter.fastForwardPlayerAds,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, fastForwardPlayerAds: !s.contentFilter.fastForwardPlayerAds } }),
  ),
  boolItem(
    'contentFilter.suppressStillWatching',
    'PlaybackMore',
    'Keep playing without asking',
    'Skips the prompt that asks if you are still watching',
    (s) => s.contentFilter.suppressStillWatching,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, suppressStillWatching: !s.contentFilter.suppressStillWatching } }),
  ),
  inRow(listItem(
    'contentFilter.hideWatchedAtPercent',
    'Home',
    'Watched videos',
    'Those watched at least this much',
    (s) => s.contentFilter.hideWatchedAtPercent > 0,
    () => WATCHED_PERCENT_STEPS,
    (s) => s.contentFilter.hideWatchedAtPercent,
    (value) => offOr(value, `${value}%`),
    (s, hideWatchedAtPercent) => ({ ...s, contentFilter: { ...s.contentFilter, hideWatchedAtPercent } }),
  )),
  ...GUIDE_ENTRIES.map((entry) =>
    boolItem(
      `contentFilter.guide.${entry}`,
      'Hidden',
      GUIDE_ENTRY_TEXT[entry],
      'Removes this entry from the side menu',
      (s) => s.contentFilter.hiddenGuideEntries.includes(entry),
      // Rebuilt in GUIDE_ENTRIES order so the stored list stays canonical.
      (s) => ({
        ...s,
        contentFilter: {
          ...s.contentFilter,
          hiddenGuideEntries: GUIDE_ENTRIES.filter((e) => (e === entry) !== s.contentFilter.hiddenGuideEntries.includes(e)),
        },
      }),
    )),
  inRow(listItem(
    'smartSpeed.defaultRate',
    'Playback',
    'Starting speed',
    'Applied to each new video',
    (s) => s.smartSpeed.defaultRate !== 1,
    (s) => s.smartSpeed.presets,
    (s) => s.smartSpeed.defaultRate,
    (value) => `${value}x`,
    (s, defaultRate) => ({ ...s, smartSpeed: { ...s.smartSpeed, defaultRate } }),
  ), 'all', true),
  {
    ...inRow(choiceItem(
      'smartSpeed.preferredQuality',
      'Video',
      'Highest quality',
      'It lowers by itself if playback stalls',
      (s) => (s.smartSpeed.preferredQuality ?? 'auto') !== 'auto',
      shownQuality,
      qualityChoices,
    ), qualitySegments, true),
    getPlayerChoices: playerQualityChoices,
  },
  {
    ...boolItem(
      'smartSpeed.preferHdr',
      'Video',
      'HDR',
      'From the next video, when the video has it',
      (s) => s.smartSpeed.preferHdr,
      (s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferHdr: !s.smartSpeed.preferHdr } }),
    ),
    unavailable: (_, env) => (env.supportsHdr ? null : 'hdr.unsupported'),
  },
  inRow(listItem(
    'smartSpeed.videoFpsLimit', 'Video', 'Frames per second',
    'Prefers levels within this limit when the video has them',
    (s) => (s.smartSpeed.videoFpsLimit ?? 'auto') !== 'auto',
    () => VIDEO_FPS_LIMITS,
    (s) => s.smartSpeed.videoFpsLimit ?? 'auto',
    (value) => value,
    (s, videoFpsLimit) => ({ ...s, smartSpeed: { ...s.smartSpeed, videoFpsLimit } }),
  )),
  boolItem(
    'ui.showResolution',
    'VideoMore',
    'Show resolution on screen',
    "Shows the playing video's resolution while it plays",
    (s) => s.ui.showResolution,
    (s) => ({ ...s, ui: { ...s.ui, showResolution: !s.ui.showResolution } }),
  ),
  boolItem(
    'ui.numberKeySeek',
    'PlaybackMore',
    'Number keys jump',
    'Keys 0 to 9 jump to 0% to 90% of the video',
    (s) => s.ui.numberKeySeek,
    (s) => ({ ...s, ui: { ...s.ui, numberKeySeek: !s.ui.numberKeySeek } }),
  ),
  boolItem(
    'ui.resumePosition',
    'PlaybackMore',
    'Continue where you left off',
    'Also without an account. The position stays on this TV',
    (s) => s.ui.resumePosition,
    (s) => ({ ...s, ui: { ...s.ui, resumePosition: !s.ui.resumePosition } }),
  ),
  listItem(
    'ui.startPage',
    'Hidden',
    'Page at start',
    'The one the app opens with',
    (s) => s.ui.startPage !== 'home',
    () => START_PAGES,
    (s) => s.ui.startPage,
    (value) => `start-${value}`,
    (s, startPage) => ({ ...s, ui: { ...s.ui, startPage } }),
  ),
  boolItem(
    'ui.skipAccountQuestion',
    'Hidden',
    'Start without asking who is watching',
    'Opens with the last account used',
    (s) => s.ui.skipAccountQuestion,
    (s) => ({ ...s, ui: { ...s.ui, skipAccountQuestion: !s.ui.skipAccountQuestion } }),
  ),
  boolItem(
    'ui.sharpThumbnails',
    'Hidden',
    'Sharper thumbnails',
    'Loads a larger size. Uses more data',
    (s) => s.ui.sharpThumbnails,
    (s) => ({ ...s, ui: { ...s.ui, sharpThumbnails: !s.ui.sharpThumbnails } }),
  ),
  inRow(choiceItem(
    'smartSpeed.audioFormat',
    'Audio',
    'Sound',
    'From the next video, if it has it and the TV plays it',
    (s) => audioFormatValue(s) !== 'audio-original',
    audioFormatValue,
    audioFormatChoices,
  ), audioSegments),
  boolItem(
    'smartSpeed.preferOriginalAudio',
    'Audio',
    'Avoid automatic dubbing',
    'Uses the original audio when your language is missing',
    (s) => s.smartSpeed.preferOriginalAudio,
    (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preferOriginalAudio: !s.smartSpeed.preferOriginalAudio },
    }),
  ),
  boolItem(
    'ui.showAudio',
    'AudioMore',
    'Show audio on screen',
    'Shows the playing audio format while a video plays',
    (s) => s.ui.showAudio,
    (s) => ({ ...s, ui: { ...s.ui, showAudio: !s.ui.showAudio } }),
  ),
  boolItem(
    'smartSkip.enabled',
    'Playback',
    'Skip marked parts',
    'Parts marked by the SponsorBlock community',
    (s) => s.smartSkip.enabled,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }),
  ),
  boolItem(
    'smartSkip.highlight',
    'SkipMore',
    'Jump to the highlight',
    'Offers a button to the main moment when the community marked it',
    (s) => s.smartSkip.highlight,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, highlight: !s.smartSkip.highlight } }),
  ),
  boolItem(
    'smartSkip.showOnBar',
    'SkipMore',
    'Show on the progress bar',
    'Colors the marked parts of the categories in use',
    (s) => s.smartSkip.showOnBar,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, showOnBar: !s.smartSkip.showOnBar } }),
  ),
  ...ALL_SPONSOR_CATEGORIES.map((category) =>
    inRow(listItem(
      `smartSkip.policy.${category}`,
      MAIN_SKIP_CATEGORIES.includes(category) ? 'Playback' : 'SkipMore',
      SKIP_CATEGORY_TEXT[category].label,
      SKIP_CATEGORY_TEXT[category].description,
      (s) => s.smartSkip.categoryPolicies[category] !== 'off',
      () => SKIP_POLICIES,
      (s) => s.smartSkip.categoryPolicies[category],
      (value) => (value === 'off' ? value : `skip-${value}`),
      (s, policy) => ({
        ...s,
        smartSkip: { ...s.smartSkip, categoryPolicies: { ...s.smartSkip.categoryPolicies, [category]: policy } },
      }),
    ))),
  boolItem(
    'clearView.replaceTitles',
    'Home',
    'Descriptive titles',
    'Written by the DeArrow community instead of exaggerated ones',
    (s) => s.clearView.enabled && s.clearView.replaceTitles,
    (s) => toggleClearView(s, 'replaceTitles'),
  ),
  boolItem(
    'clearView.replaceThumbnails',
    'Home',
    'Real thumbnails',
    'A frame from the video, chosen by the DeArrow community',
    (s) => s.clearView.enabled && s.clearView.replaceThumbnails,
    (s) => toggleClearView(s, 'replaceThumbnails'),
  ),
  boolItem(
    'display.autoFrameRate',
    'Video',
    'Match the TV refresh rate',
    'Avoids judder in films and series. The TV may blink when it switches',
    (s) => s.display.enabled && s.display.autoFrameRate,
    (s) => {
      const next = !(s.display.enabled && s.display.autoFrameRate);
      return { ...s, display: { ...s.display, enabled: next, autoFrameRate: next } };
    },
  ),
  boolItem(
    'display.seamlessOnly',
    'VideoMore',
    'Seamless switches only',
    'Does not switch when the TV would blank the screen',
    (s) => s.display.seamlessOnly,
    (s) => ({ ...s, display: { ...s.display, seamlessOnly: !s.display.seamlessOnly } }),
  ),
  inRow(listItem(
    'display.switchHoldMs',
    'VideoMore',
    'Pause while switching',
    'Holds the video while the TV changes refresh rate',
    (s) => s.display.switchHoldMs > 0,
    () => SWITCH_HOLD_MS_STEPS,
    (s) => s.display.switchHoldMs,
    (value) => offOr(value, `${value / 1000} s`),
    (s, switchHoldMs) => ({ ...s, display: { ...s.display, switchHoldMs } }),
  ), 'all', true),
  inRow(listItem(
    'display.dimAfterMinutes',
    'Video',
    'Dim the screen',
    'After this long without using the remote',
    (s) => s.display.dimAfterMinutes > 0,
    () => DIM_AFTER_MINUTES_STEPS,
    (s) => s.display.dimAfterMinutes,
    (value) => offOr(value, `${value} min`),
    (s, dimAfterMinutes) => ({ ...s, display: { ...s.display, dimAfterMinutes } }),
  ), 'all', true),
  inRow(listItem(
    'captions.fontSizePercent',
    'Audio',
    'Size',
    'The sample shows how captions will look',
    (s) => s.captions.fontSizePercent !== 100,
    () => CAPTION_SIZES,
    (s) => s.captions.fontSizePercent,
    (value) => `${value}%`,
    (s, fontSizePercent) => ({ ...s, captions: { ...s.captions, fontSizePercent } }),
  ), 'all', true),
  inRow(listItem(
    'captions.textColor',
    'CaptionStyle',
    'Color',
    'Color of the letters',
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor) !== 'white',
    () => CAPTION_TEXT_COLORS.map(([name]) => name),
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor),
    (value) => value,
    (s, name) => ({ ...s, captions: { ...s.captions, textColor: namedValue(CAPTION_TEXT_COLORS, name, s.captions.textColor) } }),
  )),
  inRow(listItem(
    'captions.backgroundColor',
    'Audio',
    'Background',
    'Box behind the text',
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor) !== 'bg75',
    () => CAPTION_BACKGROUNDS.map(([name]) => name),
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor),
    (value) => value,
    (s, name) => ({
      ...s,
      captions: { ...s.captions, backgroundColor: namedValue(CAPTION_BACKGROUNDS, name, s.captions.backgroundColor) },
    }),
  )),
  inRow(listItem(
    'captions.edgeStyle',
    'CaptionStyle',
    'Text edge',
    'Outline or shadow around the letters',
    (s) => s.captions.edgeStyle !== 'drop-shadow',
    () => CAPTION_EDGES,
    (s) => s.captions.edgeStyle,
    (value) => `edge-${value}`,
    (s, edgeStyle) => ({ ...s, captions: { ...s.captions, edgeStyle } }),
  ), 'all', true),
  inRow(listItem(
    'ui.theme',
    'System',
    'Menu background',
    'Pure black saves power on OLED screens',
    (s) => s.ui.theme === 'amoled',
    () => ['standard', 'amoled'] as const,
    (s) => (s.ui.theme === 'amoled' ? 'amoled' : 'standard'),
    (value) => `theme-${value}`,
    (s, theme) => ({ ...s, ui: { ...s.ui, theme } }),
  )),
  inRow(listItem(
    'ui.clock',
    'System',
    'Clock on screen',
    'Shows the time in a corner',
    (s) => s.ui.showClock,
    () => CLOCK_MODES,
    (s) => (!s.ui.showClock ? 'off' : s.ui.clock24Hour ? 'clock-24' : 'clock-12'),
    (value) => value,
    (s, mode) => ({
      ...s,
      ui: { ...s.ui, showClock: mode !== 'off', clock24Hour: mode === 'off' ? s.ui.clock24Hour : mode === 'clock-24' },
    }),
  )),
  inRow(listItem(
    'ui.menuSize',
    'Accessibility',
    'Text size',
    'Of this menu, its messages and the clock',
    (s) => s.ui.menuSize !== 'normal',
    () => MENU_SIZES,
    (s) => s.ui.menuSize,
    (value) => `size-${value}`,
    (s, menuSize) => ({ ...s, ui: { ...s.ui, menuSize } }),
  )),
  boolItem(
    'ui.highContrast',
    'Accessibility',
    'High contrast',
    'White text and an outline around each option',
    (s) => s.ui.highContrast,
    (s) => ({ ...s, ui: { ...s.ui, highContrast: !s.ui.highContrast } }),
  ),
  boolItem(
    'ui.reduceMotion',
    'Accessibility',
    'Reduce motion',
    'Turns off animations',
    (s) => s.ui.reduceMotion,
    (s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }),
  ),
  inRow(listItem(
    'ui.locale',
    'System',
    'Language',
    'Auto follows the TV language',
    (s) => s.ui.locale !== 'auto',
    () => MENU_LOCALES,
    (s) => (MENU_LOCALES.includes(s.ui.locale) ? s.ui.locale : 'auto'),
    (value) => value,
    (s, locale) => ({ ...s, ui: { ...s.ui, locale } }),
  )),
  pageItem('Activity', 'Ads', 'Activity and rules', 'What was blocked since the app opened, and the rule version'),
  pageItem('Hidden', 'Home', 'More options', 'Page at start, live streams, side menu and channels', (s) => {
    const { hiddenGuideEntries, hiddenChannels, hideLive, hideUpcoming } = s.contentFilter;
    const total = hiddenGuideEntries.length + hiddenChannels.length + Number(hideLive) + Number(hideUpcoming);
    return total > 0 ? String(total) : '';
  }),
  pageItem('VideoMore', 'Video', 'Advanced', 'Codec, refresh rate switches and what plays now'),
  pageItem('AudioMore', 'Audio', 'Audio in this video', 'The format that plays and the ones the video has'),
  pageItem('CaptionStyle', 'Audio', 'Letters', 'Color and edge of the text'),
  pageItem('SkipMore', 'Playback', 'More parts', 'Reminders, previews, filler, and this channel'),
  pageItem('PlaybackMore', 'Playback', 'More options', 'This video, the queue, picture-in-picture and the remote'),
  pageItem('Accessibility', 'System', 'Accessibility', 'Text size, contrast and animations'),
  pageItem('Updates', 'System', 'Updates', 'The installed version, new versions and their notices'),
  pageItem('Backup', 'System', 'Restore and reset', 'Bring back your settings or return to the initial ones'),
  pageItem('Support', 'System', 'Support and creator', 'Report a problem, donate or recommend the app'),
  boolItem(
    'update.autoCheck',
    'Updates',
    'Update notices',
    'Tells you when the app opens if there is a new version',
    (s) => s.update.enabled && s.update.autoCheck,
    (s) => ({
      ...s,
      update: { ...s.update, enabled: true, autoCheck: !(s.update.enabled && s.update.autoCheck) },
    }),
  ),
];
const OVERLAY_ID = 'vireoplay-tv-settings-overlay';
const CLOCK_ID = 'vireoplay-tv-clock';
const HUD_ID = 'vireoplay-player-hud';
const ACTION_TOAST_ID = 'vireoplay-action-toast';
const UP_NEXT_ID = 'vireoplay-up-next';
/** The card outlives the change of video, but never a video that does not come. */
const UP_NEXT_MAX_MS = 30_000;
const SKIP_TOAST_ID = 'vireoplay-skip-toast';
const STYLE_ID = 'vireoplay-tv-ui-styles';
const FONT_FAMILY = 'VireoPlay Sans';
const ICON_FAMILY = 'VireoPlay Symbols';
/** On the page root once the icon font can draw; until then icons keep their space, empty. */
const ICONS_READY = 'data-vireoplay-icons';

const CLOSE_KEYS = new Set(['Escape', 'Backspace', 'GoBack', 'BrowserBack']);
const ACTIVATE_KEYS = new Set(['Enter', ' ', 'Select']);
/** A selector stores its option once the remote rests, so passing over levels never loads them. */
const SELECT_REST_MS = 400;

/** A group of rows in a page. */
interface FluxUISectionLayout {
  /** Section header message; null for a group without one. */
  readonly title: FluxMessageKey | null;
  readonly rows: readonly string[];
}

/** A category, always in view on the left. */
interface FluxUICategoryLayout {
  readonly id: FluxUIPageId;
  readonly icon: FluxIcon;
  /** The Flux modules behind the page, shown small beside its title. */
  readonly brand: string;
  readonly parent?: undefined;
  readonly sections: readonly FluxUISectionLayout[];
}

/** A page a `page` row of `parent` opens; that row names it. */
interface FluxUISubpageLayout {
  readonly id: FluxUIPageId;
  readonly parent: FluxUIPageId;
  readonly sections: readonly FluxUISectionLayout[];
}

/**
 * The whole menu in display order: the only place that orders pages, sections and rows. Rows
 * defined elsewhere (runtime actions) are placed here by id; a row its page does not list is
 * appended to the end of it.
 */
const CATEGORIES: readonly FluxUICategoryLayout[] = [
  {
    id: 'Ads', icon: 'shield', brand: 'FluxShield',
    sections: [
      { title: null, rows: ['contentFilter.enabled'] },
      { title: 'section.removed', rows: ['contentFilter.cosmeticFiltering', 'contentFilter.hidePaidPromotionOverlay', 'contentFilter.hidePlayerExtras', 'contentFilter.fastForwardPlayerAds'] },
      { title: null, rows: ['page.Activity'] },
    ],
  },
  {
    id: 'Home', icon: 'home', brand: 'FluxClarity',
    sections: [
      { title: 'section.hide', rows: ['contentFilter.hideShorts', 'contentFilter.hideEndScreens', 'contentFilter.hideSignInReminders', 'page.Hidden', 'contentFilter.hideWatchedAtPercent'] },
      { title: 'section.clarity', rows: ['clearView.replaceTitles', 'clearView.replaceThumbnails'] },
    ],
  },
  {
    id: 'Video', icon: 'high_quality', brand: 'FluxVideo  ·  FluxDisplay',
    sections: [
      { title: 'section.quality', rows: ['smartSpeed.preferredQuality', 'smartSpeed.videoFpsLimit', 'smartSpeed.preferHdr', 'display.autoFrameRate'] },
      { title: null, rows: ['display.dimAfterMinutes', 'page.VideoMore'] },
    ],
  },
  {
    id: 'Audio', icon: 'volume_up', brand: 'FluxAudio  ·  FluxCaptions',
    sections: [
      { title: 'section.audio', rows: ['smartSpeed.audioFormat', 'smartSpeed.audioLanguage', 'smartSpeed.preferOriginalAudio', 'page.AudioMore'] },
      { title: 'section.captions', rows: ['captions.fontSizePercent', 'page.CaptionStyle'] },
    ],
  },
  {
    id: 'Playback', icon: 'speed', brand: 'FluxPlayback  ·  FluxSkip',
    sections: [
      { title: 'section.speed', rows: ['smartSpeed.defaultRate'] },
      { title: 'section.skip', rows: ['smartSkip.enabled', 'page.SkipMore', ...MAIN_SKIP_CATEGORIES.map((category) => `smartSkip.policy.${category}`)] },
      { title: null, rows: ['page.PlaybackMore'] },
    ],
  },
  {
    id: 'System', icon: 'tune', brand: 'FluxUI  ·  FluxUpdate',
    sections: [
      { title: 'section.look', rows: ['ui.theme', 'ui.locale', 'ui.clock'] },
      { title: 'section.app', rows: ['page.Accessibility', 'page.Updates', 'page.Backup', 'page.Support'] },
    ],
  },
];

const SUBPAGES: readonly FluxUISubpageLayout[] = [
  { id: 'Activity', parent: 'Ads', sections: [{ title: null, rows: ['contentFilter.activity', 'contentFilter.ruleVersion'] }] },
  {
    id: 'Hidden', parent: 'Home',
    sections: [
      { title: 'section.start', rows: ['ui.startPage', 'ui.skipAccountQuestion'] },
      { title: 'section.lists', rows: ['contentFilter.hideLive', 'contentFilter.hideUpcoming', 'ui.sharpThumbnails'] },
      { title: 'section.sideMenu', rows: GUIDE_ENTRIES.map((entry) => `contentFilter.guide.${entry}`) },
      { title: 'section.channels', rows: ['contentFilter.hideChannel', 'contentFilter.showHiddenChannels'] },
    ],
  },
  {
    id: 'VideoMore', parent: 'Video',
    sections: [
      { title: null, rows: ['smartSpeed.preferredCodec', 'display.seamlessOnly', 'display.switchHoldMs'] },
      { title: 'section.nowPlaying', rows: ['ui.showResolution', 'playback.videoState'] },
    ],
  },
  { id: 'AudioMore', parent: 'Audio', sections: [{ title: null, rows: ['ui.showAudio', 'playback.audioInfo'] }] },
  { id: 'CaptionStyle', parent: 'Audio', sections: [{ title: null, rows: ['captions.textColor', 'captions.backgroundColor', 'captions.edgeStyle'] }] },
  {
    id: 'SkipMore', parent: 'Playback',
    sections: [
      { title: null, rows: ['smartSkip.showOnBar', 'smartSkip.highlight', 'smartSkip.channelExemption'] },
      {
        title: 'section.categories',
        rows: ALL_SPONSOR_CATEGORIES.filter((category) => !MAIN_SKIP_CATEGORIES.includes(category))
          .map((category) => `smartSkip.policy.${category}`),
      },
    ],
  },
  {
    id: 'PlaybackMore', parent: 'Playback',
    sections: [
      { title: 'section.thisVideo', rows: ['playback.repeat', 'playback.share', 'display.pictureInPicture', 'display.blackScreen', 'smartSpeed.channelRate'] },
      { title: 'section.sleep', rows: ['playback.sleep'] },
      { title: 'section.queue', rows: ['playback.queue', 'playback.playQueue', 'playback.clearQueue'] },
      { title: 'section.controls', rows: ['ui.resumePosition', 'contentFilter.suppressStillWatching', 'ui.numberKeySeek'] },
    ],
  },
  { id: 'Accessibility', parent: 'System', sections: [{ title: null, rows: ['ui.menuSize', 'ui.highContrast', 'ui.reduceMotion'] }] },
  { id: 'Updates', parent: 'System', sections: [{ title: null, rows: ['update.status', 'update.checkNow', 'update.autoCheck'] }] },
  { id: 'Backup', parent: 'System', sections: [{ title: null, rows: ['ui.restoreSettings', 'ui.resetSettings', 'discover.clear'] }] },
  {
    id: 'Support', parent: 'System',
    sections: [
      { title: 'section.help', rows: ['support.report', 'support.device'] },
      { title: 'section.creator', rows: ['support.donate', 'support.recommend', 'support.repository'] },
    ],
  },
];

const LAYOUTS = [...CATEGORIES, ...SUBPAGES];

/** Each row's Material Symbol. */
export const ROW_ICONS: Readonly<Record<string, FluxIcon>> = {
  'contentFilter.enabled': 'shield',
  'contentFilter.cosmeticFiltering': 'campaign',
  'contentFilter.hidePaidPromotionOverlay': 'sell',
  'contentFilter.hidePlayerExtras': 'storefront',
  'contentFilter.fastForwardPlayerAds': 'fast_forward',
  'page.Activity': 'monitoring',
  'contentFilter.activity': 'monitoring',
  'contentFilter.ruleVersion': 'rule',
  'contentFilter.hideShorts': 'movie',
  'contentFilter.hideWatchedAtPercent': 'history',
  'contentFilter.hideEndScreens': 'grid_view',
  'contentFilter.hideSignInReminders': 'account_circle',
  'page.Hidden': 'visibility_off',
  'ui.startPage': 'home',
  'ui.skipAccountQuestion': 'account_circle',
  'contentFilter.hideLive': 'live_tv',
  'contentFilter.hideUpcoming': 'schedule',
  'ui.sharpThumbnails': 'high_quality',
  'contentFilter.guide.music': 'music_note',
  'contentFilter.guide.live': 'live_tv',
  'contentFilter.guide.gaming': 'sports_esports',
  'contentFilter.guide.news': 'newsmode',
  'contentFilter.guide.sports': 'sports_soccer',
  'contentFilter.hideChannel': 'person_off',
  'contentFilter.showHiddenChannels': 'group',
  'clearView.replaceTitles': 'title',
  'clearView.replaceThumbnails': 'image',
  'smartSpeed.preferredQuality': 'high_quality',
  'smartSpeed.videoFpsLimit': '60fps_select',
  'smartSpeed.preferHdr': 'hdr_on',
  'display.autoFrameRate': 'display_settings',
  'display.dimAfterMinutes': 'brightness_low',
  'page.VideoMore': 'video_settings',
  'smartSpeed.preferredCodec': 'memory',
  'display.seamlessOnly': 'swap_horiz',
  'display.switchHoldMs': 'pause_circle',
  'ui.showResolution': 'aspect_ratio',
  'playback.videoState': 'info',
  'smartSpeed.audioFormat': 'surround_sound',
  'smartSpeed.audioLanguage': 'translate',
  'smartSpeed.preferOriginalAudio': 'record_voice_over',
  'page.AudioMore': 'graphic_eq',
  'ui.showAudio': 'graphic_eq',
  'playback.audioInfo': 'info',
  'captions.fontSizePercent': 'format_size',
  'page.CaptionStyle': 'format_color_text',
  'captions.textColor': 'palette',
  'captions.backgroundColor': 'subtitles',
  'captions.edgeStyle': 'border_color',
  'smartSpeed.defaultRate': 'speed',
  'smartSkip.enabled': 'skip_next',
  'page.SkipMore': 'more_horiz',
  'smartSkip.showOnBar': 'linear_scale',
  'smartSkip.highlight': 'star',
  'smartSkip.channelExemption': 'how_to_reg',
  'smartSkip.policy.sponsor': 'paid',
  'smartSkip.policy.selfpromo': 'storefront',
  'smartSkip.policy.interaction': 'thumb_up',
  'smartSkip.policy.intro': 'start',
  'smartSkip.policy.outro': 'last_page',
  'smartSkip.policy.preview': 'preview',
  'smartSkip.policy.hook': 'waving_hand',
  'smartSkip.policy.music_offtopic': 'music_off',
  'smartSkip.policy.filler': 'chat_bubble',
  'page.PlaybackMore': 'more_horiz',
  'playback.repeat': 'restart_alt',
  'playback.share': 'qr_code_2',
  'display.pictureInPicture': 'picture_in_picture_alt',
  'display.blackScreen': 'tv_off',
  'smartSpeed.channelRate': 'slow_motion_video',
  'playback.sleep': 'bedtime',
  'playback.queue': 'playlist_play',
  'playback.playQueue': 'play_arrow',
  'playback.clearQueue': 'clear_all',
  'contentFilter.suppressStillWatching': 'all_inclusive',
  'ui.resumePosition': 'history',
  'ui.numberKeySeek': 'dialpad',
  'ui.theme': 'dark_mode',
  'ui.locale': 'language',
  'ui.clock': 'schedule',
  'page.Accessibility': 'accessibility_new',
  'ui.menuSize': 'text_fields',
  'ui.highContrast': 'contrast',
  'ui.reduceMotion': 'animation',
  'page.Updates': 'update',
  'update.status': 'verified',
  'update.checkNow': 'refresh',
  'update.autoCheck': 'notifications',
  'page.Backup': 'settings_backup_restore',
  'ui.restoreSettings': 'restore',
  'ui.resetSettings': 'restart_alt',
  'discover.clear': 'delete_sweep',
  'page.Support': 'favorite',
  'support.report': 'bug_report',
  'support.device': 'tv',
  'support.donate': 'favorite',
  'support.recommend': 'share',
  'support.repository': 'code',
};

/** Switches named after what they take away: their state is what happens to it, not On or Off. */
const HIDING_ROWS: ReadonlySet<string> = new Set([
  'contentFilter.cosmeticFiltering',
  'contentFilter.hidePaidPromotionOverlay',
  'contentFilter.hidePlayerExtras',
  'contentFilter.hideShorts',
  'contentFilter.hideLive',
  'contentFilter.hideUpcoming',
  'contentFilter.hideEndScreens',
  'contentFilter.hideSignInReminders',
  ...GUIDE_ENTRIES.map((entry) => `contentFilter.guide.${entry}`),
]);

/** The switch that decides what its page does: drawn as the page's main card. */
const MAIN_CARD = 'contentFilter.enabled';

/** Every row id the menu layout places, for checks that each defined row has a place. */
export const MENU_ROW_IDS: readonly string[] = LAYOUTS.flatMap((page) => page.sections.flatMap((section) => section.rows));

/** A page with its rows resolved. Categories come first, so their position is their index. */
interface FluxUIPage {
  readonly layout: FluxUICategoryLayout | FluxUISubpageLayout;
  /** The category the page belongs to: its own position, or its parent's. */
  readonly categoryIndex: number;
  /** Rows in display order. */
  readonly itemIndexes: readonly number[];
  /** Positions where a group starts, with its header if it has one. */
  readonly groups: ReadonlyMap<number, FluxMessageKey | null>;
  /** Row positions by line on screen: one for a full-width card, two for a pair of cards. */
  readonly lines: readonly (readonly number[])[];
}

/** Cobalt's `window.h5vcc.accessibility` (27.lts `h_5_vcc_accessibility.idl`) and Web Speech. */
type SpeechWindow = Window & {
  readonly h5vcc?: { readonly accessibility?: { readonly textToSpeech?: boolean } };
  readonly speechSynthesis?: SpeechSynthesis;
  readonly SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
};

/** A rendered setting row, or a row of an open list. */
interface RowView {
  /** The label of an item's row, which can change with `getCopy`. */
  readonly label?: HTMLElement;
  readonly row: HTMLButtonElement;
  readonly itemIndex: number | null;
  readonly value: HTMLElement | null;
  /** The text under the label: only information rows have one. */
  readonly detail: HTMLElement | null;
  /** The state named under a switch that shares its line, instead of the switch itself. */
  readonly state?: HTMLElement | null;
  /** The options drawn in the row, by value. */
  segments: readonly { readonly value: string; readonly el: HTMLElement }[];
  readonly segmentBox: HTMLElement | null;
  /** The value of a selector, for speech. */
  spoken?: string;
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
 * FluxUI: the VireoPlayTV settings surface, drawn over the TV client.
 * - A right-side panel with two panes: the six categories stay in view on the left, and the page of
 *   the focused one is shown on the right. Each category has its color. The focused row is
 *   inverted for 10-foot legibility, and one line at the bottom explains it.
 * - D-pad: Up/Down move. OK or Right enters a category, a page or a list. Left and Right change a
 *   selector in place, and move between two cards on one line; Left on its first option, or on
 *   any other row, returns one level, as Back does without changing anything (list, page,
 *   categories). Back on the categories closes and restores the previous focus.
 * - Opened from the remote Menu key (native hand-off) or the in-player VireoPlayTV entry; there is
 *   no permanently visible button. A list opened by the player shows only that list.
 * - Text follows the TV language (English or Spanish) unless `ui.locale` pins one. The AMOLED
 *   setting turns VireoPlayTV surfaces pure black and never paints TV client surfaces.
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
  /** The page on the right: a category (its position) or a page one of its rows opened. */
  private pageIndex = 0;
  /** Whether focus is on the categories rather than on the page. */
  private onCategories = true;
  private choices: readonly FluxChoice[] = [];
  /** The open list came from the player's own menu: choosing or Back closes the panel. */
  private choiceDirect = false;
  private choiceIndex: number | null = null;
  private cursor = 0;
  /** The side Up and Down keep to where cards share a line. */
  private column = 0;
  private previousFocus: Element | null = null;
  /** A selector option chosen but not stored yet. */
  private pending: { readonly item: FluxUISettingItem; readonly choice: FluxChoice } | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private overlayEl: HTMLElement | null = null;
  private panelEl: HTMLElement | null = null;
  private paneEl: HTMLElement | null = null;
  private helpEl: HTMLElement | null = null;
  private sampleEl: HTMLElement | null = null;
  private categoryRows: HTMLButtonElement[] = [];
  private listEl: HTMLElement | null = null;
  private trackEl: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private scrollThumbEl: HTMLElement | null = null;
  private scrollOffset = 0;
  private listObserver: ResizeObserver | null = null;
  /** Where the pointer was last seen over the panel. */
  private pointer: readonly [number, number] | null = null;
  private clockEl: HTMLElement | null = null;
  private hudEl: HTMLElement | null = null;
  private upNextEl: HTMLElement | null = null;
  private upNextTimer: ReturnType<typeof setTimeout> | null = null;
  private actionToastEl: HTMLElement | null = null;
  private sheet: DocumentStylesheet | null = null;
  private fonts: readonly FontFace[] = [];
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
    readonly isInputBlocked?: () => boolean;
    readonly getAudioLanguages?: () => readonly string[];
    readonly getChoiceEnv?: () => FluxChoiceEnv;
    readonly extraItems?: readonly FluxUISettingItem[];
    /** Shown beside the Updates page's row: the installed version, or the one available. */
    readonly getVersionLabel?: () => string;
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
    const { getVersionLabel } = deps;
    this.items = [...DEFAULT_SETTINGS_ITEMS, languageItem(() => this.audioLanguages), ...(deps.extraItems ?? [])]
      .map((item) => (item.id === 'page.Updates' && getVersionLabel ? { ...item, getDisplayValue: getVersionLabel } : item));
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
        if (before.theme !== after.theme || before.reduceMotion !== after.reduceMotion ||
            before.menuSize !== after.menuSize || before.highContrast !== after.highContrast) {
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

  /** Position of the focused category, or of the focused row in the page or list. */
  public getFocusedIndex(): number {
    return this.onCategories ? this.pageIndex : this.cursor;
  }

  /** `menu` while focus is on the categories, or the id of the page it is in. */
  public getView(): string {
    return this.onCategories ? 'menu' : (this.pages[this.pageIndex]?.layout.id ?? 'menu');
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
  private unavailable(item: FluxUISettingItem, settings: VireoPlaySettings): FluxMessageKey | null {
    return item.unavailable?.(settings, this.choiceEnv()) ?? disabledDependency(item.id, settings);
  }

  /** Opens the list of a `choice` row (or a confirmation), focused on the chosen option. */
  private openChoice(itemIndex: number): void {
    const item = this.items[itemIndex];
    const pageIndex = this.pages.findIndex((page) => page.itemIndexes.includes(itemIndex));
    if (pageIndex < 0 || !item || !(item.getChoices || item.confirm)) return;
    this.commitPending();
    this.pageIndex = pageIndex;
    this.onCategories = false;
    this.choiceIndex = itemIndex;
    this.choices = this.currentChoices();
    this.cursor = Math.max(0, this.choices.findIndex((choice) => choice.selected));
    this.renderPane(true);
  }

  public refreshDisplayChoices(): void {
    if (this.isOpenState && this.refreshRows()) this.keepRowVisible();
  }

  /** Back to the page, focused on the row that opened the list. */
  private closeChoice(): void {
    if (this.choiceDirect) {
      this.close();
      return;
    }
    const itemIndex = this.choiceIndex;
    const page = this.pages[this.pageIndex];
    if (itemIndex === null || !page) return;
    this.showPage(this.pageIndex, page.itemIndexes.indexOf(itemIndex));
  }

  private async selectChoice(position: number): Promise<void> {
    const visible = this.choices[position];
    const item = this.choiceIndex === null ? undefined : this.items[this.choiceIndex];
    if (!visible || !item) return;
    this.closeChoice();
    if (item.confirm) {
      if (visible.value === 'confirm') await this.runAction(item);
      return;
    }
    await this.storeChoice(visible);
  }

  /** The options drawn in a row, with the one just chosen marked even before it is stored. */
  private segmentsOf(item: FluxUISettingItem): readonly FluxChoice[] {
    if (!item.segments || !item.getChoices) return [];
    const source = item.segments === 'all' ? item.getChoices : item.segments;
    const options = source(this.config.get(), this.choiceEnv());
    const chosen = this.pending?.item === item ? this.pending.choice.value : null;
    return chosen === null ? options : options.map((option) => ({ ...option, selected: option.value === chosen }));
  }

  /** Moves a selector by `delta`, or to the next option around the end; false at an end. */
  private stepSegment(item: FluxUISettingItem, delta: 1 | -1, around = false): boolean {
    const options = this.segmentsOf(item);
    const at = options.findIndex((option) => option.selected);
    const next = options[around ? (at + 1) % options.length : at + delta];
    if (!next) return false;
    this.pickSegment(item, next);
    return true;
  }

  private pickSegment(item: FluxUISettingItem, choice: FluxChoice): void {
    if (this.pending && this.pending.item !== item) this.commitPending();
    if (this.pendingTimer !== null) clearTimeout(this.pendingTimer);
    this.pending = { item, choice };
    this.pendingTimer = setTimeout(() => this.commitPending(), SELECT_REST_MS);
    this.refreshRows();
  }

  private async storeChoice(choice: FluxChoice): Promise<void> {
    if (choice.run) choice.run();
    else await this.config.update((current) => applyIfChanged(current, choice));
  }

  /** Stores the option a selector is on. */
  private commitPending(): void {
    if (this.pendingTimer !== null) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    const { pending } = this;
    if (!pending) return;
    this.trackWork(this.storeChoice(pending.choice).finally(() => {
      // Kept until the store answers, so the row never shows the earlier option in between.
      if (this.pending === pending) this.pending = null;
      if (this.isOpenState) this.refreshRows();
    }));
  }

  public getItemIndex(id: string): number {
    return this.items.findIndex((item) => item.id === id);
  }

  /** Opens the panel on the list of a `choice` row, for the player's own settings menu. */
  public openChoiceList(id: string): boolean {
    const itemIndex = this.getItemIndex(id);
    if (!this.items[itemIndex]?.getChoices || this.isOpenState) return false;
    this.beginOpen(itemIndex);
    return this.isOpenState;
  }

  /** The row ids of a page in display order, or an empty list for an unknown page. */
  public pageRows(id: string): readonly string[] {
    const page = this.pages.find((entry) => entry.layout.id === id);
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
    const choice = (item?.getPlayerChoices ?? item?.getChoices)?.(this.config.get(), this.choiceEnv())
      .find((entry) => entry.value === value);
    if (!choice) return false;
    await this.storeChoice(choice);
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

  /** An option's text inside a row, where a shorter form can stand in for its full name. */
  private segmentText(value: string, locale: FluxLocale): string {
    const key = `short.${value}`;
    return hasMessage(key) ? formatMessage(locale, key) : this.valueText(value, locale);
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

  /** The name of a menu row in the active language, for the same action offered elsewhere. */
  public itemLabel(id: string): string {
    const item = this.items.find((candidate) => candidate.id === id);
    return item ? itemCopy(this.getLocale(), item).label : '';
  }

  public open(): void {
    this.beginOpen(null);
  }

  private beginOpen(itemIndex: number | null): void {
    if (!this.enabled || this.isOpenState || this.isInputBlocked?.()) {
      return;
    }
    this.clearSkipPrompt();
    this.isOpenState = true;
    this.choiceDirect = itemIndex !== null;
    this.pageIndex = 0;
    this.onCategories = true;
    this.cursor = 0;
    if (itemIndex !== null) this.openChoice(itemIndex);
    this.overlayConfigSub = this.config.onChange(({ previous, current }) => {
      if (previous.ui.locale !== current.ui.locale && this.overlayEl) {
        this.renderPanel(false);
      } else if (this.refreshRows()) {
        // Longer text can move the focused row without a window resize.
        this.keepRowVisible();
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
    this.commitPending();
    this.cancelPageActions();
    this.isOpenState = false;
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
    this.paneEl = null;
    this.helpEl = null;
    this.sampleEl = null;
    this.listEl = null;
    this.trackEl = null;
    this.scrollEl = null;
    this.scrollThumbEl = null;
    this.categoryRows = [];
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

  /** Moves focus into a page by id (for example `Ads`). */
  public openPage(id: string): boolean {
    const index = this.pages.findIndex((page) => page.layout.id === id);
    if (!this.isOpenState || index < 0) return false;
    this.showPage(index, 0);
    return true;
  }

  /** Opens the panel on this row, as if the viewer had walked to it. */
  public openAtRow(id: string): void {
    const itemIndex = this.getItemIndex(id);
    const page = this.pages.findIndex((candidate) => candidate.itemIndexes.includes(itemIndex));
    this.open();
    if (this.isOpenState && page >= 0) this.showPage(page, this.pages[page]?.itemIndexes.indexOf(itemIndex) ?? 0);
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
    // Only moving up and down repeats while a key is held: a held Right must not enter a page and
    // change its first selector, nor a held OK toggle the same row again and again.
    if (options?.repeat && (ACTIVATE_KEYS.has(key) || CLOSE_KEYS.has(key) || key === 'ArrowLeft' || key === 'ArrowRight')) {
      return true;
    }
    if (key === 'Tab' || key === 'ArrowDown' || key === 'ArrowUp') {
      this.moveCursor(key === 'ArrowUp' || (key === 'Tab' && options?.shiftKey) ? -1 : 1, key === 'Tab', !options?.repeat);
      return true;
    }
    if (this.onCategories) {
      if (CLOSE_KEYS.has(key)) this.close();
      else if (ACTIVATE_KEYS.has(key) || key === 'ArrowRight') this.enterPage();
      else return key === 'ArrowLeft';
      return true;
    }
    if (this.choiceIndex !== null) {
      if (CLOSE_KEYS.has(key) || key === 'ArrowLeft') this.closeChoice();
      else if (ACTIVATE_KEYS.has(key)) this.trackWork(this.selectChoice(this.cursor));
      else return key === 'ArrowRight';
      return true;
    }
    if (CLOSE_KEYS.has(key)) {
      this.leavePage();
      return true;
    }
    const itemIndex = this.pages[this.pageIndex]?.itemIndexes[this.cursor];
    const item = itemIndex === undefined ? undefined : this.items[itemIndex];
    const usable = item !== undefined && !this.unavailable(item, this.config.get());
    if (key === 'ArrowLeft') {
      if (this.moveAcross(-1)) return true;
      if (!usable || !item.segments || !this.stepSegment(item, -1)) this.leavePage();
      return true;
    }
    if (key === 'ArrowRight') {
      if (this.moveAcross(1)) return true;
      if (usable && item.segments) this.stepSegment(item, 1);
      else if (usable && (item.kind === 'choice' || item.kind === 'page')) this.trackWork(this.activateRow(itemIndex ?? -1));
      return true;
    }
    if (!ACTIVATE_KEYS.has(key)) return false;
    if (usable && item.segments === 'all') this.stepSegment(item, 1, true);
    else if (itemIndex !== undefined) this.trackWork(this.activateRow(itemIndex));
    return true;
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
    this.commitPending();
    while (this.inflightWork.size > 0) {
      await Promise.all([...this.inflightWork]);
    }
  }

  public async activateRow(index: number): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item || item.kind === 'info' || this.unavailable(item, this.config.get())) {
      return false;
    }
    if (item.kind === 'page') {
      return item.target !== undefined && this.openPage(item.target);
    }
    if (item.segments === 'all') {
      this.stepSegment(item, 1, true);
      await this.settleTrackedWork();
      return true;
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

  /** Runs an action row from outside the panel, with the same feedback; false when it cannot run. */
  public async runActionById(id: string): Promise<boolean> {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!this.enabled || item?.kind !== 'action' || this.unavailable(item, this.config.get())) return false;
    return this.runAction(item);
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
      // Rows drawn from runtime state (the current channel, the queue) are read again after it runs.
      if (this.isOpenState) {
        for (const view of this.rows) {
          const shown = view.itemIndex === null ? undefined : this.items[view.itemIndex];
          if (shown?.kind === 'info') this.loadInfo(view, shown);
        }
        this.refreshRows();
      }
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
    this.ensureFont(this.doc);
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
    this.ensureFont(this.doc);
    const toast = this.doc.createElement('div');
    toast.id = ACTION_TOAST_ID;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    (this.overlayEl ?? this.doc.body).appendChild(toast);
    this.actionToastEl = toast;
    this.actionToastTimer = setTimeout(() => this.clearActionToast(), durationMs);
  }

  /** Names the video that follows, with its thumbnail. It takes no focus and no input. */
  public showUpNext(video: { readonly videoId: string; readonly title?: string }): void {
    if (!this.enabled || !this.doc?.body) return;
    this.clearUpNext();
    this.ensureStyles(this.doc);
    this.ensureFont(this.doc);
    const card = this.doc.createElement('div');
    card.id = UP_NEXT_ID;
    card.setAttribute('role', 'status');
    const thumb = this.doc.createElement('img');
    thumb.alt = '';
    thumb.src = `https://i.ytimg.com/vi/${encodeURIComponent(video.videoId)}/mqdefault.jpg`;
    // Without its picture the card is still text.
    thumb.addEventListener('error', () => thumb.remove(), { once: true });
    const copy = this.doc.createElement('div');
    const heading = this.doc.createElement('small');
    heading.textContent = this.text('queue.upNext');
    copy.append(heading);
    if (video.title) {
      const title = this.doc.createElement('b');
      title.textContent = video.title;
      copy.append(title);
    }
    card.append(thumb, copy);
    this.doc.body.appendChild(card);
    this.upNextEl = card;
    this.upNextTimer = setTimeout(() => this.clearUpNext(), UP_NEXT_MAX_MS);
  }

  public clearUpNext(): void {
    if (this.upNextTimer !== null) clearTimeout(this.upNextTimer);
    this.upNextTimer = null;
    this.upNextEl?.remove();
    this.upNextEl = null;
  }

  public clearActionToast(): void {
    if (this.actionToastTimer !== null) {
      clearTimeout(this.actionToastTimer);
      this.actionToastTimer = null;
    }
    this.actionToastEl?.remove();
    this.actionToastEl = null;
  }

  private moveCursor(delta: 1 | -1, wrap: boolean, glide = false): void {
    const length = this.onCategories ? CATEGORIES.length : this.rows.length || this.viewLength();
    if (length === 0) return;
    const from = this.getFocusedIndex();
    const next = wrap ? (from + delta + length) % length : this.nextLine(from, delta, length);
    if (next === from) {
      const row = this.focusedRow();
      if (row && this.doc?.activeElement !== row) row.focus({ preventScroll: true });
      return;
    }
    if (this.onCategories) {
      this.showCategory(next);
      return;
    }
    this.commitPending();
    this.cursor = next;
    if (wrap) this.syncColumn();
    this.focusCursor(glide);
  }

  /** The lines of the page on screen; none for the categories or an open list, which have one column. */
  private currentLines(): readonly (readonly number[])[] {
    return this.onCategories || this.choiceIndex !== null ? [] : this.pages[this.pageIndex]?.lines ?? [];
  }

  /** The position one line up or down, on the same side where that line has two cards. */
  private nextLine(from: number, delta: 1 | -1, length: number): number {
    const lines = this.currentLines();
    if (lines.length === 0) return Math.max(0, Math.min(length - 1, from + delta));
    const line = lines[lines.findIndex((entry) => entry.includes(from)) + delta];
    return line ? line[Math.min(this.column, line.length - 1)] ?? from : from;
  }

  /** Remembers the side of the focused card; a full-width card has none and keeps the last one. */
  private syncColumn(): void {
    const line = this.currentLines().find((entry) => entry.includes(this.cursor));
    if (line && line.length > 1) this.column = line.indexOf(this.cursor);
  }

  /** Moves to the card beside the focused one; false when there is none on that side. */
  private moveAcross(delta: 1 | -1): boolean {
    const line = this.currentLines().find((entry) => entry.includes(this.cursor));
    const next = line?.[line.indexOf(this.cursor) + delta];
    if (next === undefined) return false;
    this.commitPending();
    this.cursor = next;
    this.syncColumn();
    this.focusCursor(true);
    return true;
  }

  /** Rows in the page or list, also without a document. */
  private viewLength(): number {
    return this.choiceIndex !== null ? this.choices.length : this.pages[this.pageIndex]?.itemIndexes.length ?? 0;
  }

  private focusedRow(): HTMLButtonElement | undefined {
    return this.onCategories ? this.categoryRows[this.pageIndex] : this.rows[this.cursor]?.row;
  }

  private focusCursor(glide = false): void {
    const row = this.focusedRow();
    if (!row) return;
    row.focus({ preventScroll: true });
    this.keepRowVisible(glide);
    this.syncHelp();
    this.announceFocused();
  }

  /** The line under the page: what the focused row does, or why it cannot be used now. */
  private syncHelp(): void {
    if (!this.helpEl) return;
    const locale = this.getLocale();
    const page = this.pages[this.pageIndex];
    const view = this.rows[this.cursor];
    const open = this.choiceIndex === null ? undefined : this.items[this.choiceIndex];
    const item = open ?? (view?.itemIndex == null ? undefined : this.items[view.itemIndex]);
    let text = '';
    if (this.onCategories) {
      const key = `help.${page?.layout.id}`;
      if (hasMessage(key)) text = formatMessage(locale, key);
    } else if (item) {
      const reason = open ? null : this.unavailable(item, this.config.get());
      text = reason ? formatMessage(locale, reason) : itemCopy(locale, item).description;
      // The main card already carries its description.
      if (item.id === MAIN_CARD && !reason) text = '';
      if (!open && !reason && typeof item.segments === 'function') text += `. ${formatMessage(locale, 'help.fullList')}`;
    }
    setText(this.helpEl, text);
  }

  /**
   * Cobalt gives TalkBack no view of the page (27.lts `CobaltA11yHelper` exposes nine empty d-pad
   * cells), so the TV page speaks for itself when `h5vcc.accessibility.textToSpeech` reports the
   * system screen reader on. FluxUI does the same for the focused row: its label, then its state.
   * Nothing is spoken when the screen reader is off or the engine has no speech synthesis.
   */
  private announceFocused(): void {
    const view = this.onCategories ? undefined : this.rows[this.cursor];
    const row = this.focusedRow();
    const synth = this.speech();
    const Utterance = (this.doc?.defaultView as SpeechWindow | null | undefined)?.SpeechSynthesisUtterance;
    if (!row || !synth || typeof Utterance !== 'function') return;
    const locale = this.getLocale();
    const checked = view ? row.getAttribute(view.choice === undefined ? 'aria-checked' : 'aria-selected') : null;
    const state = view?.spoken ||
      (checked === null ? '' : formatMessage(locale, checked === 'true' ? 'status.on' : 'status.off'));
    const text = [row.getAttribute('aria-label'), state].filter(Boolean).join('. ');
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
  private keepRowVisible(glide = false): void {
    const row = this.rows[this.cursor]?.row;
    const list = this.listEl;
    const track = this.trackEl;
    if (!row || !list || !track) return;
    const view = list.clientHeight;
    const content = track.offsetHeight;
    if (!Number.isFinite(view) || !Number.isFinite(content) || view <= 0) return;
    let next = 0;
    if (content > view) {
      // A section header above the row comes into view with it.
      const before = row.dataset?.['side'] === 'end' ? row.previousElementSibling : row;
      const header = before?.previousElementSibling as HTMLElement | null | undefined;
      const top = header?.classList?.contains('vf-section') ? header.offsetTop : row.offsetTop;
      const height = row.offsetTop + row.offsetHeight - top;
      if (!Number.isFinite(top) || !Number.isFinite(height)) return;
      next = listScrollOffset(this.scrollOffset, top, height, view, content, Math.round(row.offsetHeight / 4));
    }
    this.scrollList(list, track, next, view, content, glide);
  }

  /** A pointer's wheel moves the list and leaves focus where it is. */
  private scrollBy(delta: number): void {
    const { listEl: list, trackEl: track } = this;
    if (!list || !track) return;
    const view = list.clientHeight;
    const content = track.offsetHeight;
    if (!(content > view)) return;
    const next = Math.round(Math.max(0, Math.min(content - view, this.scrollOffset + delta)));
    this.scrollList(list, track, next, view, content, false);
  }

  private scrollList(
    list: HTMLElement, track: HTMLElement, next: number, view: number, content: number, glide: boolean,
  ): void {
    // Focus may still scroll a clipped container on some engines; the track transform is the only scroll.
    if (list.scrollTop !== 0) list.scrollTop = 0;
    // Set before the transform so this move, and the focus of its row, take or drop the transition.
    setAttr(list, 'data-glide', String(glide));
    if (next !== this.scrollOffset) {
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

  /** Shows a category's page while focus stays on the categories. */
  private showCategory(index: number): void {
    this.showView(index, 0, true);
  }

  /** Shows a page with focus on its row at `cursor`. */
  private showPage(index: number, cursor: number): void {
    this.showView(index, cursor, false);
  }

  private showView(index: number, cursor: number, onCategories: boolean): void {
    const animate = !onCategories && this.pages[index]?.layout !== this.pages[this.pageIndex]?.layout;
    if (this.pageIndex !== index) this.cancelPageActions();
    this.commitPending();
    this.choiceIndex = null;
    this.choices = [];
    this.choiceDirect = false;
    if (this.pages[index]?.layout.id === 'Audio') {
      this.audioLanguages = [...new Set([...AUDIO_LANGUAGES, ...(this.getAudioLanguages?.() ?? []),
        this.config.get().smartSpeed.audioLanguage])];
    }
    this.pageIndex = index;
    this.cursor = Math.max(0, cursor);
    this.onCategories = onCategories;
    this.column = 0;
    this.syncColumn();
    this.renderPane(animate);
  }

  /** From the categories into the page already on screen: only focus moves. */
  private enterPage(): void {
    this.onCategories = false;
    this.cursor = 0;
    this.column = 0;
    this.syncCategories();
    this.focusCursor();
  }

  /** One level back: to the row that opened the page, or to the categories. */
  private leavePage(): void {
    const page = this.pages[this.pageIndex];
    if (page && page.categoryIndex !== this.pageIndex) {
      const link = this.getItemIndex(`page.${page.layout.id}`);
      this.showPage(page.categoryIndex, this.pages[page.categoryIndex]?.itemIndexes.indexOf(link) ?? 0);
      return;
    }
    this.commitPending();
    this.cancelPageActions();
    this.onCategories = true;
    this.syncCategories();
    this.focusCursor();
  }

  private syncCategories(): void {
    const current = this.pages[this.pageIndex]?.categoryIndex;
    this.categoryRows.forEach((row, index) => setAttr(row, 'aria-selected', String(index === current)));
  }

  private syncSurfaceAttributes(): void {
    if (!this.doc) return;
    this.ensureStyles(this.doc);
    const root = this.doc.documentElement as HTMLElement | undefined;
    if (!root || typeof root.setAttribute !== 'function') return;
    const uiSettings = this.config.get().ui;
    setAttr(root, 'data-vireoplay-theme', uiSettings.theme);
    setAttr(root, 'data-vireoplay-reduce-motion', String(uiSettings.reduceMotion));
    // The initial look carries neither attribute.
    for (const [name, value] of [
      ['data-vireoplay-size', uiSettings.menuSize === 'normal' ? null : uiSettings.menuSize],
      ['data-vireoplay-contrast', uiSettings.highContrast ? 'high' : null],
    ] as const) {
      if (value !== null) setAttr(root, name, value);
      else if (root.getAttribute(name) !== null) root.removeAttribute(name);
    }
    this.keepRowVisible();
  }

  private clearSurfaceAttributes(): void {
    const root = this.doc?.documentElement as HTMLElement | undefined;
    if (!root || typeof root.removeAttribute !== 'function') return;
    root.removeAttribute('data-vireoplay-theme');
    root.removeAttribute('data-vireoplay-reduce-motion');
    root.removeAttribute('data-vireoplay-size');
    root.removeAttribute('data-vireoplay-contrast');
    root.removeAttribute(ICONS_READY);
  }

  private span(doc: Document, className: string, text = ''): HTMLElement {
    const el = doc.createElement('span');
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  private icon(doc: Document, icon: FluxIcon, extraClass: string): HTMLElement {
    const el = this.span(doc, `vf-icon ${extraClass}`);
    el.dataset['icon'] = icon;
    el.textContent = FLUX_ICONS[icon];
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  private mountOverlay(doc: Document): void {
    if (!doc.body || this.overlayEl) {
      return;
    }
    this.ensureStyles(doc);
    this.ensureFont(doc);
    const overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    // Both supported locales read left to right even when the host page uses RTL.
    overlay.dir = 'ltr';

    this.panelController = new AbortController();
    const keyTarget: EventTarget = doc.defaultView ?? overlay;
    const align = (): void => this.keepRowVisible();
    // Font loading can change the track height without resizing the window.
    const Observer = doc.defaultView?.ResizeObserver;
    if (Observer) this.listObserver = new Observer(align);
    else doc.defaultView?.addEventListener?.('resize', align, { signal: this.panelController.signal });

    const signal = this.panelController.signal;
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) event.preventDefault();
    }, { signal });
    overlay.addEventListener('mousemove', (event) => this.followPointer(event), { signal });
    overlay.addEventListener('wheel', (event) => {
      // The TV client underneath must not scroll.
      event.preventDefault();
      event.stopPropagation();
      const line = Number.parseFloat(doc.defaultView?.getComputedStyle(overlay).fontSize ?? '') || 16;
      this.scrollBy(event.deltaY * (event.deltaMode === 1 ? line : event.deltaMode === 2 ? line * 10 : 1));
    }, { passive: false, signal });
    keyTarget.addEventListener('focusin', (event) => {
      if (!overlay.contains(event.target as Node)) this.focusCursor();
    }, { capture: true, signal });
    doc.body.appendChild(overlay);
    this.overlayEl = overlay;
    this.renderPanel(true);
  }

  /** Builds the panel: the categories, unless a list opened by the player stands alone, and the page. */
  private renderPanel(entering: boolean): void {
    const { doc, overlayEl: overlay } = this;
    if (!doc || !overlay) return;
    this.listObserver?.disconnect();
    this.panelEl?.remove();
    this.sampleEl?.remove();
    this.sampleEl = null;
    this.paneEl = null;
    this.categoryRows = [];
    const locale = this.getLocale();
    setAttr(overlay, 'lang', locale);
    setAttr(overlay, 'aria-label', formatMessage(locale, 'panel.label'));
    const panel = doc.createElement('div');
    panel.className = `vf-panel${this.choiceDirect ? ' vf-alone' : ''}${entering ? ' vf-enter' : ''}`;
    if (!this.choiceDirect) panel.appendChild(this.buildCategories(doc, locale));
    overlay.appendChild(panel);
    this.panelEl = panel;
    this.renderPane(false);
  }

  /**
   * A pointer over a row of the page focuses it, as the remote does. The categories only light up,
   * so crossing them on the way to a row does not change the page. The engine also reports a move
   * when the list slides under a still pointer; that one is ignored.
   */
  private followPointer(event: MouseEvent): void {
    const { clientX: x, clientY: y } = event;
    const last = this.pointer;
    this.pointer = [x, y];
    if (!last || (x === last[0] && y === last[1])) return;
    const row = (event.target as Element | null)?.closest?.<HTMLElement>('.vireoplay-setting-row');
    if (row && row !== this.focusedRow()) row.focus({ preventScroll: true });
  }

  private buildCategories(doc: Document, locale: FluxLocale): HTMLElement {
    const nav = doc.createElement('div');
    nav.className = 'vf-nav';
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-orientation', 'vertical');
    const brand = this.span(doc, 'vf-brand');
    const mark = this.span(doc, 'vf-mark');
    mark.setAttribute('aria-hidden', 'true');
    brand.appendChild(mark);
    brand.appendChild(this.span(doc, 'vf-brand-name', formatMessage(locale, 'panel.title')));
    nav.appendChild(brand);
    this.categoryRows = CATEGORIES.map(({ id, icon }, index) => {
      const row = this.createRow(doc, 'vf-nav-row', () => {
        if (!this.onCategories || this.pageIndex !== index) this.showCategory(index);
      });
      row.dataset['page'] = id;
      row.setAttribute('role', 'tab');
      const label = formatMessage(locale, `page.${id}` as FluxMessageKey);
      row.setAttribute('aria-label', `${label}. ${formatMessage(locale, `help.${id}` as FluxMessageKey)}`);
      const chip = this.span(doc, 'vf-icon-chip');
      chip.appendChild(this.icon(doc, icon, 'vf-nav-icon'));
      row.appendChild(chip);
      row.appendChild(this.span(doc, 'vf-nav-label', label));
      row.addEventListener('click', () => {
        // A synthesized click need not be preceded by focus.
        if (this.pageIndex !== index) this.showCategory(index);
        this.enterPage();
      });
      nav.appendChild(row);
      return row;
    });
    return nav;
  }

  /** Builds the page or the open list; the previous one is replaced and the categories stay. */
  private renderPane(animate: boolean): void {
    const { doc, panelEl: panel } = this;
    const page = this.pages[this.pageIndex];
    if (!doc || !panel || !page) return;
    this.listObserver?.disconnect();
    this.paneEl?.remove();
    const locale = this.getLocale();
    const choiceItem = this.choiceIndex === null ? undefined : this.items[this.choiceIndex];
    const { layout } = page;
    const pane = doc.createElement('div');
    pane.className = animate ? 'vf-pane vf-enter' : 'vf-pane';
    pane.dataset['page'] = CATEGORIES[page.categoryIndex]?.id;
    pane.dataset['view'] = choiceItem ? 'choice' : layout.id;

    const header = doc.createElement('div');
    header.className = 'vf-header';
    const link = this.items[this.getItemIndex(`page.${layout.id}`)];
    const titled = choiceItem ?? (layout.parent ? link : undefined);
    if (titled) {
      header.appendChild(this.icon(doc, 'arrow_back', 'vf-back'));
      // For a pointer: the title goes back one level, like Back.
      header.className += ' vf-return';
      header.addEventListener('click', () => this.routeKey('Escape'));
    }
    header.appendChild(this.span(doc, 'vf-title', titled
      ? localizeItemText(locale, titled.id, titled).label : formatMessage(locale, `page.${layout.id}` as FluxMessageKey)));
    if (!titled && !layout.parent) header.appendChild(this.span(doc, 'vf-module', layout.brand));
    pane.appendChild(header);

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
    if (!choiceItem) track.className = 'vf-track vf-cards';
    pane.appendChild(list);
    this.listEl = list;
    this.trackEl = track;
    this.scrollEl = scroll;
    this.scrollThumbEl = thumb;
    this.scrollOffset = 0;

    this.rows = choiceItem
      ? this.choices.map((choice, position) =>
        this.buildChoiceRow(doc, track, locale, choice, choiceItem, groupPosition(position, this.choices.length)))
      : page.itemIndexes.map((itemIndex, position) => {
        const title = page.groups.get(position);
        if (title) {
          const heading = this.span(doc, 'vf-section', formatMessage(locale, title));
          heading.setAttribute('role', 'heading');
          heading.setAttribute('aria-level', '2');
          track.appendChild(heading);
        }
        const line = page.lines.find((entry) => entry.includes(position));
        const side = !line || line.length < 2 ? 'full' : line[0] === position ? 'start' : 'end';
        return this.buildItemRow(doc, track, locale, itemIndex, side, title === null && position > 0);
      });

    const help = doc.createElement('div');
    help.className = 'vf-help';
    pane.appendChild(help);
    this.helpEl = help;

    panel.appendChild(pane);
    this.paneEl = pane;
    this.syncSample(doc);
    this.listObserver?.observe(list);
    this.listObserver?.observe(track);
    this.syncCategories();
    this.refreshRows(false);
    this.focusCursor();
  }

  /** The caption sample beside the panel, while a page with caption settings is shown. */
  private syncSample(doc: Document): void {
    const shows = !this.choiceDirect && ['Audio', 'CaptionStyle'].includes(this.pages[this.pageIndex]?.layout.id ?? '');
    if (!shows) {
      this.sampleEl?.remove();
      this.sampleEl = null;
    } else if (!this.sampleEl) {
      const sample = doc.createElement('div');
      sample.className = 'vf-sample';
      sample.setAttribute('aria-hidden', 'true');
      sample.appendChild(this.span(doc, 'vf-sample-text', this.text('captions.sample')));
      this.overlayEl?.appendChild(sample);
      this.sampleEl = sample;
    }
  }

  /** Draws the sample with the caption settings, the option not stored yet included. */
  private refreshSample(settings: VireoPlaySettings): void {
    const text = this.sampleEl?.children[0] as HTMLElement | undefined;
    if (!text) return;
    const { captions } = this.pending ? this.pending.choice.apply(settings) : settings;
    text.style.color = captions.textColor;
    text.style.backgroundColor = captions.backgroundColor;
    text.style.textShadow = edgeStyleToCss(captions.edgeStyle);
    text.style.fontSize = `${captions.fontSizePercent}%`;
  }

  /** A focusable row; `onFocus` runs when focus arrives by itself (a pointer, the page). */
  private createRow(doc: Document, className: string, onFocus: () => void): HTMLButtonElement {
    const row = doc.createElement('button');
    row.type = 'button';
    row.tabIndex = -1;
    row.className = className;
    row.addEventListener('focus', () => {
      if (this.focusedRow() !== row) onFocus();
    });
    return row;
  }

  private createListRow(doc: Document): HTMLButtonElement {
    const row = this.createRow(doc, 'vireoplay-setting-row', () => {
      const position = this.rows.findIndex((view) => view.row === row);
      if (position < 0) return;
      this.commitPending();
      this.onCategories = false;
      this.cursor = position;
      this.syncColumn();
      this.syncCategories();
      this.keepRowVisible();
      this.syncHelp();
      this.announceFocused();
    });
    return row;
  }

  private buildItemRow(
    doc: Document,
    list: HTMLElement,
    locale: FluxLocale,
    itemIndex: number,
    side: CardSide,
    spaced: boolean,
  ): RowView {
    const item = this.items[itemIndex] as FluxUISettingItem;
    // An action that switches something for the current channel is drawn and announced as a switch.
    const kind = item.kind === 'action' && item.getSwitch ? 'switch' : (item.kind ?? 'switch');
    const main = item.id === MAIN_CARD;
    const row = this.createListRow(doc);
    row.dataset['side'] = side;
    if (spaced) row.className += ' vf-spaced';
    if (main) row.className += ' vf-main';
    if (item.wide) row.className += ' vf-wide';
    row.dataset['id'] = item.id;
    row.dataset['kind'] = kind;
    row.setAttribute('role', kind === 'switch' ? 'switch' : kind === 'info' ? 'note' : item.segments ? 'slider' : 'button');
    if ((kind === 'choice' && item.segments !== 'all') || item.confirm) row.setAttribute('aria-haspopup', 'listbox');
    const icon = ROW_ICONS[item.id];
    if (icon) {
      const chip = this.span(doc, 'vf-icon-chip');
      chip.appendChild(this.icon(doc, icon, 'vf-row-icon'));
      row.appendChild(chip);
    }
    const textBox = this.span(doc, 'vf-row-text');
    const label = this.span(doc, 'vf-row-label', itemCopy(locale, item).label);
    textBox.appendChild(label);
    const detail = kind === 'info' ? this.span(doc, 'vf-row-desc') : null;
    if (detail) textBox.appendChild(detail);
    if (main) textBox.appendChild(this.span(doc, 'vf-row-desc', itemCopy(locale, item).description));
    row.appendChild(textBox);

    // A card that shares its line names its state or value under its label.
    const compact = side !== 'full';
    let value: HTMLElement | null = null;
    let state: HTMLElement | null = null;
    let segmentBox: HTMLElement | null = null;
    if (compact && (kind === 'switch' || item.getDisplayValue)) {
      const below = this.span(doc, 'vf-row-state');
      below.setAttribute('aria-hidden', 'true');
      textBox.appendChild(below);
      if (kind === 'switch') state = below;
      else value = below;
    } else if (kind !== 'info' && !compact) {
      const control = this.span(doc, item.segments ? 'vf-control vf-segments' : 'vf-control');
      control.setAttribute('aria-hidden', 'true');
      if (item.segments) {
        segmentBox = control;
      } else if (kind === 'switch') {
        // TV Material 3 switch: the selected handle carries a check icon.
        const track = this.span(doc, 'vf-switch');
        const knob = this.span(doc, 'vf-knob');
        knob.appendChild(this.icon(doc, 'check', 'vf-knob-icon'));
        track.appendChild(knob);
        control.appendChild(track);
      } else {
        if (item.getDisplayValue) {
          value = this.span(doc, 'vf-value');
          control.appendChild(value);
        }
        control.appendChild(this.icon(doc, 'chevron_right', 'vf-chevron'));
      }
      row.appendChild(control);
    }
    const view: RowView = { row, label, itemIndex, value, state, detail, segments: [], segmentBox };
    row.addEventListener('click', (event) => {
      if (row.isConnected === false) return;
      if (this.doc?.activeElement !== row) row.focus({ preventScroll: true });
      const touched = view.segments.find(({ el }) => el === event?.target);
      const option = touched && !this.unavailable(item, this.config.get())
        ? this.segmentsOf(item).find((choice) => choice.value === touched.value) : undefined;
      if (option) this.pickSegment(item, option);
      else this.trackWork(this.activateRow(itemIndex));
    });
    list.appendChild(row);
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
      if (this.rows[this.cursor] === view) this.keepRowVisible();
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

  /** One option of an open list, led by a radio button. A confirmation lists Cancel and Confirm only. */
  private buildChoiceRow(
    doc: Document,
    list: HTMLElement,
    locale: FluxLocale,
    choice: FluxChoice,
    item: FluxUISettingItem,
    place: RowPlace,
  ): RowView {
    const row = this.createListRow(doc);
    row.dataset['place'] = place;
    row.className += ' vf-choice-row';
    row.dataset['value'] = choice.value;
    row.setAttribute('role', 'option');
    const label = this.valueText(choice.value, locale);
    if (!item.confirm) {
      const mark = this.span(doc, 'vf-radio');
      mark.setAttribute('aria-hidden', 'true');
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
    return { row, itemIndex: null, value: null, detail: null, segments: [], segmentBox: null, choice: choice.value };
  }

  /** Draws a selector's options, rebuilding them only when the set changes. */
  private refreshSegments(doc: Document, view: RowView, item: FluxUISettingItem, locale: FluxLocale): boolean {
    const options = this.segmentsOf(item);
    const box = view.segmentBox;
    if (!box) return false;
    const changed = options.length !== view.segments.length ||
      options.some((option, index) => option.value !== view.segments[index]?.value);
    if (changed) {
      for (const { el } of view.segments) el.remove();
      view.segments = options.map(({ value }) => {
        const el = this.span(doc, 'vf-segment', this.segmentText(value, locale));
        box.appendChild(el);
        return { value, el };
      });
    }
    const at = options.findIndex((option) => option.selected);
    view.segments.forEach(({ el }, index) => setAttr(el, 'data-on', String(index === at)));
    const chosen = options[at];
    view.spoken = chosen ? this.valueText(chosen.value, locale) : '';
    setAttr(view.row, 'aria-valuemin', '0');
    setAttr(view.row, 'aria-valuemax', String(options.length - 1));
    setAttr(view.row, 'aria-valuenow', String(Math.max(0, at)));
    setAttr(view.row, 'aria-valuetext', view.spoken);
    return changed;
  }

  /** Updates rows in place and reports whether their height may have changed. */
  private refreshRows(announce = true): boolean {
    const { doc } = this;
    if (!doc || !this.paneEl) return false;
    let resized = false;
    const settings = this.config.get();
    const locale = this.getLocale();
    const env = this.choiceEnv();
    const chosen = this.choiceIndex === null ? undefined : this.currentChoices().find((choice) => choice.selected)?.value;
    for (const view of this.rows) {
      if (view.choice !== undefined) {
        const on = view.choice === chosen;
        setAttr(view.row, 'data-state', on ? 'on' : 'off');
        setAttr(view.row, 'aria-selected', String(on));
        continue;
      }
      const item = view.itemIndex === null ? undefined : this.items[view.itemIndex];
      if (!item) continue;
      const copy = itemCopy(locale, item);
      if (view.label) setText(view.label, copy.label);
      const reason = this.unavailable(item, settings);
      const text = reason ? formatMessage(locale, reason) : (view.info ?? copy.description);
      setAttr(view.row, 'aria-disabled', String(reason !== null));
      setAttr(view.row, 'aria-label', `${copy.label}. ${text}`);
      if (view.detail && setText(view.detail, view.info ?? '')) resized = true;
      const on = item.getValue(settings);
      setAttr(view.row, 'data-state', on ? 'on' : 'off');
      if (item.segments) {
        if (this.refreshSegments(doc, view, item, locale)) resized = true;
      } else if (view.value && item.getDisplayValue) {
        view.spoken = this.valueText(item.getDisplayValue(settings, env), locale);
        setText(view.value, view.spoken);
      } else if (view.row.dataset['kind'] === 'switch') {
        setAttr(view.row, 'aria-checked', String(on));
        const hides = HIDING_ROWS.has(item.id);
        const state = formatMessage(locale, on ? (hides ? 'status.hidden' : 'status.on') : (hides ? 'status.shown' : 'status.off'));
        if (hides) view.spoken = state;
        if (view.state) setText(view.state, state);
      }
    }
    this.refreshSample(settings);
    this.syncHelp();
    if (announce) this.announceFocused();
    return resized;
  }

  public showSkipPrompt(label: string, onSelect: () => void, durationMs = 6000): void {
    if (!this.enabled || !this.doc?.body || this.isOpenState || this.isInputBlocked?.()) {
      return;
    }
    this.clearSkipPrompt();
    this.ensureStyles(this.doc);
    this.ensureFont(this.doc);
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
    this.ensureFont(this.doc);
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

  /**
   * Adds the bundled fonts the first time a surface shows text. The page's `font-src` refuses `data:`
   * URLs, so they go in as bytes; until it is ready, and without it, text uses the system font.
   */
  private ensureFont(doc: Document): void {
    const Face = (doc.defaultView as (Window & { FontFace?: typeof FontFace }) | null | undefined)?.FontFace;
    if (this.fonts.length > 0 || !Face || !doc.fonts) return;
    const add = (family: string, woff2: string, weight: string): FontFace => {
      const face = new Face(family, Uint8Array.from(atob(woff2), (char) => char.charCodeAt(0)), { weight });
      doc.fonts.add(face);
      return face;
    };
    const icons = add(ICON_FAMILY, FLUX_ICON_FONT_WOFF2, '400');
    this.fonts = [add(FONT_FAMILY, FLUX_FONT_WOFF2, '400 600'), icons];
    // The icons' characters mean nothing in another font, so they stay hidden without this one.
    icons.load().then(() => {
      if (this.fonts.includes(icons)) doc.documentElement.setAttribute(ICONS_READY, '');
    }, () => undefined);
  }

  private unmountDom(): void {
    for (const face of this.fonts) this.doc?.fonts?.delete(face);
    this.fonts = [];
    this.clearSkipPrompt();
    this.clearActionToast();
    this.clearUpNext();
    this.clearClockTimer();
    this.clockEl?.remove();
    this.clockEl = null;
    this.hudEl?.remove();
    this.hudEl = null;
    this.sheet?.remove();
    this.sheet = null;
  }
}

/** The part of its line a card takes. */
type CardSide = 'full' | 'start' | 'end';

/**
 * Lays a section's rows out in lines. Selectors and information take a whole line; the others pair
 * up in order, and one left without a pair takes the line.
 */
function cardLines(rows: readonly { readonly position: number; readonly item: FluxUISettingItem | undefined }[]): number[][] {
  const lines: number[][] = [];
  let open: number[] | null = null;
  for (const { position, item } of rows) {
    const whole = !item || item.segments !== undefined || item.kind === 'info' || item.id === MAIN_CARD;
    if (open && !whole) {
      open.push(position);
      open = null;
    } else {
      const line = [position];
      lines.push(line);
      open = whole ? null : line;
    }
  }
  return lines;
}

/** Where an option sits in its list, for its corners. */
type RowPlace = 'first' | 'middle' | 'last' | 'only';

function groupPosition(position: number, length: number): RowPlace {
  if (length === 1) return 'only';
  return position === 0 ? 'first' : position === length - 1 ? 'last' : 'middle';
}

/** Resolves the layout's row ids. Rows a page does not list follow its listed rows. */
function buildPages(items: readonly FluxUISettingItem[]): FluxUIPage[] {
  const indexById = new Map(items.map((item, index) => [item.id, index] as const));
  const listed = new Set(MENU_ROW_IDS);
  return LAYOUTS.map((layout, position): FluxUIPage => {
    const itemIndexes: number[] = [];
    const groups = new Map<number, FluxMessageKey | null>();
    for (const section of layout.sections) {
      const rows = section.rows.flatMap((id) => indexById.get(id) ?? []);
      if (rows.length > 0) groups.set(itemIndexes.length, section.title);
      itemIndexes.push(...rows);
    }
    itemIndexes.push(...items.flatMap((item, index) => (item.page === layout.id && !listed.has(item.id) ? [index] : [])));
    const categoryIndex = layout.parent ? CATEGORIES.findIndex(({ id }) => id === layout.parent) : position;
    const starts = [...groups.keys()];
    const rows = itemIndexes.map((index, at) => ({ position: at, item: items[index] }));
    const lines = starts.flatMap((start, at) => cardLines(rows.slice(start, starts[at + 1])));
    return { layout, categoryIndex, itemIndexes, groups, lines };
  });
}

/**
 * An SVG as a CSS `url("data:…")`. Only the characters that would end the CSS string or change
 * the URL (`%`, `#`, `"`, `<`, `>`) are escaped; percent-encoding every space and quote, as
 * `encodeURIComponent` does, made the icon CSS about a third larger.
 */
function svgUrl(svg: string): string {
  return `url("data:image/svg+xml,${svg.replace(/[%#"<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}")`;
}

function brandMask(): string {
  return svgUrl(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='${FLUX_EMBLEM_RING}'/><path d='${FLUX_EMBLEM_V}'/></svg>`,
  );
}

const O = `#${OVERLAY_ID}`;
const HIGH = 'html[data-vireoplay-contrast="high"]';
const BASE = 'max(14px,min(calc(100vw / 60),calc(100vh / 33.75)))';
/** Text sizes over the base; at the largest the six categories still fit the panel. */
const SIZE_SCALE: Readonly<Record<Exclude<MenuSize, 'normal'>, number>> = { large: 1.12, larger: 1.25 };
const LARGE = 'html[data-vireoplay-size]';

const SURFACE = FLUX_SURFACES;
/** A spatial spring as an easing and its duration, for transforms only. */
const FAST_SPRING = `${FLUX_SPRINGS.fastSpatial.ms}ms var(--vf-spring)`;

/**
 * Only VireoPlayTV elements are styled; AMOLED only changes VireoPlayTV surface colors. Sizes derive
 * from one viewport-relative base: 1em is 16dp of the 960 x 540 dp Android TV layout (32px at
 * 1920 x 1080, 64px at 3840 x 2160), so 720p, 1080p and 4K keep the same proportions. Surfaces sit
 * inside the 5% overscan margins of the Android TV layout guide (48dp sides, 27dp top and bottom).
 * Text is Google Sans Flex in its rounded cut over the system typeface, and switches and radio
 * buttons keep the androidx tv-material token sizes. Icons are Material Symbols Rounded, outlined,
 * and filled where the setting is on. Settings are Material 3 cards: two on a line where they fit,
 * tonal in the category's color while on, inverted and slightly larger with focus. Colors and
 * springs come from flux-tokens.ts; springs only move transforms.
 */
export const FLUX_UI_CSS = [
  `:root{--vf-base:${BASE};--vf-font:"${FONT_FAMILY}",Roboto,"Noto Sans",sans-serif;--vf-panel:${SURFACE.surface};--vf-nav:${SURFACE.surfaceContainerLowest};--vf-row:${SURFACE.surfaceContainer};--vf-raised:${SURFACE.surfaceContainerHighest};--vf-track:${SURFACE.surfaceContainerHighest};--vf-outline:${SURFACE.outline};--vf-text:${SURFACE.onSurface};--vf-muted:${SURFACE.onSurfaceVariant};--vf-focus-bg:${SURFACE.inverseSurface};--vf-focus-text:${SURFACE.surface};--vf-focus-muted:#40484b;--vf-focus-raised:#c5cccf;--vf-accent:${FLUX_CATEGORY_COLORS.Ads.primary};--vf-on-accent:${FLUX_CATEGORY_COLORS.Ads.onPrimary};--vf-ease:cubic-bezier(.2,0,0,1);--vf-spring:${FLUX_SPRINGS.fastSpatial.easing};--vf-safe-x:5vw;--vf-safe-y:5vh}`,
  // AMOLED: pure black VireoPlayTV surfaces only. TV client surfaces are never painted: the engine
  // shows video on a punch-through surface behind the page, so an opaque client layer hides it.
  `html[data-vireoplay-theme="amoled"]{--vf-panel:#000;--vf-nav:${SURFACE.surfaceContainerLowest};--vf-row:${SURFACE.surfaceContainerLow};--vf-raised:${SURFACE.surfaceContainerHigh};--vf-track:${SURFACE.surfaceContainerHigh}}`,
  ...Object.entries(SIZE_SCALE).map(([size, scale]) => `html[data-vireoplay-size="${size}"]{--vf-base:calc(${BASE}*${scale})}`),
  `${HIGH}{--vf-text:#fff;--vf-muted:#f0f5f6;--vf-outline:#fff;--vf-focus-bg:#fff;--vf-focus-muted:#152022}`,
  // CSS containment keeps layout and paint of VireoPlayTV surfaces from invalidating the TV page.
  // Per Cobalt's clients performance guide (cobalt/doc/clients_performance_guide.md, 27.lts.22): no
  // overflow clipping under rounded corners (the categories round their own), no opacity animation
  // of a subtree (it needs an offscreen surface), no shadows.
  `${O}{position:fixed;inset:0;z-index:2147483647;font-family:var(--vf-font);font-size:var(--vf-base);color:var(--vf-text);pointer-events:auto;contain:strict}`,
  ...Object.entries(FLUX_CATEGORY_COLORS).map(([page, color]) =>
    `${O} [data-page="${page}"]{--vf-accent:${color.primary};--vf-on-accent:${color.onPrimary};--vf-tone:${color.primaryContainer};--vf-on-tone:${color.onPrimaryContainer}}`),
  `${O} .vf-panel{position:absolute;inset-block:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);width:min(40em,90vw);display:flex;background:var(--vf-panel);border-radius:1.75em}`,
  `${O} .vf-panel.vf-alone{width:min(25.9em,90vw)}`,
  `${O} .vf-enter{animation:vf-panel-in ${FLUX_SPRINGS.defaultSpatial.ms}ms ${FLUX_SPRINGS.defaultSpatial.easing}}`,
  `@keyframes vf-panel-in{from{transform:translateX(1.5em)}to{transform:none}}`,
  // Categories: always in view, one tap of Up or Down from each other.
  `${O} .vf-nav{display:flex;flex-direction:column;flex-shrink:0;gap:.25em;box-sizing:border-box;width:12em;padding:1.25em .625em;background:var(--vf-nav);border-start-start-radius:1.75em;border-end-start-radius:1.75em}`,
  `${O} .vf-brand{display:flex;align-items:center;gap:.5em;padding:0 .625em .875em}`,
  // The VireoPlayTV emblem (tooling/build-brand-assets.py) in the logo's cyan.
  `${O} .vf-mark{flex-shrink:0;width:1.5em;height:1.5em;background:#05f1f5;mask:${brandMask()} center/contain no-repeat}`,
  `${O} .vf-brand-name{font-size:1.0625em;font-weight:600;line-height:1.2;white-space:nowrap}`,
  `${O} .vf-nav-row,${O} .vireoplay-setting-row{display:flex;align-items:center;flex-shrink:0;width:100%;margin:0;border:0;color:inherit;font:inherit;text-align:start;outline:none;cursor:pointer}`,
  `${O} .vf-nav-row{gap:.625em;min-height:2.875em;padding:0 .625em;border-radius:1.4375em;background:transparent}`,
  `${O} .vf-nav-label{min-width:0;font-size:.9375em;font-weight:500;line-height:1.1}`,
  `${O} .vf-nav-row:hover:not(:focus){background:var(--vf-row)}`,
  `${O} .vf-nav-row[aria-selected="true"]:not(:focus){background:var(--vf-tone);color:var(--vf-on-tone)}`,
  `${O} .vf-nav-row[aria-selected="true"] .vf-nav-label{font-weight:600}`,
  `${O} .vf-nav-row:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text)}`,
  // An icon's container is a circle. It takes the expressive cookie shape in the open category and
  // in the page's main card.
  `${O} .vf-icon-chip{display:flex;align-items:center;justify-content:center;flex-shrink:0;width:2.125em;height:2.125em;border-radius:50%;background:var(--vf-raised);color:var(--vf-muted)}`,
  `${O} .vf-nav-row .vf-icon-chip{background:var(--vf-accent);color:var(--vf-on-accent)}`,
  `${O} .vf-nav-row[aria-selected="true"] .vf-icon-chip,${O} .vf-main .vf-icon-chip{border-radius:0;clip-path:${FLUX_COOKIE}}`,
  `${O} .vf-nav-row:focus .vf-icon-chip{background:var(--vf-on-accent);color:#fff}`,
  `${O} .vf-icon{display:block;flex-shrink:0;width:1em;height:1em;overflow:hidden;visibility:hidden;font:400 1.25em/1 "${ICON_FAMILY}";font-variation-settings:"FILL" 0;-webkit-font-smoothing:antialiased;user-select:none}`,
  `html[${ICONS_READY}] ${O} .vf-icon{visibility:inherit}`,
  `${O} .vf-nav-icon,${O} .vireoplay-setting-row[data-state="on"] .vf-row-icon{font-variation-settings:"FILL" 1}`,
  `${O} .vf-pane{display:flex;flex-direction:column;flex:1;min-width:0;padding-block:1.25em .75em}`,
  `${O} .vf-header{display:flex;align-items:center;gap:.5em;padding:0 1.375em .625em}`,
  `${O} .vf-back{color:var(--vf-muted)}`,
  `${O} .vf-return{cursor:pointer}`,
  `${O} .vf-title{flex:1;min-width:0;font-size:1.5em;font-weight:600;line-height:1.15}`,
  `${O} .vf-module{font-size:.75em;line-height:1.33;color:var(--vf-muted);white-space:nowrap}`,
  // Track and thumb move together. A single press glides; a held key snaps so the list never trails input.
  `${O} .vf-list{position:relative;flex:1 1 auto;min-height:0;overflow:hidden}`,
  // Fade only the edge with more rows.
  `${O} .vf-list[data-more-above="true"]::before,${O} .vf-list[data-more-below="true"]::after{content:"";position:absolute;inset-inline:0;height:.75em;z-index:1;pointer-events:none;background:linear-gradient(var(--vf-panel),transparent)}`,
  `${O} .vf-list::before{top:0}`,
  `${O} .vf-list::after{bottom:0;transform:rotate(180deg)}`,
  `${O} .vf-track{position:relative;display:flex;flex-direction:column;gap:.125em;padding:.125em 1em}`,
  `${O} .vf-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.375em}`,
  `${O} .vf-cards>*{grid-column:1/-1}`,
  `${O} .vf-cards>[data-side="start"]{grid-column:1}`,
  `${O} .vf-cards>[data-side="end"]{grid-column:2}`,
  `${O} .vf-list[data-glide="true"] .vf-track,${O} .vf-list[data-glide="true"] .vf-scroll-thumb{transition:transform .15s var(--vf-ease)}`,
  `${O} .vf-scroll{position:absolute;inset-block:0;inset-inline-end:.4em;width:.2em;border-radius:.1em;background:var(--vf-row);pointer-events:none;opacity:0}`,
  `${O} .vf-scroll[data-visible="true"]{opacity:1}`,
  `${O} .vf-scroll-thumb{width:100%;border-radius:.1em;background:var(--vf-accent)}`,
  `${O} .vf-section{flex-shrink:0;padding:.5em .5em 0;font-size:.8125em;font-weight:600;line-height:1.3;color:var(--vf-accent)}`,
  `${O} .vf-section:first-child{padding-block-start:0}`,
  // Cards. The options of an open list stay connected and share their outer corners. The scale of
  // the focused card stays inside the space kept around it.
  `${O} .vireoplay-setting-row{gap:.625em;min-height:3.125em;padding:.3125em .75em .3125em .5625em;border-radius:1.25em;background:var(--vf-row);transition:background-color .1s var(--vf-ease),transform ${FAST_SPRING}}`,
  `${O} .vf-list[data-glide="false"] .vireoplay-setting-row{transition:none}`,
  `${O} .vf-choice-row{min-height:2.5em;padding-inline-start:.875em;border-radius:.25em}`,
  `${O} .vf-choice-row[data-place="first"]{border-start-start-radius:1.25em;border-start-end-radius:1.25em}`,
  `${O} .vf-choice-row[data-place="last"]{border-end-start-radius:1.25em;border-end-end-radius:1.25em}`,
  `${O} .vf-choice-row[data-place="only"]{border-radius:1.25em}`,
  `${O} .vireoplay-setting-row.vf-spaced{margin-block-start:.25em}`,
  // What opens or runs something, and what has options, keeps its icon in the category's color.
  `${O} .vireoplay-setting-row:not([data-kind="switch"]) .vf-icon-chip{background:var(--vf-tone);color:var(--vf-on-tone)}`,
  `${O} .vireoplay-setting-row[data-kind="switch"][data-state="on"]{background:var(--vf-tone);color:var(--vf-on-tone)}`,
  `${O} .vireoplay-setting-row[data-kind="switch"][data-state="on"] .vf-icon-chip{background:var(--vf-accent);color:var(--vf-on-accent)}`,
  `${O} .vireoplay-setting-row.vf-main{min-height:4.75em;padding-inline:.875em 1.125em;border-radius:1.75em}`,
  `${O} .vf-main .vf-icon-chip{width:3.25em;height:3.25em}`,
  `${O} .vf-main .vf-row-icon{font-size:1.75em}`,
  `${O} .vf-main .vf-row-label{font-size:1.125em;font-weight:600}`,
  `${O} .vireoplay-setting-row:focus,${O} .vireoplay-setting-row[data-kind="switch"][data-state="on"]:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.025)}`,
  `${O} .vf-choice-row:focus{border-radius:1.25em}`,
  `${O} .vireoplay-setting-row:focus .vf-icon-chip{background:var(--vf-focus-raised);color:var(--vf-focus-text)}`,
  `${O} .vireoplay-setting-row:not([data-kind="switch"]):focus .vf-icon-chip,${O} .vireoplay-setting-row[data-kind="switch"][data-state="on"]:focus .vf-icon-chip{background:var(--vf-on-accent);color:#fff}`,
  `${O} .vf-row-text{display:flex;flex-direction:column;flex:1;min-width:0}`,
  `${O} .vf-row-label{font-size:.9375em;font-weight:500;line-height:1.2}`,
  `${O} .vireoplay-setting-row:is([data-side="start"],[data-side="end"]) .vf-row-label{font-size:.875em;line-height:1.12}`,
  `${O} .vf-row-desc{padding-block:.2em;font-size:.78125em;line-height:1.35;color:var(--vf-muted)}`,
  `${O} .vf-row-state{font-size:.78125em;line-height:1.3;color:var(--vf-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`,
  `${O} .vireoplay-setting-row[data-kind="switch"][data-state="on"] :is(.vf-row-desc,.vf-row-state){color:inherit}`,
  `${O} .vireoplay-setting-row:focus :is(.vf-row-desc,.vf-row-state){color:var(--vf-focus-muted)}`,
  `${O} .vf-control{display:flex;align-items:center;gap:.25em;flex-shrink:0;color:var(--vf-muted)}`,
  `${O} .vireoplay-setting-row:focus .vf-control{color:var(--vf-focus-muted)}`,
  `${O} .vf-value{font-size:.8125em;line-height:1.3;font-variant-numeric:tabular-nums}`,
  // Disabled rows (their switch is off): content at the Material 3 disabled opacity, still focusable
  // so the reason can be read below.
  `${O} .vireoplay-setting-row[aria-disabled="true"] .vf-row-label,${O} .vireoplay-setting-row[aria-disabled="true"] .vf-control{opacity:.38}`,
  `${O} .vireoplay-setting-row[aria-disabled="true"] :is(.vf-icon-chip,.vf-row-state){opacity:.38}`,
  // Selectors: connected options that Left and Right change in place.
  `${O} .vf-segments{gap:.125em}`,
  `${O} .vf-segment{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:2.8em;height:2.1875em;padding:0 .7em;border-radius:.4em;background:var(--vf-raised);color:var(--vf-text);font-size:.8em;font-weight:500;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}`,
  `${O} .vf-segment:first-child{border-start-start-radius:1.1em;border-end-start-radius:1.1em}`,
  `${O} .vf-segment:last-child{border-start-end-radius:1.1em;border-end-end-radius:1.1em}`,
  `${O} .vf-segment[data-on="true"]{border-radius:1.1em;background:var(--vf-accent);color:var(--vf-on-accent);font-weight:600}`,
  `${O} .vireoplay-setting-row:focus .vf-segment{background:var(--vf-focus-raised);color:var(--vf-focus-text)}`,
  `${O} .vireoplay-setting-row:focus .vf-segment[data-on="true"]{background:var(--vf-on-accent);color:#fff}`,
  `${O} .vf-wide{flex-wrap:wrap;row-gap:.3125em;padding-block:.4375em}`,
  `${O} .vf-wide .vf-segments{flex:1 0 100%}`,
  `${O} .vf-wide .vf-segments{box-sizing:border-box;padding-inline-end:.25em}`,
  `${O} .vf-wide .vf-segment{flex:1 1 0;min-width:0;padding:0 .2em}`,
  // Lists: one-line rows led by a radio button (androidx tv-material RadioButtonTokens: 20dp icon,
  // 2dp ring).
  `${O} .vf-radio{position:relative;flex-shrink:0;box-sizing:border-box;width:1.25em;height:1.25em;border-radius:50%;border:.125em solid var(--vf-outline)}`,
  `${O} .vf-radio::after{content:"";position:absolute;inset:.1875em;border-radius:50%;background:currentColor;transform:scale(0);transition:transform .15s var(--vf-ease)}`,
  `${O} .vf-choice-row[data-state="on"] .vf-radio{border-color:var(--vf-accent);color:var(--vf-accent)}`,
  `${O} .vf-choice-row[data-state="on"] .vf-radio::after{transform:none}`,
  `${O} .vf-choice-row:focus .vf-radio{border-color:var(--vf-focus-muted)}`,
  `${O} .vf-choice-row:focus[data-state="on"] .vf-radio{border-color:var(--vf-on-accent);color:var(--vf-on-accent)}`,
  // TV Material 3 switch (androidx tv-material SwitchTokens): 40 x 24dp track with a 1.5dp outline,
  // 12dp handle off, 18dp handle with a 12dp check icon on.
  `${O} .vf-switch{position:relative;display:inline-block;box-sizing:border-box;width:2.5em;height:1.5em;border-radius:.75em;border:.094em solid var(--vf-outline);background:var(--vf-track);transition:background-color .15s var(--vf-ease),border-color .15s var(--vf-ease)}`,
  `${O} .vf-knob{position:absolute;inset-block-start:50%;inset-inline-start:.281em;display:flex;align-items:center;justify-content:center;width:.75em;height:.75em;margin-block-start:-.375em;border-radius:50%;background:var(--vf-outline);color:var(--vf-accent);transition:transform ${FAST_SPRING}}`,
  `${O} .vf-knob .vf-knob-icon{display:none;font-size:.5em}`,
  `${O} .vireoplay-setting-row[data-state="on"] .vf-switch{background:var(--vf-accent);border-color:var(--vf-accent)}`,
  `${O} .vireoplay-setting-row[data-state="on"] .vf-knob{background:var(--vf-on-accent);transform:translateX(1em) scale(1.5)}`,
  `${O} .vireoplay-setting-row[data-state="on"] .vf-knob .vf-knob-icon{display:block}`,
  `${O} .vireoplay-setting-row:focus[data-state="on"] .vf-switch{background:var(--vf-on-accent);border-color:var(--vf-on-accent)}`,
  `${O} .vireoplay-setting-row:focus[data-state="on"] .vf-knob{background:#fff;color:var(--vf-on-accent)}`,
  `${O} .vireoplay-setting-row:focus[data-state="off"] .vf-switch{border-color:var(--vf-focus-muted);background:transparent}`,
  `${O} .vireoplay-setting-row:focus[data-state="off"] .vf-knob{background:var(--vf-focus-muted)}`,
  // Two lines are kept for the help text, so the list never moves when it changes.
  `${O} .vf-help{display:flex;align-items:center;flex-shrink:0;box-sizing:border-box;height:3em;padding:.4em 1.7em 0;font-size:.8125em;line-height:1.3;color:var(--vf-muted)}`,
  `${O} .vf-sample{position:absolute;inset-block-end:calc(var(--vf-safe-y) + 1.5em);inset-inline-start:var(--vf-safe-x);width:calc(100vw - 2 * var(--vf-safe-x) - 36.9em);font-size:1.125em;line-height:1.3;text-align:center}`,
  `${O} .vf-sample-text{padding:.1em .35em;box-decoration-break:clone}`,
  // A larger menu leaves no room beside the panel: the sample goes under the list, in space kept for it.
  `${LARGE} ${O} .vf-pane[data-view="Audio"] .vf-list,${LARGE} ${O} .vf-pane[data-view="CaptionStyle"] .vf-list{margin-block-end:3.25em}`,
  `${LARGE} ${O} .vf-sample{display:flex;align-items:center;justify-content:center;inset-block-end:calc(var(--vf-safe-y) + 3.5em);inset-inline:auto calc(var(--vf-safe-x) + 1.11em);width:28.9em;height:3.4em;border-radius:1em;background:var(--vf-raised);font-size:.9em;white-space:nowrap}`,
  // Ambient surfaces
  `#${CLOCK_ID}{position:fixed;inset-block-start:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);z-index:2147483646;font:500 calc(var(--vf-base)*.95)/1 var(--vf-font);font-variant-numeric:tabular-nums;color:rgba(255,255,255,.85);letter-spacing:.02em;pointer-events:none}`,
  `#${HUD_ID},#${ACTION_TOAST_ID},#${SKIP_TOAST_ID}{position:fixed;z-index:2147483646;contain:layout paint style;font:500 calc(var(--vf-base)*.8)/1.3 var(--vf-font);color:var(--vf-text);background:var(--vf-panel);border-radius:2em;padding:.65em 1.3em}`,
  `#${HUD_ID}{inset-block-end:var(--vf-safe-y);inset-inline-start:var(--vf-safe-x);color:var(--vf-muted);pointer-events:none}`,
  // Action messages are Material 3 snackbars: inverse surface, centered. Over the page they sit at
  // the top, clear of the clock and the player controls; with the panel open they cover the help
  // line at the bottom of the page, next to the row that caused them.
  `#${ACTION_TOAST_ID}{inset:calc(var(--vf-safe-y) + 2.2em) auto auto 50%;box-sizing:border-box;transform:translateX(-50%);max-width:45vw;font-size:var(--vf-base);text-align:center;background:var(--vf-focus-bg);color:var(--vf-focus-text);pointer-events:none}`,
  `${O} #${ACTION_TOAST_ID}{inset:auto calc(var(--vf-safe-x) + 1em) calc(var(--vf-safe-y) + .75em) auto;width:min(23.9em,85vw);max-width:none;transform:none;font-size:var(--vf-base);border-radius:1.3125em}`,
  // The skip prompt is a TV Material 3 button (androidx tv-material ButtonDefaults): surface variant
  // at 80% at rest, on surface with a 1.1 scale on focus.
  `#${SKIP_TOAST_ID}{inset-block-end:calc(var(--vf-safe-y)*2.2);inset-inline-end:var(--vf-safe-x);padding:.75em 1.5em;border:0;outline:none;background:rgba(48,54,55,.88);color:${SURFACE.onSurface};transition:transform ${FAST_SPRING}}`,
  `#${SKIP_TOAST_ID}:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.1)}`,
  // Above the skip prompt, which can show at the same time over the end of a video.
  `#${UP_NEXT_ID}{position:fixed;z-index:2147483646;contain:layout paint style;inset-block-end:calc(var(--vf-safe-y)*2.2 + 3.6em);inset-inline-end:var(--vf-safe-x);display:flex;align-items:center;gap:.8em;box-sizing:border-box;max-width:22em;padding:.6em;border-radius:1em;font:500 var(--vf-base)/1.3 var(--vf-font);color:var(--vf-text);background:var(--vf-panel);pointer-events:none}`,
  `#${UP_NEXT_ID} img{flex:none;width:7.5em;aspect-ratio:16/9;object-fit:cover;border-radius:.6em}`,
  `#${UP_NEXT_ID} small{display:block;font-size:.8em;color:var(--vf-muted)}`,
  `#${UP_NEXT_ID} b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-weight:500}`,
  // High contrast: white text and an outline on every surface and option. An outline takes no space.
  `${HIGH} ${O} .vf-panel,${HIGH} #${HUD_ID},${HIGH} #${ACTION_TOAST_ID},${HIGH} #${UP_NEXT_ID},${HIGH} #${SKIP_TOAST_ID}{outline:.125em solid var(--vf-outline)}`,
  `${HIGH} ${O} .vireoplay-setting-row,${HIGH} ${O} .vf-segment,${HIGH} ${O} .vf-nav-row[aria-selected="true"]{outline:.0625em solid var(--vf-outline);outline-offset:-.0625em}`,
  `${HIGH} ${O} .vireoplay-setting-row:focus,${HIGH} ${O} .vf-nav-row:focus{outline:.125em solid var(--vf-focus-text);outline-offset:-.25em}`,
  `${HIGH} ${O} .vireoplay-setting-row:focus .vf-segment{outline-color:var(--vf-focus-text)}`,
  `${HIGH} ${O} .vireoplay-setting-row[aria-disabled="true"] .vf-row-label,${HIGH} ${O} .vireoplay-setting-row[aria-disabled="true"] .vf-control{opacity:.65}`,
  `${HIGH} #${CLOCK_ID}{color:#fff}`,
  `${HIGH} #${SKIP_TOAST_ID}:not(:focus){background:#000;color:#fff}`,
  // Reduce motion: the user setting also quiets the TV client; the system preference covers VireoPlayTV surfaces.
  `html[data-vireoplay-reduce-motion="true"] *{transition:none!important;animation:none!important}`,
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
