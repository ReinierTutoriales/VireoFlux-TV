import { VIDEO_ID, isRecord } from '../validation/media-input.js';
import { isAudioPanelReopen, playerSettingChoice, preparePopup, QUALITY_ITEM, type FluxMenuLabel, type FluxMenuState } from './player-menu.js';
export { PLAYER_MENU_ACTIONS, PLAYER_MENU_CHOICES, PLAYER_SETTING_CHOICES, type FluxMenuLabel, type FluxMenuState, type PlayerMenuAction } from './player-menu.js';
import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';
import { formatMessage } from '../../modules/interface/flux-strings.js';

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
  'skip.highlight',
  'ui.toggleSettings',
  'ui.openChoice',
  'ui.setChoice',
  'ui.runAction',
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
    private readonly onPlaylist?: (playlistId: string) => void,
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

  public dispatchWatchVideo(videoId: string, startSeconds = 0, playlistId?: string): boolean {
    if (!VIDEO_ID.test(videoId)) return false;
    const start = Number.isFinite(startSeconds) ? Math.floor(startSeconds) : 0;
    return this.navigate({ watchEndpoint: {
      videoId, ...(start > 0 ? { startTimeSeconds: start } : {}), ...(playlistId ? { playlistId } : {}),
    } });
  }

  /** Opens a page of the client by its browse id, as its side menu does. */
  public dispatchBrowse(browseId: string): boolean {
    return this.navigate({ browseEndpoint: { browseId } });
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

    const handleSingleCommand = (candidate: Record<string, unknown>): Record<string, unknown> | null => {
      const watch = candidate['watchEndpoint'];
      const playlistId = isRecord(watch) ? watch['playlistId'] : undefined;
      if (typeof playlistId === 'string' && playlistId) this.onPlaylist?.(playlistId);
      const action = extractMenuCommand(candidate);
      if (action && dispatcher.hasCommand(action.id)) {
        // A menu opened before encryption was detected may still dispatch a stale choice.
        if ((action.id === 'ui.openChoice' || action.id === 'ui.setChoice') && settings?.playerManaged?.()) return null;
        void dispatcher.execute(action.id, action.args, {
          source: 'ui',
        });
        return null;
      }
      // The player's own quality and surround choices write the same stored preferences.
      const choice = candidate['setClientSettingEndpoint'] && !settings?.playerManaged?.()
        ? playerSettingChoice(candidate, settings) : null;
      if (choice && dispatcher.hasCommand('ui.setChoice')) {
        // Record a portable preference but let the original formatId reach this player unchanged.
        if (choice.item === QUALITY_ITEM) settings?.onPlayerLevel?.(choice.value.replace(/-hdr$/, ''));
        pendingChoice = dispatcher.execute('ui.setChoice', choice, { source: 'ui' });
      }
      return candidate['openPopupAction'] ? preparePopup(candidate, label, settings) : candidate;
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
        const next = handleSingleCommand(cmd);
        if (!next) return true;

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
            } else if (isRecord(sub)) {
              const prepared = handleSingleCommand(sub);
              if (prepared !== sub) remaining ??= commands.slice(0, index);
              if (prepared) remaining?.push(prepared);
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
              { ...next, commandExecutorCommand: { ...executor, commands: remaining } },
              context,
            );
          }
        }

        return orig.call(this, next, context);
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
