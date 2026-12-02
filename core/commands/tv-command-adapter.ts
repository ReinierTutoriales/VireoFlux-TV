import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';

interface TvResolveTarget {
  resolveCommand?: (cmd: Record<string, unknown>, context?: unknown) => unknown;
}

interface TvWindowShape extends Window {
  _yttv?: Record<string, { instance?: TvResolveTarget } | undefined>;
}

/**
 * Isolated per-document compatibility adapter connecting FluxCommandDispatcher to the active
 * TV surface's command dispatcher without repeated global scans or breaking unknown commands.
 */
export class TvCommandAdapter implements CompatibilityAdapter {
  public readonly id = 'tv-command-adapter';

  private target: TvResolveTarget | null = null;
  private originalResolve: ((cmd: Record<string, unknown>, context?: unknown) => unknown) | null =
    null;
  private wrappedResolve: ((cmd: Record<string, unknown>, context?: unknown) => unknown) | null =
    null;

  public constructor(
    doc: Document,
    private readonly dispatcher: FluxCommandDispatcher,
  ) {
    const view = doc.defaultView as TvWindowShape | null;
    if (!view) {
      return;
    }
    this.attachOnce(view);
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
    if (this.target && this.originalResolve && this.target.resolveCommand === this.wrappedResolve) {
      this.target.resolveCommand = this.originalResolve;
    }
    this.target = null;
    this.originalResolve = null;
    this.wrappedResolve = null;
  }

  private attachOnce(view: TvWindowShape): void {
    const registry = view._yttv;
    if (!registry || typeof registry !== 'object') {
      return;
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
      return;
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

  const alreadyInjected = items.some(
    (item) => isRecord(item) && item['vireofluxInjected'] === true,
  );
  if (alreadyInjected) return;

  items.push({
    vireofluxInjected: true,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
