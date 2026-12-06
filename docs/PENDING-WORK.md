# Pending work and implementation plan

Status: plan; items marked implemented are host-verified only. Updated 2026-12-06. Platform choices follow the current official Android documentation linked in each section. Statements marked **hypothesis** need device evidence before implementation starts. Scope stays under [FEATURES.md](FEATURES.md). Evidence goes to [VALIDATION.md](VALIDATION.md) and progress to [ROADMAP.md](ROADMAP.md).

## 1. Open gates on delivered work

| Item | State | Next action | Owner |
|---|---|---|---|
| Engine build of #94 (patches 0001 and 0004) | Dispatched on `6ad2063`: full APK [run 47547709820](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547709820), engine GTests [run 47547746342](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547746342) | Record the result in VALIDATION. On failure, fix the cause in the same PR and dispatch once | Maintainer |
| Merge order | #92, #93, #94 (FluxShield) and #95 (player tools) are open | Review and merge in that order; #95 targets the #94 branch | Owner |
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
- **Implemented 2026-12-06, host-verified only.** See [VALIDATION](VALIDATION.md#fluxguide-and-per-channel-actions).
  - Five `!vf-prune guide element ...` rules match entries by the `browseId` each one opens: Music, Live, Gaming, News and Sports. Each is gated by its own option, `guide.hide-<entry>`.
  - The Shorts entry opens the Shorts player rather than a browse page. It follows the existing Hide Shorts option.
  - The option names were added to `RESPONSE_OPTION_NAMES`, to the exact Java allow-list in patch 0004 and to FluxUI together. The drift test enforces this. The exact list is kept instead of a pattern, so the native bridge still rejects unknown names.
  - Home, Search, Subscriptions, Library and Settings cannot be hidden.
- **Reordering.** Not planned. Prune rules only remove data, and reordering the rendered menu would mean moving focusable nodes the TV client owns, which risks broken D-pad focus.
- **Device gates.**
  - Confirm on the device that the signed-in guide uses the same `browseId` values.
  - Confirm that D-pad focus stays valid with entries removed.

### FluxActions: long-press menu
- **Already present.**
  - "Play next" and "Add to queue", injected by `TvCommandAdapter` (`core/commands/tv-command-adapter.ts`).
  - "Go to channel": the TV client's own long-press menu has it. Signed-out capture, 2026-12-05.
- **Not interested.** Absent from the signed-out menu. It is probably an account feature (**hypothesis**). No VireoFlux entry is added: it would need a feedback request that VireoFlux does not send.
- **Device gate.** Check the signed-in long-press menu on home, search and watch-next tiles.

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
2. Run one device capture session that collects the evidence for FluxCodec, the signed-in guide and long-press menu, and the FluxShield rule paths.
3. FluxGuide hiding, per-channel actions and the FluxConnect removal are implemented (2026-12-06). They need one engine build for the guide option names in patch 0004.
4. Make the native changes in one PR, with a single engine build:
   - the Cobalt 27.lts.22 migration, if its release notes and patch series check pass;
   - the backup rules manifest fix, first among features, because it closes the data exposure;
   - the installed version for FluxUpdate;
   - FluxVault settings carried by Android backup;
   - FluxCodec;
   - the settings-page entry, if the capture shows a data path.

Each step follows the workflow in [AGENTS.md](../AGENTS.md): one coherent PR, local checks, one engine dispatch per native batch, and evidence recorded in VALIDATION.
