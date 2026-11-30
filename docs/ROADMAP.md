# Roadmap and requirements

All implementation items are pending. Documentation is not implementation. Follow [Engineering guide](ENGINEERING-GUIDE.md) for sequencing and boundaries.

## P0 — foundation
- [x] Identify latest published stable official Cobalt release and pin exact SHA and upstream toolchain references (security policy review pending).
- [ ] Review official upstream integration points and justify each owned engine patch in an ADR.
- [x] Select official Android TV source-build path from upstream build-flavours documentation; Evergreen is not enabled for that configuration.
- [ ] Execute official dependency sync and clean build; validate playback, service authorization, security, maintenance cost and performance.
- [ ] Build minimal Android TV runtime with independent identity, D-pad, intents, permissions, audio/video and lifecycle; establish baseline metrics.
- [ ] Establish CI, licensing inventory, signing and regression infrastructure.

## P1 — reliable product
- [ ] Implement functional contracts from [FEATURES.md](FEATURES.md): SmartSpeed, general Content Engine feasibility, SmartSkip and ClearView, with provider authorization and licensing gates. Evaluate portable owned filtering components before selecting native integration.
- [ ] Original local modules; typed events, restricted bridge, settings migration, module disposal.
- [ ] Adaptive quality and codec selection; playback speed, resume, queue, chapters, seek, buffering and recovery.
- [ ] Automatic display frequency, HDR/colorimetry, audio focus, media session, PiP only for supported and authorized use cases.
- [ ] Subtitles, styles, persistence, accessibility, multilingual text.
- [ ] TV navigation, AMOLED theme, native settings, customization, content preferences including Shorts visibility where authorized.
- [ ] Local diagnostics, adaptive memory/cache, resource release, network recovery.
- [ ] Optional SponsorBlock/DeArrow integrations only after policy, licensing and privacy review; no required external service.
- [ ] Export/import settings, signed updates with downgrade protection, independent release distribution.

## P2 — optimization and release
- [ ] Optional local discovery only after supported use case, authorization, bounded networking and lifecycle tests.
- [ ] Compare cold/warm launch, first frame, RAM/PSS, CPU, frame drops, network requests and APK size.
- [ ] Cover ARM64 and ARM32 if supported, Android TV/Google TV across supported APIs, 1–2 GB RAM and diverse NVIDIA/Realtek/Amlogic/MediaTek hardware.
- [ ] Close P0/P1 regressions with evidence; publish only after release gates.
