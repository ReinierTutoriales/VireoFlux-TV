# ADR 0007 — Native services: community fetch, codec preference, backup and installed version

Status: accepted. Host-verified 2026-12-06; engine build and device validation pending.

## Context
- The TV page Content Security Policy blocks `connect-src` to `sponsor.ajay.app` and `api.github.com`, and `img-src` to `dearrow-thumb.ajay.app`. FluxSkip, ClearView and FluxUpdate therefore cannot reach their providers from page scripts. Weakening the CSP is not allowed ([ADR 0002](0002-cobalt-androidtv-integration-and-security.md)).
- The TV client chooses video formats from what the engine reports as supported. A page-level override of `MediaSource.isTypeSupported` would be a global monkey-patch that page scripts can bypass.
- The pinned manifest left `android:allowBackup` at its default (true) with no rules, so Auto Backup could include the browser profile.
- The engine reported a non-semantic default `versionName`, so FluxUpdate could not compare releases.

## Decision
Patch `0006-vireoflux-native-services.patch`, applied after 0001 to 0005 on Cobalt `27.lts.30`.
- **Community fetch.** The bridge method `requestCommunityData(token, url, etag)` starts an asynchronous GET on a two-thread daemon executor and returns at once.
  - Allowed URLs only: `https://sponsor.ajay.app/api/skipSegments/<hex prefix>` and `/api/branding/<hex prefix>` (4 to 32 lower-case hex characters), `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?…`, `https://api.github.com/repos/ReinierTutoriales/VireoFlux-TV/releases/latest`, and `https://raw.githubusercontent.com/ReinierTutoriales/VireoFlux-TV/rules-channel/latest-release.json` (rate-limit-free fallback mirrored by `release-apk.yml`). No userinfo, port, fragment, redirect or cache; outgoing requests set `User-Agent: VireoFluxTV` (plus `Accept: application/vnd.github+json` on `api.github.com`).
  - Bounds: URL 2048 characters, 8 requests in flight, JSON 512 KiB, image 768 KiB, connect 10 s, read 15 s.
  - The result is dispatched on the UI thread as the `vireoflux:community-data` event, only to the observed web contents on an authorized primary page where the VireoFlux bundle is active (either injected at document start on the active shell or after load). Images become `data:` URLs of WebP, JPEG or PNG. Tokens carry a per-document random prefix.
  - Page scripts can also call the bridge, but only for these fixed read-only endpoints; the response reaches the page, as a page fetch would.
- **Codec preference.** The activity restores and publishes the user setting via the browser JNI interface. FluxVideo offers Auto and available VP9 and AVC hardware decoders from [MediaCodecList](https://developer.android.com/reference/android/media/MediaCodecList). Legacy AV1 acts as Auto. Patch 0001 applies manual choices independently of ad filtering. Only a matching rendition in this response with a positive native support probe can displace an earlier codec. This supersedes the global capability gate, which could hide a title's sole format. [Policy and checks](../VALIDATION.md#codec-preference-by-player-order-2026-12-13).
- **Backup.** `allowBackup="true"` with `fullBackupContent` and `dataExtractionRules` that include only `sharedpref/vireoflux_backup.xml`. Cloud backup requires encryption capability. `storeSettingsSnapshot` keeps a JSON object of at most 64 KiB in that file; the bundle mirrors the settings once they have been unchanged for one second, or at once when the page is hidden or unloaded (2026-12-14: the call is synchronous on the page's main thread, so a held remote key on a stepper no longer makes one call per step), and seeds from it only when Web Storage is empty. `vireoflux_settings.xml` stays out, because restoring the rule-channel generation would block rule updates.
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
