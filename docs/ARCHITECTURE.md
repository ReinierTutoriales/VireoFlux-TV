# Architecture

The official repository is [ReinierTutoriales/VireoFlux-TV](https://github.com/ReinierTutoriales/VireoFlux-TV). VireoFlux TV uses the official Cobalt Android TV configuration with Starboard media. The upstream release, commit and coupled toolchain are recorded in [upstream.lock](../engine/cobalt/upstream.lock). The Android application ID is `com.reiniertutoriales.vireofluxtv`. Decisions and rationale are recorded in [ADR 0001](adr/0001-runtime-selection.md), [ADR 0002](adr/0002-cobalt-androidtv-integration-and-security.md) and [ADR 0003](adr/0003-fluxshield-shared-module.md).

## Runtime layers

| Layer | Responsibility |
|---|---|
| Android and Cobalt | The Android shell exposes the launcher, activity lifecycle and remote input. Cobalt runs the TV document, and Starboard connects playback to Android media and display services. |
| Native filtering | The Cobalt network adapter calls the Rust Content Engine through its C ABI. FluxShield manages bundled and signed rule data, request filtering and scoped response processing. |
| Runtime bridge | Cobalt verifies and loads the packaged JavaScript bundle into the authorized top-level TV document. The bridge exposes typed settings, capability queries and selected native services. |
| TypeScript core and modules | The core owns commands, settings, playback sessions and module lifecycles. Feature modules implement the TV settings UI, playback controls, display controls, cosmetics and update notices. |

## Repository layout

| Path | Contents |
|---|---|
| [`core/`](../core) | Commands, configuration, events, playback lifecycle, runtime integration and bridge security |
| [`modules/`](../modules) | Content, display, interface, playback and update features |
| [`engine/cobalt/`](../engine/cobalt) | Upstream lock, build configuration, container and patch series |
| [`engine/content-filter/`](../engine/content-filter) | Rust filtering engine, C ABI, rule lists and native test harness |
| [`assets/`](../assets) | Project branding and Android TV launcher resources |
| [`tests/`](../tests) | Unit tests, regression tests and fixtures |
| [`tooling/`](../tooling) · [`.github/workflows/`](../.github/workflows) | Build, validation, dependency checks and publishing |
| [`docs/adr/`](adr) · [`docs/evidence/`](evidence) | Architecture decisions and detailed validation records |

## Contracts
One playback state machine: idle/loading/playing/paused/buffering/seeking/ended/error; serialize transitions, distinguish session identity, cancel stale work, detach observers. Prefer engine events, bounded polling only if necessary. Modules have initialize/enable/disable/dispose and failure isolation. Runtime adapter exposes capabilities and typed commands, not arbitrary native execution. One source of truth for settings, schema migration and atomic writes. Bundle own modules locally; allowlist origin and main frame, validate message schema, deny by default. No package install bridge. Cache budgets and cancellation; no own telemetry by default. Logs redact tokens/account data.
Adaptive capability engine detects RAM, ABI, codecs, HDR and display modes. Display manager uses actual stream metadata and supported Android APIs (Surface.setFrameRate where valid), never guesses from text. Audio focus, route changes, suspend/resume and media session integration without conflicting ownership. Media Quality Framework optional on supported devices. Preserve DRM and protected surfaces; no bypass.

## Functional modules
See [Functional architecture](FEATURES.md) for Content Engine, SmartSpeed, SmartSkip and ClearView. Reuse portable owned filtering logic only after compatibility and license review; isolate Cobalt-specific integration. No extra native bridge or shared service without a demonstrated consumer.

## Android TV validation

The [delivery order](FEATURES.md#ordered-delivery-gates) defines what to validate for a signed build. The [device audit](VALIDATION.md#device-audit-on-onn-4k-and-onn-4k-pro-2026-12-09) records the results for the builds tested on onn 4K and onn 4K Pro. [Pending work](PENDING-WORK.md#1-open-gates-on-delivered-work) tracks the checks for the published release and maintenance branch. Use the [engineering guide](ENGINEERING-GUIDE.md) for implementation boundaries and [BUILD.md](BUILD.md) for building and signing.

Official references: [TV app manifest and launcher](https://developer.android.com/training/tv/start/start), [TV navigation and remote controls](https://developer.android.com/training/tv/start/navigation), [TV app quality](https://developer.android.com/docs/quality-guidelines/tv-app-quality), [Android performance tracing](https://developer.android.com/topic/performance/tracing).
