export type ModuleLifecycleState =
  | 'registered'
  | 'initialized'
  | 'enabled'
  | 'disabled'
  | 'faulted'
  | 'disposed';

export interface FeatureModule {
  readonly id: string;
  initialize(): Promise<void> | void;
  enable(): Promise<void> | void;
  disable(): Promise<void> | void;
  dispose(): Promise<void> | void;
}

export interface ModuleStatus {
  readonly id: string;
  readonly state: ModuleLifecycleState;
  readonly lastError: string | null;
}

export interface ModuleRegistryOptions {
  readonly onModuleError?: (moduleId: string, operation: string, error: unknown) => void;
}

interface ManagedModuleEntry {
  readonly module: FeatureModule;
  state: ModuleLifecycleState;
  lastError: string | null;
}

/**
 * Coordinates lifecycle transitions (`initialize`, `enable`, `disable`, `dispose`) across
 * owned feature modules with strict failure isolation.
 */
export class ModuleRegistry {
  private readonly entries = new Map<string, ManagedModuleEntry>();
  private readonly onModuleError:
    | ((moduleId: string, operation: string, error: unknown) => void)
    | undefined;
  private disposed = false;

  public constructor(options?: ModuleRegistryOptions) {
    this.onModuleError = options?.onModuleError;
  }

  public register(module: FeatureModule): void {
    if (this.disposed) {
      throw new Error('Cannot register module after registry disposal');
    }
    if (this.entries.has(module.id)) {
      throw new Error(`Duplicate module id: ${module.id}`);
    }
    this.entries.set(module.id, {
      module,
      state: 'registered',
      lastError: null,
    });
  }

  public async initializeAll(): Promise<void> {
    for (const entry of this.entries.values()) {
      if (entry.state !== 'registered') {
        continue;
      }
      await this.runIsolated(entry, 'initialize', async () => {
        await entry.module.initialize();
        entry.state = 'initialized';
      });
    }
  }

  public async setEnabled(moduleId: string, enabled: boolean): Promise<boolean> {
    const entry = this.entries.get(moduleId);
    if (!entry || this.disposed || entry.state === 'disposed') {
      return false;
    }

    if (enabled) {
      if (entry.state === 'enabled') {
        return true;
      }
      if (entry.state === 'registered') {
        const initOk = await this.runIsolated(entry, 'initialize', async () => {
          await entry.module.initialize();
          entry.state = 'initialized';
        });
        if (!initOk) {
          return false;
        }
      }
      return this.runIsolated(entry, 'enable', async () => {
        await entry.module.enable();
        entry.state = 'enabled';
        entry.lastError = null;
      });
    }

    if (entry.state !== 'enabled') {
      if (entry.state === 'initialized' || entry.state === 'registered') {
        entry.state = 'disabled';
      }
      return true;
    }

    return this.runIsolated(entry, 'disable', async () => {
      await entry.module.disable();
      entry.state = 'disabled';
    });
  }

  public getStatus(moduleId: string): ModuleStatus | null {
    const entry = this.entries.get(moduleId);
    if (!entry) {
      return null;
    }
    return {
      id: entry.module.id,
      state: entry.state,
      lastError: entry.lastError,
    };
  }

  public listStatuses(): readonly ModuleStatus[] {
    return Array.from(this.entries.values(), (entry) => ({
      id: entry.module.id,
      state: entry.state,
      lastError: entry.lastError,
    }));
  }

  public async disposeAll(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const reversed = Array.from(this.entries.values()).reverse();
    for (const entry of reversed) {
      if (entry.state === 'enabled') {
        await this.runIsolated(entry, 'disable', async () => {
          await entry.module.disable();
        });
      }
      await this.runIsolated(entry, 'dispose', async () => {
        await entry.module.dispose();
      });
      entry.state = 'disposed';
    }
  }

  private async runIsolated(
    entry: ManagedModuleEntry,
    operation: string,
    fn: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (error) {
      entry.state = 'faulted';
      entry.lastError = error instanceof Error ? error.message : String(error);
      this.onModuleError?.(entry.module.id, operation, error);
      return false;
    }
  }
}
