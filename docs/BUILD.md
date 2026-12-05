# Build and maintenance

Keep product repository small; fetch verified official engine source or supported prebuilt runtime using exact revision, integrity metadata and toolchain lock after viability test. Maintain patch series with rationale and upstream removal condition. Avoid vendoring a full Chromium tree.

## CI routing
Documentation -> document validation; TypeScript -> typecheck/lint/unit/package; Kotlin -> lint/unit/affected build; resources -> validation/package; bridge -> native build and integration; engine change -> affected GN/Ninja build and regression; engine update/release -> full integration and release gates. Dependency graph must include transitive effects. Required aggregate check always reports pass/fail, including skipped jobs; no path-filter deadlocks.
Cache immutable artifacts keyed by engine revision, patches, ABI, toolchain and build flags. Use incremental builds, Gradle build/configuration cache where compatible; cancel superseded non-release runs. Never share signing secrets with untrusted PRs. Verify tool versions and pin Actions by reviewed SHA.
Tools to evaluate: Android Lint, tsc, ESLint, Vitest, Clang-Tidy, ASan, Perfetto, Macrobenchmark, Baseline Profiles, CodeQL, Dependabot, SBOM tooling. Introduce only with demonstrated need.
Release signing keys remain owner-controlled; verify signature and hashes, semantic version comparison, anti-downgrade, explicit user approval for installation.

Official sources: https://github.com/youtube/cobalt ; https://developers.google.com/youtube/cobalt/docs/overview ; https://developer.android.com/tv ; https://developer.android.com/topic/modularization ; https://developer.android.com/studio/build/optimize-your-build ; https://developer.android.com/reference/android/media/MediaCodec ; https://perfetto.dev/

## Pinned Cobalt environment and scripts
The official Android TV source build uses the release and commit in [upstream.lock](../engine/cobalt/upstream.lock), [ADR 0001](adr/0001-runtime-selection.md), and [ADR 0002](adr/0002-cobalt-androidtv-integration-and-security.md):
- `bash tooling/fetch-cobalt.sh` — fetches and verifies all pinned upstream Cobalt blob hashes in `.work/cobalt/src`.
- `bash tooling/sync-cobalt.sh --bootstrap-only` — fetches pinned Chromium `depot_tools` (`4a978d8f1f3567d5bd729aec018bfc345a14e1cd`), bootstraps bundled Python 3, writes `.work/cobalt/.gclient` (`target_os = ["android"]`), and runs `gclient validate`.
- `bash tooling/sync-cobalt.sh` — runs shallow `gclient sync` + `gclient runhooks` at the exact Cobalt revision after verifying >= 55 GiB free disk.
- `bash tooling/build-cobalt.sh --platform android-arm64 --build-type qa` — configures GN with `--no-rbe` (rejecting upstream's broken Android `debug` config), applies any patches listed in [SERIES](../engine/cobalt/patches/SERIES), builds `cobalt_apk`, and emits `vireoflux-artifact-manifest.json` with APK SHA-256.
- [Dockerfile](../engine/cobalt/Dockerfile) — reproducible Linux build image pinned to upstream's `marketplace.gcr.io/google/debian12@sha256:be15f84c44c4ee68b4f187128f0278df1b0f424c04fb5f08b098967d5b896388` with `sccache` and without Google internal RBE dependencies.

## Owned local module toolchain and CI workflows
- Node.js `>=26.14.0` (active LTS), `typescript@7.0.2`, `oxlint@1.96.0` with `oxlint-tsgolint@7.0.2009`, `vitest@5.1.2`, and `esbuild@0.28.2` (`target: chrome138` matching Cobalt 27's Chromium `138.0.7204.311` / V8 `13.8.258.54`).
- Full native and container APK builds require Node.js >=26.14.0 and npm on the Linux host. `package.json` `allowScripts` denies dependency install scripts; esbuild resolves its platform binary from its optional dependency without its `postinstall`. The build compiles the locked local modules once and packages the bundle and digest manifest under `assets/vireoflux/modules/`. The final artifact verifier checks both assets. The runtime bridge patch verifies the packaged bundle before activating it in the authorized top-level TV document. Validate activation with the integrated APK.
- Run `npm run check` to execute `verify-docs-and-locks.mjs`, `tsc --noEmit`, `oxlint --type-aware`, `vitest run`, and deterministic local module bundling (`dist/modules/vireoflux-modules.js` + `manifest.json`).
- `.github/workflows/ci.yml` routes documentation/lock checks, shell checks, Cobalt CLI guardrails, and TypeScript lint/test/bundle checks with SHA-pinned Actions and a required `ci-gate` aggregate status check.
- `.github/workflows/cobalt-engine.yml` provides manual (`workflow_dispatch`) Cobalt Android TV bootstrap, GN configuration, and `sccache`-backed `cobalt_apk` builds. It calls `.github/workflows/cobalt-engine-job.yml` once per segment. A `full-apk` build that exhausts its budget saves `out/` and continues in up to four chained 6 hour segments on hosted runners. The saved state is valid only for the same commit and `upstream.lock` digest. sccache entries are scoped by branch: a branch reads its own entries and those of `main` only. After an engine change merges, dispatch `full-apk` once on `main` so that later branches start from a warm cache. Every verified APK also gets `vireoflux-apk-size.json`, uploaded with the artifact and shown in the job summary. For each component it lists the files, the bytes stored in the APK and the uncompressed bytes. Components are each native library for the APK's ABI, `*.pak` resources, `classes*.dex`, Android resources, `assets/vireoflux`, other assets and `META-INF`. Compare sizes only between builds of the same `build_type`: `devel` does not set `is_official_build`, so it has no ThinLTO, no R8 shrinking and no unused-resource stripping, while `qa` and `gold` set it. See [integrated build validation](VALIDATION.md#integrated-build-validation).

## Engine dispatch policy

A `full-apk` run takes hours. Dispatch it only when a closed batch needs an APK, never after each edit.

1. Run `node tooling/plan-validation.mjs` (base `origin/main`). It lists the local checks for the changed files and classifies the APK impact:
   - `none`: documentation, tests, CI routing and test fixtures. Do not dispatch.
   - `rules`: only `engine/content-filter/lists/`. Do not dispatch. After merge, the `fluxshield-rules` workflow signs and publishes the list, and TVs activate it without a new APK ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md)).
   - `bundle`: `core/`, `modules/`, the npm lock or the bundler. The APK changes only in its packaged module bundle. Dispatch only when the batch needs device validation.
   - `native`: patches, `upstream.lock`, FluxShield sources and trust anchors, engine build scripts and engine workflows. The engine must rebuild before any device validation.
2. Run the listed local checks and fix every failure before any dispatch.
3. Close the batch: commit, push and confirm the script reports `Ready to dispatch.`
4. Dispatch once per batch. Edits made while a run is building go to the next batch: do not cancel or re-dispatch a run for them.
5. To check whether an installed APK is still current, pass the commit it was built from: `node tooling/plan-validation.mjs --base <apk-commit>`.
6. After a `native` change merges, dispatch `full-apk` once on `main` to seed the shared cache (see above).

CI writes the same plan into the `route-changes` job summary of every pull request.

## Native Content Engine library and Cobalt GN integration

`engine/content-filter` builds a static library with a C ABI around Brave `adblock-rust` 0.13.6, packaged as its own shared module, with Rust 1.100.1 and a locked dependency graph (`adblock = "=0.13.6"`, `sha2 = "=0.11.2"`). The matcher verifies UTF-8 rule text against a trusted 32-byte SHA-256 digest and evaluates network requests with the initiator URL, ABP resource type, and HTTP method.

To reproduce the standalone Android NDK r28 link check on Linux x86-64, run `bash tooling/check-content-filter-android.sh /path/to/android-ndk-r28 [arm64-v8a|armeabi-v7a]`. The default is `arm64-v8a`. Install the corresponding Rust target (`aarch64-linux-android` or `armv7-linux-androideabi`). The NDK (`28.0.13004108`) links `libvireoflux_content_filter.so` and an API 24 `network_smoke` executable against it in `engine/content-filter/target/<rust-target>/release/module`, and checks that the module exports exactly the functions in `content_filter.h` ([ADR 0003](adr/0003-fluxshield-shared-module.md)). The same check runs on the host with `bash tooling/check-content-filter-module.sh c++ nm target/release/libvireoflux_content_filter.a target/module x86_64 1 -pthread` from `engine/content-filter`. Full integration into `libchrobalt.so` and device execution are separate validation gates.

Browser integration against the pinned Cobalt release is maintained in the isolated [0001-vireoflux-content-engine.patch](../engine/cobalt/patches/0001-vireoflux-content-engine.patch) listed in [SERIES](../engine/cobalt/patches/SERIES):
- `cobalt/browser/vireoflux_content_engine` links `libvireoflux_content_filter.a` into the separate `libvireoflux_content_filter.so` module ([ADR 0003](adr/0003-fluxshield-shared-module.md)), which exports only the C ABI, for the active target ABI (`aarch64-linux-android` on `android-arm64`, `x86_64-unknown-linux-gnu` on host unit tests), stages [default-rules.txt](../engine/content-filter/lists/default-rules.txt) after verifying [default-rules.sha256](../engine/content-filter/lists/default-rules.sha256), and packages `assets/vireoflux/default-rules.txt` uncompressed in `coat_assets`. The host GTests stage the test-only [verification-rules.txt](../engine/content-filter/tests/fixtures/verification-rules.txt) with the same script (`stage_verification_rules`, `testonly`), so fixtures never reach the APK. `LoadsBundledProductionSnapshot` covers the packaged snapshot.
- `CobaltContentBrowserClient::WillCreateURLLoaderFactory` interposes `FilteringURLLoaderFactory` via `URLLoaderFactoryBuilder::Append()` without modifying `CobaltTrustedURLLoaderHeaderClient`, CSP, CORS, TLS, or Starboard/Widevine DRM. Both initial requests and every HTTP redirect hop (`OnReceiveRedirect` / `FollowRedirect`) are evaluated; blocked loads complete with `net::ERR_BLOCKED_BY_CLIENT` before `FollowRedirect` is issued, and failed snapshot updates preserve the active generation.
- `MainActivity` exposes an Android TV Settings dialog (`KEYCODE_MENU` / `KEYCODE_SETTINGS` on `ACTION_UP`) backed by `SharedPreferences` and `CobaltContentBrowserClient` JNI (`isContentEngineEnabled` / `setContentEngineEnabled`).
- Run `bash tooling/build-cobalt.sh --platform android-arm64 --build-type devel --symbol-level 0 --content-engine-tests` to compile the ARM64 targets/JNI/assets and execute the host C++ Mojo + `adblock-rust` end-to-end GTest suite (`vireoflux_content_engine_unittests`). Cosmetic filtering and remote list updates remain separate future work.
