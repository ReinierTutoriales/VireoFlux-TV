import { VIDEO_ID, isRecord } from '../validation/media-input.js';
import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';
import { formatMessage, type FluxMessageKey } from '../../modules/interface/flux-strings.js';

/** Resolves menu labels in the active UI language. */
export type FluxMenuLabel = (key: FluxMessageKey) => string;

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
    if (!this.originalResolve || !this.target || !VIDEO_ID.test(videoId)) {
      return false;
    }
    // The client answers false when it refuses the command; the queue then keeps its position.
    try {
      return this.originalResolve.call(this.target, { watchEndpoint: { videoId } }) !== false;
    } catch {
      return false;
    }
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
    let inDispatch = false;

    const handleSingleCommand = (candidate: Record<string, unknown>): boolean => {
      const action = extractMenuCommand(candidate);
      if (action && dispatcher.hasCommand(action.id)) {
        void dispatcher.execute(action.id, action.args, {
          source: 'ui',
        });
        return true;
      }
      if (isPlaybackSettingsPopup(candidate)) {
        injectFluxPlaybackMenuEntries(candidate, label);
      } else {
        injectFluxCardContextEntries(candidate, label);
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
      try {
        if (handleSingleCommand(cmd)) {
          return true;
        }

        const executor = cmd['commandExecutorCommand'];
        if (isRecord(executor) && Array.isArray(executor['commands'])) {
          const remaining: unknown[] = [];
          let interceptedAny = false;
          for (const sub of executor['commands']) {
            if (isRecord(sub) && handleSingleCommand(sub)) {
              interceptedAny = true;
            } else {
              remaining.push(sub);
            }
          }
          if (interceptedAny && remaining.length === 0) {
            return true;
          }
          if (interceptedAny) {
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

function collectExistingFluxIds(items: readonly unknown[]): Set<string> {
  const existingIds = new Set<string>();
  for (const item of items) {
    if (isRecord(item) && typeof item['vireofluxId'] === 'string') {
      existingIds.add(item['vireofluxId']);
    }
  }
  return existingIds;
}

function makeMenuActionItem(
  overlay: boolean,
  vireofluxId: string,
  label: string,
  action: string,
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

function injectFluxPlaybackMenuEntries(cmd: Record<string, unknown>, label: FluxMenuLabel): void {
  const popup = getPopupMenuItems(cmd);
  if (!popup) return;
  const { items, overlay } = popup;
  const existingIds = collectExistingFluxIds(items);

  const entries: readonly [string, FluxMessageKey, string][] = [
    ['vireoflux.playback.next', 'menu.next', 'flux.playback.next'],
    ['vireoflux.skip.undo', 'menu.undoSkip', 'flux.skip.undo'],
    ['vireoflux.settings.open', 'menu.settings', 'flux.ui.toggleSettings'],
  ];

  for (const [id, key, action] of entries) {
    if (!existingIds.has(id)) {
      items.push(makeMenuActionItem(overlay, id, label(key), action));
    }
  }
}

function extractContextVideoId(items: readonly unknown[]): string | null {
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
          return watch['videoId'];
        }
        const playlistEdit = endpoint['playlistEditEndpoint'];
        if (isRecord(playlistEdit) && Array.isArray(playlistEdit['actions'])) {
          for (const act of playlistEdit['actions']) {
            if (isRecord(act) && typeof act['addedVideoId'] === 'string' && VIDEO_ID.test(act['addedVideoId'])) {
              return act['addedVideoId'];
            }
          }
        }
      }
    }
  }
  return null;
}

function injectFluxCardContextEntries(cmd: Record<string, unknown>, label: FluxMenuLabel): void {
  const popup = getPopupMenuItems(cmd);
  if (!popup) return;
  const { items, overlay } = popup;
  const videoId = extractContextVideoId(items);
  if (!videoId) return;

  const existingIds = collectExistingFluxIds(items);
  if (!existingIds.has('vireoflux.queue.playNext')) {
    items.push(
      makeMenuActionItem(overlay, 'vireoflux.queue.playNext', label('menu.playNext'), 'flux.queue.playNext', {
        videoId,
      }),
    );
  }
  if (!existingIds.has('vireoflux.queue.enqueue')) {
    items.push(
      makeMenuActionItem(overlay, 'vireoflux.queue.enqueue', label('menu.enqueue'), 'flux.queue.enqueue', {
        videoId,
      }),
    );
  }
}
