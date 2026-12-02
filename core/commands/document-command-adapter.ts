import type { CompatibilityAdapter, FluxCommandDispatcher } from './flux-command.js';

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
        if (event.defaultPrevented) {
          return;
        }
        const cmd = mapKeyToCommand(event.key);
        if (!cmd) {
          return;
        }
        void this.dispatcher.execute(cmd.id, cmd.args, { source: 'mediaKey' }).then((outcome) => {
          if (outcome.handled && outcome.result === true) {
            event.preventDefault();
          }
        });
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
      return { id: 'ui.back' };
    default:
      return null;
  }
}
