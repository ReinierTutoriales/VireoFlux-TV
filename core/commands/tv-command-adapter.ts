import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';

interface TvResolveTarget {
  resolveCommand?: (cmd: Record<string, unknown>, context?: unknown) => unknown;
}

interface TvWindowShape extends Window {
  _yttv?: Record<string, { instance?: TvResolveTarget } | undefined>;
}

const MAX_ATTACH_RETRIES = 5;
const ATTACH_RETRY_MS = 100;

/**
 * Isolated per-document compatibility adapter connecting FluxCommandDispatcher to the active
 * TV surface's command dispatcher with bounded startup retry and idempotent menu injection.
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
    if (!this.originalResolve || !this.target || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      return false;
    }
    this.originalResolve.call(this.target, {
      watchEndpoint: { videoId },
    });
    return true;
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
    let inDispatch = false;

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
        const customActionName = extractCustomActionName(cmd);
        if (customActionName && dispatcher.hasCommand(customActionName)) {
          void dispatcher.execute(customActionName, extractCustomActionArgs(cmd), {
            source: 'ui',
          });
          return true;
        }

        if (isPlaybackSettingsPopup(cmd)) {
          injectFluxMenuEntries(cmd);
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

function injectFluxMenuEntries(cmd: Record<string, unknown>): void {
  const openPopup = cmd['openPopupAction'];
  if (!isRecord(openPopup)) return;
  const popup = openPopup['popup'];
  if (!isRecord(popup)) return;
  const menu = popup['overlayToastRenderer'] ?? popup['menuRenderer'] ?? popup['multiPageMenuRenderer'];
  if (!isRecord(menu)) return;

  const items = menu['items'];
  if (!Array.isArray(items)) return;

  const existingIds = new Set<string>();
  for (const item of items) {
    if (isRecord(item) && typeof item['vireofluxId'] === 'string') {
      existingIds.add(item['vireofluxId']);
    }
  }

  if (!existingIds.has('vireoflux.speed.step')) {
    items.push({
      vireofluxId: 'vireoflux.speed.step',
      menuNavigationItemRenderer: {
        text: { simpleText: 'Playback Speed (Flux)' },
        navigationEndpoint: {
          signalAction: {
            customAction: { action: 'flux.speed.stepUp' },
          },
        },
      },
    });
  }

  if (!existingIds.has('vireoflux.playback.next')) {
    items.push({
      vireofluxId: 'vireoflux.playback.next',
      menuNavigationItemRenderer: {
        text: { simpleText: 'Next in Flux Queue' },
        navigationEndpoint: {
          signalAction: {
            customAction: { action: 'flux.playback.next' },
          },
        },
      },
    });
  }

  if (!existingIds.has('vireoflux.skip.undo')) {
    items.push({
      vireofluxId: 'vireoflux.skip.undo',
      menuNavigationItemRenderer: {
        text: { simpleText: 'Undo Last Skip' },
        navigationEndpoint: {
          signalAction: {
            customAction: { action: 'flux.skip.undo' },
          },
        },
      },
    });
  }

  if (!existingIds.has('vireoflux.settings.open')) {
    items.push({
      vireofluxId: 'vireoflux.settings.open',
      menuNavigationItemRenderer: {
        text: { simpleText: 'VireoFlux Settings' },
        navigationEndpoint: {
          signalAction: {
            customAction: { action: 'flux.ui.toggleSettings' },
          },
        },
      },
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
