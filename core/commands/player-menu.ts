import { VIDEO_ID, isRecord } from '../validation/media-input.js';
import { VIDEO_LEVELS } from '../configuration/video-quality.js';
import type { FluxMessageKey } from '../../modules/interface/flux-strings.js';

/** Resolves menu labels in the active UI language. */
export type FluxMenuLabel = (key: FluxMessageKey) => string;

/** VireoPlayTV action rows the player's settings menu runs, by row id. */
export const PLAYER_MENU_ACTIONS = ['playback.share', 'display.pictureInPicture', 'display.blackScreen'] as const;
export type PlayerMenuAction = (typeof PLAYER_MENU_ACTIONS)[number];

/** A VireoPlayTV choice row now: its stored value and its text in the active UI language. */
export interface FluxMenuState {
  readonly playerManaged?: () => boolean;
  /** Whether a playback action has something to act on now; its row is left out otherwise. */
  readonly available?: (command: 'playback.next' | 'skip.undo' | 'skip.highlight' | PlayerMenuAction) => boolean;
  /** The name an action row has in the VireoPlayTV menu. */
  readonly actionLabel?: (item: PlayerMenuAction) => string;
  readonly onPlayerLevel?: (level: string) => void;
  readonly value: (itemId: string) => string | null;
  readonly text: (itemId: string) => string | null;
  /** The saved channels as the surround toggle: on for 5.1, off for stereo, null for the video's own. */
  readonly surround?: () => boolean | null;
}

/** VireoPlayTV rows the player's settings menu opens as lists, each with its current value. */
export const PLAYER_MENU_CHOICES: ReadonlySet<string> = new Set([
  'smartSpeed.preferredQuality',
  'smartSpeed.audioFormat',
]);

/** Settings the player's own controls store: the menu lists and the surround toggle's channels. */
export const PLAYER_SETTING_CHOICES: ReadonlySet<string> = new Set([
  ...PLAYER_MENU_CHOICES,
  'smartSpeed.audioChannels',
]);

function isPlaybackSettingsPopup(cmd: Record<string, unknown>): boolean {
  const openPopup = cmd['openPopupAction'];
  return isRecord(openPopup) && openPopup['uniqueId'] === 'playback-settings';
}

interface PopupItems {
  readonly items: unknown[];
  /** TV overlay panel list (`compactLinkRenderer` items) rather than a menu renderer. */
  readonly overlay: boolean;
}

function getPopupMenuItems(cmd: Record<string, unknown>): PopupItems | null {
  const openPopup = cmd['openPopupAction'];
  if (!isRecord(openPopup)) return null;
  const popup = openPopup['popup'];
  if (!isRecord(popup)) return null;
  const panel = overlayPanel(popup);
  if (panel) {
    const content = panel['content'];
    const list = isRecord(content) ? content['overlayPanelItemListRenderer'] : undefined;
    const items = isRecord(list) ? list['items'] : undefined;
    return Array.isArray(items) ? { items, overlay: true } : null;
  }
  const menu =
    popup['overlayToastRenderer'] ?? popup['menuRenderer'] ?? popup['multiPageMenuRenderer'];
  if (!isRecord(menu)) return null;
  const items = menu['items'];
  return Array.isArray(items) ? { items, overlay: false } : null;
}

/**
 * The TV client's overlay panel: alone, or as the action panel of a two-panel overlay section
 * (`openPopupAction.popup.overlaySectionRenderer.overlay.overlayTwoPanelRenderer.actionPanel`).
 */
function overlayPanel(popup: Record<string, unknown>): Record<string, unknown> | null {
  const direct = popup['overlayPanelRenderer'];
  if (isRecord(direct)) return direct;
  const section = popup['overlaySectionRenderer'];
  const overlay = isRecord(section) ? section['overlay'] : undefined;
  const twoPanel = isRecord(overlay) ? overlay['overlayTwoPanelRenderer'] : undefined;
  const action = isRecord(twoPanel) ? twoPanel['actionPanel'] : undefined;
  const panel = isRecord(action) ? action['overlayPanelRenderer'] : undefined;
  return isRecord(panel) ? panel : null;
}

/**
 * Leading icon and trailing chevron of a TV overlay item, as the client's own `compactLinkRenderer`
 * items carry them (`icon.iconType`, `secondaryIcon.iconType`); an item without them renders with
 * no icon column and is misaligned with the client's rows.
 */
interface MenuItemLook {
  readonly icon: string;
  readonly opensPanel: boolean;
  /** Second line under the title, as the client's Quality and Speed rows show their value. */
  readonly subtitle?: string;
}

function makeMenuActionItem(
  overlay: boolean,
  vireoplayId: string,
  label: string,
  action: string,
  look: MenuItemLook,
  parameters?: Record<string, unknown>,
): Record<string, unknown> {
  const flux = {
    signalAction: {
      customAction: {
        action,
        ...(parameters !== undefined ? { parameters } : {}),
      },
    },
  };
  if (overlay) {
    // The client's own overlay items close the panel with a CLOSE_POPUP signal; the Flux action
    // is taken out of the executor by the wrapper and the close goes to the client.
    return {
      vireoplayId,
      compactLinkRenderer: {
        title: { simpleText: label },
        ...(look.subtitle ? { subtitle: { simpleText: look.subtitle } } : {}),
        icon: { iconType: look.icon },
        ...(look.opensPanel ? { secondaryIcon: { iconType: 'CHEVRON_RIGHT' } } : {}),
        serviceEndpoint: {
          commandExecutorCommand: { commands: [{ signalAction: { signal: 'CLOSE_POPUP' } }, flux] },
        },
      },
    };
  }
  return {
    vireoplayId,
    menuNavigationItemRenderer: {
      text: { simpleText: label },
      navigationEndpoint: flux,
    },
  };
}

// Icon names from the TV client's own icon table (kabuki 20261216).
const PLAYBACK_ENTRIES = [
  ['vireoplay.choice.quality', 'menu.maxQuality', 'flux.ui.openChoice', { icon: 'VIDEO_QUALITY', opensPanel: true }],
  ['vireoplay.choice.audio', 'menu.audioFormat', 'flux.ui.openChoice', { icon: 'AUDIOTRACK', opensPanel: true }],
  ['vireoplay.playback.next', 'menu.next', 'flux.playback.next', { icon: 'SKIP_NEXT', opensPanel: false }],
  ['vireoplay.skip.highlight', 'menu.highlight', 'flux.skip.highlight', { icon: 'SKIP_NEXT', opensPanel: false }],
  ['vireoplay.skip.undo', 'menu.undoSkip', 'flux.skip.undo', { icon: 'UNDO', opensPanel: false }],
  ['vireoplay.settings.open', 'menu.settings', 'flux.ui.toggleSettings', { icon: 'SETTINGS', opensPanel: true }],
] as const;
const QUEUE_ENTRIES = [
  ['vireoplay.queue.playNext', 'menu.playNext', 'flux.queue.playNext', { icon: 'SKIP_NEXT', opensPanel: false }],
  ['vireoplay.queue.enqueue', 'menu.enqueue', 'flux.queue.enqueue', { icon: 'ADD_TO_PLAYLIST', opensPanel: false }],
] as const;
const CHOICE_ROWS: Readonly<Record<string, string>> = {
  'vireoplay.choice.quality': 'smartSpeed.preferredQuality',
  'vireoplay.choice.audio': 'smartSpeed.audioFormat',
};
// VireoPlayTV actions with a row of their own in the VireoPlayTV menu: the row's name there and the
// module it belongs to. These icon names still need a check on the TV.
const ACTION_ROWS: readonly (readonly [string, PlayerMenuAction, MenuItemLook])[] = [
  ['vireoplay.action.share', 'playback.share', { icon: 'OPEN_IN_NEW', opensPanel: false, subtitle: 'FluxShare' }],
  ['vireoplay.action.pictureInPicture', 'display.pictureInPicture', { icon: 'TV', opensPanel: false, subtitle: 'FluxDisplay' }],
  ['vireoplay.action.screenOff', 'display.blackScreen', { icon: 'EYE_OFF', opensPanel: false, subtitle: 'FluxDim' }],
];
const MENU_IDS = new Set<string>([...PLAYBACK_ENTRIES, ...QUEUE_ENTRIES, ...ACTION_ROWS].map(([id]) => id));

// The client reuses popup commands across titles. Edit only the forwarded player popup,
// including its nested setting endpoints. Never clone the playback context or media feed.
export function preparePopup(
  cmd: Record<string, unknown>, label: FluxMenuLabel, settings?: FluxMenuState,
): Record<string, unknown> {
  const action = cmd['openPopupAction'];
  const id = isRecord(action) ? action['uniqueId'] : undefined;
  const selector = id === 'quality-selector' || id === 'audio-overlay';
  if (settings && (selector || id === 'playback-settings')) {
    const menu = settings.playerManaged?.() ? undefined : settings;
    if (selector && !menu) return cmd;
    const popup = getPopupMenuItems(cmd);
    if (!popup || popup.items.length > 128) return cmd;
    try {
      const copy = { ...cmd, openPopupAction: structuredClone(action) };
      if (selector && menu) adoptPlayerLists(copy, menu);
      else injectMenuEntries(copy, label, menu, settings);
      return copy;
    } catch {
      // Unknown or non-serializable client controls stay native.
      return cmd;
    }
  }
  injectMenuEntries(cmd, label, settings, settings);
  return cmd;
}

function injectMenuEntries(cmd: Record<string, unknown>, label: FluxMenuLabel, menu?: FluxMenuState,
  { available, actionLabel }: Pick<FluxMenuState, 'available' | 'actionLabel'> = {}): void {
  const popup = getPopupMenuItems(cmd);
  if (!popup || !Object.isExtensible(popup.items)) return;
  const { items, overlay } = popup;
  // The client can reuse the same list for a different tile or language.
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (isRecord(item) && typeof item['vireoplayId'] === 'string' && MENU_IDS.has(item['vireoplayId'])) {
      items.splice(i, 1);
    }
  }
  const playback = isPlaybackSettingsPopup(cmd);
  const videoId = playback ? null : extractContextVideoId(items);
  if (!playback && !videoId) return;
  const parameters = videoId ? { videoId } : undefined;
  // The player's own Quality row, when present, becomes the single quality row.
  const ownQuality = playback && overlay && menu !== undefined && adoptQualityRow(items, menu);
  for (const [id, key, action, look] of playback ? PLAYBACK_ENTRIES : QUEUE_ENTRIES) {
    if ((id === 'vireoplay.playback.next' && available?.('playback.next') === false) ||
        (id === 'vireoplay.skip.highlight' && available?.('skip.highlight') !== true) ||
        (id === 'vireoplay.skip.undo' && available?.('skip.undo') === false)) continue;
    if (id === 'vireoplay.settings.open' && actionLabel) {
      for (const [rowId, item, rowLook] of ACTION_ROWS) {
        if (available?.(item) !== true) continue;
        items.push(makeMenuActionItem(overlay, rowId, actionLabel(item), 'flux.ui.runAction', rowLook, { item }));
      }
    }
    const item = CHOICE_ROWS[id];
    if (item) {
      // The list rows exist only in the overlay panel; the value is read each time the menu opens.
      if (!overlay || !menu || (ownQuality && item === QUALITY_ITEM)) continue;
      const subtitle = menu.text(item);
      items.push(makeMenuActionItem(overlay, id, label(key), action, subtitle ? { ...look, subtitle } : look, { item }));
      continue;
    }
    items.push(makeMenuActionItem(overlay, id, label(key), action, look, parameters));
  }
}

export const QUALITY_ITEM = 'smartSpeed.preferredQuality';
const AUDIO_ITEM = 'smartSpeed.audioFormat';
const LEVEL_BY_API = new Map<string, string>(VIDEO_LEVELS.map(([, label, api]) => [api, label]));
const LEVEL_HEIGHT = new Map<string, number>(VIDEO_LEVELS.map(([height, label]) => [label, height]));
// Icons the client gives its Quality row from the playing level (kabuki 20261216).
const QUALITY_ROW_ICONS = new Set(['VIDEO_QUALITY_8K', 'VIDEO_QUALITY_4K', 'VIDEO_QUALITY', 'VIDEO_QUALITY_SD']);
// A row of the player's own quality list and the VireoPlayTV value it names, HDR included.
const LISTED_LEVELS = new WeakMap<object, string>();

export function isAudioPanelReopen(cmd: unknown): boolean {
  const overlay = isRecord(cmd) ? cmd['openClientOverlayAction'] : undefined;
  return isRecord(overlay) && overlay['type'] === 'CLIENT_OVERLAY_TYPE_AUDIO';
}

/** Commands of an item's `commandExecutorCommand`, or an empty list. */
function executorCommands(endpoint: unknown): unknown[] {
  const executor = isRecord(endpoint) ? endpoint['commandExecutorCommand'] : undefined;
  const commands = isRecord(executor) ? executor['commands'] : undefined;
  return Array.isArray(commands) ? commands : [];
}
/** The `settingDatas` entry of a client setting command for `item`, or null. */
function clientSetting(cmd: unknown, item: string): Record<string, unknown> | null {
  if (!isRecord(cmd)) return null;
  const endpoint = cmd['setClientSettingEndpoint'];
  const datas = isRecord(endpoint) ? endpoint['settingDatas'] : undefined;
  if (!Array.isArray(datas)) return null;
  for (const data of datas) {
    const name = isRecord(data) ? data['clientSettingEnum'] : undefined;
    if (isRecord(name) && name['item'] === item) return data as Record<string, unknown>;
  }
  return null;
}

function playerLevel(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed['quality'] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A player setting that maps to a VireoPlayTV choice. The quality list and remote control send
 * `PLAYBACK_QUALITY` as `{"quality","formatId"}` JSON or as a bare level; the audio panel sends
 * `USER_AUDIO_51_PREFERENCE` as a boolean, which still reaches the player.
 */
export function playerSettingChoice(
  cmd: Record<string, unknown>,
  menu: FluxMenuState | undefined,
): { item: string; value: string } | null {
  if (!menu) return null;
  const quality = clientSetting(cmd, 'PLAYBACK_QUALITY');
  if (quality && typeof quality['stringValue'] === 'string') {
    const listed = LISTED_LEVELS.get(quality);
    if (listed) return { item: QUALITY_ITEM, value: listed };
    // Another level (`auto` from a remote control) stays with the player for this video.
    const api = playerLevel(quality['stringValue']);
    const level = typeof api === 'string' ? LEVEL_BY_API.get(api) : undefined;
    if (!level) return null;
    const hdr = menu.value(QUALITY_ITEM)?.endsWith('-hdr') === true;
    return { item: QUALITY_ITEM, value: hdr ? `${level}-hdr` : level };
  }
  const surround = clientSetting(cmd, 'USER_AUDIO_51_PREFERENCE');
  if (surround && typeof surround['boolValue'] === 'boolean') {
    return { item: 'smartSpeed.audioChannels', value: surround['boolValue'] ? '5.1' : 'stereo' };
  }
  return null;
}

/**
 * The client's Quality row in the playback settings panel opens the VireoPlayTV list and shows the
 * saved quality, so the panel has one quality row. Returns false when the panel has no such row.
 */
function adoptQualityRow(items: unknown[], menu: FluxMenuState): boolean {
  for (const item of items) {
    const renderer = isRecord(item) ? item['compactLinkRenderer'] : undefined;
    if (!isRecord(renderer) || (isRecord(item) && typeof item['vireoplayId'] === 'string')) continue;
    const icon = renderer['icon'];
    const overlay = isRecord(renderer['serviceEndpoint'])
      ? renderer['serviceEndpoint']['openClientOverlayAction'] : undefined;
    const isQuality = (isRecord(overlay) && overlay['type'] === 'CLIENT_OVERLAY_TYPE_VIDEO_QUALITY') ||
      (isRecord(icon) && QUALITY_ROW_ICONS.has(String(icon['iconType'])));
    if (!isQuality) continue;
    const text = menu.text(QUALITY_ITEM);
    if (text) renderer['subtitle'] = { simpleText: text };
    renderer['serviceEndpoint'] = {
      commandExecutorCommand: {
        commands: [
          { signalAction: { signal: 'CLOSE_POPUP' } },
          { signalAction: { customAction: { action: 'flux.ui.openChoice', parameters: { item: QUALITY_ITEM } } } },
        ],
      },
    };
    return true;
  }
  return false;
}

/** The client's own quality list and audio panel, showing the saved choices. */
function adoptPlayerLists(cmd: Record<string, unknown>, menu: FluxMenuState): void {
  const openPopup = cmd['openPopupAction'];
  const id = isRecord(openPopup) ? openPopup['uniqueId'] : undefined;
  if (id !== 'quality-selector' && id !== 'audio-overlay') return;
  const popup = getPopupMenuItems(cmd);
  if (!popup?.overlay || !Object.isExtensible(popup.items)) return;
  if (id === 'quality-selector') adoptQualityList(cmd, popup.items, menu);
  else adoptSurroundRow(popup.items, menu);
}

/**
 * Numbered levels only, the saved one checked. A row keeps its own command, so the player still
 * gets the exact format it lists; the wrapper stores the row's level, HDR included.
 */
function adoptQualityList(cmd: Record<string, unknown>, items: unknown[], menu: FluxMenuState): void {
  const automatic: number[] = [];
  const rows: { renderer: Record<string, unknown>; value: string }[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const renderer = isRecord(item) ? item['compactLinkRenderer'] : undefined;
    if (!isRecord(renderer)) continue;
    const setting = executorCommands(renderer['serviceEndpoint'])
      .map((sub) => clientSetting(sub, 'PLAYBACK_QUALITY')).find((data) => data !== null);
    if (!setting) continue; // A level offered only with a subscription keeps its own endpoint.
    const title = renderer['title'];
    const text = isRecord(title) && typeof title['simpleText'] === 'string' ? title['simpleText'] : '';
    const match = /^(\d{3,4})p/.exec(text);
    const level = match ? `${match[1]}p` : undefined;
    if (!level || !LEVEL_HEIGHT.has(level)) {
      // Preserve unfamiliar options. Remove Auto only alongside a usable numbered choice.
      if (playerLevel(setting['stringValue']) === 'auto') automatic.push(i);
      continue;
    }
    const value = /\bHDR\b/.test(text) ? `${level}-hdr` : level;
    LISTED_LEVELS.set(setting, value);
    delete renderer['subtitle'];
    rows.unshift({ renderer, value });
  }
  if (!rows.length) return;
  for (const index of automatic) items.splice(index, 1);
  // The saved level, or else the highest listed level below it, which is the one requested.
  const current = menu.value(QUALITY_ITEM) ?? '';
  const height = LEVEL_HEIGHT.get(current.replace(/-hdr$/, '')) ?? 0;
  let chosen = rows.findIndex((row) => row.value === current);
  if (chosen < 0) {
    const fallback = VIDEO_LEVELS.find(([lines, level]) => lines <= height &&
      rows.some((row) => row.value === level || row.value === level + '-hdr'));
    if (fallback) {
      const level = fallback[1];
      chosen = rows.findIndex((row) => row.value === (current.endsWith('-hdr') ? level + '-hdr' : level));
      if (chosen < 0) chosen = rows.findIndex((row) => row.value.replace(/-hdr$/, '') === level);
    }
  }
  rows.forEach((row, index) => {
    row.renderer['secondaryIcon'] = { iconType: index === chosen ? 'CHECK' : 'RADIO_BUTTON_UNCHECKED' };
  });
  const selected = chosen >= 0
    ? items.findIndex((item) => isRecord(item) && item['compactLinkRenderer'] === rows[chosen]?.renderer) : -1;
  const popup = isRecord(cmd['openPopupAction']) ? cmd['openPopupAction']['popup'] : undefined;
  const panel = isRecord(popup) ? overlayPanel(popup) : null;
  const list = panel && isRecord(panel['content']) ? panel['content']['overlayPanelItemListRenderer'] : undefined;
  if (isRecord(list) && selected >= 0) list['selectedIndex'] = selected;
}

function adoptSurroundRow(items: unknown[], menu: FluxMenuState): void {
  const on = menu.surround?.() ?? null;
  if (on === null) return; // The video's own channels: the player's toggle shows its own state.
  for (const item of items) {
    const renderer = isRecord(item) ? item['compactLinkRenderer'] : undefined;
    if (!isRecord(renderer)) continue;
    const setting = executorCommands(renderer['serviceEndpoint'])
      .map((sub) => clientSetting(sub, 'USER_AUDIO_51_PREFERENCE')).find((data) => data !== null);
    if (!setting) continue;
    setting['boolValue'] = !on;
    renderer['secondaryIcon'] = { iconType: on ? 'CHECK_BOX' : 'CHECK_BOX_OUTLINE_BLANK' };
    const text = menu.text(AUDIO_ITEM);
    if (text) renderer['subtitle'] = { simpleText: text };
    return;
  }
}

function extractContextVideoId(items: readonly unknown[]): string | null {
  let videoId: string | null = null;
  for (const item of items) {
    if (!isRecord(item)) continue;
    for (const rendererKey of [
      'compactLinkRenderer',
      'menuNavigationItemRenderer',
      'menuServiceItemRenderer',
    ]) {
      const renderer = item[rendererKey];
      if (!isRecord(renderer)) continue;
      for (const endpointKey of ['navigationEndpoint', 'serviceEndpoint', 'command']) {
        const endpoint = renderer[endpointKey];
        if (!isRecord(endpoint)) continue;
        const watch = endpoint['watchEndpoint'];
        if (isRecord(watch) && typeof watch['videoId'] === 'string' && VIDEO_ID.test(watch['videoId'])) {
          if (videoId && videoId !== watch['videoId']) return null;
          videoId = watch['videoId'];
        }
        const playlistEdit = endpoint['playlistEditEndpoint'];
        if (isRecord(playlistEdit) && Array.isArray(playlistEdit['actions'])) {
          for (const act of playlistEdit['actions']) {
            if (isRecord(act) && typeof act['addedVideoId'] === 'string' && VIDEO_ID.test(act['addedVideoId'])) {
              if (videoId && videoId !== act['addedVideoId']) return null;
              videoId = act['addedVideoId'];
            }
          }
        }
      }
    }
  }
  return videoId;
}
