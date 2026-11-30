# TizenTube reference audit

Reference: https://github.com/reisxd/TizenTubeCobalt/tree/295b61e59a11716d0e2050a018b0ae7ac2b90c90 (2026-10-16); release 2.0.3; Cobalt 27 LTS. This is a design reference only.

## Verified static observations
- document.cc lines ~4010–4050 injects an unpinned remote userscript from jsDelivr in Document::ImplicitClose(), appends epoch timestamp, then issues a separate HEAD request. The fragment checks HTML document but has no explicit origin/main-frame check. Risks: mutable remote code, cache reuse loss, external availability and engine coupling. Local versioned assets and isolated lifecycle solve these design problems. No exploit or quantified latency has been demonstrated.
- H5vccTizenTube IDL exposes installation from URL, version/architecture, frame rate, PiP, user agent, feature detection and dialog methods. SecureContext alone is not authorization; full bridge exploitability remains unverified.
- Prior audit observed autoroll_main scheduled trigger disabled; not proof of missing security patches. Maintain independent upstream tracking.
- Prior audit recorded APK download sizes ~80.57 MB ARM and 153.05 MB ARM64; verify release artifacts again before benchmarking.
Sources: https://github.com/reisxd/TizenTubeCobalt/blob/295b61e59a11716d0e2050a018b0ae7ac2b90c90/third_party/blink/renderer/core/dom/document.cc#L4005 ; https://github.com/reisxd/TizenTubeCobalt/commit/cf3177ff1d193db35edddc7780abf5dede676db7 ; https://github.com/reisxd/TizenTubeCobalt/blob/main/third_party/blink/renderer/modules/cobalt/h5vcc_tizen_tube/h_5_vcc_tizen_tube.idl

## Second repository
https://github.com/reisxd/TizenTube/tree/f99945a84ff767bf14ad8c1146e8e3fd49a3d628/mods
Prior audit identified Chrome 47 build target, legacy polyfills, eager module initialization, 100 ms player/quality polling and 500 ms AFR polling, persistent player references, version inequality comparison, external updater, text-derived frame rate and fixed highres fallback. Treat as static observations from prior review, not measured regressions; verify exact revision before implementation. Some legacy compatibility is intentional. Implement original typed event-driven modules, capability-based quality, semantic version checks and signed release distribution.

## Open user reports (not independently reproduced)
P0: video freezes while audio continues; silent session after TV boot; VP9 4K SDR red tint; connection crash.
P1: preview/UI freezes; slow thumbnails; seek needs pause; cold-start deep link lost; AFR ineffective on Fire TV; missing glyphs; false CDN warnings.
P2: linked independent settings; playlist hide-watched inconsistency; collaborator channel navigation; missing menu options.
Source: https://github.com/reisxd/TizenTubeCobalt/issues
Do not attribute these to a particular layer without reproduction.

## Remaining evidence
Full upstream differential, patch inventory, transitive dependency/CVE audit, APK signatures, full issue inventory, hardware playback/DRM and benchmarks are not completed. Prior tree retrieval was partial. No third-party code copied into this repository.
