# Architecture — initial decision record

Status: proposed, 2026-11-29. Product: VireoFlux TV; repository ReinierTutoriales/VireoFlux-TV; proposed Android application ID com.reiniertutoriales.vireofluxtv.

## Decision
Prefer official Google Cobalt as the candidate runtime for a TV-first web experience. Test Evergreen loader/precompiled runtime feasibility on standalone Android TV first; if unsuitable, evaluate official source builds with minimal patches. Compare System WebView under identical conditions. No commitment to a particular release until support, security, licensing, reproducible build and playback are verified. Cobalt 27 LTS is the reference generation, not a pinned dependency. Native Kotlin/Media3 is an alternative only with authorized service integration; GeckoView is not a priority. Do not ship multiple engines.

## Layers
Android shell (Kotlin; Compose for TV only for necessary native settings) -> application core (typed state, lifecycle, configuration, security) -> feature modules (TypeScript compiled to local JS) -> versioned runtime adapter -> official Cobalt/Starboard -> Android MediaCodec, GPU, audio, display.
C++ only for indispensable upstream integration; GN/Ninja for engine, Gradle Kotlin DSL for Android where applicable, Python for tooling. Rust/FFmpeg only with measured justification.

## Repository layout (planned, not implemented)
app/android; core/{runtime,lifecycle,events,security,configuration}; modules/{playback,display,captions,interface,settings,queue,content,privacy,storage,updates,diagnostics}; platform/android; engine/cobalt/{upstream.lock,build-config,patches}; tests/{unit,integration,regression,benchmark}; tooling; docs/adr.

## Contracts
One playback state machine: idle/loading/playing/paused/buffering/seeking/ended/error; serialize transitions, distinguish session identity, cancel stale work, detach observers. Prefer engine events, bounded polling only if necessary. Modules have initialize/enable/disable/dispose and failure isolation. Runtime adapter exposes capabilities and typed commands, not arbitrary native execution. One source of truth for settings, schema migration and atomic writes. Bundle own modules locally; allowlist origin and main frame, validate message schema, deny by default. No package install bridge. Cache budgets and cancellation; no own telemetry by default. Logs redact tokens/account data.
Adaptive capability engine detects RAM, ABI, codecs, HDR and display modes. Display manager uses actual stream metadata and supported Android APIs (Surface.setFrameRate where valid), never guesses from text. Audio focus, route changes, suspend/resume and media session integration without conflicting ownership. Media Quality Framework optional on supported devices. Preserve DRM and protected surfaces; no bypass.
