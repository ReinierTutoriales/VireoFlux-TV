# ADR 0007 — Native services: community fetch, codec preference, backup and installed version

Status: accepted. Host-verified 2026-12-06; engine build and device validation pending.

## Context
- The TV page Content Security Policy blocks `connect-src` to `sponsor.ajay.app` and `api.github.com`, and `img-src` to `dearrow-thumb.ajay.app`. FluxSkip, ClearView and FluxUpdate therefore cannot reach their providers from page scripts. Weakening the CSP is not allowed ([ADR 0002](0002-cobalt-androidtv-integration-and-security.md)).
- The TV client chooses video formats from what the engine reports as supported. A page-level override of `MediaSource.isTypeSupported` would be a global monkey-patch that page scripts can bypass.
- The pinned manifest left `android:allowBackup` at its default (true) with no rules, so Auto Backup could include the browser profile.
- The engine reported a non-semantic default `versionName`, so FluxUpdate could not compare releases.

## Decision
Patch `0006-vireoplay-native-services.patch`, applied after 0001 to 0005 on Cobalt `27.lts.30`.
- **Community fetch.** The bridge method `requestCommunityData(token, url, etag)` starts an asynchronous GET on a two-thread daemon executor and returns at once.
  - Allowed URLs only: `https://sponsor.ajay.app/api/skipSegments/<hex prefix>` and `/api/branding/<hex prefix>` (4 to 32 lower-case hex characters), `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?…`, `https://api.github.com/repos/ReinierTutoriales/VireoPlayTV/releases/latest`, and `https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/latest-release.json` (rate-limit-free fallback mirrored by `release-apk.yml`). No userinfo, port, fragment, redirect or cache; outgoing requests set `User-Agent: VireoPlayTV` (plus `Accept: application/vnd.github+json` on `api.github.com`).
  - Bounds: URL 2048 characters, 8 requests in flight, JSON 512 KiB, image 768 KiB, connect 10 s, read 15 s.
  - The result is dispatched on the UI thread as the `vireoplay:community-data` event, only to the observed web contents on an authorized primary page where the VireoPlayTV bundle is active (either injected at document start on the active shell or after load). Images become `data:` URLs of WebP, JPEG or PNG. Tokens carry a per-document random prefix.
  - Page scripts can also call the bridge, but only for these fixed read-only endpoints; the response reaches the page, as a page fetch would.
- **Audio preference.** The guarded setter accepts channels (auto, stereo, 5.1), codec (auto, opus, aac, ac3, eac3) and bitrate (auto, highest, lowest). The old channels-only string remains readable. The three selections travel as one atomic snapshot. Java restores the preference at startup. In patch 0001 the existing bounded clear player response pass handles both choices independently of blocking. All Auto leaves audio intact. Manual audio targets 44.1 or 48 kHz AAC-LC, 48 kHz Opus stereo and AC-3 or E-AC-3 six-channel variants. Replacement requires the same track descriptor with a valid ID or an entirely untagged set, a usable delivery path and a positive Starboard MIME probe with channels and bitrate. Live, encrypted, unknown and unmatched cases retain normal selection. A route change after selection may require reopening the title. Remove this logic if the player exposes a supported channel selector.
- **Codec preference.** The activity restores and publishes the user setting via the browser JNI interface. FluxVideo offers Auto and available VP9 and AVC hardware decoders from [MediaCodecList](https://developer.android.com/reference/android/media/MediaCodecList). Legacy AV1 acts as Auto. Patch 0001 applies manual choices independently of ad filtering. Only a matching rendition in this response with a positive native support probe can displace an earlier codec. This supersedes the global capability gate, which could hide a title's sole format. [Policy and checks](../VALIDATION.md#codec-preference-by-player-order-2026-12-13). An optional `:hdr` suffix, sent only when an HDR entry of the FluxVideo quality list is chosen on an HDR display, at any level ([quality ladder](../VALIDATION.md#fluxvideo-full-quality-ladder-and-hdr-at-any-quality-2026-12-19), [option lists](../VALIDATION.md#fluxvideo-and-fluxaudio-option-lists-2026-12-19)), also drops SDR video where an HDR format of the same height and rate passes the probe with its transfer ([2160p HDR](../VALIDATION.md#fluxvideo-2160p-hdr-on-screen-playback-info-and-menu-order-2026-12-19)).
- **Backup.** `allowBackup="true"` with `fullBackupContent` and `dataExtractionRules` that include only `sharedpref/vireoplay_backup.xml`. Cloud backup requires encryption capability. `storeSettingsSnapshot` keeps a JSON object of at most 64 KiB in that file; the bundle mirrors the settings once they have been unchanged for one second, or at once when the page is hidden or unloaded (2026-12-14: the call is synchronous on the page's main thread, so a held remote key on a stepper no longer makes one call per step), and seeds from it only when Web Storage is empty. `vireoplay_settings.xml` stays out, because restoring the rule-channel generation would block rule updates.
- **User-confirmed APK updates.** A manual check can open a native consent dialog. The bridge takes no URL, digest, or APK input, and background checks still notify only. Native reads the official stable release metadata, matches the installed APK ABI, bounds the download and checks its published SHA-256, package name, newer version and official release certificate. It stages the verified APK through [Android PackageInstaller](https://developer.android.com/reference/android/content/pm/PackageInstaller.Session) with user action required. Android controls permission to install from this source and presents final confirmation. An APK without this capability still uses its GitHub notification.
- **Interrupted installation.** When the user requests a download, before the first preparation in a process, inspect under the download lock [own sessions](https://developer.android.com/reference/android/content/pm/PackageInstaller#getMySessions()) on Android 8+ ([isSealed](https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionInfo#isSealed()) since API 26). Discard only inactive, unsealed sessions targeting this package, excluding committed sessions on API 29+. Older systems retain platform cleanup. Never resume installation without user action.
- **Certificate changes.** The updater pins the current signer. A rotated signer can be rejected even when Android accepts its lineage. Plan a trusted transition before rotating the certificate.
- **Installed version.** `build-cobalt.sh` sets the version GN args from `package.json`; capabilities report `appVersion`.

## Consequences
- One engine build covers the batch. Provider traffic remains off by default; SponsorBlock and DeArrow data are CC BY-NC-SA 4.0 ([THIRD_PARTY_NOTICES](../../THIRD_PARTY_NOTICES.md)).
- The player can still choose a different codec. Confirm SABR delivery and actual decoding on hardware. Capability results alone do not establish playback.
- Tests: `tooling/test-codec-preference.py`, `tooling/test-native-java-logic.py`, `tests/regression/native-services.test.ts`, `tooling/test-cobalt-node-scope.sh`.
- Patch 0007 (display mode capability) reports the current output mode. The bundle bounds Auto quality to it with the player's own quality range, so codec support stays as the decoder reports it and manual choices are untouched ([evidence](../VALIDATION.md#auto-quality-bounded-by-the-display-mode-patch-0007)).

## Removal condition
Remove the community fetch if the engine page policy allows these providers directly; remove the codec hint if the TV client offers a codec preference; remove the backup rules if upstream ships equivalent restrictive rules.

### Decoder frame-rate estimation (patch 0010)

Only the video factory installs the estimator before registration and configuration. Audio keeps the existing null path so video operating-rate hints cannot derive from audio buffers. The output estimator counts the first timestamp and strictly advancing samples thereafter. Tunnel input sorting, refresh hints, codec selection and stored settings remain unchanged. Retire both parts when the pinned Android implementation includes equivalent changes to [#14460](https://github.com/youtube/cobalt/pull/14460) and [#14601](https://github.com/youtube/cobalt/pull/14601). See the [host regression and device follow-up](../VALIDATION.md#maintenance-audit-2026-12-17).

## Playback output snapshot

Patch 0011 adds an argument-free, read-only `getPlaybackOutputJson()` under the existing authorization check. On explicit request, report numeric dimensions and transfer from the last format of a single video decoder and encoding, channels, sample rate and route type from a single playing AudioTrack. Query the route outside the registry lock. Keep weak references and expose no names, device IDs or content identifiers. Missing or ambiguous output stays unknown.

The transfer describes the decoder before possible tone mapping. AudioTrack describes the app track before downstream processing. Neither proves what the final sink renders. Remove the patch when equivalent session metadata is available from Cobalt.

### TV focus and transport controls (patches 0012 and 0013)

For focus requests with preventScroll, use the Blink guard from Cobalt [#14610](https://github.com/youtube/cobalt/pull/14610) and [#14763](https://github.com/youtube/cobalt/pull/14763). Keep selection layout for editable targets and scrolling when required. The upstream feature switch permits comparison on a test build.

For a temporary loss of web player control, retain the existing Android MediaSession for up to three seconds, the default in Cobalt [#14711](https://github.com/youtube/cobalt/pull/14711). The LTS adaptation uses the existing main handler without a new JNI parameter. Repeated updates cannot extend the deadline. Regaining control cancels release. Activity stop releases immediately and changing web contents clears a pending release. This does not start playback or change audio focus policy. Remove each patch when its equivalent ships on the pinned line.

### Engine fixes and Cobalt features (patches 0002, 0014 and 0015)

Patch 0014 takes the V8 fix from Cobalt [#14404](https://github.com/youtube/cobalt/pull/14404) without changes. Patch 0015 takes the statistics change from Cobalt [#13807](https://github.com/youtube/cobalt/pull/13807) without changes. It replaces the previous counters in the Starboard player bridge and does not touch decoding, DRM or audio.

Patch 0002 turns on two features through the existing `cobalt.ENABLE_FEATURES` entry, the values upstream main now uses. `CobaltAnimationTileLookahead` ([#14762](https://github.com/youtube/cobalt/pull/14762)) rasterizes tiles ahead of a moving shelf. `CobaltSkipSyncGpuChannelWhenHidden` ([#14518](https://github.com/youtube/cobalt/pull/14518)) stops the hidden renderer from waiting for a GPU channel. No compositor or GPU source is patched. Remove each name when the pinned release enables it by default, and each patch when its fix ships on the pinned line. Evidence and pending checks are in [VALIDATION](../VALIDATION.md#engine-fixes-and-features-2026-12-24).

### Startup, network and graphics memory (patches 0002 and 0017 to 0020)

Patch 0017 raises one default, the GPU tile memory of 32-bit builds. Patches 0018 to 0020 take Cobalt [#14430](https://github.com/youtube/cobalt/pull/14430), [#14701](https://github.com/youtube/cobalt/pull/14701) and [#13797](https://github.com/youtube/cobalt/pull/13797). Patch 0002 also turns on `CobaltStartupPreconnect`, `CobaltFlushHttpServerPropertiesOnPause` and the cache feature of patch 0018. It keeps `CobaltSkipTrustedHeaderClient` on, the pinned default, because patch 0029 limits the client hints only on that path. None touches the request filter, DRM, decoding or the bridge. Remove each when the pinned release includes it. The results are upstream's; see [VALIDATION](../VALIDATION.md#engine-startup-network-and-graphics-memory-2026-12-24).

### Picture-in-picture and display mode (patches 0021 and 0022)

Patch 0021 puts the main activity in Android's picture-in-picture mode. The engine's own window was rejected because it only shows video drawn as a texture; forcing that mode for every video would give up the hardware surface, and with it HDR, protected titles and refresh rate matching. The bridge gains one method, `enterPictureInPicture(width, height, token)`, behind the same origin check as the rest. No TV picture-in-picture category is declared.

Patch 0022 sets `preferredDisplayModeId` when the viewer turned on refresh rate matching, allowed switches that blank the screen, and the TV setting is not Never or Always. The mode keeps the current resolution. It is cleared at the end of playback, on a page change, in picture-in-picture and when the app stops. Removal conditions are in `SERIES`.

### Startup watchdog, memory and AAC after a seek (patches 0023 to 0025)

These adapt open Cobalt proposals, not merged upstream on 2026-12-26: [#14891](https://github.com/youtube/cobalt/pull/14891), [#14847](https://github.com/youtube/cobalt/pull/14847) and [#14774](https://github.com/youtube/cobalt/pull/14774). They act only on a failure path: an app left before it loads, a memory segment that cannot be mapped, and a seek before the AAC decoder's first output. Patch 0024 omits the upstream test hooks. None touches the request filter, DRM, video decoding or the bridge. Replace each with the merged version when the pinned release has it.

### Links, picture output and vsync (patches 0030 to 0032)

Patch 0030 keeps the exactly-once delivery of links to listeners and changes only what a new document starts with: a link delivered less than 20 seconds before is given again. Without it, a document that replaces the first one during start-up finds the link already taken. A page reloaded in that time opens the link once more, which is accepted.

Patch 0031 adds `VireoPlayOutputWatch`. The display state and the system's HDMI audio broadcast hide the page through the same path as leaving the app. Losses wait 4 seconds because a refresh rate change cuts HDMI for a moment. Devices that `isNvidiaShield()` names keep the upstream check.

Patch 0032 reads the rate of the display mode instead of the rate Android assigns to the app, and starts the frame average and the vsync sample again when it changes. None touches the request filter, DRM or the bridge.
