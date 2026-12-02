import type {
  ConfigurationStore,
  VireoFluxSettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import type { FluxBridgeClient } from '../../core/security/flux-bridge.js';

export interface FluxUISettingItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly getValue: (settings: VireoFluxSettings) => boolean;
  readonly toggle: (current: VireoFluxSettings) => VireoFluxSettings;
}

const DEFAULT_SETTINGS_ITEMS: readonly FluxUISettingItem[] = [
  {
    id: 'contentFilter.enabled',
    label: 'FluxShield Protection',
    description: 'Native Rust network request filtering',
    getValue: (s) => s.contentFilter.enabled,
    toggle: (s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled },
    }),
  },
  {
    id: 'smartSpeed.enabled',
    label: 'FluxPlayback Speed',
    description: 'Configurable playback speed and pitch preservation',
    getValue: (s) => s.smartSpeed.enabled,
    toggle: (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, enabled: !s.smartSpeed.enabled },
    }),
  },
  {
    id: 'smartSkip.enabled',
    label: 'FluxSkip Segments',
    description: 'Authorized sponsor and intro segment skipping',
    getValue: (s) => s.smartSkip.enabled,
    toggle: (s) => ({
      ...s,
      smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled },
    }),
  },
  {
    id: 'clearView.enabled',
    label: 'FluxClarity Presentation',
    description: 'Authorized alternative titles and thumbnails',
    getValue: (s) => s.clearView.enabled,
    toggle: (s) => ({
      ...s,
      clearView: { ...s.clearView, enabled: !s.clearView.enabled },
    }),
  },
  {
    id: 'display.autoFrameRate',
    label: 'FluxDisplay Auto Frame Rate',
    description: 'Match display refresh rate to active video',
    getValue: (s) => s.display.enabled && s.display.autoFrameRate,
    toggle: (s) => {
      const next = !(s.display.enabled && s.display.autoFrameRate);
      return {
        ...s,
        display: { ...s.display, enabled: next, autoFrameRate: next },
      };
    },
  },
  {
    id: 'captions.enabled',
    label: 'FluxCaptions Styles',
    description: 'Persistent subtitle language and style',
    getValue: (s) => s.captions.enabled,
    toggle: (s) => ({
      ...s,
      captions: { ...s.captions, enabled: !s.captions.enabled },
    }),
  },
  {
    id: 'ui.showClock',
    label: 'TV Overlay Clock',
    description: 'Display current time in VireoFlux TV overlay',
    getValue: (s) => s.ui.showClock,
    toggle: (s) => ({
      ...s,
      ui: { ...s.ui, showClock: !s.ui.showClock },
    }),
  },
  {
    id: 'update.autoCheck',
    label: 'FluxUpdate Notifications',
    description: 'Check official VireoFlux TV releases',
    getValue: (s) => s.update.enabled && s.update.autoCheck,
    toggle: (s) => {
      const next = !(s.update.enabled && s.update.autoCheck);
      return {
        ...s,
        update: { ...s.update, enabled: next, autoCheck: next },
      };
    },
  },
];

const OVERLAY_ID = 'vireoflux-tv-settings-overlay';
const TRIGGER_ID = 'vireoflux-tv-settings-trigger';
const STYLE_ID = 'vireoflux-tv-ui-styles';

/**
 * FluxUI: AMOLED pure-black TV interface with D-pad/Select/Back navigation,
 * focus preservation, ARIA accessibility, and zero external UI frameworks.
 */
export class FluxUIModule implements FeatureModule {
  public readonly id = 'flux-ui';

  private readonly config: ConfigurationStore;
  private readonly bridge: FluxBridgeClient | undefined;
  private readonly getContext: (() => BridgeCallContext) | undefined;
  private readonly doc: Document | null;
  private readonly items: readonly FluxUISettingItem[];
  private readonly cleanups: DisposeFn[] = [];

  private enabled = false;
  private isOpenState = false;
  private focusedIndex = 0;
  private previousFocus: Element | null = null;
  private overlayEl: HTMLElement | null = null;
  private triggerEl: HTMLButtonElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private toastEl: HTMLButtonElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private rowButtons: HTMLButtonElement[] = [];
  private overlayConfigSub: DisposeFn | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly bridge?: FluxBridgeClient;
    readonly getContext?: () => BridgeCallContext;
    readonly document?: Document | null;
    readonly items?: readonly FluxUISettingItem[];
  }) {
    this.config = deps.config;
    this.bridge = deps.bridge;
    this.getContext = deps.getContext;
    this.doc = deps.document !== undefined ? deps.document : typeof document !== 'undefined' ? document : null;
    this.items = deps.items ?? DEFAULT_SETTINGS_ITEMS;
  }

  public initialize(): void {
    // DOM elements are attached only when enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    if (this.doc) {
      this.mountTrigger(this.doc);
    }
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.close();
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.unmountDom();
  }

  public dispose(): void {
    this.disable();
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  public getFocusedIndex(): number {
    return this.focusedIndex;
  }

  public open(): void {
    if (!this.enabled || this.isOpenState) {
      return;
    }
    this.isOpenState = true;
    this.focusedIndex = 0;
    this.overlayConfigSub = this.config.onChange(() => {
      this.renderRows();
    });
    if (this.doc) {
      this.previousFocus = this.doc.activeElement;
      this.mountOverlay(this.doc);
      this.renderRows();
      this.focusRow(0);
    }
  }

  public close(): void {
    if (!this.isOpenState) {
      return;
    }
    this.isOpenState = false;
    this.overlayConfigSub?.();
    this.overlayConfigSub = null;
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
    this.rowButtons = [];
    if (this.previousFocus && 'focus' in this.previousFocus && typeof (this.previousFocus as HTMLElement).focus === 'function') {
      (this.previousFocus as HTMLElement).focus();
    }
    this.previousFocus = null;
  }

  public toggle(): void {
    if (this.isOpenState) {
      this.close();
    } else {
      this.open();
    }
  }

  public async handleKeyDown(key: string): Promise<boolean> {
    if (!this.enabled || !this.isOpenState) {
      return false;
    }
    switch (key) {
      case 'ArrowDown':
        this.focusRow((this.focusedIndex + 1) % this.items.length);
        return true;
      case 'ArrowUp':
        this.focusRow((this.focusedIndex - 1 + this.items.length) % this.items.length);
        return true;
      case 'Enter':
      case ' ':
      case 'Select':
        await this.activateRow(this.focusedIndex);
        return true;
      case 'Escape':
      case 'Backspace':
      case 'GoBack':
        this.close();
        return true;
      default:
        return false;
    }
  }

  public async activateRow(index: number): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item) {
      return false;
    }
    const updated = await this.config.update((current) => item.toggle(current));
    if (item.id === 'contentFilter.enabled' && this.bridge && this.getContext) {
      await this.bridge.writeSettings(this.getContext(), {
        contentEngineEnabled: updated.contentFilter.enabled,
      });
    }
    this.renderRows();
    return true;
  }

  private focusRow(index: number): void {
    if (this.items.length === 0) {
      return;
    }
    this.focusedIndex = Math.max(0, Math.min(this.items.length - 1, index));
    const btn = this.rowButtons[this.focusedIndex];
    if (btn) {
      btn.focus();
    }
  }

  private mountTrigger(doc: Document): void {
    if (!doc.body || !doc.head) {
      return;
    }
    this.ensureStyles(doc);
    if (!this.triggerEl) {
      const btn = doc.createElement('button');
      btn.id = TRIGGER_ID;
      btn.type = 'button';
      btn.textContent = 'VireoFlux Settings';
      btn.setAttribute('aria-label', 'Open VireoFlux TV Settings');
      btn.addEventListener('click', () => this.toggle());
      doc.body.appendChild(btn);
      this.triggerEl = btn;
    }
  }

  private mountOverlay(doc: Document): void {
    if (!doc.body) {
      return;
    }
    this.ensureStyles(doc);
    if (this.overlayEl) {
      return;
    }
    const overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'VireoFlux TV Settings');

    const title = doc.createElement('h2');
    title.textContent = 'VireoFlux TV';
    overlay.appendChild(title);

    const list = doc.createElement('div');
    list.className = 'vireoflux-settings-list';
    overlay.appendChild(list);

    this.rowButtons = this.items.map((item, index) => {
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'vireoflux-setting-row';
      row.dataset['index'] = String(index);
      row.setAttribute('role', 'switch');
      row.addEventListener('click', () => {
        this.focusedIndex = index;
        void this.activateRow(index);
      });
      list.appendChild(row);
      return row;
    });

    overlay.addEventListener('keydown', (event: KeyboardEvent) => {
      void this.handleKeyDown(event.key).then((handled) => {
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
        }
      });
    });

    doc.body.appendChild(overlay);
    this.overlayEl = overlay;
  }

  private renderRows(): void {
    const settings = this.config.get();
    this.items.forEach((item, index) => {
      const btn = this.rowButtons[index];
      if (!btn) return;
      const checked = item.getValue(settings);
      btn.setAttribute('aria-checked', String(checked));
      btn.textContent = `${item.label}: ${checked ? 'ON' : 'OFF'}`;
    });
  }

  public showSkipPrompt(label: string, onSelect: () => void, durationMs = 6000): void {
    if (!this.enabled || !this.doc?.body) {
      return;
    }
    this.clearSkipPrompt();
    this.ensureStyles(this.doc);
    const toast = this.doc.createElement('button');
    toast.type = 'button';
    toast.id = 'vireoflux-skip-toast';
    toast.textContent = label;
    toast.addEventListener('click', () => {
      this.clearSkipPrompt();
      onSelect();
    });
    this.doc.body.appendChild(toast);
    this.toastEl = toast;
    this.toastTimer = setTimeout(() => this.clearSkipPrompt(), durationMs);
  }

  public clearSkipPrompt(): void {
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl?.remove();
    this.toastEl = null;
  }

  private ensureStyles(doc: Document): void {
    if (this.styleEl || !doc.head) {
      return;
    }
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      `:root{--vf-bg:#000;--vf-surface:#09090b;--vf-border:#27272a;--vf-accent:#3b82f6;--vf-text:#f8fafc;--vf-muted:#e5e7eb}`,
      `#${TRIGGER_ID}{position:fixed;top:16px;right:16px;z-index:2147483646;background:var(--vf-bg);color:var(--vf-muted);border:2px solid #334155;border-radius:8px;padding:8px 14px;font:600 14px/1.2 sans-serif}`,
      `#${TRIGGER_ID}:focus,#${OVERLAY_ID} .vireoflux-setting-row:focus,#vireoflux-skip-toast:focus{outline:3px solid var(--vf-accent);outline-offset:2px;background:#0f172a;color:#fff}`,
      `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.96);color:var(--vf-text);display:flex;flex-direction:column;justify-content:center;align-items:center;padding:32px;font-family:sans-serif}`,
      `#${OVERLAY_ID} .vireoflux-settings-list{display:flex;flex-direction:column;gap:10px;width:min(640px,90vw)}`,
      `#${OVERLAY_ID} .vireoflux-setting-row{text-align:left;background:var(--vf-surface);color:var(--vf-muted);border:2px solid var(--vf-border);border-radius:10px;padding:14px 18px;font:500 18px/1.3 sans-serif}`,
      `#vireoflux-skip-toast{position:fixed;bottom:48px;right:48px;z-index:2147483646;background:var(--vf-surface);color:var(--vf-text);border:2px solid var(--vf-accent);border-radius:10px;padding:12px 20px;font:600 16px/1.3 sans-serif}`,
    ].join('');
    doc.head.appendChild(style);
    this.styleEl = style;
  }

  private unmountDom(): void {
    this.clearSkipPrompt();
    this.triggerEl?.remove();
    this.triggerEl = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.styleEl?.remove();
    this.styleEl = null;
    this.rowButtons = [];
  }
}
