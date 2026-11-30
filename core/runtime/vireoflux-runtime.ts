import {
  ConfigurationStore,
  type StorageAdapter,
} from '../configuration/configuration-store.js';
import type { DisposeFn } from '../events/typed-event-bus.js';
import { ModuleRegistry } from '../lifecycle/module-registry.js';
import { PlaybackStateMachine } from '../lifecycle/playback-state-machine.js';
import { BridgeGuard, redactSensitiveText } from '../security/bridge-guard.js';
import { ContentFilterCoordinator } from '../../modules/content/filter-coordinator.js';
import { ClearViewModule } from '../../modules/interface/clear-view.js';
import {
  SmartSkipModule,
  type FetchLike,
  type ManualSkipPrompt,
  type Scheduler,
} from '../../modules/playback/smart-skip.js';
import { SmartSpeedModule } from '../../modules/playback/smart-speed.js';

export interface VireoFluxRuntimeOptions {
  readonly storage?: StorageAdapter;
  readonly allowedOrigins?: readonly string[];
  readonly fetchFn?: FetchLike;
  readonly scheduler?: Scheduler;
  readonly onSeekTo?: (targetTimeSec: number, sessionId: number) => void;
  readonly onManualSkipPrompt?: (prompt: ManualSkipPrompt) => void;
  readonly onDiagnosticError?: (message: string) => void;
}

/**
 * Cohesive VireoFlux TV local runtime wiring single-owner configuration, security guard,
 * playback session state machine, and lifecycle-managed functional modules.
 */
export class VireoFluxRuntime {
  public readonly config: ConfigurationStore;
  public readonly bridgeGuard: BridgeGuard;
  public readonly playback: PlaybackStateMachine;
  public readonly registry: ModuleRegistry;
  public readonly smartSpeed: SmartSpeedModule;
  public readonly smartSkip: SmartSkipModule;
  public readonly clearView: ClearViewModule;
  public readonly contentFilter: ContentFilterCoordinator;

  private configSub: DisposeFn | null = null;
  private disposed = false;

  public constructor(options?: VireoFluxRuntimeOptions) {
    this.config = new ConfigurationStore(options?.storage);
    this.bridgeGuard = new BridgeGuard(
      options?.allowedOrigins !== undefined
        ? { allowedOrigins: options.allowedOrigins }
        : undefined,
    );
    this.playback = new PlaybackStateMachine();
    this.registry = new ModuleRegistry({
      onModuleError: (moduleId, op, err) => {
        const msg = err instanceof Error ? err.message : String(err);
        options?.onDiagnosticError?.(
          redactSensitiveText(`[${moduleId}:${op}] ${msg}`),
        );
      },
    });

    this.smartSpeed = new SmartSpeedModule({
      config: this.config,
      playback: this.playback,
    });
    this.smartSkip = new SmartSkipModule({
      config: this.config,
      playback: this.playback,
      ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
      ...(options?.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
      onSeekTo: options?.onSeekTo ?? (() => undefined),
      ...(options?.onManualSkipPrompt !== undefined
        ? { onManualPrompt: options.onManualSkipPrompt }
        : {}),
    });
    this.clearView = new ClearViewModule({
      config: this.config,
      ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
    });
    this.contentFilter = new ContentFilterCoordinator({
      config: this.config,
    });

    this.registry.register(this.smartSpeed);
    this.registry.register(this.smartSkip);
    this.registry.register(this.clearView);
    this.registry.register(this.contentFilter);
  }

  public async start(): Promise<void> {
    if (this.disposed) {
      throw new Error('VireoFluxRuntime is disposed');
    }
    const settings = await this.config.load();
    await this.registry.initializeAll();
    await this.syncModuleEnablement(settings);

    this.configSub = this.config.onChange(({ current }) => {
      void this.syncModuleEnablement(current);
    });
  }

  public async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.configSub?.();
    this.configSub = null;
    await this.registry.disposeAll();
    this.playback.dispose();
    this.config.dispose();
  }

  private async syncModuleEnablement(
    settings: ReturnType<ConfigurationStore['get']>,
  ): Promise<void> {
    await this.registry.setEnabled(this.smartSpeed.id, settings.smartSpeed.enabled);
    await this.registry.setEnabled(this.smartSkip.id, settings.smartSkip.enabled);
    await this.registry.setEnabled(this.clearView.id, settings.clearView.enabled);
    await this.registry.setEnabled(this.contentFilter.id, settings.contentFilter.enabled);
  }
}

export {
  BridgeGuard,
  ClearViewModule,
  ConfigurationStore,
  ContentFilterCoordinator,
  ModuleRegistry,
  PlaybackStateMachine,
  SmartSkipModule,
  SmartSpeedModule,
  redactSensitiveText,
};
