# Roadmap and requirements

Follow [Engineering guide](ENGINEERING-GUIDE.md) for sequencing and boundaries. Only items backed by committed code and executed checks are marked complete; full Chromium/Cobalt C++ APK compilation and physical Android TV hardware validation remain pending.

## P0 — foundation
- [x] Identify latest published stable official Cobalt release and pin exact SHA and upstream toolchain references (see [upstream.lock](../engine/cobalt/upstream.lock)).
- [x] Review official upstream integration points and justify future owned engine patches in [ADR 0002](adr/0002-cobalt-androidtv-integration-and-security.md) (`--no-rbe`, release `debuggable=false`, strict `JavascriptInjector` origin allowlist, `com.reiniertutoriales.vireofluxtv` manifest identity, `CobaltContentBrowserClient` filtering boundary).
- [x] Select official Android TV source-build path from upstream build-flavours documentation; Evergreen is not enabled for that configuration.
- [ ] Execute full official dependency sync (`gclient sync`) and clean `cobalt_apk` build; validate playback, service authorization, security, maintenance cost and performance on hardware. (`tooling/fetch-cobalt.sh`, full `tooling/sync-cobalt.sh` at `2696eee848323a48fb4812923b61f63e7ed94409`, GN `gn gen --check` (`36,512` Ninja steps for `android-arm64` / `devel`), and Android TV short smoke targets are verified; that evidence covers the earlier baseline. See [integrated build validation](VALIDATION.md#integrated-build-validation) for the current gate.)
- [ ] Build minimal Android TV runtime with independent identity, D-pad, intents, permissions, audio/video and lifecycle; establish baseline metrics.
- [x] Establish path-aware CI (`.github/workflows/ci.yml` with SHA-pinned Actions and aggregate `ci-gate`), manual Cobalt engine workflow (`.github/workflows/cobalt-engine.yml`), and automated regression test runner; APK signing and full Chromium SBOM remain pending clean APK build.

## P1 — reliable product
- [x] Implement portable owned TypeScript core and functional module contracts from [FEATURES.md](FEATURES.md) and [DIRECTIVE.md](DIRECTIVE.md): `FluxCore` (`VireoFluxRuntime`, `activateTvDocument`), `FluxCommand`, `FluxSettings` (schema v3), `FluxBridge`, `FluxPlayback` (`PlaybackStateMachine`, `SmartSpeedModule`), `FluxSkip` (`SmartSkipModule`), `FluxClarity` (`ClearViewModule`), `FluxShield` (`ContentFilterCoordinator`), `FluxDisplay`, `FluxCaptions`, `FluxConnect`, `FluxUI` (AMOLED D-pad/Select/Back settings), and `FluxUpdate`, compiled into deterministic `dist/modules/vireoflux-modules.js` (`chrome138` target) with unit and regression coverage.
- [ ] Integrate **Content Engine** (`FluxShield`) and **FluxBridge** into the Cobalt browser process using Brave `adblock-rust` as the native matcher. (Isolated GN/C++/Mojo adapter `cobalt/browser/vireoflux_content_engine`, redirect-aware `FilteringURLLoaderFactory`, SHA-256-verified bundled `default-rules.txt`, Android TV Settings toggle, ARM64 static linkage, host Mojo GTest suite `vireoflux_content_engine_unittests`, and [0004-vireoflux-runtime-bridge.patch](../engine/cobalt/patches/0004-vireoflux-runtime-bridge.patch) origin-restricted `JavascriptInjector` + SHA-256-verified local bundle activation are implemented; full integrated `cobalt_apk` artifact and Android TV hardware playback remain pending.)
- [ ] Validate the Content Engine offline baseline, SHA-256 snapshot updates and rollback, bounded concurrent matching and cache behavior, and non-executable cosmetic filtering. Measure filtering latency, allocations and PSS on target devices. Use [FEATURES.md](FEATURES.md#content-engine) and [VALIDATION.md](VALIDATION.md#functional-acceptance) for acceptance. (Host-verified: fail-open player-response pruning in the Content Engine and false-positive guards for the TV player, API, artwork and media requests. The bounded Cobalt response hook and its GTests are implemented in patch 0001; the native CI run and device validation are pending. See [FluxShield response pruning](VALIDATION.md#fluxshield-response-pruning).)
- [x] Original local modules; typed events, restricted bridge validation, settings schema v3 migration, deterministic module disposal.
- [ ] Adaptive quality and codec selection; playback speed, resume, queue, chapters, seek, buffering and recovery validated on Android TV hardware.
- [ ] Automatic display frequency, HDR/colorimetry, audio focus, media session, PiP only for supported and authorized use cases.
- [ ] Subtitles, styles, persistence, accessibility, multilingual text. (Host-verified: settings persist through Web Storage with in-memory fallback, and the FluxShield row rolls back when native does not confirm the write; relaunch persistence on Android TV hardware is pending. See [regression matrix](VALIDATION.md#regression-matrix).)
- [ ] TV navigation, AMOLED theme, native settings, customization, content preferences including Shorts visibility where authorized.
- [ ] Local diagnostics, adaptive memory/cache, resource release, network recovery.
- [ ] Optional SponsorBlock/DeArrow live enablement only after policy, licensing and privacy review (both modules default to `enabled: false` with zero provider traffic).
- [ ] Export/import settings, signed updates with downgrade protection, independent release distribution.

## P2 — optimization and release
- [ ] Optional local discovery only after supported use case, authorization, bounded networking and lifecycle tests.
- [ ] Compare cold/warm launch, first frame, RAM/PSS, CPU, frame drops, network requests and APK size.
- [ ] Cover ARM64 and ARM32 if supported, Android TV/Google TV across supported APIs, 1–2 GB RAM and diverse NVIDIA/Realtek/Amlogic/MediaTek hardware.
- [ ] Close P0/P1 regressions with evidence; publish only after release gates.
