# Pending work and implementation plan

Status: plan; items marked implemented are host-verified only. Updated 2026-12-09. Platform choices follow the current official Android documentation linked in each section. Statements marked **hypothesis** need device evidence before implementation starts. Scope stays under [FEATURES.md](FEATURES.md). Evidence goes to [VALIDATION.md](VALIDATION.md) and progress to [ROADMAP.md](ROADMAP.md).

## 1. Open gates on delivered work

| Item | State | Next action | Owner |
|---|---|---|---|
| Device candidate on `b5a5021` (Cobalt 27.lts.22, patches 0001 to 0006, PRs up to #123) | `android-arm` `devel` full APK succeeded in one segment, [run 47869699103](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47869699103) (2026-12-07, 70 min, sccache 99.51%): APK SHA-256 `6c6b318e39e2f643369e8f41db78ffe772edde12b0d3f1fc340c48632953ae88`, 122,939,870 bytes, versionName `0.1.0`, versionCode `100`; verifier passed (ABI armeabi-v7a, content filter module) | Install on the target TV and run the device gates below; build `android-arm64` only when a 64-bit target TV is tested | Owner |
| Next device candidate (`main` after `9ad0054`, patches 0001 to 0007) | Not built: the C++ and Java changes since `b5a5021` (request proxy hold limits and reads, player request mark, rule storage migration, display mode capability) are host-verified only; engine runs on `1d0fe27` were cancelled | Build `content-engine-tests` and `full-apk` from `main` once no PR is pending, then repeat the device gates on that APK | Maintainer |
| Signed rule channel activation | Active (2026-12-06): owner anchor in `main` (`bbc4225`), `fluxshield-rules` environment with required owner review limited to `main`, first signed release [run 47676023648](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47676023648), generation `1796576183`, verified against the anchor and byte-identical to `default-rules.txt` | Device check that the TV downloads and activates the generation | Maintainer |
| Backup exposure | Fixed in patch 0006 and built into the APK above: backup includes only `vireoflux_backup.xml` | Verify with `adb shell bmgr` on the device | Maintainer |
| Release signing for 0.1.0 | Blocker (found 2026-12-09): `tooling/build-cobalt.sh` sets no `android_keystore_*` GN args, so every APK is signed with the Chromium default `//build/android/chromium-debug.keystore` (public, password `chromium`; `build/config/android/config.gni` at `5b112bd`). Any APK signed with that public key installs as an update over VireoFlux TV and inherits its data, including the signed-in session. Changing the key later forces users to uninstall | Signing pipeline ready (2026-12-09): `release-apk` workflow, `tooling/sign-release-apk.sh`, and certificate and alignment checks in `tooling/verify-cobalt-apk.py` (docs/BUILD.md, "Release signing and publication"). Release key created 2026-12-09: RSA 4096, PKCS12, alias `vireoflux`, valid to 2126. Its certificate SHA-256 is committed in `engine/cobalt/release-certificate.sha256`. The keystore was handed to the owner for backup and is not in the repository. Remaining owner step ([app signing](https://developer.android.com/studio/publish/app-signing)): create the `release-apk` environment with owner review and its four secrets. The GitHub API for environments and secrets is not reachable from the maintainer session. No release before this | Owner, then maintainer |
| Release 0.1.2 | Supersedes the `v0.1.0` and `v0.1.1` drafts: 0.1.2 reads rules and mirrored release metadata from the `rules-channel` branch (ADR 0004, ADR 0007), fixes end-to-end `FluxUpdate` checks, and automates direct `--latest` publication plus cleanup of obsolete drafts and the legacy `fluxshield-rules` pre-release | After merge to `main`: approve the `fluxshield-rules` run (publishes signed rules to `rules-channel`), dispatch `gold` `full-apk` on `main`, and run `release-apk` (`publish: true`), which publishes `v0.1.2` as Latest, mirrors `latest-release.json` to `rules-channel`, removes leftover drafts, and retires `fluxshield-rules`; then install 0.1.2 on the TVs (checks 3A, 3B, 3C, rule activation, and `FluxUpdate → Buscar actualizaciones`) | Owner, then maintainer |
| Device validation | First device audit (2026-12-09, `gold` APK, Android 14): onn 4K (`1920x1080 @ 60 Hz`) and onn 4K Pro (`3840x2160 @ 60 Hz` HDR). Passed: FluxShield on/off, Shorts hiding, D-pad focus, HOME and resume, low memory, no FATAL or ANR. Failed: 24 fps switch, TalkBack in FluxUI (fixed on `maintenance/vireoflux-tv`, see VALIDATION "Device audit on onn 4K and onn 4K Pro") | On the APK of `f2c2b18`: check the one-time notice with the TV setting at its default (`null`), the 24 Hz switch with a video of at least 10 minutes and the TV setting at Always (`match_content_frame_rate` = 2), and FluxUI speech with TalkBack on and off | Owner with maintainer |

Device gates, in this order:
1. Install the APK and confirm playback, D-pad, suspend and resume.
2. FluxShield:
   - Capture `player`, `next`, `browse`, `search`, `guide` and `reel` responses through a devel build's network log. Confirm every `!vf-prune` path in [default-rules.txt](../engine/content-filter/lists/default-rules.txt) and fix mismatches with a rule release, not an APK.
   - In the same capture, confirm the `tvMastheadRenderer` path of the masthead rule added on 2026-12-08, and check whether any tile carries an AD or SPONSORED badge outside an ad slot; see [FluxShield TV coverage](evidence/2026-12-08-fluxshield-tv-coverage.md#2-signals-found-in-the-live-tv-client-code).
   - Check that each option hides only its target.
   - Black video: play the same video with FluxShield off, on, and on with "Fast-forward video ads"; if plain "on" alone stays black, capture the first-frame timeline before attributing the cause or changing the default ([evidence](evidence/2026-12-08-fluxshield-tv-coverage.md#3b-black-video-with-fluxshield-on-the-players-preroll-check)).
   - Streaming wait cap: in the same runs, confirm in a devel network log that small `videoplayback?sabr=1` responses are `application/vnd.yt-ump` with a declared length, that waits above 500 ms arrive at the player as 500 ms, and that video starts within about a second. The cap is a maximum: shorter waits the server sends are kept, so it gives no minimum spacing between requests. Record the request rate and check that it shows no tight loop.
   - Player request mark: in a devel network log, confirm that the `youtubei/v1/player` request carries `"isInlinePlaybackNoAd":true` with FluxShield on and not with "Fast-forward video ads"; that videos start without a black screen; and that watch history and resume points still update.
   - Reduce motion: with the option on, browse every client page and play a video; confirm that no client screen stalls, because the option also stops the client's own transitions and animations.
   - Accessibility: with TalkBack on, check that steppers announce their value (for example "Caption size, 125%" and "Preferred quality, 2160p").
   - Stitched ad fallback: during an ad that cannot be removed, check that the video is muted and fast-forwarded (rate actually kept by Cobalt), and that mute and speed return to the user's values right after it.
   - Confirm activation at document start.
3. Player tools:
   - Video changes: in a devel log, check whether the TV client changes the route before or after loading the next video into the same element, and whether its player answers `getVideoData().video_id`; without it, the next video is still bound early and corrects itself on its metadata. Also confirm that a video that fails to load shows as an error in VireoFlux, and that seek keys do nothing on the home screen.
   - Pause while switching: with Match frame rate on, Seamless switches only off and a 1 s pause, play 24 and 60 fps videos; confirm that the video waits while the screen changes mode and resumes once, both when the switch happens before the video starts and during playback; that the player shows no error when its start is held; that a resume with the remote is respected; and record how long the TV takes to switch so the default steps can be checked.
   - Whether the TV client already handles number keys.
   - Whether the dim and black layers cover video drawn on a separate surface.
   - QR scanning from viewing distance.
   - Auto quality bound (patch 0007): with Auto on a 1080p output, check that playback stays at or below 1080p; change the output resolution in system settings, return to the app, and check that the bound follows the new mode.
   - Rule storage: after the first signed rule update on a device that ran an earlier build, check that only `rules-snapshot.v1` remains in the app's `vireoflux-rules` folder.
   - Settings restore and reset after an app restart.
   - FluxUI and brand (2026-12-09): on every page longer than the panel (FluxShield, FluxSkip), hold Down to the last row and back up, and check that the focused row always stays inside the panel. Check the launcher icon in the apps row and the banner on the home screen, and that neither shows Cobalt artwork.
   - FluxVideo and system typeface (2026-12-09): the panel text renders in the system Roboto; on FluxVideo set a fixed quality and a codec, restart the app, and check both are kept and Auto still follows the TV's display mode.
   - FluxSupport (2026-12-09): scan the donation and repository QR codes with a phone camera from the sofa; both open the exact link.

## 2. Features: implemented host-only and not implemented

### FluxCodec: codec preference (AV1, VP9, AVC)
- **Implemented 2026-12-06, host-verified only** (patch 0006, [ADR 0007](adr/0007-native-services.md)).
  - `capabilities.query` lists the hardware video decoders from `MediaCodecList`. FluxUI offers Auto plus those codecs on the FluxVideo page; the row stays visible with Auto alone when native reports none. Native receives the stored choice only when this TV decodes it in hardware, otherwise Auto, so a choice restored from another TV cannot force a software decoder.
  - The bridge method `setVideoCodecPreference` accepts only `auto`, `av1`, `vp9` or `avc` (BridgeGuard and Java) and stores it in SharedPreferences.
  - `MediaIsVideoSupported` reads the preference over JNI. It reports another selectable codec as unsupported only when the preferred codec has a decoder for the same stream requirements (secure, HDR, tunnel, size, bitrate, frame rate).
- **Rejected.** Overriding `MediaSource.isTypeSupported` in the page, and pruning formats from the player response.
- **Device gates.** Changing the preference changes the selected format; Auto and fallback never leave a video without a playable format; resolutions offered only in another codec are not lost.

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
- **Implemented 2026-12-06, host-verified only** (patch 0006, [ADR 0007](adr/0007-native-services.md)). Platform Auto Backup and device transfer, not a custom export ([Auto Backup](https://developer.android.com/identity/data/autobackup)).
  - Manifest: `allowBackup="true"`, `fullBackupContent` and `dataExtractionRules`. Cloud backup (with `disableIfNoEncryptionCapabilities="true"`) and device transfer each include only `sharedpref/vireoflux_backup.xml`. The browser profile, cookies, caches, rule-channel files and `vireoflux_settings.xml` (which holds the rule-channel generation) are excluded by construction. This closes the pre-existing exposure of the default `allowBackup`.
  - Bridge: `storeSettingsSnapshot` keeps a JSON object of at most 64 KiB; `readSettingsSnapshot` returns it.
  - Bundle: every settings write is mirrored; on read, the native snapshot seeds settings only when Web Storage has none. The existing migration validates it.
- **Rejected.** Storage picker files, phone pairing, QR export; Block Store and Restore Credentials do not cover TV.
- **Device gates.** `adb shell bmgr backupnow com.reiniertutoriales.vireofluxtv`, uninstall, reinstall and restore; confirm the backup set holds only `vireoflux_backup.xml`.

### Installed version for FluxUpdate
- **Implemented 2026-12-06, host-verified only.** `build-cobalt.sh` sets `android_override_version_name` and `android_override_version_code` from `package.json` (versionCode = major × 10000 + minor × 100 + patch). Capabilities carry `appVersion`; the bundle accepts only `x.y.z`. The Updates panel has a "Check now" row, and one automatic check runs 60 s after start when enabled.
- **Release fetch.** The TV page CSP blocks `api.github.com`, so release, segment, branding and thumbnail requests go through the native community fetch (patch 0006): fixed HTTPS endpoints, GET only, no redirects, bounded size and concurrency, results delivered as a page event.

### VireoFlux TV section in Settings for remotes without a Menu key
- **Implemented 2026-12-07, host and live-client verified.** The Settings page comes from the `account/get_setting` response. The native engine adds a fixed category as its first item, with one "VireoFlux TV settings" action in the system language (Spanish or English), an icon, a summary and an "Open settings" button; OK on it opens the panel. See [ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md).
- **Device gates.** The entry appears signed in and signed out, with FluxShield on and off, in the system language; the icon loads; OK opens the panel and Back returns focus to the entry.

### Cobalt 27.lts.22 and Android build tools
- **Adopted 2026-12-06.** Tag `27.lts.22` dereferences to `5b112bd0155049c22771f98910d8c207dc94cd18` (build 1041506, Evergreen 7.22.2). It descends from `27.lts.21` with 23 cherry-picks and no DEPS change. Patches 0001 to 0006 apply. The engine build is pending.
- **Not adopted.** Build Tools 37.0.0 and NDK 30.0.16248370: Cobalt's DEPS does not pin them, and they are taken only as the engine pins them. Blocker recorded; recheck at the next Cobalt release.

### Rust lock: serde 1.0.230 (2026-12-09)
- **Adopted.** `serde`, `serde_core` and `serde_derive` 1.0.229 → 1.0.230 (crates.io, published 2026-12-08, not yanked), pulled in by `adblock` 0.13.6. The source diff removes configuration paths for old compilers and raises the minimum Rust to 1.71; the project uses 1.100.1. Only `Cargo.lock` changes.
- **Checks.** `cargo test --locked` (58 passed), `cargo clippy --all-targets -D warnings`, `cargo fmt --check`, and a release build for `aarch64-linux-android`. The `armv7-linux-androideabi` target is not installed here; the CI native job and the next engine build cover it.

### Native screen brightness (dropped from FluxDim)
FluxDim uses a black layer in the page. Native window brightness would need an engine patch and gives no measured benefit, so it is not planned. Reconsider only if the device check shows that the layer cannot cover the video.

## 2b. Candidate improvements (research 2026-12-07)

Ideas reviewed against the current TV client and player script (`tv-player-es6`, player 05692067). Candidates are not approved scope until the owner accepts them under [FEATURES.md](FEATURES.md). Statements marked **hypothesis** need device evidence first.

**Recommended**

1. **Prefer original audio.** Implemented 2026-12-07, host-verified only.
   - `core/runtime/player-api.ts` calls the player's own `getAudioTrack`, `getAvailableAudioTracks` and `setAudioTrack` after validating each function and track object.
   - When the current track reports `getIsAutoDubbed()`, it selects the single track that reports `getIsDefault()` and is not dubbed. It acts once per playback session, so a track the user then picks is kept.
   - FluxSpeed row "Original audio", default on.
   - Device gate: confirm that the player element exposes these methods on TV and that the switch is audible without a playback restart.
2. **Playback info.** Implemented 2026-12-07, host-verified only.
   - The player already has its own information panel (`showVideoInfo`, `hideVideoInfo`, `isVideoInfoVisible`, `getStatsForNerds`) with codec, resolution, dropped frames and buffer health.
   - A FluxSpeed action row toggles that panel instead of adding a second diagnostics engine. It is the quickest way to confirm FluxCodec on a device.
3. **Hide a channel everywhere.** Implemented 2026-12-07, host-verified only.
   - FluxShield actions "Hide this channel" (toggles the current video's channel) and "Show hidden channels" (clears the list). Ids are stored locally, at most 200, and export with the settings.
   - Native response pruning drops video tiles whose channel entry names a hidden channel, through the list-valued option `channel.hidden` (ADR 0005 extension). No page scripts.
   - Applies while FluxShield is on, to lists loaded after the change.
   - Build impact: native (Rust rule grammar and patch 0004 sanitizer); one engine build.
   - Device gates: tiles of a hidden channel disappear from home, search and suggestions after reload; other tiles and playback are unchanged; tile shapes other than `tileRenderer` (if the client serves any) are not covered yet.
   - Keyword blocking is not planned: text entry with a D-pad is impractical.
4. **Signed release provenance.**
   - Publish `SHA256SUMS.txt` and a build provenance attestation (`actions/attest-build-provenance`) for each APK release.
   - FluxUpdate already requires the SHA-256 digest; the attestation lets users verify which workflow run built the file.
5. **Segment markers without skipping.**
   - Add a FluxSkip per-category mode "mark only": show segments on the progress bar in their category colour and do not skip.
   - Device gate: that drawing over the TV progress bar keeps D-pad focus and layout intact (**hypothesis**).

**Evaluate with device evidence**

- **More FluxShield hide options:**
  - Scope: live streams, premieres and members-only videos in feeds.
  - Prerequisite: a capture that shows the renderer fields marking each one.
  - Then: one prune rule per option, each with its own toggle.
- **FluxShield ad badge tiles** ([evidence 2026-12-08](evidence/2026-12-08-fluxshield-tv-coverage.md)):
  - The Home masthead rule is implemented and host-verified (2026-12-08).
  - In the current client, AD badges appear only inside the masthead and ad slots, and both are pruned. A separate badge rule needs a capture that shows an AD badge on a normal tile.
  - Not planned: rules for `adsControlFlowOpportunityReceivedCommand` (telemetry only) or `adBreakHeartbeatParams` (kept by public lists; removing it risks playback start).
- **Fill the screen for wide films:**
  - Scope: crop letterbox bars on 21:9 content.
  - Uncertainty: Cobalt may draw video on a separate surface that page CSS cannot transform (**hypothesis**).
- **Hold OK for 2× speed in the player:**
  - Risk: it may conflict with the TV client's own long-press handling.

**Not adopted, with reason**

- **"Most replayed" graph:** the TV player script has no such data.
- **Playing streams directly instead of the official client:** it bypasses the client's own controls, contradicts ADR 0001 and requires executing stream signature code.
- **Public dislike-count estimates:**
  - They come from a third-party service whose data terms are not reviewed.
  - Reconsider only on owner request, after review, default off as with the other community providers.
- **Not needed on TV:**
  - The client already provides audio-only playback, downloads and screenshots.
  - Frame stepping is not useful with a D-pad.
- **Local subscriptions without an account, and imports from other apps:** these expand product scope and need account-independent feed building.
- **Peer-to-peer delivery, federation and server-side plugins:** these do not apply to a client of one service, and remote executable modules are forbidden.

## 3. Sequencing
1. Close the open gates (section 1) on delivered work.
2. Run one device capture session that collects the evidence for FluxCodec, the signed-in guide and long-press menu, and the FluxShield rule paths.
3. FluxGuide hiding, per-channel actions and the FluxConnect removal are implemented (2026-12-06). They need one engine build for the guide option names in patch 0004.
4. The native batch is implemented in one PR (2026-12-06, host-verified): Cobalt 27.lts.22, backup rules, installed version, FluxVault backup, FluxCodec and the native community fetch. It needs one engine build, preferably after the rule signing key exists. The settings-page entry waits for the capture.

Each step follows the workflow in [AGENTS.md](../AGENTS.md): one coherent PR, local checks, one engine dispatch per native batch, and evidence recorded in VALIDATION.
