# ADR 0003 — FluxShield as a separate native module

Status: accepted. Engine workflow: [content-engine-tests run 47390542686](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47390542686) and [full-apk run 47391963356](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47391963356) passed. Not yet validated on a device.

## Context
FluxShield (`engine/content-filter`) is a Rust crate built as a static library. It carries its own Rust standard library. Cobalt links a second Rust standard library into `libchrobalt.so`. When both were linked into the same binary, the link failed with `duplicate symbol: rust_eh_personality` ([run 47311685570](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47311685570)).

[PR #84](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/84) renamed the symbol inside the archive with `llvm-objcopy`. The first full APK was then built in [run 47355066226](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47355066226). That fix still had three costs:
- It rewrote a compiled archive after every Cargo build, outside the GN graph.
- The filter's internal symbols shared one namespace with Chromium.
- Any filter change relinked `libchrobalt.so`.

## Decision
GN target `content_filter` in [0001-vireoflux-content-engine.patch](../../engine/cobalt/patches/0001-vireoflux-content-engine.patch) links the unmodified Cargo archive into `libvireoflux_content_filter.so`. The module has no C++ sources.
- [content_filter.exports](../../engine/content-filter/content_filter.exports) exports only `vireoflux_*` and makes every other symbol local, including both Rust standard libraries.
- `-Wl,-u,<symbol>` for each function in [content_filter.h](../../engine/content-filter/include/content_filter.h) pulls the exported members out of the archive.
- `content_filter_ffi` is a GN `group` that forwards the header include path and the module dependency. Its consumers are unchanged.
- `android_apk` packages the module next to `libchrobalt.so` because it is a transitive `shared_library` dependency. The system linker resolves it from `DT_NEEDED`; `cobalt_apk` does not use the Chromium linker.
- On Android, the module drops `hide_all_but_jni_onload`, because its own version script replaces it. It also drops `lld_branch_target_hardening`, because the stable Rust prebuilt `libstd` has no BTI property note. Both changes are limited to this module.
- Host GTests use `//build/config/gcc:rpath_for_built_shared_libraries` (`$ORIGIN`), the documented configuration for non-component host binaries.
- `build-cobalt.sh` no longer rewrites archives.

## Alternatives rejected
- **Keep renaming the symbol with `llvm-objcopy`.** This rewrites a compiled binary outside GN. The filter's other symbols stay in Chromium's namespace, and any filter change still relinks `libchrobalt.so`.
- **Build the crate in GN with Chromium's Rust toolchain.** Of 69 crates, 29 are not vendored in Chromium (`adblock`, `regex`, `aho-corasick`, `psl`, `flatbuffers`, `sha2` among them), and several of the vendored ones are different versions. Keeping that working would cost more than the module boundary.

## Contract and checks
`tooling/check-content-filter-module.sh` links the Cargo archive with the same flags GN uses. It fails when:
- the `_vireoflux_exports` list in the patch differs from the functions in `content_filter.h`;
- the module's dynamic exports differ from that set;
- `tests/network_smoke.cc` does not compile against the module, or (on the host) does not run.

The same script links with Chromium's non-component hardening flags: `--gc-sections`, `-z relro`, `-z now` and `-z noexecstack`. It then applies the APK verifier's ELF check to the module.

CI runs it on the host. `check-content-filter-android.sh` runs it with NDK r28 for ARM64 and ARMv7. `verify-cobalt-apk.py` requires exactly one `lib/<abi>/libvireoflux_content_filter.so` in the APK. It rejects the module if any of these fail:
- it is a little-endian ELF shared object for the APK's ABI;
- it has a non-executable `PT_GNU_STACK` and a `PT_GNU_RELRO`;
- it has immediate binding;
- it has no text relocations.

Local evidence (x86-64 host, Rust 1.100.1):
- The module exports exactly the 10 functions in `content_filter.h`, and `network_smoke` passes against it.
- Exporting `*` instead would expose 3,293 symbols, including the Rust standard library.
- A second Rust static library linked beside the module ran correctly (`other_rust_sum(100)=5050`).
- Both guards fail as intended on a widened version script and on a changed GN export list.

## Optimization
The crate's release profile uses `lto = "fat"` and `codegen-units = 1`. It keeps `panic = "unwind"`, because the C ABI catches panics to fail open. Three profiles were measured under identical conditions on an x86-64 host, with the module linked as above and stripped:

| Profile | Stripped module | Rust allocation at create |
|---|---|---|
| default | 3,621,344 bytes | 2,664 KB |
| thin LTO, 1 unit | 3,300,200 bytes | 2,412 KB |
| fat LTO, 1 unit | 3,195,720 bytes (-11.8%) | 2,360–2,488 KB |

Over three interleaved rounds, `blocks()` latency and 1 MB pruning throughput varied more between rounds than between profiles. No speed gain is claimed. A clean crate build takes 43 s instead of 31 s. ARM64 size and device memory are not measured yet.

## Consequences
- FluxShield can be changed and tested on its own, through one C ABI, with no Cobalt build. A change to the module's code relinks only the module. Dependents relink only when the exported ABI (the `.TOC`) changes.
- The APK contains one more native library, loaded at process start. The effect on startup time and APK size has not been measured; it must be measured against [run 47355066226](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47355066226) before any claim is made.
- The module pages are not BTI-marked on Armv8.5+ devices. Removal condition: when the stable Rust `aarch64-linux-android` standard library carries the BTI note, restore `lld_branch_target_hardening` for the module.

## Temporary matcher source override

Cargo builds one copy of the stable matcher. The 0.14.0 release includes request reuse, later-label matching and value comparison of domain hashes. Retain only the [terminal boundary correction](../VALIDATION.md#fluxshield-matcher-and-response-scan) until a registry build passes the misleading suffix case; the registry 0.14.0 build still fails it ([2026-12-22](../VALIDATION.md#fluxshield-adblock-0140-and-tv-only-upstream-watch-2026-12-22)). This keeps builds offline after dependency fetch and preserves the module ABI. See [provenance](../../THIRD_PARTY_NOTICES.md) and [evidence](../VALIDATION.md#network-matcher-regressions). When a stable release includes equivalent request reuse and passes the repeated-label, exception and misleading suffix tests, remove the override and vendor directory, restore the registry lock checksum, refresh notices and repeat both Android module links.
