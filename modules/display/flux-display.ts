import type { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import type { DisposeFn } from '../../core/events/typed-event-bus.js';
import type { FeatureModule } from '../../core/lifecycle/module-registry.js';
import type { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import type { BridgeCallContext } from '../../core/security/bridge-guard.js';
import type { FluxBridgeClient, NativeCapabilities } from '../../core/security/flux-bridge.js';

const DEFAULT_RESTORE_FPS = 60;
const MIN_VALID_FPS = 23.9;
const MAX_VALID_FPS = 120;

export class FluxDisplayModule implements FeatureModule {
  public readonly id = 'flux-display';

  private readonly config: ConfigurationStore;
  private readonly playback: PlaybackStateMachine;
  private readonly bridge: FluxBridgeClient;
  private readonly getContext: () => BridgeCallContext;
  private readonly cleanups: DisposeFn[] = [];

  private enabled = false;
  private capabilities: NativeCapabilities | null = null;
  private lastAppliedFps: number | null = null;

  public constructor(deps: {
    readonly config: ConfigurationStore;
    readonly playback: PlaybackStateMachine;
    readonly bridge: FluxBridgeClient;
    readonly getContext: () => BridgeCallContext;
  }) {
    this.config = deps.config;
    this.playback = deps.playback;
    this.bridge = deps.bridge;
    this.getContext = deps.getContext;
  }

  public initialize(): void {
    // Capability query and listeners are deferred until enabled.
  }

  public enable(): void {
    if (this.enabled) {
      return;
    }
    this.enabled = true;
    this.cleanups.push(
      this.playback.on('sessionEnded', () => {
        void this.restoreIfNeeded();
      }),
    );
    this.cleanups.push(
      this.config.onChange(({ current }) => {
        if (!current.display.enabled || !current.display.autoFrameRate) {
          void this.restoreIfNeeded();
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
    void this.restoreIfNeeded();
    this.capabilities = null;
  }

  public dispose(): void {
    this.disable();
  }

  public getLastAppliedFps(): number | null {
    return this.lastAppliedFps;
  }

  public async applyVideoFrameRate(rawFps: number): Promise<boolean> {
    const settings = this.config.get().display;
    if (!this.enabled || !settings.enabled || !settings.autoFrameRate) {
      return false;
    }
    if (!Number.isFinite(rawFps) || rawFps < MIN_VALID_FPS || rawFps > MAX_VALID_FPS) {
      return false;
    }

    const normalizedFps = normalizeFrameRate(rawFps);
    if (this.lastAppliedFps !== null && Math.abs(this.lastAppliedFps - normalizedFps) < 0.05) {
      return true;
    }

    const caps = await this.ensureCapabilities();
    if (!this.enabled || !caps.supportsFrameRateHint) {
      return false;
    }

    const sessionId = this.playback.getSnapshot().sessionId;
    const result = await this.bridge.setFrameRateHint(
      this.getContext(),
      normalizedFps,
      settings.seamlessOnly,
      sessionId > 0 ? sessionId : undefined,
    );
    if (result.ok && result.data) {
      this.lastAppliedFps = normalizedFps;
      return true;
    }
    return false;
  }

  private async ensureCapabilities(): Promise<NativeCapabilities> {
    if (this.capabilities) {
      return this.capabilities;
    }
    const res = await this.bridge.queryCapabilities(this.getContext());
    if (res.ok) {
      this.capabilities = res.data;
      return res.data;
    }
    return {
      platform: 'portable',
      supportsFrameRateHint: false,
      supportsSeamlessFrameRate: false,
      supportsHdr: false,
      contentEngineAvailable: false,
    };
  }

  private async restoreIfNeeded(): Promise<void> {
    if (this.lastAppliedFps === null) {
      return;
    }
    const settings = this.config.get().display;
    const prev = this.lastAppliedFps;
    this.lastAppliedFps = null;
    if (!settings.restoreOnExit || Math.abs(prev - DEFAULT_RESTORE_FPS) < 0.05) {
      return;
    }
    const caps = this.capabilities;
    if (!caps?.supportsFrameRateHint) {
      return;
    }
    await this.bridge.setFrameRateHint(
      this.getContext(),
      DEFAULT_RESTORE_FPS,
      settings.seamlessOnly,
    );
  }
}

function normalizeFrameRate(fps: number): number {
  const standards = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 119.88, 120];
  for (const std of standards) {
    if (Math.abs(fps - std) <= 0.04) {
      return std;
    }
  }
  return Math.round(fps * 1000) / 1000;
}
