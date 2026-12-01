# Validation and release gates

Host-level automated verification is active for lock/documentation integrity, bundled rule SHA-256 verification, Cobalt sync/build tooling guards, `BridgeGuard` security invariants, `PlaybackStateMachine` session cancellation, `ConfigurationStore` schema migration, functional acceptance of `SmartSpeed`, `SmartSkip`, `ClearView`, and `ContentFilterCoordinator` (`npm run check`), standalone Rust/NDK r28 ARM64 linkage (`tooling/check-content-filter-android.sh`), and Cobalt GN/Mojo + `adblock-rust` end-to-end request/redirect/toggle/snapshot C++ GTests (`vireoflux_content_engine_unittests`). Physical Android TV playback tests and performance benchmarks have **not** been executed yet. Proposed relative targets against a reproducible hardware baseline: cold startup -20%, PSS RAM -15%, idle CPU -30%; first frame no slower; smaller APK if compatible; zero own unverified remote executable modules, zero redundant permanent polling. Targets require baseline and may be revised with documented rationale.

## Measurement protocol
Same device/firmware, network, account/content and video quality; separate cold/warm startup; repeated runs and report median/p95, sample count, build SHAs, device and conditions. Perfetto, adb dumpsys meminfo, frame metrics and decoder logs; Macrobenchmark and Baseline Profiles for applicable Android code only. Record installed/download size separately. Eight-hour controlled playback soak; report crashes/ANRs, memory growth, A/V sync, dropped frames and buffering.

## Regression matrix
| Scenario | Acceptance |
|---|---|
| Cold boot audio | audible playback after boot, no stale zero-volume state |
| Freeze with continuing audio | continuous frames or bounded recovery; capture decoder evidence |
| VP9 SDR/HDR | correct color metadata/output on tested hardware |
| Seek | resumes without extra pause command |
| D-pad/previews | no stuck focus or frozen UI; repeated key and long press covered |
| Exit video | thumbnails and settings responsive; compare timing baseline |
| Cold deep link | requested target opens exactly once |
| AFR | verify actual display mode or report unsupported |
| Fonts | multilingual glyph coverage and no clipping |
| Offline/CDN failure | own modules available locally; graceful service error |
| Settings | independent keys and migration tests |
| Lifecycle | suspend/resume, audio routes, memory pressure, rapid video transitions |
| Security | reject untrusted origin/frame/arguments; no install API; no secret logs |

## Release gates
Reproducible build from pinned sources, dependency/license/SBOM review, signed APK with verification, no unresolved release-blocking defects, tested device matrix, integration and regression evidence, rollback/update strategy, service compliance. Hardware/DRM/codec claims only for verified configurations. A green CI alone does not prove playback.

## Functional acceptance
See FEATURES.md. Validate rate/pitch and session replacement; segment overlap, seek, undo and rate changes; metadata cancellation, cache limits and original fallback; filter rule correctness, cache generation invalidation, offline startup, failed update rollback, bounded DOM work and legitimate playback. Assert no provider requests when disabled, no stale session effects, no duplicate in-flight requests and no surviving owned work after disposal. Measure filter hot-path p50/p95, allocations, PSS and compilation time on target devices. No claims before evidence.
