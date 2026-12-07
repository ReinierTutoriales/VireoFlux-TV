import type { DisposeFn } from '../events/typed-event-bus.js';

export type FluxCommandId =
  | 'playback.playPause'
  | 'playback.seekBy'
  | 'playback.seekTo'
  | 'playback.next'
  | 'playback.previous'
  | 'speed.stepUp'
  | 'speed.stepDown'
  | 'speed.reset'
  | 'skip.undo'
  | 'captions.toggle'
  | 'ui.toggleSettings'
  | 'ui.back'
  | (string & {});

export interface FluxCommandContext {
  readonly sessionId?: number;
  readonly source?: 'dpad' | 'mediaKey' | 'ui' | 'api';
  readonly targetElement?: unknown;
}

export interface FluxCommandDescriptor<TArgs = undefined, TResult = undefined> {
  readonly id: FluxCommandId;
  readonly description: string;
  readonly validateArgs?: (args: unknown) => args is TArgs;
  readonly isAvailable?: (context: FluxCommandContext) => boolean;
  readonly execute: (args: TArgs, context: FluxCommandContext) => Promise<TResult> | TResult;
}

export type FluxCommandOutcome<TResult = unknown> =
  | { readonly handled: true; readonly result: TResult }
  | { readonly handled: false; readonly reason: 'UNKNOWN_COMMAND' | 'UNAVAILABLE' | 'INVALID_ARGS' | 'RECURSION_BLOCKED' | 'DISPOSED' };

export interface CompatibilityAdapter {
  readonly id: string;
  dispose(): void;
}

/**
 * FluxCommand: typed command registry, argument validation, capability detection,
 * isolated per-document compatibility adapters, and recursion/duplicate protection.
 */
export class FluxCommandDispatcher {
  private readonly commands = new Map<string, FluxCommandDescriptor<unknown, unknown>>();
  private readonly activeCommands = new Set<string>();
  private readonly fallbackHandlers = new Set<(id: string, args: unknown, context: FluxCommandContext) => boolean>();
  private readonly adapters = new Map<string, CompatibilityAdapter>();
  private boundDocument: object | null = null;
  private disposed = false;

  public register<TArgs = void, TResult = void>(
    descriptor: FluxCommandDescriptor<TArgs, TResult>,
  ): DisposeFn {
    if (this.disposed) {
      return () => undefined;
    }
    if (!descriptor.id || descriptor.id.trim().length === 0) {
      throw new Error('FluxCommand id must be non-empty');
    }
    if (this.commands.has(descriptor.id)) {
      throw new Error(`FluxCommand already registered: ${descriptor.id}`);
    }
    const entry = descriptor as FluxCommandDescriptor<unknown, unknown>;
    this.commands.set(descriptor.id, entry);
    return () => {
      if (this.commands.get(descriptor.id) === entry) {
        this.commands.delete(descriptor.id);
      }
    };
  }

  public registerFallback(
    handler: (id: string, args: unknown, context: FluxCommandContext) => boolean,
  ): DisposeFn {
    if (this.disposed) {
      return () => undefined;
    }
    this.fallbackHandlers.add(handler);
    return () => {
      this.fallbackHandlers.delete(handler);
    };
  }

  public resolveAdapter<T extends CompatibilityAdapter>(
    doc: object,
    key: string,
    factory: (doc: object) => T | null,
  ): T | null {
    if (this.disposed) {
      return null;
    }
    if (this.boundDocument !== doc) {
      this.invalidateAdapters();
      this.boundDocument = doc;
    }
    const cached = this.adapters.get(key);
    if (cached) {
      return cached as T;
    }
    const created = factory(doc);
    if (created) {
      this.adapters.set(key, created);
    }
    return created;
  }

  public invalidateAdapters(): void {
    for (const adapter of this.adapters.values()) {
      try {
        adapter.dispose();
      } catch {
        // Best-effort adapter cleanup.
      }
    }
    this.adapters.clear();
    this.boundDocument = null;
  }

  public hasCommand(id: FluxCommandId): boolean {
    return this.commands.has(id);
  }

  /**
   * Runs a command whose handler answers synchronously, so a key event can be consumed before the
   * page sees it. Returns the result, or `undefined` when the command is unknown, unavailable,
   * given invalid arguments, already running, or its handler is asynchronous (then it still runs).
   */
  public executeNow(id: FluxCommandId, args?: unknown, context: FluxCommandContext = {}): unknown {
    if (this.disposed || this.activeCommands.has(id)) return undefined;
    const descriptor = this.commands.get(id);
    if (!descriptor) return undefined;
    if (descriptor.validateArgs && !descriptor.validateArgs(args)) return undefined;
    if (descriptor.isAvailable && !descriptor.isAvailable(context)) return undefined;
    this.activeCommands.add(id);
    let result: unknown;
    try {
      result = descriptor.execute(args, context);
    } finally {
      this.activeCommands.delete(id);
    }
    if (result instanceof Promise) {
      void result.catch(() => undefined);
      return undefined;
    }
    return result;
  }

  public async execute<TArgs = void, TResult = unknown>(
    id: FluxCommandId,
    args?: TArgs,
    context: FluxCommandContext = {},
  ): Promise<FluxCommandOutcome<TResult>> {
    if (this.disposed) {
      return { handled: false, reason: 'DISPOSED' };
    }
    if (this.activeCommands.has(id)) {
      return { handled: false, reason: 'RECURSION_BLOCKED' };
    }

    const descriptor = this.commands.get(id);
    if (!descriptor) {
      for (const fallback of this.fallbackHandlers) {
        if (fallback(id, args, context)) {
          return { handled: true, result: undefined as TResult };
        }
      }
      return { handled: false, reason: 'UNKNOWN_COMMAND' };
    }

    if (descriptor.validateArgs && !descriptor.validateArgs(args)) {
      return { handled: false, reason: 'INVALID_ARGS' };
    }
    if (descriptor.isAvailable && !descriptor.isAvailable(context)) {
      return { handled: false, reason: 'UNAVAILABLE' };
    }

    this.activeCommands.add(id);
    try {
      const result = await descriptor.execute(args, context);
      return { handled: true, result: result as TResult };
    } finally {
      this.activeCommands.delete(id);
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.invalidateAdapters();
    this.commands.clear();
    this.fallbackHandlers.clear();
    this.activeCommands.clear();
  }
}
