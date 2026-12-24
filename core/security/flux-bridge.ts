import {
  BridgeGuard,
  redactSensitiveText,
  type AllowedBridgeOperation,
  type BridgeCallContext,
  type BridgeCommandEnvelope,
  type BridgeGuardOptions,
  type BridgeValidationResult,
} from './bridge-guard.js';
import { effectiveAudioCodec, type SmartSpeedSettings, type VideoCodecPreference } from '../configuration/configuration-store.js';

export interface NativeBridgeTransport {
  invoke(
    operation: AllowedBridgeOperation,
    payloadJson: string,
    sessionId?: number,
  ): Promise<unknown> | unknown;
}

export interface NativeCapabilities {
  readonly platform: string;
  readonly supportsFrameRateHint: boolean;
  readonly supportsHdr: boolean;
  readonly contentEngineAvailable: boolean;
  /** Installed package version, when native reports it. */
  readonly appVersion?: string;
  /** Codecs with a hardware decoder on this TV, in the order FluxUI offers them. */
  readonly hardwareVideoCodecs?: readonly string[];
  /** Refresh rates of the display modes this TV offers, as native reports them. */
  readonly supportedRefreshRates?: readonly number[];
  /**
   * The TV's "match content frame rate" setting (patch 0007). A switch that blanks the screen
   * happens only with `always`; `unknown` below Android 12.
   */
  readonly matchContentFrameRate?: 'never' | 'seamless' | 'always' | 'unknown';
}

const DEFAULT_CAPABILITIES: NativeCapabilities = {
  platform: 'portable',
  supportsFrameRateHint: false,
  supportsHdr: false,
  contentEngineAvailable: false,
};

/**
 * A frame-rate hint answer: false when not applied, 'already-matched' when the display already shows
 * the rate, 'not-seamless' when a seamless-only hint has no seamless mode to switch to, 'mode-switch'
 * when Android was asked for the display mode itself, 'no-mode' when the TV offers no fitting rate.
 */
export type FrameRateHintResult = boolean | 'already-matched' | 'not-seamless' | 'mode-switch' | 'no-mode';

export type BridgeInvokeResult<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code:
        | Exclude<BridgeValidationResult, { readonly ok: true }>['code']
        | 'TRANSPORT_ERROR';
      readonly reason: string;
    };

export interface CosmeticSelectorsPayload {
  readonly status: 'ok' | 'empty' | 'error';
  readonly generation: number;
  readonly selectors: readonly string[];
}

/**
 * FluxBridgeClient: enforces BridgeGuard origin/top-frame/lifecycle/schema checks
 * before forwarding typed operations to the native Cobalt/Android boundary.
 */
export class FluxBridgeClient {
  private readonly guard: BridgeGuard;
  private readonly transport: NativeBridgeTransport | undefined;

  public constructor(options?: BridgeGuardOptions & { readonly transport?: NativeBridgeTransport }) {
    this.guard = new BridgeGuard(options);
    this.transport = options?.transport;
  }

  public async invoke<T = unknown>(
    context: BridgeCallContext,
    envelope: BridgeCommandEnvelope,
  ): Promise<BridgeInvokeResult<T>> {
    const validation = this.guard.validate(context, envelope);
    if (!validation.ok) {
      return validation;
    }

    if (!this.transport) {
      return {
        ok: true,
        data: this.localFallback(validation.operation) as T,
      };
    }

    try {
      const payloadJson = JSON.stringify(envelope.payload ?? {});
      const data = await this.transport.invoke(
        validation.operation,
        payloadJson,
        envelope.sessionId,
      );
      return { ok: true, data: data as T };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        code: 'TRANSPORT_ERROR',
        reason: redactSensitiveText(message),
      };
    }
  }

  public queryCapabilities(context: BridgeCallContext): Promise<BridgeInvokeResult<NativeCapabilities>> {
    return this.invoke<NativeCapabilities>(context, { operation: 'capabilities.query' });
  }

  public readSettings(
    context: BridgeCallContext,
  ): Promise<BridgeInvokeResult<Readonly<Record<string, unknown>>>> {
    return this.invoke<Readonly<Record<string, unknown>>>(context, {
      operation: 'settings.read',
    });
  }

  public writeSettings(
    context: BridgeCallContext,
    settingsPatch: Readonly<Record<string, unknown>>,
  ): Promise<BridgeInvokeResult<boolean>> {
    return this.invoke<boolean>(context, {
      operation: 'settings.write',
      payload: settingsPatch,
    });
  }

  public setFrameRateHint(
    context: BridgeCallContext,
    fps: number,
    seamlessOnly: boolean,
    sessionId?: number,
  ): Promise<BridgeInvokeResult<FrameRateHintResult>> {
    return this.invoke<FrameRateHintResult>(context, {
      operation: 'display.setFrameRateHint',
      ...(sessionId !== undefined ? { sessionId } : {}),
      payload: { fps, seamlessOnly },
    });
  }

  public restoreFrameRate(
    context: BridgeCallContext,
    sessionId?: number,
  ): Promise<BridgeInvokeResult<boolean>> {
    return this.invoke<boolean>(context, {
      operation: 'display.restoreFrameRate',
      ...(sessionId !== undefined ? { sessionId } : {}),
    });
  }

  public getCosmeticSelectors(
    context: BridgeCallContext,
  ): Promise<BridgeInvokeResult<CosmeticSelectorsPayload>> {
    return this.invoke<CosmeticSelectorsPayload>(context, {
      operation: 'content.getCosmeticSelectors',
    });
  }

  /** Applies validated FluxShield response options natively; true once native accepted them. */
  public setResponseOptions(
    context: BridgeCallContext,
    options: string,
  ): Promise<BridgeInvokeResult<boolean>> {
    return this.invoke<boolean>(context, {
      operation: 'content.setResponseOptions',
      payload: { options },
    });
  }

  public setAudioPreference(context: BridgeCallContext, settings: SmartSpeedSettings): Promise<BridgeInvokeResult<boolean>> {
    const { audioChannels: channels, audioBitrate: bitrate } = settings;
    const codec = effectiveAudioCodec(settings);
    return this.invoke<boolean>(context, { operation: 'playback.setAudioPreference', payload: { channels, codec, bitrate } });
  }

  /** Stores the preferred video codec, and whether HDR is preferred, natively; true once accepted. */
  public setVideoCodecPreference(
    context: BridgeCallContext,
    codec: VideoCodecPreference,
    hdr = false,
  ): Promise<BridgeInvokeResult<boolean>> {
    return this.invoke<boolean>(context, {
      operation: 'playback.setVideoCodecPreference',
      payload: { codec, hdr },
    });
  }

  private localFallback(operation: AllowedBridgeOperation): unknown {
    switch (operation) {
      case 'capabilities.query':
        return DEFAULT_CAPABILITIES;
      case 'settings.read':
        return {};
      case 'content.getCosmeticSelectors':
        return { status: 'empty', generation: 0, selectors: [] };
      case 'settings.write':
      case 'content.setResponseOptions':
      case 'playback.setAudioPreference':
      case 'playback.setVideoCodecPreference':
      case 'display.setFrameRateHint':
      case 'display.restoreFrameRate':
        return false;
    }
  }
}
