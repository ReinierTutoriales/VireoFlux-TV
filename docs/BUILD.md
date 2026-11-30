# Build and maintenance

Keep product repository small; fetch verified official engine source or supported prebuilt runtime using exact revision, integrity metadata and toolchain lock after viability test. Maintain patch series with rationale and upstream removal condition. Avoid vendoring a full Chromium tree.

## CI routing
Documentation -> document validation; TypeScript -> typecheck/lint/unit/package; Kotlin -> lint/unit/affected build; resources -> validation/package; bridge -> native build and integration; engine change -> affected GN/Ninja build and regression; engine update/release -> full integration and release gates. Dependency graph must include transitive effects. Required aggregate check always reports pass/fail, including skipped jobs; no path-filter deadlocks.
Cache immutable artifacts keyed by engine revision, patches, ABI, toolchain and build flags. Use incremental builds, Gradle build/configuration cache where compatible; cancel superseded non-release runs. Never share signing secrets with untrusted PRs. Verify tool versions and pin Actions by reviewed SHA.
Tools to evaluate: Android Lint, tsc, ESLint, Vitest, Clang-Tidy, ASan, Perfetto, Macrobenchmark, Baseline Profiles, CodeQL, Dependabot, SBOM tooling. Introduce only with demonstrated need.
Release signing keys remain owner-controlled; verify signature and hashes, semantic version comparison, anti-downgrade, explicit user approval for installation. No actual CI workflow until build structure is selected; avoid meaningless green jobs.

Official sources: https://github.com/youtube/cobalt ; https://developers.google.com/youtube/cobalt/docs/overview ; https://developer.android.com/tv ; https://developer.android.com/topic/modularization ; https://developer.android.com/studio/build/optimize-your-build ; https://developer.android.com/reference/android/media/MediaCodec ; https://perfetto.dev/
