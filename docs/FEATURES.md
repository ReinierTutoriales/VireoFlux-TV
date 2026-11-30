# Functional architecture

Status: design requirements, not implemented. Follow ENGINEERING-GUIDE.md and VALIDATION.md.

## Shared contracts
One player adapter and session owner; typed playback events, cancellation on session replacement, bounded discovery only when necessary. Local settings, versioned modules and bounded request/cache budgets. No global JSON monkey-patching or remote executable modules. Introduce shared infrastructure only when consumers require it. Disabled modules must release their resources and make no provider requests.

## Content Engine
The portable runtime exposes `VireoFluxRuntimeOptions.contentFilterCompiler` so an embedding can supply a matcher for validated rule snapshots. The default backend is a basic domain matcher. The native Cobalt request path and Brave integration are tracked in the [roadmap](ROADMAP.md#p1--reliable-product).

Brave adblock-rust is the preferred candidate for general authorized content/privacy filtering. Existing owned VireoLumaTV-browser implementation at 6e139e5df1831190d05f381a62d3130e5805d50c pins adblock 0.13.6, Rust 1.100.1 and JNI 0.22.4. These are source inventory, not destination locks or claims of latest versions. Verify latest official stable compatible dependencies before implementation. Preserve MPL-2.0 and other applicable licenses, notices and source obligations. Reuse portable, independently owned components after review: rule compilation, validation fixtures, generation-aware caching, bundled snapshot integrity, bounded updates and rollback. Do not import WebView interception, JNI wrappers, service worker callbacks or site-specific scripts wholesale.

Evaluate supported Cobalt browser integration points for general authorized filtering with complete request context and redirect coverage. Isolate the adapter; preserve CSP, DRM, protected media and security checks. Compare C++/Rust boundary overhead and build compatibility before choosing FFI; avoid unnecessary JNI. Prefer one compiled engine generation with concurrent readers, bounded cache, atomic validated replacement, last-known-good fallback, offline baseline and explicit failure status. Cache keys must include request context, rule generation and applicable settings. Version serialized caches and preserve validated text for recompilation. Scope lists to demonstrated need, verify license, provenance and integrity independently, enforce size/time limits, reject unreviewed executable resources. Document unsupported syntax rather than promising full compatibility. Evaluate bounded DOM batches, deduplicated nodes, observer disposal and no idle timers for authorized content. Measure network hot-path p50/p95, allocations, PSS, compilation time and legitimate playback regressions.

General filtering does not guarantee service-specific ad removal. Review applicable service terms and authorization before implementing or distributing service-specific filtering. No bypass of DRM, access controls or service enforcement. Separate filtering from playback and metadata modules.

## SmartSpeed
Use standard HTMLMediaElement playbackRate/defaultPlaybackRate, preservesPitch and ratechange where supported. Validate finite values and actual accepted rate; configurable presets, optional per-channel/content preferences, pitch control and restore on player replacement. Diagnose stutter rather than applying arbitrary rate offsets. Test supported rates, pause, seek, session replacement, A/V sync and segment timing. No permanent discovery poll.

## SmartSkip
Optional SponsorBlock provider using documented API after authorization, privacy, attribution and license review. Prefer documented hash-prefix queries when appropriate; these reduce direct disclosure but do not guarantee anonymity. Validate response identity, interval bounds, categories and action type; normalize compatible overlaps without merging distinct user policies. Automatic/manual/off per category, undo, optional channel exceptions, local saved-time metrics and user-defined content profiles. One pending timer when needed, recompute on pause, seek, rate change or session replacement; cancel stale fetches and timers. Bounded positive/negative cache, retry backoff and graceful provider failure. Test overlap, boundaries, repeated seeks, rate changes and teardown. No provider traffic when disabled.

## ClearView
Optional DeArrow provider using documented branding API after attribution, licensing and policy review. Separate title and thumbnail settings; prioritize visible/focused items, deduplicate in-flight requests, bounded LRU/TTL caches, cancel stale work, preserve original metadata and artwork on failure. Validate confidence and response identity; offer original presentation. Use documented privacy-preserving query modes where appropriate. No provider traffic when disabled. Do not modify global JSON functions. Test rapid navigation, focus, offline, invalid data and memory budgets.

## Delivery and acceptance
P0: official Cobalt build, supported service integration, player/lifecycle/settings contracts and security. P1: SmartSpeed, general Content Engine feasibility, SmartSkip and ClearView after provider policy review. P2: optional profiles and local statistics, measured optimization. No duplicate engines, permanent redundant polling, remote executable modules or in-flight duplicate requests. Test that disabling features stops their work, stale results cannot alter current sessions and provider failure does not interrupt legitimate playback. Baseline measurements before claims.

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
