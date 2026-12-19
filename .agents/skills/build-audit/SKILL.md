---
name: build-audit
description: Audit and optimize Cobalt, CI, container, dependency cache and APK publication changes using verified upstream contracts and targeted tests.
---

# Build audit

1. Establish the actual remote branch, HEAD, open PR and merge base. Read applicable governance, precise-coding, code-quality, testing-discipline and runtime-evidence-optimization skills.
2. Trace dispatch inputs through workflow conditions, environment, shell scripts, toolchain, GN targets, Ninja, APK and artifact publication. Check all supported platform/configuration combinations; reject unsupported combinations explicitly.
3. Consult official documentation and the exact pinned upstream implementation. Check stable releases and compatibility before updating pins. Do not infer support from a newer version alone.
   - https://docs.github.com/en/actions/reference/security/secure-use
   - https://docs.github.com/en/actions/reference/limits
   - https://docs.docker.com/build/cache/backends/
   - https://chromium.googlesource.com/chromium/tools/depot_tools/
   - https://developer.android.com/tools/apksigner
4. Record confirmed defects with file, invariant and reproduction; separate hypotheses. Prefer one coherent patch. Check cache keys, isolation, ownership, concurrent writers, invalidation, disk budgets, timeout propagation and failure cleanup. Never delete shared caches indiscriminately.
5. Validate changed shell scripts with bash -n and ShellCheck when available; workflow with actionlint; Python with compilation and targeted unit tests. Use existing repository tests first. Test cold and warm builds separately when changing caching. Verify APK manifest, ABI, digest and signing policy before release.
   CI path routing fails closed: a changed path that no routing rule names runs every check. When adding a directory or generator, route it to the checks that read it; `tests/unit/ci-routing.test.ts` runs the router from `ci.yml`.
6. Measure setup, sync, configure, compile, peak disk, cache hits and total time under comparable conditions. Do not claim faster builds without measurements.
7. Inspect final diff for dead code, duplicated work, credentials, untrusted input interpolation, permissions and accidental changes. Keep public documentation limited to official sources and required attribution.
8. Publish to a review branch, verify remote HEAD and open PR after writing. Report actual commands/results, missing validation and remaining blockers. Never equate a successful commit with a passing CI run. Do not merge without owner authorization.

## Engine dispatch
For a release candidate, verify that package.json and its lock agree and that the candidate version exceeds the latest published version before dispatch. A 0.1.7 build after publication needed a second build at 0.1.8. Compare against the last successful engine SHA when main is already merged.

Before dispatching `cobalt-engine`, run `node tooling/plan-validation.mjs` and follow the [engine dispatch policy](../../../docs/BUILD.md#engine-dispatch-policy). Dispatch once per closed, pushed batch whose local checks pass. A verified failure motivated this rule: runs dispatched mid-batch, then cancelled and re-dispatched for small edits, discarded hours of build time.

## Evidence ledger
Record baseline SHA, official source and revision, confirmed defect, changed files, executed checks and outcomes, unexecuted checks with reason, remote SHA and PR. Reuse evidence for unchanged code; rerun affected gates only. Update this skill when a verified failure exposes a missing invariant.

GitHub Actions caches (including the sccache GHA backend) are readable only from the branch that wrote them and from the default branch. Compare hit rates across runs only on the same branch scope, and seed `main` after engine merges. For budgeted Cobalt builds, the build tool must get enough SIGINT grace to write its state; a SIGKILL (exit 137) leaves no trustworthy resume point. Resuming a saved `out/` after a fresh sync requires pinned source timestamps and identical inputs: pinned timestamps hide content changes, so verify commit and lock digest before restoring, and archive `out/` in a format that keeps nanosecond mtimes.

Do not link a Rust staticlib into a binary that already carries Chromium's Rust std: both define `rust_eh_personality`. Link it into its own shared library with a version script that exports only its C ABI (ADR 0003), and verify the dynamic exports. If an archive must ever be rewritten for a foreign architecture, use the pinned LLVM binutils and verify the result with `llvm-nm`: GNU `objcopy` on an x86-64 host skips ARM64 members it cannot parse and still exits 0.

For assets opened through OpenApkAsset, test the final APK entry path, storage method and digest against the runtime contract. When updating `engine/cobalt/upstream.lock` or `engine/cobalt/patches/*`, always verify the dereferenced tag commit SHA (`git ls-remote` / `FETCH_HEAD^{commit}`) and run sequential `git apply --cached` across every entry in `SERIES` against `git read-tree <commit>` before dispatching CI. If a patch changes shared context in a file touched by later patches, update those downstream hunks in the same change. Host tooling checks use a synthetic tree and do not prove that the real patch series applies.

For Android resource changes in a patch, keep each `android_resources` `sources` list equal to the files in its resource directories: Chromium's `prepare_resources.py` fails on any file a target does not list. A file taken out of a list is deleted in the same patch, with `git diff --full-index` so `git apply` can verify and delete a binary blob without embedding it; a new file is added to the list. `tests/unit/engine-patch-resources.test.ts` enforces this for the whole series. A verified failure motivated this rule: patch 0002 unlisted the upstream PNG icon and banner without deleting them, and the gold build failed 20 minutes in (run 48220996562). Vector resources are only compiled by `aapt2` in the engine build; if `aapt2` is not available locally, record it as unverified.

For Android Java changes, compile the owning Java target and run the APK Java direct-dependency validator. Javac can resolve classes from the transitive classpath that the APK validator requires as direct dependencies. Preserve the missing class and GN dependency suggestion in the failure annotations.

npm 12 prints a single-field `npm view --json` as a one-element array; normalize it before reading a version. Regenerate `package-lock.json` only with the Node.js and npm releases in `package.json` `engines`; CI installs that npm (`npm install -g npm@<version>`) in every job that runs npm, and the freshness report flags a mismatch. A verified failure motivated this rule: npm 10 (Node 22) rewrote the npm 11 lockfile and dropped every `libc` field of the platform binaries, a change unrelated to the requested update. A dependency refresh must change only the versions, `resolved` and `integrity` of the packages it updates.
- Release drafts: `release-apk` must release a gold run built from the commit it runs on (main HEAD). A draft targeting an older main commit whose workflow files differ was refused with HTTP 403 "Resource not accessible by integration" even with `contents: write` (run 48432803007); after any merge to main, build again before releasing.

Review the development watch alongside stable releases, every entry rather than the newest five: each LTS commit after the pin, each main commit the upstream fix watch lists for patched files and Android TV playback code, and each commit on the matcher's development branches. Record per commit whether it applies to this APK (Android TV, ARMv7, non-Evergreen, features on by default) and why. Trace related upstream changes to the pinned revision and reproduce the affected path before adopting a fix. Keep experimental code out of production and distinguish upstream measurements from local results. Test published point releases between minor tags and check open upstream fixes when the pinned matcher reproduces a failure missing from both tracked branches.

GN checks literal includes inside platform guards. For sources shared with host tests, keep platform-only includes in a translation unit listed under the same GN condition as its dependency. Check both toolchains (run 49137163234 failed on a guarded Starboard include).

Start with missing or partial comparisons and group platform packages by source revision. Record the affected module, observed symptom, reproduction and decision. A repository commit count cannot establish APK impact. For recycled TV tiles exercise child replacement both during and after lookup, including cleanup and the request count.
