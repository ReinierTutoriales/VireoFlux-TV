import {
  type ContentFilterSettings,
  isChannelId,
  MAX_HIDDEN_CHANNELS,
} from '../../core/configuration/configuration-store.js';
import { STREAM_START_OPTION } from './stream-start-guard.js';

/**
 * Option names the packaged FluxShield prune rules may gate on (`!vf-prune ... if <option>`,
 * `!vf-stream-start block if <option>`).
 * The native bridge accepts exactly this set; keep it in step with CobaltActivity.
 */
export const RESPONSE_OPTION_NAMES = [
  STREAM_START_OPTION,
  'clarity.paid-overlay',
  'clarity.end-screen',
  'clarity.signin-reminder',
  'clarity.player-extras',
  'presence.still-watching',
  'feed.shorts',
  'feed.live',
  'feed.upcoming',
  'feed.watched',
  'channel.hidden',
  'guide.hide-music',
  'guide.hide-live',
  'guide.hide-gaming',
  'guide.hide-news',
  'guide.hide-sports',
] as const;

/** Same bound the native bridge enforces before it applies or persists options. */
export const MAX_RESPONSE_OPTIONS_CHARS = 8192;

const KNOWN_NAMES: ReadonlySet<string> = new Set(RESPONSE_OPTION_NAMES);

/**
 * Encodes the user's FluxShield choices as the comma list the native prune rules read.
 * `blockStreamStart` is not a setting: the stream start guard decides it during the session.
 */
export function encodeResponseOptions(settings: ContentFilterSettings, blockStreamStart = false): string {
  const entries: string[] = [];
  if (blockStreamStart) entries.push(STREAM_START_OPTION);
  if (settings.hidePaidPromotionOverlay) entries.push('clarity.paid-overlay');
  if (settings.hideEndScreens) entries.push('clarity.end-screen');
  if (settings.hideSignInReminders) entries.push('clarity.signin-reminder');
  if (settings.hidePlayerExtras) entries.push('clarity.player-extras');
  if (settings.suppressStillWatching) entries.push('presence.still-watching');
  if (settings.hideShorts) entries.push('feed.shorts');
  if (settings.hideLive) entries.push('feed.live');
  if (settings.hideUpcoming) entries.push('feed.upcoming');
  if (settings.hideWatchedAtPercent > 0) {
    entries.push(`feed.watched=${settings.hideWatchedAtPercent}`);
  }
  for (const entry of settings.hiddenGuideEntries) entries.push(`guide.hide-${entry}`);
  if (settings.hiddenChannels.length > 0) {
    entries.push(`channel.hidden=${settings.hiddenChannels.join('|')}`);
  }
  return entries.join(',');
}

/**
 * True when `options` is empty or every entry is a known name with an optional value 0-100, or
 * for `channel.hidden` a `|`-separated list of channel ids.
 */
export function isValidResponseOptions(options: string): boolean {
  if (options === '') return true;
  if (options.length > MAX_RESPONSE_OPTIONS_CHARS) return false;
  return options.split(',').every((entry) => {
    const eq = entry.indexOf('=');
    const name = eq < 0 ? entry : entry.slice(0, eq);
    if (!KNOWN_NAMES.has(name)) return false;
    if (name === 'channel.hidden') {
      const ids = eq < 0 ? [] : entry.slice(eq + 1).split('|');
      return ids.length > 0 && ids.length <= MAX_HIDDEN_CHANNELS && ids.every(isChannelId);
    }
    if (eq < 0) return true;
    const value = entry.slice(eq + 1);
    return /^[0-9]{1,3}$/.test(value) && Number(value) <= 100;
  });
}
