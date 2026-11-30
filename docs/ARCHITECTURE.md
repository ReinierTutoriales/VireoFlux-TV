# Architecture — initial decision record

Status: proposed, 2026-11-29. Product: VireoFlux TV; repository ReinierTutoriales/VireoFlux-TV; proposed Android application ID com.reiniertutoriales.vireofluxtv.

## Decision
Official Cobalt selected by owner. Pin 27.lts.20 in engine/cobalt/upstream.lock. Official Android TV build configuration uses Starboard media but not Evergreen; source build is the initial integration path. No separate engine or custom loader unless a demonstrated blocker warrants a new ADR. Build/playback validation remains pending. See ADR 0001.

Implementation boundaries and acceptance order: [Engineering guide](ENGINEERING-GUIDE.md).

## Layers
Android shell (retain upstream Java integration; Kotlin and Compose for TV only for necessary owned native components) -> application core (typed state, lifecycle, configuration, security) -> feature modules (TypeScript compiled to local JS) -> versioned runtime adapter -> official Cobalt/Starboard -> Android MediaCodec, GPU, audio, display.
C++ only for indispensable upstream integration; GN/Ninja for engine, Gradle Kotlin DSL for Android where applicable, Python for tooling. Rust/FFmpeg only with measured justification.

## Repository layout (planned, not implemented)
app/android; core/{runtime,lifecycle,events,security,configuration}; modules/{playback,display,captions,interface,settings,queue,content,privacy,storage,updates,diagnostics}; platform/android; engine/cobalt/{upstream.lock,build-config,patches}; tests/{unit,integration,regression,benchmark}; tooling; docs/adr.

## Contracts
One playback state machine: idle/loading/playing/paused/buffering/seeking/ended/error; serialize transitions, distinguish session identity, cancel stale work, detach observers. Prefer engine events, bounded polling only if necessary. Modules have initialize/enable/disable/dispose and failure isolation. Runtime adapter exposes capabilities and typed commands, not arbitrary native execution. One source of truth for settings, schema migration and atomic writes. Bundle own modules locally; allowlist origin and main frame, validate message schema, deny by default. No package install bridge. Cache budgets and cancellation; no own telemetry by default. Logs redact tokens/account data.
Adaptive capability engine detects RAM, ABI, codecs, HDR and display modes. Display manager uses actual stream metadata and supported Android APIs (Surface.setFrameRate where valid), never guesses from text. Audio focus, route changes, suspend/resume and media session integration without conflicting ownership. Media Quality Framework optional on supported devices. Preserve DRM and protected surfaces; no bypass.

## Functional modules
See [Functional architecture](FEATURES.md) for Content Engine, SmartSpeed, SmartSkip and ClearView. Reuse portable owned filtering logic only after compatibility and license review; isolate Cobalt-specific integration. No extra native bridge or shared service without a demonstrated consumer.
