# Architecture — initial decision record

Status: proposed, 2026-11-29. Owner: ReinierTutoriales; product: VireoFlux TV; repository: ReinierTutoriales/VireoFlux-TV; Android application ID: com.reiniertutoriales.vireofluxtv.

## Decision
Official Cobalt selected by owner. The current release and exact commit are pinned in [upstream.lock](../engine/cobalt/upstream.lock). Official Android TV build configuration uses Starboard media (`use_starboard_media=true`) without Evergreen (`use_evergreen=false`). Source fetch, pinned `depot_tools` bootstrap, container definition, and GN/Ninja build tooling (`--no-rbe`) are implemented; the first full `cobalt_apk` was built in [run 47355066226](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47355066226); hardware playback validation remains pending. See [ADR 0001](adr/0001-runtime-selection.md), [ADR 0002](adr/0002-cobalt-androidtv-integration-and-security.md) and [ADR 0003](adr/0003-fluxshield-shared-module.md).

Implementation boundaries and acceptance order: [Engineering guide](ENGINEERING-GUIDE.md).

## Layers
Android shell (retain upstream Java integration; Kotlin and Compose for TV only for necessary owned native components) -> application core (typed state, lifecycle, configuration, security) -> feature modules (TypeScript compiled to deterministic local JS bundle targeting Chromium 138) -> versioned runtime adapter -> official Cobalt/Starboard -> Android MediaCodec, GPU, audio, display.
C++ only for indispensable upstream integration; GN/Ninja for engine, Gradle Kotlin DSL for Android where applicable, Python/Bash/Node for tooling. Rust/FFmpeg only with measured justification.

## Repository layout
Implemented: `core/{configuration,events,lifecycle,runtime,security}`, `modules/{content,interface,playback}`, `engine/cobalt/{upstream.lock,Dockerfile,build-config,patches}`, `tests/{unit,regression}`, `tooling`, `.github/workflows`, `docs/adr`. Planned as native Android integration lands: `app/android`, `platform/android`, `tests/{integration,benchmark}`.

## Contracts
One playback state machine: idle/loading/playing/paused/buffering/seeking/ended/error; serialize transitions, distinguish session identity, cancel stale work, detach observers. Prefer engine events, bounded polling only if necessary. Modules have initialize/enable/disable/dispose and failure isolation. Runtime adapter exposes capabilities and typed commands, not arbitrary native execution. One source of truth for settings, schema migration and atomic writes. Bundle own modules locally; allowlist origin and main frame, validate message schema, deny by default. No package install bridge. Cache budgets and cancellation; no own telemetry by default. Logs redact tokens/account data.
Adaptive capability engine detects RAM, ABI, codecs, HDR and display modes. Display manager uses actual stream metadata and supported Android APIs (Surface.setFrameRate where valid), never guesses from text. Audio focus, route changes, suspend/resume and media session integration without conflicting ownership. Media Quality Framework optional on supported devices. Preserve DRM and protected surfaces; no bypass.

## Functional modules
See [Functional architecture](FEATURES.md) for Content Engine, SmartSpeed, SmartSkip and ClearView. Reuse portable owned filtering logic only after compatibility and license review; isolate Cobalt-specific integration. No extra native bridge or shared service without a demonstrated consumer.

## Android TV and Google TV — first delivery gate

The owner-approved [delivery order](FEATURES.md#ordered-delivery-gates) governs implementation. The first user journey starts in the TV launcher: open VireoFlux TV, play authorized content with sound, access the filter setting using a standard remote, return to playback, suspend and resume. Use the official Cobalt Android TV configuration, Starboard media and one native Rust network matcher. Record a signed APK, revision, device, firmware and observed results before closing this gate.

| Boundary | Evidence in the repository | Acceptance for the first APK |
|---|---|---|
| TV launcher and identity | Patch 0002 sets the VireoFlux TV package and launcher label and disables debugging in gold manifests. Installed identity and launcher behavior await APK validation. | Inspect the packaged manifest for the independent application ID, TV launcher activity, banner, touchscreen declaration and justified permissions. Install and launch from the TV home screen. |
| Remote and settings | The MainActivity patch opens the dialog from MENU or SETTINGS. The entry point depends on keys outside the standard directional, Select and Back controls. | Provide a visible, focusable settings entry. From launch, use directions and Select to open it and change the setting. Back restores focus and ordinary playback controls still work. |
| Media and lifecycle | The Android TV lock selects Starboard media. Portable session tests cover local logic. Physical playback remains pending. | On the same signed build, exercise first frame with audio, seek, Home and resume, and Back. Record focus, audio continuity and observed session state. |
| Native filter | The patch connects network requests and redirects to the Rust matcher. Migration of the approved source blocker remains a separate implementation requirement. | Verify the packaged offline baseline, toggle persistence and legitimate playback with filtering enabled and disabled. Record the matcher revision and applicable notices. |
| Performance | Hardware baselines are pending. | Record cold start, time to first frame, dropped frames and PSS on a target TV. Compare changes on the same device, firmware, content and playback quality. Use traces to select the optimization. |

Official references: [TV app manifest and launcher](https://developer.android.com/training/tv/start/start), [TV navigation and remote controls](https://developer.android.com/training/tv/start/navigation), [TV app quality](https://developer.android.com/docs/quality-guidelines/tv-app-quality), [Android performance tracing](https://developer.android.com/topic/performance/tracing).
