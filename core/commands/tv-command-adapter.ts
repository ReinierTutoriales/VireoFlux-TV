import { VIDEO_ID, isRecord } from '../validation/media-input.js';
import { VIDEO_LEVELS } from '../configuration/video-quality.js';
import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';
import { formatMessage, type FluxMessageKey } from '../../modules/interface/flux-strings.js';

/** Resolves menu labels in the active UI language. */
export type FluxMenuLabel = (key: FluxMessageKey) => string;

/** A VireoFlux choice row now: its stored value and its text in the active UI language. */
export interface FluxMenuState {
  readonly playerManaged?: () => boolean;
  readonly onPlayerLevel?: (level: string) => void;
  readonly value: (itemId: string) => string | null;
  readonly text: (itemId: string) => string | null;
  /** The saved channels as the surround toggle: on for 5.1, off for stereo, null for the video's own. */
  readonly surround?: () => boolean | null;
}

/** VireoFlux rows the player's settings menu opens as lists, each with its current value. */
export const PLAYER_MENU_CHOICES: ReadonlySet<string> = new Set([
  'smartSpeed.preferredQuality',
  'smartSpeed.audioFormat',
]);

/** Settings the player's own controls store: the menu lists and the surround toggle's channels. */
export const PLAYER_SETTING_CHOICES: ReadonlySet<string> = new Set([
  ...PLAYER_MENU_CHOICES,
  'smartSpeed.audioChannels',
]);

const ENGLISH_LABEL: FluxMenuLabel = (key) => formatMessage('en', key);

interface TvResolveTarget {
  resolveCommand?: (cmd: Record<string, unknown>, context?: unknown) => unknown;
}

interface TvWindowShape extends Window {
  _yttv?: Record<string, { instance?: TvResolveTarget } | undefined>;
}

const MAX_ATTACH_RETRIES = 5;
const ATTACH_RETRY_MS = 100;
// The TV dispatcher is a host boundary, not a general Flux command entry point.
const MENU_COMMANDS = new Set([
  'playback.next',
  'skip.undo',
  'ui.toggleSettings',
  'ui.openChoice',
  'ui.setChoice',
  'queue.playNext',
  'queue.enqueue',
]);

/**
 * Isolated per-document compatibility adapter connecting FluxCommandDispatcher to the active
 * TV surface's command dispatcher with bounded startup retry, subcommand inspection,
 * playback-settings injection, and media-card context menu queue actions.
 */
export class TvCommandAdapter implements CompatibilityAdapter {
  public readonly id = 'tv-command-adapter';

  private target: TvResolveTarget | null = null;
  private originalResolve: ((cmd: Record<string, unknown>, context?: unknown) => unknown) | null =
    null;
  private wrappedResolve: ((cmd: Record<string, unknown>, context?: unknown) => unknown) | null =
    null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retriesRemaining = MAX_ATTACH_RETRIES;
  private readonly attachController = new AbortController();
  private disposed = false;

  public constructor(
    doc: Document,
    private readonly dispatcher: FluxCommandDispatcher,
    private readonly label: FluxMenuLabel = ENGLISH_LABEL,
    private readonly onPlaylist?: () => void,
    private readonly menu?: FluxMenuState,
  ) {
    const view = doc.defaultView as TvWindowShape | null;
    if (!view) {
      return;
    }
    if (this.attachOnce(view)) {
      return;
    }
    const onSignal = (): void => {
      if (!this.disposed && !this.isAttached() && this.attachOnce(view)) {
        this.stopAttaching();
      }
    };
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('DOMContentLoaded', onSignal, {
        once: true,
        signal: this.attachController.signal,
      });
    }
    if (typeof view.addEventListener === 'function') {
      view.addEventListener('load', onSignal, {
        once: true,
        signal: this.attachController.signal,
      });
      // The TV client creates its command dispatcher during startup, at a time that varies by
      // device; a remote key is the last chance before any menu can open.
      view.addEventListener('keydown', onSignal, {
        capture: true,
        passive: true,
        signal: this.attachController.signal,
      });
    }
    this.tryAttach(view);
  }

  public isAttached(): boolean {
    return this.target !== null && this.originalResolve !== null;
  }

  public dispatchWatchVideo(videoId: string): boolean {
    return VIDEO_ID.test(videoId) && this.navigate({ watchEndpoint: { videoId } });
  }

  public dispatchSearch(query: string): boolean {
    return query.trim().length > 0 && query.length <= 150 && this.navigate({ searchEndpoint: { query } });
  }

  private navigate(command: Record<string, unknown>): boolean {
    if (!this.originalResolve || !this.target) return false;
    // The client answers false when it refuses the command; the queue then keeps its position.
    try {
      return this.originalResolve.call(this.target, command) !== false;
    } catch {
      return false;
    }
  }

  /**
   * Reloads the current page and the side menu with the client's own refresh signal, the one its
   * side menu sends (`SOFT_RELOAD_PAGE` with target `left_nav`), so responses are fetched again.
   */
  public refreshPage(): boolean {
    return this.navigate({
      signalServiceEndpoint: {
        signal: 'CLIENT_SIGNAL',
        actions: [{ signalAction: { signal: 'SOFT_RELOAD_PAGE', targetId: 'left_nav' } }],
      },
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.stopAttaching();
    if (this.target && this.originalResolve && this.target.resolveCommand === this.wrappedResolve) {
      this.target.resolveCommand = this.originalResolve;
    }
    this.target = null;
    this.originalResolve = null;
    this.wrappedResolve = null;
  }

  private stopAttaching(): void {
    this.attachController.abort();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private tryAttach(view: TvWindowShape): void {
    if (this.disposed || this.isAttached()) {
      return;
    }
    if (this.attachOnce(view)) {
      this.stopAttaching();
      return;
    }
    if (this.retriesRemaining > 0) {
      this.retriesRemaining -= 1;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.tryAttach(view);
      }, ATTACH_RETRY_MS);
    }
  }

  private attachOnce(view: TvWindowShape): boolean {
    const registry = view._yttv;
    if (!registry || typeof registry !== 'object') {
      return false;
    }

    for (const key of Object.keys(registry)) {
      const entry = registry[key];
      const instance = entry?.instance;
      if (instance && typeof instance.resolveCommand === 'function') {
        this.target = instance;
        this.originalResolve = instance.resolveCommand;
        break;
      }
    }

    if (!this.target || !this.originalResolve) {
      return false;
    }

    const orig = this.originalResolve;
    const dispatcher = this.dispatcher;
    const label = this.label;
    const settings = this.menu;
    const target = this.target;
    let inDispatch = false;
    // The choice a player setting started in this command, until it is stored.
    let pendingChoice: Promise<unknown> | null = null;

    const handleSingleCommand = (candidate: Record<string, unknown>): boolean => {
      const watch = candidate['watchEndpoint'];
      if (isRecord(watch) && watch['playlistId']) this.onPlaylist?.();
      const action = extractMenuCommand(candidate);
      if (action && dispatcher.hasCommand(action.id)) {
        void dispatcher.execute(action.id, action.args, {
          source: 'ui',
        });
        return true;
      }
      // The player's own quality and surround choices write the same stored preferences.
      const menu = settings?.playerManaged?.() ? undefined : settings;
      const choice = playerSettingChoice(candidate, menu);
      if (choice && dispatcher.hasCommand('ui.setChoice')) {
        // Record a portable preference but let the original formatId reach this player unchanged.
        if (choice.item === QUALITY_ITEM) menu?.onPlayerLevel?.(choice.value.replace(/-hdr$/, ''));
        pendingChoice = dispatcher.execute('ui.setChoice', choice, { source: 'ui' });
      }
      if (candidate['openPopupAction']) {
        if (menu) adoptPlayerLists(candidate, menu);
        injectMenuEntries(candidate, label, menu);
      }
      return false;
    };

    const wrapped = function (
      this: unknown,
      cmd: Record<string, unknown>,
      context?: unknown,
    ): unknown {
      if (inDispatch || !cmd || typeof cmd !== 'object') {
        return orig.call(this, cmd, context);
      }

      inDispatch = true;
      pendingChoice = null;
      try {
        if (handleSingleCommand(cmd)) {
          return true;
        }

        const executor = cmd['commandExecutorCommand'];
        if (isRecord(executor) && Array.isArray(executor['commands'])) {
          const commands = executor['commands'];
          let remaining: unknown[] | undefined;
          for (let index = 0; index < commands.length; index++) {
            const sub = commands[index];
            // Set by handleSingleCommand on an earlier subcommand.
            const pending = pendingChoice as Promise<unknown> | null;
            if (pending && isAudioPanelReopen(sub)) {
              // The audio panel reopens to show the new value, so it waits until it is stored.
              void pending.then(() => orig.call(target, sub as Record<string, unknown>));
              remaining ??= commands.slice(0, index);
            } else if (isRecord(sub) && handleSingleCommand(sub)) {
              remaining ??= commands.slice(0, index);
            } else {
              remaining?.push(sub);
            }
          }
          if (remaining?.length === 0) {
            return true;
          }
          if (remaining) {
            // Forward a copy: the endpoint belongs to a menu item that can be pressed again.
            return orig.call(
              this,
              { ...cmd, commandExecutorCommand: { ...executor, commands: remaining } },
              context,
            );
          }
        }

        return orig.call(this, cmd, context);
      } finally {
        inDispatch = false;
      }
    };

    this.wrappedResolve = wrapped;
    this.target.resolveCommand = wrapped;
    return true;
  }
}

function extractMenuCommand(cmd: Record<string, unknown>): { id: string; args: unknown } | null {
  const signal = cmd['signalAction'];
  if (!isRecord(signal)) return null;
  const custom = signal['customAction'];
  if (!isRecord(custom)) return null;
  const action = custom['action'];
  if (typeof action !== 'string' || !action.startsWith('flux.')) return null;
  const id = action.slice(5);
  return MENU_COMMANDS.has(id) ? { id, args: custom['parameters'] } : null;
}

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
  vireofluxId: string,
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
      vireofluxId,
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
    vireofluxId,
    menuNavigationItemRenderer: {
      text: { simpleText: label },
      navigationEndpoint: flux,
    },
  };
}

// Icon names from the TV client's own icon table (kabuki 20261216).
const PLAYBACK_ENTRIES = [
  ['vireoflux.choice.quality', 'menu.maxQuality', 'flux.ui.openChoice', { icon: 'VIDEO_QUALITY', opensPanel: true }],
  ['vireoflux.choice.audio', 'menu.audioFormat', 'flux.ui.openChoice', { icon: 'AUDIOTRACK', opensPanel: true }],
  ['vireoflux.playback.next', 'menu.next', 'flux.playback.next', { icon: 'SKIP_NEXT', opensPanel: false }],
  ['vireoflux.skip.undo', 'menu.undoSkip', 'flux.skip.undo', { icon: 'UNDO', opensPanel: false }],
  ['vireoflux.settings.open', 'menu.settings', 'flux.ui.toggleSettings', { icon: 'SETTINGS', opensPanel: true }],
] as const;
const QUEUE_ENTRIES = [
  ['vireoflux.queue.playNext', 'menu.playNext', 'flux.queue.playNext', { icon: 'SKIP_NEXT', opensPanel: false }],
  ['vireoflux.queue.enqueue', 'menu.enqueue', 'flux.queue.enqueue', { icon: 'ADD_TO_PLAYLIST', opensPanel: false }],
] as const;
const MENU_IDS = new Set<string>([...PLAYBACK_ENTRIES, ...QUEUE_ENTRIES].map(([id]) => id));
const CHOICE_ROWS: Readonly<Record<string, string>> = {
  'vireoflux.choice.quality': 'smartSpeed.preferredQuality',
  'vireoflux.choice.audio': 'smartSpeed.audioFormat',
};

function injectMenuEntries(cmd: Record<string, unknown>, label: FluxMenuLabel, menu?: FluxMenuState): void {
  const popup = getPopupMenuItems(cmd);
  if (!popup || !Object.isExtensible(popup.items)) return;
  const { items, overlay } = popup;
  // The client can reuse the same list for a different tile or language.
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (isRecord(item) && typeof item['vireofluxId'] === 'string' && MENU_IDS.has(item['vireofluxId'])) {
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

const QUALITY_ITEM = 'smartSpeed.preferredQuality';
const AUDIO_ITEM = 'smartSpeed.audioFormat';
const LEVEL_BY_API = new Map<string, string>(VIDEO_LEVELS.map(([, label, api]) => [api, label]));
const LEVEL_HEIGHT = new Map<string, number>(VIDEO_LEVELS.map(([height, label]) => [label, height]));
// Icons the client gives its Quality row from the playing level (kabuki 20261216).
const QUALITY_ROW_ICONS = new Set(['VIDEO_QUALITY_8K', 'VIDEO_QUALITY_4K', 'VIDEO_QUALITY', 'VIDEO_QUALITY_SD']);
// A row of the player's own quality list and the VireoFlux value it names, HDR included.
const LISTED_LEVELS = new WeakMap<object, string>();

function isAudioPanelReopen(cmd: unknown): boolean {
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

/**
 * A player setting that maps to a VireoFlux choice. The quality list and remote control send
 * `PLAYBACK_QUALITY` as `{"quality","formatId"}` JSON or as a bare level; the audio panel sends
 * `USER_AUDIO_51_PREFERENCE` as a boolean, which still reaches the player.
 */
function playerSettingChoice(
  cmd: Record<string, unknown>,
  menu: FluxMenuState | undefined,
): { item: string; value: string } | null {
  if (!menu) return null;
  const quality = clientSetting(cmd, 'PLAYBACK_QUALITY');
  if (quality && typeof quality['stringValue'] === 'string') {
    let api: unknown = quality['stringValue'];
    try {
      const parsed: unknown = JSON.parse(quality['stringValue']);
      if (isRecord(parsed)) api = parsed['quality'];
    } catch {
      // A bare level name.
    }
    const listed = LISTED_LEVELS.get(quality);
    if (listed) return { item: QUALITY_ITEM, value: listed };
    // Another level (`auto` from a remote control) stays with the player for this video.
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
 * The client's Quality row in the playback settings panel opens the VireoFlux list and shows the
 * saved quality, so the panel has one quality row. Returns false when the panel has no such row.
 */
function adoptQualityRow(items: unknown[], menu: FluxMenuState): boolean {
  for (const item of items) {
    const renderer = isRecord(item) ? item['compactLinkRenderer'] : undefined;
    if (!isRecord(renderer) || (isRecord(item) && typeof item['vireofluxId'] === 'string')) continue;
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
      // No Automatic entry, as in the VireoFlux list.
      items.splice(i, 1);
      continue;
    }
    const value = /\bHDR\b/.test(text) ? `${level}-hdr` : level;
    LISTED_LEVELS.set(setting, value);
    delete renderer['subtitle'];
    rows.unshift({ renderer, value });
  }
  // The saved level, or else the highest listed level below it, which is the one requested.
  const current = menu.value(QUALITY_ITEM) ?? '';
  const height = LEVEL_HEIGHT.get(current.replace(/-hdr$/, '')) ?? 0;
  let chosen = rows.findIndex((row) => row.value === current);
  if (chosen < 0) chosen = rows.findIndex((row) => (LEVEL_HEIGHT.get(row.value.replace(/-hdr$/, '')) ?? 0) <= height);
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
