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
import {
  formatMessage,
  hasMessage,
  localizeItemText,
  resolveLocale,
  type FluxLocale,
  type FluxMessageKey,
} from './flux-strings.js';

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
    'FluxShield',
    'Blocks ads in videos and on the home screen',
    (s) => s.contentFilter.enabled,
    (s) => ({ ...s, contentFilter: { ...s.contentFilter, enabled: !s.contentFilter.enabled } }),
  ),
  boolItem(
    'contentFilter.cosmeticFiltering',
    'Protection',
    'Hide promoted content',
    'Removes sponsored cards and shelves',
    (s) => s.contentFilter.cosmeticFiltering,
    (s) => ({
      ...s,
      contentFilter: { ...s.contentFilter, cosmeticFiltering: !s.contentFilter.cosmeticFiltering },
    }),
  ),
  boolItem(
    'smartSpeed.enabled',
    'Playback',
    'Custom speed',
    'Remembers speed and per-channel presets',
    (s) => s.smartSpeed.enabled,
    (s) => ({ ...s, smartSpeed: { ...s.smartSpeed, enabled: !s.smartSpeed.enabled } }),
  ),
  stepItem(
    'smartSpeed.defaultRate',
    'Playback',
    'Default speed',
    'Applied when each video starts',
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
    'Preferred quality',
    'Highest resolution to request',
    (s) => (s.smartSpeed.preferredQuality ?? 'auto') !== 'auto',
    (s) => s.smartSpeed.preferredQuality ?? 'auto',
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
    'Keep audio pitch',
    'Natural voices at other speeds',
    (s) => s.smartSpeed.preservesPitch,
    (s) => ({
      ...s,
      smartSpeed: { ...s.smartSpeed, preservesPitch: !s.smartSpeed.preservesPitch },
    }),
  ),
  boolItem(
    'smartSkip.enabled',
    'Skip',
    'Skip segments',
    'Community-marked sponsors and intros',
    (s) => s.smartSkip.enabled,
    (s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: !s.smartSkip.enabled } }),
  ),
  stepItem(
    'smartSkip.sponsorPolicy',
    'Skip',
    'Sponsors',
    'Skip automatically, ask, or ignore',
    (s) => s.smartSkip.categoryPolicies.sponsor !== 'off',
    (s) => s.smartSkip.categoryPolicies.sponsor,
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
    'Clear titles',
    'Community titles and thumbnails',
    (s) => s.clearView.enabled,
    (s) => ({ ...s, clearView: { ...s.clearView, enabled: !s.clearView.enabled } }),
  ),
  boolItem(
    'display.autoFrameRate',
    'Display',
    'Match frame rate',
    "The display follows the video's frame rate",
    (s) => s.display.enabled && s.display.autoFrameRate,
    (s) => {
      const next = !(s.display.enabled && s.display.autoFrameRate);
      return { ...s, display: { ...s.display, enabled: next, autoFrameRate: next } };
    },
  ),
  boolItem(
    'display.seamlessOnly',
    'Display',
    'Seamless switches only',
    'Avoids switches that blank the screen',
    (s) => s.display.seamlessOnly,
    (s) => ({ ...s, display: { ...s.display, seamlessOnly: !s.display.seamlessOnly } }),
  ),
  boolItem(
    'captions.enabled',
    'Captions',
    'Caption style',
    'Keeps language and style between videos',
    (s) => s.captions.enabled,
    (s) => ({ ...s, captions: { ...s.captions, enabled: !s.captions.enabled } }),
  ),
  stepItem(
    'captions.fontSizePercent',
    'Captions',
    'Caption size',
    'Easier to read from a distance',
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
    'ui.theme',
    'Interface',
    'AMOLED black',
    'Pure black backgrounds; saves power on OLED screens',
    (s) => s.ui.theme === 'amoled',
    (s) => ({ ...s, ui: { ...s.ui, theme: s.ui.theme === 'amoled' ? 'standard' : 'amoled' } }),
  ),
  boolItem(
    'ui.showClock',
    'Interface',
    'Clock',
    'Shows the time in a corner',
    (s) => s.ui.showClock,
    (s) => ({ ...s, ui: { ...s.ui, showClock: !s.ui.showClock } }),
  ),
  boolItem(
    'ui.clock24Hour',
    'Interface',
    '24-hour format',
    '13:00 instead of 1:00 PM',
    (s) => s.ui.clock24Hour,
    (s) => ({ ...s, ui: { ...s.ui, clock24Hour: !s.ui.clock24Hour } }),
  ),
  boolItem(
    'ui.reduceMotion',
    'Interface',
    'Reduce motion',
    'Turns off animations',
    (s) => s.ui.reduceMotion,
    (s) => ({ ...s, ui: { ...s.ui, reduceMotion: !s.ui.reduceMotion } }),
  ),
  boolItem(
    'update.autoCheck',
    'Updates',
    'Update notices',
    'Checks official releases',
    (s) => s.update.enabled && s.update.autoCheck,
    (s) => {
      const next = !(s.update.enabled && s.update.autoCheck);
      return { ...s, update: { ...s.update, enabled: next, autoCheck: next } };
    },
  ),
];

const OVERLAY_ID = 'vireoflux-tv-settings-overlay';
const CLOCK_ID = 'vireoflux-tv-clock';
const HUD_ID = 'vireoflux-player-hud';
const ACTION_TOAST_ID = 'vireoflux-action-toast';
const SKIP_TOAST_ID = 'vireoflux-skip-toast';
const STYLE_ID = 'vireoflux-tv-ui-styles';

const CLOSE_KEYS = new Set(['Escape', 'Backspace', 'GoBack', 'BrowserBack']);
const ACTIVATE_KEYS = new Set(['Enter', ' ', 'Select']);

interface RowView {
  readonly row: HTMLButtonElement;
  readonly label: HTMLElement;
  readonly description: HTMLElement;
  readonly value: HTMLElement | null;
}

/**
 * FluxUI: the VireoFlux TV settings surface, drawn over the TV client without restyling it.
 * - A right-side panel with one scrolling list, section headings, switches and value steppers;
 *   the focused row is inverted for 10-foot legibility. D-pad Up/Down moves, Left/Right steps,
 *   OK toggles, Back closes and restores the previous focus.
 * - Opened from the remote Menu key (native hand-off) or the in-player VireoFlux entry; there is
 *   no permanently visible button.
 * - Text follows the TV language (English or Spanish) unless `ui.locale` pins one.
 * - Player HUD, action toasts, skip prompt and the optional clock use the same quiet styling and
 *   hold no timers while hidden.
 */
export class FluxUIModule implements FeatureModule {
  public readonly id = 'flux-ui';

  private readonly config: ConfigurationStore;
  private readonly bridge: FluxBridgeClient | undefined;
  private readonly getContext: (() => BridgeCallContext) | undefined;
  private readonly doc: Document | null;
  private readonly items: readonly FluxUISettingItem[];
  private readonly inflightWork = new Set<Promise<void>>();

  private enabled = false;
  private isOpenState = false;
  private focusedIndex = 0;
  private previousFocus: Element | null = null;
  private overlayEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private statusTextEl: HTMLElement | null = null;
  private clockEl: HTMLElement | null = null;
  private hudEl: HTMLElement | null = null;
  private actionToastEl: HTMLElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private toastEl: HTMLButtonElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private actionToastTimer: ReturnType<typeof setTimeout> | null = null;
  private clockAlignTimer: ReturnType<typeof setTimeout> | null = null;
  private clockIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private rows: RowView[] = [];
  private keyController: AbortController | null = null;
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

  public getItemIndex(id: string): number {
    return this.items.findIndex((item) => item.id === id);
  }

  /** Active text language: an explicit `ui.locale` of en/es, otherwise the TV system language. */
  public getLocale(): FluxLocale {
    const view = this.doc?.defaultView as (Window & { navigator?: Navigator }) | null | undefined;
    const systemLanguage =
      view?.navigator?.language ??
      (typeof navigator !== 'undefined' ? navigator.language : undefined);
    return resolveLocale(this.config.get().ui.locale, systemLanguage);
  }

  public text(key: FluxMessageKey, params?: Readonly<Record<string, string | number>>): string {
    return formatMessage(this.getLocale(), key, params);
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
    this.keyController?.abort();
    this.keyController = null;
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.statusEl = null;
    this.statusTextEl = null;
    this.rows = [];
    const previousFocus = this.previousFocus as HTMLElement | null;
    this.previousFocus = null;
    if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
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
   * Decides synchronously whether the panel consumes a key, so the DOM listener can call
   * preventDefault() before the event finishes dispatching. Side effects run as tracked work.
   * While open, navigation keys never reach the TV client underneath.
   */
  public routeKey(key: string, options?: { readonly repeat?: boolean }): boolean {
    if (!this.enabled || !this.isOpenState) {
      return false;
    }
    // A held OK key must not toggle the same row repeatedly.
    if (options?.repeat && ACTIVATE_KEYS.has(key)) {
      return true;
    }
    if (CLOSE_KEYS.has(key)) {
      this.close();
      return true;
    }
    if (ACTIVATE_KEYS.has(key)) {
      this.trackWork(this.activateRow(this.focusedIndex));
      return true;
    }
    const currentItem = this.items[this.focusedIndex];
    switch (key) {
      case 'ArrowDown':
        this.focusRow(this.focusedIndex + 1);
        return true;
      case 'ArrowUp':
        this.focusRow(this.focusedIndex - 1);
        return true;
      case 'ArrowRight':
      case 'ArrowLeft':
        if (currentItem?.step) {
          this.trackWork(this.stepRow(this.focusedIndex, key === 'ArrowRight' ? 1 : -1));
        }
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
    const parts: string[] = [];
    if (state.active) {
      if (state.playbackRate !== undefined && Math.abs(state.playbackRate - 1) > 0.001) {
        parts.push(`${Number(state.playbackRate.toFixed(2))}x`);
      }
      if (state.queueTotal !== undefined && state.queueTotal > 0) {
        const position = Math.max(1, (state.queueIndex ?? 0) + 1);
        parts.push(this.text('hud.queue', { position, total: state.queueTotal }));
      }
      if (state.frameRateHz !== undefined && state.frameRateHz !== null && state.frameRateHz > 0) {
        parts.push(this.text('hud.frameRate', { hz: Math.round(state.frameRateHz) }));
      }
      if (state.qualityLabel) {
        parts.push(state.qualityLabel);
      }
    }
    if (parts.length === 0) {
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
    this.hudEl.textContent = parts.join('  ·  ');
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

  private focusRow(index: number): void {
    if (this.items.length === 0) {
      return;
    }
    this.focusedIndex = Math.max(0, Math.min(this.items.length - 1, index));
    const row = this.rows[this.focusedIndex]?.row;
    if (!row) return;
    row.focus();
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' });
    }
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

  private span(doc: Document, className: string, text = ''): HTMLElement {
    const el = doc.createElement('span');
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  private mountOverlay(doc: Document): void {
    if (!doc.body || this.overlayEl) {
      return;
    }
    this.ensureStyles(doc);
    const locale = this.getLocale();
    const overlay = doc.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', formatMessage(locale, 'panel.label'));
    overlay.setAttribute('lang', locale);

    const panel = doc.createElement('div');
    panel.className = 'vf-panel';
    overlay.appendChild(panel);

    const header = doc.createElement('div');
    header.className = 'vf-header';
    const brand = this.span(doc, 'vf-brand');
    brand.appendChild(this.span(doc, 'vf-mark', 'V'));
    brand.appendChild(this.span(doc, 'vf-title', formatMessage(locale, 'panel.title')));
    header.appendChild(brand);
    const status = this.span(doc, 'vf-status');
    status.appendChild(this.span(doc, 'vf-dot'));
    const statusText = this.span(doc, 'vf-status-text');
    status.appendChild(statusText);
    header.appendChild(status);
    panel.appendChild(header);
    this.statusEl = status;
    this.statusTextEl = statusText;

    const list = doc.createElement('div');
    list.className = 'vf-list';
    panel.appendChild(list);

    let lastCategory: string | null = null;
    this.rows = this.items.map((item, index) => {
      const category = item.category ?? 'General';
      if (category !== lastCategory) {
        lastCategory = category;
        const heading = doc.createElement('div');
        heading.className = 'vireoflux-category-heading';
        heading.setAttribute('role', 'heading');
        heading.setAttribute('aria-level', '3');
        const sectionKey = `section.${category}`;
        heading.textContent = hasMessage(sectionKey) ? formatMessage(locale, sectionKey) : category;
        list.appendChild(heading);
      }
      const kind = item.kind ?? 'switch';
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'vireoflux-setting-row';
      row.dataset['index'] = String(index);
      row.dataset['id'] = item.id;
      row.dataset['kind'] = kind;
      row.setAttribute(
        'role',
        kind === 'stepper' ? 'spinbutton' : kind === 'action' ? 'button' : 'switch',
      );
      const copy = localizeItemText(locale, item.id, item);
      const textBox = this.span(doc, 'vf-row-text');
      const label = this.span(doc, 'vf-row-label', copy.label);
      const description = this.span(doc, 'vf-row-desc', copy.description);
      textBox.appendChild(label);
      textBox.appendChild(description);
      row.appendChild(textBox);
      row.setAttribute('aria-label', `${copy.label}. ${copy.description}`);

      const control = this.span(doc, `vf-control vf-control-${kind}`);
      control.setAttribute('aria-hidden', 'true');
      let value: HTMLElement | null = null;
      if (kind === 'stepper') {
        control.appendChild(this.span(doc, 'vf-chevron', '‹'));
        value = this.span(doc, 'vf-value');
        control.appendChild(value);
        control.appendChild(this.span(doc, 'vf-chevron', '›'));
      } else if (kind === 'action') {
        control.appendChild(this.span(doc, 'vf-chevron', '›'));
      } else {
        const track = this.span(doc, 'vf-switch');
        track.appendChild(this.span(doc, 'vf-knob'));
        control.appendChild(track);
      }
      row.appendChild(control);

      row.addEventListener('click', () => {
        this.focusedIndex = index;
        void this.activateRow(index);
      });
      list.appendChild(row);
      return { row, label, description, value };
    });

    const hint = doc.createElement('div');
    hint.className = 'vf-hint';
    hint.textContent = formatMessage(locale, 'panel.hint');
    panel.appendChild(hint);

    // Capture at the window so navigation keys never reach the TV client while the panel is open.
    this.keyController = new AbortController();
    const keyTarget: Pick<EventTarget, 'addEventListener'> = doc.defaultView ?? overlay;
    keyTarget.addEventListener(
      'keydown',
      (event: Event) => {
        const keyEvent = event as KeyboardEvent;
        if (this.routeKey(keyEvent.key, { repeat: Boolean(keyEvent.repeat) })) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
        }
      },
      { capture: true, signal: this.keyController.signal },
    );

    doc.body.appendChild(overlay);
    this.overlayEl = overlay;
  }

  private renderRows(): void {
    const settings = this.config.get();
    const locale = this.getLocale();
    if (this.statusEl && this.statusTextEl) {
      const shieldOn = settings.contentFilter.enabled;
      this.statusEl.setAttribute('data-on', String(shieldOn));
      this.statusTextEl.textContent = formatMessage(locale, shieldOn ? 'shield.on' : 'shield.off');
    }
    this.items.forEach((item, index) => {
      const view = this.rows[index];
      if (!view) return;
      const checked = item.getValue(settings);
      view.row.setAttribute('data-state', checked ? 'on' : 'off');
      if (item.kind === 'stepper' && item.getDisplayValue && view.value) {
        const raw = item.getDisplayValue(settings);
        const valueKey = `value.${raw}`;
        const shown = hasMessage(valueKey) ? formatMessage(locale, valueKey) : raw;
        view.value.textContent = shown;
        view.row.setAttribute('aria-valuetext', shown);
      } else if (item.kind !== 'action') {
        view.row.setAttribute('aria-checked', String(checked));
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
    toast.id = SKIP_TOAST_ID;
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
    style.textContent = FLUX_UI_CSS;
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
    this.overlayEl?.remove();
    this.overlayEl = null;
    this.styleEl?.remove();
    this.styleEl = null;
    this.rows = [];
  }
}

const O = `#${OVERLAY_ID}`;

/**
 * Only VireoFlux elements are styled; the TV client keeps its own look. Sizes derive from one
 * viewport-relative base so 720p, 1080p and 4K layouts keep the same proportions.
 */
const FLUX_UI_CSS = [
  `:root{--vf-base:clamp(14px,1.25vw,40px);--vf-font:"YouTube Sans","Roboto","Google Sans",system-ui,sans-serif;--vf-panel:#1c1c1c;--vf-line:rgba(255,255,255,.08);--vf-track:#454545;--vf-text:#f1f1f1;--vf-muted:#aaaaaa;--vf-faint:#717171;--vf-focus-bg:#f1f1f1;--vf-focus-text:#0f0f0f;--vf-focus-muted:#4d4d4d;--vf-accent:#2fd08f;--vf-safe-x:max(48px,4.5vw);--vf-safe-y:max(27px,4.5vh)}`,
  // AMOLED: pure black backgrounds only. TV client layout, tiles and focus are left untouched.
  `html[data-vireoflux-theme="amoled"]{--vf-panel:#000;--vf-line:rgba(255,255,255,.14);--vf-track:#333}`,
  `html[data-vireoflux-theme="amoled"],html[data-vireoflux-theme="amoled"] body,html[data-vireoflux-theme="amoled"] ytlr-app,html[data-vireoflux-theme="amoled"] ytlr-guide-response,html[data-vireoflux-theme="amoled"] ytlr-watch-page{background-color:#000!important}`,
  // Settings panel: flat surfaces, no full-screen blending layer or blurred shadows, so each
  // frame only repaints the panel. The single entrance animation uses opacity and transform.
  `${O}{position:fixed;inset:0;z-index:2147483647;font-family:var(--vf-font);font-size:var(--vf-base);color:var(--vf-text);pointer-events:none}`,
  `${O} .vf-panel{position:absolute;inset-block:4.5vh;inset-inline-end:2.5vw;width:min(25em,42vw);display:flex;flex-direction:column;background:var(--vf-panel);border:1px solid var(--vf-line);border-radius:1.25em;overflow:hidden;pointer-events:auto;animation:vf-panel-in .16s ease-out}`,
  `@keyframes vf-panel-in{from{opacity:0;transform:translateX(1em)}to{opacity:1;transform:none}}`,
  `${O} .vf-header{display:flex;align-items:center;justify-content:space-between;gap:1em;padding:1.15em 1.25em .7em}`,
  `${O} .vf-brand{display:flex;align-items:center;gap:.55em}`,
  `${O} .vf-mark{display:inline-flex;align-items:center;justify-content:center;width:1.55em;height:1.55em;border-radius:.48em;background:var(--vf-accent);color:#000;font-weight:800;font-size:.95em}`,
  `${O} .vf-title{font-size:1.2em;font-weight:600;letter-spacing:-.01em}`,
  `${O} .vf-status{display:inline-flex;align-items:center;gap:.45em;font-size:.74em;color:var(--vf-muted);white-space:nowrap}`,
  `${O} .vf-dot{width:.6em;height:.6em;border-radius:50%;background:var(--vf-faint)}`,
  `${O} .vf-status[data-on="true"] .vf-dot{background:var(--vf-accent)}`,
  `${O} .vf-list{flex:1;overflow-y:auto;scrollbar-width:none;padding:.2em .6em .6em}`,
  `${O} .vf-list::-webkit-scrollbar{display:none}`,
  `${O} .vireoflux-category-heading{font-size:.72em;font-weight:600;color:var(--vf-faint);letter-spacing:.02em;padding:1.3em .95em .45em}`,
  `${O} .vireoflux-setting-row{display:flex;align-items:center;justify-content:space-between;gap:1em;width:100%;margin:0;padding:.62em .75em;border:0;border-radius:.8em;background:transparent;color:inherit;font:inherit;text-align:start;outline:none;cursor:pointer}`,
  `${O} .vireoflux-setting-row:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text)}`,
  `${O} .vf-row-text{display:flex;flex-direction:column;gap:.18em;min-width:0}`,
  `${O} .vf-row-label{font-size:1em;font-weight:500;line-height:1.25}`,
  `${O} .vf-row-desc{font-size:.74em;line-height:1.3;color:var(--vf-muted)}`,
  `${O} .vireoflux-setting-row:focus .vf-row-desc{color:var(--vf-focus-muted)}`,
  `${O} .vf-control{display:inline-flex;align-items:center;gap:.35em;flex-shrink:0;color:var(--vf-muted)}`,
  `${O} .vireoflux-setting-row:focus .vf-control{color:var(--vf-focus-text)}`,
  `${O} .vf-value{font-size:.9em;font-weight:500;min-width:3.2em;text-align:center}`,
  `${O} .vf-chevron{font-size:1.15em;line-height:1;opacity:.55}`,
  `${O} .vf-control-stepper .vf-chevron{opacity:0}`,
  `${O} .vireoflux-setting-row:focus .vf-control-stepper .vf-chevron{opacity:.8}`,
  `${O} .vf-switch{position:relative;display:inline-block;width:2.15em;height:1.2em;border-radius:1em;background:var(--vf-track)}`,
  `${O} .vf-knob{position:absolute;inset-block-start:.15em;inset-inline-start:.15em;width:.9em;height:.9em;border-radius:50%;background:#c4c4c4;transition:transform .12s}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-switch{background:var(--vf-accent)}`,
  `${O} .vireoflux-setting-row[data-state="on"] .vf-knob{background:#fff;transform:translateX(.95em)}`,
  `${O} .vireoflux-setting-row:focus[data-state="off"] .vf-switch{background:#c9c9c9}`,
  `${O} .vireoflux-setting-row:focus[data-state="off"] .vf-knob{background:#fff}`,
  `${O} .vf-hint{font-size:.68em;color:var(--vf-faint);padding:.95em 1.85em 1.2em;border-top:1px solid var(--vf-line)}`,
  // Ambient surfaces
  `#${CLOCK_ID}{position:fixed;inset-block-start:var(--vf-safe-y);inset-inline-end:var(--vf-safe-x);z-index:2147483646;font:500 calc(var(--vf-base)*.95)/1 var(--vf-font);color:rgba(255,255,255,.82);letter-spacing:.02em;pointer-events:none}`,
  `#${HUD_ID},#${ACTION_TOAST_ID},#${SKIP_TOAST_ID}{position:fixed;z-index:2147483646;font:500 calc(var(--vf-base)*.8)/1.3 var(--vf-font);color:var(--vf-text);background:var(--vf-panel);border:1px solid var(--vf-line);border-radius:2em;padding:.6em 1.2em}`,
  `#${HUD_ID}{inset-block-end:var(--vf-safe-y);inset-inline-start:var(--vf-safe-x);color:var(--vf-muted);pointer-events:none}`,
  `#${ACTION_TOAST_ID}{inset-block-start:calc(var(--vf-safe-y) + 2.2em);inset-inline-end:var(--vf-safe-x);pointer-events:none}`,
  `#${SKIP_TOAST_ID}{inset-block-end:calc(var(--vf-safe-y)*2.2);inset-inline-end:var(--vf-safe-x);font-weight:600;padding:.7em 1.4em;outline:none}`,
  `#${SKIP_TOAST_ID}:focus{background:var(--vf-focus-bg);color:var(--vf-focus-text)}`,
  // Reduce motion: the user setting also quiets the TV client; the system preference covers VireoFlux surfaces.
  `html[data-vireoflux-reduce-motion="true"] *{transition:none!important;animation:none!important}`,
  `@media (prefers-reduced-motion:reduce){${O} *,${O} .vf-panel{transition:none!important;animation:none!important}}`,
].join('');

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
