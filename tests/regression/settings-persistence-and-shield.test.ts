import { describe, expect, it } from 'vitest';
import {
  ConfigurationStore,
  createSettingsStorage,
  InMemoryStorageAdapter,
  SETTINGS_STORAGE_KEY,
  WebStorageAdapter,
} from '../../core/configuration/configuration-store.js';
import { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import { FluxUIModule } from '../../modules/interface/flux-ui.js';

const TRUSTED_CTX = {
  origin: 'https://www.youtube.com',
  isTopFrame: true,
  documentVisibilityState: 'visible' as const,
};

class FakeStorageArea {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

describe('settings persistence (regression: settings were kept only in memory)', () => {
  it('persists a change through a Web Storage area and restores it in a new store instance', async () => {
    const area = new FakeStorageArea();
    const first = new ConfigurationStore(new WebStorageAdapter(area));
    await first.load();
    await first.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, defaultRate: 1.75 } }));

    expect(area.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();

    const second = new ConfigurationStore(new WebStorageAdapter(area));
    const restored = await second.load();
    expect(restored.smartSpeed.defaultRate).toBe(1.75);
  });

  it('starts settings of earlier versions with the normal size and contrast, and refuses unknown sizes', async () => {
    const area = new FakeStorageArea();
    const load = async (ui: object) => {
      area.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 5, ui }));
      return (await new ConfigurationStore(new WebStorageAdapter(area)).load()).ui;
    };
    expect(await load({ theme: 'standard' })).toMatchObject({ theme: 'standard', menuSize: 'normal', highContrast: false });
    expect(await load({ menuSize: 'larger', highContrast: true })).toMatchObject({ menuSize: 'larger', highContrast: true });
    expect(await load({ menuSize: 'huge', highContrast: 1 })).toMatchObject({ menuSize: 'normal', highContrast: false });
  });

  it('uses the persistent adapter when Web Storage is usable', () => {
    const area = new FakeStorageArea();
    const adapter = createSettingsStorage({ localStorage: area as unknown as Storage });
    expect(adapter).toBeInstanceOf(WebStorageAdapter);
  });

  it('degrades to in-memory settings instead of failing when storage access throws', async () => {
    const denied = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => undefined,
    };
    const adapter = createSettingsStorage({ localStorage: denied as unknown as Storage });
    expect(adapter).toBeInstanceOf(InMemoryStorageAdapter);

    const store = new ConfigurationStore(adapter);
    await store.load();
    await expect(store.update((s) => s)).resolves.toBeDefined();
  });

  it('falls back to in-memory when no storage area exists on the view', () => {
    expect(createSettingsStorage(null)).toBeInstanceOf(InMemoryStorageAdapter);
    expect(createSettingsStorage({})).toBeInstanceOf(InMemoryStorageAdapter);
  });
});

describe('FluxShield row (regression: UI state diverged from native result)', () => {
  async function toggleShieldWith(invoke: () => Promise<unknown>): Promise<boolean> {
    const store = new ConfigurationStore();
    await store.load();
    const bridge = new FluxBridgeClient({ transport: { invoke: invoke as never } });
    const ui = new FluxUIModule({
      config: store,
      bridge,
      getContext: () => TRUSTED_CTX,
      document: null,
    });
    ui.enable();
    ui.open();
    await ui.handleKeyDown('Enter'); // opens the FluxShield page
    await ui.handleKeyDown('Enter'); // toggles FluxShield
    const enabled = store.get().contentFilter.enabled;
    ui.dispose();
    return enabled;
  }

  it('keeps FluxShield on when native confirms the write', async () => {
    expect(await toggleShieldWith(async () => true)).toBe(true);
  });

  it('rolls the setting back when native reports the write was not applied', async () => {
    expect(await toggleShieldWith(async () => false)).toBe(false);
  });

  it('rolls the setting back when the native bridge call fails', async () => {
    expect(
      await toggleShieldWith(async () => {
        throw new Error('bridge unavailable');
      }),
    ).toBe(false);
  });
});

describe('key activation (regression: handled decision was only known after an async turn)', () => {
  it('decides Enter synchronously and applies the toggle once tracked work settles', async () => {
    const store = new ConfigurationStore();
    await store.load();
    const ui = new FluxUIModule({ config: store, document: null });
    ui.enable();
    ui.open();

    // The DOM listener calls preventDefault() from this synchronous return value.
    expect(ui.routeKey('Enter')).toBe(true);
    expect(ui.getView()).toBe('Ads');
    expect(ui.routeKey('Enter')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.get().contentFilter.enabled).toBe(true);
    ui.dispose();
  });
});
