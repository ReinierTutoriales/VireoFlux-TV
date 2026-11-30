# VireoFlux TV — engineering guide

Status: design requirements, not implemented or benchmarked. The official Cobalt Android TV source build is the foundation; the exact release and coupled dependencies are governed by engine/cobalt/upstream.lock. This guide defines product requirements; it does not introduce another engine or mandate speculative modules.

## 1. Implementation boundaries

Retain official Chromium, Blink, V8, Starboard Media and platform decoding. Keep engine patches minimal, isolated and reviewable, with removal conditions. Start with the official Android TV build, not a custom Evergreen loader. Use the native Java integration already present in upstream; introduce Kotlin only for owned Android components where justified. Use TypeScript for typed local functional modules, minimal C++ for essential engine integration, GN/Ninja for engine builds, Python for tooling and the official supported container environment where available. Gradle and Compose for TV are conditional on actual native components. Do not add FFmpeg, Rust, WebView or a second player without a demonstrated requirement and ADR.

Logical ownership: runtime adapter, playback, device capabilities, audio, captions, settings, connectivity, security, resource budgets, diagnostics, updates and storage. These are contracts, not a mandate to create separate packages or build targets. Introduce boundaries as real features require them. Maintain one playback state owner, one lifecycle owner and one settings source of truth. Use events, typed commands, session IDs, cancellation and deterministic disposal. Avoid permanent polling, duplicate observers, redundant workers and speculative abstractions.

## 2. P0 — foundation and security

- Sync official dependencies at the pinned revision and build the unmodified Android TV target first. Record exact commands, toolchain and artifact identity. Verify the supported build flavor and device ABI; do not assume a source checkout is buildable.
- Establish independent package identity, launcher, D-pad navigation, deep-link handling, playback, audio, suspend/resume and lifecycle. Confirm service authorization and distribution requirements before integrating service-specific features.
- Bundle owned executable modules locally and version them with the application. Preserve upstream CSP, DRM, sandbox and protected surfaces. Do not relax global security policy.
- Expose only indispensable typed runtime capabilities. Validate trusted origin, top-level frame, document lifecycle and arguments at the privileged boundary; deny by default. Never expose package installation to web content.
- Keep release signing separate from development signing. Verify artifact identity, signature, version and update authorization; enforce bounded downloads, cancellation, downgrade protection and explicit user consent. No secrets or account identifiers in logs.
- Establish dependency/license inventory, CI routing and regression checks. No release without reproducible build evidence and physical device validation.

## 3. P1 — playback, display and audio

- Discover actual codec/profile/level, ABI, memory, display modes and HDR support. Use hardware decode when supported; rely on official engine fallback where available. Do not promise H.264, VP9, AV1, 4K60 or HDR on untested hardware.
- Validate first frame, buffering, seeking, recovery, quality transitions, colorimetry and A/V sync. Preserve player state across lifecycle transitions. Avoid deriving capabilities from labels or device model strings.
- Implement automatic frame-rate matching only with valid surfaces and real stream metadata. Respect system preferences, seamless-change support and API guards; deduplicate requests, reset on teardown, verify effective display mode. Evaluate Surface.setFrameRate and preferredDisplayModeId only where applicable.
- Own audio focus and route handling without competing with the engine. Test HDMI, suspend/resume and cold-start audio. PiP is conditional on applicable Android TV policy and supported use case; do not misdeclare categories.
- Keep captions, focus, accessibility, settings, playback state and local diagnostics predictable. Ensure settings migration and atomic persistence.

## 4. P2 — optional local discovery

Evaluate DIAL/SSDP only if there is a supported, authorized use case. It is not Google Cast certification. Keep discovery disabled unless needed, use bounded concurrency and input sizes, read/write timeouts, cancellation and deterministic socket cleanup. Track own application state through lifecycle events, use platform network callbacks for network changes, minimize identifiers and permissions, validate all requests and avoid logging sensitive payloads. Test network switches, malformed input, concurrency limits, start/stop idempotence and recovery. No always-on service without demonstrated need.

## 5. Verification and delivery order

1. Official clean source build and exact dependency sync.
2. Independent application identity and minimum functional playback, audio and D-pad.
3. Restricted adapter and locally bundled functional modules.
4. Resource/lifecycle optimization based on traces.
5. Capability-aware quality, frame-rate and display integration; captions and settings.
6. Optional discovery and additional functions after authorization and evidence.
7. Controlled benchmarks and release validation.

Use docs/VALIDATION.md as the acceptance source. Measure cold/warm start, first frame, PSS, idle CPU, dropped frames, input latency, network recovery and installed/download size under identical conditions. Initial aspirational goals: cold start -20%, PSS -15%, idle CPU -30% against a recorded baseline; first frame no slower. No claim of improvement before measurements. Apply regression tests for video freeze with audio, cold-start silence, VP9 color, seek, preview/focus, deep links, network failures and surface transitions. Keep evidence, exact revisions and device conditions; do not claim untested capabilities. Use targeted tests and one consolidated validation pass where practical.

## 6. Official technical references

- https://github.com/youtube/cobalt
- https://developer.android.com/tv
- https://developer.android.com/media/optimize/performance/frame-rate
- https://developer.android.com/reference/android/view/Surface
- https://developer.android.com/reference/android/net/ConnectivityManager.NetworkCallback
- https://developer.android.com/reference/android/media/MediaCodec
- https://developer.android.com/topic/modularization
- https://perfetto.dev/

Consult current official API documentation and the exact pinned upstream source before implementation; this guide is not a substitute for compatibility verification.
