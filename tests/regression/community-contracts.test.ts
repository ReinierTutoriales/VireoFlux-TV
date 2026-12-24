import { describe, expect, it, vi } from 'vitest';
import { ALL_SPONSOR_CATEGORIES, ConfigurationStore, InMemoryStorageAdapter, SETTINGS_STORAGE_KEY } from '../../core/configuration/configuration-store.js';
import { VireoPlayRuntime } from '../../core/runtime/vireoplay-runtime.js';
import { PlaybackStateMachine } from '../../core/lifecycle/playback-state-machine.js';
import { SmartSkipModule } from '../../modules/playback/smart-skip.js';
import { cleanTitleMarkers, ClearViewModule } from '../../modules/interface/clear-view.js';
import { FluxUIModule, type FluxUISettingItem } from '../../modules/interface/flux-ui.js';
import { localizeItemText, localizeSkipCategory } from '../../modules/interface/flux-strings.js';
import { CHANNEL_RELEASE_URL, FluxUpdateModule, GITHUB_RELEASE_API } from '../../modules/update/flux-update.js';

const VIDEO = 'contractVid1';

async function resolveWith(entry: Record<string, unknown>): Promise<{ title: string; thumbnailUrl: string }> {
  const config = new ConfigurationStore();
  await config.load();
  await config.update((s) => ({
    ...s,
    clearView: { ...s.clearView, enabled: true, replaceTitles: true, replaceThumbnails: true },
  }));
  const clearView = new ClearViewModule({
    config,
    fetchFn: async () => new Response(JSON.stringify({ [VIDEO]: entry }), { status: 200 }),
  });
  clearView.enable();
  const card = await clearView.resolveCard({
    videoId: VIDEO,
    originalTitle: 'Creator title',
    originalThumbnailUrl: 'https://i.ytimg.com/vi/contractVid1/hqdefault.jpg',
  });
  return { title: card.title, thumbnailUrl: card.thumbnailUrl };
}

describe('community titles and thumbnails follow the official client contract', () => {
  it('cancels an obsolete request and lets its replacement resolve the same video', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: true, replaceTitles: true } }));
    const entered = Promise.withResolvers<AbortSignal>();
    const response = Promise.withResolvers<Response>();
    const fetchFn = vi.fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        entered.resolve(init?.signal as AbortSignal);
        return response.promise;
      })
      .mockImplementationOnce(async () => new Response(JSON.stringify({
        [VIDEO]: { titles: [{ title: 'Replacement', original: false, locked: true }] },
      })));
    const module = new ClearViewModule({ config, fetchFn });
    const obsolete = new AbortController();
    const card = { videoId: VIDEO, originalTitle: 'Original', originalThumbnailUrl: '' };
    module.enable();
    try {
      const pending = module.resolveCard(card, obsolete.signal);
      const firstSignal = await entered.promise;
      obsolete.abort();
      expect(firstSignal.aborted).toBe(true);
      expect((await module.resolveCard(card)).title).toBe('Replacement');
      response.resolve(new Response(null, { status: 404 }));
      expect((await pending).title).toBe('Original');
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally {
      module.dispose();
    }
  });

  it('keeps the creator title and thumbnail when the top-ranked entry is the original', async () => {
    // Regression: a lower-ranked replacement used to win over the community's original choice.
    const card = await resolveWith({
      titles: [
        { title: 'Creator title', original: true, votes: 9, locked: false },
        { title: 'Lower ranked rewrite', original: false, votes: 2, locked: false },
      ],
      thumbnails: [
        { original: true, votes: 4, locked: false },
        { timestamp: 30, original: false, votes: 1, locked: false },
      ],
    });
    expect(card.title).toBe('Creator title');
    expect(card.thumbnailUrl).toBe('https://i.ytimg.com/vi/contractVid1/hqdefault.jpg');
  });

  it('applies the top entry only when it is locked or not voted down', async () => {
    expect((await resolveWith({ titles: [{ title: 'Downvoted', original: false, votes: -1, locked: false }] })).title).toBe(
      'Creator title',
    );
    expect((await resolveWith({ titles: [{ title: 'Locked', original: false, votes: -1, locked: true }] })).title).toBe('Locked');
  });

  it('keeps the original title when replacement is turned off during a lookup', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: true } }));
    const started = Promise.withResolvers<undefined>();
    const response = Promise.withResolvers<Response>();
    const clearView = new ClearViewModule({
      config,
      fetchFn: () => {
        started.resolve(undefined);
        return response.promise;
      },
    });
    clearView.enable();
    const card = clearView.resolveCard({
      videoId: VIDEO,
      originalTitle: 'Creator title',
      originalThumbnailUrl: '',
    });
    await started.promise;
    await config.update((s) => ({
      ...s,
      clearView: { ...s.clearView, replaceTitles: false, replaceThumbnails: true },
    }));
    response.resolve(Response.json({ [VIDEO]: { titles: [{ title: 'Replacement', votes: 3 }] } }));
    expect((await card).title).toBe('Creator title');
    clearView.dispose();
  });

  it('removes formatting markers before display', async () => {
    // Regression: titles were shown with the raw `>` markers.
    expect(cleanTitleMarkers('>iPhone 17 >PRO review')).toBe('iPhone 17 PRO review');
    expect(cleanTitleMarkers('Score > 10 points')).toBe('Score > 10 points');
    const card = await resolveWith({ titles: [{ title: 'How >NASA builds rockets', original: false, votes: 3, locked: false }] });
    expect(card.title).toBe('How NASA builds rockets');
  });
});

describe('segment categories follow the official server list', () => {
  it('offers every skip category, with hook off by default, and keeps stored choices', async () => {
    expect(ALL_SPONSOR_CATEGORIES).toEqual([
      'sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'hook', 'music_offtopic', 'filler',
    ]);
    const storage = new InMemoryStorageAdapter();
    storage.writeAtomic(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 5, smartSkip: { categoryPolicies: { sponsor: 'manual', hook: 'auto' } } }),
    );
    const loaded = await new ConfigurationStore(storage).load();
    expect(loaded.smartSkip.categoryPolicies.sponsor).toBe('manual');
    expect(loaded.smartSkip.categoryPolicies.hook).toBe('auto');
    expect((await new ConfigurationStore().load()).smartSkip.categoryPolicies.hook).toBe('off');
  });

  it('fetches newly enabled categories after a cached result', async () => {
    const config = new ConfigurationStore();
    await config.update((s) => ({ ...s, smartSkip: { ...s.smartSkip, enabled: true } }));
    const playback = new PlaybackStateMachine();
    const fetchFn = vi.fn(async (_url: string) => new Response(null, { status: 404 }));
    const skip = new SmartSkipModule({ config, playback, fetchFn, onSeekTo: () => undefined });
    skip.enable();
    playback.startSession({ videoId: VIDEO, durationSec: 600 });
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
    expect(new URL(fetchFn.mock.calls[0]?.[0] ?? GITHUB_RELEASE_API).searchParams.get('categories')).not.toContain('filler');

    await config.update((s) => ({
      ...s,
      smartSkip: { ...s.smartSkip, categoryPolicies: { ...s.smartSkip.categoryPolicies, filler: 'auto' } },
    }));
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2));
    expect(new URL(fetchFn.mock.calls[1]?.[0] ?? GITHUB_RELEASE_API).searchParams.get('categories')).toContain('filler');

    skip.dispose();
  });

  it('lists one row per category in FluxSkip with Spanish text and prompt names', () => {
    const config = new ConfigurationStore();
    const ui = new FluxUIModule({ config, document: null });
    // Every category has one row, the usual ones on Playback and the rest one level down.
    const ids = [...ui.pageRows('Playback'), ...ui.pageRows('SkipMore')].filter((id) => id.startsWith('smartSkip.policy.'));
    expect(ids).toHaveLength(ALL_SPONSOR_CATEGORIES.length);
    expect([...ids].sort()).toEqual(ALL_SPONSOR_CATEGORIES.map((c) => `smartSkip.policy.${c}`).sort());
    expect(ui.pageRows('Playback')).toContain('smartSkip.policy.sponsor');
    for (const category of ALL_SPONSOR_CATEGORIES) {
      const fallback = { label: 'x', description: 'x' };
      expect(localizeItemText('es', `smartSkip.policy.${category}`, fallback)).not.toBe(fallback);
      expect(localizeSkipCategory('es', category).length).toBeGreaterThan(0);
    }
    expect(localizeSkipCategory('en', 'music_offtopic')).toBe('non-music');
    expect(localizeSkipCategory('es', 'hook')).toBe('gancho');
  });
});

describe('update checks need the installed version', () => {
  it('skips the request if the caller already canceled it', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 404 }));
    const update = new FluxUpdateModule({ config: new ConfigurationStore(), currentVersion: '0.1.2', fetchFn });
    expect(await update.checkForUpdate(AbortSignal.abort(), true)).toEqual({ status: 'error', reason: 'Aborted' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('keeps the latest results when an older body finishes after cancellation', async () => {
    const config = new ConfigurationStore();
    const oldBody = Promise.withResolvers<unknown>();
    const parsing = Promise.withResolvers<undefined>();
    const old = new Response(null, { headers: { ETag: '"old"' } });
    vi.spyOn(old, 'json').mockImplementation(() => {
      parsing.resolve(undefined);
      return oldBody.promise;
    });
    const fetchFn = vi.fn().mockResolvedValueOnce(old).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const update = new FluxUpdateModule({ config, currentVersion: '0.1.2', fetchFn });
    update.enable();
    const stale = update.checkForUpdate(undefined, true);
    await parsing.promise;
    expect((await update.checkForUpdate(undefined, true)).status).toBe('up_to_date');
    oldBody.resolve({ tag_name: 'invalid' });
    expect(await stale).toEqual({ status: 'error', reason: 'Aborted' });
    expect((await update.checkForUpdate()).status).toBe('up_to_date');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('offers no release and makes no request until native reports the installed version', async () => {
    // Regression: the runtime compared every release against a fixed placeholder version.
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    const update = new FluxUpdateModule({ config, fetchFn });
    update.enable();
    expect(await update.checkForUpdate()).toEqual({ status: 'error', reason: 'Installed version unknown' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('reports up to date, without backoff, while the repository has no stable release', async () => {
    // Regression: GitHub answers 404 for releases/latest when only prereleases exist (the signed
    // rule channel is one). FluxUpdate reported a failure and entered its backoff window.
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    let now = 0;
    const fetchFn = vi.fn(async () => new Response('{"message":"Not Found"}', { status: 404 }));
    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.0', nowMs: () => now });
    update.enable();
    expect(await update.checkForUpdate()).toEqual({ status: 'up_to_date' });
    now += 7 * 60 * 60 * 1000;
    expect(await update.checkForUpdate()).toEqual({ status: 'up_to_date' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('discards the previous update visit even when the user returns before the reply', async () => {
    const showUpdateDialog = vi.fn(() => true);
    const runtime = new VireoPlayRuntime({ document: null, appVersion: '0.1.2', showUpdateDialog });
    await runtime.start();
    try {
      const check = vi.spyOn(runtime.update, 'checkForUpdate').mockResolvedValue({
        status: 'update_available',
        update: {
          version: '0.1.3', releaseNotes: '', sha256: 'a'.repeat(64),
          assetName: 'VireoPlayTV-0.1.3-armeabi-v7a-gold.apk',
          assetUrl: 'https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.1.3/VireoPlayTV-0.1.3-armeabi-v7a-gold.apk',
        },
      });
      runtime.ui.open();
      runtime.ui.openPage('Updates');
      const feedback = vi.spyOn(runtime.ui, 'showActionToast');
      const first = runtime.ui.activateRow(runtime.ui.getItemIndex('update.checkNow'));
      runtime.ui.routeKey('Escape');
      runtime.ui.openPage('Updates');
      await first;
      expect(check.mock.calls[0]?.[0]?.aborted).toBe(true);
      expect(showUpdateDialog).not.toHaveBeenCalled();
      expect(feedback).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.dispose();
    }
  });

  it.each([false, true])('checks manually with native update consent available: %s', async (nativeInstall) => {
    const showUpdateDialog = vi.fn(() => true);
    const response = Promise.withResolvers<Response>();
    const fetchFn = vi.fn(() => response.promise);
    const runtime = new VireoPlayRuntime({
      document: null, appVersion: '0.1.2', abi: 'armeabi-v7a', fetchFn,
      ...(nativeInstall ? { showUpdateDialog } : {}),
    });
    await runtime.start();
    await runtime.config.update((settings) => ({
      ...settings,
      update: { ...settings.update, enabled: true, autoCheck: true },
    }));
    runtime.ui.open();
    expect(runtime.ui.openPage('Updates')).toBe(true);
    const feedback = vi.spyOn(runtime.ui, 'showActionToast');
    const row = runtime.ui.getItemIndex('update.checkNow');
    const manual = runtime.ui.activateRow(row);
    const automatic = runtime.commands.execute('update.check');
    const apk = 'VireoPlayTV-0.1.3-armeabi-v7a-gold.apk';
    response.resolve(new Response(JSON.stringify({
      tag_name: 'v0.1.3',
      draft: false,
      prerelease: false,
      body: `${'a'.repeat(64)}  ${apk}`,
      assets: [{ name: apk, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.1.3/${apk}` }],
    })));
    await Promise.all([manual, automatic]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(showUpdateDialog).toHaveBeenCalledTimes(nativeInstall ? 1 : 0);
    expect(feedback.mock.calls.map(([message]) => message)).toEqual([
      runtime.ui.text('update.checking'),
      nativeInstall
        ? runtime.ui.text('update.installOffered', { version: '0.1.3' })
        : runtime.ui.text('update.available', { version: '0.1.3', installed: '0.1.2' }),
    ]);
    await runtime.dispose();
  });

  it('asks GitHub again on a manual check while an automatic result is cached', async () => {
    // Regression: "Check now" returned the cached result for up to the cache lifetime.
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const fetchFn = vi.fn(async () => new Response('{"message":"Not Found"}', { status: 404 }));
    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.0', nowMs: () => 0 });
    update.enable();
    expect(await update.checkForUpdate()).toEqual({ status: 'up_to_date' });
    expect(await update.checkForUpdate()).toEqual({ status: 'up_to_date' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await update.checkForUpdate(undefined, true)).toEqual({ status: 'up_to_date' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('keeps manual update checks active when automatic update notices are turned off in FluxUI', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const ui = new FluxUIModule({ config, document: null });
    const { items } = ui as unknown as { items: readonly FluxUISettingItem[] };
    const autoRow = items.find((item) => item.id === 'update.autoCheck');
    if (!autoRow) throw new Error('missing update.autoCheck row');
    const toggled = autoRow.toggle(config.get());
    expect(toggled.update.autoCheck).toBe(false);
    expect(toggled.update.enabled).toBe(true);
    await config.update(() => toggled);

    const sha = 'b'.repeat(64);
    const apk = 'VireoPlayTV-0.2.0-armeabi-v7a-gold.apk';
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          draft: false,
          prerelease: false,
          body: `${sha}  ${apk}`,
          assets: [{ name: apk, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${apk}` }],
        }),
        { status: 200 },
      ),
    );
    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.2', abi: 'armeabi-v7a' });
    update.enable();
    expect(await update.checkForUpdate()).toEqual({ status: 'disabled' });
    const manual = await update.checkForUpdate(undefined, true);
    expect(manual.status).toBe('update_available');
    expect(manual.update?.version).toBe('0.2.0');
  });

  it('bypasses background backoff on manual check and falls back to rules-channel when api.github.com returns 403', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const sha = 'c'.repeat(64);
    const apk = 'VireoPlayTV-0.2.0-armeabi-v7a-gold.apk';
    let channelReady = false;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_RELEASE_API) {
        return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
      }
      if (url === CHANNEL_RELEASE_URL && channelReady) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            draft: false,
            prerelease: false,
            body: `${sha}  ${apk}`,
            assets: [{ name: apk, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${apk}` }],
          }),
          { status: 200 },
        );
      }
      return new Response('server error', { status: 503 });
    });

    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.2', abi: 'armeabi-v7a', nowMs: () => 1000 });
    update.enable();
    // Both primary (403) and fallback (503) fail initially -> enters backoff window.
    expect(await update.checkForUpdate()).toEqual({ status: 'error', reason: 'HTTP 403' });
    expect(await update.checkForUpdate()).toEqual({ status: 'error', reason: 'Update check in backoff window' });

    // Manual check bypasses backoff and recovers via rules-channel mirror while api.github.com still returns 403.
    channelReady = true;
    const manual = await update.checkForUpdate(undefined, true);
    expect(manual.status).toBe('update_available');
    expect(manual.update?.sha256).toBe(sha);
  });

  it('reports an error without caching up_to_date when api.github.com returns 403 and the mirror returns 404', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    let mirrorAvailable = false;
    const sha = 'd'.repeat(64);
    const apk = 'VireoPlayTV-0.2.0-armeabi-v7a-gold.apk';
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GITHUB_RELEASE_API) {
        return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
      }
      if (url === CHANNEL_RELEASE_URL && mirrorAvailable) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            draft: false,
            prerelease: false,
            body: `${sha}  ${apk}`,
            assets: [{ name: apk, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${apk}` }],
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    let now = 0;
    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.2', abi: 'armeabi-v7a', nowMs: () => now });
    update.enable();
    expect(await update.checkForUpdate()).toEqual({ status: 'error', reason: 'HTTP 403' });

    // Not cached for 6 hours as up_to_date; recovers once backoff elapses and mirror is published.
    mirrorAvailable = true;
    now += 3000;
    const recovered = await update.checkForUpdate();
    expect(recovered.status).toBe('update_available');
    expect(recovered.update?.version).toBe('0.2.0');
  });

  it('rejects APK metadata that the native updater cannot use', async () => {
    const apk = 'VireoPlayTV-0.2.0-arm64-v8a-gold.apk';
    const url = `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${apk}`;
    const digestLine = `${'a'.repeat(64)}  ${apk}`;
    for (const [size, downloadUrl, body, status] of [
      [80_000_000, url, `Release notes\r\n${digestLine}\r\n`, 'update_available'],
      [80_000_000, url.replace('/v0.2.0/', '/v0.3.0/'), digestLine, 'error'],
      [0, url, digestLine, 'error'],
      [80_000_000, url, `Embedded ${digestLine}`, 'error'],
      [80_000_000, url, `${digestLine}.txt`, 'error'],
    ] as const) {
      const fetchFn = async () => Response.json({
        tag_name: 'v0.2.0', draft: false, prerelease: false, body,
        assets: [{ name: apk, browser_download_url: downloadUrl, size }],
      });
      const updater = new FluxUpdateModule({
        config: new ConfigurationStore(), currentVersion: '0.1.5', abi: 'arm64-v8a', fetchFn,
      });
      expect((await updater.checkForUpdate(undefined, true)).status).toBe(status);
    }
  });

  it('keeps API ETag paired strictly with API result across mirror fallback and 304 not_modified', async () => {
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const sha3 = 'e'.repeat(64);
    const sha4 = 'f'.repeat(64);
    const apk3 = 'VireoPlayTV-0.1.3-armeabi-v7a-gold.apk';
    const apk4 = 'VireoPlayTV-0.1.4-armeabi-v7a-gold.apk';
    let step = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (step === 0 && url === GITHUB_RELEASE_API) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.1.3',
            draft: false,
            prerelease: false,
            body: `${sha3}  ${apk3}`,
            assets: [{ name: apk3, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.1.3/${apk3}` }],
          }),
          { status: 200, headers: { etag: '"etag-013"' } },
        );
      }
      if (step === 1 && url === GITHUB_RELEASE_API) {
        return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
      }
      if (step === 1 && url === CHANNEL_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.1.4',
            draft: false,
            prerelease: false,
            body: `${sha4}  ${apk4}`,
            assets: [{ name: apk4, size: 80_000_000, browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.1.4/${apk4}` }],
          }),
          { status: 200 },
        );
      }
      const reqHeaders = init?.headers as Record<string, string> | undefined;
      if (step === 2 && url === GITHUB_RELEASE_API && reqHeaders?.['If-None-Match'] === '"etag-013"') {
        return new Response(null, { status: 304 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.2', abi: 'armeabi-v7a', nowMs: () => 0 });
    update.enable();
    expect((await update.checkForUpdate(undefined, true)).update?.version).toBe('0.1.3');
    step = 1;
    expect((await update.checkForUpdate(undefined, true)).update?.version).toBe('0.1.4');
    step = 2;
    const notModified = await update.checkForUpdate(undefined, true);
    expect(notModified.status).toBe('not_modified');
    expect(notModified.update?.version).toBe('0.1.3');
  });
});

describe('FluxClarity exposes every stored choice', () => {
  it('lists title and thumbnail switches that change the stored settings', () => {
    // Regression: thumbnails were off by default and no row could turn them on.
    const config = new ConfigurationStore();
    const ui = new FluxUIModule({ config, document: null });
    const { items } = ui as unknown as { items: readonly FluxUISettingItem[] };
    const clarity = items.filter((item) => item.id.startsWith('clearView.'));
    expect(clarity.map((item) => item.id)).toEqual([
      'clearView.replaceTitles', 'clearView.replaceThumbnails',
    ]);
    const thumbnails = clarity.find((item) => item.id === 'clearView.replaceThumbnails');
    if (!thumbnails) throw new Error('missing thumbnail row');
    const before = config.get();
    expect(thumbnails.getValue(before)).toBe(false);
    const after = thumbnails.toggle(before);
    expect(after.clearView.replaceThumbnails).toBe(true);
    expect(after.clearView.enabled).toBe(true);
    // The other row keeps the state it shows: titles were off with the whole feature off.
    const titles = clarity.find((item) => item.id === 'clearView.replaceTitles');
    expect(titles?.getValue(before)).toBe(false);
    expect(titles?.getValue(after)).toBe(false);
    for (const item of clarity) {
      const fallback = { label: 'x', description: 'x' };
      expect(localizeItemText('es', item.id, fallback)).not.toBe(fallback);
    }
  });

  it('offers only the exact gold APK name the native installer accepts', async () => {
    // Regression: a missing ABI defaulted to arm64-v8a, then any APK without a known ABI token was
    // offered (for example `-aarch64.apk`); `x86` also matched `x86_64`.
    const config = new ConfigurationStore();
    await config.load();
    await config.update((s) => ({ ...s, update: { ...s.update, enabled: true, autoCheck: true } }));
    const sha = 'a'.repeat(64);
    const release = (names: string[]) => async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          draft: false,
          prerelease: false,
          body: names.map((n) => `${sha}  ${n}`).join('\n'),
          assets: names.map((name) => ({
            name,
            size: 80_000_000,
            browser_download_url: `https://github.com/ReinierTutoriales/VireoPlayTV/releases/download/v0.2.0/${name}`,
          })),
        }),
        { status: 200 },
      );
    const check = async (abi: 'x86' | 'armeabi-v7a' | undefined, names: string[]) => {
      const update = new FluxUpdateModule({
        config, currentVersion: '0.1.0', fetchFn: release(names), ...(abi ? { abi } : {}),
      });
      update.enable();
      return update.checkForUpdate();
    };
    expect(await check(undefined, ['VireoPlay-aarch64.apk', 'vireoplay-tv-0.2.0.apk'])).toEqual({
      status: 'error', reason: 'Installed ABI unknown',
    });
    expect(await check('x86', ['VireoPlayTV-0.2.0-x86_64-gold.apk'])).toEqual({
      status: 'no_compatible_apk', availableVersion: '0.2.0',
    });
    expect((await check('x86', ['VireoPlayTV-0.2.0-x86_64-gold.apk', 'VireoPlayTV-0.2.0-x86-gold.apk'])).update?.assetName)
      .toBe('VireoPlayTV-0.2.0-x86-gold.apk');
    expect((await check('armeabi-v7a', ['vireoplay-tv-armeabi-v7a.apk'])).status)
      .toBe('no_compatible_apk');
  });
});
