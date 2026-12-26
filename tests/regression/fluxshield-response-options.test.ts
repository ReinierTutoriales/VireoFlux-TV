import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ConfigurationStore,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  InMemoryStorageAdapter,
  MAX_HIDDEN_CHANNELS,
  SETTINGS_STORAGE_KEY,
} from '../../core/configuration/configuration-store.js';
import { FluxBridgeClient } from '../../core/security/flux-bridge.js';
import {
  encodeResponseOptions,
  isValidResponseOptions,
  MAX_RESPONSE_OPTIONS_CHARS,
  RESPONSE_OPTION_NAMES,
} from '../../modules/content/response-options.js';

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

describe('FluxShield response options', () => {
  it('keeps residual acceleration out of every native policy', async () => {
    const filter = { ...(await new ConfigurationStore().load()).contentFilter, hideShorts: true };
    for (const fastForwardPlayerAds of [false, true]) {
      expect(encodeResponseOptions({ ...filter, fastForwardPlayerAds })).toBe('feed.shorts');
    }
    expect(isValidResponseOptions('ads.fast-forward')).toBe(false);
  });

  it('restores the playback preference without restoring the native ad bypass', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(SETTINGS_STORAGE_KEY, JSON.stringify({
      schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
      contentFilter: { enabled: true, fastForwardPlayerAds: true, hidePaidPromotionOverlay: true },
    }));
    const { contentFilter } = await new ConfigurationStore(storage).load();
    expect(contentFilter).toMatchObject({ enabled: true, fastForwardPlayerAds: true });
    expect(encodeResponseOptions(contentFilter)).toBe('clarity.paid-overlay');
    expect(isValidResponseOptions('clarity.paid-overlay,ads.fast-forward')).toBe(false);
  });

  it('encodes settings into the option list the native prune rules read', async () => {
    const store = new ConfigurationStore();
    const defaults = (await store.load()).contentFilter;
    expect(encodeResponseOptions(defaults)).toBe('');
    expect(
      encodeResponseOptions({
        ...defaults,
        hidePaidPromotionOverlay: true,
        hideEndScreens: true,
        hideSignInReminders: true,
        suppressStillWatching: true,
        hideShorts: true,
        hideWatchedAtPercent: 75,
        hiddenGuideEntries: ['music', 'sports'],
      }),
    ).toBe(
      'clarity.paid-overlay,clarity.end-screen,clarity.signin-reminder,' +
        'presence.still-watching,feed.shorts,feed.watched=75,guide.hide-music,guide.hide-sports',
    );
  });

  it('keeps only known side menu entries, once each and in menu order', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
        contentFilter: { hiddenGuideEntries: ['sports', 'home', 'music', 'sports', 7] },
      }),
    );
    const loaded = await new ConfigurationStore(storage).load();
    expect(loaded.contentFilter.hiddenGuideEntries).toEqual(['music', 'sports']);
    expect(isValidResponseOptions(encodeResponseOptions(loaded.contentFilter))).toBe(true);
  });

  it('keeps the option names identical in the bundle, the native bridge and the packaged rules', () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
    const javaBlock = /VIREOPLAY_RESPONSE_OPTIONS =[\s\S]*?\)\)\);/.exec(
      read('../../engine/cobalt/patches/0004-vireoplay-runtime-bridge.patch'),
    )?.[0] ?? '';
    const javaNames = [...javaBlock.matchAll(/"([a-z.-]+)"/g)].map((m) => m[1]);
    expect(javaNames.sort()).toEqual([...RESPONSE_OPTION_NAMES].sort());

    const ruleOptions = new Set<string>();
    for (const line of read('../../engine/content-filter/lists/default-rules.txt').split('\n')) {
      const gate = /^!vf-(?:prune|stream-start) .* (?:if|unless) (\S+)$/.exec(line)?.[1];
      for (const entry of gate?.split(',') ?? []) ruleOptions.add(entry.split('=')[0] ?? '');
    }
    // Existing signed lists must still support older clients with the alternative mode.
    expect(ruleOptions.delete('ads.fast-forward')).toBe(true);
    expect([...ruleOptions].sort()).toEqual([...RESPONSE_OPTION_NAMES].sort());
  });

  it('refuses the combined video start only when the session asks for it', async () => {
    const filter = (await new ConfigurationStore().load()).contentFilter;
    expect(encodeResponseOptions(filter)).toBe('');
    const options = encodeResponseOptions({ ...filter, hideShorts: true }, true);
    expect(options).toBe('ads.block-stream-start,feed.shorts');
    expect(isValidResponseOptions(options)).toBe(true);
  });

  it('accepts only known names with optional values from 0 to 100', () => {
    expect(isValidResponseOptions('')).toBe(true);
    expect(isValidResponseOptions('feed.shorts,feed.watched=100')).toBe(true);
    for (const bad of ['feed.unknown', 'feed.shorts,', 'feed.watched=101', 'feed.watched=',
      'feed.watched=-1', ' feed.shorts', 'feed.shorts,'.repeat(800) + 'feed.shorts']) {
      expect(isValidResponseOptions(bad)).toBe(false);
    }
  });

  it('forwards valid options over the bridge and rejects anything else before native', async () => {
    const invoke = vi.fn(() => true);
    const bridge = new FluxBridgeClient({ transport: { invoke: invoke as never } });
    expect(await bridge.setResponseOptions(TRUSTED_CTX, 'feed.shorts,feed.watched=90')).toEqual({
      ok: true,
      data: true,
    });
    expect(invoke).toHaveBeenCalledWith(
      'content.setResponseOptions',
      JSON.stringify({ options: 'feed.shorts,feed.watched=90' }),
      undefined,
    );
    invoke.mockClear();
    expect(await bridge.setResponseOptions(TRUSTED_CTX, 'feed.watched=500')).toMatchObject({
      ok: false,
      code: 'INVALID_PAYLOAD',
    });
    expect(
      await bridge.invoke(TRUSTED_CTX, {
        operation: 'content.setResponseOptions',
        payload: { options: 'feed.shorts', extra: true },
      }),
    ).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('migrates schema 3 settings to the current schema with every option off', async () => {
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 3,
        contentFilter: { enabled: true, cosmeticFiltering: true, hideWatchedAtPercent: 33 },
      }),
    );
    const loaded = await new ConfigurationStore(storage).load();
    expect(loaded.schemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
    expect(loaded.contentFilter).toEqual({
      enabled: true,
      cosmeticFiltering: true,
      hidePaidPromotionOverlay: false,
      hideEndScreens: false,
      hideSignInReminders: false,
      suppressStillWatching: false,
      fastForwardPlayerAds: false,
      hideShorts: false,
      hideLive: false,
      hideUpcoming: false,
      hidePlayerExtras: false,
      hideWatchedAtPercent: 0,
      hiddenGuideEntries: [],
      hiddenChannels: [],
    });
  });

  it('keeps valid hidden channel ids once each, bounded, and encodes them as one list option', async () => {
    const id = (n: number): string => `UC${String(n).padStart(22, 'x')}`;
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
        contentFilter: {
          hiddenChannels: [id(1), 'UCshort', id(2), id(1), 7, `${id(3)}|${id(4)}`,
            ...Array.from({ length: MAX_HIDDEN_CHANNELS + 5 }, (_, n) => id(n + 10))],
        },
      }),
    );
    const loaded = (await new ConfigurationStore(storage).load()).contentFilter;
    expect(loaded.hiddenChannels.slice(0, 3)).toEqual([id(1), id(2), id(10)]);
    expect(loaded.hiddenChannels).toHaveLength(MAX_HIDDEN_CHANNELS);
    const encoded = encodeResponseOptions(loaded);
    expect(encoded).toBe(`channel.hidden=${loaded.hiddenChannels.join('|')}`);
    expect(encoded.length).toBeLessThanOrEqual(MAX_RESPONSE_OPTIONS_CHARS);
    expect(isValidResponseOptions(encoded)).toBe(true);
    expect(isValidResponseOptions(`feed.shorts,channel.hidden=${id(1)}|${id(2)}`)).toBe(true);
    for (const bad of ['channel.hidden', 'channel.hidden=', `channel.hidden=${id(1)}|`,
      'channel.hidden=UCshort', 'channel.hidden=80',
      `channel.hidden=${Array.from({ length: MAX_HIDDEN_CHANNELS + 1 }, (_, n) => id(n)).join('|')}`]) {
      expect(isValidResponseOptions(bad)).toBe(false);
    }
  });
});

describe('document-start activation (regression: one runtime per document)', () => {
  it('waits for the parsed document, starts once across bundle evaluations, and applies options', async () => {
    const area = new FakeStorageArea();
    area.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 4,
        contentFilter: { enabled: true, hideShorts: true, hideWatchedAtPercent: 90 },
      }),
    );
    const setResponseOptions = vi.fn(() => true);
    const doc = Object.assign(new EventTarget(), {
      readyState: 'loading',
      getElementsByTagName: () => ({ length: 0, item: () => null }),
    });
    const view = Object.assign(new EventTarget(), {
      location: { href: 'https://www.youtube.com/tv#/home', origin: 'https://www.youtube.com' },
      document: doc,
      localStorage: area,
      VireoPlayNativeBridge: { setResponseOptions },
    });
    Object.assign(view, { top: view });

    // Each evaluation of the bundle has its own module scope, as at document start plus the
    // load-time fallback.
    vi.resetModules();
    const first = await import('../../core/runtime/tv-document.js');
    vi.resetModules();
    const second = await import('../../core/runtime/tv-document.js');
    expect(first.activateTvDocument).not.toBe(second.activateTvDocument);

    first.activateTvDocument(view as unknown as Window);
    await new Promise((r) => setTimeout(r, 10));
    expect(setResponseOptions).not.toHaveBeenCalled();

    doc.readyState = 'interactive';
    doc.dispatchEvent(new Event('DOMContentLoaded'));
    second.activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(setResponseOptions).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(setResponseOptions.mock.calls).toEqual([['feed.shorts,feed.watched=90']]);

    // After the page leaves, the document is released and a restored page can start again.
    view.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    second.activateTvDocument(view as unknown as Window);
    await vi.waitFor(() => expect(setResponseOptions).toHaveBeenCalledTimes(2));
    view.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
  });
});
