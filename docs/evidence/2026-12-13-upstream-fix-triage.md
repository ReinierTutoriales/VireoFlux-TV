# Upstream fix triage (2026-12-13)

Question: does any fix merged upstream, but missing from our pins, correct a problem VireoFlux TV still has?

## Cobalt

- Pin `27.lts.30` (`bfcce9d`), which is also the `27.lts` head. Branch point with main: `715e06b3f5` (2026-03-11). Main read at `3f77690883` (2026-12-12).
- Fixes for bugs in the LTS reach it as official cherry-picks and new `27.lts.N` releases, which the daily freshness check reports. This triage covers main commits that touch the upstream files our patches change and whose PR the LTS branch lacks: 44 commits, the same set `tooling/check-upstream-fixes.py` lists.

| Group | Commits | Applies to this product |
|---|---|---|
| tvOS only | #13971, #13736, #14416, #14036, #13653 | No (other platform) |
| Tests, benchmarks, CI, metrics, field trial config | #14501, #14356, #14097, #13930, #13854, #13486, #12326, #13267, #13546, #13851, #14474, #14098 | No user-visible change |
| Refactors and API reshaping | #14371, #13943, #13912, #13859 | No; #13943 changes `MediaIsVideoSupported` and conflicts with patch 0006 at main |
| Behind a feature flag that is off, or for a feature this APK does not use | #13485, #13771 (`CobaltPlatformServicesOffUiThread`), #13887 (`CobaltFlushStorageOnFreeze`), #14429 (AV2 build flag), #14413, #14348, #13927, #13860 (video splash and cached splash) | No |
| Removals of options this product leaves off | #14419 (`Force720pUiOn1GbDevices`), #14074 (network dialog Dismiss button) | No change in behavior |
| Time zone name | #14401, #14444 | No demonstrated defect: #14401 makes `SbTimeZoneGetName` pass the IANA-format conformance test on devices set to legacy aliases; #14444 fixes a null case that #14401 introduced |
| Storage, startup scheduling and low-end mode | #13979, #14155, #13557, #14052, #13484, #14154, #12967 | Not without measurement: they change storage layout, quotas or startup order, and no symptom in this product points at them |
| Captions | #13745 | No: the injection runs only under `BUILDFLAG(IS_STARBOARD)`, which is false for this Android TV build |
| Surface visibility | #13572 (`SurfaceControl`) | Not without a symptom: it changes how video surface visibility is set on Android |
| Startup preconnect | #14372 | Candidate under the [runtime feature protocol](../VALIDATION.md#cobalt-27-runtime-feature-candidates-not-enabled); enabled through manifest meta-data after a cold start measurement, with no patch |
| Crash guards | #13814 (`SB_DCHECK` to `SB_CHECK`) | No; conflicts with patch 0006 at main |

Result: none of the 44 fixes a defect observed or statically shown in this product, so none is backported. Each backport would be another engine patch to carry and rebase. Patches 0001, 0004, 0006, 0007 and 0008 conflict with main; the watch reports this daily so the next LTS migration is prepared.

## Content filter (adblock-rust)

- Pinned `=0.13.7`, the latest release. Master has one commit after it (yanked dev dependencies; our lock already has newer `serde` and has no `pin-project-lite`).
- The `0.14.x` branch has 18 unreleased commits, mostly API breaks (`$tag` removed, `CompiledSet` regex discontinued, renamed types). Fixes: comments no longer counted as parse errors (#706), special frame URLs mapped to an empty string (#707), `$popup` as a request type (#759), and a `url` crate update that does not affect us, because `url` is not in our lock. Repository policy adopts stable releases only; the watch lists these commits until 0.14.0 is released.
- 76 locked registry crates, none yanked. `psl` updated to 2.1.278.

## Chromium and tools

- Chromium comes only through the Cobalt release (138.0.7204.311 at the pin and at main), so its fixes follow the Cobalt triage above.
- Actions, Node.js, npm, Rust and cargo-audit are at their latest stable releases. The NDK is pinned to r28 with the Cobalt toolchain; r30 is the latest and waits for Cobalt.
