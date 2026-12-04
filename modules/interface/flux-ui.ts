import type {
  ConfigurationStore,
  PreferredVideoQuality,
  SkipPolicy,
  VireoFluxSettings,
} from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import type { FluxBridgeClient } from '../../core/security/flux-bridge.js';

export type FluxUISettingCategory =
  | 'Protection'
  | 'Playback'
  | 'Skip'
  | 'Display'
  | 'Captions'
  | 'Interface'
  | 'Updates';

export interface FluxUISettingItem {
  readonly id: string;
  readonly category?: FluxUISettingCategory | string;
  readonly label: string;
  readonly description: string;
  readonly kind?: 'switch' | 'stepper' | 'action';
  readonly getValue: (settings: VireoFluxSettings) => boolean;
  readonly getDisplayValue?: (settings: VireoFluxSettings) => string;
  readonly toggle: (current: VireoFluxSettings) => VireoFluxSettings;
  readonly step?: (current: VireoFluxSettings, direction: 1 | -1) => VireoFluxSettings;
  /**
   * For `action` rows: runs once per activation and returns optional feedback. The overlay
   * closes first so the action applies to the content underneath.
   */
  readonly run?: () => Promise<string | null>;
}

/** Builds a one-shot action row that never changes settings. */
export function actionItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  run: () => Promise<string | null>,
): FluxUISettingItem {
  return {
    id,
    category,
    kind: 'action',
    label,
    description,
    getValue: () => false,
    toggle: (s) => s,
    run,
  };
}

/** Inserts each extra row after the last row of its category so groups stay contiguous. */
function mergeItems(
  base: readonly FluxUISettingItem[],
  extra: readonly FluxUISettingItem[],
): readonly FluxUISettingItem[] {
  const merged = [...base];
  for (const item of extra) {
    const category = item.category ?? 'General';
    let insertAt = -1;
    merged.forEach((existing, index) => {
      if ((existing.category ?? 'General') === category) insertAt = index;
    });
    if (insertAt < 0) merged.push(item);
    else merged.splice(insertAt + 1, 0, item);
  }
  return merged;
}

export interface FluxPlayerHudState {
  readonly active: boolean;
  readonly playbackRate?: number;
  readonly queueIndex?: number;
  readonly queueTotal?: number;
  readonly frameRateHz?: number | null;
  readonly qualityLabel?: string | null;
}

const QUALITY_CYCLE: readonly PreferredVideoQuality[] = [
  'auto',
  '2160p',
  '1440p',
  '1080p',
  '720p',
  '480p',
];

const CAPTION_SIZE_CYCLE: readonly number[] = [75, 100, 125, 150, 175, 200];
const SKIP_POLICY_CYCLE: readonly SkipPolicy[] = ['auto', 'manual', 'off'];

function cycleArray<T>(list: readonly T[], current: T, direction: 1 | -1, fallback: T): T {
  if (list.length === 0) return fallback;
  const idx = list.indexOf(current);
  const start = idx >= 0 ? idx : 0;
  const next = (start + direction + list.length) % list.length;
  return list[next] ?? fallback;
}

function boolItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  toggle: (s: VireoFluxSettings) => VireoFluxSettings,
): FluxUISettingItem {
  return { id, category, label, description, getValue, toggle };
}

function stepItem(
  id: string,
  category: FluxUISettingCategory,
  label: string,
  description: string,
  getValue: (s: VireoFluxSettings) => boolean,
  getDisplayValue: (s: VireoFluxSettings) => string,
  step: (s: VireoFluxSettings, dir: 1 | -1) => VireoFluxSettings,
): FluxUISettingItem {
  return {
    id,
    category,
    kind: 'stepper',
    label,
    description,
    getValue,
    getDisplayValue,
    toggle: (s) => step(s, 1),
    step,
  };
}

const DEFAULT_SETTINGS_ITEMS: readonly FluxUISettingItem[] = [
  boolItem(
    'contentFilter.enabled',
    'Protection',
    'FluxShield Protection',
    'Blocks ad requests and removes video and home-feed ads natively',
    (s) => s.contentFilter.enabled,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }),
  ),
  boolItem(
    'contentFilter.cosmeticFiltering',
    'Protection',
    'FluxShield Cosmetic Filtering',
    'Hide sponsored cards and promo shelves via native CSS rules',
    (s) => s.contentFilter.cosmeticFiltering,
    (s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, cosmeticFiltering: !s.contentFilter.cosmeticFiltering },
    }),
  ),
  boolItem(
    'smartSpeed.enabled',
    'Playback',
    'FluxPlayback Speed',
    'Configurable playback speed and channel presets',
    (s) => s.smartSpeed.enabled,
    (s) => ({ ...s, smartSpeed: { ...s.smartSpeed, enabled: !s.smartSpeed.enabled } }),
  ),
  stepItem(
    'smartSpeed.defaultRate',
    'Playback',
    'Default Playback Speed',
    'Step through speed presets with Left/Right or Select',
    (s) => s.smartSpeed.defaultRate !== 1,
    (s) => `${s.smartSpeed.defaultRate}x`,
    (s, dir) => ({
      ...s,
      smartSpeed: {
        ...s.smartSpeed,
        defaultRate: cycleArray(s.smartSpeed.presets, s.smartSpeed.defaultRate, dir, 1),
      },
    }),
  ),
  stepItem(
    'smartSpeed.preferredQuality',
    'Playback',
    'Preferred Video Quality',
    'Target playback resolution ceiling when supported by stream',
    (s) => (s.smartSpeed.preferredQuality ?? 'auto') !== 'auto',
    (s) => (s.smartSpeed.preferredQuality ?? 'auto').toUpperCase(),
    (s, dir) => ({
      ...s,
      smartSpeed: {
        ...s.smartSpeed,
        preferredQuality: cycleArray(
          QUALITY_CYCLE,
          s.smartSpeed.preferredQuality ?? 'auto',
          dir,
          'auto',
        ),
      },
    }),
  ),
  boolItem(
    'smartSpeed.preservesPitch',
    'Playback',
    'Pitch Preservation',
    'Preserve natural audio pitch at custom playback speeds',
    (s) => s.smartSpeed.preservesPitch,
    (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preservesPitch: !s.smartSpeed.preservesPitch },
    }),
  ),
  boolItem(
    'smartSkip.enabled',
    'Skip',
    'FluxSkip Segments',
    'Authorized sponsor and intro segment skipping',
    (s) => s.smartSkip.enabled,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }),
  ),
  stepItem(
    'smartSkip.sponsorPolicy',
    'Skip',
    'Sponsor Segment Mode',
    'Choose Auto Skip, Manual Prompt, or Off for sponsor segments',
    (s) => s.smartSkip.categoryPolicies.sponsor !== 'off',
    (s) => s.smartSkip.categoryPolicies.sponsor.toUpperCase(),
    (s, dir) => ({
      ...s,
      smartSkip: {
        ...s.smartSkip,
        categoryPolicies: {
          ...s.smartSkip.categoryPolicies,
          sponsor: cycleArray(SKIP_POLICY_CYCLE, s.smartSkip.categoryPolicies.sponsor, dir, 'auto'),
        },
      },
    }),
  ),
  boolItem(
    'clearView.enabled',
    'Skip',
    'FluxClarity Presentation',
    'Authorized alternative titles and thumbnails',
    (s) => s.clearView.enabled,
    (s) => ({ ...s, clearView: { ...s.clearView, enabled: !s.clearView.enabled } }),
  ),
  boolItem(
    'display.autoFrameRate',
    'Display',
    'FluxDisplay Auto Frame Rate',
    'Match display refresh rate to active video',
    (s) => s.display.enabled && s.display.autoFrameRate,
    (s) => {
      const next = !(s.display.enabled && s.display.autoFrameRate);
      return { ...s, display: { ...s.display, enabled: next, autoFrameRate: next } };
    },
  ),
  boolItem(
    'display.seamlessOnly',
    'Display',
    'Seamless Frame Rate Only',
    'Avoid black-screen HDMI mode switches when possible',
    (s) => s.display.seamlessOnly,
    (s) => ({ ...s, display: { ...s.display, seamlessOnly: !s.display.seamlessOnly } }),
  ),
  boolItem(
    'captions.enabled',
    'Captions',
    'FluxCaptions Styles',
    'Persistent subtitle language and style',
    (s) => s.captions.enabled,
    (s) => ({ ...s, captions: { ...s.captions, enabled: !s.captions.enabled } }),
  ),
  stepItem(
    'captions.fontSizePercent',
    'Captions',
    'Caption Font Scale',
    'Adjust subtitle legibility for 10-foot TV viewing',
    (s) => s.captions.fontSizePercent !== 100,
    (s) => `${s.captions.fontSizePercent}%`,
    (s, dir) => ({
      ...s,
      captions: {
        ...s.captions,
        fontSizePercent: cycleArray(CAPTION_SIZE_CYCLE, s.captions.fontSizePercent, dir, 100),
      },
    }),
  ),
  boolItem(
    'ui.showClock',
    'Interface',
    'TV Overlay Clock',
    'Display current time in VireoFlux TV overlay',
    (s) => s.ui.showClock,
    (s) => ({ ...s, ui: { ...s.ui, showClock: !s.ui.showClock } }),
  ),
  boolItem(
    'ui.clock24Hour',
    'Interface',
    '24-Hour Clock Format',
    'Use 24-hour format for the TV overlay clock',
    (s) => s.ui.clock24Hour,
    (s) => ({ ...s, ui: { ...s.ui, clock24Hour: !s.ui.clock24Hour } }),
  ),
  boolItem(
    'ui.reduceMotion',
    'Interface',
    'Reduce Overlay Motion',
    'Disable transitions across VireoFlux TV surfaces and cards',
    (s) => s.ui.reduceMotion,
    (s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }),
  ),
  boolItem(
    'update.autoCheck',
    'Updates',
    'FluxUpdate Notifications',
    'Check official VireoFlux TV releases',
    (s) => s.update.enabled && s.update.autoCheck,
    (s) => {
      const next = !(s.update.enabled && s.update.autoCheck);
      return { ...s, update: { ...s.update, enabled: next, autoCheck: next } };
    },
  ),
];

const OVERLAY_ID = 'vireoflux-tv-settings-overlay';
const TRIGGER_ID = 'vireoflux-tv-settings-trigger';
const CLOCK_ID = 'vireoflux-tv-clock';
const HUD_ID = 'vireoflux-player-hud';
const ACTION_TOAST_ID = 'vireoflux-action-toast';
const STYLE_ID = 'vireoflux-tv-ui-styles';

/**
 * FluxUI: Unified Android TV / Google TV Material 3 AMOLED design system.
 * - Styles the live TV surface (AMOLED canvas, main navigation rail, media card focus rings,
 *   safe overscan margins, responsive 720p/1080p/4K typography, logical RTL properties, and
 *   reduced-motion enforcement).
 * - Provides a two-pane D-pad settings experience (Category Rail + Controls Pane) supporting
 *   both switches and multi-value steppers, with long-press key-repeat protection.
 * - Renders a live non-intrusive Player HUD (speed, queue, AFR, quality) and action toasts
 *   with zero idle timers when inactive.
 */
export class FluxUIModule implements FeatureModule {
  public readonly id = 'flux-ui';

  private readonly config: ConfigurationStore;
  private readonly bridge: FluxBridgeClient | undefined;
  private readonly getContext: (() => BridgeCallContext) | undefined;
  private readonly doc: Document | null;
  private readonly items: readonly FluxUISettingItem[];
  private readonly cleanups: DisposeFn[] = [];
  private readonly inflightWork = new Set<Promise<void>>();

  private enabled = false;
  private isOpenState = false;
  private paneFocus: 'rail' | 'items' = 'items';
  private focusedIndex = 0;
  private focusedCategoryIndex = 0;
  private categories: string[] = [];
  private categoryFirstRow: number[] = [];
  private previousFocus: Element | null = null;
  private overlayEl: HTMLElement | null = null;
  private triggerEl: HTMLButtonElement | null = null;
  private clockEl: HTMLElement | null = null;
  private hudEl: HTMLElement | null = null;
  private actionToastEl: HTMLElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private toastEl: HTMLButtonElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private actionToastTimer: ReturnType<typeof setTimeout> | null = null;
  private clockAlignTimer: ReturnType<typeof setTimeout> | null = null;
  private clockIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private categoryButtons: HTMLButtonElement[] = [];
  private rowButtons: HTMLButtonElement[] = [];
  private overlayConfigSub: DisposeFn | null = null;
  private surfaceConfigSub: DisposeFn | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly bridge?: FluxBridgeClient;
    readonly getContext?: () => BridgeCallContext;
    readonly document?: Document | null;
    readonly items?: readonly FluxUISettingItem[];
    readonly extraItems?: readonly FluxUISettingItem[];
  }) {
    this.config = deps.config;
    this.bridge = deps.bridge;
    this.getContext = deps.getContext;
    this.doc =
      deps.document !== undefined
        ? deps.document
        : typeof document !== 'undefined'
          ? document
          : null;
    this.items = mergeItems(deps.items ?? DEFAULT_SETTINGS_ITEMS, deps.extraItems ?? []);
    this.rebuildCategoryIndex();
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
      this.surfaceConfigSub = this.config.onChange(() => {
        this.syncSurfaceAttributes();
        this.syncClock();
      });
      this.syncSurfaceAttributes();
      this.mountTrigger(this.doc);
      this.syncClock();
    }
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    this.surfaceConfigSub?.();
    this.surfaceConfigSub = null;
    this.clearClockTimers();
    this.clearActionToast();
    this.close();
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.clearSurfaceAttributes();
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

  public getPaneFocus(): 'rail' | 'items' {
    return this.paneFocus;
  }

  public getItemIndex(id: string): number {
    return this.items.findIndex((item) => item.id === id);
  }

  public open(): void {
    if (!this.enabled || this.isOpenState) {
      return;
    }
    this.isOpenState = true;
    this.paneFocus = 'items';
    this.focusedIndex = 0;
    this.focusedCategoryIndex = 0;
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
    this.categoryButtons = [];
    this.rowButtons = [];
    const previousFocus = this.previousFocus as HTMLElement | null;
    this.previousFocus = null;
    if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
    if (this.enabled && (!previousFocus || this.doc?.activeElement !== previousFocus) && this.triggerEl?.isConnected) {
      this.triggerEl.focus();
    }
  }

  public toggle(): void {
    if (this.isOpenState) {
      this.close();
    } else {
      this.open();
    }
  }

  /** Awaits the key's side effects; the handled decision itself is synchronous (see routeKey). */
  public async handleKeyDown(
    key: string,
    options?: { readonly repeat?: boolean },
  ): Promise<boolean> {
    const handled = this.routeKey(key, options);
    await this.settleTrackedWork();
    return handled;
  }

  /**
   * Decides synchronously whether the overlay consumes a key, so the DOM listener can call
   * preventDefault() before the event finishes dispatching. Side effects run as tracked work.
   */
  public routeKey(key: string, options?: { readonly repeat?: boolean }): boolean {
    if (!this.enabled || !this.isOpenState) {
      return false;
    }
    // Guard against accidental activation while remote key remains held after long-press.
    if (options?.repeat && (key === 'Enter' || key === ' ' || key === 'Select')) {
      return true;
    }

    if (this.paneFocus === 'rail') {
      switch (key) {
        case 'ArrowDown':
          this.focusCategory((this.focusedCategoryIndex + 1) % Math.max(1, this.categories.length));
          return true;
        case 'ArrowUp':
          this.focusCategory(
            (this.focusedCategoryIndex - 1 + Math.max(1, this.categories.length)) %
              Math.max(1, this.categories.length),
          );
          return true;
        case 'ArrowRight':
        case 'Enter':
        case ' ':
        case 'Select': {
          this.paneFocus = 'items';
          const targetRow = this.categoryFirstRow[this.focusedCategoryIndex] ?? 0;
          this.focusRow(targetRow);
          return true;
        }
        case 'Escape':
        case 'Backspace':
        case 'GoBack':
          this.close();
          return true;
        default:
          return false;
      }
    }

    const currentItem = this.items[this.focusedIndex];
    switch (key) {
      case 'ArrowDown':
        this.focusRow((this.focusedIndex + 1) % Math.max(1, this.items.length));
        return true;
      case 'ArrowUp':
        this.focusRow(
          (this.focusedIndex - 1 + Math.max(1, this.items.length)) % Math.max(1, this.items.length),
        );
        return true;
      case 'ArrowRight':
        if (currentItem?.step) {
          this.trackWork(this.stepRow(this.focusedIndex, 1));
          return true;
        }
        return false;
      case 'ArrowLeft':
        if (currentItem?.step) {
          this.trackWork(this.stepRow(this.focusedIndex, -1));
          return true;
        }
        if (this.categories.length > 0) {
          this.paneFocus = 'rail';
          this.focusCategory(this.focusedCategoryIndex);
          return true;
        }
        return false;
      case 'Enter':
      case ' ':
      case 'Select':
        this.trackWork(this.activateRow(this.focusedIndex));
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

  private trackWork(work: Promise<unknown>): void {
    // Rejections are contained here so a failed settings write never becomes an unhandled rejection;
    // the config store keeps its last-known-good state in that case.
    const tracked: Promise<void> = work
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.inflightWork.delete(tracked);
      });
    this.inflightWork.add(tracked);
  }

  private async settleTrackedWork(): Promise<void> {
    while (this.inflightWork.size > 0) {
      await Promise.all([...this.inflightWork]);
    }
  }

  public async activateRow(index: number): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item) {
      return false;
    }
    if (item.kind === 'action') {
      if (!item.run) return false;
      this.close();
      const feedback = await item.run();
      if (feedback) this.showActionToast(feedback);
      return true;
    }
    const previous = this.config.get();
    const updated = await this.config.update((current) => item.toggle(current));
    if (item.id === 'contentFilter.enabled' && this.bridge && this.getContext) {
      const native = await this.bridge.writeSettings(this.getContext(), {
        contentEngineEnabled: updated.contentFilter.enabled,
      });
      // Native is authoritative for FluxShield: keep the UI in step with what was actually applied.
      if (!native.ok || native.data !== true) {
        await this.config.update((current) => ({
          ...current,
          contentFilter: { ...current.contentFilter, enabled: previous.contentFilter.enabled },
        }));
      }
    }
    this.renderRows();
    return true;
  }

  public async stepRow(index: number, direction: 1 | -1): Promise<boolean> {
    const item = this.items[index];
    if (!this.enabled || !item?.step) {
      return false;
    }
    const stepFn = item.step;
    await this.config.update((current) => stepFn(current, direction));
    this.renderRows();
    return true;
  }

  public updatePlayerHud(state: FluxPlayerHudState): void {
    if (!this.enabled || !this.doc?.body) {
      return;
    }
    const pills: string[] = [];
    if (state.active) {
      if (state.playbackRate !== undefined && Math.abs(state.playbackRate - 1) > 0.001) {
        pills.push(`${Number(state.playbackRate.toFixed(2))}x`);
      }
      if (state.queueTotal !== undefined && state.queueTotal > 0) {
        const pos = Math.max(1, (state.queueIndex ?? 0) + 1);
        pills.push(`Queue ${pos}/${state.queueTotal}`);
      }
      if (state.frameRateHz !== undefined && state.frameRateHz !== null && state.frameRateHz > 0) {
        pills.push(`${Math.round(state.frameRateHz)}Hz AFR`);
      }
      if (state.qualityLabel) {
        pills.push(state.qualityLabel.toUpperCase());
      }
    }
    if (pills.length === 0) {
      this.hudEl?.remove();
      this.hudEl = null;
      return;
    }
    this.ensureStyles(this.doc);
    if (!this.hudEl) {
      const hud = this.doc.createElement('div');
      hud.id = HUD_ID;
      hud.setAttribute('role', 'status');
      hud.setAttribute('aria-live', 'polite');
      this.doc.body.appendChild(hud);
      this.hudEl = hud;
    }
    this.hudEl.textContent = pills.join('  •  ');
  }

  public showActionToast(message: string, durationMs = 2800): void {
    if (!this.enabled || !this.doc?.body || !message.trim()) {
      return;
    }
    this.clearActionToast();
    this.ensureStyles(this.doc);
    const toast = this.doc.createElement('div');
    toast.id = ACTION_TOAST_ID;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    this.doc.body.appendChild(toast);
    this.actionToastEl = toast;
    this.actionToastTimer = setTimeout(() => this.clearActionToast(), durationMs);
  }

  public clearActionToast(): void {
    if (this.actionToastTimer !== null) {
      clearTimeout(this.actionToastTimer);
      this.actionToastTimer = null;
    }
    this.actionToastEl?.remove();
    this.actionToastEl = null;
  }

  private rebuildCategoryIndex(): void {
    this.categories = [];
    this.categoryFirstRow = [];
    this.items.forEach((item, index) => {
      const cat = item.category ?? 'General';
      if (!this.categories.includes(cat)) {
        this.categories.push(cat);
        this.categoryFirstRow.push(index);
      }
    });
  }

  private focusCategory(catIndex: number): void {
    if (this.categories.length === 0) {
      return;
    }
    this.focusedCategoryIndex = Math.max(0, Math.min(this.categories.length - 1, catIndex));
    this.categoryButtons.forEach((btn, idx) => {
      btn.setAttribute('aria-selected', String(idx === this.focusedCategoryIndex));
    });
    this.categoryButtons[this.focusedCategoryIndex]?.focus();
  }

  private focusRow(index: number): void {
    if (this.items.length === 0) {
      return;
    }
    this.focusedIndex = Math.max(0, Math.min(this.items.length - 1, index));
    const cat = this.items[this.focusedIndex]?.category ?? 'General';
    const catIdx = this.categories.indexOf(cat);
    if (catIdx >= 0) {
      this.focusedCategoryIndex = catIdx;
      this.categoryButtons.forEach((btn, idx) => {
        btn.setAttribute('aria-selected', String(idx === catIdx));
      });
    }
    this.rowButtons[this.focusedIndex]?.focus();
  }

  private syncSurfaceAttributes(): void {
    if (!this.doc) return;
    this.ensureStyles(this.doc);
    const root = this.doc.documentElement as HTMLElement | undefined;
    if (!root || typeof root.setAttribute !== 'function') return;
    const uiSettings = this.config.get().ui;
    root.setAttribute('data-vireoflux-theme', uiSettings.theme);
    root.setAttribute('data-vireoflux-reduce-motion', String(uiSettings.reduceMotion));
  }

  private clearSurfaceAttributes(): void {
    const root = this.doc?.documentElement as HTMLElement | undefined;
    if (!root || typeof root.removeAttribute !== 'function') return;
    root.removeAttribute('data-vireoflux-theme');
    root.removeAttribute('data-vireoflux-reduce-motion');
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

    const header = doc.createElement('div');
    header.className = 'vireoflux-settings-header';
    const title = doc.createElement('h2');
    title.textContent = 'VireoFlux TV';
    header.appendChild(title);
    overlay.appendChild(header);

    const shell = doc.createElement('div');
    shell.className = 'vireoflux-settings-shell';
    overlay.appendChild(shell);

    const rail = doc.createElement('div');
    rail.className = 'vireoflux-category-rail';
    rail.setAttribute('role', 'tablist');
    rail.setAttribute('aria-label', 'Settings Categories');
    shell.appendChild(rail);

    this.categoryButtons = this.categories.map((cat, catIndex) => {
      const tab = doc.createElement('button');
      tab.type = 'button';
      tab.className = 'vireoflux-category-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(catIndex === 0));
      tab.textContent = cat;
      tab.addEventListener('click', () => {
        this.paneFocus = 'items';
        this.focusRow(this.categoryFirstRow[catIndex] ?? 0);
      });
      rail.appendChild(tab);
      return tab;
    });

    const list = doc.createElement('div');
    list.className = 'vireoflux-settings-list';
    shell.appendChild(list);

    let lastCategory: string | null = null;
    this.rowButtons = this.items.map((item, index) => {
      const category = item.category ?? 'General';
      if (category !== lastCategory) {
        lastCategory = category;
        const heading = doc.createElement('div');
        heading.className = 'vireoflux-category-heading';
        heading.setAttribute('role', 'heading');
        heading.setAttribute('aria-level', '3');
        heading.textContent = category;
        list.appendChild(heading);
      }
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'vireoflux-setting-row';
      row.dataset['index'] = String(index);
      row.dataset['id'] = item.id;
      row.dataset['category'] = category;
      row.setAttribute(
        'role',
        item.kind === 'stepper' ? 'spinbutton' : item.kind === 'action' ? 'button' : 'switch',
      );
      row.setAttribute('aria-label', `${item.label} — ${item.description}`);
      row.addEventListener('click', () => {
        this.paneFocus = 'items';
        this.focusedIndex = index;
        void this.activateRow(index);
      });
      list.appendChild(row);
      return row;
    });

    overlay.addEventListener('keydown', (event: KeyboardEvent) => {
      if (this.routeKey(event.key, { repeat: Boolean(event.repeat) })) {
        event.preventDefault();
        event.stopPropagation();
      }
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
      if (item.kind === 'action') {
        btn.textContent = item.label;
      } else if (item.kind === 'stepper' && item.getDisplayValue) {
        const displayVal = item.getDisplayValue(settings);
        btn.setAttribute('aria-valuetext', displayVal);
        btn.textContent = `${item.label}: ◀ ${displayVal} ▶`;
      } else {
        btn.setAttribute('aria-checked', String(checked));
        btn.textContent = `${item.label}: ${checked ? 'ON' : 'OFF'}`;
      }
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

  private syncClock(): void {
    const uiSettings = this.config.get().ui;
    if (!this.enabled || !this.doc?.body || !uiSettings.showClock) {
      this.clearClockTimers();
      this.clockEl?.remove();
      this.clockEl = null;
      return;
    }
    this.ensureStyles(this.doc);
    if (!this.clockEl) {
      const clock = this.doc.createElement('div');
      clock.id = CLOCK_ID;
      clock.setAttribute('aria-live', 'off');
      this.doc.body.appendChild(clock);
      this.clockEl = clock;
    }
    const updateText = (): void => {
      if (!this.clockEl) return;
      const latestUi = this.config.get().ui;
      this.clockEl.textContent = formatClockText(new Date(), latestUi.clock24Hour);
    };
    updateText();
    this.clearClockTimers();
    const now = new Date();
    const msUntilNextMinute = Math.max(
      250,
      (60 - now.getSeconds()) * 1000 - now.getMilliseconds(),
    );
    this.clockAlignTimer = setTimeout(() => {
      this.clockAlignTimer = null;
      updateText();
      if (this.enabled && this.config.get().ui.showClock) {
        this.clockIntervalTimer = setInterval(updateText, 60_000);
      }
    }, msUntilNextMinute);
  }

  private clearClockTimers(): void {
    if (this.clockAlignTimer !== null) {
      clearTimeout(this.clockAlignTimer);
      this.clockAlignTimer = null;
    }
    if (this.clockIntervalTimer !== null) {
      clearInterval(this.clockIntervalTimer);
      this.clockIntervalTimer = null;
    }
  }

  private ensureStyles(doc: Document): void {
    if (this.styleEl || !doc.head) {
      return;
    }
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      `:root{--vf-bg:#000000;--vf-surface-1:#09090b;--vf-surface-2:#111318;--vf-surface-3:#181b23;--vf-border:rgba(255,255,255,.12);--vf-accent:#3b82f6;--vf-focus:#60a5fa;--vf-text:#f8fafc;--vf-muted:#e2e8f0;--vf-label:#94a3b8;--vf-safe-x:max(48px,4.5vw);--vf-safe-y:max(27px,4.5vh);--vf-ease:140ms cubic-bezier(.2,0,0,1)}`,
      // Live TV surface AMOLED canvas, navigation rail, and media card focus enhancements
      `html[data-vireoflux-theme="amoled"],html[data-vireoflux-theme="amoled"] body,html[data-vireoflux-theme="amoled"] ytlr-app,html[data-vireoflux-theme="amoled"] ytlr-watch-page{background-color:var(--vf-bg)!important}`,
      `html[data-vireoflux-theme="amoled"] ytlr-guide-response,html[data-vireoflux-theme="amoled"] [role="navigation"]{background-color:rgba(9,9,11,.94)!important;border-inline-end:1px solid var(--vf-border)}`,
      `html[data-vireoflux-theme="amoled"] ytlr-tile-renderer{border-radius:12px;transition:transform var(--vf-ease),box-shadow var(--vf-ease)}`,
      `html[data-vireoflux-theme="amoled"] ytlr-tile-renderer:focus,html[data-vireoflux-theme="amoled"] ytlr-tile-renderer:focus-within{outline:3px solid var(--vf-focus)!important;outline-offset:4px;transform:scale(1.025);box-shadow:0 10px 28px rgba(0,0,0,.85)}`,
      `html[data-vireoflux-reduce-motion="true"] *,html[data-vireoflux-reduce-motion="true"] ytlr-tile-renderer:focus,html[data-vireoflux-reduce-motion="true"] ytlr-tile-renderer:focus-within{transition:none!important;animation:none!important;transform:none!important}`,
      `@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`,
      // Trigger, Clock, Player HUD, and Action Toasts using logical RTL properties & safe overscan margins
      `#${TRIGGER_ID}{position:fixed;inset-block-start:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);z-index:2147483646;background:rgba(0,0,0,.88);color:var(--vf-muted);border:2px solid var(--vf-border);border-radius:999px;padding-block:8px;padding-inline:16px;font:600 clamp(13px,1.05vw,18px)/1.2 system-ui,sans-serif}`,
      `#${CLOCK_ID}{position:fixed;inset-block-start:var(--vf-safe-y);inset-inline-start:var(--vf-safe-x);z-index:2147483646;background:rgba(0,0,0,.88);color:var(--vf-text);border:1px solid var(--vf-border);border-radius:999px;padding-block:6px;padding-inline:14px;font:600 clamp(14px,1.15vw,20px)/1.2 ui-monospace,monospace;letter-spacing:.04em}`,
      `#${HUD_ID}{position:fixed;inset-block-end:var(--vf-safe-y);inset-inline-start:var(--vf-safe-x);z-index:2147483645;background:rgba(9,9,11,.92);color:var(--vf-text);border:1px solid var(--vf-border);border-radius:999px;padding-block:8px;padding-inline:16px;font:600 clamp(13px,1.05vw,18px)/1.2 system-ui,sans-serif;pointer-events:none}`,
      `#${ACTION_TOAST_ID}{position:fixed;inset-block-start:calc(var(--vf-safe-y) + 48px);inset-inline-end:var(--vf-safe-x);z-index:2147483646;background:var(--vf-surface-2);color:var(--vf-text);border:2px solid var(--vf-accent);border-radius:12px;padding-block:10px;padding-inline:18px;font:600 clamp(14px,1.1vw,19px)/1.3 system-ui,sans-serif;pointer-events:none}`,
      `#${TRIGGER_ID}:focus,#${OVERLAY_ID} .vireoflux-setting-row:focus,#${OVERLAY_ID} .vireoflux-category-tab:focus,#vireoflux-skip-toast:focus{outline:3px solid var(--vf-focus);outline-offset:2px;background:var(--vf-surface-3);color:#fff}`,
      // Two-pane TV Settings Overlay
      `#${OVERLAY_ID}{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.97);color:var(--vf-text);display:flex;flex-direction:column;justify-content:center;align-items:center;padding-block:var(--vf-safe-y);padding-inline:var(--vf-safe-x);font-family:system-ui,sans-serif}`,
      `#${OVERLAY_ID} .vireoflux-settings-header{width:min(960px,90vw);margin-block-end:14px;text-align:start}`,
      `#${OVERLAY_ID} .vireoflux-settings-header h2{margin:0;font:700 clamp(22px,1.8vw,34px)/1.2 system-ui,sans-serif;letter-spacing:-.01em}`,
      `#${OVERLAY_ID} .vireoflux-settings-shell{display:flex;gap:20px;width:min(960px,90vw);max-height:76vh}`,
      `#${OVERLAY_ID} .vireoflux-category-rail{display:flex;flex-direction:column;gap:6px;width:min(220px,26vw);flex-shrink:0}`,
      `#${OVERLAY_ID} .vireoflux-category-tab{text-align:start;background:var(--vf-surface-1);color:var(--vf-label);border:1px solid var(--vf-border);border-radius:10px;padding-block:11px;padding-inline:14px;font:600 clamp(14px,1.1vw,19px)/1.25 system-ui,sans-serif}`,
      `#${OVERLAY_ID} .vireoflux-category-tab[aria-selected="true"]{color:var(--vf-text);border-color:var(--vf-accent);background:var(--vf-surface-2)}`,
      `#${OVERLAY_ID} .vireoflux-settings-list{display:flex;flex-direction:column;gap:8px;flex:1;overflow-y:auto;padding:4px}`,
      `#${OVERLAY_ID} .vireoflux-category-heading{color:var(--vf-label);font:700 clamp(11px,.9vw,15px)/1.2 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.08em;margin-block-start:8px;padding-inline:4px;text-align:start}`,
      `#${OVERLAY_ID} .vireoflux-setting-row{text-align:start;background:var(--vf-surface-1);color:var(--vf-muted);border:2px solid var(--vf-border);border-radius:12px;padding-block:13px;padding-inline:18px;font:500 clamp(16px,1.25vw,22px)/1.3 system-ui,sans-serif;transition:background-color var(--vf-ease),border-color var(--vf-ease)}`,
      `#vireoflux-skip-toast{position:fixed;inset-block-end:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);z-index:2147483646;background:var(--vf-surface-2);color:var(--vf-text);border:2px solid var(--vf-accent);border-radius:12px;padding-block:12px;padding-inline:22px;font:600 clamp(15px,1.2vw,21px)/1.3 system-ui,sans-serif}`,
    ].join('');
    doc.head.appendChild(style);
    this.styleEl = style;
  }

  private unmountDom(): void {
    this.clearSkipPrompt();
    this.clearActionToast();
    this.clearClockTimers();
    this.clockEl?.remove();
    this.clockEl = null;
    this.hudEl?.remove();
    this.hudEl = null;
    this.triggerEl?.remove();
    this.triggerEl = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.styleEl?.remove();
    this.styleEl = null;
    this.categoryButtons = [];
    this.rowButtons = [];
  }
}

export function formatClockText(date: Date, use24Hour: boolean): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  if (use24Hour) {
    return `${String(hours).padStart(2, '0')}:${minutes}`;
  }
  const period = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${minutes} ${period}`;
}
