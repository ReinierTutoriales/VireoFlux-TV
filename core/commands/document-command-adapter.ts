import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';

/**
 * Event the native shell dispatches on the TV window when the remote Menu/Settings key is pressed
 * and the verified local module bundle is active in the authorized document.
 */
export const OPEN_SETTINGS_EVENT = 'vireoflux:open-settings';

/**
 * Isolated per-document adapter connecting TV remote / media keys to FluxCommandDispatcher
 * without polling or stealing unknown keys from the underlying TV document.
 */
export class DocumentCommandAdapter implements CompatibilityAdapter {
  public readonly id = 'document-command-adapter';
  private readonly controller = new AbortController();

  public constructor(
    doc: Document,
    private readonly dispatcher: FluxCommandDispatcher,
  ) {
    const view = doc.defaultView;
    if (!view) {
      return;
    }
    view.addEventListener(
      'keydown',
      (event: KeyboardEvent) => {
        if (event.defaultPrevented || isTextEntry(event.target)) {
          return;
        }
        const cmd = mapKeyToCommand(event.key);
        if (!cmd) {
          return;
        }
        // Decided in this event: consuming a key after an await would come too late, since the
        // page has already acted on it.
        if (this.dispatcher.executeNow(cmd.id, cmd.args, { source: 'mediaKey' }) === true) {
          event.preventDefault();
        }
      },
      { signal: this.controller.signal },
    );
    // Opening the panel is the only effect, so a page-dispatched event grants nothing extra.
    view.addEventListener(
      OPEN_SETTINGS_EVENT,
      () => {
        void this.dispatcher.execute('ui.toggleSettings', undefined, { source: 'ui' });
      },
      { signal: this.controller.signal },
    );
  }

  public dispose(): void {
    this.controller.abort();
  }
}

function mapKeyToCommand(key: string): { readonly id: string; readonly args?: unknown } | null {
  switch (key) {
    case 'MediaTrackNext':
      return { id: 'playback.next' };
    case 'MediaTrackPrevious':
      return { id: 'playback.previous' };
    case 'MediaFastForward':
      return { id: 'playback.seekBy', args: 10 };
    case 'MediaRewind':
      return { id: 'playback.seekBy', args: -10 };
    case 'Escape':
    case 'Backspace':
    case 'GoBack':
    case 'BrowserBack':
      return { id: 'ui.back' };
    default:
      // FluxSeek: 0-9 jump to 0-90%; the command declines unless the user turned it on.
      return /^[0-9]$/.test(key) ? { id: 'seek.toPercent', args: Number(key) * 10 } : null;
  }
}

/** Keys typed into a text field belong to that field, never to playback commands. */
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as Partial<HTMLElement> | null;
  const tag = typeof el?.tagName === 'string' ? el.tagName : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable === true;
}
