# Functional architecture

These are the product requirements and module contracts. [ROADMAP.md](ROADMAP.md) tracks implementation, [VALIDATION.md](VALIDATION.md) records host and Android TV results by build, and [PENDING-WORK.md](PENDING-WORK.md) tracks the remaining release and device checks.

## Owner-approved architecture baseline (2026-12-01)

This section defines sequencing and scope. Use the validation record to determine which contracts have been verified on a specific build.

- Pin the official stable Cobalt release, exact commit, DEPS and coupled toolchain. Upgrade together; never independently replace Chromium. The active release and commit are recorded in [upstream.lock](../engine/cobalt/upstream.lock).
- One production Rust matcher authored under `ReinierTutoriales` for `VireoPlayTV` (`engine/content-filter`); local packaged code, no bundled EasyList/EasyPrivacy lists (individual endpoints are reviewed and written as own rules under ADR 0006), WebView, blocker JNI, second engine or remote executable code. Retain current direct C ABI provisionally; evaluate cxx only against measured safety/build benefits. Contain panics and fail open at the filtering boundary.
- Network filtering first; evaluate narrowly scoped authorized response processing and packaged local scriptlets only after proving feasibility and preserving CSP, DRM, access controls and legitimate playback. No global JSON monkey-patching.
- Independent signed rule data releases: Ed25519 trust anchor packaged in APK, signed manifest covering digest, schema, size and monotonic generation; bounded download/compile, atomic activation, last-known-good fallback, rollback protection and degraded operation. Choose signature implementation after upstream compatibility review.
- SponsorBlock and DeArrow optional, official current API contracts, hash-prefix where documented, bounded cache, cancellation, deduplication, original content fallback and zero traffic when disabled. Verify each provider's code/data licenses, attribution, privacy and terms separately before live enablement. Preserve MPL-2.0 obligations.
- Native Cobalt/Starboard media only; SmartSpeed and automatic refresh rate conditional on supported hooks and physical tests. Shorts hiding is owner-approved (2026-12-05) as a FluxShield user option, off by default ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)). Hiding a channel is a FluxShield user action on the current video's channel; the list starts empty and is stored locally.
- Independent branding and GitHub Releases sideload distribution, signed APK with owner-controlled backed-up keystore outside repository, SHA-256 manifest, ADB/Downloader instructions. Automatic checks notify. Manual checks can offer a native download and Android installation with explicit approval, a verified signer and digest. The update checker can fall back to [release metadata mirrored on the signed-rule branch](adr/0007-native-services.md). APKs are distributed through GitHub Releases.
- Heavy Cobalt builds local or trusted self-hosted runner; hosted CI for lightweight Rust/TS checks, lint and release publication. Verify Oracle ARM64 host toolchain feasibility before selecting host. Preserve current workflows until replacement is validated. Dependabot for Cargo/npm/Docker/Actions; DEPS coordinated manually with upstream release.
- Every feature works both signed out (guest) and signed in, owner-approved 2026-12-07. Filtering acts on response structure, never on account state, and never blocks sign-in, activation, Library, subscriptions or history. Rules and their tests rest on captured responses; a rule verified only on guest responses stays unverified for signed-in use until signed-in captures, with cookies, tokens and account identifiers removed, confirm its path. Acceptance covers both modes ([matrix](VALIDATION.md#signed-out-and-signed-in-matrix)).
- No optimization claim without baseline and reproducible measurements. Record cold start, PSS on 1.5–2 GB devices, dropped frames, matching latency percentiles, fixed authorized filtering corpus and false positives. Device issue template should capture SoC, Android, RAM, codecs, display and results.

### Ordered delivery gates

1. Minimal signed Cobalt APK with migrated Rust network blocker; physical TV playback, D-pad, lifecycle and baseline measurements.
2. Signed rule channel and authorized specialized response-processing feasibility.
3. SmartSkip live integration after provider review.
4. ClearView live integration after provider review.
5. SmartSpeed and refresh rate only with verified hooks.
6. Final UI, update notification, user-confirmed native updates, distribution and measured stabilization.

Do not advance release gates on documentation or portable unit tests alone. Unverified versions, provider licenses, host architecture, response hooks and hardware behavior remain explicit blockers.

## Shared contracts
One player adapter and session owner; typed playback events, cancellation on session replacement, bounded discovery only when necessary. Local settings, versioned modules and bounded request/cache budgets. No global JSON monkey-patching or remote executable modules. Introduce shared infrastructure only when consumers require it. Disabled modules must release their resources and make no provider requests.

## Content Engine
Request and response filtering runs only in the native engine below. The TypeScript runtime has no matcher of its own: it sends response options and applies cosmetic selectors that native returns.

The network and JSON adapter only handles HTTP(S) requests whose explicit Chromium initiator is the TV service origin `https://www.youtube.com`, or whose factory has that origin when an explicit initiator is absent. Opaque and foreign initiators pass through. This is an origin boundary: the origin itself does not identify a document route. The product opens `/tv`, and the bundle separately checks that route. The target surface includes Home, search, player, the TV Music tab, Shorts, live, and the signed-in guide, subscriptions, library and history. Preserve account operations, protected media and legitimate content. The standalone Music website, other apps and unrelated origins stay outside the product scope. Adopt a new rule only for an observed TV response or request and record its effect on playback and signed-in use. [Official YouTube Music device guidance](https://support.google.com/youtubemusic/answer/9231765)

The owner-approved foundation is the portable `ReinierTutoriales` Rust blocker integrated in `engine/content-filter` (`src/lib.rs`), covering portable rule compilation, exception precedence, bounded cosmetic state, serialization and regression fixtures. Preserve MPL-2.0 and all applicable notices. Keep Cobalt's existing direct C++/Rust adapter, verified snapshot replacement and redirect interception; do not import JNI, WebView, EasyList or other general-purpose list bundles, remote executable modules or a second production matcher. Target YouTube TV-specific authorized filtering using locally packaged owned code. Verify current stable upstream compatibility before changes.

Evaluate supported Cobalt browser integration points for general authorized filtering with complete request context and redirect coverage. Isolate the adapter; preserve CSP, DRM, protected media and security checks. Compare C++/Rust boundary overhead and build compatibility before choosing FFI; avoid unnecessary JNI. Prefer one compiled engine generation with concurrent readers, bounded cache, atomic validated replacement, last-known-good fallback, offline baseline and explicit failure status. Cache keys must include request context, rule generation and applicable settings. Version serialized caches and preserve validated text for recompilation. Scope lists to demonstrated need, verify license, provenance and integrity independently, enforce size/time limits, reject unreviewed executable resources. Document unsupported syntax rather than promising full compatibility. Evaluate bounded DOM batches, deduplicated nodes, observer disposal and no idle timers for authorized content. Measure network hot-path p50/p95, allocations, PSS, compilation time and legitimate playback regressions.

General filtering does not guarantee service-specific ad removal. Review applicable service terms and authorization before implementing or distributing service-specific filtering. No bypass of DRM, access controls or service enforcement. Separate filtering from playback and metadata modules.

## SmartSpeed
FluxAudio remembers channels, codec, bitrate, language and the original audio fallback separately from playback speed. The next eligible response uses compatible alternatives on the same track. Highest and lowest compare advertised bitrate only at equal codec, channel count and sample rate. Audio in this video separates offered variants, the reported stream and AudioTrack output. The menu row offers original, surround and stereo, which leave the codec to the video; OK opens the full list of formats (owner decisions 2026-12-19 and 2026-12-24). The player's surround toggle saves only channels and shows the saved channels, so a codec chosen for stereo returns with stereo.

FluxAudio keeps stable-volume (DRC) and normal variants separate. Stereo offers Auto, Opus and AAC. 5.1 offers Auto, AC-3 and E-AC-3. Changing channels temporarily falls back to Auto for an incompatible saved codec. Opening Audio adds unambiguous language codes from the current title to the presets. A saved language remains selectable on other titles. See [validation and device checks](VALIDATION.md#stable-volume-and-channel-choices).

FluxVideo keeps one quality, shared with the player's own controls (owner decision 2026-12-20). The menu holds numbered levels only: the usual ones in its row, every one in the list OK opens. HDR is a separate switch, unavailable on displays without HDR. The player's own list names HDR in each level and stores both. Until a level is chosen, the range follows the physical display mode. A chosen level requests the highest level the player lists at or below it, even above the output mode. Without matching metadata or player levels, selection remains adaptive. Rebuffering during playback releases the fixed request for that title. The player's Quality row shows the saved level and opens the VireoPlayTV list. The player's own quality list has no Automatic entry, checks the saved level and keeps each row's own command, so the exact format reaches the player and its level is saved for later titles. A bare `auto` from a remote control stays with the player for that title. On HDR displays a numbered HDR entry requests HDR for the next video when the decoder accepts an equivalent format at the same width, height and frame rate. An optional FPS ceiling prefers matching levels and keeps playback available when none match. Fixed requests can return to adaptive playback on stalls or sustained frame drops. See [recovery checks](VALIDATION.md#playback-recovery-and-format-preferences). The optional HUD reports intrinsic video size. See [device checks](VALIDATION.md#fluxvideo-resolution-and-hdr-preference).

The player and settings share stored preferences for clear titles. A saved maximum can exceed the current video format. Protected titles use the player's quality and audio controls. On them only the blocker and segment skipping act: a saved speed and Match frame rate are not applied. Movie-specific choices stay local to the player. Saved VireoPlayTV preferences resume on the next clear title. See [protected playback checks](VALIDATION.md#protected-playback).

Use standard HTMLMediaElement playbackRate/defaultPlaybackRate and ratechange. The engine always keeps the pitch. Validate finite values and actual accepted rate; configurable presets, optional per-channel/content preferences and restore on player replacement. Diagnose stutter rather than applying arbitrary rate offsets. Original audio: when a session starts on an automatically dubbed track, select the single original track through the player's own audio track API, once per session, default on and switchable. Playback info: a FluxUI row toggles the player's own information panel (codec, resolution, dropped frames, buffer); no second diagnostics engine. Test supported rates, pause, seek, session replacement, A/V sync and segment timing. No permanent discovery poll.

## SmartSkip
Optional SponsorBlock provider using documented API after authorization, privacy, attribution and license review. Prefer documented hash-prefix queries when appropriate; these reduce direct disclosure but do not guarantee anonymity. Validate response identity, interval bounds, categories and action type; normalize compatible overlaps without merging distinct user policies. Automatic/manual/off per category, undo, optional channel exceptions, and a short notice after an automatic skip. The parts of the categories in use are drawn in color on the player's progress bar, with a switch ([validation](VALIDATION.md#player-menu-actions-marked-parts-on-the-bar-and-the-nfl-watermark-2026-12-24)). User-defined content profiles are dropped (owner decision 2026-12-06): per-category modes and channel exceptions cover the use case. One pending timer when needed, recompute on pause, seek, rate change or session replacement; cancel stale fetches and timers. Bounded positive/negative cache, retry backoff and graceful provider failure. Data terms: the SponsorBlock API and database are CC BY-NC-SA 4.0; keep attribution, no monetization of the data, default off. Test overlap, boundaries, repeated seeks, rate changes and teardown. No provider traffic when disabled.

## ClearView
Optional DeArrow provider using documented branding API after attribution, licensing and policy review. Separate title and thumbnail settings; prioritize visible/focused items, deduplicate in-flight requests, bounded LRU/TTL caches, cancel stale work, preserve original metadata and artwork on failure. Validate confidence and response identity; offer original presentation. Use documented privacy-preserving query modes where appropriate. No provider traffic when disabled. Data terms: DeArrow data is CC BY-NC-SA 4.0 and the API is free for non-browser-extension clients; keep attribution and default off. Do not modify global JSON functions. Apply each visible result as it arrives and prioritize the focused card before the next lookup. Test rapid navigation, focus, offline, invalid data and memory budgets. See [visible content checks](VALIDATION.md#visible-content-and-focus-priority).

## Player tools (owner-approved 2026-12-05)
FluxSeek (number-key percentage jumps), FluxDim (idle dimming and screen off), FluxShare (local QR of the canonical video link) and FluxVault (consistent settings writes, backup, restore and reset). Bundle only, off by default, and event driven. No network request, and no new native privilege. Native screen brightness and settings export and import are not part of this scope. The playback queue already exists as FluxQueue; FluxPlayback lists what is waiting, starts the next entry and can clear it. Screen off stays on from one video to the next. FluxSleep pauses playback and leaves the screen black after 30, 60 or 90 minutes or at the end of the video; its choice is never stored ([validation](VALIDATION.md#fluxui-pointer-text-size-and-contrast-sleep-timer-2026-12-24)). Contracts and evidence: [VALIDATION.md](VALIDATION.md#player-tools-fluxseek-fluxdim-fluxshare-and-fluxvault).

FluxResume (local resume position), Repeat this video (until the video changes), page at start, start without the account question and sharper thumbnails are viewer options, off by default ([evidence](VALIDATION.md#features-other-clients-had-and-this-one-lacked-2026-12-26)). None sends anything beyond the larger images requested from the same image host.

## Channel playback

What plays next, in this order: the entries of FluxQueue, the list or mix the viewer chose, the row the video was chosen from, the rest of the page when that page is a channel, and last the related video of the client.

- **Channel.** Selecting a video with OK or a click keeps playback in the channel: the row from that card on, then the rest of the channel page the client has loaded, each video once. An album or a row with its own playlist plays first, and the channel goes on after it, also when the album was opened as a page. When the whole page has played, playback stops.
- **Music and other sections, subscriptions, library, playlists.** The row from that card on. The client's related video follows the last one. No other row of the page is used.
- **Home and search.** One row mixes subjects, so the client's related video follows, as before.
- **Mixes.** A song whose card carries a hidden mix follows the row. A card that is a mix plays as a mix.

Shorts, collections without a video of their own and premieres that are not out are passed over. Going back to an earlier video keeps the order. Choosing another card, another playlist or leaving the player ends it.

The next video of the queue, the channel or the row is named with its thumbnail in the last 12 seconds and until it plays. The remote's next-track key and "Next in queue" open it. A video opened this way that has no metadata after 20 seconds is passed over, up to three in a row. No network request is made to find videos. [Validation](VALIDATION.md#what-plays-next-in-music-and-channels-2026-12-26)

## FluxDiscovery

It has no menu switch. When a video ends and the client continues on its own with one that already played since the app opened, or within the last 7 days on this TV, VireoPlayTV opens instead the first video not yet played among those the client suggests under the one that ended. If there is none, the client's choice stands. Cards of Home, subscriptions or any other page are never used. Remote input, a pending FluxQueue entry, a row in progress, playlists and mixes are left alone.

VireoPlayTV records the IDs and dates of videos played for 30 seconds on this TV, across accounts, with no setting. In the VireoPlayTV menu, System → Restore and reset → Clear playback history erases the entries. Shelves and search results are unchanged. See [validation](VALIDATION.md#what-plays-next-in-music-and-channels-2026-12-26).

## Delivery and acceptance
Follow the ordered delivery gates above. No duplicate engines, permanent redundant polling, remote executable modules or in-flight duplicate requests. Test that disabling features stops their work, stale results cannot alter current sessions and provider failure does not interrupt legitimate playback. Baseline measurements before claims.

## Maintenance
Prefer upstream releases and existing platform APIs. Keep owned reusable core logic separate from Cobalt and Android adapters. Assess a shared package only when both products demonstrate stable compatible contracts and independent tests; no runtime dependency on another application. Use exact version locks and regression fixtures, review upstream changelogs, cache format changes, rule coverage and dependency licenses. No new dependency without a real consumer. 

## Technical references
- https://github.com/brave/adblock-rust
- https://docs.rs/adblock/
- https://wiki.sponsor.ajay.app/w/API_Docs
- https://dearrow.ajay.app/
- https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement
- https://github.com/youtube/cobalt

Verify current API contracts, licensing and compatibility at implementation time.
