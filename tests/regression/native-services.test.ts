import { audioFormatValue, FluxUIModule } from '../../modules/interface/flux-ui.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  effectiveAudioCodec,
  ConfigurationStore,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  InMemoryStorageAdapter,
  MirroredSettingsStorage,
  SETTINGS_MIRROR_DELAY_MS,
  SETTINGS_STORAGE_KEY,
} from '../../core/configuration/configuration-store.js';
import {
  COMMUNITY_DATA_EVENT,
  createNativeCommunityFetch,
  loadThumbnailDataUrl,
} from '../../core/runtime/native-community-fetch.js';
import { autoQualityCeiling, availableAudioFormats, playbackReport, playingAudioFormat, readStartupCapabilities } from '../../core/runtime/tv-document.js';
import { effectiveVideoCodec, VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { BridgeGuard } from '../../core/security/bridge-guard.js';
import { ClearViewModule } from '../../modules/interface/clear-view.js';
import { RELEASE_URL, REPOSITORY_URL, SUPPORT_URL } from '../../modules/interface/flux-share.js';

const CTX = { origin: 'https://www.youtube.com', isTopFrame: true, documentVisibilityState: 'visible' as const };
const SEGMENTS = 'https://sponsor.ajay.app/api/skipSegments/1a2b';

function nativeHarness() {
  const view = new EventTarget() as unknown as Window;
  const requests: { token: string; url: string; etag: string }[] = [];
  let accept = true;
  const bridge = {
    requestCommunityData: vi.fn((token: string, url: string, etag: string) => {
      requests.push({ token, url, etag });
      return accept;
    }),
    cancelCommunityData: vi.fn((_token: string) => true),
  };
  const lifetime = new AbortController();
  const fetchFn = createNativeCommunityFetch(view, bridge, lifetime.signal, () => 'doc');
  const answer = (detail: Record<string, unknown>): void => {
    view.dispatchEvent(new CustomEvent(COMMUNITY_DATA_EVENT, { detail }));
  };
  return {
    fetchFn,
    requests,
    answer,
    lifetime,
    cancelled: bridge.cancelCommunityData,
    refuse: () => {
      accept = false;
    },
  };
}

describe('community data through the native bridge', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('matches each answer to its own request and builds a Response from it', async () => {
    const { fetchFn, requests, answer } = nativeHarness();
    const first = fetchFn(SEGMENTS, { headers: { 'If-None-Match': 'W/"1"' } });
    const second = fetchFn('https://sponsor.ajay.app/api/branding/0f9e');
    expect(requests.map((r) => r.token)).toEqual(['doc-1', 'doc-2']);
    expect(requests[0]?.etag).toBe('W/"1"');
    expect(requests[1]?.etag).toBe('');

    // An answer for another document's token is ignored.
    answer({ token: 'other-1', status: 200, body: '[]' });
    answer({ token: 'doc-2', status: 404 });
    answer({ token: 'doc-1', status: 200, body: '[{"videoID":"x"}]', etag: 'W/"2"' });

    const firstResponse = await first;
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get('etag')).toBe('W/"2"');
    expect(await firstResponse.json()).toEqual([{ videoID: 'x' }]);
    expect((await second).status).toBe(404);

    const recheck = fetchFn(SEGMENTS, { headers: { 'If-None-Match': 'W/"2"' } });
    expect(requests[2]?.etag).toBe('W/"2"');
    answer({ token: 'doc-3', status: 304, body: 'ignored' });
    const unchanged = await recheck;
    expect(unchanged.status).toBe(304);
    expect(unchanged.body).toBeNull();
  });

  it('fails when native refuses, reports no response, or the caller aborts', async () => {
    const { fetchFn, answer, lifetime, cancelled } = nativeHarness();
    const noResponse = fetchFn(SEGMENTS);
    answer({ token: 'doc-1', status: 0 });
    await expect(noResponse).rejects.toThrow('Network request failed');
    // An answered request has nothing left to cancel in native.
    expect(cancelled).not.toHaveBeenCalled();

    const caller = new AbortController();
    const aborted = fetchFn(SEGMENTS, { signal: caller.signal });
    caller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    // Audit 2026-12-16 (H05): the native slot is freed too, not only the page promise.
    expect(cancelled.mock.calls).toEqual([['doc-2']]);
    // A late answer for the aborted request changes nothing.
    answer({ token: 'doc-2', status: 200, body: '[]' });

    await expect(fetchFn(SEGMENTS, { method: 'POST' })).rejects.toThrow('Request not allowed');

    const pendingAtTeardown = fetchFn(SEGMENTS);
    lifetime.abort();
    await expect(pendingAtTeardown).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled.mock.calls.at(-1)).toEqual(['doc-3']);

    const second = nativeHarness();
    second.refuse();
    await expect(second.fetchFn(SEGMENTS)).rejects.toThrow('Request refused by native');
  });

  it('bounds pending requests and times out a request native never answers', async () => {
    vi.useFakeTimers();
    const { fetchFn, cancelled } = nativeHarness();
    const pending = Array.from({ length: 8 }, () => fetchFn(SEGMENTS));
    await expect(fetchFn(SEGMENTS)).rejects.toThrow('Request not allowed');
    const settled = Promise.allSettled(pending);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await settled).every((result) => result.status === 'rejected')).toBe(true);
    expect(cancelled).toHaveBeenCalledTimes(8);
  });

  it('accepts only image data URLs as thumbnails', async () => {
    const { fetchFn, answer } = nativeHarness();
    const image = loadThumbnailDataUrl(fetchFn, 'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=a');
    answer({ token: 'doc-1', status: 200, body: 'data:image/webp;base64,UklGRg==' });
    expect(await image).toBe('data:image/webp;base64,UklGRg==');

    const rejected = ['data:text/html;base64,PGI+', 'https://dearrow-thumb.ajay.app/x.webp', 'data:image/svg+xml;base64,PHN2Zz4='];
    for (const [index, body] of rejected.entries()) {
      const next = loadThumbnailDataUrl(fetchFn, 'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=a');
      // Tokens are sequential per document; doc-1 was the accepted image above.
      answer({ token: `doc-${index + 2}`, status: 200, body });
      expect(await next).toBeNull();
    }
  });
});

describe('ClearView thumbnails on the TV page', () => {
  it('shows the resolved data URL, and keeps the original artwork when it cannot be loaded', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({
      ...s,
      clearView: { ...s.clearView, enabled: true, replaceTitles: true, replaceThumbnails: true },
    }));
    const video = 'thumbVideo1';
    const branding = {
      [video]: {
        titles: [{ title: 'Clear title', original: false, votes: 3, locked: false }],
        thumbnails: [{ timestamp: 42, original: false, votes: 3, locked: false }],
      },
    };
    const original = 'https://i.ytimg.com/vi/thumbVideo1/hqdefault.jpg';
    const resolveThumbnail = vi.fn(async (url: string) =>
      url.includes('time=42') ? 'data:image/webp;base64,UklGRg==' : null,
    );
    const clearView = new ClearViewModule({
      config,
      fetchFn: async () => new Response(JSON.stringify(branding), { status: 200 }),
      resolveThumbnail,
    });
    clearView.enable();
    const card = await clearView.resolveCard({ videoId: video, originalTitle: 'Old', originalThumbnailUrl: original });
    expect(card.thumbnailUrl).toBe('data:image/webp;base64,UklGRg==');
    expect(resolveThumbnail.mock.calls[0]?.[0]).toContain('https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=thumbVideo1');

    resolveThumbnail.mockResolvedValue(null);
    const fallback = new ClearViewModule({
      config,
      fetchFn: async () => new Response(JSON.stringify(branding), { status: 200 }),
      resolveThumbnail,
    });
    fallback.enable();
    const kept = await fallback.resolveCard({ videoId: video, originalTitle: 'Old', originalThumbnailUrl: original });
    expect(kept.thumbnailUrl).toBe(original);
    expect(kept.title).toBe('Clear title');
  });
});

describe('startup capabilities', () => {
  it('reads the installed version, ABI and hardware codecs, ignoring anything else', () => {
    const json = JSON.stringify({
      appVersion: '0.1.0',
      abi: 'arm64-v8a',
      hardwareVideoCodecs: ['avc', 'hevc', 'vp9', 7],
    });
    expect(readStartupCapabilities({ getDeviceCapabilitiesJson: () => json })).toEqual({
      appVersion: '0.1.0',
      abi: 'arm64-v8a',
      hardwareVideoCodecs: ['vp9', 'avc'],
    });
    expect(
      readStartupCapabilities({
        getDeviceCapabilitiesJson: () => JSON.stringify({ appVersion: 'Developer Build', abi: 'mips' }),
      }),
    ).toEqual({ hardwareVideoCodecs: [] });
    expect(readStartupCapabilities({ getDeviceCapabilitiesJson: () => 'not json' })).toEqual({
      hardwareVideoCodecs: [],
    });
    expect(readStartupCapabilities(undefined)).toEqual({ hardwareVideoCodecs: [] });
  });

  it('reads the TV frame-rate setting for diagnostics and ignores unknown values', () => {
    const read = (matchContentFrameRate: unknown) =>
      readStartupCapabilities({ getDeviceCapabilitiesJson: () => JSON.stringify({ matchContentFrameRate }) })
        .matchContentFrameRate;
    for (const value of ['never', 'seamless', 'always', 'unknown']) expect(read(value)).toBe(value);
    for (const bad of ['Always', 'x', 2, null]) expect(read(bad)).toBeUndefined();
  });

  it('reads the short edge of the current display mode and rejects malformed modes', () => {
    const read = (displayMode: unknown) =>
      readStartupCapabilities({ getDeviceCapabilitiesJson: () => JSON.stringify({ displayMode }) }).displayModeLines;
    expect(read({ width: 1920, height: 1080 })).toBe(1080);
    expect(read({ width: 1080, height: 1920 })).toBe(1080);
    expect(read({ width: 3840, height: 2160 })).toBe(2160);
    for (const bad of [null, [], { width: 1920 }, { width: 0, height: 1080 }, { width: 1920.5, height: 1080 },
      { width: '1920', height: 1080 }, { width: 1920, height: 99999 }]) {
      expect(read(bad)).toBeUndefined();
    }
  });

  it('bounds Auto by the highest quality that fits the output mode, including UHD', () => {
    expect(autoQualityCeiling(undefined)).toBeUndefined();
    expect(autoQualityCeiling(2160)).toBe('hd2160');
    expect(autoQualityCeiling(4320)).toBe('highres');
    expect(autoQualityCeiling(1440)).toBe('hd1440');
    expect(autoQualityCeiling(1080)).toBe('hd1080');
    expect(autoQualityCeiling(1200)).toBe('hd1080');
    expect(autoQualityCeiling(720)).toBe('hd720');
    expect(autoQualityCeiling(576)).toBe('large');
    expect(autoQualityCeiling(100)).toBe('tiny');
  });
});

describe('settings carried by Android backup', () => {
  it('seeds a restored TV from the native copy and keeps the copy in step with saved settings', async () => {
    const primary = new InMemoryStorageAdapter();
    let nativeCopy = JSON.stringify({
      schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
      ui: { theme: 'standard' },
    });
    const writes: string[] = [];
    const storage = new MirroredSettingsStorage(primary, {
      read: () => nativeCopy,
      write: (json) => {
        writes.push(json);
        nativeCopy = json;
        return true;
      },
    });
    const store = new ConfigurationStore(storage);
    expect((await store.load()).ui.theme).toBe('standard');

    await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
    storage.flush();
    expect(JSON.parse(writes.at(-1) ?? '{}')).toMatchObject({ ui: { showClock: true } });
    // Once the primary storage holds settings, it wins over the native copy.
    nativeCopy = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION, ui: { theme: 'standard', showClock: false } });
    expect((await new ConfigurationStore(storage).load()).ui.showClock).toBe(true);
    // The backup key used before migrations and resets is not mirrored.
    await storage.writeAtomic('vireoplay.settings.backup', '{}');
    expect(writes.every((json) => json !== '{}')).toBe(true);
    expect(primary.read(SETTINGS_STORAGE_KEY)).not.toBeNull();
  });

  it('writes the native copy once after a burst of changes, or at flush', async () => {
    vi.useFakeTimers();
    try {
      const writes: string[] = [];
      const storage = new MirroredSettingsStorage(new InMemoryStorageAdapter(), {
        read: () => '',
        write: (json) => {
          writes.push(json);
          return true;
        },
      });
      const store = new ConfigurationStore(storage);
      await store.load();
      vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS);
      writes.length = 0;
      // A burst of quick choices: five changes inside the quiet time.
      for (let step = 1; step <= 5; step += 1) {
        await store.update((s) => ({ ...s, display: { ...s.display, dimAfterMinutes: step } }));
        vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS / 2);
      }
      expect(writes).toEqual([]);
      vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS);
      expect(writes).toHaveLength(1);
      expect(JSON.parse(writes[0] ?? '{}')).toMatchObject({ display: { dimAfterMinutes: 5 } });
      // A hidden page writes a pending copy at once, and a later timer writes nothing more.
      await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
      storage.flush();
      expect(writes).toHaveLength(2);
      vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS);
      storage.flush();
      expect(writes).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a refused native copy pending until the next flush, without retrying on a timer', async () => {
    vi.useFakeTimers();
    try {
      const writes: string[] = [];
      let accept = false;
      const storage = new MirroredSettingsStorage(new InMemoryStorageAdapter(), {
        read: () => '',
        write: (json) => {
          writes.push(json);
          if (writes.length === 1) throw new Error('native busy');
          return accept;
        },
      });
      const store = new ConfigurationStore(storage);
      await store.load();
      await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
      vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS);
      expect(writes).toHaveLength(1);
      // The failed copy is not retried by a timer.
      vi.advanceTimersByTime(SETTINGS_MIRROR_DELAY_MS * 10);
      expect(writes).toHaveLength(1);
      // Native answers false the second time: still pending.
      storage.flush();
      expect(writes).toHaveLength(2);
      // The page is hidden again once native can store it: the same settings are written.
      accept = true;
      storage.flush();
      expect(writes).toHaveLength(3);
      expect(JSON.parse(writes[2] ?? '{}')).toMatchObject({ ui: { showClock: true } });
      storage.flush();
      expect(writes).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps working when the native copy fails', async () => {
    const storage = new MirroredSettingsStorage(new InMemoryStorageAdapter(), {
      read: () => {
        throw new Error('bridge gone');
      },
      write: () => {
        throw new Error('bridge gone');
      },
    });
    const store = new ConfigurationStore(storage);
    await store.load();
    await store.update((s) => ({ ...s, ui: { ...s.ui, showClock: true } }));
    expect(store.get().ui.showClock).toBe(true);
  });
});

describe('preferred video codec', () => {
  it('accepts only known codec names at the bridge boundary', () => {
    const guard = new BridgeGuard();
    const call = (payload: Record<string, unknown>) =>
      guard.validate(CTX, { operation: 'playback.setVideoCodecPreference', payload });
    expect(call({ codec: 'av1' }).ok).toBe(true);
    expect(call({ codec: 'auto' }).ok).toBe(true);
    expect(call({ codec: 'vp9', hdr: true }).ok).toBe(true);
    expect(call({ codec: 'auto', hdr: false }).ok).toBe(true);
    for (const payload of [
      { codec: 'hevc' }, { codec: 'av1', extra: 1 }, {}, { codec: 1 },
      { codec: 'vp9', hdr: 'true' }, { hdr: true }, { codec: 'vp9', hdr: true, extra: 1 },
    ]) {
      expect(call(payload).ok).toBe(false);
    }
    expect(guard.validate(CTX, { operation: 'playback.setVideoCodecPreference' }).ok).toBe(false);
  });

  it('offers the hardware codecs native reports except AV1, and only Auto without them', async () => {
    const withCodecs = new VireoPlayRuntime({ hardwareVideoCodecs: ['av1', 'vp9', 'avc'] });
    const without = new VireoPlayRuntime();
    try {
      await withCodecs.start();
      await without.start();
      // The row is always in FluxVideo; a TV that reports no hardware codec can only choose Auto.
      const autoOnly = without.ui.getItemIndex('smartSpeed.preferredCodec');
      expect(autoOnly).toBeGreaterThanOrEqual(0);
      expect(without.ui.choiceOptions('smartSpeed.preferredCodec')).toEqual(['auto']);
      await withCodecs.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
      withCodecs.ui.enable();
      expect(withCodecs.ui.choiceOptions('smartSpeed.preferredCodec')).toEqual(['auto', 'VP9', 'AVC']);
      const seen: string[] = [];
      for (const option of ['VP9', 'AVC', 'auto']) {
        expect(await withCodecs.ui.applyChoice('smartSpeed.preferredCodec', option)).toBe(true);
        seen.push(withCodecs.config.get().smartSpeed.preferredCodec);
      }
      expect(seen).toEqual(['vp9', 'avc', 'auto']);
      expect(await withCodecs.ui.applyChoice('smartSpeed.preferredCodec', 'AV1')).toBe(false);
    } finally {
      await withCodecs.dispose();
      await without.dispose();
    }
  });

  it('enforces a stored codec only where this TV decodes it in hardware', async () => {
    // Regression: a preference restored from another TV's backup (AV1) was sent to native on a TV
    // without an AV1 hardware decoder, while the menu showed Auto.
    expect(effectiveVideoCodec('av1', ['vp9', 'avc'])).toBe('auto');
    expect(effectiveVideoCodec('av1', [])).toBe('auto');
    expect(effectiveVideoCodec('vp9', ['vp9', 'avc'])).toBe('vp9');
    expect(effectiveVideoCodec('auto', ['av1'])).toBe('auto');
    // AV1 is the player's first choice already; preferring it hides nothing.
    expect(effectiveVideoCodec('av1', ['av1', 'vp9'])).toBe('auto');
    const runtime = new VireoPlayRuntime({ hardwareVideoCodecs: ['vp9'] });
    try {
      await runtime.start();
      await runtime.config.update((s) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferredCodec: 'av1' } }));
      runtime.ui.enable();
      // The list marks Auto, which is what this TV applies.
      expect(runtime.ui.choiceValue('smartSpeed.preferredCodec')).toBe('auto');
      expect(await runtime.ui.applyChoice('smartSpeed.preferredCodec', 'VP9')).toBe(true);
      expect(runtime.config.get().smartSpeed.preferredCodec).toBe('vp9');
    } finally {
      await runtime.dispose();
    }
  });
});

describe('manual update check', () => {
  it('reports the installed version, and says when it is unknown', async () => {
    const release = {
      tag_name: 'v0.1.0',
      draft: false,
      prerelease: false,
      body: '',
      assets: [],
    };
    const known = new VireoPlayRuntime({
      appVersion: '0.1.0',
      fetchFn: async () => new Response(JSON.stringify(release), { status: 200 }),
    });
    const unknown = new VireoPlayRuntime();
    try {
      for (const runtime of [known, unknown]) {
        await runtime.start();
        await runtime.config.update((s) => ({ ...s, ui: { ...s.ui, enabled: true } }));
        runtime.ui.enable();
      }
      const toast = (runtime: VireoPlayRuntime) => vi.spyOn(runtime.ui, 'showActionToast').mockImplementation(() => undefined);
      const knownToast = toast(known);
      await known.ui.activateRow(known.ui.getItemIndex('update.checkNow'));
      expect(knownToast.mock.calls.map(([message]) => message)).toEqual([
        known.ui.text('update.checking'),
        known.ui.text('update.upToDate', { version: '0.1.0' }),
      ]);
      const unknownToast = toast(unknown);
      await unknown.ui.activateRow(unknown.ui.getItemIndex('update.checkNow'));
      expect(unknownToast.mock.calls[0]?.[0]).toBe(unknown.ui.text('update.unknownVersion'));
    } finally {
      await known.dispose();
      await unknown.dispose();
    }
  });
});

describe('FluxSupport page', () => {
  it('shows each link as a QR code and returns to its row when the viewer closes it', async () => {
    const runtime = new VireoPlayRuntime({ appVersion: '0.1.25', androidApi: 34, abi: 'armeabi-v7a' });
    try {
      await runtime.start();
      const link = vi.spyOn(runtime.share, 'showLink').mockReturnValue(true);
      const report = vi.spyOn(runtime.share, 'showReport').mockReturnValue(true);
      runtime.ui.open();
      expect(runtime.ui.openPage('Support')).toBe(true);
      for (const row of ['support.report', 'support.donate', 'support.recommend', 'support.repository']) {
        await runtime.ui.activateRow(runtime.ui.getItemIndex(row));
        expect(runtime.ui.isOpen()).toBe(false);
        const call = (row === 'support.report' ? report : link).mock.lastCall;
        expect(call?.[1]).toBe(runtime.ui.itemLabel(row));
        call?.[2]?.onDismiss?.();
        expect(runtime.ui.getView()).toBe('Support');
      }
      expect(link.mock.calls.map((call) => call[0])).toEqual([SUPPORT_URL, RELEASE_URL, REPOSITORY_URL]);
      expect(SUPPORT_URL).toBe('https://www.paypal.com/paypalme/ReinierTutoriales');
      expect(report.mock.calls[0]?.[0]).toEqual({ version: '0.1.25', android: 'Android 14', abi: 'armeabi-v7a' });
      expect(await runtime.ui.rowInfo('support.device')).toBe('0.1.25  ·  Android 14  ·  armeabi-v7a');
    } finally {
      await runtime.dispose();
    }
  });
});

describe('Updates page', () => {
  it('keeps what the last check found in view, there and in System', async () => {
    const file = 'VireoPlayTV-0.2.0-armeabi-v7a-gold.apk';
    const release = {
      tag_name: 'v0.2.0', draft: false, prerelease: false, body: `${'a'.repeat(64)}  ${file}`,
      assets: [{
        name: file, size: 80_000_000,
        browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${file}`,
      }],
    };
    let answer = (): Response => new Response(null, { status: 404 });
    const runtime = new VireoPlayRuntime({
      appVersion: '0.1.25', abi: 'armeabi-v7a', showUpdateDialog: () => true, fetchFn: async () => answer(),
    });
    try {
      await runtime.start();
      const text = runtime.ui.text.bind(runtime.ui);
      const status = () => runtime.ui.rowInfo('update.status');
      const check = () => runtime.ui.activateRow(runtime.ui.getItemIndex('update.checkNow'));
      expect(await status()).toBe(`0.1.25  ·  ${text('update.stateUnchecked')}`);
      await check();
      expect(await status()).toMatch(new RegExp(`^0\\.1\\.25  ·  ${text('update.stateCurrent', { time: '\\d+:\\d\\d.*' })}$`));
      answer = () => new Response(null, { status: 418 });
      await check();
      expect(await status()).toBe(`0.1.25  ·  ${text('update.stateFailed')}`);
      answer = () => Response.json(release);
      await check();
      expect(await status()).toBe(`0.1.25  ·  ${text('update.availableShort', { version: '0.2.0' })}`);
      expect(runtime.ui.itemLabel('update.checkNow')).toBe(text('update.install', { version: '0.2.0' }));
      // A later failure does not hide the version already found.
      answer = () => new Response(null, { status: 418 });
      await check();
      expect(await status()).toContain('0.2.0');
    } finally {
      await runtime.dispose();
    }
  });
});

describe('audio channel preference', () => {
  it('accepts only supported choices in the authorized top frame', () => {
    const guard = new BridgeGuard();
    const operation = 'playback.setAudioPreference';
    for (const channels of ['auto', 'stereo', '5.1']) {
      const call = { operation, payload: { channels, codec: channels === '5.1' ? 'eac3' : 'opus', bitrate: 'highest' } };
      expect(guard.validate(CTX, call).ok).toBe(true);
      expect(guard.validate({ ...CTX, isTopFrame: false }, call).ok).toBe(false);
    }
    expect(guard.validate(CTX, { operation }).ok).toBe(false);
    const valid = { channels: 'auto', codec: 'auto', bitrate: 'auto' };
    for (const payload of [{}, { ...valid, channels: 6 }, { ...valid, channels: '7.1' },
      { ...valid, channels: 'stereo', codec: 'ac3' }, { ...valid, channels: '5.1', codec: 'opus' },
      { ...valid, extra: true }, { ...valid, bitrate: '320' }, { ...valid, codec: 'aac:lowest' }]) {
      expect(guard.validate(CTX, { operation, payload }).ok).toBe(false);
    }
  });

  it('reports only valid audio channel counts and ignores video and duplicate levels', () => {
    const track = { mimeType: 'audio/mp4', audioChannels: 6 };
    expect(availableAudioFormats({ adaptiveFormats: [
      track, track, { ...track, isDrc: true }, { ...track, audioChannels: 2 }, { ...track, audioChannels: '8' },
      { mimeType: 'video/webm', audioChannels: 4 }, null,
    ] })).toEqual(['5.1', '5.1 DRC', '2.0']);
    expect(availableAudioFormats({ adaptiveFormats: [
      { ...track, mimeType: 'audio/mp4; codecs="ec-3"', bitrate: 384000, audioSampleRate: '48000' },
      { ...track, mimeType: 'audio/mp4; codecs="ec-3"', bitrate: 256000, audioSampleRate: '48000' },
      { mimeType: 'audio/webm; codecs="opus"', audioChannels: 2, isDrc: true },
    ] })).toEqual(['E-AC-3 5.1', 'Opus 2.0 DRC']);
    expect(availableAudioFormats({ adaptiveFormats: Array(129).fill(track) })).toEqual(['5.1']);
    expect(availableAudioFormats({ adaptiveFormats: Array(513).fill(track) })).toEqual([]);
    expect(availableAudioFormats(undefined)).toEqual([]);
    expect(availableAudioFormats({ adaptiveFormats: [
      { ...track, isVb: true }, { ...track, audioTrack: { isDescriptive: true } },
      { mimeType: 'audio/mp4', audioChannels: 8 }, { mimeType: 'audio/mp4', bitrate: 512000 },
    ] })).toEqual(['5.1 VB', '5.1 AD', '8 ch']);
  });

  it('names the playing audio from the player stats itag and this title\'s formats', () => {
    const streams = { adaptiveFormats: [
      { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2 },
      { itag: 328, mimeType: 'audio/mp4; codecs="ec-3"', audioChannels: 6 },
      { itag: 313, mimeType: 'video/webm; codecs="vp9"' },
    ] };
    expect(playingAudioFormat(streams, 'vp09.00.51.08 (313) / ec-3 (328)')).toBe('E-AC-3 5.1');
    expect(playingAudioFormat(streams, 'vp9 (313) / opus (251)')).toBe('Opus 2.0');
    for (const stats of ['vp9 (313)', 'vp9 (313) / opus (140)', undefined, 'x'.repeat(201)]) {
      expect(playingAudioFormat(streams, stats)).toBeNull();
    }
    expect(playingAudioFormat(undefined, 'vp9 (313) / opus (251)')).toBeNull();
  });

  it('names the playing audio when its itag repeats across DRC variants and languages', () => {
    // Regression: a repeated itag returned no label, so the HUD showed no audio on such titles.
    const opus = { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioChannels: 2 };
    const stats = 'vp9 (313) / opus (251)';
    expect(playingAudioFormat({ adaptiveFormats: [opus, { ...opus, isDrc: true }] }, stats)).toBe('Opus 2.0');
    expect(playingAudioFormat({ adaptiveFormats: [{ ...opus, isDrc: true }, { ...opus, isDrc: true }] }, stats))
      .toBe('Opus 2.0 DRC');
    const dubbed = { adaptiveFormats: [
      { ...opus, audioTrack: { id: 'en.4' } },
      { ...opus, audioTrack: { id: 'en.4' }, isDrc: true },
      { ...opus, audioChannels: 6, audioTrack: { id: 'es-419.3' } },
    ] };
    expect(playingAudioFormat(dubbed, stats)).toBeNull();
    expect(playingAudioFormat(dubbed, stats, 'en.4')).toBe('Opus 2.0');
    expect(playingAudioFormat(dubbed, stats, 'es-419.3')).toBe('Opus 5.1');
    // An unknown track id leaves every candidate; differing layouts still name nothing.
    expect(playingAudioFormat(dubbed, stats, 'fr.2')).toBeNull();
  });

  it('maps each Audio format option to the stored audio fields and remembers it', async () => {
    const storage = new InMemoryStorageAdapter();
    const runtime = new VireoPlayRuntime({ storage });
    const expected = [
      ['audio-original', 'auto', 'auto', 'auto'],
      ['audio-surround', '5.1', 'auto', 'highest'],
      ['audio-stereo', 'stereo', 'auto', 'highest'],
      ['audio-eac3', '5.1', 'eac3', 'highest'],
      ['audio-ac3', '5.1', 'ac3', 'highest'],
      ['audio-opus-high', 'stereo', 'opus', 'highest'],
      ['audio-opus-low', 'stereo', 'opus', 'lowest'],
      ['audio-aac', 'stereo', 'aac', 'highest'],
    ] as const;
    try {
      await runtime.start();
      runtime.ui.open();
      expect(runtime.ui.openPage('Audio')).toBe(true);
      const row = runtime.ui.getItemIndex('smartSpeed.audioFormat');
      for (const [position, [value, audioChannels, audioCodec, audioBitrate]] of expected.entries()) {
        expect(await runtime.ui.activateRow(row)).toBe(true);
        expect(runtime.ui.getOpenChoice()).toBe('smartSpeed.audioFormat');
        // The list opens on the current format, so the cursor starts one row above this one.
        if (position > 0) expect(runtime.ui.routeKey('ArrowDown')).toBe(true);
        expect(runtime.ui.routeKey('Enter')).toBe(true);
        await runtime.ui.settled();
        expect(runtime.ui.getOpenChoice()).toBeNull();
        expect(audioFormatValue(runtime.config.get())).toBe(value);
        expect((await new ConfigurationStore(storage).load()).smartSpeed).toMatchObject({
          audioChannels, audioCodec, audioBitrate, preferredCodec: 'auto',
        });
      }
      expect(effectiveAudioCodec(runtime.config.get().smartSpeed)).toBe('aac');
      expect(await runtime.ui.applyChoice('smartSpeed.audioChannels', '5.1')).toBe(true);
      expect(effectiveAudioCodec(runtime.config.get().smartSpeed)).toBe('auto');
      // The surround toggle stores channels only; separate codec and bitrate rows do not exist.
      expect(await runtime.ui.applyChoice('smartSpeed.audioCodec', 'opus')).toBe(false);
      expect(await runtime.ui.applyChoice('smartSpeed.audioChannels', 'auto')).toBe(false);
      expect(await runtime.ui.applyChoice('smartSpeed.audioChannels', 'stereo')).toBe(true);
      expect(await runtime.ui.applyChoice('smartSpeed.videoFpsLimit', '30')).toBe(true);
      expect((await new ConfigurationStore(storage).load()).smartSpeed).toMatchObject({
        audioCodec: 'aac', audioBitrate: 'highest', audioChannels: 'stereo', videoFpsLimit: '30',
      });
    } finally {
      await runtime.dispose();
    }
  });
});

it('reads languages on opening Audio and remembers the choice across titles and restarts', async () => {
  const storage = new InMemoryStorageAdapter();
  const config = new ConfigurationStore(storage);
  await config.load();
  const languages = vi.fn(() => ['hi']);
  const ui = new FluxUIModule({ config, getAudioLanguages: languages, document: null });
  ui.initialize();
  ui.enable();
  try {
    ui.open();
    expect(languages).not.toHaveBeenCalled();
    expect(ui.openPage('Audio')).toBe(true);
    expect(languages).toHaveBeenCalledTimes(1);
    expect(ui.choiceOptions('smartSpeed.audioLanguage')).toContain('hi');
    expect(await ui.applyChoice('smartSpeed.audioLanguage', 'hi')).toBe(true);
    expect((await new ConfigurationStore(storage).load()).smartSpeed.audioLanguage).toBe('hi');
    languages.mockReturnValue([]);
    ui.openPage('Audio');
    // The stored language stays offered after the video stops listing it.
    expect(ui.choiceOptions('smartSpeed.audioLanguage')).toContain('hi');
    expect(await ui.applyChoice('smartSpeed.audioLanguage', 'auto')).toBe(true);
    expect(config.get().smartSpeed.audioLanguage).toBe('auto');
  } finally {
    ui.dispose();
  }
});

it('separates offered levels, active streams, decoder transfer and AudioTrack output', () => {
  const video = { videoWidth: 1920, videoHeight: 1080 };
  const audio = { itag: 328, mimeType: 'audio/mp4; codecs="ec-3"', audioChannels: 6, bitrate: 384000 };
  const streams = { adaptiveFormats: [
    { itag: 400, mimeType: 'video/mp4; codecs="av01"', width: 1920, height: 1080, fps: 60, quality: 'hd1080' },
    { itag: 402, height: 4320, mimeType: 'video/mp4; codecs="av01"', quality: 'highres' }, audio,
  ] };
  const stats = 'av01 (400) / ec-3 (328)';
  expect(playbackReport(video, streams, stats, {
    width: 1920, height: 1080, transfer: 6, encoding: 2, channels: 2, rate: 48000, route: 9,
  }, 2160)).toEqual({
    offered: '4320p, 1080p', video: '1920×1080 av01 60 fps', decoder: '1920×1080 · HDR PQ',
    display: '2160p', audio: 'E-AC-3 5.1 · 384 kb/s', output: 'PCM 2 ch 48000 Hz HDMI',
    speed: '—', buffer: '—', dropped: '—',
  });
  // A repeated itag gives no single bitrate; the shared label is still named.
  expect(playbackReport(video, { adaptiveFormats: [audio, audio] }, stats,
    { width: 3840, height: 2160, transfer: 7 }, undefined))
    .toMatchObject({ decoder: '—', audio: 'E-AC-3 5.1', output: '—', offered: '—', display: '—' });
  expect(playbackReport(video, { adaptiveFormats: [audio, { ...audio, audioChannels: 2 }] }, stats,
    { width: 3840, height: 2160, transfer: 7 }, undefined)).toMatchObject({ audio: '—' });
  const ranges = [[0, 10], [50, 72.4]] as const;
  const playing = {
    ...video, currentTime: 60,
    buffered: { length: 2, start: (i: number) => ranges[i]?.[0] ?? 0, end: (i: number) => ranges[i]?.[1] ?? 0 },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 3000, droppedVideoFrames: 4 } as VideoPlaybackQuality),
  };
  expect(playbackReport(playing, streams, stats, null, undefined, null, '48210 Kbps'))
    .toMatchObject({ speed: '48.2 Mb/s', buffer: '12 s', dropped: '4/3000' });
  expect(playbackReport({ ...playing, currentTime: 20 }, streams, stats, null, undefined, null, 'https://x/1'))
    .toMatchObject({ speed: '—', buffer: '0 s' });
});
