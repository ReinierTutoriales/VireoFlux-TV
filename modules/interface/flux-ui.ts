import { VIDEO_LEVELS, outputLevel } from '../../core/configuration/video-quality.js';
import {
  ALL_SPONSOR_CATEGORIES,
  DISCOVERY_DAYS,
  effectiveAudioCodec,
  AUDIO_LANGUAGES,
  AUDIO_CHANNELS,
  AUDIO_BITRATES,
  CODECS_BY_CHANNELS,
  VIDEO_FPS_LIMITS,
  DIM_AFTER_MINUTES_STEPS,
  SWITCH_HOLD_MS_STEPS,
  WATCHED_PERCENT_STEPS,
  GUIDE_ENTRIES,
  type AudioChannels,
  type CaptionEdgeStyle,
  type GuideEntry,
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

export interface FluxUISettingItem {
  readonly id: string;
  readonly category?: FluxUISettingCategory | string;
  readonly label: string;
  readonly description: string;
  readonly kind?: 'switch' | 'stepper' | 'action' | 'choice';
  readonly getValue: (settings: VireoFluxSettings) => boolean;
  readonly getDisplayValue?: (settings: VireoFluxSettings, env: FluxChoiceEnv) => string;
  /** For `choice` rows: the options of the list that OK opens, in display order. */
  readonly getChoices?: (settings: VireoFluxSettings, env: FluxChoiceEnv) => readonly FluxChoice[];
  /**
   * For `stepper` rows: the values the row cycles through and the current one, exposed as
   * `aria-valuenow`, `aria-valuemin` and `aria-valuemax`. Numbers are announced as themselves;
   * named choices by their position, with `aria-valuetext` giving the name.
   */
  readonly getRange?: (settings: VireoFluxSettings) => StepRange;
  readonly toggle: (current: VireoFluxSettings) => VireoFluxSettings;
  readonly step?: (current: VireoFluxSettings, direction: 1 | -1) => VireoFluxSettings;
  /**
   * For `action` rows: runs once per activation and returns optional feedback. The overlay
   * closes first unless the action only manages settings or shows feedback.
   */
  readonly run?: (signal?: AbortSignal) => Promise<string | null>;
  readonly keepOpen?: boolean;
  readonly exclusive?: boolean;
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

/** Values a stepper cycles through and its current value. */
export interface StepRange {
  readonly values: readonly (number | string)[];
  readonly current: number | string;
}

/**
 * ARIA value attributes for a stepper: the number itself for numeric values, otherwise the
 * 1-based position among the choices. `null` when the current value is not among them.
 */
export function stepperAriaValues(
  range: StepRange,
): { now: number; min: number; max: number } | null {
  const index = range.values.indexOf(range.current);
  if (index < 0) return null;
  const numbers = range.values.filter((value): value is number => typeof value === 'number');
  if (numbers.length === range.values.length && typeof range.current === 'number') {
    return { now: range.current, min: Math.min(...numbers), max: Math.max(...numbers) };
  }
  return { now: index + 1, min: 1, max: range.values.length };
}

/** Builds a one-shot action row that never changes settings. */
export function actionItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  run: (signal?: AbortSignal) => Promise<string | null>,
  behavior?: { readonly keepOpen?: boolean; readonly exclusive?: boolean },
): FluxUISettingItem {
  return {
    id,
    category,
    kind: 'action',
    label,
    description,
    getValue: () => false,
    toggle: (s) => s,
    run,
    ...behavior,
  };
}

/** Inserts each extra row after the last row of its category so groups stay contiguous. */
function mergeItems(
  base: readonly FluxUISettingItem[],
  extra: readonly FluxUISettingItem[],
): readonly FluxUISettingItem[] {
  const merged = [...base];
  for (const item of extra) {
    const category = item.category ?? 'General';
    let insertAt = -1;
    merged.forEach((existing, index) => {
      if ((existing.category ?? 'General') === category) insertAt = index;
    });
    if (insertAt < 0) merged.push(item);
    else merged.splice(insertAt + 1, 0, item);
  }
  return merged;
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
  if (stored === 'maximum') return 'maximum';
  const level = stored === 'auto' ? outputLevel(env.outputLines)?.[1] ?? 'auto' : stored;
  return level !== 'auto' && s.smartSpeed.preferHdr && env.supportsHdr ? `${level}-hdr` : level;
}

function qualityPolicy(s: VireoFluxSettings): string {
  const value = s.smartSpeed.preferredQuality ?? 'auto';
  return value === 'auto' || value === 'maximum' ? value : 'preferred';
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

const CAPTION_SIZE_CYCLE: readonly number[] = [75, 100, 125, 150, 175, 200];
const SKIP_POLICY_CYCLE: readonly SkipPolicy[] = ['auto', 'manual', 'off'];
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

function stepNamed(table: readonly (readonly [string, string])[], value: string, dir: 1 | -1): string {
  const names = table.map(([name]) => name);
  const next = cycleArray(names, namedChoice(table, value), dir, names[0] ?? '');
  return table.find(([name]) => name === next)?.[1] ?? value;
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

export function cycleArray<T>(list: readonly T[], current: T, direction: 1 | -1, fallback: T): T {
  if (list.length === 0) return fallback;
  const idx = list.indexOf(current);
  const start = idx >= 0 ? idx : 0;
  const next = (start + direction + list.length) % list.length;
  return list[next] ?? fallback;
}

function stepNumber(list: readonly number[], current: number, direction: 1 | -1, fallback: number): number {
  const start = Math.max(0, list.indexOf(current));
  return list[Math.max(0, Math.min(list.length - 1, start + direction))] ?? fallback;
}

export function disabledDependency(id: string, settings: VireoFluxSettings): FluxMessageKey | null {
  if (id.startsWith('contentFilter.') && id !== 'contentFilter.enabled' && !settings.contentFilter.enabled) return 'dependency.shield';
  if (id.startsWith('smartSkip.policy.') && !settings.smartSkip.enabled) return 'dependency.skip';
  if (id.startsWith('clearView.replace') && !settings.clearView.enabled) return 'dependency.clarity';
  if (id.startsWith('captions.') && id !== 'captions.enabled' && !settings.captions.enabled) return 'dependency.captions';
  // Pitch and channel speeds apply only through the speed module.
  if ((id === 'smartSpeed.defaultRate' || id === 'smartSpeed.preservesPitch' || id === 'smartSpeed.channelRate') &&
      !settings.smartSpeed.enabled) return 'dependency.speed';
  if (id === 'ui.discoveryDays' && !settings.ui.discoveryEnabled) return 'dependency.discovery';
  if ((id === 'display.seamlessOnly' || id === 'display.switchHoldMs') &&
      !(settings.display.enabled && settings.display.autoFrameRate)) return 'dependency.display';
  if (id === 'ui.clock24Hour' && !settings.ui.showClock) return 'dependency.clock';
  return null;
}

/** Entry names as the TV client's side menu shows them in English. */
const GUIDE_ENTRY_LABELS: Readonly<Record<GuideEntry, string>> = {
  music: 'Music',
  live: 'Live',
  gaming: 'Gaming',
  news: 'News',
  sports: 'Sports',
};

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

export function stepItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  getDisplayValue: (s: VireoFluxSettings) => string,
  applyStep: (s: VireoFluxSettings, dir: 1 | -1) => VireoFluxSettings,
  getRange?: (s: VireoFluxSettings) => StepRange,
): FluxUISettingItem {
  const step = (current: VireoFluxSettings, direction: 1 | -1): VireoFluxSettings => {
    // Numeric steppers clamp at their endpoints. Named choices wrap.
    const range = getRange?.(current);
    if (range && typeof range.current === 'number' &&
        range.current === range.values[direction === 1 ? range.values.length - 1 : 0]) return current;
    return applyStep(current, direction);
  };
  return {
    id,
    category,
    kind: 'stepper',
    label,
    description,
    getValue,
    getDisplayValue,
    ...(getRange ? { getRange } : {}),
    toggle: (s) => step(s, 1),
    step,
  };
}

function languageItem(choices: () => readonly string[]): FluxUISettingItem {
  return stepItem(
    'smartSpeed.audioLanguage',
    'Audio',
    'Preferred language',
    'On the next title, when a single matching track exists',
    (s) => s.smartSpeed.audioLanguage !== 'auto',
    (s) => s.smartSpeed.audioLanguage,
    (s, dir) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, audioLanguage: cycleArray(choices(), s.smartSpeed.audioLanguage, dir, 'auto') },
    }),
    (s) => ({ values: choices(), current: s.smartSpeed.audioLanguage }),
  );
}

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
  stepItem(
    'contentFilter.hideWatchedAtPercent',
    'Protection',
    'Hide watched videos',
    'Removes feed videos watched at least this much',
    (s) => s.contentFilter.hideWatchedAtPercent > 0,
    (s) =>
      s.contentFilter.hideWatchedAtPercent > 0 ? `${s.contentFilter.hideWatchedAtPercent}%` : 'off',
    (s, dir) => ({
      ...s,
      contentFilter: {
        ...s.contentFilter,
        hideWatchedAtPercent: stepNumber(
          WATCHED_PERCENT_STEPS,
          s.contentFilter.hideWatchedAtPercent,
          dir,
          0,
        ),
      },
    }),
    (s) => ({ values: WATCHED_PERCENT_STEPS, current: s.contentFilter.hideWatchedAtPercent }),
  ),
  ...GUIDE_ENTRIES.map((entry) =>
    boolItem(
      `contentFilter.hideGuide.${entry}`,
      'Protection',
      `Hide ${GUIDE_ENTRY_LABELS[entry]} in menu`,
      `Removes the ${GUIDE_ENTRY_LABELS[entry]} entry from the side menu`,
      (s) => s.contentFilter.hiddenGuideEntries.includes(entry),
      (s) => ({
        ...s,
        contentFilter: {
          ...s.contentFilter,
          hiddenGuideEntries: GUIDE_ENTRIES.filter(
            (e) => (e === entry) !== s.contentFilter.hiddenGuideEntries.includes(e),
          ),
        },
      }),
    ),
  ),
  boolItem(
    'smartSpeed.enabled',
    'Playback',
    'Custom speed',
    'Remembers speed and per-channel presets',
    (s) => s.smartSpeed.enabled,
    (s) => ({ ...s, smartSpeed: { ...s.smartSpeed, enabled: !s.smartSpeed.enabled } }),
  ),
  stepItem(
    'smartSpeed.defaultRate',
    'Playback',
    'Default speed',
    'Applied when each video starts',
    (s) => s.smartSpeed.defaultRate !== 1,
    (s) => `${s.smartSpeed.defaultRate}x`,
    (s, dir) => ({
      ...s,
      smartSpeed: {
        ...s.smartSpeed,
        defaultRate: stepNumber(s.smartSpeed.presets, s.smartSpeed.defaultRate, dir, 1),
      },
    }),
    (s) => ({ values: s.smartSpeed.presets, current: s.smartSpeed.defaultRate }),
  ),
  choiceItem(
    'smartSpeed.preferredQuality',
    'Video',
    'Preferred quality',
    'Plays up to this quality and lowers it on a slow network. HDR from the next video, when the TV and the video have it',
    (s) => (s.smartSpeed.preferredQuality ?? 'auto') !== 'auto' || s.smartSpeed.preferHdr,
    shownQuality,
    qualityChoices,
  ),
  choiceItem(
    'smartSpeed.qualityPolicy',
    'Video',
    'Quality mode',
    'Follow the display, request the best available level or use your chosen resolution',
    (s) => qualityPolicy(s) !== 'auto',
    qualityPolicy,
    (s) => (['auto', 'maximum', 'preferred'] as const).map((value) => ({
      value,
      selected: value === qualityPolicy(s),
      apply: (c) => value === 'preferred' ? c : { ...c, smartSpeed: { ...c.smartSpeed, preferredQuality: value } },
    })),
  ),
  choiceItem(
    'smartSpeed.videoFpsLimit', 'Video', 'Preferred frame rate limit',
    'Prefer levels within this frame rate when the video lists them',
    (s) => (s.smartSpeed.videoFpsLimit ?? 'auto') !== 'auto',
    (s) => s.smartSpeed.videoFpsLimit ?? 'auto',
    (s) => VIDEO_FPS_LIMITS.map((value) => ({
      value, selected: value === (s.smartSpeed.videoFpsLimit ?? 'auto'),
      apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, videoFpsLimit: value } }),
    })),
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
  choiceItem(
    'smartSpeed.audioChannels', 'Audio', 'Channels', 'Keep your codec preference when changing channels',
    (s) => s.smartSpeed.audioChannels !== 'auto', (s) => s.smartSpeed.audioChannels,
    (s) => AUDIO_CHANNELS.map((value) => ({
      value, selected: value === s.smartSpeed.audioChannels,
      apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, audioChannels: value } }),
    })),
  ),
  choiceItem(
    'smartSpeed.audioCodec', 'Audio', 'Audio codec', 'Available combinations depend on the channel setting',
    (s) => effectiveAudioCodec(s.smartSpeed) !== 'auto', (s) => effectiveAudioCodec(s.smartSpeed),
    (s) => CODECS_BY_CHANNELS[s.smartSpeed.audioChannels].map((value) => ({
      value, selected: value === effectiveAudioCodec(s.smartSpeed),
      apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, audioCodec: value } }),
    })),
  ),
  choiceItem(
    'smartSpeed.audioBitrate', 'Audio', 'Audio bitrate', 'Compare equivalent formats of the same track',
    (s) => s.smartSpeed.audioBitrate !== 'auto', (s) => s.smartSpeed.audioBitrate,
    (s) => AUDIO_BITRATES.map((value) => ({
      value, selected: value === s.smartSpeed.audioBitrate,
      apply: (c) => ({ ...c, smartSpeed: { ...c.smartSpeed, audioBitrate: value } }),
    })),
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
    stepItem(
      `smartSkip.policy.${category}`,
      'Skip',
      SKIP_CATEGORY_TEXT[category].label,
      SKIP_CATEGORY_TEXT[category].description,
      (s) => s.smartSkip.categoryPolicies[category] !== 'off',
      (s) => s.smartSkip.categoryPolicies[category],
      (s, dir) => ({
        ...s,
        smartSkip: {
          ...s.smartSkip,
          categoryPolicies: {
            ...s.smartSkip.categoryPolicies,
            [category]: cycleArray(SKIP_POLICY_CYCLE, s.smartSkip.categoryPolicies[category], dir, 'off'),
          },
        },
      }),
      (s) => ({ values: SKIP_POLICY_CYCLE, current: s.smartSkip.categoryPolicies[category] }),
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
  stepItem(
    'display.switchHoldMs',
    'Display',
    'Pause while switching',
    'Holds the video while the TV changes refresh rate',
    (s) => s.display.switchHoldMs > 0,
    (s) => (s.display.switchHoldMs > 0 ? `${s.display.switchHoldMs / 1000} s` : 'off'),
    (s, dir) => ({
      ...s,
      display: {
        ...s.display,
        switchHoldMs: stepNumber(SWITCH_HOLD_MS_STEPS, s.display.switchHoldMs, dir, 0),
      },
    }),
    (s) => ({ values: SWITCH_HOLD_MS_STEPS, current: s.display.switchHoldMs }),
  ),
  stepItem(
    'display.dimAfterMinutes',
    'Display',
    'Dim while watching',
    'Darkens the screen after this long without using the remote',
    (s) => s.display.dimAfterMinutes > 0,
    (s) => (s.display.dimAfterMinutes > 0 ? `${s.display.dimAfterMinutes} min` : 'off'),
    (s, dir) => ({
      ...s,
      display: {
        ...s.display,
        dimAfterMinutes: stepNumber(DIM_AFTER_MINUTES_STEPS, s.display.dimAfterMinutes, dir, 0),
      },
    }),
    (s) => ({ values: DIM_AFTER_MINUTES_STEPS, current: s.display.dimAfterMinutes }),
  ),
  boolItem(
    'captions.enabled',
    'Captions',
    'Caption style',
    'Applies the chosen caption style; language stays with the player',
    (s) => s.captions.enabled,
    (s) => ({ ...s, captions: { ...s.captions, enabled: !s.captions.enabled } }),
  ),
  stepItem(
    'captions.fontSizePercent',
    'Captions',
    'Caption size',
    'Easier to read from a distance',
    (s) => s.captions.fontSizePercent !== 100,
    (s) => `${s.captions.fontSizePercent}%`,
    (s, dir) => ({
      ...s,
      captions: {
        ...s.captions,
        fontSizePercent: stepNumber(CAPTION_SIZE_CYCLE, s.captions.fontSizePercent, dir, 100),
      },
    }),
    (s) => ({ values: CAPTION_SIZE_CYCLE, current: s.captions.fontSizePercent }),
  ),
  stepItem(
    'captions.textColor',
    'Captions',
    'Text color',
    'Color of caption text',
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor) !== 'white',
    (s) => namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor),
    (s, dir) => ({ ...s, captions: { ...s.captions, textColor: stepNamed(CAPTION_TEXT_COLORS, s.captions.textColor, dir) } }),
    (s) => ({ values: CAPTION_TEXT_COLORS.map(([name]) => name), current: namedChoice(CAPTION_TEXT_COLORS, s.captions.textColor) }),
  ),
  stepItem(
    'captions.backgroundColor',
    'Captions',
    'Background',
    'Black box behind captions',
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor) !== 'bg75',
    (s) => namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor),
    (s, dir) => ({ ...s, captions: { ...s.captions, backgroundColor: stepNamed(CAPTION_BACKGROUNDS, s.captions.backgroundColor, dir) } }),
    (s) => ({ values: CAPTION_BACKGROUNDS.map(([name]) => name), current: namedChoice(CAPTION_BACKGROUNDS, s.captions.backgroundColor) }),
  ),
  stepItem(
    'captions.edgeStyle',
    'Captions',
    'Text edge',
    'Outline or shadow around the letters',
    (s) => s.captions.edgeStyle !== 'drop-shadow',
    (s) => `edge-${s.captions.edgeStyle}`,
    (s, dir) => ({ ...s, captions: { ...s.captions, edgeStyle: cycleArray(CAPTION_EDGES, s.captions.edgeStyle, dir, 'drop-shadow') } }),
    (s) => ({ values: CAPTION_EDGES, current: s.captions.edgeStyle }),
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
  stepItem(
    'ui.locale',
    'Interface',
    'Menu language',
    'Auto follows the TV language',
    (s) => s.ui.locale !== 'auto',
    (s) => (MENU_LOCALES.includes(s.ui.locale) ? s.ui.locale : 'auto'),
    (s, dir) => ({ ...s, ui: { ...s.ui, locale: cycleArray(MENU_LOCALES, MENU_LOCALES.includes(s.ui.locale) ? s.ui.locale : 'auto', dir, 'auto') } }),
    (s) => ({ values: MENU_LOCALES, current: MENU_LOCALES.includes(s.ui.locale) ? s.ui.locale : 'auto' }),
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
    'ui.discoveryEnabled', 'Discovery', 'Local playback history',
    'Remember videos after 30 seconds on this TV across accounts',
    (s) => s.ui.discoveryEnabled,
    (s) => ({ ...s, ui: { ...s.ui, discoveryEnabled: !s.ui.discoveryEnabled } }),
  ),
  stepItem(
    'ui.discoveryDays', 'Discovery', 'Avoid repeats', 'Skip recently played videos in discoveries',
    (s) => s.ui.discoveryEnabled,
    (s) => s.ui.discoveryDays === 1 ? '24 h' : `${s.ui.discoveryDays} d`,
    (s, dir) => ({ ...s, ui: { ...s.ui, discoveryDays: stepNumber(DISCOVERY_DAYS, s.ui.discoveryDays, dir, 7) } }),
    (s) => ({ values: DISCOVERY_DAYS, current: s.ui.discoveryDays }),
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

/** One technology page in the main menu: brand name, icon, and the switch that summarizes it. */
interface FluxUIPageInfo {
  readonly title: string;
  readonly icon: FluxIcon;
  readonly primaryId?: string;
}

/** Main menu order: most used pages first. */
const PAGE_INFO: Readonly<Record<FluxUISettingCategory, FluxUIPageInfo>> = {
  Protection: { title: 'FluxShield', icon: 'shield', primaryId: 'contentFilter.enabled' },
  Video: { title: 'FluxVideo', icon: 'quality' },
  Audio: { title: 'FluxAudio', icon: 'audio' },
  Playback: { title: 'FluxPlayback', icon: 'speed', primaryId: 'smartSpeed.enabled' },
  Skip: { title: 'FluxSkip', icon: 'skip', primaryId: 'smartSkip.enabled' },
  Captions: { title: 'FluxCaptions', icon: 'captions', primaryId: 'captions.enabled' },
  Display: { title: 'FluxDisplay', icon: 'display', primaryId: 'display.autoFrameRate' },
  Clarity: { title: 'FluxClarity', icon: 'clarity', primaryId: 'clearView.enabled' },
  Discovery: { title: 'FluxDiscovery', icon: 'generic', primaryId: 'ui.discoveryEnabled' },
  Interface: { title: 'FluxUI', icon: 'interface' },
  Updates: { title: 'FluxUpdate', icon: 'update', primaryId: 'update.autoCheck' },
  Support: { title: 'FluxSupport', icon: 'support' },
};

interface FluxUIPage {
  readonly category: string;
  readonly title: string;
  readonly icon: FluxIcon;
  readonly primaryIndex: number;
  readonly itemIndexes: readonly number[];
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
 * - A right-side panel. The main menu lists each available page with its icon and state. OK opens
 *   its page of switches and value steppers. The focused card is inverted for 10-foot legibility.
 * - D-pad: Up/Down move, OK or Right opens a page, Left/Right step values, OK toggles, Back
 *   returns to the menu and then closes, restoring the previous focus.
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
    this.items = deps.items ? mergeItems(deps.items, extra)
      : mergeItems(DEFAULT_SETTINGS_ITEMS, [languageItem(() => this.audioLanguages), ...extra]);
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
    return item?.getChoices?.(this.config.get(), this.choiceEnv()) ?? [];
  }

  /** Opens the list of a `choice` row, focused on the chosen option. */
  private openChoice(itemIndex: number): void {
    if (this.pageIndex === null || !this.items[itemIndex]?.getChoices) return;
    this.choiceIndex = itemIndex;
    this.choices = this.currentChoices();
    this.cursor = Math.max(0, this.choices.findIndex((choice) => choice.selected));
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
    if (!visible) return;
    const choice = this.currentChoices().find((entry) => entry.value === visible.value);
    if (!choice) return this.refreshDisplayChoices();
    if (this.getOpenChoice() === 'smartSpeed.qualityPolicy' && choice.value === 'preferred') {
      this.openChoice(this.getItemIndex('smartSpeed.preferredQuality'));
      return;
    }
    this.closeChoice();
    await this.config.update((current) => choice.apply(current));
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

  /** The stored value of a `choice` row, as its list names it, or null for another row. */
  public choiceValue(id: string): string | null {
    const item = this.items[this.getItemIndex(id)];
    if (item?.kind !== 'choice' || !item.getDisplayValue) return null;
    return item.getDisplayValue(this.config.get(), this.choiceEnv());
  }

  /** Stores an option of a `choice` row's list; false when the list has no such option. */
  public async applyChoice(id: string, value: string): Promise<boolean> {
    const item = this.items[this.getItemIndex(id)];
    const choice = item?.getChoices?.(this.config.get(), this.choiceEnv()).find((entry) => entry.value === value);
    if (!choice || (id === 'smartSpeed.qualityPolicy' && value === 'preferred')) return false;
    await this.config.update((current) => choice.apply(current));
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
    // Right opens a page. Its repeats must not adjust that page's first value.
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
      return ACTIVATE_KEYS.has(key) || key === 'ArrowLeft' || key === 'ArrowRight';
    }
    if (ACTIVATE_KEYS.has(key)) {
      this.trackWork(this.activateRow(itemIndex));
      return true;
    }
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      if (item.kind === 'choice') {
        if (key === 'ArrowRight') this.openChoice(itemIndex);
      } else if (item.step) {
        this.trackWork(this.stepRow(itemIndex, key === 'ArrowRight' ? 1 : -1));
      }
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
    if (!this.enabled || !item) {
      return false;
    }
    if (item.kind === 'choice') {
      this.openChoice(index);
      return true;
    }
    if (item.kind === 'action') {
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
        return true;
      } finally {
        if (controller && this.activeActions.get(item.id) === controller) this.activeActions.delete(item.id);
      }
    }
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

  public async stepRow(index: number, direction: 1 | -1): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item?.step) {
      return false;
    }
    const stepFn = item.step;
    await this.config.update((current) => stepFn(current, direction));
    return true;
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
      const top = row.offsetTop;
      const height = row.offsetHeight;
      if (!Number.isFinite(top) || !Number.isFinite(height)) return;
      next = listScrollOffset(this.scrollOffset, top, height, view, content, Math.round(height / 4));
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
      ? this.choices.map((choice) => this.buildChoiceRow(doc, track, locale, choice))
      : page
      ? page.itemIndexes.map((itemIndex) => this.buildItemRow(doc, track, locale, itemIndex))
      : this.pages.map((entry, pageIndex) => this.buildPageRow(doc, track, locale, entry, pageIndex));

    const hint = doc.createElement('div');
    hint.className = 'vf-hint';
    // "◀ ▶ to adjust" only where a row has values to step through.
    const adjustable = page?.itemIndexes.some((index) => this.items[index]?.kind === 'stepper') ?? false;
    hint.textContent = formatMessage(
      locale,
      choiceItem ? 'panel.hintChoice' : page ? (adjustable ? 'panel.hintPage' : 'panel.hintToggle') : 'panel.hintMenu',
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
    const value = page.primaryIndex >= 0 ? this.span(doc, 'vf-value vf-state') : null;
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
    const kind = item.kind ?? 'switch';
    const row = this.createRow(doc);
    row.className = 'vireoflux-setting-row';
    row.dataset['index'] = String(itemIndex);
    row.dataset['id'] = item.id;
    row.dataset['kind'] = kind;
    row.setAttribute(
      'role',
      kind === 'stepper' ? 'spinbutton' : kind === 'action' || kind === 'choice' ? 'button' : 'switch',
    );
    if (kind === 'choice') row.setAttribute('aria-haspopup', 'listbox');
    const copy = localizeItemText(locale, item.id, item);
    const textBox = this.span(doc, 'vf-row-text');
    textBox.appendChild(this.span(doc, 'vf-row-label', copy.label));
    textBox.appendChild(this.span(doc, 'vf-row-desc', copy.description));
    row.appendChild(textBox);
    row.setAttribute('aria-label', `${copy.label}. ${copy.description}`);

    const control = this.span(doc, `vf-control vf-control-${kind}`);
    control.setAttribute('aria-hidden', 'true');
    let value: HTMLElement | null = null;
    if (kind === 'stepper') {
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron vf-flip'));
      value = this.span(doc, 'vf-value');
      control.appendChild(value);
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    } else if (kind === 'choice') {
      value = this.span(doc, 'vf-value');
      control.appendChild(value);
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    } else if (kind === 'action') {
      control.appendChild(this.icon(doc, 'chevron', 'vf-chevron'));
    } else {
      const track = this.span(doc, 'vf-switch');
      track.appendChild(this.span(doc, 'vf-knob'));
      control.appendChild(track);
    }
    row.appendChild(control);
    row.addEventListener('click', () => {
      if (row.isConnected === false) return;
      if (this.doc?.activeElement !== row) row.focus({ preventScroll: true });
      this.trackWork(this.activateRow(itemIndex));
    });
    list.appendChild(row);
    return { row, pageIndex: null, itemIndex, value };
  }

  /** One option of an open list: its name and a check mark when chosen (Android TV list item). */
  private buildChoiceRow(doc: Document, list: HTMLElement, locale: FluxLocale, choice: FluxChoice): RowView {
    const row = this.createRow(doc);
    row.className = 'vireoflux-setting-row vf-choice-row';
    row.dataset['value'] = choice.value;
    row.setAttribute('role', 'option');
    const label = this.valueText(choice.value, locale);
    const textBox = this.span(doc, 'vf-row-text');
    textBox.appendChild(this.span(doc, 'vf-row-label', label));
    row.appendChild(textBox);
    row.setAttribute('aria-label', label);
    const control = this.span(doc, 'vf-control');
    control.setAttribute('aria-hidden', 'true');
    control.appendChild(this.icon(doc, 'check', 'vf-check'));
    row.appendChild(control);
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
    const chosen = this.choiceIndex === null ? undefined : this.currentChoices().find((choice) => choice.selected)?.value;
    for (const view of this.rows) {
      if (view.choice !== undefined) {
        const on = view.choice === chosen;
        setAttr(view.row, 'data-state', on ? 'on' : 'off');
        setAttr(view.row, 'aria-selected', String(on));
        continue;
      }
      if (view.pageIndex !== null) {
        const page = this.pages[view.pageIndex];
        const primary = page ? this.items[page.primaryIndex] : undefined;
        if (primary && view.value) {
          const on = primary.getValue(settings) ||
            (primary.id === 'display.autoFrameRate' && settings.display.dimAfterMinutes > 0);
          setAttr(view.row, 'data-state', on ? 'on' : 'off');
          if (setText(view.value, formatMessage(locale, on ? 'status.on' : 'status.off'))) textChanged = true;
        }
        continue;
      }
      const item = view.itemIndex === null ? undefined : this.items[view.itemIndex];
      if (!item) continue;
      const copy = localizeItemText(locale, item.id, item);
      const dependency = disabledDependency(item.id, settings);
      // Show the shared prerequisite once, but keep it in each category's spoken label.
      const summary = item.id === 'smartSkip.enabled' && !settings.smartSkip.enabled
        ? formatMessage(locale, 'skip.inactive') : copy.description;
      const description = dependency ? `${summary} · ${formatMessage(locale, dependency)}` : summary;
      const textBox = view.row.children[0];
      const desc = textBox?.children[1] as HTMLElement | undefined;
      if (desc && setText(desc, dependency === 'dependency.skip' ? summary : description)) textChanged = true;
      setAttr(view.row, 'aria-label', `${copy.label}. ${description}`);
      const checked = item.getValue(settings);
      setAttr(view.row, 'data-state', checked ? 'on' : 'off');
      if ((item.kind === 'stepper' || item.kind === 'choice') && item.getDisplayValue && view.value) {
        const shown = this.valueText(item.getDisplayValue(settings, env), locale);
        if (setText(view.value, shown)) textChanged = true;
        // A choice row is a button that opens a list; only steppers carry spinbutton values.
        if (item.kind === 'choice') {
          setAttr(view.row, 'aria-label', `${copy.label}: ${shown}. ${description}`);
          continue;
        }
        setAttr(view.row, 'aria-valuetext', shown);
        const aria = item.getRange ? stepperAriaValues(item.getRange(settings)) : null;
        if (aria) {
          setAttr(view.row, 'aria-valuenow', String(aria.now));
          setAttr(view.row, 'aria-valuemin', String(aria.min));
          setAttr(view.row, 'aria-valuemax', String(aria.max));
        } else {
          for (const name of ['aria-valuenow', 'aria-valuemin', 'aria-valuemax']) {
            view.row.removeAttribute(name);
          }
        }
      } else if (item.kind !== 'action' && item.kind !== 'choice') {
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

const PAGE_ORDER: readonly string[] = Object.keys(PAGE_INFO);

/** Rows that open their page in this order, ahead of the remaining settings. */
const LEADING_ROWS: readonly string[] = [
  'smartSpeed.preferredQuality',
  'smartSpeed.preferredCodec',
  'ui.showResolution',
  'smartSpeed.audioFormat',
  'smartSpeed.audioLanguage',
  'smartSpeed.preferOriginalAudio',
];

/** Groups items by category into technology pages, in the main menu order. */
function buildPages(items: readonly FluxUISettingItem[]): FluxUIPage[] {
  const pages: Array<{ category: string; itemIndexes: number[] }> = [];
  items.forEach((item, index) => {
    const category = item.category ?? 'General';
    let page = pages.find((entry) => entry.category === category);
    if (!page) {
      page = { category, itemIndexes: [] };
      pages.push(page);
    }
    page.itemIndexes.push(index);
  });
  const pageRank = (category: string): number => {
    const rank = PAGE_ORDER.indexOf(category);
    return rank < 0 ? PAGE_ORDER.length : rank;
  };
  // Stable sorts: pages by PAGE_INFO order; in a page, pinned rows, then settings, then actions.
  pages.sort((a, b) => pageRank(a.category) - pageRank(b.category));
  const rowRank = (index: number): number => {
    const item = items[index];
    const pinned = item ? LEADING_ROWS.indexOf(item.id) : -1;
    if (pinned >= 0) return pinned;
    return LEADING_ROWS.length + (item?.kind === 'action' ? 1 : 0);
  };
  for (const page of pages) page.itemIndexes.sort((a, b) => rowRank(a) - rowRank(b));
  return pages.map(({ category, itemIndexes }) => {
    const info = (PAGE_INFO as Readonly<Record<string, FluxUIPageInfo | undefined>>)[category];
    const primaryIndex = info?.primaryId
      ? items.findIndex((item) => item.id === info.primaryId)
      : -1;
    return {
      category,
      title: info?.title ?? category,
      icon: info?.icon ?? 'generic',
      primaryIndex,
      itemIndexes,
    };
  });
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
 * tonal surfaces, a 1.03 focus scale and Material 3 switches. Colors are the Material 3 dark
 * Fidelity scheme of the logo cyan #15C3D3 (material-color-utilities 0.4.0); on the light focused
 * row, accents use its inverse primary. Text sizes follow the Material 3 type scale with 1em as
 * 16sp: title large, title medium labels, body small descriptions, label large values, label
 * medium chips and label small hints, with the weights (400 and 500, which every Android Roboto
 * has) and tracking of androidx tv-material TypeScaleTokens; chips keep no tracking so row text wraps
 * as before. A 24sp line for the label replaces 20sp, with 2sp less padding on each side
 * vertically to retain the same single-line row height. Entry and focus animate separately.
 */
export const FLUX_UI_CSS = [
  `:root{--vf-base:max(14px,min(calc(100vw / 60),calc(100vh / 33.75)));--vf-font:Roboto,"Noto Sans",sans-serif;--vf-panel:#1a2122;--vf-card:#252b2c;--vf-line:#3c494b;--vf-track:#2f3637;--vf-outline:#859395;--vf-text:#dde4e4;--vf-muted:#bbc9cb;--vf-faint:#859395;--vf-focus-bg:#dde4e4;--vf-focus-text:#2b3232;--vf-focus-muted:#3c494b;--vf-accent:#4bdfef;--vf-on-accent:#00363c;--vf-accent-soft:rgba(75,223,239,.16);--vf-focus-accent:#006972;--vf-on-focus-accent:#fff;--vf-ease:cubic-bezier(.2,0,0,1);--vf-safe-x:5vw;--vf-safe-y:5vh}`,
  // AMOLED: pure black VireoFlux surfaces only. TV client surfaces are never painted: the engine
  // shows video on a punch-through surface behind the page, so an opaque client layer hides it.
  `html[data-vireoflux-theme="amoled"]{--vf-panel:#000;--vf-card:#161d1e;--vf-line:#252b2c;--vf-track:#252b2c}`,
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
  `${O} .vf-scroll{position:absolute;inset-block:0;inset-inline-end:.3em;width:.22em;border-radius:.11em;background:var(--vf-line);pointer-events:none;opacity:0;transition:opacity .15s var(--vf-ease)}`,
  `${O} .vf-scroll[data-visible="true"]{opacity:1}`,
  `${O} .vf-scroll-thumb{width:100%;border-radius:.11em;background:var(--vf-accent)}`,
  // Rows: focus scales and inverts like the TV client's own lists; only transform and colors change.
  `${O} .vireoflux-setting-row{display:flex;align-items:center;gap:.8em;width:100%;min-height:3.4em;flex-shrink:0;margin:0;padding:.45em .8em;border:0;border-radius:1em;background:var(--vf-card);color:inherit;font:inherit;text-align:start;outline:none;cursor:pointer;transition:transform .15s var(--vf-ease),background-color .15s var(--vf-ease)}`,
  `${O} .vireoflux-setting-row:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.03)}`,
  `${O} .vf-icon{display:inline-block;flex-shrink:0;width:1.2em;height:1.2em;background:currentColor;mask:var(--vf-icon) center/contain no-repeat}`,
  // Outline at rest, filled on focus and in the header (Material 3); one rule when both are equal.
  ...(Object.keys(FLUX_ICONS) as FluxIcon[]).map((name) => {
    const icon: { readonly outline: string; readonly filled?: string } = FLUX_ICONS[name];
    const rest = `.vf-icon[data-icon="${name}"]{--vf-icon:${iconMask(icon.outline)}}`;
    return icon.filled === undefined
      ? rest
      : `${rest}${O} .vireoflux-setting-row:focus .vf-icon[data-icon="${name}"],${O} .vf-header .vf-icon[data-icon="${name}"]{--vf-icon:${iconMask(icon.filled)}}`;
  }),
  `${O} .vf-flip{transform:scaleX(-1)}`,
  `${O} .vf-icon-chip{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;width:2.1em;height:2.1em;border-radius:50%;background:var(--vf-accent-soft);color:var(--vf-accent)}`,
  `${O} .vireoflux-setting-row:focus .vf-icon-chip{background:var(--vf-focus-accent);color:var(--vf-on-focus-accent)}`,
  `${O} .vf-header .vf-icon{width:1.35em;height:1.35em;color:var(--vf-accent)}`,
  `${O} .vf-header .vf-back{color:var(--vf-muted)}`,
  `${O} .vf-row-text{display:flex;flex-direction:column;gap:.15em;flex:1;min-width:0}`,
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
  `${O} .vf-control-stepper .vf-chevron{opacity:.4}`,
  `${O} .vireoflux-setting-row:focus .vf-control-stepper .vf-chevron{opacity:.85}`,
  // Lists of options: one-line rows (48dp, Android TV one-line list) with a check on the chosen one.
  `${O} .vf-choice-row{min-height:3em}`,
  `${O} .vf-check{width:1.35em;height:1.35em;color:var(--vf-accent);visibility:hidden}`,
  `${O} .vf-choice-row[data-state="on"] .vf-check{visibility:visible}`,
  `${O} .vf-choice-row:focus .vf-check{color:var(--vf-focus-accent)}`,
  // Material 3 switch: outlined track with a small handle off, filled track with a large handle on.
  `${O} .vf-switch{position:relative;display:inline-block;box-sizing:border-box;width:2.6em;height:1.6em;border-radius:1em;border:.12em solid var(--vf-outline);background:var(--vf-track);transition:background-color .15s var(--vf-ease),border-color .15s var(--vf-ease)}`,
  `${O} .vf-knob{position:absolute;inset-block-start:50%;inset-inline-start:.28em;width:.8em;height:.8em;margin-block-start:-.4em;border-radius:50%;background:var(--vf-outline);transition:transform .15s var(--vf-ease)}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-switch{background:var(--vf-accent);border-color:var(--vf-accent)}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-knob{background:var(--vf-on-accent);transform:translateX(1.1em) scale(1.375)}`,
  `${O} .vireoflux-setting-row:focus[data-state="on"] .vf-switch{background:var(--vf-focus-accent);border-color:var(--vf-focus-accent)}`,
  `${O} .vireoflux-setting-row:focus[data-state="on"] .vf-knob{background:var(--vf-on-focus-accent)}`,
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
  `#${SKIP_TOAST_ID}{inset-block-end:calc(var(--vf-safe-y)*2.2);inset-inline-end:var(--vf-safe-x);padding:.75em 1.5em;outline:none;transition:transform .15s var(--vf-ease)}`,
  `#${SKIP_TOAST_ID}:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text);transform:scale(1.05)}`,
  // Reduce motion: the user setting also quiets the TV client; the system preference covers VireoFlux surfaces.
  `html[data-vireoflux-reduce-motion="true"] *{transition:none!important;animation:none!important}`,
  `@media (prefers-reduced-motion:reduce){${O} *,${O} .vf-panel{transition:none!important;animation:none!important}}`,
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
