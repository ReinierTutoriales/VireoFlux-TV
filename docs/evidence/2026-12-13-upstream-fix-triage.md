# Upstream fix triage (2026-12-13)

Question: does any fix merged upstream, but missing from our pins, correct a problem VireoFlux TV still has?

## Cobalt

- Pin `27.lts.30` (`bfcce9d`), which is also the `27.lts` head. Branch point with main: `715e06b3f5` (2026-03-11). Main read at `3f77690883` (2026-12-12).
- Fixes for bugs in the LTS reach it as official cherry-picks and new `27.lts.N` releases, which the daily freshness check reports. This triage covers main commits that touch the upstream files our patches change and whose PR the LTS branch lacks: 44 commits, the set tracked at `85bf4f8` before the per-video change removed the Starboard patches.

| Group | Commits | Applies to this product |
|---|---|---|
| tvOS only | #13971, #13736, #14416, #14036, #13653 | No (other platform) |
| Tests, benchmarks, CI, metrics, field trial config | #14501, #14356, #14097, #13930, #13854, #13486, #12326, #13267, #13546, #13851, #14474, #14098 | No user-visible change |
| Refactors and API reshaping | #14371, #13943, #13912, #13859 | The per-video change removes the `MediaIsVideoSupported` edit that conflicted with #13943 |
| Behind a feature flag that is off, or for a feature this APK does not use | #13485, #13771 (`CobaltPlatformServicesOffUiThread`), #13887 (`CobaltFlushStorageOnFreeze`), #14429 (AV2 build flag), #14413, #14348, #13927, #13860 (video splash and cached splash) | No |
| Removals of options this product leaves off | #14419 (`Force720pUiOn1GbDevices`), #14074 (network dialog Dismiss button) | No change in behavior |
| Time zone name | #14401, #14444 | Both change production Android code. [#14401](https://github.com/youtube/cobalt/blob/d35a28d03cfe23892bff72a62f5c3952b0483807/cobalt/android/apk/app/src/main/java/dev/cobalt/coat/BaseStarboardBridge.java#L696-L719) normalizes legacy zone aliases. [#14444](https://github.com/youtube/cobalt/blob/dbffd41f83fe0759ccdd55f6ad1b2dee5a4def2c/cobalt/android/apk/app/src/main/java/dev/cobalt/coat/BaseStarboardBridge.java#L696-L716) handles a null IANA ID. The pin lacks this lookup. No product symptom verified. |
| Storage, startup scheduling and low-end mode | #13979, #14155, #13557, #14052, #13484, #14154, #12967 | Not without measurement: they change storage layout, quotas or startup order, and no symptom in this product points at them |
| Captions | #13745 | No: the injection runs only under `BUILDFLAG(IS_STARBOARD)`, which is false for this Android TV build |
| Surface visibility | #13572 (`SurfaceControl`) | Not without a symptom: it changes how video surface visibility is set on Android |
| Startup preconnect | #14372 | Candidate under the [runtime feature protocol](../VALIDATION.md#cobalt-27-runtime-feature-candidates-not-enabled); enabled through manifest meta-data after a cold start measurement, with no patch |
| Crash guards | #13814 (`SB_DCHECK` to `SB_CHECK`) | No demonstrated defect. The per-video change removes the Starboard bridge edit. |

Result: none of the 44 fixes a defect observed or statically shown in this product, so none is backported. Each backport would be another engine patch to carry and rebase. After moving codec preferences out of Starboard, the compatibility check fetched 21 upstream files. All eight patches apply at `bfcce9d`. Patches 0001, 0004, 0006, 0007 and 0008 still fail against `3f77690883`. Patch 0006 now conflicts only in CobaltActivity.java and the shell Android BUILD.gn. Later failures can be consequences of earlier ones. The watch requires all PR references in a removal condition to appear before reporting a match. PR mentions alone do not establish equivalent behavior.

## Content filter (adblock-rust)

- Pinned `=0.13.7`, the latest release. Master has one commit after it (yanked dev dependencies; our lock already has newer `serde` and has no `pin-project-lite`).
- The `0.14.x` branch has 18 unreleased commits, mostly API breaks (`$tag` removed, `CompiledSet` regex discontinued, renamed types). Fixes: comments no longer counted as parse errors (#706), special frame URLs mapped to an empty string (#707), `$popup` as a request type (#759), and a `url` crate update that does not affect us, because `url` is not in our lock. Repository policy adopts stable releases only; the watch lists these commits until 0.14.0 is released.
- 76 locked registry crates, none yanked. `psl` updated to 2.1.278.

## Chromium and tools

- Chromium comes only through the Cobalt release (138.0.7204.311 at the pin and at main), so its fixes follow the Cobalt triage above.
- Actions, Node.js, npm, Rust and cargo-audit are at their latest stable releases. The NDK is pinned to r28 with the Cobalt toolchain; r30 is the latest and waits for Cobalt.
