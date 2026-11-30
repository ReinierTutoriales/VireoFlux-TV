export type DisposeFn = () => void;

export type EventListener<TPayload> = (payload: TPayload) => void;

export interface EventBusOptions {
  readonly onListenerError?: (eventName: string, error: unknown) => void;
}

/**
 * Deterministic, bounded typed event bus with per-listener failure isolation.
 */
export class TypedEventBus<TEvents extends { readonly [K in keyof TEvents]: unknown }> {
  private readonly listeners = new Map<keyof TEvents, Set<EventListener<unknown>>>();
  private readonly onListenerError: ((eventName: string, error: unknown) => void) | undefined;
  private disposed = false;

  public constructor(options?: EventBusOptions) {
    this.onListenerError = options?.onListenerError;
  }

  public subscribe<K extends keyof TEvents>(
    event: K,
    listener: EventListener<TEvents[K]>,
  ): DisposeFn {
    if (this.disposed) {
      return () => undefined;
    }
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const untyped = listener as EventListener<unknown>;
    set.add(untyped);

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.listeners.get(event);
      if (!current) {
        return;
      }
      current.delete(untyped);
      if (current.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  public emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void {
    if (this.disposed) {
      return;
    }
    const set = this.listeners.get(event);
    if (!set || set.size === 0) {
      return;
    }
    // Snapshot listeners so re-entrant subscribe/unsubscribe during dispatch is deterministic.
    const snapshot = Array.from(set);
    for (const listener of snapshot) {
      try {
        listener(payload);
      } catch (error) {
        this.onListenerError?.(String(event), error);
      }
    }
  }

  public listenerCount<K extends keyof TEvents>(event?: K): number {
    if (event !== undefined) {
      return this.listeners.get(event)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  public dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}
