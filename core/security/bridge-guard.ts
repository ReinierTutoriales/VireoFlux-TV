import { VIDEO_CODEC_PREFERENCES } from '../configuration/configuration-store.js';
import { isValidResponseOptions } from '../../modules/content/response-options.js';

export type AllowedBridgeOperation =
  | 'capabilities.query'
  | 'settings.read'
  | 'settings.write'
  | 'display.setFrameRateHint'
  | 'display.restoreFrameRate'
  | 'content.getCosmeticSelectors'
  | 'content.getGenericCosmeticSelectors'
  | 'content.setResponseOptions'
  | 'playback.setVideoCodecPreference'
  | 'diagnostics.recordEvent';

const ALLOWED_OPERATIONS: ReadonlySet<string> = new Set<AllowedBridgeOperation>([
  'capabilities.query',
  'settings.read',
  'settings.write',
  'display.setFrameRateHint',
  'display.restoreFrameRate',
  'content.getCosmeticSelectors',
  'content.getGenericCosmeticSelectors',
  'content.setResponseOptions',
  'playback.setVideoCodecPreference',
  'diagnostics.recordEvent',
]);

const FORBIDDEN_OPERATION_PATTERNS: readonly RegExp[] = [
  /install/i,
  /apk/i,
  /package/i,
  /shell/i,
  /exec/i,
  /eval/i,
];

export interface BridgeCallContext {
  readonly origin: string;
  readonly isTopFrame: boolean;
  readonly documentVisibilityState: 'visible' | 'hidden' | 'prerender';
  readonly isDestroyed?: boolean;
}

export interface BridgeCommandEnvelope {
  readonly operation: string;
  readonly sessionId?: number;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export type BridgeValidationResult =
  | {
      readonly ok: true;
      readonly operation: AllowedBridgeOperation;
      readonly normalizedOrigin: string;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'DESTROYED_DOCUMENT'
        | 'NON_TOP_FRAME'
        | 'UNTRUSTED_ORIGIN'
        | 'FORBIDDEN_OPERATION'
        | 'UNKNOWN_OPERATION'
        | 'INVALID_PAYLOAD';
      readonly reason: string;
    };

export interface BridgeGuardOptions {
  readonly allowedOrigins?: readonly string[];
  readonly maxPayloadBytes?: number;
}

const DEFAULT_ALLOWED_ORIGINS: readonly string[] = ['https://www.youtube.com'];
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024;

/**
 * Enforces least-privilege origin, top-frame, document-lifecycle, and payload validation
 * at the web-to-native runtime adapter boundary. Deny by default; never permits package installation.
 */
export class BridgeGuard {
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly maxPayloadBytes: number;

  public constructor(options?: BridgeGuardOptions) {
    const origins = options?.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
    const normalized = new Set<string>();
    for (const candidate of origins) {
      const parsed = normalizeHttpsOrigin(candidate);
      if (!parsed) {
        throw new Error(`BridgeGuard allowlist entry must be a strict HTTPS origin: ${candidate}`);
      }
      normalized.add(parsed);
    }
    if (normalized.size === 0) {
      throw new Error('BridgeGuard requires at least one explicit HTTPS origin');
    }
    this.allowedOrigins = normalized;
    this.maxPayloadBytes = options?.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  }

  public validate(
    context: BridgeCallContext,
    envelope: BridgeCommandEnvelope,
  ): BridgeValidationResult {
    if (context.isDestroyed === true) {
      return {
        ok: false,
        code: 'DESTROYED_DOCUMENT',
        reason: 'Rejected bridge call from destroyed document lifecycle',
      };
    }

    if (!context.isTopFrame) {
      return {
        ok: false,
        code: 'NON_TOP_FRAME',
        reason: 'Rejected bridge call from non-top-level frame',
      };
    }

    const normalizedOrigin = normalizeHttpsOrigin(context.origin);
    if (!normalizedOrigin || !this.allowedOrigins.has(normalizedOrigin)) {
      return {
        ok: false,
        code: 'UNTRUSTED_ORIGIN',
        reason: 'Rejected bridge call from untrusted origin',
      };
    }

    for (const pattern of FORBIDDEN_OPERATION_PATTERNS) {
      if (pattern.test(envelope.operation)) {
        return {
          ok: false,
          code: 'FORBIDDEN_OPERATION',
          reason: `Forbidden privileged capability requested: ${envelope.operation}`,
        };
      }
    }

    if (!ALLOWED_OPERATIONS.has(envelope.operation)) {
      return {
        ok: false,
        code: 'UNKNOWN_OPERATION',
        reason: `Unrecognized operation: ${envelope.operation}`,
      };
    }

    if (
      envelope.sessionId !== undefined &&
      (!Number.isSafeInteger(envelope.sessionId) || envelope.sessionId < 0)
    ) {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        reason: 'sessionId must be a non-negative safe integer',
      };
    }

    if (
      (envelope.operation === 'settings.write' ||
        envelope.operation === 'display.setFrameRateHint' ||
        envelope.operation === 'content.getGenericCosmeticSelectors' ||
        envelope.operation === 'content.setResponseOptions' ||
        envelope.operation === 'playback.setVideoCodecPreference' ||
        envelope.operation === 'diagnostics.recordEvent') &&
      envelope.payload === undefined
    ) {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        reason: `Operation ${envelope.operation} requires a payload`,
      };
    }

    if (envelope.payload !== undefined) {
      if (!isPlainObject(envelope.payload) || !hasOnlySafeJsonValues(envelope.payload, 0)) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Payload must be a bounded plain object with finite JSON-compatible values',
        };
      }
      const encodedBytes = new TextEncoder().encode(JSON.stringify(envelope.payload)).byteLength;
      if (encodedBytes > this.maxPayloadBytes) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: `Payload size ${encodedBytes} exceeds budget ${this.maxPayloadBytes}`,
        };
      }
      if (
        envelope.operation === 'display.setFrameRateHint' &&
        !isValidFrameRatePayload(envelope.payload)
      ) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Invalid frame-rate hint payload',
        };
      }
      if (
        envelope.operation === 'settings.write' &&
        !isValidSettingsWritePayload(envelope.payload)
      ) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Invalid or unallowlisted settings.write payload',
        };
      }
      if (
        envelope.operation === 'content.setResponseOptions' &&
        !isValidResponseOptionsPayload(envelope.payload)
      ) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Invalid FluxShield response options payload',
        };
      }
      if (
        envelope.operation === 'playback.setVideoCodecPreference' &&
        !isValidVideoCodecPayload(envelope.payload)
      ) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Invalid video codec preference payload',
        };
      }
      if (
        envelope.operation === 'content.getGenericCosmeticSelectors' &&
        !isValidGenericCosmeticPayload(envelope.payload)
      ) {
        return {
          ok: false,
          code: 'INVALID_PAYLOAD',
          reason: 'Invalid generic cosmetic token payload',
        };
      }
    }

    return {
      ok: true,
      operation: envelope.operation as AllowedBridgeOperation,
      normalizedOrigin,
    };
  }
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]'],
  [
    /([?&](?:access_token|refresh_token|id_token|api_key|key|token|auth|sid|sapid|apisid|sapisid)=)[^&#\s]+/gi,
    '$1[REDACTED]',
  ],
  [
    /\b((?:SAPISID|APISID|HSID|SSID|SID|__Secure-[A-Za-z0-9_-]+)=)[^;\s]+/g,
    '$1[REDACTED]',
  ],
  [/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_JWT]'],
];

/**
 * Redacts credentials, bearer tokens, session cookies, and query keys from local diagnostic messages.
 */
export function redactSensitiveText(input: string): string {
  let sanitized = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

function normalizeHttpsOrigin(raw: string): string | null {
  if (!raw || raw === '*' || raw === 'null') {
    return null;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
      return null;
    }
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      // Accept pure origins only, rejecting path/query confusion.
      if (raw !== url.origin) {
        return null;
      }
    }
    return url.origin;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  return !Object.prototype.hasOwnProperty.call(value, '__proto__');
}

function hasOnlySafeJsonValues(value: unknown, depth: number): boolean {
  if (depth > 6) {
    return false;
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    if (value.length > 128) {
      return false;
    }
    return value.every((item) => hasOnlySafeJsonValues(item, depth + 1));
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 64) {
      return false;
    }
    return keys.every(
      (key) =>
        key !== '__proto__' &&
        key !== 'constructor' &&
        key !== 'prototype' &&
        hasOnlySafeJsonValues(value[key], depth + 1),
    );
  }
  return false;
}

function isValidFrameRatePayload(payload: Readonly<Record<string, unknown>>): boolean {
  const fps = payload['fps'];
  const seamlessOnly = payload['seamlessOnly'];
  if (seamlessOnly !== undefined && typeof seamlessOnly !== 'boolean') {
    return false;
  }
  return typeof fps === 'number' && Number.isFinite(fps) && fps >= 23.9 && fps <= 120;
}

const ALLOWED_NATIVE_SETTING_KEYS: ReadonlySet<string> = new Set([
  'contentEngineEnabled',
  'autoFrameRateEnabled',
]);

function isValidSettingsWritePayload(payload: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(payload);
  if (keys.length === 0 || keys.length > ALLOWED_NATIVE_SETTING_KEYS.size) {
    return false;
  }
  return keys.every(
    (key) => ALLOWED_NATIVE_SETTING_KEYS.has(key) && typeof payload[key] === 'boolean',
  );
}

function isValidResponseOptionsPayload(payload: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(payload);
  const options = payload['options'];
  return (
    keys.length === 1 && typeof options === 'string' && isValidResponseOptions(options)
  );
}

function isValidVideoCodecPayload(payload: Readonly<Record<string, unknown>>): boolean {
  const codec = payload['codec'];
  return (
    Object.keys(payload).length === 1 &&
    VIDEO_CODEC_PREFERENCES.some((name) => name === codec)
  );
}

function isValidGenericCosmeticPayload(payload: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(payload);
  if (keys.length !== 2) {
    return false;
  }
  const classes = payload['classes'];
  const ids = payload['ids'];
  return (
    typeof classes === 'string' &&
    typeof ids === 'string' &&
    classes.length <= 8192 &&
    ids.length <= 8192
  );
}
