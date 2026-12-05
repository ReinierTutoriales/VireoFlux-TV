# VireoFlux TV — implementation and quality plan

Status: actionable design and acceptance criteria, **not** claims of implementation, superiority or hardware validation.
Baseline reviewed: `main` at `2d22dcf85c35810416470f70b1d1abe012c31ced` (2026-12-01). This document complements [FEATURES.md](FEATURES.md), [ROADMAP.md](ROADMAP.md), [VALIDATION.md](VALIDATION.md) and [ENGINEERING-GUIDE.md](ENGINEERING-GUIDE.md).

## Unified product architecture and implementation contract

One repository, one APK, one integrated TV experience. Preserve the reference implementation's effective command integration, reactive preferences, compact bundled features, media events and native capability bridge. Do not replace proven behavior solely to modernize syntax. The following are product responsibility names, not additional services or mandatory classes:

| Name | Ownership |
|---|---|
| FluxCore | Single document bootstrap and teardown |
| FluxCommand | Typed command adapter and integrated menu actions |
| FluxSettings | Validated versioned preferences and change notifications |
| FluxBridge | Native document-bound Mojo/JNI capability boundary |
| FluxShield | Existing Rust network engine and scoped content processing |
| FluxSkip | Existing SmartSkip behavior and segment provider |
| FluxClarity | Existing ClearView behavior and branding provider |
| FluxPlayback | Single media session, speed, quality, codec, queue and mini-player |
| FluxDisplay | Display capabilities and refresh-rate hints |
| FluxCaptions | Caption languages and persistent style |
| FluxConnect | Authorized discovery and pairing |
| FluxUI | Integrated TV menus, focus, localization and accessibility |
| FluxUpdate | Verified release discovery |

Keep existing working implementations until their replacements pass equivalent behavior tests. Names are not a reason to rename persisted keys, public contracts or upstream APIs. No duplicate event buses, settings stores, media sessions, filter engines or network stacks. Use one local compiled bundle; initialize optional features on demand, cancel on document/session replacement, and share bounded caches only where keys and ownership agree. Keep native IPC coarse-grained and capability-based; use existing Cobalt/Android facilities before adding dependencies.

First vertical slice: inspect the actual reference command dispatcher, bootstrap and settings integration, inventory every action and preference, map to existing VireoFlux consumers, implement a single typed adapter with feature detection and safe fallback, then exercise real remote navigation and playback. Preserve functional parity before deleting old paths. Private page interfaces are compatibility adapters, not stable platform APIs. Review official Cobalt, Chromium Mojo and Android TV documentation for each affected boundary. Measure bundle size, initialization, event dispatch and memory before claiming improvement. Preserve GPL attribution and third-party notices wherever code is reused.

## Component efficiency contracts

These are implementation requirements, not measured results. Reuse existing modules and platform APIs before adding libraries.

| Owner | Hot-path design | Regression and measurement |
|---|---|---|
| FluxCore | One bootstrap per document; defer optional initialization; AbortController-owned lifecycle; no idle polling | Repeated navigation, teardown, startup p95, retained heap |
| FluxCommand | Typed dispatch table; resolve private UI adapter once per valid document, invalidate on replacement; preserve original command fallback | Unknown commands, changed page shape, D-pad latency |
| FluxSettings | One validated versioned snapshot; notify only changed keys; coalesce persistence off hot path; migrate old keys | Restart, corrupt storage, no-op writes, disabled features |
| FluxBridge | Mojo document lifetime, native origin/frame verification, per-operation schema; coarse JNI calls; no synchronous disk/network on UI thread | Rejected malformed calls, document destruction, IPC latency |
| FluxShield | One compiled Rust snapshot; reuse existing engine, exception precedence, atomic generation replacement; compile off request path; bounded inputs; evaluate serialization and release LTO only with evidence | Corpus accuracy, p95/p99 match latency, compile peak memory, Android ABI/BTI |
| FluxSkip | One session scheduler; recompute on seek/rate/pause; bounded category-aware cache, deduplicated requests, cancellation; Web Crypto where supported | Segment boundaries, stale results, no traffic disabled |
| FluxClarity | Prioritize visible/focused cards, bounded concurrency and LRU/TTL, deduplicate requests, preserve original metadata | Rapid scrolling, provider outage, request count and memory |
| FluxPlayback | One media session; existing Cobalt/Starboard decoding and adaptive streaming; event-driven state; no extra player; capability-based quality/codec selection | Seek, audio focus, resume, dropped frames and first frame |
| FluxDisplay | Native surface frame-rate hints only on meaningful changes; capability check and restore on exit | Mode switches, unsupported devices, black-screen duration |
| FluxCaptions | Native text-track APIs where supported; persist validated preferences; update on track/style changes only | Language switch, video replacement, subtitle timing |
| FluxConnect | Reuse authorized discovery/pairing mechanisms; bounded sockets, lifecycle ownership and no needless polling | Pairing, network change, background/foreground, idle CPU |
| FluxUI | Reuse TV navigation and menus via isolated adapter; native DOM/CSS, batched changes, focus preservation; no extra UI framework by default | Remote-only interaction, focus traps, input-to-frame latency |
| FluxUpdate | Conditional release requests, backoff, cached metadata, owner signature and digest verification; no periodic hot-path work | Offline, tampered metadata/artifact, downgrade rejection |

### Dependency and build discipline

Use official stable release metadata and compatibility constraints, not the newest version number in isolation. Cobalt/Chromium/V8/Starboard/DEPS are one coordinated upgrade; Rust and adblock-rust require regenerated Cargo.lock, host tests and Android ABI validation. TypeScript, esbuild, ESLint and Vitest are build-time dependencies only; regenerate package-lock.json with strict peer resolution and verify the local bundle. Set JS output target from actual pinned Cobalt capabilities; inspect bundle size and tree shaking. Use release compiler settings supported by upstream; evaluate LTO, stripping and regex feature choices against binary size, startup, matching correctness and memory, never disable hardening to gain speed. Do not add a framework, cache, worker, custom allocator or new dependency without demonstrated need. Official references: https://github.com/youtube/cobalt/releases ; https://chromium.googlesource.com/chromium/src/+/main/mojo/README.md ; https://doc.rust-lang.org/cargo/reference/profiles.html ; https://esbuild.github.io/api/ ; https://developer.android.com/topic/performance ; https://developer.android.com/docs/quality-guidelines/tv-app-quality .

## Outcome and sequencing

Deliver an independently branded, secure, responsive Android TV app built on official pinned Cobalt/Chromium/Starboard. Prioritize a **working signed APK and physical playback** ahead of cosmetic, provider and display enhancements. Compare products only with matching devices, network, video, feature settings and repeatable measurements. A feature contract, passing portable tests or asset in an APK is not proof of runtime activation.

### Verified starting point

- The current Cobalt release, DEPS, and coupled toolchain are recorded in [upstream.lock](../engine/cobalt/upstream.lock). Rust `1.100.1`, adblock-rust `0.13.6`, and NDK `r28` are declared pins. Revalidate the patch series and integrated build for every upstream pin update.
- Native Rust network filtering and isolated Cobalt URLLoaderFactory/redirect patch exist. The shipped [default-rules.txt](../engine/content-filter/lists/default-rules.txt) holds only production rules: 10 network block rules, 4 safelist exceptions and 6 TV cosmetic selectors. It has not been checked against captured device traffic, so its coverage is not demonstrated. The synthetic `.invalid` fixtures are in [verification-rules.txt](../engine/content-filter/tests/fixtures/verification-rules.txt) and are used only by tests. `verify-docs-and-locks.mjs` and the Rust tests reject any fixture rule in the shipped list.
- The locally bundled feature runtime is packaged and digest-checked; document-side event binding exists. The PR evidence explicitly leaves **native delivery into an authorized document and device playback unverified**.
- `BridgeGuard` checks context values passed to it; origin/frame trust must be established and enforced by the **native** Cobalt boundary, not just caller-supplied JavaScript.
- The Android settings entry in the native patch is keyed to MENU/SETTINGS; it is not yet proven accessible using only D-pad, Select and Back. Full Cobalt APK, signing, account/phone pairing and physical device performance remain unverified.

## P0 — produce the first trustworthy usable APK

| Work | Concrete implementation | Pass evidence |
|---|---|---|
| Complete engine build | Clean official `gclient sync`, GN/Ninja `cobalt_apk`, deterministic package and verified manifest on sufficiently provisioned trusted host; keep upstream DEPS coordinated | Actual signed APK, SHA-256, full build logs, ABI, tested install |
| Activate local runtime | Load bundled script **locally** only into the authorized top-level TV document through a reviewed Cobalt integration point; no CDN, MITM CA, CSP weakening, global JSON/fetch overrides | Authorized document activation test, rejected origin/frame tests, device playback |
| Device identity and controls | TV launcher banner/intent, focusable settings reachable with D-pad/Select/Back, Home/resume, audio focus, media session, account flow without credential logging | Installation, navigation video/audio, login/pairing and lifecycle recordings |
| Secure native bridge | Native-verified origin/frame/document and typed operation schema, strict `settings.write` allowlist, no APK install/open URL arbitrary privilege | C++/Mojo tests for hostile documents, malformed input, revoked sessions |
| Functional local blocker | Create **independently authored, authorized** real-network fixtures and rule corpus; preserve ABP exceptions, redirects and disabled-mode no-op; fail open on uncertain traffic | Fixed positive/negative/false-positive corpus, playback unaffected, measured matching latency |
| Rule startup and reproducibility | APK asset must be loadable on device; no dependence on developer host absolute paths; persisted enabled setting applied before first request; known-good fallback | Cold restart with offline rules, disabled state before first navigation, checksum and rollback checks |
| Licensing and release | Exact source/SBOM inventory (GPL-3.0-only original code, MPL-2.0 covered third-party files, upstream components, prior Apache-2.0 rule grants); owner-controlled signing, permission audit | Third-party notices, corresponding source obligations satisfied, verified signing identity |

**Gate 0:** On a real TV, a clean-installed signed APK launches, navigates and plays authorized content with audio, remote-only settings, seek, Home/resume and no privileged bridge escape. Do not declare the gate met from CI alone.

## P1 — achieve feature parity without fragile global patches

| Capability | Native-first approach | Essential regression |
|---|---|---|
| SmartSpeed | Existing typed/session-owned media-event adapter and `HTMLMediaElement.playbackRate`; restore defaults on replacement, validate supported rates and pitch | Rate changes across seek, pause, rebuffer, video change |
| SmartSkip | Existing modular session scheduler; only enable documented SponsorBlock API when provider rights and privacy review complete; hash-prefix queries, cache keyed by category policy, abort stale requests, no traffic disabled | Mixed categories, overlapping intervals, undo, playback speed, stale session |
| ClearView | Existing module; on-screen/focused-card prioritized metadata, in-flight dedupe, TTL/LRU and original-title/thumb fallback; provider review first | Rapid D-pad navigation, network outage, enabled/disabled telemetry |
| Response filtering | **Feasibility experiment only** for one authorized, fixture-controlled JSON endpoint in Cobalt's streaming response path; preserve CSP, TLS, DRM and content integrity | bounded byte size/time, decompression/streaming semantics, fail-open, playback comparison |
| Playback quality and codec | Use actual stream/player capabilities and profiles, avoid UA/device-name capability guesses, preserve audio and adaptive fallback | 720p/1080p/4K where available, AVC/VP9/AV1, SDR/HDR, unavailable codec |
| Captions, queue, chapters | Typed event-based controls, persistent subtitle language/style and clear focus; avoid private service internals unless unavoidable and reviewed | Caption language, timing, resume, queued end-of-video and remote usability |
| TV interface and accessibility | Minimal settings panel over the unchanged TV client, inverted focused rows; TV-safe typography/spacing, key repetition, screen reader labels and localization | Focus never lost, no touch-only actions, readable at viewing distance |

**Gate 1:** Key features work on real TVs, survive navigation/lifecycle, and have measured fallback behavior. Do not turn optional online providers on by default without the license/privacy review.

## P2 — advanced native capabilities only after the baseline

- **Auto frame rate:** use actual decoded-frame metadata and official Android TV `Surface.setFrameRate` semantics; respect system settings and seamless-change capability, deduplicate mode requests and restore original display behavior. Read-back or record unsupported instead of claiming AFR.
- **PiP and mini-player:** decide from device/package capability and Android TV restrictions. Do not misrepresent package category or claim PiP from a CSS-only mini player.
- **Phone pairing / DIAL:** test official activation and TV-code flows first. DIAL discovery requires an explicitly authorized protocol use, bounded local sockets, identity privacy, and no assumption of Google Cast certification.
- **Update UX:** detect signed GitHub Releases, verify owner signing key and SHA-256, enforce anti-downgrade; version 1 notifies/links only; no webpage-exposed APK installation.
- **Adaptive resource budgets:** bounded concurrent fetches, cancellation, startup/idle CPU tracking, memory-pressure callbacks; no periodic work merely to appear responsive.

## Dependency renewal and security policy

- Daily stable-version monitoring is only **discovery**. The weekly resolver currently exports candidate npm/Cargo patches; it does not integrate them into `main`. Promote exact updated `package-lock.json`/`Cargo.lock` only after peer/API/ABI checks, affected tests and reviewed PR.
- Advance Cobalt + Chromium + V8 + DEPS + Android NDK + GN/Ninja/depot_tools as **one coordinated upgrade**. Current release candidate `27.lts.21` needs rebase, full source compile and documented changes before adoption.
- Revisit the disabled ARM64 BTI setting with verified compiler/libstd notes and linker output; **do not reduce security as a permanent compatibility workaround**.
- Require a security-reviewed, signed rule-data channel only after offline rule validation. No remotely sourced executable scripts or MITM trust anchors.

## Measured competitive acceptance — proposed targets, not achieved

Same TV/firmware/account/quality/network/content and repeatable cold/warm runs; include at least two materially different SoCs and one low-RAM device.

| Dimension | Measurement and acceptance proposal |
|---|---|
| Reliability | 8-hour playback soak with zero crashes/ANRs; record video/audio stall and recovery |
| Functional coverage | Test every advertised user-facing setting on a physical TV; zero unresolved P0 functional defects |
| Remote navigation | All primary features accessible using directional, Select and Back; zero focus traps |
| First frame / start | Compare median and p95 over >=20 cold and warm runs; target no regression and evidence-based improvement |
| Performance | PSS, idle CPU, input latency, dropped frames and buffering; seek improvements before claiming lower memory/CPU |
| Blocking correctness | Explicit corpus of matching, exceptions, redirects, authorized ad-like requests and legitimate media; report false positives/negatives |
| Privacy/security | No external executable code, CA-based TLS interception, CSP weakening or web-exposed installation; zero provider traffic disabled |
| Maintainability | Exact source/lock pins, reproducible patch application, successful affected and full release checks, single-owner lifecycle |

**Gate 2:** Release only after the exact artifact is signed, installed, device-matrix validated, source/license inventory completed and independently comparable measurements recorded.

## Execution rule

Work in coherent vertical slices: (1) build/activate/test first APK; (2) fix verified security, settings and real rule corpus issues; (3) deliver provider features and advanced media with actual hardware validation. Avoid a PR per minor issue or further speculative frameworks. Record actual SHA, test evidence, gaps and removal conditions. References: [Android TV quality](https://developer.android.com/docs/quality-guidelines/tv-app-quality), [Android display settings](https://developer.android.com/training/tv/playback/adjust-display-settings), [official Cobalt releases](https://github.com/youtube/cobalt/releases), [SponsorBlock API](https://wiki.sponsor.ajay.app/w/API_Docs), [DeArrow API](https://wiki.sponsor.ajay.app/w/API_Docs/DeArrow).
