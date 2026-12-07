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
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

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
      if (!this.disposed && !this.isAttached()) {
        this.attachOnce(view);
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
      view.addEventListener('yt-navigate-finish', onSignal, {
        signal: this.attachController.signal,
      });
    }
    this.tryAttach(view);
  }

  public isAttached(): boolean {
    return this.target !== null && this.originalResolve !== null;
  }

  public dispatchWatchVideo(videoId: string): boolean {
    if (!this.originalResolve || !this.target || !VIDEO_ID_RE.test(videoId)) {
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
    this.attachController.abort();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.target && this.originalResolve && this.target.resolveCommand === this.wrappedResolve) {
      this.target.resolveCommand = this.originalResolve;
    }
    this.target = null;
    this.originalResolve = null;
    this.wrappedResolve = null;
  }

  private tryAttach(view: TvWindowShape): void {
    if (this.disposed) {
      return;
    }
    if (this.attachOnce(view)) {
      this.attachController.abort();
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
      const customActionName = extractCustomActionName(candidate);
      if (customActionName && dispatcher.hasCommand(customActionName)) {
        void dispatcher.execute(customActionName, extractCustomActionArgs(candidate), {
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
            executor['commands'] = remaining;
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

function extractCustomActionName(cmd: Record<string, unknown>): string | null {
  const direct = cmd['fluxCommand'];
  if (typeof direct === 'string' && direct.length > 0) {
    return direct;
  }
  const signal = cmd['signalAction'];
  if (isRecord(signal) && isRecord(signal['customAction'])) {
    const action = signal['customAction']['action'];
    if (typeof action === 'string' && action.startsWith('flux.')) {
      return action.slice(5);
    }
  }
  return null;
}

function extractCustomActionArgs(cmd: Record<string, unknown>): unknown {
  if ('fluxArgs' in cmd) {
    return cmd['fluxArgs'];
  }
  const signal = cmd['signalAction'];
  if (isRecord(signal) && isRecord(signal['customAction'])) {
    return signal['customAction']['parameters'];
  }
  return undefined;
}

function isPlaybackSettingsPopup(cmd: Record<string, unknown>): boolean {
  const openPopup = cmd['openPopupAction'];
  return isRecord(openPopup) && openPopup['uniqueId'] === 'playback-settings';
}

function getPopupMenuItems(cmd: Record<string, unknown>): unknown[] | null {
  const openPopup = cmd['openPopupAction'];
  if (!isRecord(openPopup)) return null;
  const popup = openPopup['popup'];
  if (!isRecord(popup)) return null;
  const menu =
    popup['overlayToastRenderer'] ?? popup['menuRenderer'] ?? popup['multiPageMenuRenderer'];
  if (!isRecord(menu)) return null;
  const items = menu['items'];
  return Array.isArray(items) ? items : null;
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
  vireofluxId: string,
  label: string,
  action: string,
  parameters?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    vireofluxId,
    menuNavigationItemRenderer: {
      text: { simpleText: label },
      navigationEndpoint: {
        signalAction: {
          customAction: {
            action,
            ...(parameters !== undefined ? { parameters } : {}),
          },
        },
      },
    },
  };
}

function injectFluxPlaybackMenuEntries(cmd: Record<string, unknown>, label: FluxMenuLabel): void {
  const items = getPopupMenuItems(cmd);
  if (!items) return;
  const existingIds = collectExistingFluxIds(items);

  const entries: readonly [string, FluxMessageKey, string][] = [
    ['vireoflux.speed.step', 'menu.speed', 'flux.speed.stepUp'],
    ['vireoflux.playback.next', 'menu.next', 'flux.playback.next'],
    ['vireoflux.skip.undo', 'menu.undoSkip', 'flux.skip.undo'],
    ['vireoflux.settings.open', 'menu.settings', 'flux.ui.toggleSettings'],
  ];

  for (const [id, key, action] of entries) {
    if (!existingIds.has(id)) {
      items.push(makeMenuActionItem(id, label(key), action));
    }
  }
}

function extractContextVideoId(items: readonly unknown[]): string | null {
  for (const item of items) {
    if (!isRecord(item)) continue;
    for (const rendererKey of [
      'menuNavigationItemRenderer',
      'menuServiceItemRenderer',
    ]) {
      const renderer = item[rendererKey];
      if (!isRecord(renderer)) continue;
      for (const endpointKey of ['navigationEndpoint', 'serviceEndpoint', 'command']) {
        const endpoint = renderer[endpointKey];
        if (!isRecord(endpoint)) continue;
        const watch = endpoint['watchEndpoint'];
        if (isRecord(watch) && typeof watch['videoId'] === 'string' && VIDEO_ID_RE.test(watch['videoId'])) {
          return watch['videoId'];
        }
        const playlistEdit = endpoint['playlistEditEndpoint'];
        if (isRecord(playlistEdit) && Array.isArray(playlistEdit['actions'])) {
          for (const act of playlistEdit['actions']) {
            if (isRecord(act) && typeof act['addedVideoId'] === 'string' && VIDEO_ID_RE.test(act['addedVideoId'])) {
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
  const items = getPopupMenuItems(cmd);
  if (!items) return;
  const videoId = extractContextVideoId(items);
  if (!videoId) return;

  const existingIds = collectExistingFluxIds(items);
  if (!existingIds.has('vireoflux.queue.playNext')) {
    items.push(
      makeMenuActionItem('vireoflux.queue.playNext', label('menu.playNext'), 'flux.queue.playNext', {
        videoId,
      }),
    );
  }
  if (!existingIds.has('vireoflux.queue.enqueue')) {
    items.push(
      makeMenuActionItem('vireoflux.queue.enqueue', label('menu.enqueue'), 'flux.queue.enqueue', {
        videoId,
      }),
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
