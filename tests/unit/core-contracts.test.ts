import { describe, expect, it } from 'vitest';
import {
  ConfigurationStore,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  InMemoryStorageAdapter,
  SETTINGS_STORAGE_KEY,
} from '../../core/configuration/configuration-store.js';
import { ModuleRegistry, type FeatureModule } from '../../core/lifecycle/module-registry.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { BridgeGuard, redactSensitiveText } from '../../core/security/bridge-guard.js';

describe('PlaybackStateMachine', () => {
  it('replaces sessions atomically, aborts prior session signal, and rejects stale updates', () => {
    const machine = new PlaybackStateMachine();
    const first = machine.startSession({ videoId: 'video_one_01', durationSec: 120 });
    expect(first.snapshot.sessionId).toBe(1);
    expect(first.signal.aborted).toBe(false);

    expect(
      machine.updateSession({ sessionId: 1, phase: 'playing', currentTimeSec: 14 }),
    ).toBe(true);
    expect(machine.getSnapshot().phase).toBe('playing');

    const second = machine.startSession({ videoId: 'video_two_02', durationSec: 300 });
    expect(second.snapshot.sessionId).toBe(2);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);

    // Stale session #1 callback cannot alter active session #2.
    expect(
      machine.updateSession({ sessionId: 1, phase: 'paused', currentTimeSec: 99 }),
    ).toBe(false);
    expect(machine.getSnapshot().videoId).toBe('video_two_02');
    expect(machine.getSnapshot().currentTimeSec).toBe(0);

    machine.dispose();
    expect(second.signal.aborted).toBe(true);
  });

  it('rejects invalid transition directly from idle to playing without startSession', () => {
    const machine = new PlaybackStateMachine();
    expect(machine.updateSession({ sessionId: 0, phase: 'playing' })).toBe(false);
    expect(machine.getSnapshot().phase).toBe('idle');
  });
});

describe('BridgeGuard and secret redaction', () => {
  const guard = new BridgeGuard({ allowedOrigins: ['https://www.youtube.com'] });
  const trustedContext = {
    origin: 'https://www.youtube.com',
    isTopFrame: true,
    documentVisibilityState: 'visible' as const,
  };

  it('accepts valid top-frame HTTPS origin commands with finite payloads', () => {
    const res = guard.validate(trustedContext, {
      operation: 'display.setFrameRateHint',
      sessionId: 3,
      payload: { fps: 59.94 },
    });
    expect(res).toEqual({
      ok: true,
      operation: 'display.setFrameRateHint',
      normalizedOrigin: 'https://www.youtube.com',
    });
  });

  it('rejects untrusted origins, iframes, destroyed documents, and package-install commands', () => {
    expect(
      guard.validate(
        { ...trustedContext, origin: 'https://evil.example.com' },
        { operation: 'settings.read' },
      ),
    ).toMatchObject({ ok: false, code: 'UNTRUSTED_ORIGIN' });

    expect(
      guard.validate(
        { ...trustedContext, origin: 'http://www.youtube.com' },
        { operation: 'settings.read' },
      ),
    ).toMatchObject({ ok: false, code: 'UNTRUSTED_ORIGIN' });

    expect(
      guard.validate(
        { ...trustedContext, isTopFrame: false },
        { operation: 'settings.read' },
      ),
    ).toMatchObject({ ok: false, code: 'NON_TOP_FRAME' });

    expect(
      guard.validate(
        { ...trustedContext, isDestroyed: true },
        { operation: 'settings.read' },
      ),
    ).toMatchObject({ ok: false, code: 'DESTROYED_DOCUMENT' });

    expect(
      guard.validate(trustedContext, { operation: 'system.installApk' }),
    ).toMatchObject({ ok: false, code: 'FORBIDDEN_OPERATION' });

    expect(
      guard.validate(trustedContext, {
        operation: 'display.setFrameRateHint',
        payload: { fps: Number.NaN },
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
  });

  it('redacts bearer tokens, cookies, query secrets, and JWTs from logs', () => {
    const raw =
      'Failed GET https://www.youtube.com/tv?access_token=secret123&v=abc Authorization: Bearer tok_98765 Cookie: SAPISID=hash_val jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlX2hlcmVfMTIzNDU';
    const sanitized = redactSensitiveText(raw);
    expect(sanitized).not.toContain('secret123');
    expect(sanitized).not.toContain('tok_98765');
    expect(sanitized).not.toContain('hash_val');
    expect(sanitized).toContain('[REDACTED]');
    expect(sanitized).toContain('[REDACTED_JWT]');
  });
});

describe('ConfigurationStore', () => {
  it('defaults external providers to disabled and rewrites unknown schemas as current', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        smartSpeed: { defaultRate: 1.5 },
      }),
    );

    const store = new ConfigurationStore(storage);
    const loaded = await store.load();
    expect(loaded.schemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
    expect(loaded.smartSpeed.defaultRate).toBe(1.5);
    expect(loaded.smartSkip.enabled).toBe(false);
    expect(loaded.clearView.enabled).toBe(false);
    expect(loaded.contentFilter.enabled).toBe(false);

    // The sanitized snapshot is persisted with the current schema.
    const persisted = JSON.parse(storage.read(SETTINGS_STORAGE_KEY) ?? '{}') as {
      schemaVersion?: number;
    };
    expect(persisted.schemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
  });
});

describe('ModuleRegistry', () => {
  it('isolates a failing module without disrupting healthy sibling modules', async () => {
    const errors: string[] = [];
    const registry = new ModuleRegistry({
      onModuleError: (id, op) => errors.push(`${id}:${op}`),
    });

    const broken: FeatureModule = {
      id: 'broken-mod',
      initialize: () => undefined,
      enable: () => {
        throw new Error('boom');
      },
      disable: () => undefined,
      dispose: () => undefined,
    };
    const healthy: FeatureModule = {
      id: 'healthy-mod',
      initialize: () => undefined,
      enable: () => undefined,
      disable: () => undefined,
      dispose: () => undefined,
    };

    registry.register(broken);
    registry.register(healthy);
    await registry.initializeAll();

    expect(await registry.setEnabled('broken-mod', true)).toBe(false);
    expect(await registry.setEnabled('healthy-mod', true)).toBe(true);
    expect(registry.getStatus('broken-mod')?.state).toBe('faulted');
    expect(registry.getStatus('healthy-mod')?.state).toBe('enabled');
    expect(errors).toEqual(['broken-mod:enable']);

    await registry.disposeAll();
    expect(registry.getStatus('healthy-mod')?.state).toBe('disposed');
  });
});
