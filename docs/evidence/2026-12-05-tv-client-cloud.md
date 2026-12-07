# Live YouTube TV client cloud session and APK static evidence (2026-12-05)

> **Scope:** Static APK verification and page-level observation in a cloud Linux VM (`x86_64`, Google Chrome `158.0.8127.36`, Node `v26.14.0`, Rust `1.100.0`, no `/dev/kvm`, no Android TV hardware on LAN). Browser observation is **page-level evidence**, **not** Cobalt/Starboard or Android TV hardware evidence.

---

## 1. Task 1 — APK static check (`cobalt-engine` run `47547709820`)

### Measured facts
- **Workflow run:** [47547709820](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547709820) (`headSha = 6ad206313c0f44f6599d201d2489cbcf376fdb6b`, `android-arm64`, `devel`).
- **Packaged APK (`Cobalt.apk`):** `230,247,228` bytes, SHA-256 `ec8f2cecf64d2d49eb665f164e6f852c385c215ee8a4d1055f77342c11f112f8`.
- **`aapt2 dump xmltree --file AndroidManifest.xml Cobalt.apk`:**
  - `package="com.reiniertutoriales.vireofluxtv"`
  - `android:versionCode=1`, `android:versionName="Developer Build"`
  - `minSdkVersion=24`, `targetSdkVersion=36`, `compileSdkVersion=36`
  - `<application>` attributes: `android:label="VireoFlux TV"`, `android:debuggable=true`, `android:enableOnBackInvokedCallback=true`
  - **`android:allowBackup` is absent** from `<application>`, so Android defaults `allowBackup` to `true`.
  - **`android:fullBackupContent` and `android:dataExtractionRules` are both absent**, confirming the Auto Backup exposure documented in [PENDING-WORK.md](../PENDING-WORK.md).
- **`apksigner verify --print-certs Cobalt.apk`:**
  - Signature verified (`Signer #1 certificate DN: CN=Unknown, OU=Unknown, O=Unknown, L=Unknown, ST=Unknown, C=Unknown`, certificate SHA-256 `32a2fc74d731105859e5a85df16d95f102d85b22099b8064c5d8915c61dad1e0` — debug development key).
- **Module bundle digest parity:**
  - `assets/vireoflux/modules/manifest.json` declares `bundleBytes = 118504` and `bundleSha256 = abf3c53e88652e35afaa8db1c167ecc942eb3fec7e62a401301881301a71fadd`.
  - Extracted `assets/vireoflux/modules/vireoflux-modules.js` is `118,504` bytes with SHA-256 `abf3c53e88652e35afaa8db1c167ecc942eb3fec7e62a401301881301a71fadd` (**exact match**).
  - Packaged `assets/vireoflux/default-rules.txt` is `3,726` bytes with SHA-256 `5818614d14639198dbf06c180557791b3679cb118bdf7923bf3c23ea388918e8`.

---

## 2. Task 2 — Live TV client responses vs `!vf-prune` rules

### Session setup (measured facts)
- **Browser:** Playwright driving Google Chrome `158.0.8127.36`, viewport `1920x1080`, signed out, passive request/response observation only (zero synthetic `youtubei` requests, zero API keys extracted).
- **Cobalt Android TV User-Agent used** (assembled from upstream `cobalt/browser/user_agent/user_agent_platform_info.cc`, `cobalt/version.h`, and `user_agent_platform_info_test.cc` at pinned commit `a71a19c62e537baf44ed606dc2d71d9865c05e9d`):
  ```text
  Mozilla/5.0 (Linux arm64-v8a; Android 14) Cobalt/27.lts.21.1036444-gold (unlike Gecko) v8/13.8.258.54-jit gles Starboard/17, Google_OTT_sabrina_2020/UTTC.250917.004 (Google, Chromecast)
  ```
- **Observed client identity in outgoing requests:** `clientName = "TVHTML5"`, `clientVersion = "7.20261202.16.00"`, host `https://www.youtube.com/youtubei/v1/*`.
- **Keyboard-only journeys exercised:** welcome dismissal (`Watch as guest`), Home (`default`), Search, Watch (`player` + `next` + Watch-Next shelf), Music (`FEtopics_music` from the left guide), News/Gaming browse tabs, and Shorts (`reel/reel_item_watch` + `reel/reel_watch_sequence`). Note: in signed-out `TVHTML5 7.20261202.16.00`, the left-guide Music entry dispatches `browseId = "FEtopics_music"` rather than `"FEmusic_home"`.

### Rule-by-rule findings against [default-rules.txt](../../engine/content-filter/lists/default-rules.txt)

Counts below reflect the primary clean capture (`player`: 1, `next`: 1, `browse`: 5, `search`: 4, `guide`: 1, `reel/*`: 3), plus cross-checks from the multi-tab browse capture (`browse`: 15, including `FEtopics_music` with resume overlays):

| `!vf-prune` rule | Endpoint | Result | Observed JSON path |
|---|---|---|---|
| `member adPlacements` | `player` (1), `next` (1), `browse` (5), `search` (4), `reel/*` (3) | **NOT FOUND** in captured JSON bodies | — *(see note below on watch ad delivery)* |
| `member adSlots` | `player` (1), `next` (1), `browse` (5), `search` (4), `reel/*` (3) | **NOT FOUND** in captured JSON bodies | — |
| `member playerAds` | `player` (1), `next` (1), `browse` (5), `search` (4), `reel/*` (3) | **NOT FOUND** in captured JSON bodies | — |
| `element adSlotRenderer` | `browse` (5) | **FOUND** (2 hits) | `$.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items[0].adSlotRenderer` |
| `element adSlotRenderer` | `next` (1), `search` (4), `guide` (1) | **NOT FOUND** in 1 / 4 / 1 responses | — |
| `element feedNudgeRenderer` | `browse` (5) | **FOUND** (1 hit in initial signed-out Home) | `$.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[1].feedNudgeRenderer` |
| `element command.reelWatchEndpoint.adClientParams.isAd=true` | `reel/*` (3) | **NOT FOUND** in 3 responses | — |
| `member paidContentOverlay if clarity.paid-overlay` | `player` (1), `next` (1) | **NOT FOUND** in 1 / 1 responses | — |
| `member endscreen if clarity.end-screen` | `player` (1), `next` (1) | **NOT FOUND** in 1 / 1 responses | — |
| `element alertWithActionsRenderer if clarity.signin-reminder` | `next` (1) | **NOT FOUND** in 1 response | — |
| `element youThereRenderer if presence.still-watching` | `player` (1), `next` (1) | **NOT FOUND** in 1 / 1 responses | — |
| `element shelfRenderer.tvhtml5ShelfRendererType="TVHTML5_SHELF_RENDERER_TYPE_SHORTS" if feed.shorts` | `browse` (5), `search` (4) | **FOUND** in both | `browse`: `$.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[3].shelfRenderer.tvhtml5ShelfRendererType`<br>`search`: `$.contents.sectionListRenderer.contents[2].shelfRenderer.tvhtml5ShelfRendererType` |
| `element shelfRenderer.tvhtml5ShelfRendererType="TVHTML5_SHELF_RENDERER_TYPE_SHORTS" if feed.shorts` | `next` (1) | **NOT FOUND** in 1 response | — |
| `element tileRenderer.tvhtml5ShelfRendererType="TVHTML5_TILE_RENDERER_TYPE_SHORTS" if feed.shorts` | `browse` (5), `search` (4), `next` (1) | **NOT FOUND** in 5 / 4 / 1 responses | — |
| `element tileRenderer.onSelectCommand.reelWatchEndpoint if feed.shorts` | `browse` (5) | **FOUND** (8 hits) | `$.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[3].shelfRenderer.content.horizontalListRenderer.items[0].tileRenderer.onSelectCommand.reelWatchEndpoint` |
| `element tileRenderer.onSelectCommand.reelWatchEndpoint if feed.shorts` | `search` (4), `next` (1) | **NOT FOUND** in 4 / 1 responses | — |
| `element lockupViewModel.contentType="LOCKUP_CONTENT_TYPE_SHORT" if feed.shorts` | `search` (4) | **FOUND** (10 hits) | `$.contents.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items[5].lockupViewModel.contentType` |
| `element lockupViewModel.contentType="LOCKUP_CONTENT_TYPE_SHORT" if feed.shorts` | `browse` (5), `next` (1) | **NOT FOUND** in 5 / 1 responses | — |
| `element tileRenderer.header.tileHeaderRenderer.thumbnailOverlays[].thumbnailOverlayResumePlaybackRenderer.percentDurationWatched>=@ if feed.watched` | `browse` (15, multi-tab run) | **FOUND** (5 hits in `FEtopics_music`) | `$.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer.items[0].tileRenderer.header.tileHeaderRenderer.thumbnailOverlays[].thumbnailOverlayResumePlaybackRenderer.percentDurationWatched` |
| `element lockupViewModel.contentImage.thumbnailViewModel.overlays[].thumbnailBottomOverlayViewModel.progressBar.thumbnailOverlayProgressBarViewModel.startPercent>=@ if feed.watched` | `browse` (5), `search` (4), `next` (1) | **NOT FOUND** in signed-out session | — |

### Caveats and hypotheses (separated from measured facts)
- **Signed-out session limit (fact + hypothesis):** `NOT FOUND` for `adPlacements`/`adSlots`/`playerAds`, `isAd=true`, `paidContentOverlay`, `endscreen`, `alertWithActionsRenderer`, `youThereRenderer`, and `lockupViewModel` watched-progress bars reflects a brief signed-out session without watch history on search lockups, paid-promotion videos, or idle timeouts — **not** proof that those rules are obsolete.
- **`feedNudgeRenderer` behavior when signed out with empty history (measured fact):** On a fresh signed-out launch with zero watched videos, Home (`browseId = "default"`) contains only `searchBarRenderer` and `feedNudgeRenderer` ("Make YouTube your own"). Pruning `feedNudgeRenderer` unconditionally when signed out with empty history leaves only the search bar on Home until a video is watched or another tab is opened; verify on physical TV whether `feedNudgeRenderer` should remain always-on or become option-gated.
- **Minimized fixtures committed:** [browse.json](../../tests/fixtures/tv-client/browse.json) and [search.json](../../tests/fixtures/tv-client/search.json).

---

## 3. Task 3 — Host Rust pruning proof on real-path fixtures

### Measured facts
- Added `real_tv_client_fixtures_prune_only_targeted_elements_and_preserve_kept_bytes` in `engine/content-filter/src/lib.rs`, loading [browse.json](../../tests/fixtures/tv-client/browse.json) and [search.json](../../tests/fixtures/tv-client/search.json) against the packaged `default-rules.txt` snapshot:
  - `browse.json` with `""` (all options off) removes `adSlotRenderer` and `feedNudgeRenderer` (historical, as of 2026-12-05: `feedNudgeRenderer` is now pruned only with the `clarity.signin-reminder` option), keeping `vidKeep0001`, `vidWatch090`, `vidShort001`, and the Shorts shelf byte-for-byte identical.
  - `browse.json` with `"feed.watched=95"` leaves `vidWatch090` (`90%`) intact and matches the `""` output byte-for-byte; `"feed.watched=80"` removes `vidWatch090` while keeping all other kept spans byte-identical.
  - `browse.json` with `"feed.shorts"` removes `vidShort001` (`reelWatchEndpoint`) and the `TVHTML5_SHELF_RENDERER_TYPE_SHORTS` shelf while keeping `vidKeep0001` and `vidWatch090` byte-identical.
  - `search.json` with `""` (and with non-Shorts options) returns `VireofluxResponseStatus::Unchanged`; with `"feed.shorts"` it removes both `LOCKUP_CONTENT_TYPE_SHORT` and the `TVHTML5_SHELF_RENDERER_TYPE_SHORTS` shelf while keeping channel and regular video lockups byte-identical.
- `cargo test --locked` and `cargo clippy --all-targets -- -D warnings` pass cleanly on host.

---

## 4. Task 4 — Live DOM video tile selectors for ClearView

### Measured facts
- Across Home (`11` tiles), Search (`13` tiles), and Watch-Next (`12` tiles) on `TVHTML5 7.20261202.16.00`:
  - **`a[href*="v="]` matched `0` elements** on every screen.
  - **`[data-video-id]` matched `0` elements** on every screen.
  - **`<img>` matched `0` elements** inside every video tile.
- The live TV client renders **two** distinct tile custom elements:
  1. **Home, Browse tabs, and Watch-Next (`<ytlr-tile-renderer>`, [tile-home.html](../../tests/fixtures/tv-client/tile-home.html), [tile-watch-next.html](../../tests/fixtures/tv-client/tile-watch-next.html)):**
     - **Card container:** `ytlr-tile-renderer`
     - **Thumbnail + video ID carrier:** `ytlr-thumbnail-details` with inline `style='background-image: url("https://i.ytimg.com/vi/<11-char-id>/hq720.jpg");'`
     - **Title text element:** `ytlr-tile-metadata-renderer > div > yt-formatted-string`
     - **Tree-order trap discovered on live page:** `<ytlr-tile-header-renderer>` precedes `<ytlr-tile-metadata-renderer>` and contains `<span class="KzcwEe"><yt-formatted-string>42:34</yt-formatted-string></span>` (the duration/LIVE badge). A single comma-joined `el.querySelector('..., span')` returns the first match in document tree order (`<span>42:34</span>`) instead of the metadata title.
  2. **Search results (`<yt-lockup-view-model>`, [tile-search.html](../../tests/fixtures/tv-client/tile-search.html)):**
     - **Card container:** `yt-lockup-view-model`
     - **Thumbnail + video ID carrier:** `thumbnail image` with inline `style='background-image: url("https://i.ytimg.com/vi/<11-char-id>/hq720.jpg");'` (channel lockups use `yt3.googleusercontent.com` and are skipped automatically)
     - **Title text element:** `yt-lockup-metadata-view-model > yt-core-attributed-string`
- **Fix applied in [clear-view-observer.ts](../../modules/interface/clear-view-observer.ts) and covered by [clear-view-tv-dom.test.ts](../../tests/regression/clear-view-tv-dom.test.ts):**
  - Updated root selector to include `ytlr-app` and card selector to include `yt-lockup-view-model, ytlr-tile-renderer`.
  - Evaluated title selectors in explicit priority order (`CLEAR_VIEW_ORDERED_TITLE_SELECTORS`) so header duration `<span>` elements never preempt metadata titles.
  - Added `ytimg.com/vi/<11-char>/` (and DeArrow `videoID=`) extraction plus CSS `background-image` replacement and restoration alongside `<img>`.

---

## 5. Task 5 — Bundle injected at document start on live `/tv`

### Page-level results (`dist/modules/vireoflux-modules.js` via `addInitScript` on `https://www.youtube.com/tv`)

| Check | Status | Page-level evidence |
|---|---|---|
| `npm ci && npm run check` under Node `v26.14.0` | **PASS** | `verify:docs`, `tsc --noEmit`, `oxlint --type-aware`, `vitest run` (`107` tests), and `build:modules` all pass with 0 warnings/errors. |
| Document-start injection (`addInitScript`) with zero uncaught page errors | **PASS** | `pageErrors = []`; `document.documentElement.getAttribute("data-vireoflux-theme") === "amoled"`. |
| `KEYCODE_MENU`-equivalent opens FluxUI panel | **PASS** (via `vireoflux:open-settings`) | Dispatched `vireoflux:open-settings` (exact event emitted by `CobaltActivity.requestVireoFluxSettingsPanel()` in patch `0004` on `KEYCODE_MENU`/`KEYCODE_SETTINGS`) opens `#vireoflux-tv-settings-overlay` focused on `Protection` (`FluxShield`). Note: raw browser `ContextMenu` key alone is not bound in `DocumentCommandAdapter`. |
| Arrow keys move focus and `Enter` toggles settings | **PASS** | `ArrowDown` moves focus `Protection` -> `Playback` -> `Skip` -> `Clarity`; `Enter` opens `FluxClarity` focused on `clearView.enabled`; `Enter` enables `Clear titles`. |
| `Escape` returns to menu, second `Escape` closes panel and restores exact prior focus | **PASS** | First `Escape` returns to main menu focused on `Clarity`; second `Escape` removes `#vireoflux-tv-settings-overlay` and restores `document.activeElement` to the exact underlying `YTLR-PLAYBACK-PREVIEW` element (`focusRestoredToExactElement = true`). |
| FluxClarity live network `fetch("https://sponsor.ajay.app/api/branding/*")` under real `/tv` CSP | **FAIL (CSP `connect-src` blocker found)** | Live `https://www.youtube.com/tv` enforces a strict HTTP `Content-Security-Policy` `connect-src` allowlist (`'self'`, Google/YouTube domains, and `localhost`), which blocks renderer `window.fetch` to `https://sponsor.ajay.app` (affecting `FluxSkip` and `FluxClarity`) and `https://api.github.com` (affecting `FluxUpdate`). `ClearViewModule` fails open cleanly (`0` page errors, original titles kept). **Next native batch requirement:** route optional provider GET requests through an allowlisted browser-process `FluxBridge` method without weakening page CSP. |
| FluxClarity with stubbed branding response at the `fetch` boundary on live `/tv` (full page CSP active) | **PASS** | With `https://sponsor.ajay.app/api/branding/*` stubbed at the JS `fetch` boundary (`2ca9`, `300b`, `7e7f`, `d71e`), 4 visible `<ytlr-tile-renderer>` tiles on the live Gaming surface updated to `ClearView Verified Title [<videoId>]` while keeping duration badges (`42:34`, `1:11:23`, `14:20`, `43:51`), channel labels, and non-video game cards untouched (`pageErrors = []`). |

---

## 6. Follow-up capture: guide entries, player channel and long-press menu

Same setup: signed-out `TVHTML5` 7.20261202.16.00 in Chromium with the Cobalt user agent through the session proxy. Observation only; no `youtubei` request was sent by the probe itself.

| Check | Result |
|---|---|
| `guide` response entries | Each entry is a `guideEntryRenderer` with `icon.iconType` and `navigationEndpoint`. Main section: Search (`searchEndpoint`), Home (`FEtopics`), Shorts (`reelWatchEndpoint`), Subscriptions (`FEsubscriptions`), Library (`FElibrary`), Music (`FEtopics_music`), Live (`FEtopics_live`), Gaming (`FEtopics_gaming`), News (`FEtopics_news`), Sports (`FEtopics_sports`). Footer: Settings (`applicationSettingsEndpoint`). Top bar: Sign in. Minimized copy: `tests/fixtures/tv-client/guide.json`. |
| Player element | `#ytlr-player__player-container-player` exposes `getVideoData()` and `getPlayerResponse()`. The `player` network response carries `videoDetails.channelId`. Playback did not start headless, so `getPlayerResponse()` returned null; population during playback is a device gate. |
| Long-press menu on a tile | Repeated Enter opens `ytlr-overlay-panel-renderer` with "Play" and "Go to channel". "Not interested" is absent signed out. |
| Search mix lockup | `yt-collection-thumbnail-view-model` with a `i.ytimg.com/vi/<id>` background, while the title is the mix title. Copy: `tests/fixtures/tv-client/tile-search-mix.html`. |
