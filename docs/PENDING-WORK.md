# Pending work and implementation plan

Status: current state (section 0) and plan for work not yet implemented. Updated 2026-12-05. Platform choices follow the current official Android documentation linked in each section. Statements marked **hypothesis** need device evidence before implementation starts. Scope stays under [FEATURES.md](FEATURES.md). Evidence goes to [VALIDATION.md](VALIDATION.md) and progress to [ROADMAP.md](ROADMAP.md).

## 0. Current state and where to resume (2026-12-05)

Read this section first when resuming. "Host-verified" means unit, Rust and engine GTest checks passed in CI or locally. Nothing below is validated on Android TV hardware yet.

### Delivered

| Technology | What it does | Where | Verified | Not yet verified |
|---|---|---|---|---|
| FluxShield network and cosmetic filtering | Blocks ad and telemetry requests and hides the TV ad slot, using adblock-rust 0.13.6 inside the engine | `engine/content-filter/`, patch 0001, `engine/content-filter/lists/default-rules.txt` | Rust tests, engine GTests, devel APK (run 47547709820 on `6ad2063`) | Ads removed on a device |
| FluxShield response rules ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)) | Removes ad data from YouTube API responses and applies the user options: Shorts, watched videos, end screens, paid promotion notices, sign-in reminders, idle prompt | `!vf-prune` lines in the rule list, `modules/content/response-options.ts`, patches 0001 and 0004 | Rust tests and GTests | Response paths match device responses |
| Signed rule channel ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md)) | Delivers new rules to TVs every 12 h without an APK; only rules signed with the owner key are accepted | Rust `channel` module, `tooling/rules-release.mjs`, `.github/workflows/rules-release.yml`, Java updater in patch 0001 | Rust tests, release tool fixture | **Inactive**: no trust anchor or `RULES_SIGNING_KEY` yet |
| Upstream rule watch ([ADR 0006](adr/0006-fluxshield-upstream-rule-watch.md)) | Daily check of uBlock Origin and EasyList/EasyPrivacy YouTube rules, with one recorded decision per rule | `tooling/fluxshield-upstream.mjs`, `engine/content-filter/upstream/youtube-rules.lock.json`, `.github/workflows/fluxshield-upstream-watch.yml` | Unit tests, live check | First scheduled run |
| Dependency freshness | Daily table of every pinned tool, Action, library and lockfile entry | `tooling/check-upstream-versions.py`, `.github/workflows/upstream-freshness.yml` | Local run | First scheduled run with GitHub access |
| FluxUI | Settings panel on the Menu key and in the player menu; one page per technology, Spanish and English | `modules/interface/flux-ui.ts`, `flux-strings.ts`, patch 0004 | Unit tests, browser screenshots | D-pad and focus on a device |
| FluxPlayback | Default speed, preferred quality, pitch, number-key seek | `modules/playback/smart-speed.ts` | Unit tests | Whether the TV client already handles number keys |
| FluxSkip (SponsorBlock, default off) | Skips or offers to skip community-marked segments, per category | `modules/playback/smart-skip.ts` | Unit and contract tests | On a device |
| FluxClarity (DeArrow, default off) | Community titles and real-frame thumbnails | `modules/interface/clear-view.ts`, `clear-view-observer.ts` | Unit and contract tests | Whether the observer finds the TV client's tiles |
| FluxDisplay | Auto frame rate, seamless-only switching, dim and black screen, picture-in-picture | `modules/display/` | Unit tests | Whether the layers cover video on a separate surface |
| FluxCaptions | Caption track choice and size, restored per session | `modules/playback/flux-captions.ts` | Unit tests | On a device |
| FluxShare, FluxVault, FluxConnect | QR share link; consistent settings with backup, restore and reset; event-driven network state | `modules/interface/flux-share.ts`, `flux-qr.ts`, `core/configuration/configuration-store.ts`, `modules/connect/flux-connect.ts` | Unit tests | QR from viewing distance; restore after restart |
| FluxUpdate | Checks GitHub releases for a newer version | `modules/update/flux-update.ts` | Unit tests | **Inactive**: native does not report the installed version yet |
| Bridge security | Origin-, frame- and argument-checked native bridge; injection limited to `https://www.youtube.com` | `core/security/`, patch 0004 | Unit tests, GTests | On a device |

### Where to resume, in order
1. Merge #99. #95 to #98 were merged into their stacked base branches; #99 brings them to `main`. When stacking PRs, change each PR's base to `main` before merging it.
2. Owner: generate the rule signing key and add `RULES_SIGNING_KEY` ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md#activation-owner)). This turns on daily filter delivery.
3. One native PR with one `qa` engine build: `allowBackup` fix (security, first), installed version for FluxUpdate, Cobalt 27.lts.22 with Build Tools and NDK as its DEPS pin them. Details in section 2.
4. One device session with that APK: the device gates in section 1, plus the captures for FluxCodec, FluxGuide, FluxActions and the settings-page entry.
5. Fix what the session shows: rule fixes through the signed channel, page fixes in the bundle.
6. Release gates in [VALIDATION.md](VALIDATION.md#release-gates): signed `qa`/`gold` APK by the owner, complete license inventory (EasyList license, SponsorBlock and DeArrow data terms), update path.

### Optimization and cleanup candidates
Each item needs a measurement or reachability proof before it changes. None of them is a measured gain.
- **Baseline first.** The measurement protocol in VALIDATION (cold start, PSS memory, idle CPU, first frame) has never run. Measure the current APK on one TV before any performance change.
- **Bundle start cost.** `vireoflux-modules.js` (about 113 KB) loads at document start on every page. Measure parse and start time on the device. If it matters, start modules that are off by default (FluxSkip, FluxClarity) only when enabled.
- **ClearView observer.** It watches the document with generic selectors (`a[href*="v="]`, `[data-video-id]`). If the TV client's tiles do not match, it costs work for nothing. Fix the selectors from a device capture or stop the observer while FluxClarity is off.
- **`flux-ui.ts` size.** 1,377 lines, the largest file. Splitting the settings item table from rendering would ease review. Maintainability only, no runtime claim.
- **Unused code.** Not measured: the unused-code scan was not run in this session. Run one with owner approval and delete only what is proven unreachable.
- **Overlapping plan.** [QUALITY-IMPLEMENTATION-PLAN.md](QUALITY-IMPLEMENTATION-PLAN.md) is from 2026-12-01 and overlaps this file and FEATURES. Reconcile it or mark the parts already delivered.
- **Build reproducibility.** The Dockerfile installs Rust through the `rustup` script without a checksum, and its apt packages are not version-pinned. The Debian base image digest cannot be checked anonymously.
- **Build cache.** After the native PR merges, dispatch one `full-apk` on `main` so later branches start from a warm sccache.

## 1. Open gates on delivered work

| Item | State | Next action | Owner |
|---|---|---|---|
| Engine build of #94 (patches 0001 and 0004) | Passed: devel APK [run 47547709820](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547709820) and engine GTests [run 47547746342](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547746342) on `6ad2063`. The APK predates the rule and bundle changes of #95 to #98 | Next `qa` build with the native PR | Maintainer |
| Merge order | #92, #93 and #94 are in `main`. #95 to #98 were merged into their stacked base branches | Merge #99, which brings them to `main` | Owner |
| Signed rule channel activation | No trust anchor yet | Key generation, `RULES_SIGNING_KEY` secret and first release ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md#activation-owner)) | Owner |
| Backup exposure | The pinned manifest leaves `allowBackup` at its default (true) with no rules, so Auto Backup may include the browser profile | Restrict backup to the settings file (FluxVault section below); verify with `adb shell bmgr` | Maintainer |
| Device validation | Nothing validated on Android TV hardware | Run the device gates below on one target TV and record the device, OS and APK digest | Owner with maintainer |

Device gates, in this order:
1. Install the APK and confirm playback, D-pad, suspend and resume.
2. FluxShield:
   - Capture `player`, `next`, `browse`, `search`, `guide` and `reel` responses through a devel build's network log. Confirm every `!vf-prune` path in [default-rules.txt](../engine/content-filter/lists/default-rules.txt) and fix mismatches with a rule release, not an APK.
   - Check that each option hides only its target.
   - Confirm activation at document start.
3. Player tools:
   - Whether the TV client already handles number keys.
   - Whether the dim and black layers cover video drawn on a separate surface.
   - QR scanning from viewing distance.
   - Settings restore and reset after an app restart.

## 2. Features not implemented

### FluxCodec: codec preference (AV1, VP9, AVC)
- **Goal.** The user chooses a preferred video codec. Only codecs this TV decodes in hardware are offered, and the choice falls back to Auto when it is not available.
- **Facts.** The pinned engine answers video support in `MediaIsVideoSupported(SbMediaVideoCodec, ...)` (`starboard/android/shared/media_is_video_supported.cc`). The TV client chooses formats from what the engine reports as supported.
- **Design.** A native gate, not a page script:
  - **Patch 0004.** A bridge method `setVideoCodecPreference(String)` accepts `auto`, `av1`, `vp9` or `avc`, persists the choice and passes it over JNI.
  - **Starboard adapter patch.** `MediaIsVideoSupported` reports a disallowed codec as unsupported only while another allowed codec is available in hardware. The available set comes from `MediaCodecList`, once per process.
  - **`capabilities.query`.** Adds the hardware codec list, so FluxUI offers only real options.
- **Rejected.**
  - Overriding `MediaSource.isTypeSupported` in the page: a global API monkey-patch that page scripts can bypass.
  - Pruning formats from the player response: the TV client may negotiate formats with the server (**hypothesis**), so pruning could remove nothing or break playback.
- **Evidence first.** Confirm on the device that changing the reported support changes the selected format, and that an Auto fallback never leaves a video without a playable format.
- **Build impact.** Engine patch and engine build.
- **Tests.**
  - Java decision logic with `javac`.
  - Bridge validation in TS.
  - A GTest or Starboard unit test for the gate.
  - A device check per codec.

### FluxGuide: side menu (guide) visibility
- **Goal.** Hide side-menu entries the user does not want.
- **Design.**
  - **Hiding.** Option-gated `!vf-prune guide element ...` rules that match entries by their stable browse identifier. One option per known entry, named `guide.hide-<entry>`, added to `RESPONSE_OPTION_NAMES`, the native allow-list and FluxUI together; the existing drift test enforces this. No new engine code.
  - **Reordering.** Not planned. Prune rules only remove data, and reordering the rendered menu would mean moving focusable nodes the TV client owns, which risks broken D-pad focus. Reconsider only with a supported data-level ordering mechanism.
- **Evidence first.** Capture the `guide` response on the device. The exact entry structure and identifiers are not yet observed (**hypothesis**).
- **Build impact.** Rules and bundle only, after the identifiers are confirmed. The native option allow-list is in patch 0004, so new option names need one engine build. To avoid one build per future entry, allow `guide.hide-*` names by pattern in that same change.

### FluxActions: long-press menu
- **Already present.** "Play next" and "Add to queue", injected by `TvCommandAdapter` (`core/commands/tv-command-adapter.ts`).
- **Pending.** "Not interested" and "Open channel".
- **Design.** Add an entry only when the TV client's own long-press menu lacks it (**hypothesis** that it already offers both). A missing entry reuses `makeMenuActionItem` and dispatches the client's own command for that item. VireoFlux sends no feedback request of its own.
- **Evidence first.** A device check of the client's long-press menu on home, search and watch-next tiles.
- **Build impact.** Bundle only.

### FluxVault: settings carried to a new or reset TV (Android backup)
- **Delivered.** Consistent writes (CFG-01), backup, restore and reset (#95).
- **Decision.** Use the platform's own backup and transfer, Auto Backup, instead of a custom export and import.
- **Why this channel.**
  - It needs no input on the TV.
  - It restores with the user's Google account when they set up a new or reset device.
  - On Android 12 and later it covers both cloud backup and device-to-device transfer through `dataExtractionRules` ([Auto Backup](https://developer.android.com/identity/data/autobackup), [Android 12 backup changes](https://developer.android.com/about/versions/12/behavior-changes-12#backup-restore)).
- **Security finding (pre-existing, fix first).** The pinned manifest (`cobalt/shell/android/shell_apk/AndroidManifest.xml.jinja2` at `a71a19c`) sets no backup attributes, and `android:allowBackup` defaults to true ([`<application>`](https://developer.android.com/guide/topics/manifest/application-element)).
  - Auto Backup can therefore include the whole app data directory, including the browser profile with cookies and the YouTube session (**hypothesis** on the exact files; confirm with `adb shell bmgr`).
  - Google recommends setting backup rules explicitly ([backup security recommendations](https://developer.android.com/privacy-and-security/risks/backup-best-practices)).
- **Design.**
  1. **Manifest, in patch 0002 with the product identity.**
     - Set `android:allowBackup="true"`.
     - Add `android:dataExtractionRules` (Android 12 and later; the target SDK is 36). Its `cloud-backup` (with `disableIfNoEncryptionCapabilities="true"`) and `device-transfer` sections each include only `sharedpref/vireoflux_settings.xml`.
     - Add `android:fullBackupContent` with the same single include, for Android 11 and earlier.
     - Because only that file is included, the browser profile, cookies, tokens, caches and rule-channel files are excluded by construction.
  2. **Native settings copy, in patch 0004.**
     - A bridge method `storeSettingsSnapshot(String)` keeps the bundle's settings JSON in that SharedPreferences file. It accepts a JSON object of at most 64 KiB.
     - Every successful FluxVault write calls it.
     - `settings.read` returns the snapshot.
  3. **Bundle.** `createSettingsStorage` seeds the Web Storage settings from the native snapshot only when Web Storage has none, which is the restored-device case. The existing migration validates it.
- **Latest platform options checked (2026-12-05).**
  - `dataExtractionRules` is the newest backup configuration. Its latest addition, `<cross-platform-transfer>` (Android 16 QPR2, API 36.1), supports only iOS, so it does not apply.
  - Block Store (Google Play services) lists phone, tablet, Android Go and ChromeOS as supported devices, not TV ([Play services setup](https://developers.google.com/android/guides/setup), [Block Store](https://developer.android.com/identity/block-store)), so it is not used.
  - Restore Credentials does not restore across device categories, for example from a phone to Android TV ([Restore Credentials](https://developer.android.com/identity/sign-in/restore-credentials)).
  - The manifest uses the pinned engine's target SDK 36. It is not raised separately from the coupled upstream pin ([ADR 0001](adr/0001-runtime-selection.md)).
  - Tests use the Jetpack [Test Backup](https://developer.android.com/jetpack/androidx/releases/test-backup) library and the Android Studio backup and restore test, both driven by the same rule files.
- **Rejected.**
  - **Storage picker files (`ACTION_OPEN_DOCUMENT`).** File browsing in DocumentsUI is disabled from Android 12 ([AOSP DocumentsUI](https://source.android.com/docs/core/ota/modular-system/documentsui)), and TVs often ship no usable picker.
  - **Phone pairing.** It needs a new authenticated local protocol.
  - **QR export.** It has no import path.
- **Evidence first, on the device.**
  - `adb shell bmgr backupnow com.reiniertutoriales.vireofluxtv`, then uninstall, reinstall and `bmgr restore`, to confirm the TV has an active backup transport and that a sideloaded install restores (**hypothesis**).
  - The Android Studio [backup and restore test](https://developer.android.com/studio/preview/backup-restore-testing) in device-to-device mode.
  - Confirm with `bmgr` that the backup set holds only `vireoflux_settings.xml`.
- **Build impact.** Engine patches 0002 and 0004, so one engine build. The manifest fix also closes the data exposure.

### Installed version for FluxUpdate
The runtime never received the installed version, so FluxUpdate compared releases with a fixed placeholder. Since 2026-12-05 it offers no release while the version is unknown ([VALIDATION](VALIDATION.md#community-data-contracts)).
- **Native.** Add `appVersion` (the package `versionName`) to the capabilities JSON that `CobaltActivity.queryHardwareCapabilitiesJson()` builds in patch 0004.
- **Bundle.** Validate it as a semantic version in `NativeCapabilities` and pass it to FluxUpdate. Add an Updates row that shows the installed version and checks now.

### VireoFlux entry in the TV client's settings page
On remotes without a Menu or Settings key, the panel opens only from the in-player menu. An entry in the client's own settings list would make it reachable from every screen.
- **Evidence first.** Capture on a device, signed in and signed out, how the settings page is built: response renderer or commands.
- **Design.** If the list arrives as data, add one entry that dispatches the existing `flux.ui.toggleSettings` action through the command hook. Do not patch `JSON.parse`. If the entry needs response insertion, extend ADR 0005 with a reviewed insertion rule instead of using page scripts.

### Cobalt 27.lts.22 and Android build tools
The daily freshness run of 2026-12-05 reports these candidates:

| Component | Pinned | Candidate |
|---|---|---|
| Cobalt | 27.lts.21 | 27.lts.22 |
| Build Tools | 36.0.0 | 37.0.0 |
| NDK | r28 | 30.0.16248370 |

Before adopting them:
1. Verify the release notes and the dereferenced tag commit.
2. Rebase and apply the patch series.
3. Take Build Tools and NDK only as Cobalt's DEPS pins them.
4. Run one engine build.

### Native screen brightness (dropped from FluxDim)
FluxDim uses a black layer in the page. Native window brightness would need an engine patch and gives no measured benefit, so it is not planned. Reconsider only if the device check shows that the layer cannot cover the video.

## 3. Sequencing
1. Close the open gates (section 1) on delivered work.
2. Run one device capture session that collects the evidence for FluxGuide, FluxActions, FluxCodec and the FluxShield rule paths.
3. Make the bundle-only and rule changes (FluxGuide hiding, missing FluxActions entries) in one PR.
4. Make the native changes in one PR, with a single engine build:
   - the Cobalt 27.lts.22 migration, if its release notes and patch series check pass;
   - the backup rules manifest fix, first among features, because it closes the data exposure;
   - the installed version for FluxUpdate;
   - FluxVault settings carried by Android backup;
   - FluxCodec;
   - the `guide.hide-*` allow-list pattern;
   - the settings-page entry, if the capture shows a data path.

Each step follows the workflow in [AGENTS.md](../AGENTS.md): one coherent PR, local checks, one engine dispatch per native batch, and evidence recorded in VALIDATION.
