import {
  ConfigurationStore,
  type StorageAdapter,
} from '../configuration/configuration-store.js';
import type { DisposeFn } from '../events/typed-event-bus.js';
import { ModuleRegistry } from '../lifecycle/module-registry.js';
import { PlaybackStateMachine } from '../lifecycle/playback-state-machine.js';
import { BridgeGuard, redactSensitiveText } from '../security/bridge-guard.js';
import {
  ContentFilterCoordinator,
  type FilterCompilerFactory,
} from '../../modules/content/filter-coordinator.js';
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
  readonly contentFilterCompiler?: FilterCompilerFactory;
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
  private startup: Promise<void> | undefined;
  private shutdown: Promise<void> | undefined;
  private settingsQueue = Promise.resolve();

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
      ...(options?.contentFilterCompiler !== undefined
        ? { compileBackend: options.contentFilterCompiler }
        : {}),
    });

    this.registry.register(this.smartSpeed);
    this.registry.register(this.smartSkip);
    this.registry.register(this.clearView);
    this.registry.register(this.contentFilter);
  }

  public async start(): Promise<void> {
    if (this.shutdown) {
      throw new Error('VireoFluxRuntime is disposed');
    }
    this.startup ??= this.initialize().catch((error: unknown) => {
      this.configSub?.();
      this.configSub = null;
      this.startup = undefined;
      throw error;
    });
    return this.startup;
  }

  public dispose(): Promise<void> {
    this.shutdown ??= this.releaseResources();
    return this.shutdown;
  }

  private async initialize(): Promise<void> {
    await this.config.load();
    if (this.shutdown) {
      return;
    }
    await this.registry.initializeAll();
    if (this.shutdown) {
      return;
    }

    this.configSub = this.config.onChange(({ previous, current }) => {
      if (
        previous.smartSpeed.enabled !== current.smartSpeed.enabled ||
        previous.smartSkip.enabled !== current.smartSkip.enabled ||
        previous.clearView.enabled !== current.clearView.enabled ||
        previous.contentFilter.enabled !== current.contentFilter.enabled
      ) {
        this.queueModuleEnablement(current);
      }
    });
    await this.queueModuleEnablement(this.config.get());
  }

  private async releaseResources(): Promise<void> {
    this.configSub?.();
    this.configSub = null;
    await this.startup?.catch(() => undefined);
    await this.settingsQueue;
    try {
      await this.registry.disposeAll();
    } finally {
      this.playback.dispose();
      this.config.dispose();
    }
  }

  private queueModuleEnablement(
    settings: ReturnType<ConfigurationStore['get']>,
  ): Promise<void> {
    const transition = this.settingsQueue.then(async () => {
      if (!this.shutdown) {
        await this.syncModuleEnablement(settings);
      }
    });
    // Keep the queue usable after a failed transition.
    this.settingsQueue = transition.catch(() => undefined);
    return transition;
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
