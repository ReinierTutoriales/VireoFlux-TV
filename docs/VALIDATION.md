# Validation and release gates

Host-level automated verification is active for lock/documentation integrity, bundled rule SHA-256 verification, Cobalt sync/build tooling guards, `BridgeGuard` security invariants, `PlaybackStateMachine` session cancellation, `ConfigurationStore` schema migration, functional acceptance of `SmartSpeed`, `SmartSkip`, `ClearView`, and `ContentFilterCoordinator` (`npm run check`), standalone Rust/NDK r28 ARM64 linkage (`tooling/check-content-filter-android.sh`), and Cobalt GN/Mojo + `adblock-rust` end-to-end request/redirect/toggle/snapshot C++ GTests (`vireoflux_content_engine_unittests`). Physical Android TV playback tests and performance benchmarks have **not** been executed yet. Proposed relative targets against a reproducible hardware baseline: cold startup -20%, PSS RAM -15%, idle CPU -30%; first frame no slower; smaller APK if compatible; zero own unverified remote executable modules, zero redundant permanent polling. Targets require baseline and may be revised with documented rationale.

## Integrated build validation

The current lock pins Cobalt `27.lts.21` at `a71a19c62e537baf44ed606dc2d71d9865c05e9d`. The two native jobs on `6d087651` ended in failure in the [Content Engine test stage](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/46975989093) and the [full APK build stage](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/46975994665). [PR #62](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/62) subsequently corrected the GN assets target name and updated the series baseline comment. The earlier jobs predate those changes.

The native ARM64 Content Engine build and Linux Mojo/adblock-rust tests passed on `a1c74a3` in [Cobalt CI](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47025045982). [PR #66](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/66) integrated the Crashpad RandBytes and host Rust link fixes. The combined product revision also includes the preferred-quality and D-pad focus fixes. Full APK packaging and Android TV hardware verification remain pending.

1. Build the native Content Engine and run the host Mojo suite on the revision under test. Record the run URL and exact SHA.
2. Build `cobalt_apk` from the product revision intended for device testing and record its exact SHA. Verify the application identity, bundled modules and digest, and retain the artifact SHA-256 with the run.
3. On Android TV, verify activation in the authorized TV document, D-pad focus and restoration, playback and resume, and filter toggling during playback. Record the APK artifact, device and OS alongside the results. Use the measurement protocol below before reporting performance gains.

## FluxShield response pruning

Status: host-verified component; **not yet connected** to the Cobalt response path and not validated on Android TV hardware.

`vireoflux_response_prune` (`engine/content-filter/src/response.rs`, declared in `include/content_filter.h`) removes the `adPlacements`, `adSlots` and `playerAds` members from `https://www.youtube.com/youtubei/v1/player` and `/next` response bodies. Kept members are copied byte for byte; output is never longer than input. Malformed JSON, nesting beyond 256 levels, bodies over 8 MiB and any other URL leave the body unchanged (fail open). The member names are based on observed player payloads and must be confirmed against captured device responses before the engine hook is enabled.

Host evidence: `cargo test --locked` (pruning positions, nested arrays, byte preservation of large numbers and escapes, malformed and oversize input, exact key matching, endpoint scoping, FFI status codes), `cargo clippy --all-targets -- -D warnings`, and `tests/network_smoke.cc` compiled with `-Wall -Wextra -Werror` and run against the release static library. Android cross-compilation (`tooling/check-content-filter-android.sh`) was not run locally because the NDK is not installed.

Remaining gates: a reviewed Cobalt patch that applies the function only to authorized top-level TV responses while the FluxShield setting is enabled; streaming and decompression semantics; byte and time budgets; and device comparison of playback with pruning on and off.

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
| Settings | independent keys and migration tests; host: `tests/regression/settings-persistence-and-shield.test.ts` covers persistence across store instances, in-memory fallback when Web Storage is denied, and FluxShield rollback when native does not confirm. Device persistence across relaunch is pending. |
| Lifecycle | suspend/resume, audio routes, memory pressure, rapid video transitions |
| Security | reject untrusted origin/frame/arguments; no install API; no secret logs |

## Release gates
Reproducible build from pinned sources, dependency/license/SBOM review, signed APK with verification, no unresolved release-blocking defects, tested device matrix, integration and regression evidence, rollback/update strategy, service compliance. Hardware/DRM/codec claims only for verified configurations. A green CI alone does not prove playback.

## Functional acceptance
See FEATURES.md. Validate rate/pitch and session replacement; segment overlap, seek, undo and rate changes; metadata cancellation, cache limits and original fallback; filter rule correctness, cache generation invalidation, offline startup, failed update rollback, bounded DOM work and legitimate playback. Assert no provider requests when disabled, no stale session effects, no duplicate in-flight requests and no surviving owned work after disposal. Measure filter hot-path p50/p95, allocations, PSS and compilation time on target devices. No claims before evidence.

## YouTube account activation and phone pairing on TV

Status: pending on the signed VireoFlux TV APK. Use the service-provided screens in the existing YouTube TV surface. Record the APK revision, device, OS, filter state and pass/fail for each step. Keep codes, QR images, tokens and account identifiers out of the report.

1. Start signed out. Using only the TV remote, select Sign in and choose the phone option. Verify that the TV shows the activation instructions. On a separate device open the official activation page, enter the displayed code and select the intended Google account. Confirm the same account becomes active on the TV and its Library is accessible.
2. Relaunch the app and check that the session persists. Sign out, relaunch, and confirm the private Library is no longer accessible. Cancel a fresh activation attempt and verify that guest playback still works. Check retry after an expired code.
3. Independently test phone playback control through YouTube's Link with TV code setting. Enter that pairing code in the mobile YouTube app, send a video, pause and resume. Remove the link and verify that the removed pairing no longer controls playback.
4. Repeat the sign-in and pairing journeys with the bundled filter enabled and disabled. If the service does not offer a flow on this client, record the visible outcome and stop that case.

Official instructions: [sign in on a TV](https://support.google.com/youtube/answer/3015415), [connect a phone using a TV code](https://support.google.com/youtube/answer/7640706).
