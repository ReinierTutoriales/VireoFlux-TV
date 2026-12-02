import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { TypedEventBus, type DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';

export interface ConnectEvents {
  readonly networkChanged: { readonly online: boolean };
  readonly pairingUpdated: { readonly activeSessions: number };
}

export interface PairingSession {
  readonly id: string;
  readonly createdAtMs: number;
}

const MAX_PAIRING_SESSIONS = 4;

/**
 * FluxConnect: event-driven network state and bounded authorized TV-code / DIAL connectivity.
 * Zero idle background polling or redundant servers.
 */
export class FluxConnectModule implements FeatureModule {
  public readonly id = 'flux-connect';

  private readonly config: ConfigurationStore;
  private readonly bus = new TypedEventBus<ConnectEvents>();
  private readonly sessions = new Map<string, PairingSession>();
  private readonly cleanups: DisposeFn[] = [];
  private readonly nowMs: () => number;

  private enabled = false;
  private online = true;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly nowMs?: () => number;
  }) {
    this.config = deps.config;
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  public initialize(): void {
    // Listeners attach only when enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    this.cleanups.push(
      this.config.onChange(({ current }) => {
        if (!current.connect.enabled) {
          this.clearSessions();
        }
      }),
    );
  }

  public disable(): void {
    if (!this.enabled) {
      return;
    }
    this.enabled = false;
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
    this.clearSessions();
  }

  public dispose(): void {
    this.disable();
    this.bus.dispose();
  }

  public on<K extends keyof ConnectEvents>(
    event: K,
    listener: (payload: ConnectEvents[K]) => void,
  ): DisposeFn {
    return this.bus.subscribe(event, listener);
  }

  public isOnline(): boolean {
    return this.online;
  }

  public handleNetworkChange(online: boolean): void {
    if (!this.enabled || this.online === online) {
      return;
    }
    this.online = online;
    this.bus.emit('networkChanged', { online });
  }

  public registerPairingSession(sessionId: string): boolean {
    const settings = this.config.get().connect;
    if (!this.enabled || !settings.enabled || !settings.tvCodeLinkingEnabled) {
      return false;
    }
    const trimmed = sessionId.trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      return false;
    }
    if (!this.sessions.has(trimmed) && this.sessions.size >= MAX_PAIRING_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) {
        this.sessions.delete(oldest);
      }
    }
    this.sessions.set(trimmed, { id: trimmed, createdAtMs: this.nowMs() });
    this.bus.emit('pairingUpdated', { activeSessions: this.sessions.size });
    return true;
  }

  public removePairingSession(sessionId: string): boolean {
    const deleted = this.sessions.delete(sessionId);
    if (deleted) {
      this.bus.emit('pairingUpdated', { activeSessions: this.sessions.size });
    }
    return deleted;
  }

  public getActiveSessionCount(): number {
    return this.sessions.size;
  }

  private clearSessions(): void {
    if (this.sessions.size === 0) {
      return;
    }
    this.sessions.clear();
    this.bus.emit('pairingUpdated', { activeSessions: 0 });
  }
}
