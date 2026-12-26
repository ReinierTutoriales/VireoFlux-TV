# Validation and release gates

Host-level automated verification is active for lock/documentation integrity, bundled rule SHA-256 verification, Cobalt sync/build tooling guards, `BridgeGuard` security invariants, `PlaybackStateMachine` session cancellation, `ConfigurationStore` schema migration, functional acceptance of `SmartSpeed`, `SmartSkip` and `ClearView` (`npm run check`), standalone Rust/NDK r28 ARM64 module linkage and exported ABI (`tooling/check-content-filter-android.sh`), and Cobalt GN/Mojo + `adblock-rust` end-to-end request/redirect/toggle/snapshot C++ GTests (`vireoflux_content_engine_unittests`). Physical Android TV playback tests and performance benchmarks have **not** been executed yet. Proposed relative targets against a reproducible hardware baseline: cold startup -20%, PSS RAM -15%, idle CPU -30%; first frame no slower; smaller APK if compatible; zero own unverified remote executable modules, zero redundant permanent polling. Targets require baseline and may be revised with documented rationale.

## Integrated build validation

The 0.1.5 release locked Cobalt `27.lts.22` at `5b112bd0155049c22771f98910d8c207dc94cd18` (2026-12-06; previously `27.lts.21` at `a71a19c62e537baf44ed606dc2d71d9865c05e9d`). The two native jobs on `6d087651` ended in failure in the [Content Engine test stage](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/46975989093) and the [full APK build stage](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/46975994665). [PR #62](https://github.com/ReinierTutoriales/VireoPlayTV/pull/62) subsequently corrected the GN assets target name and updated the series baseline comment. The earlier jobs predate those changes.

The native ARM64 Content Engine build and Linux Mojo/adblock-rust tests passed on `a1c74a3` in [Cobalt CI](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47025045982). [PR #66](https://github.com/ReinierTutoriales/VireoPlayTV/pull/66) integrated the Crashpad RandBytes and host Rust link fixes. The combined product revision also includes the preferred-quality and D-pad focus fixes. Full APK packaging and Android TV hardware verification remain pending.

The full APK stage on `3f5a5b3` ([run 47153578909](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47153578909)) compiled 28,072 of 37,686 steps with no failed step before the 6 hour hosted job limit. The hosted runner had 4 cores and 15 GiB RAM. Setup took 16 minutes. sccache served 30% of compilations from the 10 GB Actions cache, with 10 write errors. Siso did not stop within the 120 second grace period after SIGINT and was killed (exit 137). The workflow now chains up to four resumable segments (`cobalt-engine-job.yml`):
- Each segment pins source timestamps before GN (`build-cobalt.sh --resumable`) and stops the build tool with SIGINT and a 300 second grace period.
- When the budget runs out, the segment saves `out/` as a POSIX tar archive with nanosecond mtimes and exits 75. The next segment restores the archive only for the same commit and `upstream.lock` digest.
- A local Ninja reproduction of interrupt, fresh sync, pin and restore planned only the 2 unfinished of 4 steps. Without pinning it replanned all 4. Siso records every source mtime in `.siso_fs_state` and invalidates dependents of any source newer than its record (`hashfs/state.go`, `handleBeforeLocal`), so pinning is required for resumption; an interrupted build is recovered from `.siso_fs_state.journal`, which the `out/` archive includes. This was read in the current Siso source, not the exact Siso revision pinned by Cobalt, and resumption on the hosted runner is not yet measured. Record the planned step count of the next segment as evidence.

The first segmented run on `d083c1c` ([run 47311685570](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47311685570)) reached the final `libchrobalt.so` link inside segment 1, with 33,134 of 33,138 steps done after 3 h 33 min. sccache served 73% of compilations. The link failed with `duplicate symbol: rust_eh_personality`:
- Cobalt links its own Rust std, and the filter staticlib carries a second std that defines the same unmangled personality.
- The host GTests already renamed the symbol with GNU `objcopy`. On an x86-64 host, GNU `objcopy` cannot read ARM64 members but still exits 0, so the same command would not have fixed the Android archive.
- [PR #84](https://github.com/ReinierTutoriales/VireoPlayTV/pull/84) renamed the symbol inside each archive with the pinned `llvm-objcopy` and checked the result with `llvm-nm`.

With that change, [run 47355066226](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47355066226) built the first complete `cobalt_apk` within segment 1:
- 33,135 steps; compilation took 51 min.
- sccache served 99.56% of compilations.
- The artifact `cobalt-android-arm64-devel-apk` contains a 230,251,843-byte APK (SHA-256 `fd9997e2d4c67a5db9a1e3d8f509400f564a94058c29511ac6291c5d05928913`, ABI `arm64-v8a`).
- The rules and module digests were verified. It is a `devel` build signed with the debug key and has not been installed on a device.

[ADR 0003](adr/0003-fluxshield-shared-module.md) replaces the archive rewrite with a separate `libvireoflux_content_filter.so` module that exports only the C ABI. Evidence from the engine workflow:
- `content-engine-tests` on `df93fdc` ([run 47390542686](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47390542686)) passed:
  - GN linked the source-less module (`SOLINK ./libvireoflux_content_filter.so`).
  - The ARM64 targets and Java/JNI compiled.
  - All 10 host GTests passed against the module.
- `full-apk` on `89cb2b7` ([run 47391963356](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47391963356)) passed:
  - The APK is 230,169,467 bytes (SHA-256 `302dbbeaea1a16029eb11173bfa7a9f938a4e6c7faeabf1092fa71a680deb565`).
  - The verifier accepted the packaged module's ABI and ELF hardening.
  - The APK is 82,376 bytes smaller than in run 47355066226. The revisions differ in several ways, so the change is not attributed to one cause.
  - The APK has not been installed on a device.

That `full-apk` run needed two segments: 5 h 33 min and 1 h 33 min. Run 47355066226 needed one segment of 1 h 18 min. The sccache hit rate fell from 99.56% to 79.94% in segment 1 and to 0.04% in segment 2. GitHub Actions lets a branch read only its own cache entries and those of the default branch. The 99.56% run wrote its entries on `feat/cobalt-resumable-apk-build`, so they were invisible to this branch. The only engine run on `main` ([run 47153578909](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47153578909)) stopped at 28,072 of 37,686 steps. After an engine change merges, dispatch one `full-apk` on `main` to seed the cache that every branch can read. Total cache size stays bounded by the 10 GB repository limit.

The first `gold` build ([run 47459664184](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47459664184), `2655aa7`) produced the following:
- Two segments, 5 h 33 min and 4 h 40 min, with a 0.00% sccache hit rate. The official flags invalidate every `devel` cache entry.
- A 157,313,280-byte APK (SHA-256 `5ee9f3f6ae8fe6797a0ab36615cd7168d0f05f6b3b773ed07cf32f045a9c9a41`). That is 72,856,187 bytes (31.7%) smaller than the `devel` APK of run 47391963356.
- The verifier accepted the ABI, the content filter module and its ELF hardening. The APK has not been installed on a device.

`vireoflux-apk-size.json` for this build:

| Component | Stored in APK | Uncompressed |
|---|---:|---:|
| `lib/arm64-v8a/libchrobalt.so` | 132,188,528 (84.0%) | 132,188,528 |
| `classes*.dex` (3) | 10,282,903 (6.5%) | 29,659,340 |
| `assets/other` (4) | 7,030,697 (4.5%) | 7,030,962 |
| `lib/arm64-v8a/libvireoflux_content_filter.so` | 3,287,584 (2.1%) | 3,287,584 |
| `lib/arm64-v8a/libchrome_crashpad_handler.so` | 2,369,128 (1.5%) | 2,369,128 |
| Android resources (689) | 1,487,654 (0.9%) | 1,657,748 |
| `*.pak` resources | 456,361 (0.3%) | 456,361 |
| `assets/vireoflux` (3) | 31,942 (0.0%) | 106,438 |

Native libraries are stored uncompressed so that the system linker can map them directly from the APK. The `gold` artifact ZIP, which compresses them, is 73,123,054 bytes.

1. Build the native Content Engine and run the host Mojo suite on the revision under test. Record the run URL and exact SHA.
2. Build `cobalt_apk` from the product revision intended for device testing and record its exact SHA. Verify the application identity, bundled modules and digest, and retain the artifact SHA-256 with the run.
3. On Android TV, verify activation in the authorized TV document, D-pad focus and restoration, playback and resume, and filter toggling during playback. Record the APK artifact, device and OS alongside the results. Use the measurement protocol below before reporting performance gains.

## FluxShield response pruning

Status: connected to the Cobalt request path in [0001-vireoflux-content-engine.patch](../engine/cobalt/patches/0001-vireoplay-content-engine.patch); host-verified in Rust; the player/watch-next hook and its GTests built and passed in the [Cobalt engine workflow on `e46a667`](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47243922796) (Android ARM64 engine targets and host Mojo/adblock-rust GTests). The browse feed extension awaits its own run. Not validated on Android TV hardware.

Rules are data: `!vf-prune` lines in the verified rule list ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)), parsed strictly by `engine/content-filter/src/response.rs`; a malformed line rejects the whole snapshot. `vireoflux_content_filter_response_applies` and `vireoflux_content_filter_prune_response` (declared in `include/content_filter.h`) apply the rules of the active snapshot to `https://www.youtube.com/youtubei/v1/` responses, given the user's option list. The packaged rules remove ad scheduling members (`adPlacements`, `adSlots`, `playerAds`) from player, watch-next, browse, search and Shorts responses, ad tiles (`adSlotRenderer`) and Shorts entries marked as ads. Only when the matching option is on, they also remove paid promotion overlays, end screens, sign-in reminders (including the signed-out Home nudge `feedNudgeRenderer`, which with no history is the only Home content besides search), the idle prompt, Shorts shelves and tiles (`feed.shorts`) and feed items watched at least the chosen percent (`feed.watched`). A removed element is dropped whole. Kept members and elements are copied byte for byte; output is never longer than input. Malformed JSON, nesting beyond 256 levels, bodies over 8 MiB and any URL without a matching rule leave the body unchanged (fail open). `vireoflux_response_max_bytes` exposes the size limit to the engine. Member, renderer and path names come from observed payloads; the Shorts `reel` rules were not observed live and must be confirmed against captured device responses.

Engine hook (`RedirectFilteringURLLoader` in `filtering_url_loader_factory.cc`): only while FluxShield is enabled, and only for a `200` `application/json` fetch (`xmlhttprequest`) whose initiator is `https://www.youtube.com` and whose current URL, after redirects, has at least one rule for the current options (`ContentEngineService::ShouldPruneResponse`). The body is drained into a buffer of at most `vireoflux_response_max_bytes()`, pruned on the thread pool in a task marked `MayBlock` (with a manual codec preference the task queries the platform decoders through Starboard, which can block; 2026-12-13), and served through a new data pipe with `content_length` and `decoded_body_length` updated. A declared length over the limit bypasses the hook. An undeclared body that grows past the limit is streamed through unchanged, with at most 16 MiB queued. Upstream errors are forwarded as is. Every other response keeps its original pipe. No URL or body content is logged; devel builds with `DVLOG(1)` report only the number of bytes removed.

Host evidence: `cargo test --locked` (pruning positions, ad tiles in any array position, nested ranges inside removed tiles, direct-member-only tile matching, nested arrays, byte preservation of large numbers and escapes, malformed and oversize input, exact key matching, endpoint scoping, FFI status codes, endpoint/limit FFI parity), `cargo clippy --all-targets -- -D warnings`, `tests/network_smoke.cc` compiled with `-Wall -Wextra -Werror` and run against `libvireoflux_content_filter.so` (`tooling/check-content-filter-module.sh`, which also proves the module exports exactly the header's 10 functions and passes the APK verifier's ELF hardening check), and sequential `git apply --cached` of every `SERIES` entry against `git read-tree a71a19c62e537baf44ed606dc2d71d9865c05e9d`. The C++ hook and its GTests (`PrunesAdSchedulingFromAuthorizedPlayerResponse`, `PrunesAdTilesFromAuthorizedBrowseResponse`, `LeavesResponsesOutsidePrunerScopeUnchanged`, `DeliversMalformedPlayerResponseUnchanged`, `StreamsOverBudgetPlayerResponseThroughUnchanged` in `vireoflux_content_engine_unittests`) were not compiled locally: they need the synced Chromium tree and generated Mojo bindings, so they run in the Cobalt engine workflow. Android cross-compilation (`tooling/check-content-filter-android.sh`) was not run locally because the NDK is not installed.

Rule and option evidence on this change (host): `cargo test --release --locked` in `engine/content-filter` passes 25 tests, including strict rule parsing, whole-snapshot rejection of malformed rules, strict option parsing, array paths relative to each element, the packaged rules covering ads, Shorts and user options, and FFI status and fail-open behavior. `cargo clippy --all-targets -- -D warnings` is clean. `tooling/check-content-filter-module.sh` (x86-64) proves the module exports exactly the header's 12 functions, and `tests/network_smoke.cc` passes against the new ABI and the verification fixture. `CobaltActivity.sanitizeResponseOptions` was compiled with `javac` and exercised standalone (known names, values 0 to 100, separators, length bound); this is not an Android build. `npm run check` passes, with 83 tests including `tests/regression/fluxshield-response-options.test.ts` (encoding, bridge validation before native, identical option names in the bundle, the native bridge and the packaged rules, schema 3 to 4 migration, single runtime across the document-start and load-time evaluations with deferral to `DOMContentLoaded`). The single-runtime test fails when the earlier module-scoped guard is restored. The pruner plans byte ranges and the FFI writes the kept bytes straight into the engine's buffer, with no intermediate copy; checking whether a rule applies allocates nothing. Every `SERIES` entry applies to the locked upstream tree. Engine evidence: the [Cobalt engine workflow, content-engine-tests stage, on `6ad2063`](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47547746342) built the Content Engine targets for Android ARM64 `devel` and ran all 13 host GTests of `vireoflux_content_engine_unittests`, which passed. They include `AppliesOptionGatedRulesOnlyWhenEnabled`, the player and browse pruning tests, fail-open on malformed and over-budget responses, and `LoadsBundledProductionSnapshot`, which loads the packaged rules with the new `!vf-prune` block. The full APK build of the same revision, which compiles the patch 0004 Java and Shell changes, was still running when this was recorded.

Remaining gates: a passing Cobalt engine workflow run on the revision under test; capture of real player, browse, search, watch-next and Shorts responses on device to confirm member names and paths; a device check that each FluxShield option hides only its target and that the bundle activates at document start; device comparison of playback, seek and resume with FluxShield on and off; filtering latency and memory measured under the protocol below.

## FluxShield signed rule channel

The [storage recovery contract](adr/0004-fluxshield-signed-rule-channel.md#decision) uses one Android AtomicFile record per committed generation. The JVM harness verifies exact round-trip decoding, rejects truncated headers, manifests, signatures and rule bodies, rejects out-of-range manifest sizes, and checks the generation floor. Interrupting the real Android write, restarting offline and restoring the legacy layout on TV remain device gates. The Rust parser still validates ignored subtrees without constructing span lists for removals it cannot apply. Its regression covers valid nested data and malformed data inside a removed field.

[ADR 0004](adr/0004-fluxshield-signed-rule-channel.md). Host evidence on this change:
- `cargo test --release` in `engine/content-filter` (Rust 1.100.1): 21 tests pass. Channel tests cover a release produced by `rules-release.mjs`, untrusted keys, altered bytes, non-canonical numbers, uppercase or short digests, extra lines, the 2 MiB size budget, the 256-byte manifest limit and weak or malformed anchors. The FFI rejects every manifest and zeroes its outputs when no anchor is packaged. `cargo clippy --all-targets` is clean.
- `tooling/check-content-filter-module.sh` (x86-64): the module exports exactly the 12 header functions. The stripped module grows by 73,736 bytes (+2.3%).
- `tests/unit/rules-release.test.ts`: the Node release tool reproduces the committed fixture byte for byte and rejects tampered or untrusted releases.
- The Java updater's decision logic (check interval, unsigned generation ordering, bounded reads) was compiled with `javac` against stubs and exercised. This is not an Android build.
- The ordered patch series applies to the locked upstream tree with `git apply --cached`.

- Rule grammar (2026-12-07, host only):
  - Rust (`cargo test`, 32 passed):
    - `reads_a_supported_grammar_and_rejects_newer_or_non_canonical_ones` accepts `grammar 2`. It rejects grammar 3, an explicit `grammar 1`, zero, leading zeros, a missing newline and repeated lines.
    - `verifies_the_release_tool_grammar_2_fixture` verifies a manifest that the release tool signed, and checks that the rules need exactly the grammar it announces.
    - `packaged_rules_need_a_grammar_this_engine_reads` shows that the packaged list needs grammar 2.
  - `tests/unit/rules-release.test.ts` (5 tests):
    - The tool reproduces both fixtures byte for byte.
    - It announces grammar 2 only for `=@` rules: not for `>=@`, not in comments, and yes for the packaged list.
    - It refuses a release whose manifest understates the grammar.
  - Engines built before this change reject the four-line manifest of generation 1796641576 only after downloading its rules, every 12 hours, and keep their packaged rules (read from patch 0001 and `lib.rs` at `5fb4cb0`). After the next signed release they reject its five-line manifest before downloading.
Done: owner trust anchor (`keys/rules-signing.pub`) and secret; `fluxshield-rules` prerelease, with generations 1796641576, 1796644156 and 1796652817 published on 2026-12-07 (release assets checked through the GitHub API). Engine build: [run 48180798950](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48180798950) on `bea2632` (2026-12-08) compiled every content engine target; 18 of 19 GTests passed. The failing one, then named `SignedRuleChannelRejectsUpdatesWithoutAPackagedTrustAnchor`, predated the owner anchor and still expected no channel; it logged the rejection of the fixture-key release as intended. Renamed `SignedRuleChannelRejectsUpdatesFromAnUntrustedKey`, it now expects the channel to be available with the owner anchor and the untrusted release to be refused. Pending, in order: a `content-engine-tests` run with that change; device check that a newer generation activates without reinstalling, survives an app restart, and that an older signed manifest is ignored.
## FluxShield rule review against uBlock Origin (2026-12-05)

Source: uBlock Origin uAssets `filters.txt`, `quick-fixes.txt`, `privacy.txt` and `unbreak.txt` (`master`, fetched 2026-12-05). Live TV client 7.20261202 observed signed out in a desktop browser with the Cobalt user agent, using the TV deep link for one public video.
- Adopted (TV-specific or telemetry): `||googlevideo.com/initplayback?source=youtube&*c=TVHTML5&*oad=` (ad-stream initialization of the TV client, `important` over our googlevideo exception) and `||youtube.com/youtubei/v1/log_event` (telemetry; uBO's default privacy list blocks it). Host tests assert both blocks and that content `initplayback` without `oad`, `c=WEB` and `videoplayback` stay allowed.
- Already covered natively: uBO's `json-prune`/`replace` of `adPlacements`, `adSlots` and `playerAds` on `/youtubei/v1/player`. FluxShield prunes the same keys at any depth in `/player`, `/next` and `/browse` without page scripts.
- Not adopted, with evidence: `get_watch`, `/watch?` and `/playlist?` pruning (the TV client did not call them); uBO's page-script workarounds such as `trusted-edit-inbound-object` and `rpnt` (executable scriptlets, excluded by policy, and uBO's own client-switch script returns early on `youtube.com/tv`); `/api/stats/qoe` (not blocked by uBO; affects stream quality reporting).
- Limit observed: the TV player response carries `playerConfig.daiConfig` (`sendSsdaiMissingAdBreakReasons`), `adBreakHeartbeatParams` and `streamingData.serverAbrStreamingUrl`. Ads inserted server-side into the media stream cannot be removed by network rules or JSON pruning. Their prevalence on TV is not measured.
- Pending: device validation with an ad-bearing session that the new rules remove ads without playback errors.

Second pass (2026-12-05, evening). uAssets lists re-fetched; only `privacy.txt` changed, with no YouTube rule. Also checked against EasyList and EasyPrivacy (official `easylist/easylist` repository), which uBlock Origin enables by default. Observed passively: TV client `kabuki` (12 scripts, including lazy modules and `tv-player-es6-tcl` player 05692067), home, search, watch, music browse and Shorts.
- Removed four cosmetic selectors absent from every loaded script and from the rendered DOM: `ytlr-promoted-sparkles-web-renderer`, `ytlr-companion-slot-renderer`, `ytlr-masthead-ad-renderer`, `ytlr-ad-placement-renderer`. Ad data for those slots is removed by the prune rules.
- Removed the unconditional `ytlr-paid-content-overlay-renderer` cosmetic rule. It contradicted ADR 0005: paid promotion notices are hidden only when the user enables `clarity.paid-overlay`. A Rust regression assertion keeps it out of the cosmetic output.
- Kept: the network ad and telemetry rules all have EasyList/EasyPrivacy equivalents. `static.doubleclick.net/instream/ad_status.js`, requested by the TV client, is blocked by our `doubleclick.net` rule exactly as EasyList's `||static.doubleclick.net^` blocks it under uBlock Origin.
- YouTube Music: uBlock Origin's `music.youtube.com` rules are scriptlets that remove the same `adPlacements`, `adSlots`, `playerAds` and Shorts `isAd` data that FluxShield prunes natively. On TV, music browse (`FEmusic_home`) and playback use the same `browse` and `player` endpoints; `music.youtube.com` is not loaded by the app.
- Not adopted, with reason: the `googlevideo.com/videoplayback?expire=` regex in `quick-fixes.txt` (bound to a timestamp range; it would block every stream once `expire` reaches 1.8e9 in January 2027); `:has-text(Ad)` on the TV list (procedural and locale-dependent; ad tiles are pruned as `adSlotRenderer`); `*_ad_$media` (2018 desktop rule, no TV evidence); `navigation/resolve_url` pruning (the TV response carried no prefetched player response); `*-panelresearch.googlevideo.com` and `userpaneltv-pa.googleapis.com` measurement-panel requests (no rule in uAssets, EasyList or EasyPrivacy; panel participation is opt-in).
- Own rule `||youtube.com/youtubei/v1/player/ad_break` (2026-12-06: provenance rewritten; EasyList is a reference that lists the same endpoint, no list text reused). The TV player script requests this endpoint for mid-roll ad breaks. A host test asserts the block, and the existing guards keep `/youtubei/v1/player` allowed. Pending: device check that a blocked ad break does not stall playback.
- Updates: [ADR 0006](adr/0006-fluxshield-upstream-rule-watch.md). The daily `fluxshield-upstream-watch` workflow compares upstream with `engine/content-filter/upstream/youtube-rules.lock.json`, which records a decision for each of the 48 upstream YouTube rules (3 adopted, 12 covered, 33 rejected) and the 5 ad-data keys upstream removes (all pruned by `!vf-prune` rules). `verify-docs-and-locks.mjs` and `tests/unit/fluxshield-upstream.test.ts` reject pending or inconsistent decisions. Local live check on 2026-12-05: no reviewable change. The first scheduled run is pending.

### Packaged network rule coverage (2026-12-11)

The `/pagead/` rule matches paths below that directory. A separator anchor after the trailing slash prevented ordinary path segments from matching. The packaged-list regression calls the Rust C ABI with the TV origin and verifies blocks for `adview` and `viewthroughconversion`. It also checks that a media request, a neighboring path, `/youtubei/v1/player`, and SABR `videoplayback` remain allowed. The rule and digest can reach existing compatible APKs through the signed channel after publication.

## FluxShield load review (2026-12-08)

Host review of every FluxShield step that runs per request, per response or per page change, on `fix/fluxshield-generic-observer`, including where it sits in Cobalt's request path.
- **Already bounded, unchanged.**
  - Request matching copies one reference-counted handle under the lock and matches outside it. Rule updates compile off the readers' lock.
  - Responses are buffered only for authorized `youtubei/v1` JSON with a prune rule for the current options (8 MB cap). The pruner scans raw bytes and rewrites in place, off the network sequence. Media segments keep their original body pipe.
  - Rules and the upstream watch: `fluxshield-upstream.mjs check` found no reviewable change and `verify` passed. Rust dependencies are the latest stable releases on crates.io.
- **Removed load (static invariant, no timing measured).** With cosmetic filtering on, `CosmeticShield` observed every class and id change of the whole TV document and sent new tokens to the engine. The packaged rules have no generic `##.class` or `###id` rule, so the engine could never return a selector for them.
  - The engine now records at compile time whether a snapshot has such a rule, classified exactly as adblock-rust files generic class and id rules. A Rust test cross-checks the classifier against the engine for each rule form.
  - `vireoflux_content_filter_generic_hiding` reports this for the page. A `$generichide` page counts as having none. The cosmetic payload carries it as `generic`.
  - The bundle starts the `MutationObserver` only when `generic` is true. With the packaged rules it observes nothing. `hidden_selectors` answers Empty without a lookup.
- **Cobalt request path (static invariant, no timing measured).**
  - Cobalt 27 runs single-process on Android (`kSingleProcess` in `cobalt/app/cobalt_switch_defaults_android.cc`).
  - FluxShield proxies page requests through `WillCreateURLLoaderFactory`, the content embedder hook for this. The factory used to bind where it was created, on the browser UI thread. Every proxied request start and every loader callback, media segments included, then ran there.
  - Upstream treats a per-request browser round trip as a cost: `kCobaltSkipTrustedHeaderClient` moves the client hint headers into the network service to avoid it.
  - Each FluxShield factory and its loaders now run on a thread-pool sequence of their own (`USER_BLOCKING`, `SKIP_ON_SHUTDOWN`). Messages sent before the factory binds wait in its pipe. `ContentEngineService` is already thread-safe (lock plus atomics). The pruning reply returns to that sequence.
  - Cobalt 27.lts.22 ships no content blocker of its own, so nothing is duplicated.
  - A filter inside the network service would remove the proxy entirely. It would need a larger patch to `//services/network`, so it is not done.
  - Pending: the existing C++ end-to-end tests now cross sequences and run only in the engine build. Device check: playback start and seeking with FluxShield on.
- **Fixed in the same path.** An `empty` page payload used to disable the shield even when generic rules could apply. Now `empty` with `generic` keeps generic hiding on. Turning generic off (for example on a `$generichide` page) drops generic selectors already applied.
- **Checks.**
  - `cargo test` (42) and `clippy -D warnings`.
  - `check-content-filter-module.sh` on host x86_64: 16 exports equal across header, GN list and module, and the smoke test runs.
  - `npm run check` (158).
  - Patches 0001 to 0007 apply on `5b112bd`.
  - The C++ tests (`ReportsGenericHidingOfVerificationSnapshot`, bundled snapshot reports `generic: false`) run only in the engine build.
- **TV client coverage, re-checked 2026-12-08.** Historical fast-forward behavior. For 0.1.24 onward use [residual ad playback](#residual-ad-playback).
  - `fluxshield-upstream.mjs check` reports no reviewable change; the lock covers 48 YouTube rules: 3 adopted, 12 covered natively, 33 rejected with evidence.
  - Player response ad data (`adPlacements`, `adSlots`, `playerAds`, also nested in `playerResponse`) is pruned at any depth in `player`, `next`, `browse`, `search` and `reel/*`. The TV ad-stream start (`initplayback` with `c=TVHTML5` and `oad=`) and ad tracking endpoints are blocked by network rules. Ad tiles (`adSlotRenderer`), Shorts ads (`isAd`) and `player/ad_break` are pruned.
  - The Home masthead ad (`tvMastheadRenderer`) is pruned from `browse`, with the cosmetic fallback `ytlr-tv-masthead-renderer`; host-verified by the Rust prune test and the bundled CSS test. A captured response must still confirm the path.
  - Server-stitched ads cannot be pruned. With "Fast-forward video ads" on (off by default), the video is muted and fast-forwarded only while the player root shows `ad-showing`, then mute and FluxSpeed are restored; host-verified by unit and runtime tests. With the option off, nothing changes ad playback.
  - Black video hypothesis: the TV player checks the player response for a preroll after a streaming context update and reports an abnormality when FluxShield has removed it. The FluxShield switch "Fast-forward video ads" keeps player ad schedules and opts in to muted fast-forwarding. Turning the option off restores speed and mute state, even if FluxShield stays on. It uses `unless` rules (grammar 3) and is host-verified by Rust, release-tool, option and UI tests.
  - Audit of PR #134 and #135 (2026-12-08, `main` `c70dab2` and `maintenance/vireoflux-tv`):
    - Scope: the prune rule parser and option gating, option encoding and native sync, the stitched-ad module with FluxSpeed hold and session binding, the patch 0001 streaming and backpressure change, and every C ABI entry point of the content filter (null, size, overlap and in-place handling, panic containment, snapshot replacement locking).
    - Checks run, all passed: `npm run check` (166 tests), `cargo fmt --check`, clippy `-D warnings`, `cargo test --release` (44), the native Java logic and stored-snapshot checks, the APK verifier and GN node-scope tooling tests, patches 0001 to 0007 applied in order on Cobalt `5b112bd`, and the rule digest against `default-rules.sha256`.
    - Code defects found: none.
    - Corrected text: the stitched-ad module comment, this contract and the runtime-evidence-optimization skill now describe the fast-forward as opt-in ("Fast-forward video ads", off by default). The skill's rule against naming third parties now keeps the required license and provenance notices.
    - Pending: the engine C++ tests and the device APK; [run 48098011631](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48098011631) was cancelled by the owner. All device gates.
    - Open risks: the cosmetic fallbacks (`ytlr-ad-slot-renderer`, `ytlr-tv-masthead-renderer`) hide elements without moving D-pad focus, and apply only if pruning missed the data. The ad rate is set to 4, the Starboard player's clamp at `5b112bd` (source-verified); with audio passthrough Starboard plays at 1 only, so ads are then muted but not sped up. The real rate on the device is unverified.
  - Streaming wait cap (2026-12-08, host-verified): `!vf-sabr backoff-max 500` lowers the next-request wait of small `*.googlevideo.com/videoplayback?sabr=1` responses in place ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)).
    - Checks run, all passed: Rust stream-policy tests (in-place cap keeping every other byte, short waits and other part types untouched, every truncation and unknown wire type left unchanged, all five part-header widths, rule parsing, URL matching) and the packaged-rules C ABI test, 51 tests in total, plus `cargo fmt --check` and clippy `-D warnings`. The module check links 19 exported functions matching the header and GN list. `npm run check` (167 tests), the docs and locks verifier, and patches 0001 to 0007 applied in order on Cobalt `5b112bd`.
    - Added but not yet run: the C++ end-to-end test `CapsTheWaitOfASmallStreamingResponse` (capped with a declared length, untouched with an unknown length or with FluxShield off). It runs in the `content-engine-tests` stage; the `full-apk` stage skips the GTests.
    - Engine build [run 48112705478](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48112705478) on `5157fa3` failed: `filtering_url_loader_factory.cc` did not compile under `-Wshadow -Werror` because the factory-sequence lambda (added in `4fd2ad5`) named a parameter `receiver`, shadowing the structured binding of the enclosing function. `content_engine_service.cc`, with the wait cap, compiled. The lambda parameters are renamed; a new build is required.
    - Pending device gates: whether the TV's small streaming responses declare their length, the start time, and the request rate under the cap.
    - Hardening, 2026-12-08 (static, request proxy in patch 0001): a streaming response selected by its small declared length was held up to the JSON limit (8 MiB). If its body turned out larger, for example after decompression, the player would have waited for up to 8 MiB of media. The hold limit now follows the response kind: `vireoflux_stream_policy_max_bytes()` (4 KiB) for streaming responses, `vireoflux_response_max_bytes()` for JSON. Past the limit, the held bytes are forwarded unchanged and the rest streams.
    - Defect found while making that change, fixed: when the first chunk read (up to 64 KiB) already exceeded the hold limit, the proxy wrote an empty prefix and never resumed reading the upstream body, so the response would hang. With the 8 MiB limit this could not happen; with 4 KiB it could. An empty write now resumes the upstream body. C++ regression test (in `CapsTheWaitOfASmallStreamingResponse`): a 64 KiB body declared as 5 bytes, available at once, is delivered complete and unchanged. Patches 0001 to 0007 apply in order on `5b112bd`. Not yet compiled or run: it needs the `content-engine-tests` stage.
  - Optimization before the engine build, 2026-12-08 (request proxy in patch 0001): while a response is held, each read now takes everything the pipe holds instead of at most 64 KiB, so an 8 MiB JSON body no longer needs at least 128 posted notifications; the 64 KiB bound still applies to bytes forwarded downstream. A declared length within the hold limit reserves the buffer once, avoiding reallocation copies. Behavior is unchanged: the over-limit path, backpressure and the empty-prefix resume are the same. The Mojo signatures used (`BeginReadData` with a `base::span` out parameter, `EndReadData`, `SimpleWatcher` with a manual arming policy) were checked against `5b112bd`. Patches 0001 to 0007 apply in order, and the patched file matches the edited one byte for byte. Compiled and run in the `content-engine-tests` stage.
  - Player request mark (2026-12-08, host-verified): `!vf-request no-ad-playback unless ads.fast-forward` marks the `youtubei/v1/player` request as playback without ads, natively, before it leaves the browser process ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)). It addresses the preroll check described in the [coverage evidence](evidence/2026-12-08-fluxshield-tv-coverage.md#3b-black-video-with-fluxshield-on-the-players-preroll-check) at its source, while the streaming wait cap remains as a fallback.
    - Checks run, all passed: Rust tests for the insertion and replacement, unchanged bodies (other endpoints, malformed JSON, missing object, repeated or escaped keys, non-boolean value, size and depth limits), rule parsing and `unless` gating, plus the packaged-rules C ABI test; 58 Rust tests in total, `cargo fmt --check` and clippy `-D warnings`. The module check links 23 exported functions matching the header and the GN list. `npm run check` (169 tests), the native Java logic checks, and patches 0001 to 0007 applied in order on `5b112bd`.
    - Added but not yet run: the C++ end-to-end test `MarksThePlayerRequestAsPlaybackWithoutAds` (marked on the player endpoint, unchanged on another endpoint, with "Fast-forward video ads" and with FluxShield off). It runs in the `content-engine-tests` stage.
    - Pending device gates: that the TV client sends the player request body in memory (otherwise it is not marked), that videos start without a black screen with FluxShield on, and that watch history and resume points are unchanged.
  - Static audit of the code not compiled since the last APK build (`00b1552`), 2026-12-08:
    - `VireoFluxRulesUpdater.java`: every import is used, and every symbol is defined. The snapshot is committed with `AtomicFile`, and a read-back confirms it before the generation floor advances. Finding, fixed: the three files of the older layout were never deleted after migration, so a superseded rule copy stayed in app storage. They are now deleted after the snapshot is confirmed ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md)).
    - Patch 0007: it uses existing imports and handles a missing display. Finding, fixed: the bundle read the output mode only once per document (see "Auto quality bounded by the display mode").
    - Patch 0004: the only change is the `ads.fast-forward` option name, kept identical across the bundle, the native allow-list and the packaged rules by `tests/regression/fluxshield-response-options.test.ts`.
    - Checks run: `tooling/test-native-java-logic.py` (native Java logic and stored snapshot), patches 0001 to 0007 applied in order on `5b112bd`, `npm run check`, `cargo test --release`. Not run: an engine build (`content-engine-tests`, `full-apk`), held by the owner.
  - Details and device gates: [evidence/2026-12-08-fluxshield-tv-coverage.md](evidence/2026-12-08-fluxshield-tv-coverage.md).


## Video binding across video changes, failed loads and seeks

Status: host-verified, 2026-12-08; not validated on Android TV hardware. Found in an end-to-end walk of one video on `623a045`; each case was reproduced in host tests before the fix.

- Next video bound too early (`core/runtime/tv-document.ts`): the TV client can change the route to video B while the element still plays A, and quick changes (A, B, C) can leave it on an intermediate video. VireoPlayTV then bound the requested video to another video's playback, quality and frame rate, which could switch the display mode twice. The route's last 8 video ids now tell the requested video from the loaded one: when the player reports, through `getVideoData().video_id`, one of those ids while the route asks for another, the element is not bound until the player reports the requested one. An id the route never showed (for example an ad's) or no report at all does not hold binding back, so it never waits on a signal that might not come; without a report, binding follows the route and corrects itself on the next video's metadata. Revised 2026-12-08 after a re-audit of `4115828`: the first rule compared only with the bound video and failed for A, B, C.
- Player API failures: reads of the page's player (`getVideoData`, `getStatsForNerds`) go through one guarded reader, and the sync that every event runs catches any failure. Before, a throwing read during the first sync reached the startup error path and stopped the whole runtime for that page.
- A failed load belongs to the requested video: an element with `error` set is bound to the route's video with its code, whatever the player still reports. Limit: if A fails and the route moves to B before B starts loading, B briefly shows A's error until B loads.
- Error before metadata: binding required `readyState > 0`, and the document listened only to `loadedmetadata` and `playing`, so a load that failed first never reached the playback state. A media `error` event (captured; image and script errors are ignored) now runs the same sync, and an element with `error` set is bound and recorded as `error` with its code.
- Seek without a video (`core/runtime/vireoflux-runtime.ts`): after unbinding, the session keeps its id in phase `idle`, so `playback.seekBy` and `seek.toPercent` reported success without seeking. They now act only on a bound session that has not failed.

Checks run: `tests/unit/media-session-binding.test.ts` (the player still reporting A, then B; the reverse order, loaded before the route changes; no report; A, B, C with the player on B; an ad id; a player API that throws at startup and answers later; B failing while the player reports A; a failed load before metadata, with an image error ignored; seeks after unbinding) and `tests/regression/playback-efficiency.test.ts` (second switch during a hold). The new tests fail on `623a045` (the three re-audit cases on `4115828`) and pass with the fix. `npm run check` (181 tests) passed.

Device gates: listed in [PENDING-WORK](PENDING-WORK.md).

## Audit of `9ad0054` (2026-12-08)

Status: host-verified; not validated on Android TV hardware. One consolidated read-only audit of all areas; the four code findings below are fixed together. Each test fails on `9ad0054` and passes with the fix.

- Error phase could not recover (`core/lifecycle/playback-state-machine.ts`): `error` allowed only `loading` and `idle`, so a player that recovered on the same element and video, without a new load, left the session in `error`. Seeks, SmartSkip and the HUD then stayed blocked. `error` now also allows `playing`, `paused`, `buffering` and `seeking`, and the error code clears on recovery. Test: `tests/unit/media-session-binding.test.ts`, "leaves the error phase when the player recovers in place".
- Frame rate request in flight (`modules/display/flux-display.ts`): the result of `setFrameRateHint` was not checked against the setting and the playback. Turning matching off, disabling FluxDisplay or ending the playback while it was pending left the new rate applied with nothing to restore it, and still paused the video. The request is now undone (restored when `restoreOnExit` is on, unless a newer request has taken over), with no hold. Test: `tests/regression/playback-efficiency.test.ts`, "Frame rate request in flight".
- Player API location (`core/runtime/tv-document.ts`, `core/runtime/player-api.ts`): quality, the player's video id and the stats were read only from a `#movie_player` or `.html5-video-player` ancestor, while the TV client keeps its API on `#ytlr-player__player-container-player` ([TV client evidence](evidence/2026-12-05-tv-client-cloud.md)). The marked root is still used when it has the method; otherwise the nearest ancestor that has it is used, as for audio tracks. Test: "reads the player API from an ancestor without the player class markers". Whether the marked root exists on the TV is a device gate.
- Frame rate after returning from Home (requires TV): the platform can give the video a new surface, which has no frame rate. On return to the foreground, the requested rate is sent again, with no hold. Same rate, so no mode change when the surface was kept. Test: "sends the same rate again after the app returns to the foreground".
- Documentation: `docs/PENDING-WORK.md` named the last built APK (`b5a5021`) as the device candidate without saying that `main` has moved on; the table now records it. The bundle size in the 2026-12-07 Material 3 entry is a dated record and stays as written.

Checks run: `npm run check` (185 tests), 58 Rust tests with fmt and clippy, and the native Java logic checks. No native change, so the patches are unchanged since `9ad0054`.

Engine evidence on `bea2632` (2026-12-08), [run 48180798950](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48180798950): every C++ change since `b5a5021` compiled (request proxy hold limits and whole-pipe reads, player request mark, rule storage), and these GTests passed: `MarksThePlayerRequestAsPlaybackWithoutAds`, `CapsTheWaitOfASmallStreamingResponse` (including the 64 KiB body declared as 5 bytes), `StreamsOverBudgetResponseWhenTheConsumerIsSlow`, `PrunesAdSchedulingFromAuthorizedPlayerResponse` and the other end-to-end tests, 18 of 19. The one failure was an outdated expectation in the rule channel test, fixed in the patch (see the signed rule channel entry).

## FluxDisplay pause while switching refresh rate

Status: host-verified, 2026-12-08; not validated on Android TV hardware.

Why: with **Match frame rate** on and **Seamless switches only** off, the TV may blank the screen while it changes display mode, and the video keeps playing during that time, so the first second or two after the switch is lost. **Display → Pause while switching** (`display.switchHoldMs`: off, 0.5, 1, 1.5, 2 or 3 s; off by default) pauses the video for that time after a switch request and then resumes it.

Behavior (`modules/display/flux-display.ts`):
- It holds only when every condition is met: the setting is on; seamless-only switching is off (a seamless switch keeps the picture); native reports at least two distinct refresh rates in `supportedRefreshRates` (with one rate no mode change is possible); the request was accepted. A request for the rate already set sends nothing and holds nothing.
- A playing video is paused at once. A video still starting is watched instead: if it starts before the time is up, it is paused for the time left; if it starts later, it is left alone. Review finding, 2026-12-08, fixed: the frame rate is usually requested on `loadedmetadata`, once per video and before playback starts, so the first version, which held only a video already playing, would rarely have acted.
- At most one hold is pending; a new switch replaces it. Fixed 2026-12-08: a second switch during a hold of the same video found it paused by the hold, waited for a start that never came and left it stopped; the video now stays held for the new time and resumes once. A hold of another video is resumed when replaced. Resuming checks that the video is still paused and that the playback is the same and has not gone idle or ended.
- A viewer resume during the hold ends it, and the timer does nothing after. Turning frame rate matching off, or disabling FluxDisplay, resumes at once. An ended playback is never resumed.
- Limits: a viewer pause during the hold cannot be told apart from the hold itself, because pausing a paused video fires no event, so the video resumes when the hold ends. Pausing a video the player has just started rejects the player's pending `play()` call; how the TV client handles that is a device gate.

Checks run: `tests/regression/playback-efficiency.test.ts` covers the pause and the single resume, no second hold for the same rate, no hold when off, seamless-only, on a single refresh rate or for a video that never starts, a video that starts during the switch (held only for the time left) or after it (left alone), a viewer resume, a new playback, and frame rate matching turned off during the hold. Removing the seamless-only condition fails the suite. `npm run check` (174 tests), 58 Rust tests with fmt and clippy, the native Java logic checks and patches 0001 to 0007 applied in order on `5b112bd` passed. No native change; the refresh rates already come from the capability query of patch 0004.

Device gates: listed in [PENDING-WORK](PENDING-WORK.md).

## FluxDisplay picture-in-picture

Replaced on 2026-12-24: the standard web API used until then opened a window without video. See [picture-in-picture and settings that did not act](#picture-in-picture-and-settings-that-did-not-act-2026-12-24).

## Unified Vireo logo (2026-12-22)

The owner approved one logo for the three Vireo apps: a ring around a folded V with a play mark, followed by the rest of the name. Since 2026-12-23 the emblem stands for the letter V, the lettering is "ireoPlay", and "TV" in four colours replaces "Android TV" on the line below. The letters are drawn with one round stroke in the generator, without a font; their size, stroke and margins are the same in the three apps. The app name shown on the TV and in the interface is VireoPlayTV since 2026-12-23. The package, signing key, repository, update URLs and APK file names keep the previous identifier, because installed versions look them up by exact name. The engine APK with these strings has not been built yet. This logo replaces the artwork of the 2026-12-14 section below.

- The [card](../assets/brand/vireoplay-readme.svg) is 1280 × 480 with transparent rounded corners. The [TV banner](../assets/brand/vireoplay-banner.svg) is 320 × 180 (160 × 90 dp), opaque to every edge. It sets the name and "TV" on three lines so that the emblem is 144 units high and the artwork keeps a margin of 10 units on the left. The previous emblem was 88 units high.
- The adaptive icon ring is 70 dp, because the [TV icon guidelines](https://developer.android.com/design/ui/tv/guides/system/tv-app-icon-guidelines) state that the inner 72 dp are never clipped. The legacy icon ring is 47 of 48 dp. The fold and the ring use vector gradients (API 24, the minimum here).
- FluxUI uses a one-colour version. The Settings thumbnail is in full colour and its encoded size grows from 6,080 to 44,292 bytes.

Host checks: `--check` matches, `npm run check` passes and the XML was previewed in Chromium at 160 × 90 and 400 × 225. Not verified: `aapt2` compilation, the engine build and the appearance on a TV.

## Rounded launcher artwork (2026-12-14)

The previous opaque rectangle and full-bleed legacy icon hid the outline. The [README artwork](../assets/brand/vireoplay-readme.svg) is a vector reconstruction of the supplied reference. Its 1272 × 538 black plate has transparent corners. The [TV banner](../assets/brand/vireoplay-banner.svg) scales the same geometry uniformly to 286.2 × 121.05 within a 320 × 180 viewport (160 × 90 dp). It retains the independent TV badge. The 48 dp legacy icon uses a circular backing. Adaptive launchers control their own mask. The 65 dp ring remains within the 66 dp safe area on 108 dp layers. See [TV launcher guidance](https://developer.android.com/design/ui/tv/guides/system/tv-app-icon-guidelines) and [adaptive icon layers](https://developer.android.com/develop/ui/views/launch/icon_design_adaptive).

The ring uses opposite contour directions so the centre stays open with normal winding. Even-odd fill across the wordmark cut holes at overlapping strokes. FluxUI and Settings use the standalone cyan mark. The thumbnail averages 8 × 8 coverage samples with constant RGB at its edges. Its encoded size fell from 7,692 to 6,080 bytes. [Regeneration](BUILD.md#reproduce-brand-assets) includes patch 0002.

Host checks: generated outputs match, six resources compile with Build Tools 36 AAPT2, eight patches apply at Cobalt 27.lts.30, and Chromium previews cover 160 × 90 and 320 × 180. The launcher may add its own tile background. Verify the launcher, system startup icon and Settings on an installed APK.

## FluxUI settings panel

### Repeated remote navigation (2026-12-14)

With motion enabled, the 200 ms list transition restarted before the previous move finished. The focused row temporarily left the visible list during held D-pad input. Earlier reduced-motion checks missed this. The list and thumb now follow focus immediately on both single and repeated presses. Panel entry, focus and switch animations remain. Short lists skip row position and height reads when all items fit.

Compared against `2dc58f5` in desktop Chromium with Roboto, Spanish, 1920 × 1080 and normal motion. Open FluxShield, send 13 Down then 13 Up events twice, marking each direction's subsequent events as repeats. Sample the focused row against the list bounds 50 ms after each event. More than 2 px clipped in 32 of 52 samples before (104 px maximum) and zero after (0 px maximum). Across the ten pages, 720 focus checks in English and Spanish at 720p, 1080p and 2160p found no clipping or horizontal overflow. Holding Right into FluxVideo kept Auto and Back restored focus.

[TV Material type scale](https://github.com/androidx/androidx/blob/androidx-main/tv/tv-material/src/main/java/androidx/tv/material3/tokens/TypeScaleTokens.kt) line heights are expressed relative to the system font. At 1080p the row label line increased from 30 to 36 CSS px, balanced by reducing vertical padding by 3 px per edge. The footer uses a 24 px line at that resolution. See `flux-ui-scroll.test.ts` and `flux-ui-css.test.ts`. Check [D-pad navigation](https://developer.android.com/training/tv/get-started/navigation) and input-to-display latency on the physical TV with Cobalt 27.lts.30 gold.

**Single-press glide (2026-12-15).** After 0.1.11 a report said the remote felt jerky in the panel. Frame times had not changed. The cause was the immediate follow: every move jumped the list about 123 px in one frame. A single press now glides the list and thumb for 150 ms (`--vf-ease`); a held key (repeat), resize and content changes still snap, so a held key never trails the focus. Reduce motion still turns the glide off. Measured in desktop Chromium on the FluxSkip page, 1920 × 1080, Spanish, CPU 6× slower, 14 Down then 14 Up twice. The table lists the largest per-frame list move and the frames where the focused row was more than 2 px outside the list.

| Build | Single presses 250 ms apart | Single presses 90 ms apart | Held key (repeat) |
|---|---|---|---|
| 0.1.9 (`42d65a9`, 200 ms transition) | 49 px; 128 frames, 123 px max | 57 px; 106 frames, 134 px max | 68 px; 107 frames, 166 px max |
| `d4c9da9` (immediate follow) | 123 px; 0 frames | 123 px; 0 frames | 123 px; 0 frames |
| `d6be55a` (glide) | 43 px; 75 frames, 96 px max | 44 px; 58 frames, 73 px max | 123 px; 0 frames |
| `d6be55a`, TV input (no repeat flag) | 43 px; 83 frames, 96 px max | not run | 53 px; 58 frames, 94 px max |
| Held-key tracker, TV input | 43 px; 87 frames, 96 px max | not run | 123 px; 0 frames |

Frame p95 stayed at 17 ms with no frame over 50 ms in every run. On a single press the next row slides in, so it is partly outside the list for about 150 ms; it never trails after a held key. `flux-ui-scroll.test.ts` checks that a repeat snaps and a single press glides. Confirm on the TV that single presses feel smooth and held D-pad input stays on the focused row.

**Held keys on the TV (2026-12-15).** The pinned engine never sets `KeyboardEvent.repeat`. [`CobaltActivity.onKeyDown`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java#L377-L399) forwards every key-down, auto-repeats included, as a new `KeyEvent` with repeat count 0, and [`ImeAdapterImpl.getModifiers`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/content/public/android/java/src/org/chromium/content/browser/input/ImeAdapterImpl.java#L533-L551) maps only the meta state, never `kIsAutoRepeat`. So on the TV a held D-pad key would have glided and trailed like 0.1.9 (the `d6be55a` TV-input row), and the existing guards for held Right into a page, held OK on a row or the skip prompt, and the key still held when Share opens never saw a repeat. These guards were proven only in desktop Chromium, which sets the flag. `core/runtime/key-repeat.ts` now marks a key-down as a repeat while the same key has had no key-up, up to 1.6 s after its last key-down; window blur, `pagehide` and `visibilitychange` clear it. Element blur does not: the first browser run cleared it on every row focus change, and a regression test now covers that. FluxUI and FluxShare share one tracker per window, attached at runtime start. TV input in the table above is synthetic `KeyboardEvent`s without the repeat flag, one key-up after each held run. `key-repeat.test.ts`, the TV-input part of `flux-ui-scroll.test.ts` and the FluxShare focus test in `playback-efficiency.test.ts` fail without the tracker. Confirm on the TV: hold Down and Up in a long page, hold Right into FluxVideo, hold OK on a switch, and hold OK on Share.


### Remote ownership (2026-12-13)

- Against `f7c6173`, holding Right to open FluxVideo changed Auto to 2160p. Repeated Right is consumed until a fresh Right adjusts the value. Vertical repeats still scroll. Back belongs to the focused surface. Removed the redundant document-level Back command and duplicate panel cleanup.
- One window capture listener handles the panel and manual skip prompt while FluxUI is enabled. In desktop Chromium at 1920×1080, Spanish on an RTL host, a later window capture listener received 30 of 30 navigation events across ten pages before and zero after. Earlier listeners can still run. MediaPlayPause passed through. Held OK then fresh OK selected the prompt once and restored focus. English and Spanish retain their own LTR direction.
- With dimming disabled during playback, 100 Down presses made zero idle preference queries instead of 100. The bundle dropped from 175,443 to 175,110 bytes. These counts do not establish TV frame time.
- Coverage in `flux-architecture`, `flux-ui-speech` and `player-tools`. Follow [Android TV navigation](https://developer.android.com/training/tv/get-started/navigation) on Cobalt 27.lts.30 with a physical remote. Verify native Menu, held Right, Back, media keys, skip and QR focus. No Android key mappings changed.

### Focus and reused menus (2026-12-13)

- Compared with `c72b720` in desktop Chromium, reduced motion, English and Spanish at 1280×720, 1920×1080 and 3840×2160. Traversed ten pages in both directions (120 focus checks per combination). Substituting monospace for the system font on the last FluxSkip row without resizing the window clipped 166 px in Spanish at 1080p. Observing list and track dimensions while open reduced this to zero across all six cases. Window resize remains the fallback without ResizeObserver.
- A synthesized click on the first switch left focus on the last row. The click now focuses its target before activation, keeping the next remote action aligned with [TV navigation](https://developer.android.com/training/tv/get-started/navigation). On FluxShield at 1080p in Spanish, 13 Down and 13 Up presses made 17 scroll thumb style assignments instead of 52, counted with a style proxy. This measures writes only. The module bundle grew from 175,245 to 175,443 bytes.
- Reusing a card popup after changing its target queued the previous video. Refresh only owned entries on open. Offer queue actions for a single unambiguous video ID. Leave non-extensible lists to the client. Unrelated command batches pass through without a temporary command array.
- Regression coverage in `tests/unit/flux-architecture.test.ts` and `tests/unit/flux-ui-scroll.test.ts`. On Cobalt 27.lts.30, verify physical remote focus, font changes, long press on consecutive tiles, queue contents and Back on device. Frame timing remains unmeasured.

Host checks on 2026-12-12 used Chromium, the runtime bundle, a focusable background button and a delayed update response. A held OK left the QR visible. Settings and a manual skip prompt could not take its focus. Clicking outside Settings left the background button untouched. Tab cycled inside the panel and the D-pad stopped at each end, following the [modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [TV navigation guidance](https://developer.android.com/training/tv/get-started/navigation). Leaving Updates and returning before the reply produced zero native dialog requests.

At 256 skip exceptions the panel reported the limit. A queued video showed a pending count until playback advanced. At 200% caption size, 100 repeated Right events went from 200 full settings serializations to zero under the same conditions. This counts calls to JSON.stringify. Device timing, accessibility and physical remote behavior remain unverified. Repeat with the packaged bundle on Cobalt 27.lts.30 before release.

`FluxUI` (`modules/interface/flux-ui.ts`) draws a right-side panel over the TV client and mounts no permanently visible button. It does not restyle TV client tiles, focus or layout. The **AMOLED black** setting (`ui.theme`, default `amoled`) only switches VireoPlayTV surfaces to black. It never paints TV client surfaces: the engine shows video on a punch-through surface behind the page, and the earlier rule that painted the document, `body>#container`, `ytlr-app`, `ytlr-guide-response` and `ytlr-watch-page` black hid playback (black screen reported on device). `tests/unit/flux-ui-css.test.ts` keeps client selectors out of the stylesheet. VireoPlayTV surfaces are flat: there is no full-screen blending layer and no blurred shadows, and the one 240 ms entrance animation changes only transform. Frame cost has not been measured on TV hardware. The main menu lists one card per technology (FluxShield, FluxVideo, FluxAudio, FluxPlayback, FluxSkip, FluxCaptions, FluxDisplay, FluxClarity, FluxDiscovery, FluxUI, FluxUpdate, FluxSupport) with an original line icon, a tagline and a summary: the state of its main switch, or the value of its main list. OK or Right opens that technology's page: TV Material 3 list items grouped under section headers, using only switches, lists of options (radio buttons, or checkboxes where several can be on), actions and information rows ([TV Material 3 settings lists](#tv-material-3-settings-lists-2026-12-20)). Up and Down move without wrapping. OK toggles a switch or opens a list; Right also opens a list. Left and Back (`Escape`, `Backspace`, `GoBack`, `BrowserBack`) return one level: list, page, menu, focused on the entry just left. From the menu, Back closes the panel and restores the previous focus. The panel's height follows its content. While open, a window capture listener consumes navigation keys so they never reach the client underneath. Text comes from `modules/interface/flux-strings.ts`, in English or Spanish. An explicit `ui.locale` of `en` or `es` sets the language; the default `auto` follows the TV system language. The clock is off by default.

Entry points:

- The remote Menu or Settings key. `MainActivity` calls `CobaltActivity.requestVireoFluxSettingsPanel()` (patch 0004), which evaluates one fixed script that dispatches `vireoflux:open-settings`. It does so only when the verified bundle was injected into the current primary page of an authorized TV URL. Otherwise the native FluxShield dialog opens as a fallback.
- The **VireoPlayTV** section, first in the TV client's Settings page, added by the native engine to the settings response (see [ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)). It works with any remote: Settings, then OK on "VireoPlayTV settings" ("Ajustes de VireoPlayTV" in Spanish), the first row, with an icon, a summary and an "Open settings" button. Host evidence: `tests/regression/settings-entry.test.ts`, the Rust `settings_entry` tests and the C smoke test.
- The **VireoPlayTV** entry in the in-player playback-settings menu, next to "Next in queue" and "Undo skip". The former "Speed up" item was removed because speed is in the panel.

The event carries no data and only toggles the panel. A page that dispatches it gains nothing beyond opening the panel.

Live TV client check, 2026-12-05. The live TV document (`https://www.youtube.com/tv`, client `TVHTML5` 7.20261202.16.00) was loaded in Chromium with a Cobalt user agent through the session proxy, and the module bundle was evaluated the way patch 0004 does.

- **CSP blocks inline styles (fixed).** The document sends `require-trusted-types-for 'script'` and `style-src 'self' 'nonce-…' fonts.googleapis.com www.gstatic.com`. A `<style>` element inserted by script is never applied there, which affected FluxUI, CosmeticShield and FluxCaptions. All three now use `core/runtime/document-stylesheet.ts`, an adopted constructed `CSSStyleSheet`, without weakening the policy. On the live page, the inline element did not apply and the adopted sheet did. Regression test: `tests/regression/csp-stylesheets.test.ts`.
- **Panel on the live page.** It opens through `vireoflux:open-settings`, navigates its pages, and Back twice closes it and returns focus to the client. With AMOLED on, only VireoPlayTV surfaces use the AMOLED palette. The TV client and playback surface retain their own styles.
- **Measured settings list metrics** (1920×1080), the basis of FluxUI row height: 24px Roboto 400 labels, 81px rows, 18px radius, 19.5/24/19.5/18px padding, focused `#f1f1f1` with `#0f0f0f` text, `YTSans` 700 titles, and 24px 700 `#aaaaaa` section headings.
- **Material 3 panel (2026-12-07).** FluxUI uses a Google Sans Flex subset (replaced by the system typeface on 2026-12-09, see below) and Material Symbols Rounded icons, tonal surfaces, a 1.03 focus scale (1.05 since the [TV Material 3 list items](#tv-material-3-list-items-skip-button-and-share-dialog-2026-12-20) change) and Material 3 switches. The page's `font-src 'self' fonts.googleapis.com fonts.gstatic.com www.gstatic.com www.youtube.com` refuses `data:` fonts (checked on the live page), so the font is added with the FontFace API from bytes, once, when a VireoPlayTV surface first appears. On the live page, signed out, the panel rendered in the bundled font with the new icons and switches. The module bundle grew from 148,078 to 199,597 bytes (font 31,244 bytes of WOFF2, base64 in the bundle). Startup, memory and focus frame time on the device are not measured yet. Pending device gates: D-pad focus and scrolling on every page with the remote. Host evidence: `tests/unit/flux-ui-css.test.ts`.
- **Settings page data.** The client's settings page is filled from `/youtubei/v1/account/get_setting` as `items[] → settingCategoryCollectionRenderer → items[] → settingActionRenderer` (`title`, `summary`, `thumbnail`, `itemId`, `serviceEndpoint`, `actionButton`). Only the field structure was recorded, no values. Adding a VireoPlayTV entry there is a separate change.

- **Reduce motion scope.** The `ui.reduceMotion` option (off by default) sets `transition:none` and `animation:none` on every element of the TV document, not only on VireoPlayTV surfaces, so the client's own motion stops too. This is the one exception to the rule above that FluxUI does not restyle the client. The risk is a client screen that waits for a transition or animation to end; it is listed as a device gate. The system `prefers-reduced-motion` preference affects only VireoPlayTV surfaces.
- **Stepper semantics (2026-12-08; superseded 2026-12-20, no steppers remain).** Stepper rows have `role="spinbutton"` with `aria-valuetext`, `aria-valuenow`, `aria-valuemin` and `aria-valuemax`, as the WAI-ARIA spinbutton pattern requires. Numeric steps (watched percentage, default speed, dim delay, caption size) expose the number. Named choices (quality, codec, skip policy) expose their 1-based position, with the name as `aria-valuetext`, as in the W3C date-picker spinbutton example. Host evidence: `tests/unit/flux-architecture.test.ts`. TalkBack announcement is a device gate.

Host-verified: unit tests cover panel structure, focus movement, steppers, Back focus restoration, Spanish rendering, locale resolution, localized menu labels and the native open event. Chromium screenshots at 1920×1080 show no console errors. Physical-remote focus, Menu key delivery, font rendering and low-memory behavior on a TV are pending device validation.

### Header and type scale (2026-12-13)

- **Problem (rendered in Chromium at 1920 × 1080 with Roboto, `42d65a9`).** The header chip ("FluxShield off") repeated the FluxShield row state on the menu and appeared on every page, where on long page titles it touched the title. Menu rows showed "On" in a pill and "Off" as bare text. The header read "VireoFlux" instead of the product name. The title used weight 600, which static Roboto (Android 11 and earlier) lacks, so it rendered as Bold there.
- **Change.** The header chip and its strings are removed; FluxShield's state stays on its row. Off states use the same pill as On on a neutral tonal surface. The header reads "VireoPlayTV". Weights and tracking follow [androidx tv-material `TypeScaleTokens`](https://github.com/androidx/androidx/blob/androidx-main/tv/tv-material/src/main/java/androidx/tv/material3/tokens/TypeScaleTokens.kt): title large 400, title medium and label 500, tracking 0.2 sp on labels and descriptions, 0.1 sp on values, 0.5 sp on hints; chips keep none. Sizes, line heights and the 81 px rows are unchanged.
- **Checks.** Chromium renders of the menu and FluxPlayback page in English and Spanish, before and after: no console errors, and every description wraps to the same number of lines as before (one Spanish description wraps to two lines in both). `tests/unit/flux-architecture.test.ts` asserts the header title and the absence of the chip; 264 TypeScript tests passed. Font rendering on a TV is pending device validation.

### Menu entries in the TV client format (2026-12-13)

- **Problem (static, TV client base module `kabuki.base_cr_ola`, 2026-12-13).** `TvCommandAdapter` added its playback-settings and long-press entries only to `menuRenderer`, `multiPageMenuRenderer` and `overlayToastRenderer` items, as `menuNavigationItemRenderer`. The TV client's base module contains none of those menu renderers. It builds its popups as `overlayPanelRenderer` with `content.overlayPanelItemListRenderer.items` of `compactLinkRenderer` (`title`, `icon`, `serviceEndpoint`), alone or as the `actionPanel` of `overlaySectionRenderer.overlay.overlayTwoPanelRenderer`, and closes them with `signalAction` `CLOSE_POPUP` inside a `commandExecutorCommand`. The 2026-12-05 capture saw the long-press menu open as `ytlr-overlay-panel-renderer` ([evidence](evidence/2026-12-05-tv-client-cloud.md#6-follow-up-capture-guide-entries-player-channel-and-long-press-menu)). The entries were therefore likely never shown on the TV client (**hypothesis** until the device gate below).
- **Change.** The adapter also reads both overlay panel shapes. There it adds `compactLinkRenderer` items whose endpoint is a `commandExecutorCommand` with `CLOSE_POPUP` followed by the VireoPlayTV action; the wrapper runs the action and forwards only `CLOSE_POPUP`, as a copy, so the item still works when pressed again. The video of a long-pressed tile is also read from `compactLinkRenderer` endpoints. The earlier menu shapes keep their earlier items.
- **Attach timing.** In headless Chromium the client's command dispatcher (`_yttv.<key>.instance.resolveCommand`) appeared 312 to 561 ms after navigation, while the adapter retried for 500 ms and then waited for `load`. It also listened for `yt-navigate-finish`, which the TV client never fires. That listener is replaced by a capture `keydown` listener that attaches on the first remote key while still unattached and is removed afterwards; nothing polls. A pending retry no longer wraps the dispatcher a second time.
- **Checks.** `tests/unit/flux-architecture.test.ts`: overlay injection in both shapes with deduplication, video id from `compactLinkRenderer`, two presses each running the action and forwarding only `CLOSE_POPUP`, and attach on a late key with no double wrap. Both new tests fail against the previous adapter. Device gate: signed-in long-press menu on home, search and watch-next tiles, and the playback-settings menu, on a TV.

## FluxGuide and per-channel actions

Status: host-verified, 2026-12-06. Not validated on Android TV hardware. The guide option names change patch 0004, so this needs one engine build.

Evidence comes from the signed-out live TV client capture of 2026-12-05 (`TVHTML5` 7.20261202.16.00), recorded in [the cloud evidence note](evidence/2026-12-05-tv-client-cloud.md#6-follow-up-capture-guide-entries-player-channel-and-long-press-menu).

- **FluxGuide.** The `guide` response lists each side-menu entry as a `guideEntryRenderer` with a `navigationEndpoint`.
  - Music, Live, Gaming, News and Sports open `browseEndpoint.browseId` values `FEtopics_music`, `FEtopics_live`, `FEtopics_gaming`, `FEtopics_news` and `FEtopics_sports`. The Shorts entry opens a `reelWatchEndpoint`.
  - **FluxShield → Hide <entry> in menu** removes that entry. **Hide Shorts** now also removes the Shorts entry.
  - FluxShield must be on, as for every option.
  - The fixture `tests/fixtures/tv-client/guide.json` is the captured response, with tracking fields and the response context removed. The Rust test `captured_guide_entries_follow_their_own_options` checks that:
    - with no option, nothing changes;
    - each option removes only its own entry;
    - with all options, the six fixed entries remain.
- **Shorts after the 0.1.11 reports (2026-12-15).** Users with Hide Shorts on still saw the Shorts side-menu entry, and edits seemed to have no effect.
  - Host check, guest session, client `7.20261213.19.00`. The packaged filter removed all 107 `LOCKUP_CONTENT_TYPE_SHORT` lockups from a live `search` response (1,291,012 to 129,649 bytes, valid JSON, also in place as the engine calls it). It also removed the `reelWatchEndpoint` Shorts entry from the live `guide`. In Chromium, the 0.1.9 and 0.1.11 bundles both sent `feed.shorts` to the native bridge when the row was toggled with the remote. The signed-in guide was not captured.
  - The Shorts rule matched only an entry that opens `reelWatchEndpoint`. The guide now also drops the entry by its own icon, `icon.iconType="YOUTUBE_SHORTS_FILL_24"` (present in the live guide and in the fixture), whatever command it opens. The live guide also carries `startupBehaviours[].launchToShorts.resumeToShorts`, which can reopen the app in the Shorts player; that behaviour is dropped too. Both follow `feed.shorts`. That the signed-in entry uses another command is a **hypothesis**, which the icon rule covers either way.
  - Pruning applies only to responses fetched after a change, so the page and menu already on screen kept their Shorts. When a FluxShield option or FluxShield itself changes while the panel is open, closing the panel now sends the client's own refresh, the command its side menu dispatches: `signalServiceEndpoint` `CLIENT_SIGNAL` with `signalAction` `SOFT_RELOAD_PAGE`, target `left_nav` (kabuki modules of 2026-12-15; the network-error Refresh button uses the same signal). It waits until the panel's native writes and the option sync have settled. It is skipped on the watch page and in the Shorts player, where it would stop playback.
  - Rule list generation `1797305912`; the rules workflow signs and publishes it from `main`, so installed apps receive it without a new APK.
  - Checks: Rust `shorts_option_removes_the_guide_entry_by_icon_and_the_shorts_startup` and the existing guide fixture test (64 Rust tests, clippy clean); the live guide pruned to valid JSON without Shorts entry or startup behaviour; the end-to-end document test in `tests/unit/flux-architecture.test.ts` (no refresh on the watch page or without a change, one refresh with the client signal on a browse page), which fails without the change; `tests/unit/latest-value-sync.test.ts`. Device gate: signed-in side menu without Shorts, and the refresh after closing the panel.
- **Music header after 0.1.9 (2026-12-15).** Reported: the Music page lost its top video header. The TV client renders `tvMastheadRenderer` only as the content of an `adSlotRenderer` (`adSlotRenderer.fulfillmentContent.fulfilledLayout…renderingContent.tvMastheadRenderer`, with `tvMastheadCreativeInfoRenderer` and a watch button). FluxShield removes `adSlotRenderer` since 2026-12-08. The header that disappeared is therefore most likely the paid masthead. Non-ad page headers (`heroCarouselHeaderRenderer`) match no rule. Device gate: with FluxShield off, the header shows an ad badge.
- **Channel of the playing video.** The TV player element `#ytlr-player__player-container-player` exposes `getPlayerResponse()`, whose `videoDetails` carries `videoId` and `channelId`. `readPlayerChannelId` (`core/runtime/tv-document.ts`) accepts the channel only when `videoId` matches the bound video and the id has the `UC` + 22 character form; any error returns no channel.
  - In headless Chromium playback did not start and the method returned null. Whether it is populated during playback on a TV is a device gate.
- **Actions that use the channel.**
  - **Playback → Speed for this channel** saves the current speed for the channel, or removes a saved one.
  - **Skip → Skips on this channel** adds the channel to, or removes it from, the exempt list that FluxSkip already honoured but nothing could fill.
  - **Skip → Time saved** shows the time skipped since the app started.
  - Without a known channel, both channel actions report it and change nothing.
  - Tests: `tests/unit/channel-actions.test.ts`.
- **FluxConnect removed.** No component read its network or pairing state. Phone pairing with a TV code is the TV client's own feature ([below](#youtube-account-activation-and-phone-pairing-on-tv)). Stored `connect` settings are dropped on the next save.

## ClearView collection cards

Playlist and mix lockups (`yt-collection-thumbnail-view-model`) show one video's artwork, but their title is the collection's. ClearView used to take the video id from that artwork and could replace the collection title with a video title. It now skips such cards. The ordered title selectors no longer fall back to the first `span`, which could be a duration or a badge.

- Fixture: `tests/fixtures/tv-client/tile-search-mix.html`, a captured search mix lockup.
- Test: `tests/regression/clear-view-tv-dom.test.ts` fails on the previous observer and passes now.

## Player tools: FluxSeek, FluxDim, FluxShare and FluxVault

Status: host-verified; not validated on Android TV hardware. Bundle only, so no engine patch changes.

- **FluxVault** (`core/configuration/configuration-store.ts`) fixes CFG-01, where a failed settings write left memory changed and storage unchanged. Every load, update, restore and reset runs in one queue. A change is computed from the latest committed settings, written, and only then exposed through `get()` and the `changed` event, so concurrent updates are applied in order and none is lost. The previous settings text is kept under `vireoflux.settings.backup` (at most 64 KiB) before a schema migration, when stored data is unreadable, and before a restore or reset. **Interface → Restore previous settings** swaps the current settings with the backup, so pressing it again undoes it. **Reset settings** returns to defaults. Both keep FluxShield's on/off state, which the native engine owns. Exporting and importing settings between devices is not implemented: the TV has no agreed input channel for importing yet.
- **Native backup copy, one write per burst (2026-12-14).** Each settings write also called `storeSettingsSnapshot`, a synchronous native call on the page's main thread that validates the JSON and stores it in `vireoflux_backup.xml`; a held Left or Right on a stepper made one call per step. Only a restore reads that copy, so `MirroredSettingsStorage` now writes it once the settings have been unchanged for one second (`SETTINGS_MIRROR_DELAY_MS`), and at once on `visibilitychange` to hidden and on `pagehide`. Web Storage is still written on every change. If the process ends within that second while the page stays visible, the backup copy lags one change behind until the next change. Checks: `tests/regression/native-services.test.ts` (five changes inside the quiet time make one write with the last value; `flush` writes a pending copy once) and the end-to-end document test in `tests/unit/flux-architecture.test.ts` (no native call when a row is toggled, one at `pagehide`); that test failed against the previous code, which made two calls. Not measured on a TV: the time saved per key press is unknown.
- **FluxSeek**: with **Playback → Number keys jump** on (off by default), keys 0 to 9 jump to 0% to 90% of the bound video through the `seek.toPercent` command. The command declines when the option is off, no video is bound or the duration is unknown or infinite (live), so the key then reaches the TV client unchanged. Keys typed into a text field are never taken. Whether the TV client already handles number keys itself must be checked on a device.
- **FluxDim** (`modules/display/flux-dim.ts`): **Display → Dim while watching** (off, 5, 10, 15 or 30 minutes) darkens the screen with a 75% black layer after that long without remote input during playback. **Display → Screen off** shows a fully black layer while audio continues. The first remote key restores the picture and is consumed. One timer, re-armed by remote input and playback phase changes; pausing cancels dimming. The black layer stays from one video to the next and goes 60 seconds after playback ends if nothing follows ([2026-12-22](#runtime-audit-fixes-2026-12-22)). The layer is part of the web content above the video. Whether it covers video drawn on a separate surface, and any effect on panel power, are not measured.
- **FluxShare** (`modules/interface/flux-share.ts`, `modules/interface/flux-qr.ts`): **Playback → Share this video** shows `https://youtu.be/<id>` as a QR code drawn on a canvas, with the link as text. It closes on any key or after one minute. The encoder is original code: QR version 3, error correction level M, byte mode, one Reed-Solomon block, mask chosen by the standard penalty score. No network request is made, and only valid 11-character video ids are shared.

Host evidence: `npm run check` passes with 91 tests. `tests/regression/player-tools.test.ts` covers:
- a failed write leaving memory equal to storage, and concurrent updates;
- backup on unreadable and migrated data, reset that keeps the FluxShield switch, and restore swapping back;
- the QR golden, capacity and id validation;
- dimming, wake-up key consumption, phase handling and setting changes;
- percentage seek through both the command and the remote key.

Independent decode: OpenCV `QRCodeDetector` (opencv-python-headless, outside the repository) decoded every generated code, including the 42-byte maximum and each of the 8 masks forced in turn. The golden in the test was recorded from a code it decoded.

Device gates:
- number keys on the remote;
- the dim and black layers over playing video;
- the QR scanned by a phone camera from viewing distance;
- settings restore and reset after an app restart.

## Community data contracts

Checked on 2026-12-05 against the official sources: SponsorBlockServer `src/config.ts` and `src/types/branding.model.ts`, and the DeArrow client `src/dataFetching.ts` and `src/titles/titleFormatter.ts`.
- **Top entry only (fixed).** The official client uses only the server's top-ranked title and thumbnail. It shows them when they are locked or not voted down, and keeps the creator's version when the top entry is the original. ClearView used to skip original entries and show a lower-ranked replacement.
- **Formatting markers (fixed).** A `>` before a word marks capitalization to keep. The official client removes these markers before display; ClearView now does too.
- **Missing switches (fixed).** Settings stored `replaceTitles` (on) and `replaceThumbnails` (off), but FluxClarity showed only the main switch, so thumbnails could not be turned on. FluxClarity now lists both, and the SponsorBlock and DeArrow rows name their data source. Whether the card observer finds the TV client's tiles is not yet verified on a device.
- **Segment categories (updated).** The server `categoryList` includes `hook`. FluxSkip now handles all nine skip categories in the server's order, with `hook` off by default. Each category has its own FluxSkip row (automatic, ask, off) in English and Spanish. The daily freshness report compares this list with the server and flags new categories.
- **Installed version (fixed).** FluxUpdate compared releases with a fixed placeholder version. It now offers no release until native reports the installed version ([pending work](PENDING-WORK.md#installed-version-for-fluxupdate)).
- **Tests.**
  - `tests/regression/community-contracts.test.ts` fails on the previous implementation (3 of 6) and passes now.
  - FluxSkip page rendering was checked at 1920×1080: nine category rows, scrolling, the focused stepper, and no console errors.

## Native services batch (patch 0006)

Host-verified 2026-12-06; engine build verified 2026-12-07 (below); no device run yet. Design: [ADR 0007](adr/0007-native-services.md).
- **Series.** Patches 0001 to 0006 apply in order to `27.lts.22` (`git apply --cached` on a clean index of `5b112bd`).
- **Java logic.** `tooling/test-native-java-logic.py` compiles the URL classifier, token, ETag, image type and codec set copied from the patch with `javac -Xlint:all -Werror` and checks hostile inputs: other schemes, ports, userinfo, fragments, upper-case prefixes, path traversal, encoded slashes, look-alike hosts, other repositories, extra query, `javascript:` and oversized URLs.
- **Bundle.** `tests/regression/native-services.test.ts` (11 tests): token matching and ETag, refusal, abort and teardown, POST rejection, the 8-request bound and timeout, thumbnail `data:` URL validation, ClearView thumbnail resolution and fallback, startup capability validation, settings snapshot seed and mirroring with failure tolerance, the BridgeGuard codec payload, the codec row, and the manual update check messages.
- **Version.** `tooling/test-cobalt-node-scope.sh` runs `build-cobalt.sh` against a fixture and confirms the version GN args.
- **Engine build (2026-12-07).** [Run 47676592512](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47676592512) on `5fb4cb0`, `android-arm` `devel` `full-apk`, succeeded in two segments (ninja 5 h 4 min). The log shows the official source verified at `5b112bd`, patches 0001 to 0006 applied, `android_override_version_name = "0.1.0"` and `android_override_version_code = "100"`, and `verify-cobalt-apk.py`: "Verified APK integrity, native ABI armeabi-v7a and content filter module". APK 122,933,952 bytes, SHA-256 `fb861b370b5cf4e21088e5ba15f55974862bfc26bd23a1b0b7c590acd5a5a917`. The artifact itself was not inspected from the maintainer environment (artifact storage host not reachable).
- **Static audit (2026-12-07).** Cobalt Android forces `--single-process` (`cobalt/app/cobalt_switch_defaults_android.cc`), so the codec gate's then-current `StarboardBridge` JNI call ran in the process that initialized the bridge (see the [updated path](#fluxcodec-preference-and-decoder-discovery)), as the existing audio output and ExoPlayer paths do. Found and fixed: FluxUpdate treated GitHub's 404 for `releases/latest` (no stable release, only the rule channel prerelease) as a failure and entered backoff; it now reports up to date (`tests/regression/community-contracts.test.ts`). Found and fixed (second pass): the stored codec preference was sent to native even when this TV has no hardware decoder for it (for example, restored from another TV's backup), while the menu showed Auto; native now receives the effective preference (`effectiveVideoCodec`, `tests/regression/native-services.test.ts`).
- **FluxCaptions finding (2026-12-07, fixed 2026-12-08).** The TV player script (`tv-player-es6`, player 05692067) renders on-demand captions in its own DOM (`ytp-caption-window-container`, `SPAN.ytp-caption-segment` with inline styles) and reads `video.textTracks` only for HLS live streams. FluxCaptions selects `textTracks` and styles `video::cue`, so it has no effect on on-demand captions. Its fixed `preferredLanguage` (`en`, no menu row) can also turn off a live caption track the user chose. Fixed by retargeting: FluxCaptions no longer selects tracks, so the caption language and on/off stay with the player. One adopted stylesheet styles `.ytp-caption-segment` (color, background and edge with `!important` over the player's inline styles, size through `zoom` because the player sets pixel font sizes) and `video::cue` for live streams. The stored `preferredLanguage` from earlier versions is ignored. Tests: `tests/unit/flux-architecture.test.ts` (CSS, enable, change, disable, old setting). Pending device gates: style visible on on-demand and live captions, and `zoom` does not clip two-line captions.
- **Pending device gates.** Release check through the native fetch; SponsorBlock segments and DeArrow titles and thumbnails with the features enabled; codec preference changes the selected format; `bmgr` backup set holds only `vireoflux_backup.xml`; `versionName` shown in the Updates panel.

## Cobalt 27 runtime feature candidates (not enabled)

Reviewed 2026-12-08 against 27.lts.22 (`5b112bd`); none of the features in this table is enabled in the APK. Each one is measured alone, so a regression can be traced to one feature. Features turned on later by owner decision, without that run, are in [tile lookahead and hidden GPU channel](#engine-fixes-and-features-2026-12-24) and [startup, network and graphics memory](#engine-startup-network-and-graphics-memory-2026-12-24).
- **Source.** `cobalt/browser/features.cc` and `cobalt/media/audio/cobalt_audio_device_factory.cc` define 30 features. `HangWatchRendererThreadDump`, `CobaltVirtualAddressSpaceMetrics`, `PictureInPicture` and `CobaltProcessStateSummary` are on upstream. A feature can be turned on for a build with the activity meta-data `cobalt.ENABLE_FEATURES`, which `CobaltActivity.appendMetaDataArgs` reads in every build type, or for one launch with the intent argument `commandLineArgs`, which non-gold builds accept.
- **Candidates and what to measure for each.**

| Feature | What it does (27.lts.22 source) | Measure |
|---|---|---|
| `CobaltFreezeOnBackground` | Sends page freeze and resume when the activity stops and starts | Home and return, playback resume, voice search |
| `EnableCobaltMemoryPressureEvaluator` | Registers the Cobalt and Android OS memory pressure evaluators; RAM-tier budget, 10 s poll | `dumpsys meminfo` over a session; recovery after memory pressure |
| `CobaltAsyncAudioSinkCreate` | Creates and destroys Starboard audio sinks on a background sequence | Time to first sound; audio after seek and resume |
| `CobaltSkipTrustedHeaderClient` | Hands client hint headers to the network service once instead of per request | FluxShield blocking, redirects and community fetches still work; request headers unchanged |

  Upstream main made `CobaltStartupPreconnect` the default on Android in [PR #14372](https://github.com/youtube/cobalt/pull/14372) (`d3e1b1a6ff`, 2026-12-02); 27.lts.30 still gates it behind the feature, and patch 0002 turns it on since 2026-12-24. This is upstream's own result, not a measurement on this product.
  Patch 0001 installs the content filter before the `CobaltSkipTrustedHeaderClient` early return in `WillCreateURLLoaderFactory`; the request and redirect paths still need a device check.
- **Left off for good.**
  - `CobaltNativeMemoryAblation` and `CobaltGpuMemoryAblation` hold extra memory on purpose.
  - `HangWatcherLongHangKill` kills the app after a 20 s hang. `HangReporting`, `HangWatchMainThreadDump`, `HangWatchIOThreadDump`, `HangWatchThreadPoolDump` and `HangWatcherLongHangDetection` only collect hang dumps.
  - `CobaltMetricsInterval`, `CobaltMemoryAttributionManager` and `CobaltStabilityMetricsDeduplication` add metrics collection.
  - `TestFinchFeature` does nothing. `ExperimentConfigExpiration`, `EnableUserAgentFinchToken` and `SplashScreenConfig` serve server-side experiments.
  - `InMemoryUpdatesMemoryBuffer` belongs to the Evergreen updater, which this APK does not use. `EnableCachedSplashFile` has no reader in 27.lts.22. `ForceVideoSplashScreen` is for tvOS.
  - `DisableSplashScreen` and `DisableNetworkDialogDismissButton` remove a screen or a button.
- **Protocol.** Use one `qa` APK for every run, because gold ignores intent arguments. Run a baseline, then one run per feature with the same device, output mode, network and video. Each run records the native command line that non-gold builds log at startup; with a feature requested, the script stops with `INVALID` (exit 3) if the feature is not on it. Medians use both middle values for an even number of runs, and a missing `WaitTime` is reported as missing. Pass the label with the feature name, for example: `tooling/measure-tv-baseline.ps1 -Label preconnect -EnableFeature CobaltStartupPreconnect`, or `ENABLE_FEATURE=CobaltStartupPreconnect tooling/measure-tv-baseline.sh preconnect`. Enable a feature in the manifest only after its run shows no regression, and record the numbers here.

## Auto quality bounded by the display mode (patch 0007)

Host-verified 2026-12-08; no engine build or device run yet. It does not change the codec support the decoder reports.
- **Problem (static, upstream 27.lts.22).** Cobalt reports the device's maximum display size (`sys.display-size`) rather than the current output mode, and the player's Auto quality follows that. On a 4K-capable TV that outputs 1080p, Auto can pick 2160p and the screen scales it down.
- **Change.**
  - Patch 0007 adds `displayMode` (the current `Display.Mode` physical width and height) to the device capabilities. Codec support reported to the player is unchanged.
  - With FluxPlayback quality on Auto and an output mode under 2160 lines, the bundle calls the player's `setPlaybackQualityRange('tiny', ceiling)`, where the ceiling is the highest quality label that fits the mode (`hd1080` at 1080 lines). The player is expected to keep choosing among the formats the video has below the ceiling. What it does with a video that has no format under the ceiling is not verified. A fixed FluxPlayback quality, such as 2160p, is applied unchanged. If the player refuses the call while it starts, nothing is cached and the next `loadedmetadata` or `playing` event tries again (regression test: a refused first call no longer loses the bound for the whole video).
  - The bound follows a change of output mode made while the app is stopped, such as a resolution change in system settings or another TV. The native side drops its cached capabilities in `onStop`, and the bundle reads the mode again when the document becomes visible. It applies a changed bound at once (regression test: 1080p, then 720p after returning, gives `tiny`–`hd720`; an unchanged mode makes no new player call). Before this fix the bound stayed at the startup mode until the next app start.
- **Not done, with reason.** Performance points are not used. A check built on a simplified rule disagreed with Android's `PerformancePoint.covers` (it rejected 1080×1920@60 and 2048×858@60, which Android covers), and Cobalt already asks the decoder for size and rate together through `areSizeAndRateSupported`.
- **Black video: cause open (historical; closed on 2026-12-20, see [Black video closed](#black-video-closed-2026-12-20)).** On the target TV (onn 4K, 1080p output), 2160p AV1 is one hypothesis. This change does not establish the cause. The device runs below decide between the resolution, the AV1 decoder and other causes. FluxCodec VP9 or AVC remains the workaround.
- **Checks.** Patches 0001 to 0007 apply in order to `27.lts.22` (`git apply --cached` on a clean index of `5b112bd`). Tests: `tests/regression/native-services.test.ts` (mode parsing, rejected modes, ceiling table) and `tests/unit/media-session-binding.test.ts` (Auto bounded to `tiny`–`hd1080` at 1080p output, fixed 2160p unchanged, return to the bound, retry after a refused first call).
- **Pending device gates.**
  - The player accepts `setPlaybackQualityRange('tiny', 'hd1080')` and keeps adapting below it. The stats overlay shows at most 1080p at 1080p output.
  - With FluxPlayback on Auto, the YouTube player's own quality menu still offers 2160p, and a manual 2160p choice there plays. (The FluxPlayback 2160p choice is covered by the host test only.)
  - A video with no format at or under the ceiling still plays (fallback not verified).
  - Black video: AV1 at 1080p and at 2160p, VP9 and AVC, each with Auto and with a fixed quality, recorded with the stats overlay.

## Original audio and playback info

Host-verified 2026-12-07; no device run yet. Evidence: the TV player script (`tv-player-es6`, player 05692067) registers `getAudioTrack`, `setAudioTrack`, `getAvailableAudioTracks`, `showVideoInfo`, `hideVideoInfo`, `isVideoInfoVisible` and `getStatsForNerds` as public player methods, and its audio track objects expose `getId`, `getIsDefault` and `getIsAutoDubbed`.
- `tests/regression/player-api.test.ts` (7 tests):
  - a dubbed track is replaced by the single original track;
  - a non-dubbed track, including another language the user chose, is never changed;
  - unknown tracks are retried;
  - several or no original tracks give up;
  - hostile shapes and throwing APIs are rejected without errors;
  - the API is found only on an ancestor of the video;
  - the information panel toggles;
  - the runtime acts once per session and follows the setting.
- Pending device gates: the methods are present on the TV player element; the audio switch is audible without restarting playback; the information panel opens over the TV player and closes with the same row.

## Hidden channels

Host-verified 2026-12-07. Built into the `android-arm` `devel` APK of [run 47815231854](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47815231854) on `010d8c8` (succeeded in 81 min: sync 12 min, APK build 68 min); no device run yet. Evidence: a passive capture of the TV client's Live browse response as a guest (2026-12-07) showed 20 of 20 video tiles carrying the channel id at `tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items[].menuNavigationItemRenderer.navigationEndpoint.browseEndpoint.browseId`; the other menu entry of each tile was a `watchEndpoint`. Home, search and suggestion responses were not captured.
- Rust (`cargo test`, 29 passed; `clippy -D warnings` and `fmt --check` clean):
  - `parses_options_strictly`: numbers and `|` lists are accepted; empty items, bad characters, more than 256 items, items over 64 bytes and lists over 8192 bytes enable nothing.
  - `list_options_drop_elements_whose_string_is_one_of_the_items`: only string tokens equal to an item match; `\u` escapes, numbers and an option without items do not.
  - `packaged_rule_drops_tiles_of_hidden_channels_only`: the packaged rule removes only the tiles of the hidden channel from the observed tile structure, and leaves the response unchanged without the option.
- Java: `sanitizeResponseOptions` extracted from patch 0004 and compiled with the host JDK: 1 and 200 ids accepted; 201 ids, missing or empty values, short ids, trailing separators and numbers rejected. 200 ids encode to 5013 characters.
- Patch series 0001-0006 applies to the Cobalt 27.lts.22 tree (`git apply --cached`).
- TypeScript: `fluxshield-response-options.test.ts` (sanitizing, bound, encoding, guard grammar) and `channel-actions.test.ts` (hide, show, clear, limit, unknown channel).
- Review 2026-12-07: the per-channel toggles (hide channel, segment-skip exemption) read the list before the queued settings update, so two overlapping presses both added the channel. They now decide inside the update; regression test `toggles from the stored list when presses overlap` failed before the fix and passes after it.

## Signed-out and signed-in matrix

### FluxShield service coverage

| TV surface | Evidence and acceptance |
|---|---|
| Home, Search, Watch Next | The guest fixtures exercise ad slots and ordinary cards. Confirm first frame, expected cards, focus and navigation on Android TV with both account modes. |
| Music | Google documents the Music tab inside the YouTube TV app. The guest TV capture observes `FEtopics_music` and shared Browse/Player routes. Check song and playlist playback, auto-advance, audio-only behavior where offered, and signed-in library navigation. |
| Shorts and Live | TV navigation and selected Shorts endpoints are recorded in the client evidence. Verify sustained playback, seeking where offered, and first frame in both account modes. |
| Sign-in, activation, Subscriptions, Library, history | Keep the service navigation and account data functional. Signed-in responses require independent device evidence. |
| Standalone Music website, other sites and opaque initiators | The native boundary regression uses a reserved fixture to check that these origins bypass the matcher. It also exercises absent initiator with a TV referrer in a foreign factory. Android integration execution is pending. |

References: [official Music device guidance](https://support.google.com/youtubemusic/answer/9231765) and [observed TV journeys](evidence/2026-12-05-tv-client-cloud.md).

Every feature is accepted in both modes ([requirement](FEATURES.md#owner-approved-architecture-baseline-2026-12-01)). The rules rest on guest captures only ([2026-12-05](evidence/2026-12-05-tv-client-cloud.md), Live 2026-12-07); no signed-in response has been captured. Run each row on the same APK and device, first signed out, then signed in, with FluxShield on and off, and record pass, fail or not offered. Keep codes, tokens, cookies and account identifiers out of reports and captures.

Before each round, record the APK version, package, FluxShield switch, fast-forward option and active generation shown under FluxShield → Rule version. Preserve the session and settings. An older saved snapshot cannot replace a newer bundled generation. For a channel update, confirm publication and allow the enabled foreground updater to check when due. Record the generation again before comparing results. See the [FluxShield maintenance guide](FLUXSHIELD.md) for the two-version comparison and delivery checks.

| Feature | Signed out | Signed in |
|---|---|---|
| Sign in from guest with the TV code; the same account becomes active | Pending device (the journey starts signed out; allowing `accounts.google.com` alone does not prove it works) | Not applicable |
| Session kept after relaunch; sign out returns to guest | Not applicable | Pending device |
| Home, search, watch next, Live, Shorts load and play | Pending device; the Home nudge stays unless sign-in reminders are hidden | Pending device |
| Feed ad tiles (`adSlotRenderer` in browse) | Observed and removed in the guest capture; pending device | Unverified: no signed-in capture |
| Player ad fields (`adPlacements`, `adSlots`, `playerAds`) | Not observed in any capture; rule unverified; pending device | Unverified: no signed-in capture |
| Shorts entries marked as ads | Not observed in any capture; rule unverified; pending device | Unverified: no signed-in capture |
| Hide a channel and show hidden channels | Path observed in the guest Live capture; pending device | Unverified: no signed-in capture |
| Hide watched videos at the chosen percent | Little effect without history | Unverified: no signed-in capture |
| Library, subscriptions and history open and play | Not applicable | Pending device; must be unaffected by FluxShield |
| Paid promotion, end screens, idle prompt, Shorts options | Pending device | Pending device |
| SmartSkip, ClearView, captions, FluxShare, frame rate matching | Pending device | Pending device |
| Phone pairing with a TV code | Pending device | Pending device |

When a row fails or a rule path is unverified, capture the response on the device with identifiers removed, add it as a test fixture and write the regression test before changing the rule.

## FluxUI list scrolling, brand assets and logo palette (2026-12-09)

- **Problem (device, onn 4K, Android 14, `devel` APK of `b64b8f6`).** On pages longer than the panel, such as FluxSkip with nine categories, moving focus down with the remote left the focused row below the panel; the list did not scroll. The panel called `focus()` and `scrollIntoView({ block: 'nearest' })` on the row inside an `overflow-y:auto` list. On the device, neither moved the list. Why the engine does not scroll that container is not established.
- **Change.**
  - The list now clips (`overflow:hidden`) and holds a track. On every focus move FluxUI reads the row's offset and the list height once, and moves the track with `translateY` just far enough to show the row with a quarter row of room (`listScrollOffset`, clamped to both ends). Focus uses `preventScroll`, and any scroll the engine applies to the clipped list is reset, so the transform is the only scroll. Only transform changes, as the Cobalt clients performance guide asks.
  - Brand: the owner's logo is now the app identity. `tooling/build-brand-assets.py` defines the emblem once (ring and V with a play arrow, traced from the owner's reference artwork) and generates the launcher icon, the TV banner, the panel mark and preview SVGs under `assets/brand/`. `--check` fails when any output is stale.
  - Launcher icon (patch 0002): an adaptive icon of vector layers (`mipmap-anydpi-v26/ic_app.xml`, with background, foreground and monochrome layers) and a layer-list fallback for launchers before Android 8.0. The ring's outer diameter is 65 dp on the 108 dp canvas, inside the 66 dp safe zone, so it is as large as possible without being cut by any mask shape ([adaptive icons](https://developer.android.com/develop/ui/views/launch/icon_design_adaptive)).
  - TV banner (patch 0002): a 320 × 180 dp opaque vector with the emblem, the name "VireoFlux" and a "TV" badge ([TV app icon guidelines](https://developer.android.com/design/ui/tv/guides/system/tv-app-icon-guidelines)). The wordmark is Google Sans Flex (pinned file, SHA-256 checked) at weight 700 converted to outlines and sized to fill the space up to a 16 dp margin; no font ships in the app. The reference artwork's "android tv" badge became "TV": the Android brand guidelines do not allow "Android" in a product logo.
  - The upstream PNG icon and banner are no longer listed in `cobalt_shell_java_resources`, so no Cobalt artwork is packaged. The manifest keeps `@mipmap/ic_app` and `@drawable/app_banner`, so no manifest change is needed.
  - Panel: the "V" letter mark is replaced by the emblem in the logo's gradient. The palette is the Material 3 dark Fidelity scheme generated from the logo cyan `#15C3D3` with Google's `@material/material-color-utilities` 0.4.0 (run once as a tool; nothing is added to the APK or `package.json`). On the light focused row, accent elements use the scheme's inverse primary (`#006972`, white content) instead of the light primary, which had too little contrast there. Text sizes are now exactly the Material 3 type scale with 1em as 16sp; the base size is unchanged, so rows keep the TV client's own 81 px height.
- **Checks (host).**
  - Chromium (Playwright, 1920 × 1080): with FluxSkip open, nine ArrowDown presses keep the focused last row ("Filler", 858–954 px) inside the list (140–977 px). No console errors. The main menu and the FluxSkip page render with the new palette and emblem.
  - Brand previews rendered in Chromium: the icon under circle and rounded-square masks fills the safe zone without clipping; the banner reads at full and half size. All generated XML and SVG files parse.
  - Tests: `tests/unit/flux-ui-scroll.test.ts` (offset rule, both ends, CSS contract). The patch series applies in order to `27.lts.22` (`git apply --cached` on a clean index of `5b112bd`).
- **Not verified.** The vector resources have not been compiled by `aapt2` here; the next engine build does that. Launcher icon and banner appearance on the TV, and scrolling with the remote on the device, are device gates.

## FluxShield generic cosmetic lookups: one request at a time (2026-12-09)

- **Problem (code review).** CosmeticShield cleared its pending flag before awaiting the native generic selector lookup, so page changes during a lookup started another one in parallel. A native answer without a selector array threw out of the flush as an unhandled rejection. Stale answers were already dropped by the page epoch.
- **Change.** One lookup is in flight per page epoch. Tokens seen meanwhile wait and go out in one batch when it settles. A failed lookup counts as no match. Only string selectors from the answer are used. A reset to a new page is never held back by a lookup from the old one.
- **Checks.** `tests/regression/cosmetic-single-flight.test.ts`. The single-request test fails on the previous code.
- **Not claimed.** No performance gain is measured. This removes parallel bridge calls and one error path.

## FluxUI system typeface and FluxVideo page (2026-12-09)

- **Request (owner).** Use the native font instead of a bundled one, and give screen size (video quality) and preferred codec their own page. Settings changed by hand must persist.
- **System typeface (superseded [2026-12-24](#fluxui-menu-redesign-2026-12-24)).** FluxUI no longer bundles a Google Sans Flex subset. Text uses `Roboto, "Noto Sans", sans-serif`, the Android system typeface that Material 3 names as its default; the engine resolves it from the system fonts. `modules/interface/flux-font.ts`, the FontFace loader and the font part of `tooling/build-ui-assets.py` are removed; the tool now only generates the icon module, and it reproduces `flux-icons.ts` byte for byte from google/material-design-icons `10ecc147`. The module bundle went from 206,989 to 166,247 bytes (this includes the FluxVideo change below). Startup and memory on the device are not measured. The banner wordmark keeps Google Sans Flex as vector outlines, so it does not depend on the TV's fonts.
- **FluxVideo page ("Quality and codec").** Preferred quality, preferred codec and playback info move from FluxPlayback to a new FluxVideo page after it; FluxPlayback keeps speed and pitch. The codec row is always shown: Auto plus the hardware decoders `capabilities.query` reports, so the setting is visible even before native answers. The quality description states the rule already in place: Auto is bounded by the resolution the TV's display mode shows, and a fixed quality is applied to every session until the user changes it.
- **Persistence (unchanged, re-checked).** Both values are stored with every other setting in local storage and in the native snapshot mirror included in Android backup. `effectiveVideoCodec` falls back to Auto at run time when this TV has no hardware decoder for the stored codec, without rewriting the stored choice.
- **Checks (host).** `tests/unit/flux-architecture.test.ts` (menu order, quality on FluxVideo and not on FluxPlayback, a fixed quality kept after leaving the page), `tests/regression/native-services.test.ts` (codec row without hardware codecs keeps Auto), `tests/unit/flux-ui-css.test.ts` (system typeface, no `@font-face`).
- **Device gates.** On the TV, the panel text renders in Roboto; set a fixed quality and a codec, restart the app, and check both are kept.

## Review before 0.1.0: sign-in, guest mode, UI and latency (2026-12-09)

- **Sign-in (source check, Cobalt `5b112bd`).** Cobalt 27 has no native account bridge: `UserAuthorizer` exists only in a stale comment of `CobaltActivity.java`, and the `h5vcc` modules hold no account API. Signing in is the TV client's own flow: guest by default, then the TV code or phone pairing ([sign in on a TV](https://support.google.com/youtube/answer/3015415)). A native Android account sign-in would need an OAuth client authorized by the service, which VireoPlayTV does not have, so none is added. VireoPlayTV does not touch the flow: the network list blocks only ad-stream initialization, `log_event` and `player/ad_break`, `accounts.google.com` has an exception, and the sign-in reminder prune rules run only when the user turns that option on (default off). Backup includes only `vireoflux_backup.xml`, so cookies and the session never leave the TV.
- **Release signing (blocker).** APKs are signed with Chromium's public debug key, so the session is protected only by a key anyone has. Recorded as the 0.1.0 blocker in [PENDING-WORK](PENDING-WORK.md#1-open-gates-on-delivered-work).
- **Latency.** No new defect found in the hot paths: the generic cosmetic observer does not start on `/tv` with the production list (the engine reports no generic rules there), ClearView observes only while it is on, and the panel clock is the only interval (60 s, while shown). No latency or memory figure is claimed; the `gold` baseline with `tooling/measure-tv-baseline.sh` is still the next measurement.
- **UI cleanup.** Every page was rendered in Chromium at 1920 × 1080 in English and Spanish: no row overflows. The footer offered "◀ ▶ to adjust" on pages without any adjustable row (FluxClarity, FluxUI, FluxUpdate); it now shows only where a stepper exists. Three descriptions that wrapped to three lines (fast-forward ads in both languages, quality in Spanish) were shortened to two lines. Checks: `tests/unit/flux-architecture.test.ts` (footer per page).
- **Device gates.** The sign-in journey of the matrix above, with FluxShield on and off.

## FluxSupport: donation and repository links (2026-12-09)

- **Request (owner).** A section to support the project. The owner gave the donation link `https://www.paypal.com/paypalme/ReinierTutoriales`.
- **Change.** A FluxSupport page ("Donate and source code") at the end of the menu, with two actions. Each shows a QR code drawn on the TV, so a phone opens the link; the TV opens no browser and makes no request. The overlay accepts only the two fixed links (`SUPPORT_URL`, `REPOSITORY_URL` in `modules/interface/flux-share.ts`); any other URL is refused. Page icon: Material Symbols `volunteer_activism` from the pinned icon commit. Layout and wording are original.
- **QR encoder.** Both links are 49 bytes, over the 42 bytes of the version 3-M symbol. The encoder now picks version 3-M up to 42 bytes (unchanged output, the existing golden still matches) and version 4-L (33 × 33, one block of 80 data and 20 error correction codewords) up to 78 bytes. Level L is enough for a lit, flat screen.
- **Checks (host).** Both links, the video link and boundary lengths 42, 43 and 78 decode with jsQR 1.4.0 (used only as a check, not added to the project). The rendered overlay in Chromium decodes to the exact links. Tests: `tests/regression/player-tools.test.ts` (version per length, version 4 golden, fixed-link refusal), `tests/regression/native-services.test.ts` (each action shows its link).
- **Device gates.** Scan both codes from the TV with a phone camera at sofa distance.

## Engine build failure: launcher PNGs left unlisted (2026-12-09)

- **Failure.** The `android-arm` `gold` full APK of `main` `c3f42cf` ([run 48220996562](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48220996562)) stopped at `//cobalt/shell/android:cobalt_shell_java_resources`: "Found files not listed in the sources list of the BUILD.gn target", naming the five upstream PNGs (`mipmap-{mdpi,hdpi,xhdpi,xxhdpi}/ic_app.png`, `drawable-xhdpi/app_banner.png`). Patch 0002 had taken them out of `sources` for the vector icon and banner but left the files, and `build/android/gyp/prepare_resources.py` (`_CheckAllFilesListed`, pinned `5b112bd`) rejects unlisted files. No APK was produced and nothing was released.
- **Why the host checks missed it.** The series apply check and the brand test check what the patch adds and lists, not the resource directory as a whole.
- **Fix.** Patch 0002 now deletes the five PNGs. The patch is written with full blob ids, so `git apply --index` verifies each upstream blob (ids match `5b112bd`) and deletes it without embedding binary data. Applied in order on `5b112bd` with the PNGs present, the series leaves the shell resource directory exactly equal to the target's `sources` list. `tests/unit/engine-patch-resources.test.ts` checks the rule for every patch in `SERIES` (removed sources deleted, added resources listed, binary deletions with full ids) and fails on the previous patch. The build-audit skill records the rule.
- **Not verified here.** `aapt2` compilation of the vector icon and banner: `dl.google.com` is not reachable from this environment. Static review: Cobalt builds set `minSdk` 24 (`build/config/android/config.gni` at `5b112bd`, `is_cobalt`), so vector gradients (API 24) work on every supported TV; Android 8.0 and later use the adaptive icon in `mipmap-anydpi-v26`, and Android 7.x uses the vector layer-list in `mipmap/`, so both are needed; all XML parses and declares the `aapt` namespace where it uses `aapt:attr`. The next engine build is the check.

## Minimization review (2026-12-09)

- **Audit.** No dead code: every exported production symbol is used by production code (one constant, `QR_MAX_BYTES`, is used only by tests as a capacity contract); every file under `core/` and `modules/` is in the bundle (esbuild metafile); no runtime npm dependencies, and the six development dependencies are all used. The bundle is already minified (syntax, whitespace, identifiers) with tree shaking; the Rust module already uses fat LTO and one codegen unit, measured in `Cargo.toml`.
- **Changes.**
  - Three Material Symbols (`update`, `back`, `chevron`) have identical outline and filled paths. The generator now writes one path for them, and the CSS has no focus rule for them, since it changed nothing.
  - SVG masks were percent-encoded with `encodeURIComponent`. They now escape only `%`, `#`, `"`, `<` and `>`, which is all a quoted CSS `url()` with a data URL needs.
  - `-webkit-mask` duplicates removed: Chromium 138 (Cobalt 27) supports the unprefixed `mask` (since Chrome 120), and the emblem URI was written twice. `-webkit-font-smoothing` removed: it has no effect outside macOS.
- **Result.** FluxUI CSS 28,309 → 23,364 characters (icon and emblem URIs 17,096 → 12,789); module bundle 169,608 → 168,575 bytes. Rendering is unchanged: the menu, a focused row with its filled icon and a page header render pixel-identical before and after in Chromium at 1920 × 1080. Tests: `tests/unit/flux-ui-css.test.ts` (focus rule only for differing icons, minimal escaping, no prefixed mask), `tests/unit/brand-assets.test.ts`.
- **Not claimed.** No startup, memory or frame time change is measured; the stylesheet is built once per document.

## Native platform review: least-privilege manifest (2026-12-09)

- **Why.** ADR 0002 requires the release manifest to keep only permissions a verified product path uses and to drop test-only services. Patch 0002 set the identity but left the upstream permission set and the child-process test services in place.
- **Evidence the removed entries are unused.** In Cobalt 27.lts.22 (`5b112bd`) Java, only `RECORD_AUDIO` is requested at runtime (`AudioPermissionRequester`), and `AdvertisingId.java` is the only user of the advertising ID. No Java or native path uses `ACCESS_COARSE_LOCATION`, `CAMERA`, `VIBRATE`, `WRITE_EXTERNAL_STORAGE` or `GET_ACCOUNTS`. Chromium `ChildProcessLauncherHelperImpl` reads only `NUM_SANDBOXED_SERVICES` and `NUM_PRIVILEGED_SERVICES`, so the test helper service, `NUM_TEST_SERVICES` and `TestChildProcessService*` serve only instrumentation tests.
- **Changes (patch 0002).**
  - Manifest template: removes those five permissions, the duplicate `ACCESS_NETWORK_STATE` and the three test-service entries.
  - Perfetto system tracing: upstream Cobalt forces `EnablePerfettoSystemTracing` through `cobalt.ENABLE_FEATURES`, which `CobaltActivity` passes as `--enable-features`, so it was on in gold too. Chromium 138 `services/tracing/public/cpp/tracing_features.cc` disables it by default on Android. It is now included only when `debuggable` is `true` (qa and debug builds keep Perfetto for measurement).
  - `cobalt/android/BUILD.gn`: `enable_ad_id_permission=` (empty). Template variables are strings and only an empty one is falsy, so `false` would keep the permission. Without it, Android 13+ returns a zeroed advertising ID.
- **Rendered result.** The template rendered with the build variables contains `ACCESS_NETWORK_STATE`, `INTERNET`, `MODIFY_AUDIO_SETTINGS`, `RECORD_AUDIO`, `WAKE_LOCK`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, and 45 child services (40 sandboxed, 5 privileged), with no test references; with `debuggable=false` the `cobalt.ENABLE_FEATURES` value has no Perfetto entry. The series 0001–0007 applies to a clean `5b112bd` tree. Test: `tests/unit/engine-manifest.test.ts`.
- **Pending.** The next engine build compiles the manifest. Device check: voice search, playback in the background service, sign-in and guest mode on the onn 4K.

## Baseline Profiles evaluation (2026-12-09)

- **Decision.** Not adopted now.
- **Reasons.**
  - Chromium 138 `build/config/android/config.gni` sets `enable_baseline_profiles = false`, because bundletool does not support baseline profiles in non-base splits, and `enable_startup_profiles = false`, because of R8 `checkdiscard`. Turning either on would be an engine patch against the upstream default.
  - A profile is generated on a device or emulator with Macrobenchmark. Neither is available to CI here.
  - Cobalt startup runs mostly in native C++ and the web app. Baseline Profiles cover only ART-compiled Java and Kotlin, so the possible gain is bounded and unmeasured.
- **Next step.** Measure cold and warm startup of the gold APK with `tooling/measure-tv-baseline.sh` first. Reconsider a profile only if that measurement shows a Java startup share worth optimizing.

## Audit of main 52cf0ad: codec sync and CI routing (2026-12-09)

- **FluxVideo codec sync (confirmed from code, reproduced in a unit test).** `tv-document.ts` stored the applied codec only when native answered. Choosing AV1 and returning to Auto before the answer compared Auto with the previous value (`auto`) and sent nothing, so the menu showed Auto while native kept AV1. FluxShield response options had the same pattern. Both now use `core/runtime/latest-value-sync.ts`: one send in flight, a change made meanwhile is sent once it settles, unchanged values send nothing, a failure retries on the next change. Test: `tests/unit/latest-value-sync.test.ts`. Device check pending: switch codec on the onn 4K and read the player panel.
- **CI routing (confirmed).** The `route-changes` job matched no rule for `assets/*`, `tooling/build-brand-assets.py` or `tooling/build-ui-assets.py`, so a PR changing only those ran no test. They now run the TypeScript tests, and any path no rule names runs every check. Test: `tests/unit/ci-routing.test.ts`, which runs the router taken from `ci.yml`.
- **Sync after a failed send (second audit, confirmed and reproduced).** With Auto → AV1 → VP9, a failed AV1 send ended the loop, so VP9, chosen while AV1 was in flight, never reached native. The loop now continues when a newer value is waiting. A failure alone still does not retry, so a failing native is not called in a loop. Tests: "sends VP9 chosen while the AV1 send failed" and "does not retry a failed value by itself".
- **Release signing (blocker stands).**
  - `tooling/verify-cobalt-apk.py --apksigner` now requires a valid signature with exactly one signer and the v2 or v3 scheme, and reports the certificate SHA-256. `--expected-cert` compares that digest with the committed release certificate.
  - The verifier also requires uncompressed native libraries to be page aligned, so a re-signed APK that would not load them in place fails.
  - The engine job reports the signer, using Cobalt's pinned `apksigner`. The `release-apk` workflow re-signs gold with the owner key and drafts the release (docs/BUILD.md).
  - Tests: `tooling/test-verify-cobalt-apk.py`, with a fake `apksigner` for release key, debug key, invalid signature, two signers and v1 only; and an unaligned library. `apksigner` and `keytool` are not run here: `dl.google.com` is blocked in this environment. The first real run is the `release-apk` dispatch.
  - The keystore, the secrets and the committed certificate are owner steps in `docs/PENDING-WORK.md`. Gold run 48269427529 (main `52cf0ad`) was cancelled in the build step and produced no APK.
- **Lockfile.** `@rolldown/pluginutils` 1.1.1 → 1.1.2 with npm 12.2.3 (`npm update @rolldown/pluginutils`). It is in the `^1.0.0` range Rolldown 1.4.0 requires; only that entry changed.

## FluxShield simplification: unused matcher and generic hiding removed (2026-12-09)

- **Why.** Two FluxShield paths matched no rule we ship. They were removed as unused code. The change claims no speed-up.
  - **`$to=` / `$denyallow=` matcher.** `src/scoped.rs` was a second request matcher for these options, which adblock-rust 0.13.6 does not parse. No rule in `default-rules.txt` or in the reviewed upstream lock uses them; `fluxshield-upstream.mjs` classifies third-party `denyallow` rules as not applicable. One matcher remains: `Engine::check_network_request`.
  - **Generic `##.class` / `###id` hiding.** This was the page observer, the `content.getGenericCosmeticSelectors` bridge operation, and the FFI calls `vireoflux_content_filter_generic_hiding` and `vireoflux_content_filter_hidden_selectors` with their page cache. The production list has no generic rule, so since 2026-12-08 the observer never started on `/tv`.
  - Page selectors still come only from `url_cosmetic_resources`, exceptions included.
- **Supersedes.** The generic parts of "FluxShield load review (2026-12-08)" and "FluxShield generic cosmetic lookups: one request at a time (2026-12-09)". Their regression test `tests/regression/cosmetic-single-flight.test.ts` covered only the removed lookup and was deleted.
- **Changed.**
  - Rust module, header, verification fixture (denyallow and generic lines dropped, SHA-256 recomputed) and `tests/network_smoke.cc`.
  - Patch 0001: the JNI and C++ hidden-selector path, the `generic` payload field and two GN exports. Its unittest now checks `status` on the verification snapshot.
  - Patch 0004: the Java bridge method.
  - Patch 0006: hunk context only.
  - TS: `CosmeticShield` now keeps only the engine selector stylesheet. `tv-document.ts` applies selectors when the status is `ok` and an empty list otherwise, and disables on error. `BridgeGuard` and `FluxBridgeClient` lost the operation.
  - The diff is 15 files, +119 / −1680 lines.
  - Module bundle: 168,736 → 163,709 bytes.
- **Checks run (host).**
  - `cargo test --release --locked`: 57 passed. This includes `replace_publishes_only_newer_generations`, which replaces the coverage of the removed tests.
  - `cargo clippy --all-targets -D warnings`: clean. `cargo fmt --check`: clean.
  - `tooling/check-content-filter-module.sh` (x86-64): exports match the header, and `network_smoke.cc` passes.
  - `tooling/test-native-java-logic.py`: passed.
  - `npm run check`: 27 files, 210 tests, lint, typecheck, docs and locks.
  - Patches 0001 to 0007 apply in order on a clean `5b112bd` tree.
- **Not run.** The C++ unittests and the APK build run in the next engine build from `main`. Ad hiding on the device stays a device gate.

## FluxUI: no writes for unchanged settings (2026-12-09)

- **Problem (static invariant, host).** Every setting change re-wrote `data-vireoflux-theme` and `data-vireoflux-reduce-motion` on the TV page root and restarted the clock timers. That included settings neither surface shows, such as the filter switch or a speed step. With the panel open, it also re-wrote every row's text and ARIA attributes. Writing equal text replaces the text node, which produces `childList` records for each subtree `MutationObserver` on the document: the TV page's own and ClearView's ([MDN: MutationObserver.observe](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver/observe)).
- **Change.**
  - The surface subscription now compares `previous.ui` and `current.ui`. It re-applies the root attributes only when `theme` or `reduceMotion` changes, and the clock only when `showClock` or `clock24Hour` changes.
  - `setText` and `setAttr` write only when the value differs. They are used for the root attributes, the clock and row refresh.
  - The rest of FluxUI already follows [Chromium rendering guidance](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing): `contain:strict` on the overlay, one layout read per key press, scrolling by `transform`, rows updated in place, and one key listener with an `AbortController`.
  - adblock-rust is used as its [documentation](https://docs.rs/adblock/0.13.6/adblock/engine/struct.Engine.html) describes: the optimized `new_with_filter_set` constructor, a non-debug `FilterSet`, and no optional features. 0.13.6 is the latest stable release on crates.io (checked 2026-12-09).
- **Checks run.**
  - `tests/regression/flux-ui-idle-writes.test.ts`: with the previous `flux-ui.ts` it fails, with 4 root writes instead of 2; with the change it passes.
  - `npm run check`: 211 tests, lint, typecheck, docs and locks. Bundle: 163,843 bytes.
- **Not measured.** No frame-time or CPU figure is claimed. The device baseline (`tooling/measure-tv-baseline.sh`) is still pending.

## Device audit on onn 4K and onn 4K Pro (2026-12-09)

Owner ADB audit of the `gold` APK (`0.1.0`, versionCode `100`, armeabi-v7a, release certificate `788e8e56…`) on two Android 14 devices: onn 4K (`1920x1080 @ 60 Hz` output) and onn 4K Pro (`3840x2160 @ 60 Hz`, HDR).

- **Measured on the devices.**

  | Measure | onn 4K | onn 4K Pro |
  |---|---|---|
  | Cold start `TotalTime` (5 runs, median) | 608 ms | 458 ms |
  | Idle CPU (median) | 1.0% | 2.0% |
  | CPU over 5 min of playback (median) | 47.0% | 49.5% |
  | PSS after 5 min | 285.9 MB | 450.8 MB |

  - The earlier `devel` APK took 3978 ms to start on the onn 4K (one sample). Builds and samples differ, so this is not a controlled comparison.
  - FluxShield passed on both: with it off a pre-roll ad played, with it on playback started directly. Rule generation `1796763442` was active.
  - D-pad focus, HOME and resume (`HOT` 66 ms and 92 ms) and `RUNNING_LOW` passed. No FATAL, ANR or `SecurityError`.

- **24 fps did not switch the HDMI mode.** Fixed on this branch.
  - Cause: the request was always `CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS`, because `display.seamlessOnly` defaulted to true, and a 60 to 24 Hz HDMI change is not seamless.
  - [Android's frame rate guide](https://developer.android.com/media/optimize/performance/frame-rate) recommends `CHANGE_FRAME_RATE_ALWAYS` for long videos and recommends against it for playback of several minutes or less.
  - [`DisplayManager.getMatchContentFrameRateUserPreference`](https://developer.android.com/reference/android/hardware/display/DisplayManager#getMatchContentFrameRateUserPreference()) documents that a non-seamless switch happens only when the user has chosen "always".
  - Change:
    - Videos of at least 10 minutes ask with `ALWAYS`. Shorter, live and unknown-length videos stay seamless. (Superseded on 2026-12-16: the viewer's "Seamless only" choice now applies to every length; see the frame-rate fixes below.)
    - `seamlessOnly` defaults to false. Schema 6 resets stored values once; the viewer can turn it on again.
    - Patch 0007 reports the TV preference as `matchContentFrameRate`. When that preference blocks a switch, FluxUI shows once where to change it and does not pause the video for a switch that will not happen.
    - The capabilities cache is cleared in `onStop()`, so a change made in the TV settings is seen on return. FluxDisplay re-reads it on resume.
  - Test: `tests/regression/frame-rate-strategy.test.ts`. Three of its four cases fail on the previous code.
  - Follow-up ADB read on the same `gold` APK (`1e26852`):
    - Both TVs have `settings get secure match_content_frame_rate` = `null` (never set). Android then applies its default, which the audit read as seamless only.
    - Every mode on both TVs has an empty `alternativeRefreshRates`, so no 60 to 24 Hz change can be seamless.
    - onn 4K offers `1920x1080` and `1280x720` modes. onn 4K Pro offers `3840x2160`, `1920x1080` and `1280x720` modes. The 1080p and 2160p modes include 24 and 23.976 Hz.
    - So on these TVs a 24 Hz switch needs the TV setting at Always, whatever the app requests. With the default, the new build is expected to show the one-time notice and not to switch.
  - Not verified:
    - The notice, and the switch with the TV setting at Always, await the APK of `f2c2b18`.
    - The Java change was not compiled here, because no Android SDK is in this environment. The engine build compiles it.

- **FluxUI was silent with TalkBack.** Fixed on this branch.
  - Cause: Cobalt 27.lts gives TalkBack no view of the page. `CobaltA11yHelper` exposes nine empty d-pad cells. The page is expected to speak through Web Speech while `h5vcc.accessibility.textToSpeech` is true (`h_5_vcc_accessibility.idl`, `CobaltTextToSpeechHelper`; read from the upstream `27.lts` branch).
  - Change: FluxUI speaks the focused row's label and state, and any change to that state. Speech happens only while the system screen reader is on, and stops when the panel closes.
  - Test: `tests/regression/flux-ui-speech.test.ts`, which fails on the previous code.
  - Not verified: speech on the device.

- **Reported 4K buffer on 1080p output (onn 4K): not a defect.** SurfaceFlinger showed `activeBuffer=[3840x2160]` with `geomContentCrop=[0 0 1920 1080]`, and the decoder had `frame_size_hint=1920x1080`. The crop shows 1080p frames inside a buffer sized for the largest resolution the decoder may switch to (adaptive playback, `MediaFormat.KEY_MAX_WIDTH`/`KEY_MAX_HEIGHT`). This is decoder allocation in Starboard, not a 2160p stream, so nothing was changed. Confirmed (follow-up, `LXb3EKWsInQ`, Auto quality and codec):
  - The player stats show `Current / Optimal Res 1920x1080@60 / 1920x1080@60` and codec `vp09.00.51.08…` (itag 303, 1080p60 VP9), with 3 dropped of 1096 frames.
  - SurfaceFlinger still shows `geomBufferSize=[0 0 3840 2160]`, cropped to `[0 0 1920 1080]`.
  - The Auto ceiling from patch 0007 keeps playback at the output mode.

- **Checks run.** `npm run check`: 217 tests, lint, typecheck, docs and locks. `tooling/test-native-java-logic.py`: passed. Patches 0001 to 0007 apply in order on a clean tree.

## Release 0.1.1 draft (2026-12-10)

- **First attempt failed.** `release-apk` [run 48432803007](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48432803007) verified, signed and checked the APK of cobalt-engine run 48418644845 (built from `d202d3b`). It then failed creating the draft with HTTP 403 "Resource not accessible by integration", although the token had `contents: write`. The draft targeted `d202d3b` while `main` was at `76bb3dd`, which changed two workflow files. The 0.1.0 draft, which targeted `main` HEAD, succeeded with the same runner image and permissions.
- **Retry.** `gold` was rebuilt from `76bb3dd` in [run 48433128962](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48433128962), which needed one segment. `release-apk` [run 48450360332](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48450360332) then drafted `v0.1.1`:
  - APK `VireoFlux-TV-0.1.1-armeabi-v7a-gold.apk`, SHA-256 `26d2009da26c7c05220733c86e301d7f13879f153f17e227d7592f6688eca8a7`.
  - Signed with the release certificate.
  - Bilingual notes with the checksum line FluxUpdate reads.
  - The cause is inferred from this one difference. GitHub does not document it.
- **Prevention.** `release-apk` now refuses, before signing, a run whose commit is not the one the workflow runs on, and says to build again from `main`. Checks: `actionlint` is clean.
- **Disposition.** The published 0.1.2 release supersedes this draft. See the [current release gates](PENDING-WORK.md#1-open-gates-on-delivered-work).

## FluxShield rule channel moved to a branch (2026-12-10)

- **Why.** The owner asked for app versions alone on the releases page. The signed rule channel was the only published release there, and patch 0001 downloaded from it. Deleting it without a new APK would have left every TV on its active rules for good.
- **Change.**
  - `VireoFluxRulesUpdater.CHANNEL_URL` (patch 0001) now points to `https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/`.
  - `rules-release.yml` commits the signed files to the `rules-channel` branch, keeps the three newest rule files, and makes no commit when nothing changed. It also runs when the workflow changes.
  - Version 0.1.2.
  - The manifest signature, SHA-256, size and generation checks are unchanged, so the host remains untrusted.
- **Checks run.**
  - `actionlint` on the workflow: clean.
  - The publish step was run locally against a bare Git remote over four generations. It created the branch, kept rules 200 to 400 and dropped 100, and made no commit on a repeat publish.
  - `tooling/test-native-java-logic.py`: passed. Patches 0001 to 0007 apply in order on a clean tree.
- **Hosted verification.** [Run 48456005183](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48456005183) published the first branch update.
- **Pending on TV.** Verify download and activation from the branch in `VireoFluxRules` logcat on 0.1.2.

## FluxUpdate end-to-end fix and clean Latest release publication (2026-12-09)

- **Why.** Auditing why the app could not check/find updates and why GitHub Releases showed only the `fluxshield-rules` pre-release uncovered five coupled causes:
  1. `release-apk.yml` created `v0.1.0` and `v0.1.1` as `--draft` only, so `GET /repos/ReinierTutoriales/VireoPlayTV/releases/latest` returned `HTTP 404` (`up_to_date` in `FluxUpdate`).
  2. `CobaltActivity.performCommunityRequest` (patch 0006) omitted an explicit `User-Agent` header (required by the [GitHub REST API](https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api#user-agent-required)) and unauthenticated `api.github.com` shares a 60 req/h IPv4 quota behind ISP CGNAT (reproduced on host as `HTTP 403 API rate limit exceeded`).
  3. `CobaltActivity.deliverCommunityResult` (patches 0004 and 0006) required `mVireoFluxLastInjectedPage == webContents.getMainFrame().getPage()`, which remained `null`/stale until `didFinishLoadInPrimaryMainFrame` even though `addDocumentStartJavaScript` had already activated the bundle at document start—dropping early `vireoflux:community-data` replies until the 30 s client timeout.
  4. Toggling `update.autoCheck` off in `FluxUIModule` also set `update.enabled = false`, disabling manual **"Buscar actualizaciones"**.
  5. Background exponential backoff (`backoffUntilMs`) blocked manual `checkForUpdate(undefined, true)` requests for up to 10 minutes after any transient failure.
- **Change.**
  - `release-apk.yml` keeps `publish: false` by default (drafts for owner inspection of the signed APK) and deletes neither arbitrary drafts nor `fluxshield-rules`. When `publish: true` is selected, it shares the `rules-channel` concurrency group with `rules-release.yml`, allows safe retries on an already-published release matching the verified commit/APK/SHA-256, and retries `rules-channel` pushes up to 3 times. Both workflows commit exclusively as `ReinierTutoriales <86568548+ReinierTutoriales@users.noreply.github.com>` without GPG signing.
  - Patch 0004 marks `mVireoFluxLastInjectedPage = page` in `primaryPageChanged` whenever `mVireoFluxDocumentStartShell` matches the active shell (also avoiding duplicate 166 KB bundle evaluation on load) and exposes `isVireoFluxBundleActive(webContents)`.
  - Patch 0006 sends `User-Agent: VireoFluxTV` (plus `Accept: application/vnd.github+json` on `api.github.com`), allowlists `https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/latest-release.json` in `classifyCommunityUrl`, uses `isVireoFluxBundleActive`, and escapes `\u2028`/`\u2029` before `evaluateJavaScript`.
  - `FluxUIModule` keeps `update.enabled: true` when toggling `update.autoCheck`, and `FluxUpdateModule` allows manual checks regardless of `autoCheck` or `backoffUntilMs`, keeps `apiCachedEtag` paired strictly with `apiCachedResult` (isolated from mirror fallback results), treats mirror `404` as an error when `api.github.com` is unreachable (`403`/`429`/`>=500`/network error), and validates mirror payloads with identical semver, ABI, URL prefix and SHA-256 checks.
- **Checks run.**
  - `python3 tooling/test-native-java-logic.py`: passed (`VIREOFLUX_CHANNEL_RELEASE_PATH` allowlist and hostile URL rejections).
  - Patches `0001`–`0007` verified cleanly in sequence on pinned Cobalt `5b112bd0155049c22771f98910d8c207dc94cd18`.
  - `npm run check`: 221 TypeScript tests (including 4 new regressions in `tests/regression/community-contracts.test.ts`), `tsc --noEmit`, `oxlint --type-aware`, `verify-docs-and-locks.mjs`, and deterministic bundle build passed.
- **Release status.** [Version 0.1.2 was published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.2) on 2026-12-10. Device verification of `FluxUpdate → Buscar actualizaciones` remains pending.

## Runtime cleanup after 0.1.2 (2026-12-10)

Baseline: VireoPlayTV `1290595`, Cobalt `27.lts.22` at `5b112bd0155049c22771f98910d8c207dc94cd18`. The upstream 27 LTS tags were checked against this pin.

- **FluxUpdate:** combine the caller and module signals with the standard [DOM abort API](https://dom.spec.whatwg.org/#abortsignal). Check cancellation before starting a request and after each asynchronous response boundary before updating cache or backoff. Keep the primary API ETag paired with its response under [GitHub's conditional request contract](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests).
- **FluxSkip:** the existing hash-prefix endpoint accepts a category selection. Key the bounded cache by provider, video ID and the canonical category set. Keep the original validated segments in the cache and apply the current duration and skip policy once, when scheduling them.
- **ClearView:** apply only the presentation choices still active after network or thumbnail resolution. Dispose the existing observer on presentation changes to restore its controlled cards. Keep one observer while at least one replacement option is active.
- **FluxDisplay:** read the live [Android display mode](https://developer.android.com/reference/android/view/Display#getMode()) before queuing the existing surface hint. A matching mode bypasses the pause and blocked-switch notice. The hint is still sent and the old fallback applies if the display is unavailable. A queued hint does not establish that the system switched modes. [Android frame-rate guidance](https://developer.android.com/media/optimize/performance/frame-rate)
- **FluxShield:** defer the system locale lookup until the response can carry the Settings entry. A verified snapshot that could not be saved is retried on a later activity start without another download. Keep the rollback floor tied to the committed write and preserve the [AtomicFile contract](https://developer.android.com/reference/android/util/AtomicFile).
- **Host checks:** `npm run check` passed with 226 tests. The Java harness passed, including a failed rule write followed by a retry. The synthetic Cobalt Node-scope check passed and all seven patches applied in order to files from the pinned Cobalt commit.
- **Pending device evidence:** native Cobalt build and Content Engine integration tests. On TV, check a matching HDMI mode and a real non-seamless transition, plus interrupted rule storage and an offline restart. No startup, memory or latency improvement has been measured.

## ClearView and FluxSpeed cleanup (2026-12-10)

- **ClearView lifetime:** the observer unregisters cards removed from its root and discards their queued metadata. Cards moved within the same root remain observed. Text-only mutations skip the removal sweep. The regression uses captured TV card markup and exercises both removal and movement. [IntersectionObserver lifetime](https://w3c.github.io/IntersectionObserver/#intersection-observer-lifetime)
- **FluxSpeed isolation:** compare effective speed for the active channel, the enabled flag and pitch. Switching quality or editing another channel keeps a speed selected by the player. Changing the active channel's speed still applies it. [HTML media playback rates](https://html.spec.whatwg.org/multipage/media.html#dom-media-playbackrate)
- **Verification:** `npm run check` passed with 228 tests. These are bundle changes. Physical checks of sustained feed navigation and in-player quality changes remain pending.

## FluxShield rule and dependency audit (2026-12-10)

- **Rule comparison.** The [rule watch](adr/0006-fluxshield-upstream-rule-watch.md) checked all eight reference files at revisions `e8159c0ae55827aa1438f7c314b6f726eec78112` and `202302a57117e0cd3ec3b843fa0523d7319b2719` against the [review lock](../engine/content-filter/upstream/youtube-rules.lock.json) dated 2026-12-05. It found zero additions or removals in tracked rules, response keys and endpoints. The lock records 3 adopted, 12 covered and 33 rejected rules, plus 5 covered response keys. The matcher and packaged rules were unchanged. Keep `adBreakHeartbeatParams` because the reviewed replacements preserve it and [the TV coverage audit](evidence/2026-12-08-fluxshield-tv-coverage.md) identifies a playback-start risk if it is removed.
- **Dependency update.** Commit [`a3dd3c3`](https://github.com/ReinierTutoriales/VireoPlayTV/commit/a3dd3c30448292b7682467cc4ec23a57e9a13e58) refreshes only [`Cargo.lock`](../engine/content-filter/Cargo.lock). Cargo resolved `cpufeatures` 0.3.1 to 0.3.2, `hybrid-array` 0.4.15 to 0.4.16 and `psl` 2.1.275 to 2.1.276 with Rust 1.100.1. The direct matcher dependency remains at 0.13.6, the latest stable checked. [Cargo lockfile update behavior](https://doc.rust-lang.org/cargo/commands/cargo-update.html)
- **Validation.** The rule watch reported no reviewable change and the lock validator passed. On x86_64, `cargo fmt --check`, release Clippy with warnings denied, all 57 locked release tests, the locked release build and the shared-module smoke test passed. The smoke test verified hardening and 21 C ABI exports. Android ARM64 and ARMv7 linking remained pending at the end of this audit.

## Maintenance branch follow-up (2026-12-10)

- **ClearView:** allow one observer batch at a time. New cards enter the existing bounded queue while a lookup runs, and the next batch still visits focused cards first. The captured-tile regression verifies that the next batch waits and both batches still render and restore the original content. The test now waits for the visible title instead of a production accessor that counted modified nodes. [Platform microtask contract](https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#microtask-queuing)
- **FluxSkip:** reuse the canonical category order and use the current playback duration when an asynchronous lookup returns for the same session. The regression changes duration during a lookup and checks the seek target.
- **Validation:** `npm run check` passed with 229 tests, and the stricter TypeScript unused-local and unused-parameter checks passed.

## Upstream fix triage (2026-12-13)

The 44 Cobalt main commits that touch patched files and are missing from 27.lts, the unreleased adblock-rust commits and the toolchain pins were reviewed against this product; none fixes a defect it has, so none is backported: [evidence/2026-12-13-upstream-fix-triage.md](evidence/2026-12-13-upstream-fix-triage.md). `tooling/check-upstream-fixes.py` applies patches to the index only and reports removal conditions without upstream PRs as manual review.

## Host audit history

Findings of the 2026-12-07 host audits and their fixes: [evidence/2026-12-07-host-audits.md](evidence/2026-12-07-host-audits.md).

## Measurement protocol
Same device/firmware, network, account/content and video quality; separate cold/warm startup; repeated runs and report median/p95, sample count, build SHAs, device and conditions. Perfetto, adb dumpsys meminfo, frame metrics and decoder logs; Macrobenchmark and Baseline Profiles for applicable Android code only. Record installed/download size separately. Eight-hour controlled playback soak; report crashes/ANRs, memory growth, A/V sync, dropped frames and buffering.

## Regression matrix
| Scenario | Acceptance |
|---|---|
| Cold boot audio | audible playback after boot, no stale zero-volume state |
| Freeze with continuing audio | continuous frames or bounded recovery; capture decoder evidence |
| VP9 SDR/HDR | correct color metadata/output on tested hardware |
| Seek | resumes without extra pause command |
| D-pad/previews | no stuck focus or frozen UI; repeated key and long press covered |
| Exit video | thumbnails and settings responsive; compare timing baseline |
| Cold deep link | requested target opens exactly once |
| AFR | verify actual display mode or report unsupported; record `settings get secure match_content_frame_rate` and `dumpsys display` `mActiveModeId`; with "Seamless only" off, short and long videos ask with `ALWAYS`; after a switch, `dumpsys media.metrics` frames dropped stay near zero |
| Fonts | multilingual glyph coverage and no clipping |
| Offline/CDN failure | own modules available locally; graceful service error |
| Settings | independent keys and migration tests; host: `tests/regression/settings-persistence-and-shield.test.ts` covers persistence across store instances, in-memory fallback when Web Storage is denied, and FluxShield rollback when native does not confirm. `tests/regression/player-tools.test.ts` covers CFG-01 (a failed write leaves memory equal to storage), ordered concurrent updates, backup, restore and reset. Device persistence across relaunch is pending. |
| Lifecycle | suspend/resume, audio routes, memory pressure, rapid video transitions; resume after several hours in the background with a network change in between: the client loads without an offline screen |
| Security | reject untrusted origin/frame/arguments; no install API; no secret logs |

## Release gates
Reproducible build from pinned sources, dependency/license/SBOM review, signed APK with verification, no unresolved release-blocking defects, tested device matrix, integration and regression evidence, rollback/update strategy, service compliance. Hardware/DRM/codec claims only for verified configurations. A green CI alone does not prove playback.

## Functional acceptance
See FEATURES.md. Validate rate/pitch and session replacement; segment overlap, seek, undo and rate changes; metadata cancellation, cache limits and original fallback; filter rule correctness, cache generation invalidation, offline startup, failed update rollback, bounded DOM work and legitimate playback. Assert no provider requests when disabled, no stale session effects, no duplicate in-flight requests and no surviving owned work after disposal. Measure filter hot-path p50/p95, allocations, PSS and compilation time on target devices. No claims before evidence.

## YouTube account activation and phone pairing on TV

Status: pending on the signed VireoPlayTV APK. Use the service-provided screens in the existing YouTube TV surface. Record the APK revision, device, OS, filter state and pass/fail for each step. Keep codes, QR images, tokens and account identifiers out of the report.

1. Start signed out. Using only the TV remote, select Sign in and choose the phone option. Verify that the TV shows the activation instructions. On a separate device open the official activation page, enter the displayed code and select the intended Google account. Confirm the same account becomes active on the TV and its Library is accessible.
2. Relaunch the app and check that the session persists. Sign out, relaunch, and confirm the private Library is no longer accessible. Cancel a fresh activation attempt and verify that guest playback still works. Check retry after an expired code.
3. Independently test phone playback control through YouTube's Link with TV code setting. Enter that pairing code in the mobile YouTube app, send a video, pause and resume. Remove the link and verify that the removed pairing no longer controls playback.
4. Repeat the sign-in and pairing journeys with the bundled filter enabled and disabled. If the service does not offer a flow on this client, record the visible outcome and stop that case.

Official instructions: [sign in on a TV](https://support.google.com/youtube/answer/3015415), [connect a phone using a TV code](https://support.google.com/youtube/answer/7640706).

## VireoPlayTV brand refresh (2026-12-10)

- The README displays the owner-supplied artwork at 640 CSS px using a 1280 × 547 WebP (26,304 bytes). Source PNG SHA-256 is `9602e89d2720a5ee6e6c39c9ae2ade0cecb26ee5e6e709f28e113c7e88a8c6c7`.
- The new turquoise emblem is generated for both launcher variants and the FluxUI panel. The adaptive foreground uses a 108 dp canvas and a 65 dp ring. The opaque banner scales from a 320 × 180 vector viewport to 320 × 180 px at xhdpi and uses the emblem as the first letter of the name. The small TV badge identifies the app without using a platform mark in the launcher. The native Settings entry uses a 240 × 240 transparent PNG of the same emblem. Regenerate vector resources and the Settings PNG with `tooling/build-brand-assets.py` using the pinned font and Pillow. [TV icon and banner guidelines](https://developer.android.com/design/ui/tv/guides/system/tv-app-icon-guidelines)
- Host verification passed for the generated outputs, the banner renders at 320 × 180 and 160 × 90, all six Android brand resources compile with AAPT2 from Android Build Tools 36.0.0, and all seven patches apply to the files at pinned Cobalt commit `5b112bd0155049c22771f98910d8c207dc94cd18`. `npm run check` passed all 229 tests. Visual confirmation in the installed APK remains pending.

## FluxUpdate menu and release availability (2026-12-10)

- The manual row shows progress immediately. The scheduled startup check skips an in-flight check, and an abandoned request cannot replace the newer check's feedback. The result separates an available compatible APK, a newer version with no compatible APK, and the installed version being current. The incompatible state survives a GitHub 304.
- The live GitHub release response for `v0.1.3` yielded an update from `0.1.2` on ARMv7, up to date on `0.1.3`, and no compatible APK for an ARM64 installation. The native bridge's release allowlist and the notification-only behavior are unchanged. `npm run check` passed 230 tests, including the actual menu action and concurrent startup check.
- Operational follow-up: the public `rules-channel` ref was absent and its metadata URL returned 404 during this audit. The primary GitHub release API returned 200. If it is rate-limited, the missing mirror cannot recover the check. The release metadata and the signed rules need to be present together on the delivery ref to restore the fallback. No device check was recorded for these changes.

## Maintenance audit corrections (2026-12-10)

- The playback state machine rejects updates once the owning session is aborted, including the idle state after a reset. Session IDs remain increasing. The HUD ignores clock-only events so playback and FluxSkip still receive each clock update without rebuilding the HUD.
- Closing a ClearView observer cancels its serial batch and aborts the request it owns. A replacement observer can resolve the same video even while the obsolete request is settling. A stale result cannot erase the replacement's request record. Focused cards still enter the existing batch first.
- Node.js 26.15.0 is selected from `package.json` in every workflow that provisions Node. The npm 12.2.3 lock was regenerated for `@types/node` 26.6.12. FluxShield uses `adblock` 0.13.7, whose lock changed only the matcher version and checksum. [Node release notes](https://nodejs.org/en/blog/release/v26.15.0/) · [Matcher changelog](https://raw.githubusercontent.com/brave/adblock-rust/v0.13.7/CHANGELOG.md)
- The scheduled freshness audit inspects versions of optional platform packages directly from the lock when they are absent from the local npm tree. It checks the published rules signature and compares the channel's release metadata with Latest. Brand regeneration uses Pillow 13.0.0 and fontTools 4.69.1 and the existing font checksum.
- Host verification passed `npm run check` (233 tests) on Node 26.15.0/npm 12.2.3, the 57 locked Rust release tests and the ARMv7 release compile check. Brand regeneration matched the tracked files. Render performance and installed APK regression are pending on a TV.

### Native APK update path

A manual check with a compatible update can open the native consent dialog; background checks remain notifications. The release source, version, size, digest, ABI and signing certificate are checked before sending the APK to Android's installer. Verify on TV with two successive signed builds: cancel at each prompt, grant installation from this source, retry after an interrupted download, install over the existing version, and verify app settings and session survive. The first build with this feature must be installed through the existing sideload flow.

### Audit regression checks

- Update offers keep visible feedback while the native dialog is requested. A prepared installation is kept while the activity survives a loss of focus. The next manual check can resume confirmation or cancel a pending installer session. Verify a cancelled Android confirmation, an interrupted connection, a slow download, insufficient free storage and a screen saver on a signed TV build. The downloader can resume a partial APK during a retry if the CDN returns the exact expected byte range. Archive inspection still uses a private temporary file before staging.
- Match frame rate keeps the obligation to restore when playback ends during a foreground capability refresh. The regression drives the bridge while playback returns to idle. The physical output mode after suspend still needs TV verification.
- The manual skip button takes focus while its prompt is actionable. Dismissal restores the previous connected target if the prompt still owns focus. ClearView waits for fresh host metadata when a recycled tile still displays a title or thumbnail it wrote for another video.
- Covered network rules reference request samples exercised by the packaged Rust matcher. Publication rejects cosmetic action syntax outside the supported host-scoped selector subset. A failed rules fetch keeps the active generation and uses a one-minute cooldown before a foreground retry.

### Foreground recovery and APK range retries

- ClearView also restores an owned inline thumbnail when it replaced the tile's only visible video identifier. The regression covers both title and thumbnail restoration.
- Frame rate matching retries a rejected foreground hint once for the same video and retains restoration on exit. The manual skip prompt captures its activation and dismissal at the window while it owns focus. A TV test still covers listeners already registered by the host and the physical output mode.
- APK transfers pause before retries and restart without a byte range after a partial response is refused or malformed. Native download preparation uses private storage excluded from backup and checks allocatable bytes on API 26 and later with a legacy fallback. A pending system confirmation can be reopened from Updates while the installer process state is available. Verify cancellation and confirmation after a screen saver on target TVs.

### TV menu command boundary and interrupted update preparation

The TV resolver only dispatches the five commands emitted by the VireoPlayTV playback and card menus. Registered internal commands and other host commands pass to the original TV resolver. Commands without a production entry point were retired. Seek and Picture-in-picture regressions use the available entry points.

Foreground frame-rate retry waits for the surface to return and rechecks the playback session before requesting the hint again. An APK left by process interruption can resume using the file keyed by the expected digest. Obsolete partial files are removed before reserving only the remaining download bytes plus the installer staging copy. The final size, digest and signer checks still apply.

## Maintenance regression gates (2026-12-11)

- Channel metadata arriving after video binding must preserve the session ID, abort signal and media listeners; missing metadata must not erase a known channel.
- With channel exemptions configured, SmartSkip waits for the channel ID before requesting segments or offering a skip. An exempt or unresolved channel stays unmodified. Host regression tests cover an immediate segment at 0:00 with late metadata for both an exempt and a non-exempt channel, plus an already-scheduled timer that becomes ineligible. An empty exemption list still permits skips before channel metadata arrives.
- Interrupted APK downloads may retain incomplete bytes after I/O failures; explicit cancellation and integrity failures must remove the archive. Verify resumed range, full digest and signer before installation.
- Display hints queued while the video surface is invalid must be retried only for the current generation. Verify surface recreation, navigation and restoration on device.
- Fast-forward mode must permit the specific ad playback requests while normal mode retains blocking. Verify both modes and unrelated request blocking.
- CI must audit the Rust lockfile for known advisories.

Status: implementation changes are present; these gates are not recorded as passed until the corresponding host, native and device checks actually run.

### Native maintenance follow-up (2026-12-11)

- **FluxShield.** Rust applies the fast-forward exceptions at the network C ABI using the same option parser as the response pruner. Cobalt passes the current options through a reference-counted immutable value. The exceptions require a YouTube initiator and match only `player/ad_break` and Google Video `initplayback` with an `oad` query parameter. The host regression exercises both modes, unrelated domains and paths, malformed options, and query tokens in fragments. Other requests continue through the network matcher. The signed rule grammar and digest are unaffected.
- **FluxUpdate.** A short download can resume on a later attempt using its digest-keyed archive. Shutdown during retry backoff preserves partial bytes. Cancellation and failed verification remove the archive, and a verified archive is removed after staging or a staging failure. The Java host harness exercises a truncated transfer, an interrupted retry, a valid 206 with the exact remaining range, cancellation, a wrong digest, a 416, a malformed 206, and obsolete or oversized archives.
- **Cobalt patch application.** Patches 0006 and 0008 had stale `CobaltActivity.java` context after the surface callback change in 0004. Both now apply in sequence with all eight patches against the touched source files from locked Cobalt `5b112bd0155049c22771f98910d8c207dc94cd18`. Keep this validation separate from the synthetic Node scope check.
- **Host evidence.** Rust release tests passed (58), Clippy and formatting passed, and the x86-64 C++ smoke test linked and ran with all 21 C ABI exports verified. The Java, APK verifier and Cobalt Node scope harnesses passed. The released 0.1.5 baseline passed TypeScript checks, lint, 242 tests and the local bundle build. The full Android Cobalt build and device gates remain pending.
- **ClearView.** Text and thumbnail attribute mutations can signal that the TV client recycled a card. The callback filters unrelated attribute changes and queues matching cards. Measure callback workload on device before narrowing these subscriptions.

### Android compatibility and settings follow-up (2026-12-11)

- Fix signed archive verification on Android 9 and 10 by requesting the certificate collection flag AOSP actually checks. The archived package supplies its exact current signer through SigningInfo. The legacy field can identify an older signing certificate after key rotation and is used for identity verification only below API 28. The exact single release certificate remains required. [AOSP package archive implementation](https://android.googlesource.com/platform/frameworks/base/+/android-10.0.0_r1/core/java/android/content/pm/PackageManager.java)
- Apply and restore display hints through one guarded native path. JavaScript awaits the matching completion for the active page and handles rejection or timeout without caching it as success. When the app returns to the foreground, it can retry even if the first request never succeeded. The display vote is distinct from the physical mode switch. Test foreground surface recreation and physical switching on TV. [Android Surface API](https://developer.android.com/reference/android/view/Surface)
- Pin stable Cobalt 27.lts.30. The freshness audit limits automatic candidates to stable minor revisions within the pinned major. Android uses the packaged rules or the verified signed snapshot; the staged filesystem path is host-only. [Cobalt version policy](https://developers.google.com/youtube/cobalt/docs/gen/cobalt/doc/versioning)
- FluxUI consumes digits while open, confines Left to decreasing numeric or cycling named values, clamps numeric extremes, identifies dependencies without discarding preferences, and localizes the 12-hour clock. A repeated reset preserves the original backup.
- **Host evidence.** `npm run check` passed (244 tests, type checking, lint and bundle). The Java host harness, Python APK verifier and synthetic Cobalt Node scope check passed. All eight patches applied in sequence to the exact 27.lts.30 source for touched paths. The full Cobalt Android build and TV checks remain pending.


### Settings navigation and update retry (2026-12-11)

- The settings overlay tracks actual row focus from the remote, pointer or keyboard. Tab stays inside the panel, held Back does not close multiple levels, and Back restores the previous page or client focus. All ten pages are traversed in English and Spanish in the host regression. [Android TV navigation](https://developer.android.com/training/tv/get-started/navigation)
- In-place settings actions retain their page, and failures report feedback. Repeated presses of Check for updates share one user-initiated flow. Back before the result prevents an installer prompt from opening over playback.
- FluxUpdate checks the same stable tag, exact ABI-specific gold APK name and URL, size and SHA-256 line as the native installer. An existing install can be resumed from Updates without contacting the release server first. Android consent and the current release certificate remain mandatory.
- The process keeps the submitted installer session across activity recreation and filters delayed results by session ID. Exercise interruption, cancellation and foreground recovery with the actual system installer on TV. [Android PackageInstaller](https://developer.android.com/reference/android/content/pm/PackageInstaller)
- Host evidence: 247 tests, type checking, lint, bundle, Java logic and APK verifier passed. All eight patches apply to the pinned Cobalt source. The patched updater class compiles against the Android 36 SDK pinned by Cobalt with warnings treated as errors. The subsequent 0.1.6 build passed. Installation on TV remains a device gate.

### FluxShield network option cost (2026-12-11)

Only ad-break and ad initialization requests can use the fast-forward exception. Rust now reads the option string only for candidate requests and skips parsing hidden channels when the fast-forward key is absent. Granting an exception still requires the full option parser and source check. The player request mark, response pruning, streaming wait cap and rule bytes are unchanged.

- Verified the [signed channel snapshot](https://github.com/ReinierTutoriales/VireoPlayTV/tree/68f53f974ae6ef639180a8ec40d30489dc24064f) at generation 1797003079 against the packaged key and matched its bytes to the bundled list. The eight upstream sources had no reviewable changes.
- Compared the network C ABI to `d31a3a9` across 5 hosts, 7 paths, 6 query/fragment variants, 3 sources, 4 resource types and 8 option inputs. All 20,160 decisions matched. Rust release tests (59), fmt, Clippy and the host module smoke test passed. Both Android ARM modules and smoke executables linked with NDK r28 at API 24.
- Synthetic x86-64 release benchmark with packaged rules, one pinned core, nine alternating before/after runs. Each case used 60,000 GET requests from the TV origin as xmlhttprequest, cycling equally through videoplayback (1,500-byte signature), player, browse, pagead/adview, player/ad_break and initplayback with oad. Median of per-run p50 and p95 in microseconds follows. With 200 hidden channels and fast-forward off, p50 fell from 4.303 to 1.817 and p95 from 8.790 to 4.251. Linker-wrapped malloc calls fell from 810,000 to 790,000. With null options p50 was 1.368 then 1.399 and p95 was 4.095 then 4.170. With fast-forward alone p50 was 1.376 then 1.377 and p95 was 4.142 then 4.187. No general speedup established.
- On TV repeat the [two-device playback check](#device-audit-on-onn-4k-and-onn-4k-pro-2026-12-09) with the new APK, fixed video and output mode, both fast-forward settings and both account states. Check first frame, pre-roll, mid-roll, seeking and resume. The previous device test did not isolate the cause of black video.

### 0.1.6 release

[Version 0.1.6](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.6) (code 106) shipped from `2a572f3` after the [full ARMv7 gold build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48892385144) and [signed release](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48904908269). The downloaded APK verified with one release signer and SHA-256 `aec3cec323a5ef3569d94b8023b04ab52d93120bcafd0415c6f3b5cbdb482e1b`. Its module bundle and packaged rules matched that revision.

Install over 0.1.5 and confirm that settings and remote focus are preserved. Validate update cancellation and recovery on Android 9 and 10. Testing the corrected updater end to end also requires a newer signed version in the official update channel.

A late 24 fps reply could clear a pending 60 fps hint for the next video. FluxDisplay now checks the latest request before restoring the surface. The regression in `tests/regression/playback-efficiency.test.ts` failed on `d31a3a9` and covers both acceptance and rejection of the second hint, with one restore on exit. Verify rapid video changes and the actual display mode on TV using the [Android frame rate guidance](https://developer.android.com/media/optimize/performance/frame-rate).

### FluxUI settings reflow after 0.1.6

Changing Skip alters the length of dependency descriptions without resizing the window. The panel now checks the focused row and scroll indicator once after a settings update changes visible text. The regression in `tests/unit/flux-ui-scroll.test.ts` covers list growth, shrinkage and an unrelated clock preference. In a 1920 × 1080 host browser with Spanish text, the indicator changed from 405 to 464 px on activation. When the setting changed programmatically with the last row selected, the row ended 22 px inside the list instead of 193 px below it. Repeat on TV with the remote following the [TV navigation guidance](https://developer.android.com/training/tv/get-started/navigation).

### 0.1.7 release candidate

Version 0.1.7 (Android version code 107) includes the [settings reflow fix](https://github.com/ReinierTutoriales/VireoPlayTV/pull/167) and [panel input and update fixes](https://github.com/ReinierTutoriales/VireoPlayTV/pull/168). The previous [ARMv7 gold build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48892385144) completed in one segment. The engine and toolchain inputs are unchanged since that build. Follow the [dispatch policy](BUILD.md#engine-dispatch-policy) for one full APK from the merged main commit and sign only that revision.

Pending device checks include upgrading over 0.1.6 with settings intact, navigating the last FluxSkip row, holding OK on a QR code, leaving and reopening Updates during a check, and playing video with FluxShield on and off. Confirm the release signer, package, ABI, version and SHA-256 before installation.

### Settings persistence and dependency review after 0.1.7

Against `1556075`, a host run with the default in-memory store counted full settings serializations during load, enabling the clock, reset, restore and reload. Counts changed from 2/4/6/6/2 to 0/2/2/2/2. Change notifications remained 0/1/1/1/0. The regression in `tests/regression/player-tools.test.ts` failed before the change (four calls on update) and passed after it. Persistence reuses the two serialized snapshots for comparison and storage. The store still publishes a change only after a successful write. These counts do not measure TV latency or disk writes.

The dependency check found two compatible lock updates. [psl 2.1.277](https://github.com/addr-rs/psl/commit/32c422f671a642525d30f851848a0f8c53665db5) replaces 2.1.276 in the native domain resolver. [PostCSS 8.5.35](https://github.com/postcss/postcss/releases/tag/8.5.35) replaces 8.5.34 in the development toolchain. Keep the Android NDK and Build Tools coupled to Cobalt 27.lts.30. The upstream rule check found no reviewable change. Validate the updated native module in the next full APK and repeat settings backup and restore on TV.

### Provider changes and development watch

Two tests in `tests/regression/modules-acceptance.test.ts` failed on `aa134e9` and passed after the cache correction. Changing the metadata origin or vote threshold invalidates both positive and negative results and refreshes visible cards. A delayed reply from the previous provider cannot replace the original title. An unrelated clock change keeps the cached result. Repeat on TV after restoring settings during a pending request.

The [development watch](BUILD.md) retrieved 11 branch tips on 2026-12-12. The native host smoke test checks an exact domain, a subdomain and a misleading prefix. The separate repeated-label probe still reports the [upstream matcher limitation](https://github.com/brave/adblock-rust/pull/780) with 0.13.7. Promote that probe to a required assertion when the fix ships in a verified stable version. No change to production network rules or playback.

### FluxCodec preference and decoder discovery

On 2026-12-12, [`c0284b1`](https://github.com/ReinierTutoriales/VireoPlayTV/commit/c0284b1831d56241d3f75e8ab5bc2df05f387cc5) moved preference conversion out of repeated format checks. See [ADR 0007](adr/0007-native-services.md) for the selection policy and upstream references. [CI on `ba5cb34`](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49038641721) passed after integration.

- `python3 tooling/test-native-java-logic.py` passed with Android and JNI stand-ins. Restoring VP9, requesting VP9 again, switching to AVC, restoring and selecting Auto produced two writes and four native notifications. Two inventory queries on one activity produced one scan. The test also covered recreation, software and encoder exclusions, empty results, stable ordering and stopping once AV1, VP9 and AVC were found.
- A one-off C++ host check used the extracted setter and getter with a stub conversion counter. AV1, AVC, VP9, Auto and an unknown value each caused one conversion on assignment and none over 10,000 reads per value. The unknown value mapped to Auto.
- `npm run check` passed (257 tests), as did `cargo test --locked` in `engine/content-filter` (59 tests). All eight patches applied in order with `git apply --cached` to the affected files from Cobalt `27.lts.30` (`bfcce9d`).

The [ARMv7 gold build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49040545698) compiled the JNI bindings and APK. **Pending on Android TV.** Check codec changes, restart persistence and fallback on a stream the preferred decoder cannot handle. Return from Home after a display mode change and verify that Auto follows the new output while manual quality remains available. Compare first frame time, dropped frames, CPU and PSS against `ebbad32` on the same TV, build profile, clip, output mode and network. No device performance gain has been measured for this change.

#### Codec preference by player order (2026-12-13)

- **History on this branch.** The gate in patch 0006 first hid every other selectable codec when the preferred one had a decoder for the stream. Successive fixes made it count only hardware decoders, clear `MimeSupportabilityCache` on a change, drop and then restore the bitrate, and switch the cache off while a preference was set. Each step met one problem and opened another. A decoder-dependent answer is not monotonic in bitrate, which the [cache contract](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/shared/starboard/media/mime_supportability_cache.h#L36-L48) requires. Hiding codecs from device capability alone could also remove the only format a video offers (P0 of the [2026-12-08 audit](evidence/2026-12-08-maintenance-audit.md)). An advisory variant then returned `maybe` instead of `probably`. That variant had no effect on YouTube's player, as shown below.
- **Official behavior (static, Cobalt `27.lts.30`, `bfcce9d`, and the YouTube TV player script served at `www.youtube.com/tv`, build `b6fad11a`, read 2026-12-13).**
  - Cobalt answers support only as a yes or no. [`MediaSource.isTypeSupported`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/third_party/blink/renderer/modules/mediasource/media_source.cc#L602-L608) returns `CanPlayMimeAndKeySystem(...) != kSbMediaSupportTypeNotSupported`. So does [`IsDecoderSupportedVideoType`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/renderer/cobalt_content_renderer_client.cc#L388-L400), behind `mediaCapabilities`. The player tests `canPlayType` results only for truthiness.
  - Cobalt 27 has no codec preference API: its H5vcc settings carry playback experiments, not codec choice. An earlier release added a `--disable_media_codecs` switch ([changelog](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/CHANGELOG.md#L646-L647)), which made the listed codecs unavailable; it is gone from the current engine.
  - The player picks per format among what each video offers. It probes AV1 capability with `isTypeSupported` (`codecs`, `height`, `bitrate`). It takes AV1 up to a height threshold and VP9 above it, and a server flag `html5_disable_av1` removes AV1. Its base video probe is VP9, with AVC only when VP9 is unsupported. The order AV1, VP9, AVC follows from this; VP9 ahead of AVC is not shown directly and is a device gate.
- **Counterexample at `85bf4f8`.** Reporting VP9 unsupported whenever AVC was selected removed the only video track on VP9-only titles. Moving the decision after the cache fixed stale answers but could never establish which formats a particular title offered. The same problem applied to AV1-only titles with VP9 selected.
- **Per-video selection.** Patch 0006 restores the saved choice when installing the activity bridge. Patch 0001 routes the authorized HTTPS `www.youtube.com/youtubei/v1/player` JSON response through the existing worker, independently of the ad switch. Auto and legacy AV1 bypass codec selection. Starboard and its caches are unmodified. A change takes effect on subsequent responses. A response already processed or prefetched may keep the previous selection.
- **Replacement rule.** For manual AVC, consider VP9 and AV1 alternatives. For manual VP9, consider AV1. Keep an alternative unless the same response offers the preferred codec at matching width, height and fps, with an HTTPS video playback URL or a SABR endpoint marked `sabr=1`, and [Starboard](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/media.h#L539) reports `Probably` for that MIME, dimensions, rate and bitrate with no key system. See the [MIME parser](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/shared/starboard/media/parsed_mime_info.cc). Keep unmatched resolutions, audio, unknown codecs and progressive formats. The player can still pick another codec.
- **Scope.** Clear rectangular SDR candidates in non-live, playable responses only. Skip recognized DRM, cipher, external manifest and malformed cases. Beyond 512 KiB of player JSON, 128 KiB of adaptive formats or 128 entries, leave codec selection to the player. The network loader caps codec-only buffering at 512 KiB. A matching ad rule keeps its own existing budget. Rust borrows [raw JSON slices](https://docs.rs/serde_json/1.0.157/serde_json/value/struct.RawValue.html) and validates removal ranges before in-place compaction. No format is synthesized and no ad rule controls this policy. The existing locked serde and serde_json packages are now direct dependencies for typed fields and borrowed ranges.
- **Host evidence.** Synthetic responses in `engine/content-filter/src/codec.rs` cover missing and rejected substitutions, resolution and fps mismatches, array boundaries, live and protected responses, and preservation of unrelated bytes. `tests/network_smoke.cc` exercises the callback across the shared module. `tooling/test-codec-preference.py` compiles the endpoint check, setter and support probe with a simulated platform answer. The Java harness covers persistence. Independent review identified malformed URL and codec token cases. The new regression failed before the URL check and passes after validating the playback endpoint and token shapes. The eight patches apply in order to the affected files at `bfcce9d`.
- **Local checks (2026-12-13).** `npm run check` passed 264 tests. Rust 1.100.1 passed 63 tests in debug and release, formatting and release Clippy with warnings denied. The host shared module passed its C++ smoke check, including a build with assertions disabled. The existing [repeated-hostname probe](https://github.com/brave/adblock-rust/pull/780) still reports a miss. NDK r28 linked the module and smoke executable at API 24 for armeabi-v7a and arm64-v8a with 22 module exports matching the header and GN list. Android binaries were not executed. Java logic, codec routing, upstream compatibility, Node scope, workflow lint and APK verifier tests passed.
- **GN correction (2026-12-13).** [Run 49137163234](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49137163234/job/151153487128) failed at `content_engine_service.cc:28` before GTests. GN checked the guarded Starboard include in the host target. Patch 0001 now lists the probe source and its Starboard dependency together under `is_android`. A reduced graph with GN 1000 (`487f835`) reproduced the host denial and passed both host and Android include checks after the split. The pinned Cobalt graph still needs validation.
- **Pending.** Run the integrated engine tests and build the APK for the same SHA. On TV, compare Auto, VP9, AVC and return to Auto with ads filtering on and off. Check VP9-only and AV1-only titles, mixed 1080p/2160p ladders, SABR startup and seeking, Live, HDR and protected playback. Record first frame, selected codec, dropped frames and PSS under the same conditions. A positive capability probe cannot establish server availability, player acceptance or actual decoding.

### 0.1.8 release candidate

Version 0.1.8 (Android version code 108) includes the [codec cache](#fluxcodec-preference-and-decoder-discovery), settings persistence and branding cache changes. The [ARMv7 gold build of `c0e60d0`](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49040545698) passed APK validation in one segment. It still carries 0.1.7 (107), which is already published.

Build one gold ARMv7 APK from the merged 0.1.8 commit on main. Follow the [signing procedure](BUILD.md#release-signing-and-publication) at that same revision. Verify the package, ABI, version, pinned signer and SHA-256. Device checks remain open for updating over 0.1.7 with settings intact, switching codecs, returning from Home after a display change and playing video with FluxShield on and off.

### 0.1.9 release candidate

Source version 0.1.9 (Android code 109) follows the [0.1.8 candidate](#018-release-candidate). The [signed rule channel](adr/0004-fluxshield-signed-rule-channel.md) and packaged rules start at the same verified generation, 1797003079. The old production snapshot test returned 1 before the fix. The updated test rejects older and equal replacements. Both ARMv7 and ARM64 filter modules linked against NDK r28. This does not validate a full APK.

- Checks on the maintenance branch passed on 2026-12-13. `npm run check` ran 260 tests. Rust passed 59 tests in each of debug and release, formatting and release Clippy. The host network smoke test still reports the known [repeated hostname limitation](https://github.com/brave/adblock-rust/pull/780). Signing with a temporary test key reproduced the committed manifest and verified successfully. No production key was used.
- All eight patches applied sequentially with `git apply --cached` to the affected files from Cobalt `bfcce9d`. The host Java checks covered 24 session states and exercised the recovery method on simulated API levels 24–29 and 36. SDK 36 metadata lists `isSealed()` from API 26 and `isCommitted()` from 29. The Android 8 case failed with the previous API 28 guard. The two APK verifier tests, Node scope test, actionlint and ShellCheck passed. Full Cobalt compilation, Android integration and physical TV checks remain open.
- Host tests cover foreground deadlines, retry limits, stopping between downloads, disabling, stale work and [installer cleanup](adr/0007-native-services.md) decisions. The two updater classes compiled separately against Android SDK 36 with stand-ins for project dependencies. Exercise real callbacks, force-stop between staging and confirmation, and check recovery on Android 8, 9 and 10+. Protect pending confirmation and verify storage reclamation.
- CI tests exercise the generation check for initial, unchanged, newer, equal and older manifests. Verify [main protection](BUILD.md#ci-routing) in GitHub separately.
- On TV, keep FluxShield enabled and foregrounded through a 12-hour deadline. Verify one check, backoff after failure, suspension on Home, and recovery without accepting earlier generations. Compare a newer bundled generation against an older stored snapshot offline, then activate a newer signed channel update.
- For memory comparisons, run `tooling/measure-tv-baseline.sh` with `PSS_SAMPLES=10` or the PowerShell equivalent with `-PssSamples 10`. Use the same device, build type, video, login state, network and launch path with filtering off and on. Both scripts wait 30 seconds after launch or manual confirmation and space samples by two seconds. The highest sampled process PSS is a lower bound on peak usage. Mocked ADB checks validate reporting only. No TV savings have been measured.

### FluxUI panel and clock (2026-12-13)

The panel now shares the HUD safe insets (at least 4.5% on each axis) and keeps its original width. Switch handles use a fixed box and animate only the transform. The existing visibility handler stops the optional clock while hidden and refreshes it immediately on return, with one timeout aligned to the next minute. See [TV navigation](https://developer.android.com/training/tv/get-started/navigation), [animation guidance](https://web.dev/articles/animations-guide) and [document visibility](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event).

- The three new cases in `flux-ui-css.test.ts` and `flux-ui-idle-writes.test.ts` failed on `e6d2df5` and passed after the change. The clock test covers hidden settings changes, repeated resume, minute alignment and disposal.
- Chromium 156.0.8078.79 on Linux, Spanish, 1920 × 1080, animations enabled. Toggle the first FluxSkip switch's data-state four times at 260 ms intervals after the panel settles. The DevTools LayoutCount delta was 39 on the base and 4 with the new CSS in one run each. This isolates the animation from settings persistence.
- With reduced motion and default settings, traverse the menu and ten runtime categories with Down in English and Spanish at 720p, 1080p, 1440p and 2160p. All 560 focused rows fit the list without horizontal text overflow. Keep live row measurements for changing descriptions.
- Pending on Cobalt 27.lts.30 (`bfcce9d`) ARMv7 hardware: repeat with held D-pad, animations enabled and overscan, then return from Home after several minutes with the clock enabled. Host layout counts do not establish TV frame time.

### 0.1.10 release candidate

The [published ARMv7 gold APK](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.9) uses code 109. The version calculation in `tooling/build-cobalt.sh` gives 110 for 0.1.10, satisfying [Android version ordering](https://developer.android.com/studio/publish/versioning). On 2026-12-14, a host check of `FluxUpdateModule.checkForUpdate` with simulated stable ARMv7 release metadata offered 0.1.10 over 0.1.9 and skipped equal and older versions.

Host checks passed on the candidate branch. `npm run check` passed 273 tests and built the module bundle. `tooling/test-native-java-logic.py` passed, including 24 installer states, and both `tooling/test-verify-cobalt-apk.py` tests passed.

Build one `android-arm` gold `full-apk` from the merged revision. Follow [release verification](BUILD.md#release-signing-and-publication) and install over 0.1.9 without clearing data. Check the launcher artwork, settings after rapid changes and restart, focus during held D-pad navigation in FluxSkip, Back, playback and FluxShield with and without a session. APK verification, installation and TV performance remain pending.

### 0.1.10 device audits

On 2026-12-14 the [ARMv7 gold build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49267092614) from `acbb04a` passed [signing and publication](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49294056216). The [release](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.10) and update mirror both identified version 0.1.10. Signed APK SHA-256 `9d109f987c97bc1c05a5916629b422ec5027163a6b3a71c14b311824a10c9696`.

Owner-supplied ADB summaries and screenshots, recorded on 2026-12-14. CPU uses 100% per core. Process memory is in MiB. The samples used different content and hardware. No prior-version control, raw trace or long-term stability run was supplied.

| Output and workload | Video and audio reported | App CPU | Codec HAL CPU | PSS | RSS | Graphics |
|---|---|---:|---:|---:|---:|---:|
| Realtek 1080p, on demand | Hardware VP9 | 40.0% | 11.4% | 219.3 | 279.4 | 6.4 |
| Realtek 1080p, live music | Hardware VP9 Profile 2, AAC to float PCM | 75.0% | 13.8% | 204.9 | 236.0 | 5.2 |
| Amlogic S905X5M, Android 14, UHD 60 Hz output, 1080p UI | Hardware AV1, E-AC3 passthrough | 48.4% | 18.1% | 221.8 | 301.6 | 14.6 |

- No crashes or ANRs reported during these samples. Realtek live had another app resident, one surface change on open and three discarded frames during synchronization. Amlogic had one cold-start surface warning and two initial drops. Its reported 1,280 frames over roughly 21 seconds and mean decoder latency of 138.5 ms do not establish sustained frame presentation or remote latency. Check repeated surface changes, media buttons and resume before changing native receivers. The isolated certificate metadata warning did not establish a failed connection.
- The Amlogic report described a 1080p stream. A frame-size hint and decoder maximum alone cannot establish the selected format. Patch 0007 uses the [active physical mode](https://developer.android.com/reference/android/view/Display.Mode), independent of the UI. [Auto](#auto-quality-bounded-by-the-display-mode-patch-0007) leaves adaptive selection to the player at 2160 lines. No forced resolution, decoder or display changes.
- Screenshots show partial trailing rows and repeated inactive category guidance. They show the in-app emblem, not the launcher. Keep the rounded vector at 160 × 90 dp (320 × 180 px at xhdpi) pending actual launcher captures. See [Android TV banner guidance](https://developer.android.com/training/tv/get-started/create).

#### Changes after the release

- Show the inactive reminder on the master switch and retain the prerequisite in each category's spoken label. Tighten spacing without reducing font sizes. Fade only scrolling edges with more content. In desktop Chromium 156 at 1920 × 1080, Spanish, reduced motion, default settings, the count of fully visible rows on opening rose from 7 to 8 in the main menu and 5 to 7 in FluxSkip. English counts went from 8 to 8 and 6 to 8. Traversing ten pages both ways in both languages at 720p, 1080p and 2160p gave 720 focus checks without clipping or horizontal overflow. Verify [D-pad navigation](https://developer.android.com/training/tv/get-started/navigation) with normal motion on TV.
- With a segment lookup pending, 20 playback updates previously caused 20 settings reads in SmartSkip. Checking for segments first reduced this to zero in the host test. This does not explain the CPU difference between live and on-demand playback. The reported menu showed FluxSkip off.
- FluxVideo playback info now shows the last reported output line count and the active video's [intrinsic dimensions](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/videoWidth) when available. Compare them with current and optimal resolution, codec and dropped frames in the player panel on the same known UHD title at 30 and 120 seconds. Repeat in Auto and fixed 2160p, then return to Auto. Record available formats, buffer and throughput. Verify returning from 1080p to UHD clears the earlier limit. Avoid inferring decoder failure from a black screenshot alone.
- Repeat on each device with the same build type, content, output, network and account state. Separate live and on-demand trials. After warm-up, sample app and codec CPU, PSS, dropped frames and stalls for ten minutes in three runs per condition. Vary only one setting at a time. Test Home, Back, sustained arrows, last-row focus, settings retention and signed-in playback separately.
- Development lint uses [oxlint 1.98.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.98.0) from `0c45df6`. The lint command does not use the changed bare `--no-ignore` flag.
- `npm run check` passed 274 tests, type checking, lint, documentation checks and bundling (176,344 bytes, up 887 bytes). No post-release APK or device verification yet.

### 0.1.11 release candidate

The [published ARMv7 gold APK](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.10) uses code 110. The version calculation in `tooling/build-cobalt.sh` gives 111 for 0.1.11, satisfying [Android version ordering](https://developer.android.com/studio/publish/versioning). This candidate includes the settings navigation, playback size readout and `SmartSkip` fixes from [PR #182](https://github.com/ReinierTutoriales/VireoPlayTV/pull/182) and the full-bleed opaque Android TV launcher banner (`M0,0h320v180h-320Z` in `drawable/app_banner.xml` and patch `0002`) from [PR #183](https://github.com/ReinierTutoriales/VireoPlayTV/pull/183).

Host checks passed on the candidate branch: `npm run check` passed 274 tests, type checking, lint, documentation checks and deterministic bundling.

Build one `android-arm` gold `full-apk` from the merged revision. Follow [release verification](BUILD.md#release-signing-and-publication) and install over 0.1.10 without clearing data. Check the full-bleed launcher banner on the TV home screen (no grey margin), FluxUI row density and edge fades, FluxVideo output vs. video resolution readout, settings retention and playback. APK verification, installation and TV checks remain pending.

### 0.1.12 release candidate

The [published ARMv7 APK](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.11) uses code 111. The version calculation in `tooling/build-cobalt.sh` gives 112 for 0.1.12, satisfying [Android version ordering](https://developer.android.com/studio/publish/versioning). This candidate answers the 0.1.11 reports with the changes merged in [ReinierTutoriales/VireoPlayTV#185](https://github.com/ReinierTutoriales/VireoPlayTV/pull/185) and [ReinierTutoriales/VireoPlayTV#186](https://github.com/ReinierTutoriales/VireoPlayTV/pull/186):

- Hide Shorts also removes the side menu entry by its Shorts icon and the startup behaviour that reopened the app in Shorts. Rules generation `1797305912` is already on the signed rules channel, so 0.1.11 receives it without an update. See [Shorts after the 0.1.11 reports](#fluxguide-and-per-channel-actions).
- Closing the panel after a FluxShield change reloads the current page once, except on the watch page.
- A single D-pad press glides the panel list; a held key snaps. The engine never marks held keys, so a shared tracker now tells a held key from a fresh press for the panel, the skip prompt and Share. See [Repeated remote navigation](#repeated-remote-navigation-2026-12-14).

The dependency check found one compatible lock update: [psl 2.1.279](https://github.com/addr-rs/psl/commit/c2ad8514ab759f275670bee5715ca2f1f9cf0219) replaces 2.1.278 in the native domain resolver, with Rust 1.100.1. npm reported no outdated package after `npm ci`, and no automated update pull request was open. Cobalt 27.lts.30 remains the latest 27.lts tag.

The scheduled [dependency resolver run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49472494650) on `815952f` failed with "Not a stable version: @types/node". The workflow installs npm 12.2.3, which prints `npm view <name>@latest version --json` as a one-element array (`["26.6.12"]`); npm 10.9.9 printed the string. The step now accepts exactly one array element. Replaying the step's resolution with npm 12.2.3 found all six development dependencies stable and already at their latest versions. actionlint 1.7.12 passed on every workflow.

Host checks passed on the candidate branch: `npm run check` (type checking, lint, tests, documentation checks and bundling); `cargo fmt --check`, `cargo clippy --locked --release --all-targets -- -D warnings` and `cargo test --locked --release` (64 tests); and the x86_64 shared module check (22 exported C ABI functions).

Final review before the build (2026-12-15), on `dfc713c`: the TV client (`7.20261213.19.00`) stops key events only in `document` capture listeners, which run after the held-key tracker's `window` capture listeners, so the tracker sees every key-up. `node tooling/plan-validation.mjs --base 7ee5a71` classifies the batch as `native` and reports it ready to dispatch. No new defect was found.

Build one `android-arm` gold `full-apk` from the merged revision. Follow [release verification](BUILD.md#release-signing-and-publication) and install over 0.1.11 without clearing data. Check the side menu without Shorts while signed in, the reload after closing the panel, single and held D-pad movement in FluxUI, held Right and OK, settings retention and playback. APK verification, installation and TV checks remain pending.

**Gold build.** [cobalt-engine run 49510289704](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49510289704) built `android-arm` gold `full-apk` from `dfc713c` (Cobalt 27.lts.30 `bfcce9d`) in one segment. GN received version code 112 and name 0.1.12. `VireoFlux-TV-0.1.12-armeabi-v7a-gold.apk`: 84,031,890 bytes, SHA-256 `70b3b4817a01f5024f43b9bfeb4862442023554e7cfd5f2c8678472f88d17563`. `tooling/verify-cobalt-apk.py` passed the manifest digest, the native ABI armeabi-v7a, the content filter module and its manifest (`fbcc3472…`), and the build signature, whose certificate SHA-256 (`32a2fc74…`) matches the 0.1.11 build. Release signing, the final manifest, permissions and package identity are checked in `release-apk`. No patch or `upstream.lock` changed since 0.1.11. The artifact could not be downloaded in this session, so `aapt2` and `apksigner` were not run here.

### Player resize animation (2026-12-15)

- **Problem (device logs, two TVs).** Opening the description during playback and returning with Back animates the player between full screen and an inset of 1146×644 at (54, 219). The engine logs each animation frame as a new bounds request ([`filter_based_player_worker_handler.cc`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/shared/starboard/player/filter/filter_based_player_worker_handler.cc#L366)), and Cobalt `27.lts.30` applies each one as new layout params on the video `SurfaceView` ([`BaseCobaltActivity.setVideoSurfaceBounds`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/coat/BaseCobaltActivity.java#L275-L305)), which logs "Video surface changed; decoding may break" ([`VideoSurfaceView`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/media/VideoSurfaceView.java#L106-L109)). 0.1.12, same action, "Reduce motion" off against on:

  | TV | Reduce motion | "Set bounds to" | "Video surface changed" |
  |---|---|---|---|
  | Realtek, 1.9 GB | off | 41 (19 shrinking, 22 growing) | 40 |
  | Realtek, 1.9 GB | on | 2 | 2 |
  | onn 4K Pro, Amlogic S905X5M | off | 37 (16, 21) | 33 |
  | onn 4K Pro, Amlogic S905X5M | on | 2 | 2 |

  On the Amlogic TV each change also reconfigured the display window (33 `frameRateDisplay` calls, 14 of them turning the video layer on again), against 2 with the option on. The bounds skip steps on both TVs (for example 1900×1068 straight to 1353×761), so neither keeps up with the animation. These logs contain no dropped-frame lines; dropped frames during the transition are not measured.
- **Cause (static, TV client `kabuki.base_cr_ola`, 2026-12-15).** The client reads `window.environment.flags.supports_player_resize_animation` once at start, together with the `full-animation` quality level. Every player resize path checks that flag: the inline transform transition on `ytlr-player`, the `player-has-transition` class, the playback preview and the squeezeback panel timing. Without it the client completes the move at once. The live document served to a Cobalt user agent sent the flag as `true` on 2026-12-15 (6 of 6 loads); a capture earlier the same day omitted it.
- **Change.** `core/runtime/client-environment.ts` sets that one flag to `false` when the document assigns `window.environment`. It runs only at document start, before the client reads it, changes no other field and removes its hook after the first assignment. The "Reduce motion" option is unchanged and still stops all client animations.
- **Checks.** `tests/unit/client-environment.test.ts` (flag turned off, other fields kept, hook removed, other shapes untouched, no effect when already set). In Chromium with a Cobalt user agent, the live document read the flag as `true` without the bundle and `false` with it at document start, with no page errors. Video playback cannot run there, so the resize itself is not exercised.
- **Device gate.** With "Reduce motion" off, play a video, open the description and return with Back on both TVs. Expect 2 "Set bounds to" lines instead of 37 to 41, and check that the description panel still opens and closes normally.
- **First device result (failed).** [cobalt-engine run 49640307795](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49640307795) built `003cefe` (gold `full-apk`, bundle sha256 `2e8f8376…`, the same as the local build). Installed on the Realtek TV with "Reduce motion" off, the same transition still gave 37 "Set bounds to" lines (15 shrinking, 22 growing). No crash was logged; PSS went from 272,716 KB at the start of a video to 242,200 KB ten minutes later. The client reads the flag only during start-up, in both copies of the start-up code, and its later configuration refresh does not set it. The likely cause (**hypothesis**) is timing: patch 0004 verifies the bundle on a background thread and registers it for document start only then, so a document that began earlier gets the load-time injection, after the flag was read. On the live page, evaluating the bundle after load left the flag `true`.
- **Second change.** `stopPlayerResizeTransition` adds one adopted stylesheet when the runtime starts: `ytlr-player,ytlr-player>div{transition:none!important}`. It overrides the inline transition the client puts on the player host and the `player-has-transition` rule on its first child, and it applies whenever the bundle arrives. It is the part of "Reduce motion" that touches the player, which gave one resize per direction on both TVs, with the description opening and closing normally. The flag hook stays for documents where the bundle does run at document start. On the live page with the bundle evaluated after load, the existing `ytlr-player` went from `transition: all 0.3s` to `none 0s`, and its first child to `none`, with no page errors. Regression test: `stopPlayerResizeTransition` in `tests/unit/client-environment.test.ts`.
- **Removal.** Remove both if Cobalt stops resizing the video surface on every bounds change; remove the flag hook if the client drops the flag.

### ADB diagnostics (2026-12-15)

- **Why.** The first resize test build could not show whether the bundle arrived at document start or late, so a failed device result left the cause as a hypothesis. Module errors were also dropped: `onDiagnosticError` was not wired in the TV document.
- **Native (patch 0004).** `CobaltActivity` writes lines under the `VireoFlux` logcat tag: bundle verified or unavailable with its load time, document-start registration result, and load-time fallback injection. The bridge method `logDiagnostic` accepts one line of at most 300 characters from the authorized TV document, replaces control characters, and the process writes at most 2,000 lines.
- **Page (`core/runtime/diagnostics.ts`).** Through `logDiagnostic`, each document writes at most 200 redacted lines: `runtime.start` (injection `document-start` or `late`, the resize flag the server sent and its current value, whether the player stylesheet applied), `runtime.ready` (version, ABI, "Reduce motion"), `playback.session` (computed transition of the player host and its first child), `display.frame-rate` and `display.frame-rate-restore` results, `module.error` and `runtime.stop`. Lines carry no URLs, video ids or account data.
- **Capture.** `tooling/collect-tv-diagnostics.sh <label>` notes the TV clock, waits while the tester does one action, then writes one report: counts of "Set bounds to", "Video surface changed" and VireoPlayTV lines, the VireoPlayTV lines, the crash buffer and memory. It clears no buffer (audit H10), needs `ADB_DEVICE`, and redacts with the same rules as `measure-tv-baseline.sh` ([audit F05](#audit-of-the-pr-192-follow-up-2026-12-16)).
- **Checks.** `npm run check`: 33 files, 288 tests passed (`tests/unit/diagnostics.test.ts`: format, redaction, line breaks, length and line budget, missing or failing bridge; `tests/unit/client-environment.test.ts`: the flag the server sent is reported). All eight engine patches apply in order with `git apply` on the pinned sources used for earlier patch checks. The Java is not compiled here; the next engine build compiles it. On the live TV document in Chromium with a stub bridge, the bundle at document start logged `injection=document-start resizeFlagFromServer=true resizeFlagNow=false playerCss=applied`, and evaluated late it logged `injection=late resizeFlagFromServer=not-hooked resizeFlagNow=true playerCss=applied`, with no page errors. The script was run against a stub `adb` only.
- **Device gate.** On the next test build, `adb logcat -s VireoFlux` must show the native bundle lines and the page `runtime.start` line.
- **Device result (passed, 2026-12-15).** [cobalt-engine run 49671140699](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49671140699) built `37fa660` (gold `full-apk`, `android-arm`). Realtek TV, 1.9 GB, "Reduce motion" off, 13.8 minutes of use (playback, description and side panels, settings, Home and return, two force stops from TV Settings):
  - Every process start logged `bundle verified` (16–24 ms), `document-start registered=true` and `runtime.start injection=document-start resizeFlagFromServer=true resizeFlagNow=false playerCss=applied`; every one of 23 playback sessions logged `playerTransition=0s playerChildTransition=0s`. No `module.error` line.
  - 57 "Set bounds to" lines in the whole capture, one per player size change: no bursts. The [player resize animation](#player-resize-animation-2026-12-15) gate passes on this TV.
  - Crash buffer empty. The two restarts were `Force stopping … from pid 1902` (`com.android.tv.settings`), by the tester; the GPU "context lost" lines follow those stops.
  - PSS 152–409 MB (`dumpsys meminfo`, 23 samples); Native Heap 12.6–26.3 MB with no upward trend. System `MemAvailable` fell to 196 MB during 2160p60 playback.
  - `dumpsys media.metrics`, 24 codec sessions: the first video (VP9 secure, 2160p) rendered 813 frames in 32 s with a judder count of 642; every other session had a judder count of 11 or less. 813 frames in 32 s is about 25 fps on a 60 Hz output, and FluxDisplay frame-rate matching is off by default, so no `display.frame-rate` line was logged. This is the likely cause, not yet confirmed by a run with matching on. 2160p60 sessions dropped 3–10 frames each (freeze counts 3–6); one burst of 16 dropped frames at 20:27:36.
  - Every stream reported SDR color transfer (`color-transfer=3`), including titles labelled HDR. `dumpsys display` on this box: Samsung 2013 panel, `mSupportedHdrTypes=[]`, so SDR is the expected output, not a defect.
- **Amlogic TV (passed, 2026-12-15).** Same APK on the onn 4K Pro, "Reduce motion" off, Big Buck Bunny 60 fps, description and Back: 2 "Set bounds to" lines and 2 "Video surface changed" lines, against 37 and 33 before. Its Samsung 2016 panel reports HDR10 and HLG (`supportedHdrTypes=[2, 3]`, 1000 nits) at 3840×2160 60 Hz; HDR playback was not tested.
- **Frame-rate matching run (Realtek TV, 2026-12-15).** FluxDisplay with "Adjust frame rate" on and "Seamless only" off, 25 fps music video (4:38): the page logged `display.frame-rate fps=25 result=true` and the decoder ran at 25, but the display stayed in mode 1 (1920×1080, 60 Hz). Every mode of both panels has `alternativeRefreshRates=[]`, so no switch is seamless, and videos under 10 minutes request seamless switches only (`LONG_FORM_SECONDS`, by design, following Android's frame rate guidance). Short 25 fps videos therefore keep the 25-on-60 cadence on these TVs. The `result=true` line means Android accepted the hint, not that the mode changed. The codec session had not ended, so its judder count is not in this capture.
- **Test ledger.** Every run, build and figure of this work: [2026-12-15 device tests](evidence/2026-12-15-device-tests.md).
- **Diagnostics follow-up.** Run 8 showed that `result=true` read as a mode change. The page now logs the native answer as is (`accepted`, `accepted-matching-mode`, `rejected`, `timeout`, `not-sent`) with `seamlessOnly`; `runtime.ready` adds the output lines, the TV "match content frame rate" setting from patch 0007, the frame-rate options and the quality preference; `playback.quality` logs the range sent to the player. Checks: `npm run check`, 33 files, 289 tests passed (`tests/regression/native-services.test.ts` covers the setting read). Bundle only; it rides on the next engine build.
- **Frame-rate fixes S1 and S3 (2026-12-16, not yet on a device).**
  - S1, patch 0009: Cobalt's `VideoFrameReleaseTimeHelper` read the refresh rate once, when the decoder started, and snapped every release time to that vsync grid. In run P1 (Realtek TV, 24 fps film) the decoder started 57 ms before the 24 Hz request; after the switch `media.metrics` counted 269 of 564 frames dropped. With the stale 16.7 ms grid and a 13.3 ms lead (80 % of 16.7 ms instead of 33.3 ms), release times land between the real 41.7 ms vsyncs, so two frames can reach the same vsync and one is discarded. A timing model of that path (24 fps frames, 24 Hz vsync, presentation at the first vsync after release) gives up to 50 % collisions with the stale grid depending on phase and none with the corrected grid; run P1 measured 48 %. This supports the cause; the fixed build has to prove it. The patch registers a `DisplayUtil.Listener` while the helper is enabled and recomputes the vsync period (and the 80 % release offset) from `Display.getRefreshRate()` on each display change, as Jetpack Media3 `VideoFrameReleaseHelper` does ([androidx/media `8c6678b`](https://github.com/androidx/media/blob/8c6678b657ede1e7883fc164ef73ed483c7796c3/libraries/exoplayer/src/main/java/androidx/media3/exoplayer/video/VideoFrameReleaseHelper.java)). Base file identical to upstream [`bfcce9d`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/media/VideoFrameReleaseTimeHelper.java) (byte compare). Removal: upstream helper follows display refresh changes.
  - S3, bundle: "Seamless only" off now applies to every video length (`LONG_FORM_SECONDS` removed). Run P3 (25 fps, 4:38) kept 60 Hz and juddered on 2,440 of 2,980 frames because short videos were forced to seamless-only, and neither panel has a seamless alternative. Android's guide leaves non-seamless switches to the user's choice. Off by default: FluxDisplay and "Adjust frame rate" stay off until the viewer turns them on.
  - Review of all runs for other faults (2026-12-16):
    - Patch 0009 only gets display events between `onStart` and `onStop` (`DisplayUtil.addDisplayListener`/`removeDisplayListener` in `CobaltActivity`); `enable()` re-reads the rate for every new decoder, so a mode changed while stopped is picked up at the next video. No other upstream reader of the refresh rate exists in `cobalt/android` or `starboard/android/shared` at `bfcce9d`.
    - Run 6, 2160p decodes on the 1080p TV in 13 of 34 starts: the owner chose 2160p by hand in the player during that run (confirmed 2026-12-16). After leaving and opening the app again, Automatic, bounded to the 1080p output, applied again. Not a defect; no change.
    - With S3, short videos also blank the screen while the TV switches. "Pause while switching" (`switchHoldMs`) is 0 by default, so the first seconds play during the blank; measure the switch time in P1/P3 before choosing a default.
    - Run 14: holding Right inside the FluxVideo quality row repeats the step (Automatic → 1440p on a 1080p TV). Expected for a held key; fixed choices above the output mode are allowed by design.
  - Checks: all 9 patches applied with `git apply --index` on the pinned tree; the patched Java compiled with `javac -Xlint:all` against API stubs; `python3 tooling/test-native-java-logic.py` and `tooling/test-check-upstream-fixes.py` passed; `npm run check`, 33 files, 289 tests passed (`tests/regression/frame-rate-strategy.test.ts` first case fails on the previous code). Device acceptance pending: P1 and P3 again on the Realtek TV with "Adjust frame rate" on.

### Technical audit follow-up (2026-12-16)

An external read-only audit of `main` `b9730bd` reported eleven findings (H01–H11). Each was checked against the code before any change.

| Finding | Verdict | Change in this batch | Check |
|---|---|---|---|
| H01 `main` has no effective protection | Confirmed: `rules/branches/main` returns `[]`, `protected: false` (2026-12-16). | None: repository settings are the owner's. | Closed 2026-12-16: see [repository rules](#repository-rules-2026-12-16). |
| H02 patch 0009 not proven on the Realtek TV | Agreed. | None. | P1/P3 on TV A with [cobalt-engine run 49704822726](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49704822726) (build 90, `b9730bd`, success). |
| H03 a change of "Seamless only" kept the active request; a change during the capability read sent the old type | Confirmed. | FluxDisplay sends the active request again when the switch type changes, and reads the type after the capability wait. | `tests/regression/frame-rate-strategy.test.ts`: two new cases, both fail on the previous code. |
| H04 one failed frame-rate measurement ended the video's measurement | Confirmed: the session was marked before a value existed. | One more try per video, on its next `loadedmetadata` or `playing` event, when the stats had no value or the 16 frame callbacks ended without one. | `tests/unit/media-session-binding.test.ts` "measures the frame rate once more…", fails on the previous code; also checks that there is no third try. |
| H05 aborting a community request in the page does not cancel the Java task | Confirmed; bounded by 8 admitted requests, 2 workers and the connect/read timeouts. No device symptom. | Patch 0006: each admitted request is kept by token; the new bridge method `cancelCommunityData` skips a queued request or closes the socket of a running one, and a cancelled request delivers nothing. The page calls it on caller abort, timeout and document teardown. The update check keeps a non-cancellable overload. | `tooling/test-native-java-logic.py` "community request cancellation" (code copied from the patch: running and queued cancel, unknown token, duplicate token, all slots freed, no delivery; cannot run on the previous patch); `tests/regression/native-services.test.ts` checks the page side. |
| H06 the settings backup copy ignores a refused write | Code path confirmed, impact not: `storeSettingsSnapshot` refuses only an unauthorized caller, a copy over the size limit or invalid JSON, which a retry of the same text would refuse again. | None in this batch; changed in the [PR 192 follow-up](#audit-of-the-pr-192-follow-up-2026-12-16). | — |
| H07 publishing deleted the reviewed draft and recreated it; a resumed run compared size and notes, not the stored bytes | Confirmed. | `release-apk` promotes the draft in place (`gh release edit --draft=false --latest`) after checking its target, asset size and GitHub's asset `digest`; a published release is accepted only with the same digest; the tag must resolve to the verified commit before the mirror. | `actionlint` passed. The digest field was checked on v0.1.12 (`sha256:443039f5…`, tag at `dfc713c`). Not run end to end: it needs the next release. |
| H08 the dependency resolver linked the content filter for ARM64 only | Confirmed; the published APK is ARMv7. | The resolver links both ABIs, as CI does. | `actionlint` passed. |
| H09 `supportsSeamlessFrameRate` has no reader | Confirmed; `alternativeRefreshRates` is what decides a seamless switch. | Removed from patch 0004, from the context of patch 0007, from `NativeCapabilities` and from the fixtures. `supportedRefreshRates` stays. | `npm run check`; patch series applied. |
| H10 the diagnostics collector cleared logcat | Confirmed. | It now reads the TV clock and captures with `logcat -d -t <time>`, without clearing any buffer; the header says what the saved log holds. | `bash -n` passed; `shellcheck` is not installed here; not yet run against a TV. |
| H11 work records out of date | Confirmed. | [PENDING-WORK.md](PENDING-WORK.md) rows for 0.1.12, the frame-rate fixes and Cobalt updated. | `npm run verify:docs` |

Dependency locks (section 09 of the audit): `vite` 8.4.2 → 8.4.4 with its `rolldown` 1.5.0 and `@oxc-project/types` 0.162.0, `magic-string` 1.4.5 → 1.5.0 (test tooling only; the bundle is built with esbuild), and `rustc-hash` 2.1.4 → 2.1.5 in the content filter (`npm view`, crates.io `max_stable_version`, 2026-12-16).

Checks run: `npm run check` (33 files, 292 tests), `cargo test --locked --release` (64 passed) and `cargo clippy --all-targets -D warnings` in `engine/content-filter`, `actionlint` on both workflows. Patches 0004, 0006, 0007 and 0008 changed (0008 only in hunk positions and blob ids): all nine applied in order with `git apply --index` on the pinned tree. `rustc-hash` and these patches are engine inputs: one engine build after the device gates of patch 0009, not a build per change.

### Audit of the PR 192 follow-up (2026-12-16)

A second read-only audit of `main` `8df4b52` (after PR 192) reported F01–F05 and partial status for H03, H04, H05, H06 and H07. Each was checked against the code; all were confirmed. F01, F02 and the H04 gap were incomplete fixes in PR 192; F03 came from regenerating the lock with npm 10 instead of the pinned npm 12.2.3.

| Finding | Verdict | Change | Check (fails on `8df4b52`, passes now) |
|---|---|---|---|
| F01 (H07) `release-apk` checked the tag after publishing; a retry over a published release no longer checked the digest line in the notes | Confirmed. | The tag is checked before any draft or publish; a published release is accepted only when its asset digest matches and its notes carry `<sha256>  <apk>`, the line FluxUpdate reads. | New `tooling/test-release-promotion.py` runs the workflow step with a stand-in `gh`: 7 scenarios (tag at another commit, draft promotion, draft with another digest, published retry, notes without the digest line, new draft, tag created at another commit); 5 fail on the previous step. Wired into CI and `plan-validation`. |
| F02 (H03) a change of "Seamless only" while the first request waited for native kept the old type | Confirmed. | FluxDisplay sends the last request again whenever the type changes in the same session, whether or not native has answered. | `tests/regression/frame-rate-strategy.test.ts` "switch type changed while native has not answered yet": 3 cases (late answer, two changes answered out of order, ended session); the first two fail on the previous code. |
| F03 the lock lost 18 `libc` selectors | Confirmed: regenerated with npm 10.9.9. | Regenerated from the previous lock with npm 12.2.3 and Node 26.15.0: the same five version changes, all `libc` fields kept. | `npm ci` leaves the lock unchanged. |
| F04 (H05) a cancelled queued request kept its slot until a worker reached it; the result was checked only before posting to the UI thread | Confirmed. | Patch 0006: a request moves from queued to running or cancelled once (`AtomicInteger`); cancelling a queued one removes it from the executor and frees its token and slot at once; the UI thread checks the cancel again before delivery. | `tooling/test-native-java-logic.py` "community request cancellation" (code copied from the patch): a cancelled queued request frees its slot while both workers are busy, a running one keeps it until its socket closes, a cancel before the UI post delivers nothing. Fails on the previous patch. |
| H04 after 16 frame callbacks without a value, the retry waited for an event that a playing video may not send | Confirmed. | The second try starts at once in that case; the next-event retry stays for stats with no value on a TV without frame callbacks. | `tests/unit/media-session-binding.test.ts` "measures again at once when the frame callbacks ran out…", fails on the previous code. |
| F05 (H10) the collector's full log of every process was presented as ready to share; `Bearer <token>`, quoted JSON tokens and Basic credentials were not redacted (`\s` inside `[...]` is a literal `s`); a fixed TV address was the default | Confirmed. | One rule file, `tooling/adb-log-redact.sed`, for both ADB scripts; both need `ADB_DEVICE`; saved files are owner-only (`umask 077`) and the full log is labelled private. Two `shellcheck` SC2337 warnings in the same scripts fixed. | New `tooling/test-adb-log-redaction.sh` (12 cases; 7 fail with the previous rules). Collector run against a stub `adb`: token redacted, files `0600`. `shellcheck` 0.12.0 passes on every script. |
| H06 a refused or failed backup copy was dropped | Confirmed. | The copy stays pending, without a timer, and is written at the next change or when the page is hidden or unloaded. | `tests/regression/native-services.test.ts` "keeps a refused native copy pending…", fails on the previous code. |

Still open: H01 (owner settings; closed later the same day, see [repository rules](#repository-rules-2026-12-16)), H02 and the frame-rate gates (P1/P3 on TV A; do not uninstall the public APK to install a build signed with another key), H08 (one run of the dependency resolver workflow), and the end-to-end release flow (next release).

Checks run (Node 26.15.0, npm 12.2.3): `npm ci`; `npm run check` (33 files, 297 tests); `python3` `test-verify-cobalt-apk.py`, `test-native-java-logic.py`, `test-codec-preference.py`, `test-check-upstream-fixes.py`, `test-release-promotion.py`; `bash tooling/test-adb-log-redaction.sh`; `bash tooling/test-cobalt-node-scope.sh`; `actionlint`; `bash -n` and `shellcheck` on `tooling/*.sh`. Patches 0006, 0007 and 0008 changed (0007 and 0008 only in blob ids): all nine applied in order with `git apply --index` on the pinned tree. Not run: an engine build, a TV.

### Audit of PR 193 (2026-12-16)

A read-only audit of PR 193 at `8335546` kept its fixes and reported three gaps. Each was reproduced before the change: the tag lookup in `release-apk` read every failure as "no tag", `notes_match` searched a substring while FluxUpdate reads one whole line and takes the first match, and the worker of patch 0006 freed the token before the UI thread ran the result. The previous cancellation test passed only because it cancelled through a test-only map instead of `cancelCommunityRequest`.

| Finding | Change | Check (fails on `8335546`, passes now) |
|---|---|---|
| A193-01 a failed tag lookup (503, 401, network) was read as an absent tag, so the step drafted, promoted or created a release; the tag was confirmed only after publishing | Only a 404 means "no tag"; any other failure stops the step before any change. An annotated tag is read through its tag object. Before a draft is promoted or a release created, the tag is created at the verified commit when missing and read again; the release is created with `--verify-tag`. A tag moved by someone else after that read is caught but not undone: a tag ruleset for `v*` closes that window (owner setting). | `tooling/test-release-promotion.py`, rewritten with a stand-in `gh` that keeps tag, release and asset state: 3 lookup failures × 3 modes end with no change on GitHub and no mirror; the tag is pinned before the draft is made public; a tag created at another commit during the pin publishes nothing. |
| A193-02 notes accepted by the step could be unreadable or wrong for FluxUpdate; the mirror copied the public answer unchecked | The public release the mirror copies is checked first: tag, stable flags, exactly one APK asset with the verified size, download URL and digest, and exactly one notes line `<sha256>  <apk>` as FluxUpdate reads it (whole line, case-insensitive) carrying the verified digest. The mirror keeps the real `draft` and `prerelease` values. | Same harness: a file name with a suffix, a wrong digest before the right one, the digest twice, a wrong digest only, notes changed after promotion, another size, another URL and no APK all leave the mirror untouched. New `tests/regression/release-mirror-contract.test.ts` runs the step and reads both mirrors it writes (promoted draft, new release) with `FluxUpdateModule`: `update_available` with the verified file and digest. |
| A193-03 a cancel after the worker ended but before the UI thread ran the result found no request | Patch 0006: a request keeps its token and slot until the UI thread delivers or drops its result (states queued, running, posted, done, cancelled). A cancel of a queued or posted request frees the slot at once; the slot is freed once, by whichever path removes the token. The UI queue holds at most the 8 admitted requests. | `tooling/test-native-java-logic.py` uses only the patch's own `CommunityTask`, `releaseCommunityRequest`, `startCommunityRequest` and `cancelCommunityRequest`, with stand-ins for `runOnUiThread` and `deliverCommunityResult`: with the UI thread held after all workers end, the posted results keep their slots, a cancel by token finds one, frees its slot and drops it; then every slot is freed once. On the previous patch it fails at "a result waiting for the UI thread keeps its slot". |

Also: the diagnostics report no longer prints the TV address (F05 limit noted by the audit; the report still holds the crash buffer of every process). `release-apk.yml` now also runs the TypeScript tests in CI (`tests/unit/ci-routing.test.ts`). The PR description footer added by the publishing tool is not part of the repository; it is removed in the PR text.

Checks run (Node 26.15.0, npm 12.2.3): `npm ci` (lock unchanged); `npm run check` (34 files, 299 tests; bundle unchanged, sha256 `665d8294…`); `python3` `test-verify-cobalt-apk.py`, `test-native-java-logic.py`, `test-codec-preference.py`, `test-check-upstream-fixes.py`, `test-release-promotion.py`; `bash tooling/test-adb-log-redaction.sh`; `bash tooling/test-cobalt-node-scope.sh`; `actionlint`; `bash -n` and `shellcheck` 0.12.0 on `tooling/*.sh`. Patches 0006, 0007 and 0008 changed (0007 and 0008 only in hunk positions and blob ids): all nine applied in order with `git apply --index` on the pinned tree. Not run: an engine build, a TV, a real release.

### Repository rules (2026-12-16)

The owner applied two rulesets in Settings → Rules. Checked through the GitHub API after saving:

- `rules/branches/main`: `deletion`, `non_fast_forward`, `pull_request` (0 approvals), `required_status_checks` with `ci-gate` bound to GitHub Actions (`integration_id` 15368) and `strict_required_status_checks_policy: true`; `branches/main` reports `protected: true`. The first save had an empty check list; it was corrected and checked again.
- Ruleset "Protect release tags": target `refs/tags/v*`, rules `deletion`, `non_fast_forward`, `update`, no creation rule (the release workflow creates the tag of a new version), no bypass actors.

This closes audit H01 and the window, noted in A193-01, in which a tag could move between the release check and publication. `main` at `079733d` has the same tree as the validated `acad448`; CI on `main` passed and the Dependabot runs of the same day opened no update.

### 0.1.13 release candidate

The [published ARMv7 APK](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.12) uses code 112. The version calculation in `tooling/build-cobalt.sh` gives 113 for 0.1.13, satisfying [Android version ordering](https://developer.android.com/studio/publish/versioning). The candidate holds everything merged after 0.1.12 (`dfc713c`):

- Player resize animation removed, also when the bundle arrives late ([ReinierTutoriales/VireoPlayTV#188](https://github.com/ReinierTutoriales/VireoPlayTV/pull/188), [ReinierTutoriales/VireoPlayTV#189](https://github.com/ReinierTutoriales/VireoPlayTV/pull/189)); passed on both TVs ([ledger](evidence/2026-12-15-device-tests.md)).
- ADB diagnostics under the `VireoFlux` tag ([ReinierTutoriales/VireoPlayTV#190](https://github.com/ReinierTutoriales/VireoPlayTV/pull/190)).
- Frame pacing after a refresh switch (patch 0009, S1) and the short-video frame-rate rule (S3) ([ReinierTutoriales/VireoPlayTV#191](https://github.com/ReinierTutoriales/VireoPlayTV/pull/191)), compiled in build 90 but not yet run on a TV.
- The fixes of the two technical audits and native cancellation of community requests ([ReinierTutoriales/VireoPlayTV#192](https://github.com/ReinierTutoriales/VireoPlayTV/pull/192), [ReinierTutoriales/VireoPlayTV#193](https://github.com/ReinierTutoriales/VireoPlayTV/pull/193)), and the release workflow checks of [PR 193](#audit-of-pr-193-2026-12-16).

The owner decided on 2026-12-16 that the recorded device evidence is sufficient and that no further physical test is a precondition for this release. Patch 0009 changes frame release timing after a refresh switch; the [device ledger](evidence/2026-12-15-device-tests.md) measurements (269 of 564 frames dropped after the 24 Hz switch, 25 fps content kept at 60 Hz) are its reference, not results of the new APK.

Dependency check (2026-12-16): one compatible lock update, `psl` 2.1.279 → 2.1.280 in the native domain resolver (Rust 1.100.1, `cargo update --dry-run`). npm reported no outdated package. The [upstream freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49706210691) of the same day found Cobalt 27.lts.30, Rust, SDK 36, Node.js 26.15.0, npm 12.2.3, every direct npm and Cargo dependency and every pinned Action current; Build Tools 37.0.0 and NDK 30 stay coupled to the next Cobalt update: NDK, Build Tools, SDK platform, clang, GN, Ninja and JDK come from the CIPD pins of the Cobalt 27.lts.30 `DEPS` that `gclient sync` fetches, so replacing one alone would build Chromium 138 with a toolchain upstream does not test. `depot_tools` `main` is at `be8aec3`; the pin `4a978d8` is the revision the upstream Cobalt CI uses ([ADR 0002](adr/0002-cobalt-androidtv-integration-and-security.md)) and moves with the next Cobalt update. A transitive `npm update --package-lock-only` changed nothing (18 `libc` selectors kept). Dependabot opened no update.

Host checks on the candidate branch: `npm ci`; `npm run check`; `cargo fmt --check`, `cargo clippy --locked --release --all-targets -- -D warnings` and `cargo test --locked --release` (64 tests). The shared module ABI check runs in the CI `content-filter-native` job.

Build one `android-arm` gold `full-apk` from the merged revision and dispatch `release-apk` with `publish: false`. Inspect the signed APK (package, versionName 0.1.13, versionCode 113, ABI, release certificate, digest), then publish with the owner's approval and confirm that the public asset and the mirror match.

### Re-audit of the 0.1.13 candidate (2026-12-16)

A read-only re-audit of `main` `7b22654` (PR 195) found no defect that needs another build and confirmed the PR 192/193 fixes, the repository rules and the signed rules channel (generation `1797305912`, grammar 3, 6,842 bytes). Its three remaining points:

| Point | Verdict | Change |
|---|---|---|
| P1 the APK checks did not read the application ID, versionName and versionCode from the binary manifest; the tag version comes from the file name | Confirmed: a coverage gap, no defect seen in 0.1.13. | `verify-cobalt-apk.py --aapt2` runs `aapt2 dump badging` and requires `com.reiniertutoriales.vireofluxtv`, the file name version, versionCode = major × 10000 + minor × 100 + patch, only the build ABI, a TV (leanback) launcher and no debuggable flag. `release-apk` passes the `aapt2` of the pinned build-tools 36.0.0 to both verifications. Checked with the official stable `aapt2` 9.5.3 (`dl.google.com` Maven, SHA-1 verified) on the published 0.1.12 APK (`443039f5…`): accepted as 0.1.12 / 112, rejected as 0.1.13 and as arm64-v8a; `tooling/test-verify-cobalt-apk.py` covers nine cases with the same output lines. The owner cancelled build 91 so that the 0.1.13 build and its signing run include this check. |
| P2 H08: the resolver YAML is fixed but no full run on the current commit | Agreed. | None in code. One `resolve-dependencies` run (read-only, separate from the APK). |
| P3 PENDING-WORK held two incompatible instructions for P1/P3 and a historical rules generation | Confirmed. | One instruction per row, the owner's decision on physical tests recorded at the top of the open gates, and the active rules generation only. |

The owner cancelled [build 91](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49792263551) and asked for every change to be merged before one final gold build of 0.1.13.

### 0.1.13 release (2026-12-16)

[Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.13) from `main` `c6d3e55` (PR 196): one ARMv7 gold [build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49802268516), then `release-apk` as a draft and, with the owner's approval, [published](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49888584130). Asset `VireoFlux-TV-0.1.13-armeabi-v7a-gold.apk`, 84,099,122 bytes, SHA-256 `f37d683b01b1ef2b904a564a1b776eedbdd339652c49e6ab021cf87f28b29834`. The tag points to `c6d3e55`; `latest-release.json` in the mirror matches the asset and the hash line; the signing certificate matches `engine/cobalt/release-certificate.sha256`. `aapt2` 9.5.3 on the downloaded asset: `com.reiniertutoriales.vireofluxtv`, 0.1.13 / 113, `armeabi-v7a` only, leanback launcher, not debuggable.

### 0.1.13 owner device audit (2026-12-16)

The owner installed the published 0.1.13 on TV B (`192.168.1.209`, 3840×2160 60 Hz) and used the remote for about nine minutes: entering and leaving videos, changing the frame-rate setting, and playing 1080p, 1440p, 2160p and HDR videos. Logcat, `meminfo`, `dumpsys media.metrics` and display state were captured; the logs stay with the owner and the figures were counted from them ([ledger](evidence/2026-12-15-device-tests.md#0113-owner-audit-2026-12-16)).

Results:

- No crash, ANR or low-memory kill (0 `FATAL EXCEPTION`, 0 `ANR in`). Native heap stayed between 21 and 30 MB; total PSS rose to 508 MB and returned to 441 MB. Thermal status 0, SoC 40–49 °C.
- The signed bundle was verified in 9 ms and injected at document start; `runtime.ready` reported version 0.1.13 and `armeabi-v7a`.
- All eight playback sessions logged `playerTransition=0s`: the resize animation fix holds in the release build.
- 60 fps content (VP9 1080p, 1440p and 2160p, AV1 2160p HDR) dropped at most 0.4 % of frames with 0 % judder.
- 25 fps AV1 2160p showed 70–88 % judder. In the first sample frame-rate matching was off. In the last two the owner had enabled matching with "Seamless only"; the app requested 25 fps and the system accepted, but the panel offers no seamless 25 Hz alternative, so the mode stayed at 60 Hz. This is the documented behavior of that setting, not a defect. With "Seamless only" off the request switches the refresh rate.
- Warnings are engine or device messages without user-visible effect: `VideoFrameTracker capacity exceeded`, `Video surface changed`, `Context lost` at exit, missing passthrough DRM factories and unsupported Dolby Vision (the panel offers HDR10 and HLG).

No refresh switch happened in this capture, so the frame release fix of patch 0009 after a switch is still not exercised on a TV. Per the owner's decision of 2026-12-16 this is a deferred follow-up, not a gate.

### Seamless-only notice (2026-12-16)

The owner audit above showed a silent gap: with "Seamless switches only" on, Android accepted the 25 fps hint but kept 60 Hz, and the viewer saw judder with no explanation. The app already told the viewer when the TV setting blocks a switch, not when the seamless-only choice does.

Change:

- Patch 0004 (`applySurfaceFrameRate`): a seamless-only hint on API 31+ checks the current [`Display.Mode`](https://developer.android.com/reference/android/view/Display.Mode#getAlternativeRefreshRates()) rate and its alternative refresh rates, the modes Android can switch to without blanking. When none is a whole multiple of the content rate (1 % tolerance), the answer is `accepted-not-seamless`; the hint is still applied with [`CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS`](https://developer.android.com/reference/android/view/Surface#CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS), so nothing changes on the display.
- The page maps that answer to `not-seamless`; `FluxDisplayModule` shows one notice per enable: the TV cannot switch to the rate without a brief blank, and turning off "Seamless switches only" allows it.
- Requests with switches allowed, the `accepted-matching-mode` answer and the hold before a switch are unchanged.

Checks, each failing on the previous code first:

- `tests/regression/frame-rate-strategy.test.ts`: a `not-seamless` answer notifies once across two videos; a fitting seamless request stays quiet.
- `tests/unit/media-session-binding.test.ts`: the native answer `accepted-not-seamless` resolves to `not-seamless`.
- `tooling/test-native-java-logic.py`: `fitsSeamlessly` from the patch with the TV B case (60 Hz, no alternatives, 25 and 23.976 fps rejected), exact and multiple rates, a 50 Hz or 24 Hz alternative accepted, unrelated alternatives rejected. The previous patch fails with `method fitsSeamlessly not found`.
- All nine patches apply in order on `596654e` with `git apply --index`; hunk headers of 0006–0008 and the `CobaltActivity.java` blob ids of 0004–0008 were refreshed.

The notice needs a new engine build; it is not in 0.1.13. Device check deferred (owner decision of 2026-12-16): with the setting on, a 25 fps video on TV B should show the notice once.

### Action message placement (2026-12-16)

The owner reported that action messages, such as the result of an update check, appeared small in the bottom-left corner and were hard to see. Rendering the panel stylesheet in Chromium at 1920×1080 confirmed it: 0.8× text on the dark panel color, at the opposite corner from the panel.

Change (`FLUX_UI_CSS`): action messages follow the Material 3 [snackbar](https://m3.material.io/components/snackbar/specs) colors (inverse surface: the light focus color with dark text), use the base text size and are centered horizontally. With the panel open they sit at the bottom center, at most 28vw wide; the panel's left edge is at 65.5vw (24em = 30vw at TV widths, plus the 4.5vw safe margin). Over the page they sit at the top center, below the clock row and away from the player controls. No timing, focus or text changed.

Checks: `tests/unit/flux-ui-css.test.ts` "centers action messages and keeps them clear of the settings panel" fails on the previous stylesheet. Measured in Chromium with the longest Spanish message: the message ends at 819, 1229 and 2458 px with the panel starting at 838, 1258 and 2707 px (1280×720, 1920×1080, 3840×2160), centered on the screen. Bundle-only change; it ships with the next build.

### 0.1.14 release candidate

The [published 0.1.13](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.13) uses code 113; 0.1.14 gives 114 (`tooling/build-cobalt.sh`), satisfying [Android version ordering](https://developer.android.com/studio/publish/versioning). The candidate holds everything merged after 0.1.13 (`c6d3e55`):

- [Seamless-only notice](#seamless-only-notice-2026-12-16): patch 0004 reports a seamless-only hint the display cannot follow, and the app tells the viewer once ([ReinierTutoriales/VireoPlayTV#198](https://github.com/ReinierTutoriales/VireoPlayTV/pull/198)).
- [Action message placement](#action-message-placement-2026-12-16): centered, readable action messages ([ReinierTutoriales/VireoPlayTV#199](https://github.com/ReinierTutoriales/VireoPlayTV/pull/199)).
- The 0.1.13 release record and owner audit ([ReinierTutoriales/VireoPlayTV#197](https://github.com/ReinierTutoriales/VireoPlayTV/pull/197)).

Dependency check (2026-12-16): the [upstream freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49867599746) of 18:06 UTC found Cobalt 27.lts.30, Rust 1.100.1, SDK 36, Node.js 26.15.0, npm 12.2.3, every direct npm and Cargo dependency and every pinned Action current; Build Tools 37.0.0 and NDK 30 stay coupled to the next Cobalt update, as recorded for [0.1.13](#0113-release-candidate). Locally, `npm outdated` reported nothing and `cargo update --dry-run` locked 0 packages (Rust 1.100.1). No update PR is open.

Build one `android-arm` gold `full-apk` from the merged revision when the owner requests it, then `release-apk` with `publish: false`; publish with the owner's approval and confirm that the public asset and the mirror match. Device checks are deferred follow-ups per the owner's decision of 2026-12-16.


### Maintenance audit 2026-12-17

The [0.1.14 release](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.14) points to `5d663f7` ([ARMv7 build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49916637799), [publication](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49935306491)). The release API reports SHA-256 `dae94571ee2fffac6b50d7fe40e038b4b234d493407accae5781b419d59f07dc`. The update mirror matched the public release projection. The work below follows that release.

- Playback. [Patch 0010](../engine/cobalt/patches/0010-video-frame-rate-estimation.patch) adapts [audio isolation](https://github.com/youtube/cobalt/pull/14460) and [timestamp counting](https://github.com/youtube/cobalt/pull/14601). On JDK 21 with logging stubs the pinned output estimator received timestamps 0, 40000, 40000, 20000, 80000 and 120000 µs. Before the patch it reported 50 FPS after five samples and 42 after six. The new regression method run in isolation now returns unknown then 25 FPS, and 50 FPS after reset with four 20 ms intervals. Independent static review found no new call-site or threading defect. Android audio and tunneled playback still need integration coverage.
- Compatibility. `check-upstream-fixes.py` applied all ten patches against the files at `bfcce9d` ([27.lts.30](https://github.com/youtube/cobalt/releases/tag/27.lts.30)) and the unpublished LTS head `4829593f41`. Upstream main `7d474ba2de` had 47 candidates touching patched paths. Patches 0001, 0004, 0006, 0007, 0008 and 0010 conflict there. Recheck 0010 for removal first. [H.264 portrait sizing](https://github.com/youtube/cobalt/pull/14353) needs evidence of the 1080p cap and alignment issue on the target decoder. No APK or Android JUnit suite was built here.
- TV comparison plan. The [two TV samples](#0110-device-audits) and [25 FPS judder measurements](#0113-owner-device-audit-2026-12-16) do not demonstrate bad timestamps or audio distortion. Compare gold builds with and without 0010 on each device using the same clip, codec, mode and audio route. Repeat a seek, speed adjustment and resume with PCM and passthrough where supported. Record accepted timestamps, operating rate, audio continuity, dropped frames and actual refresh mode. Keep seamless-only and full switches separate.
- FluxClarity. The fixture in `tests/regression/clear-view-tv-dom.test.ts` replaced a title node while its video ID stayed constant. The old observer wrote to the detached node. Two cases now check replacement and fallback, preserving the new host title on disposal with one lookup. The [provider](https://github.com/ajayyy/DeArrow/commit/c9997d4) observer changes were reviewed against local teardown. Both observers already disconnect. All nine segment categories matched the server. Client URL timestamp parsing does not drive our player timeline.
- FluxShield. All eight source snapshots returned no reviewable change, excluding 40 executable scriptlets. Verified signed generation 1797305912 and byte equality with bundled rules. [Matcher master](https://github.com/brave/adblock-rust/commit/9e7edab) changes dependency pins and [0.14.x](https://github.com/brave/adblock-rust/commit/36cecb88) has 18 unpublished changes since 0.13.7. Neither contains [the open repeated-label fix](https://github.com/brave/adblock-rust/pull/780). The host network smoke still reports this miss. No matching or list changes were made.
- Tooling. [Node 26.15.1](https://nodejs.org/dist/v26.15.1/SHASUMS256.txt) replaces 26.15.0 with npm 12.2.3. The branch already had TypeScript 7.1.2. The [official icon source](https://github.com/google/material-design-icons/commit/10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7) still matches the menu. [Google Sans Flex metadata](https://github.com/google/fonts/commit/fa826bb2a3e26df8c1bee99351fc0d039aeed7d2) identifies the same v5.000 font. No menu font or icon update was needed.
- `check-upstream-versions.py` found no newer stable direct npm, Cargo, workflow action, sccache, Rust (1.100.1) or SDK (36) pin. No yanked versions among 76 registry crates. Newer es-module-lexer, nanoid, undici-types and why-is-node-running releases exceed parent ranges. Build Tools 37 and NDK 30 remain coupled to Cobalt's 36.0.0 and r28 baseline. Review Chromium, GN, Ninja, depot_tools and CIPD with its DEPS. The watcher now includes published maintenance releases such as 27.lts.22, TypeScript main and recent open matcher proposals. Offline tests exclude drafts, previews and other Cobalt majors.
- Host checks passed. Clean npm install, npm audit (zero advisories), `npm run check` (304 tests, bundle 182439 bytes versus 182089 at `fd79959`), native Java logic, codec routing, upstream watcher tests, Rust format, release Clippy and 64 release tests, x86_64 module hardening and 22 exports. No measured TV performance gain is claimed.

### Community integrations 2026-12-17

Four regressions reproduced on `b061226` with controlled inputs in `modules-acceptance.test.ts` and `clear-view-tv-dom.test.ts`. The previous timing test advanced only the wall clock. The previous tile test ended before a host reset.

- FluxSkip fired while the media clock was stationary. At timer expiry the TV runtime now checks the bound video position and playback state. A stalled clock waits for a media event without polling. The 2× test advances to 9.9 seconds at the deadline, checks zero seeks and zero active timers, then resumes and verifies one skip at 10 seconds and undo.
- FluxClarity lost a replacement after the host restored the original thumbnail on the same tile. Reapply the downloaded image once for that same ID and original source. The TV fixture checks self-generated mutations, two resets, one lookup and cleanup. A second reset wins to avoid a write loop. The [reported overwrite](https://github.com/ajayyy/DeArrow/issues/495) concerns desktop clients. Its cause on TV is unverified.
- Both clients lost valid data on simulated HTTP 304. Expired entries with an ETag now send If-None-Match. Reuse only the corresponding parsed result. A provider or vote threshold change invalidates branding. The segment cache key includes provider, video and categories. Tests change the provider and categories and verify the native adapter returns a bodyless 304. The [segment](https://github.com/ajayyy/SponsorBlockServer/blob/f4c6abdb/src/routes/getSkipSegmentsByHash.ts) and [branding](https://github.com/ajayyy/SponsorBlockServer/blob/f4c6abdb/src/routes/getBranding.ts) handlers set validators. The network proxy refused both live API requests with HTTP 403. Production 304 frequency and bandwidth savings are unknown.
- The live freshness report included [thumbnail cache](https://github.com/ajayyy/DeArrowThumbnailCache/commit/bff85db1) and open proposals across all four provider projects. [Experimental SABR prefetch](https://github.com/ajayyy/SponsorBlock/pull/2564) depends on undocumented media internals and a desktop watch-page hook. Keep the native media path unchanged. On TV compare post-seek buffering and dropped frames on the same video before considering any change.

Host checks passed with 306 tests, strict type and unused-symbol checks, lint, offline watcher cases and a live upstream inventory. The bundle grew from 182439 to 183503 bytes. No new dependencies or native patches in this follow-up.

### Network matcher regressions

The 0.13.7 baseline missed `xdoubleclick.net.doubleclick.net` with the bundled rules. The [proposed fix](https://github.com/brave/adblock-rust/pull/780) also blocked `xdoubleclick.net.doubleclick.net.xdoubleclick.net`. Domain-only matches now require a terminal label boundary. Run `cargo test --locked --release` in `engine/content-filter` and the host module smoke test. The C++ fixture checks the repeated label and its allowed path. Rules, signatures and playback policy are unchanged.

On x86-64, 1,000 synthetic POST request constructions at each URL length (128, 1024 and 4096 bytes) went from 13,000 to 12,000 allocator calls with [URL reuse](https://github.com/brave/adblock-rust/pull/779). Requested bytes fell by 1,000 times the URL length in each case.

Two older proposals stayed out. Release builds compared each head against its own base with the same dependency versions per pair, bundled rules and a counting allocator. After warmup, 21 interleaved rounds each built 500 engines and checked 300,000 requests across six parsed inputs. Median times:

| Proposal | Build ns before → after | Lookup ns before → after | Observation |
|---|---:|---:|---|
| [735](https://github.com/brave/adblock-rust/pull/735) | 25440 → 26001 | 410 → 410 | 552 additional bytes retained after load |
| [675](https://github.com/brave/adblock-rust/pull/675) | 28458 → 32517 | 394 → 384 | Faster lookup in 11 of 21 rounds. Peak additional live bytes during load rose from 9997 to 19585 |

These are host observations. On TV compare the same video and account state with filtering enabled and disabled, checking login, thumbnails, ads, first frame and dropped frames.

Host checks passed (306 runtime tests, 64 release Rust tests, Clippy and the C++ smoke executable). With the bundled rules, 13 sample requests included login, thumbnails, browse, player and SABR playback, all allowed, and an ad break, blocked. NDK r28 linked both API 24 Android modules and smoke executables for armeabi-v7a and arm64-v8a. Both modules passed hardening and exported exactly 22 C functions. Android executables and full APK playback remain untested for this change.

### 0.1.15 release candidate

Prepared from main `2e80cf6`, which merged [PR #201](https://github.com/ReinierTutoriales/VireoPlayTV/pull/201). Published 0.1.14 remains the installed baseline. The candidate uses versionCode 115, higher than 114, through the existing package.json version mapping.

Includes video-only frame-rate estimation, live thumbnail and title reference recovery, media-clock checks before segment skips, provider ETag revalidation and the matcher changes recorded above. The matcher remains a single shared module with its source provenance and retirement condition recorded in ADR 0003.

After merging this version change, build `android-arm`, `gold`, `full-apk` once from the final main SHA. Verify the final package, code 115, release certificate and SHA-256 before publication. Device follow-ups include settings retention over 0.1.14, D-pad menus, AFR, segment skipping and filtering with and without an account. No APK or device result is claimed for this candidate. The perceived image-quality difference remains unmeasured and is outside this version preparation.

Preparation checks passed with 306 runtime tests, strict types, lint, documentation validation and bundle build (183503 bytes). The APK verifier's three host tests passed. Dependency versions and the bundle digest remain unchanged by this version bump. The prior merged native checks are recorded above; no new native build was run for version metadata alone.

### Maintenance audit 2026-12-18

After the [0.1.15 release](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.15) (tag `64e8d4f`, asset SHA-256 `977c9dd9…58f7`), the owner asked for a full pass over every component for updates, unused code and simplification.

Dependencies: the [upstream freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/50310736486) of 2026-12-18 listed three stable updates, all applied with lock regeneration: `oxlint-tsgolint` 7.0.2009 → 7.1.2000 (published 2026-12-17, the npm `latest` tag; `oxlint` 1.98.0 requires `>=7.0.2008`), and in `Cargo.lock` `block-buffer` 0.12.2 → 0.12.3 and `psl` 2.1.280 → 2.1.281 (`cargo update`, Rust 1.100.1). Afterwards `npm outdated` is empty and `cargo update --dry-run` locks 0 packages. Cobalt 27.lts.30, Rust, SDK 36, Node.js 26.15.0, npm 12.2.3, the direct npm and Cargo dependencies and the pinned Actions are current; Build Tools 37.0.0 and NDK 30 stay coupled to the next Cobalt update, as recorded for [0.1.13](#0113-release-candidate). No yanked crate in the lockfile and no update PR open.

Unused code, checked rather than assumed:

- TypeScript: `tsc --noUnusedLocals --noUnusedParameters` reports nothing. A scan of every export in `core` and `modules` found no symbol without a use; exports referenced only by tests are also used inside their own module.
- Tooling: every file in `tooling/` is referenced by a workflow, `package.json`, a test or the documentation; the two `.d.mts` files type the `.mjs` modules imported by tests.
- Rust (`engine/content-filter`): all five dependencies are used. `clippy::pedantic` and `clippy::nursery` report style only; the truncating casts it flags are bounded (`extra ≤ 4`) or in tests.
- Native patches: every method added by patches 0001–0010 has a caller, or is a JavaScript bridge method, an Android callback or a test.

Nothing was removed: no dead code was found. Checks after the updates: `npm run typecheck`, `npm run lint` (with `oxlint-tsgolint` 7.1.2000), `npm run check` (306 tests, documentation validation, bundle 183,503 bytes), `cargo fmt --check`, `cargo clippy --locked --release --all-targets -- -D warnings` and `cargo test --locked --release` (64 tests). The `Cargo.lock` change is an engine input; it ships with the next build, which the owner requests.

### Upstream development branch review 2026-12-18

The owner pointed out that development branches were watched but not reviewed: the [freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/50310736486) shows only the newest five commits per branch, and the fix watch covered only files our patches change. Each commit was reviewed against the APK (Android TV `cobalt/android`, ARMv7, non-Evergreen, default features), with the owner's TV B capture of 0.1.13 as runtime evidence.

`youtube/cobalt` `27.lts`, 15 commits after the pin `bfcce9d` (27.lts.30); `version.h` says 27.lts.31, which is not released, so nothing is adopted early:

| Commit | Applies | Reason |
|---|---|---|
| #14553 report session closed for unprovisioned DRM sessions | yes, narrow | Shared Android DRM; only devices without Widevine provisioning. Ships with 27.lts.31. |
| #14401 map legacy time zone aliases to IANA | yes, narrow | Shared `BaseStarboardBridge`; a TV set to an alias such as `US/Pacific`. Ships with 27.lts.31. |
| #14332 low-quality image interpolation | no change | Android TV already gets it from Blink's Android default (stated in the commit). |
| #14483 audio focus crash on Android 7 | no | `cobalt/aosp` APK only. |
| #14402 `AT_HWCAP2` on older arm64 kernels, #14481 AOSP device name, #14375 PAC proxy in non-release builds | no | arm64 Evergreen, AOSP and non-release only. |
| #14259, #14013, #13841, #14405, #13889, #14612, #14686, #14619 | no | Tests, filters, documentation and the version number. |

`youtube/cobalt` `main`, commits since 2026-11-01 on `starboard/android/shared`, `cobalt/android` and `media/starboard`:

- Already carried: #14601 and #14460 (patch 0010); #13803 and #14191 are in 27.lts.
- Behind experiments that are off by default, so no behavior change without enabling them: #14152 color metadata at codec creation, #13848 codec creation retries, #14554 preroll deadline at codec creation, #14353 H.264 1080p size cap.
- Not reproduced on our TVs: #13848 targets transient codec creation failures; the TV B capture has none (its 38 `IllegalStateException` lines are from `AppSearchManagerService`).
- Not used by the APK: ExoPlayer (#14114, #14376), AAudio sizing (#14636; `ndk_audio_mode` is disabled), tvOS and RDK changes, UMA-only changes.
- Candidate for the next LTS: #14701 skips JNI asset calls for missing files (font setup about 100 ms faster at launch, upstream measurement). Not backported: a startup gain measured upstream is not a demonstrated need here.

`brave/adblock-rust` after `v0.13.7`: `master` has one commit (yanked dependency updates; our lockfile has no yanked crate). `0.14.x` is the unreleased next major: API removals and renames, `$popup` as a request type and benchmark fixes; nothing corrects a path the matcher uses. The SponsorBlock and DeArrow repositories are API contracts; the category check in the freshness run reports no change.

Process change: `tooling/check-upstream-fixes.py` now lists every `27.lts` commit after the pin and the `main` commits on the Android TV playback paths that are not in the LTS branch or named by a patch's removal condition. `tooling/test-check-upstream-fixes.py` covers both sections with recorded data and fails on the previous script. The live report runs in the scheduled upstream freshness workflow; it was not run here because this session reaches only this repository through the GitHub API. The `build-audit` skill now requires a per-commit review of the whole watch.


### Provider and dependency maintenance

The [0.1.15 release](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.15) was built from 64e8d4f. These changes follow that release.

On 6901bbd the captured Home tile lost its community title when the player replaced the title node **after** lookup while retaining the same video ID. The new test failed in that case alone. The observer reuses the applied title once per stored replacement, saves the new node's original text and restores it on cleanup. The four cases cover replacement enabled and disabled, during and after lookup, and require one lookup. The title must still have a verifiable video identity. On TV check a redraw, navigation to a different video and disabling FluxClarity. No device gain measured.

The [development report](BUILD.md) now covers the matcher, provider APIs, toolchain and locked transitive sources. Live checks found 30 top-level provider side branches plus namespaced branches, 76 Rust package versions with none withdrawn, and no newer compatible Cargo update. GitLab denied access to seahash (HTTP 403). Four DefinitelyTyped packages expose path history only. Repository-wide counts include unrelated changes. No experimental fixes or additional dependencies adopted.

Host verification passed with 308 tests, type checking, lint, the offline audit fixtures, APK verifier tests and native Java logic. Bundle size changed from 183503 to 183816 bytes. No new APK built.

### FluxVideo resolution and HDR preference

The TV [player response](evidence/2026-12-05-tv-client-cloud.md) is read once per sync and matched to the current title. Patch 0004 supplies the display capability via [Android HDR capabilities](https://developer.android.com/media/grow/hdr-playback). FluxVideo stores both choices through the existing settings store and native snapshot. Fixed quality is requested again on resume. Prefer HDR in Auto is off by default. It bounds Auto at the highest recognized HDR-labelled adaptive level within the active output mode and leaves lower levels available. Missing metadata, a stale video ID or an SDR display uses normal Auto. Switching the preference off restores normal Auto, which can itself play HDR.

Screen max requests the highest advertised level up to 2160p that fits the shorter dimension of the [active display mode](https://developer.android.com/reference/android/view/Display.Mode). It uses a fixed range and may buffer on a slow connection. Missing output dimensions or missing matching formats fall back to Auto. Test a 4K output with a 1080p UI, a 1440p output with only 2160p and 1080p offers, and a switch to 1080p on resume.

The HUD uses the active video's intrinsic dimensions and listens for [resize](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/resize_event) until session abort. Unknown dimensions are omitted. This measures neither HDMI output nor HDR transfer.

The range API selects resolution only. If the highest matching HDR level also advertises SDR or lacks complete labels, keep normal Auto instead of lowering the ceiling. An HDR-labelled level may be lower than the highest SDR level. No formats are removed and the app never changes the HDMI mode for this preference. The [earlier physical HDR10 run](evidence/2026-12-15-device-tests.md) predates this change.

- Host regression cases in media-session-binding and flux-architecture cover D-pad selection, restore from primary and simulated backup, fixed quality after resume, stale metadata and HDR capability changes. The HDR labels are synthetic. Two tests reproduced the mixed-level cap and the requested resolution appearing as actual size before correction. Both pass after the change, including resize and stale session events.
- Pending on TV with the same APK, title, network and output mode. Compare Auto with preference off/on, verify the actual adaptive labels, decoder transfer and resolution, then switch to SDR content and back. On both displays request fixed 2160p, play a 1080p-only title, return Home, restart and open a 2160p title. Check saved settings, actual resolution, dropped frames and buffering. A stored choice or display capability alone cannot certify HDR output.

### FluxPlayback audio channels

Cobalt [Android audio sink](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/android/shared/audio_sink_get_max_channels.cc) declares six channels. The [MIME check](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/shared/starboard/media/mime_util.cc) and [Android audio probe](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/android/shared/media_is_audio_supported.cc) remain authoritative for selection. Channel count alone does not prove speaker layout. No mixer, spatial effects, new dependency or global capability override. See [ADR 0007](adr/0007-native-services.md).

Host fixtures are synthetic. Cover fallback on a failed probe, malformed or mismatched descriptors, mixed audio and video preferences, original audio, persistence, translated speech, allowed bridge values and the linked C ABI. Independent review found that equal malformed track descriptors could match. Added ID validation and regression cases.

Pending on the same APK with filtering both off and on, signed out and signed in. Compare Auto, Stereo and 5.1 on a dual-format title, a stereo-only title, language changes, a live stream and a protected stream. Reopen after each choice and restart to check persistence. Verify selected decoder, HDMI receiver output, audible dialogue, A/V sync and buffering. Repeat after switching HDMI to Bluetooth during playback. The menu reports offered counts after selection, never actual speaker output. The probe is evaluated when the response arrives. If a route changes or playback fails, return to Auto and reopen. No device result or performance gain claimed.

Local checks for this change passed. `npm run check` ran 314 tests and produced a 187,389-byte bundle. Rust formatting, release Clippy and 65 release tests passed. The linked x86_64 smoke test exercised acceptance and rejection of six channels. Both Android API 24 modules and smoke executables linked with NDK r28 (22 exported functions each, not executed on device). All ten patches applied in order to the pinned upstream files. Java logic, codec routing, Node scope and APK verifier checks passed. The integrated Cobalt build and hardware tests remain open.

### FluxAudio menu and native format priorities

FluxAudio replaces the earlier FluxPlayback audio rows. All settings use the existing serialized store and Android snapshot. The player tries a single matching language ID (for example es.3 or es-MX.3) once per session. Multiple matches leave the player's choice alone. Without a match, the optional original-track fallback only replaces automatic dubbing. The language ID pattern is based on fixtures and remains a device check.

The native format selector uses the same track and an accepted Starboard probe. Channel preference takes priority, codec preference compares equal channel counts, and highest or lowest advertised bitrate compares only the same codec and sample rate. Supported profiles are Opus stereo at 48 kHz, AAC-LC stereo at 44.1 or 48 kHz and six-channel AC-3 or E-AC-3 at 48 kHz. Auto leaves each criterion open. This is a preference among declared variants, with no transcoding or guaranteed bitrate. Repeated OK on Audio in this video cycles through distinct offers remaining in the response, not measured playback.

- Local checks passed. 315 tests with type checking, lint and bundle generation (191,741 bytes). The backup test caught a spurious write from different default and sanitized key orders. The corrected order passes the original test. Rust fmt, release Clippy, 66 debug and release tests, linked host smoke, Java logic, C++ preference routing, APK verifier and all ten pinned patches passed. NDK r28 linked both Android modules and smoke executables. Independent native review noted that Starboard's MIME probe does not verify sample rate separately.
- Device gates remain open. Build the integrated APK. Test a bilingual title with automatic dubbing and an ambiguous regional pair, including manual override after startup. Compare Auto, maximum and minimum for a single track with multiple bitrates. Check AAC 44.1 kHz and Opus separately. Verify actual decoder format and HDMI output, restart persistence, unsupported combinations, missing tracks, protected content and a switch to Bluetooth. Restore Auto and reopen the title if the route changes.

#### Stable volume and channel choices

A synthetic pair on the same track reproduced loss of the lower bitrate DRC variant under Highest. The Rust regression `drc_is_independent_of_bitrate_codec_and_channels` failed before the change and passed after it. Normal and stable-volume formats now rank separately before channel, codec or bitrate selection. Missing `isDrc` means normal. A malformed flag leaves the response unfiltered. Independent static review found no blocking issue.

The Audio page reads at most 128 tracks on entry. The same bounded ID parser drives selection and discovery. Tests cover ambiguous IDs, malformed IDs, unavailable APIs, additional languages after restart and the return to Auto. Channel changes temporarily suspend an incompatible stored codec. Menu and bridge tests cover the supported pairs. The list of formats identifies DRC offers independently of actual output.

Local checks passed with 318 runtime tests, types, lint, a 192,685-byte bundle, 67 Rust tests in both profiles, fmt, release Clippy, linked host smoke, Java logic, codec routing and APK verifier tests. NDK r28 linked the API 24 module and smoke executable for both ARM ABIs. No engine patch changed in this follow-up.

Device check pending. Confirm that a TV response offers both profiles and exposes the flag. Toggle stable volume under both bitrate extremes, verify playback, and compare the active format with the offers. Reopen Audio on another title and check that a newly discovered language persists after restart and applies only to a unique track.

### Remote input across overlay dismissal

On `1c843a6`, a second key-down without release reached the underlying page after Back closed the panel, OK accepted a skip, or a directional key woke the screen. A regression also reproduced a repeated OK after closing Share. The shared window tracker now consumes the rest of each handled press, including release. Arrows and Tab can repeat while the original panel signal is active. Closing the panel stops those repeats, including when another key closed it. A new press after release goes to the active surface. Lost releases use the existing timeout and lifecycle resets.

The panel restores connected focus with preventScroll. D-pad focus already at the cursor skips a linear row lookup. Panel construction announces the row after focus instead of checking for speech twice. The underlying TV controls and Android Menu/Settings trigger remain unchanged. See [remote navigation](#repeated-remote-navigation-2026-12-14) and [Android TV navigation](https://developer.android.com/training/tv/get-started/navigation).

- Host checks passed on 34 suites with 321 tests, including regressions in flux-ui-speech, playback-efficiency and player-tools. Type checking, lint, docs and bundle generation passed (193,524 bytes).
- An isolated runtime in headless Chromium 156 with reduced motion traversed 11 pages and 77 focus positions per pass in English and Spanish on an RTL host at 960×540, 1280×720, 1920×1080 and 3840×2160. Default settings and Screen max with 5.1 audio both passed. Focused bounds fit the list, row text did not overflow horizontally and Back returned to the originating page row. Synthetic key events confirmed release isolation for close, skip and wake.
- On a TV, hold OK to enter Screen off, release and wake, dismiss Share and Skip, and close the panel while holding Down. Verify one effect per press, playback controls after release and speech with TalkBack. Hardware latency and live TV client behavior remain unmeasured.

### Visible content and focus priority

On `fe6993b` a metadata mutation could start a lookup before a card intersected the viewport. The first result also waited for the entire batch. The observer now uses [Intersection Observer](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) to maintain a queue of up to 24 distinct pending elements. It checks current focus and identity before each lookup and applies each verified result immediately. Leaving the viewport or removing a card drops its pending work and signals cancellation for active work. Cancellation prevents late DOM writes even if transport shutdown takes longer. Original titles and artwork remain the fallback.

An isolated Chromium 156 comparison at 1280×720 used the same Home, Watch Next and Search fixtures, a delayed second result, and an offscreen Search mutation followed by scrolling to Search. With a simulated provider, card resolutions fell from three to two before scrolling and from four to three overall. The focused title updated before the delayed result only in the revised implementation. These are resolver invocations, not measured network traffic or TV latency. The production bundle grew from 193,524 to 193,675 bytes. All 322 host tests, types, lint and bundle checks passed. Regression coverage includes teardown with pending work, cancellation, recycled cards and restoration when a data URL obscures the original video ID.

On device compare the same feed, account, network and remote sequence with FluxClarity enabled and disabled. Verify title and thumbnail identity after fast scrolling and back navigation, unchanged playlist and duration badges, and restoration on disable. Measure requests, focus-to-update time and memory separately.

## FluxDiscovery

Repeated recommendations prompted an opt-in local selection from the current screen. It reused playback events, the card ID reader and the existing watch command. No new provider, permission, timer or background scan was needed.

### Fresh autoplay (2026-12-22)

> Superseded on 2026-12-26: the replacement no longer reads the cards of the screen ([reason](#what-plays-next-in-music-and-channels-2026-12-26)).

The owner reported that random viewing outside channels repeats too often. The owner also asked for discovery inside the client, not in a menu. Fresh autoplay therefore replaces the four manual actions: Play a discovery, Add discoveries, Start a mix and Find new music. Their code is removed, including `FluxPlaybackQueue.startMix`, the mix bookkeeping, `onSearchMusic` and `TvCommandAdapter.dispatchSearch`. Commit `399345f` and earlier hold the removed code if it is needed again.

The repetition comes from the host's autoplay, which VireoPlayTV left unchanged. The old selection worked only on request, needed local history (off by default) and returned the same first card for the same screen. A skipped video was never recorded because only 30 seconds of progress counted.

Contract (`ui.freshAutoplay`, default on):

- In `core/runtime/tv-document.ts`, the captured `ended` handler calls `noteAutoplayEnd` only when the channel row and FluxQueue leave the end to the host. It does not call it on an explicit playlist route. A `list` ID starting with `RD` is a generated mix and counts as autoplay.
- Any remote key cancels the pending end (`noteDiscoveryInput`). A session that starts after input is the user's choice.
- `FluxDiscovery.notePlay` keeps up to 500 video IDs that started since the app opened, in memory only. With local history on, plays inside the chosen window count too.
- A new session within 60 seconds (`AUTOPLAY_WINDOW_MS`) of a noted end is autoplay. If it repeats a played video and no queue entry is pending, VireoPlayTV opens one card through the existing watch command. That card is the first fresh one among the rendered cards and the cards kept from the last card selection, up to 100. A channel label outside the last three played comes first. The replacement session is never replaced, so this cannot loop. Without a fresh card the host's choice stands.
- Selecting a card (Enter or click inside `ytlr-tile-renderer` or `yt-lockup-view-model`) keeps that screen's cards. Other keys read nothing.

Local history ([Web Storage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage) on the TV origin) is unchanged. Since the menu review of 2026-12-22 it always records, with no setting, and is shared across accounts. It keeps only IDs and timestamps under a separate key outside the native settings backup, up to 500 IDs and 90 days. A session is recorded after 30 seconds of media progress between playing samples. Clear playback history also clears the session memory.

Host checks on `f6cf9c6` plus this change: `npm run check` passed (docs, types, lint, 374 tests, bundle). `tests/unit/flux-discovery.test.ts` covers replacement of a repeat with a card from another channel and acceptance of fresh autoplay. It also covers no loop after a replacement, remote input, a pending queue, the 60-second window, the disabled setting, the kept pool and history windows with history on and off. `tests/regression/clear-view-tv-dom.test.ts` checks card selection on captured TV cards.

Device check pending. The selectors and the timing of the host's autoplay on hardware are unverified. Play a song from Home or Music and let autoplay run until it returns to an earlier title. The repeat should give way within a second to a card from that screen. Repeat with the setting off, with a remote key during the countdown, inside an explicit playlist and with a pending queue. Also check across the channel row's last card. A short start of the repeated title before replacement is expected.

## Channel playback

Opening a standalone video previously lost the originating shelf. On channel selection the document now retains up to 100 contiguous video IDs from the selected card, stopping at a duplicate, unrecognized card or section boundary. The first watch route must match within 15 seconds. Replacement navigation, playlist commands and pending queue entries release the sequence. The bound video's [ended event](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/ended_event) is handled in capture for matched sessions and forwarded to the local playback state. A rejected watch command or exhausted row ends the sequence.

Host regression tests use captured video cards inside synthetic shelves. An isolated browser run with simulated media and TV command resolution opened the third card after selecting the second and stopped at the last. On hardware, verify the route and section selectors, player cleanup, Back, replay, the autoplay countdown and transitions across tracks. Check Home, search, a playlist and a pending manual queue as controls. Later pages and cards virtualized out of the document require separate evidence.

Wrapped cards in a semantic section follow the same order as direct cards. Manually queued videos retain their positions relative to each other. TV verification remains pending. The discovery mix described in the 0.1.16 candidate was removed with the manual discovery actions ([fresh autoplay](#fresh-autoplay-2026-12-22)).

**Defect (live client capture, 2026-12-22, `TVHTML5` in Playwright Chromium with the Cobalt Android TV user agent, signed out; page-level evidence, not TV hardware).** The sequence was read from rendered cards only. The client's `yt-virtual-list` renders about five cards per row, so a sequence started on the third card of a 24-card row held 4 videos and then stopped. After moving left in a row the client recycles card elements: the DOM order was 8 7 6 5 4 3 2 with focus on 5, so the old capture would continue to cards 4, 3 and 2, which come before the selected one. Run on the live page, the previous `ChannelSequence` captured 4 IDs on the Coldplay channel's "For You" row (24 loaded), and on a Google channel row 4 correct IDs followed by items 1 and 0 of the row. Channel shelves observed: rows built from a channel playlist carry `watchEndpoint.playlistId` and the client plays that list (`#/watch?v=…&list=…`); "For You", "Videos", "Popular" and "Collaborations" rows carry no playlist, so only this sequence keeps playback in the channel.

**Fix.** `ChannelSequence.capture` reads the row's loaded items from the client's own list data (`__instance.props.data.items` on the list element), finds the selected item by its tile data or video ID, and keeps standalone `watchEndpoint` videos in order, stopping at a Short, a playlist card, a collection or a duplicate (up to 100). When that data is not available it falls back to rendered cards sorted by the client's `-item-N` index, stopping at the first index gap. On the live page the new capture held 21 and 22 IDs for the two rows above, in the row's order. Cards from continuation pages the client has not loaded yet are not fetched. Regression tests: `tests/regression/clear-view-tv-dom.test.ts` (*follows the client index when the list recycles cards*, *continues through loaded cards the client has not rendered*); both fail on the previous code. The private client field is read defensively; if a client update renames it, the rendered fallback applies. TV verification remains pending.

### 0.1.16 release candidate

Version 0.1.16 maps to Android version code 116. This candidate includes FluxAudio preferences, FluxVideo quality and HDR controls, FluxClarity card updates, remote menu improvements, music discovery and channel playback continuity. The continuity fixes preserve the order of individually wrapped cards and discard abandoned discovery picks while retaining manually queued videos.

Release validation requires a gold ARMv7 APK, signature and version verification, and playback checks on the two TVs. Verify consecutive channel titles, abandoned mixes, manual queues, audio and HDR on physical devices.

## FluxVideo 2160p HDR, on-screen playback info and menu order (2026-12-19)

**Owner report (0.1.16).** The settings menu had no way to choose 4K HDR on a TV that supports it. The on-screen resolution had no switch of its own: it appeared only when a fixed quality or "Prefer HDR in Auto" was set. The menu order did not follow use.

- **Cause of the HDR gap (static).** The player's quality range API selects a resolution level only, never a transfer function ([resolution and HDR preference](#fluxvideo-resolution-and-hdr-preference)). A fixed 2160p could therefore play SDR at that level, and the menu offered no HDR choice.
- **2160p HDR.** Preferred quality gains "2160p HDR" after Auto. It requests `hd2160` like 2160p. When the TV reports HDR (patch 0004 capability), the bundle sends the codec preference with an `:hdr` suffix: `BridgeGuard` accepts `{ codec, hdr: boolean }` only, Java (patch 0006) validates and restores `<codec>[:hdr]`, and C++ (patch 0001) sets bit 16 of the preference byte. In `vireoflux_prefer_formats` that bit removes SDR video formats only at a height and frame rate where an HDR-labelled format with a PQ or HLG transfer passes the Starboard probe with its `eotf` ([parsed at the pin](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/shared/starboard/media/parsed_mime_info.cc)); on Android that probe requires display HDR support and an HDR-capable decoder ([media_is_video_supported.cc](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/android/shared/media_is_video_supported.cc)). Unknown transfer, refused probe, other rates, live, encrypted and ciphered responses keep every format. It applies from the next player response. Not in the 0.1.16 APK (built from `6781ce3`); it needs the next engine build.
- **4K label (owner report: "4K does not appear, it only reaches 2K").** The stepper already offered 2160p (published 0.1.16, `QUALITY_CYCLE`), but labelled only by line count, so 4K was not recognizable. Values now read Auto, 4K HDR (2160p), 4K (2160p), 2K (1440p), Full HD (1080p), HD (720p), 480p, Screen max, in English and Spanish. In headless Chromium at 1280×720, 1920×1080 and 3840×2160 every value fits without overflow.
- **On-screen resolution.** New FluxVideo switch "Show resolution on screen", off by default. The HUD shows the active video's intrinsic size in any quality mode when on, and never when off.
- **FluxAudio (owner request: same treatment, configurable from the menu).** New switch "Show audio on screen", off by default: the HUD shows the playing format as codec, layout and DRC. The audio itag comes from the player's `getStatsForNerds().codecs` (`codec (itag)` after the slash, registered as a public TV player method per the [player script evidence](#original-audio-and-playback-info)) and is matched to this title's `adaptiveFormats`; anything else shows nothing. "Audio in this video" now lists every distinct offered format in one message instead of one per press, and longer messages stay up proportionally longer (2.8 to 8 s). The field name `codecs` on the TV player is not yet confirmed on a device.
- **Menu order (owner-approved).** FluxShield, FluxVideo, FluxAudio, FluxPlayback, FluxSkip, FluxCaptions, FluxDisplay, FluxClarity, FluxDiscovery, FluxUI, FluxUpdate, FluxSupport. Within a page: quality, HDR, codec, on-screen resolution; language and original audio lead FluxAudio; settings precede actions. No option was removed.
- **Checks run.** `cargo fmt`, `cargo clippy --all-targets -D warnings`, `cargo test` (68, including `hdr_replaces_sdr_only_at_a_decodable_size_and_rate` with the FFI bit parsing); `tooling/test-native-java-logic.py` (new HDR restore and validation checks fail on the previous patch: method missing); TypeScript tests: the HDR sync and guard cases fail on the previous source and pass now; the menu order, row order, both HUD switches and the audio itag parsing are covered in `native-services`, `flux-architecture`, `flux-ui-speech` and `media-session-binding`. Headless Chromium with the full runtime, reduced motion, English and Spanish at 1280×720, 1920×1080 and 3840×2160: FluxVideo and FluxAudio rows in the stated order, no label or description overflow, no page errors. Patches 0001 to 0009 apply in order on the scratch pin tree (0010 needs files the scratch tree lacks; unchanged). Independent review is unavailable; this is self-review.
- **Pending on TV.** Turn on "Show audio on screen" with stereo and 5.1 titles and compare with the player panel; open "Audio in this video". With an HDR display, choose 2160p HDR and open an HDR title: the player panel should show an HDR format at 2160p; then an SDR-only title should still play. On an SDR display the choice must behave as 2160p. Toggle the on-screen resolution in Auto and fixed quality.

## Menu functionality audit (2026-12-19)

Owner request: review whether the menu works and what is missing. Every menu setting was traced to the code that applies it (static), and every stored setting was checked for a menu row.

- **Rows without effect, not marked (static).** "Keep audio pitch" and "Speed for this channel" act only through the speed module, which runs only with "Custom speed" on (`modules/playback/smart-speed.ts` writes the rate and pitch only while enabled). "Prefer HDR in Auto" does nothing with a fixed quality (`applyPreferredVideoQuality`). "Avoid repeats" does nothing without "Local playback history". Each now shows its prerequisite, like existing dependent rows.
- **Stored but not configurable.** Caption text color, background and edge style were applied by FluxCaptions (`captionStyleCss`) but had no row. FluxCaptions now offers Text color (white, yellow, cyan, green), Background (none, 50%, 75%, solid) and Text edge (none, shadow, raised, depressed, outline). The menu language (`ui.locale`, already honored by FluxUI) had no row; FluxUI now offers Menu language: Auto, Español, English. Custom stored colors outside the list read as the first choice until changed.
- **Wrong text.** "Caption style" said it keeps the language; FluxCaptions no longer selects tracks (fixed 2026-12-08), so the description now says the player chooses the language. The prerequisite text now names the "Caption style" row.
- **No change needed.** All other rows reach their module; internal fields (service URLs, vote threshold, saved-time tracking, restore on exit, hidden channel and allowlist data) are managed by their own actions or are not user preferences.
- **Checks.** `tests/unit/flux-ui-menu-audit.test.ts` fails on the previous menu (no prerequisites, no rows) and passes now; the scroll test uses Clarity as its short page because Captions now has five rows. Headless Chromium, English and Spanish at 1280×720, 1920×1080 and 3840×2160: 79 rows across 12 pages, no overflow, no page errors.
- **Pending on TV.** Change caption color, background and edge with on-demand and live captions; switch the menu language.


## FluxUI type size and overscan margins (2026-12-19)

Owner report: on the 0.1.16 build the menu text looked small and the layout not optimized for TV. Reference: Android TV design guides ([layouts](https://developer.android.com/design/ui/tv/guides/styles/layouts), [typography](https://developer.android.com/design/ui/tv/guides/styles/typography), [lists](https://developer.android.com/design/ui/tv/guides/components/lists)) and androidx tv-material on `androidx-main`, read 2026-12-19: `tokens/TypeScaleTokens.kt` (SHA-256 `4e824816d483fb674cc85ce336967a8cb8a71bb2865ffc2f1672f5870063ce18`), `ListItem.kt` (`e0fcc10adc6679523f3e1065dabf653246b8843d2758f2b2c414959f1f485b58`) and `ListItemDefaults.kt` (`2996de0d8cfd2172e014f98e0cf906a356bc53a29347efa2e7e801d519bb8639`). The TV layout is 960 × 540 dp with 5% overscan margins (48dp sides, 27dp top and bottom); a list item headline is title medium (16sp), supporting text body small (12sp) and trailing text label large (14sp).

- **Cause (measured).** The stylesheet comment said 1em is 16sp, but the base was `clamp(14px,1.25vw,40px)`: 24px at 1920 wide, which is 12dp. Headless Chromium on the Video page measured, in dp: label 12, description 9, value 10.5, footer 8.3, title 16.5 at 1280 and 1920 wide; at 3840 the 40px cap gave label 10 and description 7.5. Panel margins were 43.2dp right and 24.3dp top. Unfocused stepper values ended 27dp before the row edge, while switches ended at 9.6dp, because the hidden arrows kept their space.
- **Change.** The base is now `max(14px,min(100vw / 60, 100vh / 33.75))`, 16dp at every resolution. Text is therefore title 22, label 16, description 12, value 14 and footer 11dp, matching the tv-material roles above. The safe margins are 5vw and 5vh, giving 48dp and 27dp. Stepper arrows stay visible at 40% opacity when unfocused, so every trailing control ends at the row edge. With the panel open, action messages are centered in the free area to its left (30vw, at most 46vw wide). The panel is still `min(24em,40vw)` wide, now 384dp, so line wrapping is unchanged. Rows are 33% taller and the Video page shows 4 rows instead of 5 before scrolling.
- **Checks.** Three new `tests/unit/flux-ui-css.test.ts` checks fail on the previous stylesheet and pass now. Headless Chromium, English and Spanish at 1280×720, 1920×1080 and 3840×2160: identical dp sizes at all three, 79 rows across 12 pages, no overflow, no page errors.
- **Pending on TV.** Readability from the couch, panel coverage of the video and the clock, HUD and messages inside the TV's visible area.

## Player settings entries with the client's icons (2026-12-19)

Owner device photo, 0.1.16 on a Samsung 4K TV: the TV client's playback settings panel ("Configuración": Calidad, Subtítulos, Audio, Velocidad, Repetir, Denunciar, Comentarios, Estadísticas) showed VireoPlayTV "Siguiente en la cola" as the only row without an icon, its text starting in the icon column. This confirms on a TV that the popup uses uniqueId `playback-settings` and the `compactLinkRenderer` overlay shape (open since 2026-12-13).

- **Cause (static, `kabuki.base_cr_ola` main module, `youtube.kabuki.web_20261216_16_RC00`, SHA-256 `7741b157ef2cc3c184a77270466b0aa683440d0342893d6f68bdb54811b2dcb4`, fetched 2026-12-19 with the Cobalt user agent).** The client's own `compactLinkRenderer` items carry `icon: {iconType}` and, for items that open another panel, a trailing chevron (`secondaryIcon` / `secondaryIconFocused` `CHEVRON_RIGHT`). `TvCommandAdapter` sent only `title` and `serviceEndpoint`.
- **Change.** The entries now carry icons from the client's icon table: Next in queue and Play next `SKIP_NEXT`, Undo skip `UNDO`, VireoPlayTV `SETTINGS` with a `CHEVRON_RIGHT` secondary icon (it opens the VireoPlayTV panel), Add to queue `ADD_TO_PLAYLIST`. The labels and actions are unchanged, as is the older `menuNavigationItemRenderer` shape.
- **Checks.** `tests/unit/flux-architecture.test.ts` asserts the icons in the playback-settings and long-press overlays; it fails on the previous adapter and passes now.
- **Not changed: "Audio: No disponible".** This row is drawn by the client's player settings module, which was not available here, so its exact condition is unverified. VireoPlayTV does not remove audio tracks: the native format filter replaces an audio format only with another of the same `audioTrack` descriptor (`Audio::replaces` returns false when the tracks differ, `engine/content-filter/src/codec.rs`), and FluxAudio only selects among the player's tracks. The likely reading is that the video has a single audio track (**hypothesis**); compare on the TV with a video that has several languages, with and without VireoPlayTV audio preferences.
- **Pending on TV.** The three entries with icons in the player settings panel, and the long-press entries on a signed-in account.

## On-screen playback info clear of the client screens (2026-12-19)

Owner device photos, 0.1.16: the "3840×2160" playback info stayed on screen over the home rows while the home preview played, and over the watch-next shelf while the player controls were open.

- **Cause (static).** `syncPlayerHud` showed the HUD whenever a playback session was not idle or ended, on any route and whatever the client was showing.
- **Change.** The HUD (speed, queue position, frame rate, resolution and audio) now shows only on the watch route (`tv-document.ts` reports it on every route sync), only while the video is not paused, and only after the remote has rested for 5 s (`PLAYER_HUD_REST_MS`). Remote input brings up the client's controls, shelves and menus, so each key press hides the HUD and restarts the 5 s. The 5 s is a VireoPlayTV choice, not a value read from the client. Hosts that never report a route keep the earlier behavior.
- **Checks.** `tests/unit/media-session-binding.test.ts` covers route, input rest, a repeated key restarting the rest and pause; it fails on the previous runtime and passes now.
- **Pending on TV.** The HUD leaves when the controls appear and returns after they hide during playback; it no longer shows on home previews.

## FluxVideo full quality ladder and HDR at any quality (2026-12-19)

Owner request: the manual quality choices should cover what the service offers and be consistent. FluxVideo offered Auto, 4K HDR, 4K, 2K, 1080p, 720p, 480p and Screen max, and Prefer HDR acted only in Auto.

- **Reference (static).** The TV player script `tv-player-es6` (player `32ecd6ef`, SHA-256 `45f9d2416b28667f16b44f734efcbcbef6e2282a82acc3a275b5a6ae3e66a777`, fetched 2026-12-19 with the Cobalt user agent) maps quality levels to heights as `tiny` 144, `small` 240, `medium` 360, `large` 480, `hd720`, `hd1080`, `hd1440`, `hd2160`, `hd2880` and `highres` 4320, and `setPlaybackQualityRange(min, max)` builds its range from those names. FluxVideo lacked 4320, 2880, 360, 240 and 144.
- **Change.** Preferred quality now offers Auto, Screen max, 8K (4320p), 5K (2880p), 4K, 2K, 1080p, 720p, 480p, 360p, 240p and 144p, each sent as that player level. Screen max also considers 8K and 5K output modes. HDR is no longer a quality choice: Prefer HDR is a switch that applies at every quality. On an HDR display it sends `:hdr` to the native format filter, which drops SDR video only where a decodable HDR format of the same height and rate exists, so the chosen resolution is kept; Auto still may lower one level to stay HDR. The unreleased "4K HDR" choice (added on this branch, never published) is removed; no stored value needs migration.
- **Audio.** FluxAudio already offers every combination the native filter can apply: channels (Auto, stereo, 5.1), codecs for those channels (Opus and AAC stereo, AC-3 and E-AC-3 5.1) and bitrate (Auto, highest, lowest). No change.
- **Checks.** Updated navigation, menu audit and native HDR tests; a new mapping check sends 8K, 5K, 360p and 144p as `highres`, `hd2880`, `medium` and `tiny` and fails on the previous map. Headless Chromium: 79 rows, no overflow, no page errors in English and Spanish at three resolutions.
- **Pending on TV.** 8K and 5K on a video that offers them; a fixed level the video does not offer (the player's choice is not verified); Prefer HDR with a fixed quality on an HDR and an SDR TV.

## FluxVideo and FluxAudio option lists (2026-12-19)

Owner request: Auto and Screen max were redundant. Every quality should show its number, HDR included, and audio should be organized the same way. The owner chose three things: a chosen quality is a ceiling the player adapts below, a vertical list opens from the row, and a single audio format list replaces the channels, codec and bitrate rows.

This supersedes the Auto, Screen max and separate Prefer HDR rows described in the previous section.

- **Quality.** "Maximum quality" opens a list with a check on the current level. The list runs from 8K (4320p) down to 144p. On a display that reports HDR, each level is preceded by its HDR form (for example "4K HDR (2160p)").
  - Choosing an entry stores the level and Prefer HDR together.
  - With no level chosen, the row names the highest level the output mode shows, rather than "Auto".
  - A chosen level is now sent as the range `tiny` up to that level, where it used to be locked to it. Unlocked, the player can lower the quality on a slow network.
  - With no choice, the default range stays bounded by the output mode and follows HDR as before.
  - A stored `screen` value from 0.1.16 reads as that default.
- **Audio.** "Audio format" opens a list:
  | Entry | Channels | Codec | Bitrate |
  |---|---|---|---|
  | Video's original | Auto | Auto | Auto |
  | E-AC-3 5.1 | 5.1 | E-AC-3 | highest |
  | AC-3 5.1 | 5.1 | AC-3 | highest |
  | Opus 2.0 highest | stereo | Opus | highest |
  | Opus 2.0 lowest | stereo | Opus | lowest |
  | AAC 2.0 | stereo | AAC | highest |

  Each entry writes the existing channels, codec and bitrate fields, so the native filter and stored settings are unchanged. Language selection stays separate, and the filter still never removes a language track.
- **Accessibility.** The row is a button with `aria-haspopup="listbox"`, and its accessible label includes the value. Options are radios with `aria-checked`. In the list, Back and Left close it, Up and Down move, and OK chooses and returns to the row.
- **Checks.**
  - The navigation test covers opening the list with OK and Right, the twenty HDR and SDR entries, focus on the shown level, Back without a change, choosing 4K HDR and then 1080p, and the audio list.
  - A new test covers ten entries without HDR on an SDR TV, the shown default from the output mode, and `screen` reading as the default. It fails on the previous code, which kept `screen`.
  - A new mapping test checks that each audio entry stores the expected fields.
  - The quality tests now expect `['tiny', level]` ranges.
  - `npm run check` exit 0, 340 tests.
  - Headless Chromium at 1920×1080 in English and Spanish: the quality list (20 rows) and the audio list (6 rows) render with no overflow and the check icon visible.
- **Pending on TV.**
  - A fixed ceiling lowers quality on a slow network.
  - The HDR entries appear only on an HDR TV.
  - Audio formats on a video that offers 5.1.

### 0.1.17 release candidate

Version 0.1.17 maps to Android version code 117. Source changes since 0.1.16:
- The menu pages are in a fixed order, ending with FluxUpdate and FluxSupport ([menu order](#fluxvideo-2160p-hdr-on-screen-playback-info-and-menu-order-2026-12-19)).
- Menu rows have their prerequisites, caption style options and menu language ([menu audit](#menu-functionality-audit-2026-12-19)).
- Text is sized in Android TV dp, inside the overscan margins ([type size](#fluxui-type-size-and-overscan-margins-2026-12-19)).
- The player settings entries have icons ([icons](#player-settings-entries-with-the-clients-icons-2026-12-19)).
- The on-screen playback info stays off the client's own screens ([HUD](#on-screen-playback-info-clear-of-the-client-screens-2026-12-19)).
- Quality levels run from 8K to 144p ([ladder](#fluxvideo-full-quality-ladder-and-hdr-at-any-quality-2026-12-19)) and are chosen from numbered quality and audio format lists ([lists](#fluxvideo-and-fluxaudio-option-lists-2026-12-19)).

Release validation requires a gold ARMv7 APK and verification of its signature and version, followed by device checks on TV:
- the menu order;
- the quality ceiling on a slow network;
- the HDR entries on HDR and SDR displays;
- the audio formats;
- the on-screen playback info.

## Quality and audio format in the player settings panel (2026-12-20)

Owner device photos on 0.1.17 show two mismatches. FluxVideo showed "4K HDR (2160p)" and FluxAudio showed "Opus 2.0 · máxima". The player's own Configuración panel showed "Calidad 2160p60" and "Audio: No disponible", and gave no way to see or change either VireoPlayTV choice.

- **Cause (static).** The two panels report different things, and the player panel had nothing that reflects the VireoPlayTV choices.
  - **Calidad row.** The client's row shows the level that is playing, read from the player (`getPlaybackQuality`, or `getPlaybackQualityLabel` with the HBR flag, kabuki 20261216). The VireoPlayTV value is a ceiling.
  - **Missing HDR in that row.** Is the photographed video SDR, or did no HDR format pass the native probe? This is a **hypothesis** that has not been checked on that video. In either case, the HDR entry only lets HDR play when the video has it.
  - **Audio row.** The client's row lists language tracks (`getAvailableAudioTracks`, matched by language name), not formats. "No disponible" means the video has a single track. The FluxAudio format filter keeps every language track.
- **Change.** The playback settings panel now carries two more VireoPlayTV rows:
  - **Rows.** "Calidad máxima" uses the client's `VIDEO_QUALITY` icon and "Formato de audio" uses `AUDIOTRACK`. Each shows the current VireoPlayTV value as its subtitle, the way the client's rows show theirs. The value is read each time the panel opens.
  - **Selection.** Choosing a row closes the client's panel and opens the VireoPlayTV list for that setting directly (`flux.ui.openChoice`). The command only accepts those two rows.
  - **Closing the list.** When the list was opened this way, choosing an option or pressing Back closes the VireoPlayTV panel and returns to the video. Opened from the VireoPlayTV menu, the list still returns to its page.
  - **Scope.** The rows are added only to the overlay panel form of the playback settings popup.
- **Checks.**
  - **Adapter test.** It checks the two rows, their labels, icons, subtitles and chevrons, that the subtitle refreshes on reopen without duplicate rows, and the dispatched argument with `CLOSE_POPUP` forwarded to the client.
  - **Runtime test.** It checks that the command rejects other rows, that choosing from a directly opened list closes the panel and stores the format, that Back closes it, and that the list opened from the VireoPlayTV menu still returns to its page.
  - **Old code.** Both tests fail on the previous code, which added no such rows and had no such command.
- **Review (static, same branch).**
  - **Subtitle and icons.** The client builds its own overlay items with `compactLinkRenderer.subtitle.simpleText` next to an icon and a chevron; one example is the account lock row with On or Off as its subtitle (kabuki 20261216). `VIDEO_QUALITY` and `AUDIOTRACK` are in its icon table.
  - **Timing in the descriptions.** The HDR part of a quality entry and the preferred codec both act through the native format filter, so they apply from the next video. Only the quality ceiling applies at once. The descriptions now say "from the next video", as the audio format already did.
  - **Layout.** Headless Chromium shows 76 rows, no overflow and no page errors in English and Spanish at three resolutions.
- **Pending on TV.**
  - **Rendering.** Do our overlay items render the subtitle on the TV? The client's code above uses the same field, but this is not verified on a device.
  - **Behaviour.** The list opens over the video and closes back to it.
  - **HDR label.** On a video that offers HDR, the client's Calidad row should read HDR.

### Output changes and playback shortcuts after 0.1.17

Base `fbbe917`, same Cobalt pin as 0.1.17. This supersedes the previous list and automatic ceiling behavior.

- With the quality list open, removing HDR used to save 720p for the visible 2160p row. Keep the rendered values, reconcile focus by value on resume and require a fresh selection if the HDR variant disappeared before OK. The numbered rows keep their manual ceilings. With no level chosen, the range tracks the physical output, including 2160, 2880 and 4320 lines. Unknown output leaves the adaptive range to the player. See [Display.Mode](https://developer.android.com/reference/android/view/Display.Mode).
- The direct shortcut builds the requested list immediately. In desktop Chromium the measured focus events and panel constructions each went from three to one. Quality and audio use a named [listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/) with selected options. Preserve [TV directional navigation](https://developer.android.com/training/tv/get-started/navigation) and return focus on Back.
- HDR substitution requires equal width, height and frame rate after the native capability check. An SDR stream with a different width stays available.
- The mirror contract runs only the two successful publication paths with local substitutes. The standalone promotion suite retains all negative cases. The tile test awaits the last lookup rather than polling the DOM against a one-second deadline.
- Host evidence: simulated HDR loss kept 2160p. The menu sweep checked 88 focus positions at each of 960, 1280, 1920 and 3840 pixels wide in English and Spanish. No focused row overflow was observed.
- Device checks pending: resume after changing display mode with a list open, verify saved selection after restart, confirm audio and quality shortcuts return to video, screen reader speech, manual override, UHD adaptation and actual HDR output. Host checks do not establish TV latency or decoder support.
- Checks on the maintenance branch: `npm run check` passed 343 tests, type checks, lint, documentation and bundle generation (217,476 bytes). The manual skip test now waits for the prompt instead of sleeping for 10 ms. `python3 tooling/test-release-promotion.py` passed the full scenario set. Rust formatting, release Clippy with warnings denied and all 68 tests in both debug and release passed. No APK build or ARM device run in this pass.

### Quality list without an Automatic entry (2026-12-20)

`c116f0f` put a first "Automatic · 2160p" entry back into the quality list. The owner had decided on numbers only. With no level chosen, the quality row and the player menu read "4K (2160p)" while the list checked "Automatic · 2160p", which was reproduced in headless Chromium.

- **Owner decision.** Remove the entry.
- **Display.** With no level chosen, the range still follows the physical output. The row, the player menu subtitle and the list all show that output level, and the list checks it.
- **Unknown output mode.** The row reads Automatic and the list has no check.
- **Trade-off.** Once a level is chosen, it stays the ceiling even if the TV later changes its output mode. The player still adapts below it.
- **Kept from `c116f0f`.** Output tracking including 4K and 8K, width-equal HDR substitution, focus reconciliation when HDR availability changes, the listbox semantics, the direct list shortcut and the promotion test split.
- **Checks.**
  - The navigation test expects twenty numbered entries with exactly one selected, the one the row shows.
  - The audit test covers SDR and HDR lists and the old `screen` value.
  - The HDR-change test keeps focus and the stored value across HDR loss and return, without an Automatic step.
  - `npm run check` exit 0.

### Player quality and audio controls synchronized (2026-12-20)

Historical behavior below. For the current channel toggle and protected content exceptions see [menu reuse](#menu-reuse).

The owner asked for one quality and one audio state, whether changed in VireoPlayTV or in the player's own settings. Before this change, choosing in the player's Calidad list locked that level for the current video only, while the VireoPlayTV maximum stayed different. The player's surround toggle did not reach the VireoPlayTV audio format.

**Source.** The TV client's settings module, fetched with the Cobalt user agent: `kabuki.base_cr_ola.en_US.5yARzJ5tBF8.es6.O`, module `m=all`, 4,242,581 bytes, SHA-256 prefix `8fd0e72cc069dd71`. It shows:

- **Quality list.** The list (`uniqueId` `quality-selector`) sends `setClientSettingEndpoint` `PLAYBACK_QUALITY` with `{"quality","formatId"}` JSON, then `POPUP_BACK`. The player applies it as a locked range.
- **Remote control.** It sends the same setting with a bare level name.
- **Surround toggle.** The audio panel (`audio-overlay`) sends `USER_AUDIO_51_PREFERENCE` with `boolValue` and then reopens the panel with `openClientOverlayAction` `CLIENT_OVERLAY_TYPE_AUDIO`.
- **Quality row.** The `playback-settings` panel builds its Quality row with a `VIDEO_QUALITY*` icon from the playing level.
- **Dispatch.** Every one of these passes through the client's `resolveCommand`, which `TvCommandAdapter` wraps.

**Behavior.**

- **Quality row.** The player's Quality row shows the stored VireoPlayTV maximum and opens the VireoPlayTV list. The separate Calidad máxima row is added only when the panel has no Quality row.
- **Player quality list.** It has no Automatic entry, because the VireoPlayTV quality is a maximum that already adapts. It checks the stored level, or else the highest offered level below it, which is the one that plays. Choosing a level stores it as the VireoPlayTV maximum through the validated `ui.setChoice` command. Only `POPUP_BACK` reaches the player, so VireoPlayTV applies the level as a maximum, not a lock.
- **Other level sources.** A level sent as a bare name or as JSON is stored the same way. A level VireoPlayTV does not name (`auto`) stays with the player.
- **Surround toggle.** On stores E-AC-3 5.1 and off stores Opus 2.0 at the highest bitrate. The setting still reaches the player, so the current video switches as the player allows. The panel reopens only after the value is stored, and then shows the VireoPlayTV format with the matching checkbox. With the video's original audio, the toggle shows the player's own state.
- **Validation.** `ui.setChoice` accepts only the two player-menu rows and only values their lists offer on this TV. For example, an HDR form on a TV without HDR is refused.

**Checks.**

- Three new tests in `tests/unit/flux-architecture.test.ts` use the client's command shapes with the real runtime: one quality kept across the row, the player list and remote levels; the surround toggle and audio format kept in step; only listed values accepted.
- `npm run check` exit 0.

**Not verified.** Device behavior needs an engine build: the Quality row opening the list over the video, the player list's check marks, and the surround toggle on a 5.1 video. Independent review was not available; this is self-review.

### 0.1.18 release candidate

Version 0.1.18 maps to Android version code 118. Source changes since 0.1.17:
- The player settings panel shows the quality and audio format with their values ([panel rows](#quality-and-audio-format-in-the-player-settings-panel-2026-12-20)).
- The descriptions say which choices apply from the next video.
- Choices stay stable across display changes and the lists open directly ([output changes](#output-changes-and-playback-shortcuts-after-0117)).
- The quality list has numbered levels only ([no Automatic entry](#quality-list-without-an-automatic-entry-2026-12-20)).
- The player's quality and surround controls and the VireoPlayTV choices stay in step ([sync](#player-quality-and-audio-controls-synchronized-2026-12-20)).

Release validation requires a gold ARMv7 APK and verification of its signature and version, followed by device checks on TV:
- the player's Quality row opening the VireoPlayTV list over the video;
- the check marks in the player's own quality list;
- the surround toggle on a 5.1 video;
- the quality ceiling on a slow network;
- the HDR entries on HDR and SDR displays.

## Playback output and quality policies

This supersedes the player control synchronization notes for 0.1.18. The old tests expected preference-based subtitles and check marks, so they missed disagreement with playback. Keep the original player controls and offer separate preference shortcuts.

Host coverage includes command forwarding with format IDs and Auto, policy selection, unavailable preferred levels, rebuffer fallback, ambiguous itags, mismatched decoder size and audio route changes. The Java harness uses stand-ins. Patch application alone does not compile Cobalt.

Device checks pending on a build containing patch 0011:

1. Use the same title on 1080p and 2160p output. Compare Auto, Best available and a preferred level above the title maximum. Restart and verify persistence. Check the native player selector still has Auto and the selected variant. Throttle playback and check recovery and the next title.
2. Compare the stream dimensions and exact stats itag to the current title. Offered heights describe the response. FPS and bitrate are format metadata. Check decoder transfer on SDR, PQ and HLG against Android media metrics and verify HDR separately on the display. Only count 4320p when a real stream reaches that resolution.
3. Compare stereo, DRC and multichannel tracks against AudioTrack and the receiver. Change routes, switch titles and pause. Unavailable fields should stay unknown. Repeat with and without a signed-in session.

## Playback recovery and format preferences

Follow-up to [playback output](#playback-output-and-quality-policies), after 0.1.18. The previous tests started rebuffering after progress, and the surround test expected an unrelated codec change. New host regressions reproduce the AAC override, loss of a distinct audio variant, and failure to probe PQ without an HDR label.

- The player surround command changes channels only. Test AAC → surround → stereo and confirm AAC returns, including after restart. Test independent bitrate changes, language fallback, normal, DRC, VB (voice boost) and AD (description) variants. Role detection needs explicit metadata. Verify the service actually supplies those flags on TV. Preserve opaque variant tags. Eight channels alone neither establishes speaker layout nor guarantees receiver output.
- FPS preference is a soft limit on levels with known video variants. Mixed levels over the limit and unknown rates do not qualify. If none qualify, retain normal quality selection. Verify Auto, 24, 30 and 60 at identical display modes. Check actual FPS independently of display refresh. Test PQ and HLG with and without an HDR label, plus unsupported formats.
- A fixed app request gets a single 8-second observation. On no progress, no reported frames with low readiness, or over 10% drops across at least 120 frames, request adaptation for the session. Later play, stall or rate changes can arm another observation while fixed. A waiting event after progress still releases the range directly. Pause, seek, background, unbind and teardown cancel observation. Thresholds are provisional. No periodic polling or stream reload. Native manual selections remain with the player.
- At [Cobalt 27.lts.30](https://github.com/youtube/cobalt/tree/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/android/shared), media_codec_decoder.cc ignores transient codec error callbacks and reports non-transient failures. media_get_video_buffer_budget.cc already budgets by resolution and bit depth with a runtime cap. Keep ownership there. The signed stream backoff rule is separate from transport retry. No CDN substitution, codec recreation or heap overrides in the bundle. See [MediaCodec exceptions](https://developer.android.com/reference/android/media/MediaCodec.CodecException) and [frame counters](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/getVideoPlaybackQuality).
- Host validation uses npm run check, Rust release tests, release Clippy with warnings denied, formatting and a browser focus traversal at 960, 1280, 1920 and 3840 pixels in English and Spanish. Hardware pending. Compare the same titles, ABI, build flavor, output, speed and network against 0.1.18 on both TVs. Record first frame, drops, buffering, peak PSS and A/V sync at 1× and 2×. Repeat with and without sign-in and filtering. Verify recovery preserves position, audio and the next title preference.

## One quality and one audio list restored (2026-12-20)

Owner review of `b6a319d` and `2a14eb3` found three changes against earlier owner decisions. The other session's re-audit confirmed them. The owner kept the technical work: recovery, FPS limit, HDR by transfer, channel-only surround, playback report and patch 0011.

- **One quality.** The separate "Quality mode" row and its Best available value are removed. A stored `maximum` from an unreleased build reads as Auto.
  - The player's Quality row again shows the saved level and opens the VireoPlayTV list.
  - The player's own list has no Automatic entry and checks the saved level, or the highest listed level below it.
  - Unlike 0.1.18, a row keeps the player's own command, so `b6a319d`'s format-ID handling stays. The level a row names, with HDR from its title, is saved through `ui.setChoice`.
- **One audio list.** The separate Channels, Codec and Bitrate rows are removed. The surround toggle still saves channels only, through `ui.setChoice` with `smartSpeed.audioChannels` (stereo or 5.1). Channels have no list of their own. The toggle again shows the saved channels and reopens after the value is saved.
- **Plain text.** The playback report reads "Se reproduce · Imagen · En este vídeo · TV" and "Se reproduce · Sale · En este vídeo", without decoder or AudioTrack terms.
- **Checks.**
  - Rewritten sync tests cover: the Quality row, the list without Automatic, exact-format forwarding, remote levels, HDR from a row title, the surround toggle keeping the codec, and refused values.
  - `npm run check` exit 0 with 355 tests. Rust release 70 tests, Clippy and format passed. `tooling/test-native-java-logic.py` passed.
  - Patch 0011 is still not compiled. Independent review was not available.

## TV Material 3 settings lists (2026-12-20)

- **Why.** Owner review: the menu was not organized and its controls did not follow one rule. Some values were lists and others were changed with Left and Right. Per-channel switches looked like actions and showed no state. Information appeared only in toasts. Rows that depend on a switch stayed active while it was off. "Reset settings" acted on one press. The order of rows came from two files and a list of rows to put first.
- **Reference.** Google TV settings use list items with a switch, or a list with radio buttons for every other value; they have no Left and Right value steppers. Sizes come from androidx `tv/tv-material` at commit `9ca0b820a58815a9780e676aff48e9aa268174fa` (`tokens/SwitchTokens.kt`, `RadioButtonTokens.kt`, `CheckboxTokens.kt`):
  - switch: 40 × 24dp track, 1.5dp outline, 12dp handle off, 18dp handle with a 12dp check icon on;
  - radio button: 20dp ring of 2dp;
  - checkbox: 18dp box, 2dp outline, 2dp corners;
  - disabled content: 0.38 opacity.
- **Behavior.**
  - Every value is a list with radio buttons, including numbers: speed, caption size and colors, watched percentage, dim and pause delays, codec, language, menu language and each skip category. The list opens on the stored option. Choosing it again writes nothing.
  - Side menu entries are one list of checkboxes. Each OK toggles one entry and the list stays open. This replaces five separate rows; the stored setting is unchanged.
  - One layout (`MENU_LAYOUT` in `modules/interface/flux-ui.ts`) orders pages, sections and rows. It replaces `LEADING_ROWS` and `mergeItems`. Each page has section headers, for example FluxShield: Ads, Home and feeds, Prompts, Channels, Rules.
  - Per-channel actions are drawn as switches with the current channel's state: speed for this channel, hide this channel, skips on this channel. They are disabled while no channel is known.
  - Information rows show their text under the label, read when the page opens: playing video, audio in this video, rule version, time saved.
  - Rows whose switch is off are disabled. They are dimmed and show the reason; OK does nothing.
  - Restore settings, Reset settings, Show hidden channels and Clear playback history ask Cancel or Confirm first, with Cancel focused.
  - Left returns one level, as Back does.
  - The main menu summarizes FluxVideo with the quality, FluxAudio with the format and FluxUI with the menu language.
- **Bugs fixed.**
  - FluxDisplay read On whenever "Dim while watching" was set, even with frame rate matching off.
  - "Rule version" and "Show hidden channels" said "Requires FluxShield", but neither depends on it.
- **Checks.**
  - `npm run check`: 357 tests passed.
  - New `tests/unit/flux-menu-layout.test.ts`:
    - every runtime row is placed once, and the layout names no missing row;
    - no row is a stepper;
    - Cancel and Confirm work as described above;
    - a per-channel switch shows its state;
    - the FluxDisplay summary regression.
  - The menu, list, checkbox, confirmation, scroll and dependency tests in `tests/unit/flux-architecture.test.ts`, `flux-ui-menu-audit.test.ts`, `flux-ui-scroll.test.ts`, `flux-ui-css.test.ts`, `channel-actions.test.ts` and `tests/regression/native-services.test.ts` were rewritten for lists in place of Left and Right.
  - Headless Chromium at 1920 × 1080, in Spanish: main menu, FluxShield (on and off), a radio list, the checkbox list, a confirmation and FluxVideo. No console errors.
- **Pending on the TV.**
  - Physical remote: Left goes back, lists open on the stored option, and the checkbox list stays open.
  - Legibility of disabled rows at a distance.
  - TalkBack reading the lists.

## TV Material 3 list items, skip button and share dialog (2026-12-20)

- **Why.** Owner request: review the whole interface, not only the menu, against current Google TV design. The surfaces reviewed were the panel rows, the player HUD, action messages, the skip prompt, the clock, the share QR dialog and the dim layer. Three differed from the official components.
- **Reference.** androidx `tv/tv-material` at commit `9ca0b820a58815a9780e676aff48e9aa268174fa`:
  - `ListItemDefaults.kt` (SHA-256 `2996de0d8cfd2172e014f98e0cf906a356bc53a29347efa2e7e801d519bb8639`, the same file read on 2026-12-19): transparent container, inverse surface when focused, 8dp corners, 16 × 12dp padding, 8dp between leading, text and trailing content, 48dp one-line and 64dp two-line minimum heights, 1.05 focus scale.
  - `ButtonDefaults.kt` (SHA-256 `dc7340810162876ff803de00ff37b4fc312f7bad5c17fffd7a1045a573c2e0b3`): pill shape, surface variant and on surface at 80% at rest, on surface when focused, 1.1 focus scale.
- **Changes.**
  - Panel rows are list items with these values. Before, they used a tonal card at rest, 16dp corners, 7 × 13dp padding and a 1.03 scale. The unused `--vf-card` color is removed. The scroll bar moved 1.6dp to the edge so a scaled row does not touch it.
  - The skip prompt uses the button colors at rest and a 1.1 scale. The system reduce-motion preference now also stills it.
  - The share QR dialog had fixed 28px text and a 328px code. It now uses the shared base unit (1em = 16dp), so it keeps its proportions at 720p, 1080p and 4K.
- **Reviewed and unchanged.**
  - HUD, clock and action message: inside the overscan margins, and text is rewritten only when it changes. tv-material has no snackbar, so the action message keeps its pill shape.
  - Dim layer: opacity on one element without children. Cobalt's `cobalt/doc/clients_performance_guide.md` (27.lts.30) warns only about opacity on subtrees.
  - ClearView observers are bounded: an IntersectionObserver per card, a capped queue, and no repeated document scans.
- **Checks.**
  - `npm run check`, with two new tests in `tests/unit/flux-ui-css.test.ts`. Both fail on the previous stylesheet.
  - Headless Chromium at 1920 × 1080: menu, FluxShield, the HUD with the skip prompt, and the share dialog. No console errors.
- **Pending on the TV.** Row spacing and focus scale seen from a distance; frame cost of the focus animation is not measured.

## Device ABI check on onn 4K Pro (2026-12-20)

- **Why.** Owner report: on the onn 4K Pro, apps packaged only for `arm64-v8a` fail to install with "device not compatible". Question: is a 64-bit VireoPlayTV APK missing?
- **Evidence.** Owner ADB on the onn 4K Pro (Amlogic S905X5M, Android 14, the TV B of [the 2026-12-15 device tests](evidence/2026-12-15-device-tests.md)):
  - `getprop ro.product.cpu.abilist`: `armeabi-v7a,armeabi`;
  - `ro.product.cpu.abi`: `armeabi-v7a`;
  - installed `com.reiniertutoriales.vireofluxtv` 0.1.18 (versionCode 118, minSdk 24, targetSdk 36): `primaryCpuAbi=armeabi-v7a`.
- **Result.** The 64-bit chip runs a 32-bit-only Android user space, so the device rejects arm64-v8a APKs. The published ARMv7 APK is the one this device can install. An ARM64 APK matters only for devices whose user space is 64-bit only. The update check already keeps the installed ABI (patch 0004 `vireofluxPackagedAbi`).
- **Checks.** Documentation only: `npm run verify:docs`. No engine build.

## Black video closed (2026-12-20)

- **Owner report.** With the current APK on the owner's TVs, FluxShield blocks ads and videos start without a black screen.
- **Effect.** The black-video device gate in [PENDING-WORK.md](PENDING-WORK.md) is closed. The hypotheses in [FluxShield TV coverage](evidence/2026-12-08-fluxshield-tv-coverage.md#3b-black-video-with-fluxshield-on-the-players-preroll-check) and the "Black video: cause open" note in this file are historical: they describe earlier builds, not the current one.
- **Checks.** Documentation only: `npm run verify:docs`.

### 0.1.19 release candidate

Version 0.1.19 maps to Android version code 119. Source changes since 0.1.18:
- Patch 0011 and playback recovery: native format selections are kept, playback recovers from stalls, and audio and frame rate choices stay independent.
- One quality and one audio format list, shared with the player's own controls ([one quality and one audio list](#one-quality-and-one-audio-list-restored-2026-12-20)).
- The settings menu is rebuilt as TV Material 3 settings lists: switches and lists of options only, sections, disabled dependent rows and confirmations ([settings lists](#tv-material-3-settings-lists-2026-12-20)).
- Panel rows, the skip prompt and the share dialog follow TV Material 3 list item and button values ([list items](#tv-material-3-list-items-skip-button-and-share-dialog-2026-12-20)).

Build review before dispatch (cobalt-engine runs on `main` from 2026-12-18 to 2026-12-20, `android-arm` gold `full-apk`):
- Each finished in one segment: 65 to 96 minutes of build after about 8 minutes of dependency sync.
- sccache served 29,041 to 29,056 of 29,056 compiler calls from the GitHub Actions cache (99.95 to 100%).
- Siso ran up to 2,048 actions at once on the 4-CPU runner, so local parallelism is not the limit. About 28,000 cache reads took about 60 minutes (about 8 per second); linking `libchrobalt.so` took 8 to 10 minutes.
- Possible later improvement, not applied: keep the build directory between commits so that unchanged objects are not read again from the cache. It needs its own change and measurement: cache size limits, invalidation when `upstream.lock` or a patch changes, and a clean-build fallback.

Release validation requires a gold ARMv7 APK and verification of its signature and version. The owner then uses it on TV; problems found are reported and fixed.

### 0.1.27 release candidate

Base `20df62a` includes #238 and #239. The signed rules channel carries generation `1798308291`. The APK build and device checks are pending.

- Build `android-arm` gold `full-apk` from the integrated commit. Patches 0001 and 0026 changed, 0030 to 0033 are new, and the native content filter changed, so the engine must be rebuilt. Verify version 0.1.27 (127), package and signing certificate.
- TV checks follow publication. Install over 0.1.26 and check that preferences and sign-in survive, then startup, playback, quality, history, resume point and ad blocking.
- Then the [closed faults](#open-faults-closed-2026-12-26), the [channel playback](#playback-that-stays-in-the-channel-2026-12-26), the [telemetry changes](#complete-telemetry-inventory-2026-12-26), [ads joined to the video](#ads-joined-to-the-video-2026-12-26) and the [second media server](#second-media-server-2026-12-26).

### 0.1.26 release candidate

Base `c45621c` includes #236. The signed rules channel already carries generation `1798254701`. The APK build and device checks are pending.

- Build `android-arm` gold `full-apk` from the integrated commit. Patches 0023 to 0029 and the Rust toolchain changed, so the engine must be rebuilt. Verify version 0.1.26 (126), package and signing certificate.
- TV checks follow publication. Install over 0.1.25 and check that preferences and sign-in survive, then startup, playback and ad blocking.
- This is the first build [without the Google Play services libraries](#google-play-services-libraries-and-client-hints-2026-12-26): check sign-in, phone pairing and voice search.
- Check the [menu cards](#fluxui-cards-icons-color-and-motion-from-material-3-2026-12-26): icons, reading distance, colors and smoothness. Then the [engine fixes](#engine-tools-and-dependency-review-2026-12-26): leaving before the app loads, and AAC sound after an early seek.

### 0.1.25 release candidate

Base `daee73e` includes #234. The signed rules channel already carries generation `1798122434`. The APK build and device checks are pending.

- Build `android-arm` gold `full-apk` from the integrated commit. The patches and the native content filter changed, so the engine must be rebuilt. Verify version 0.1.25 (125), package and signing certificate.
- TV checks follow publication. Install over 0.1.24 and check that preferences and sign-in survive, then startup, playback and ad blocking.
- Check the redesigned menu, [picture-in-picture and refresh rate](#picture-in-picture-and-settings-that-did-not-act-2026-12-24), and the [updates and support pages](#updates-support-and-creator-pages-2026-12-24).

### 0.1.24 release candidate

Base `6cb86e4` includes #231. The signed rules channel already carries generation `1798050937`. The APK build and device checks are pending.

- Build `android-arm` gold `full-apk` from the integrated commit. Verify version 0.1.24 (124), package and signing certificate before installing over 0.1.23. Check that preferences survive.
- Check TV startup and combined `get_watch` responses for playable videos and intact recommendation tiles.
- Replay the same video with ad fast-forward off and then on. Check that normal playback resumes and the next title starts normally when the player reuses the video element. On protected titles verify mute-only behavior during ads and restored audio afterward.

### 0.1.23 release candidate

Version 0.1.23 maps to Android version code 123. Source changes since 0.1.22:
- Every identifier uses the new name ([rename](#rename-to-vireoplaytv-2026-12-23)). It is a new application for Android: VireoFlux TV does not update to it and keeps its own settings and sign-in.
- The [second runtime audit](#second-runtime-audit-2026-12-23), the [source development review](#source-development-review-2026-12-23) and the [protected title changes](#protected-titles-and-menu-tools-2026-12-23).

The patches and the native content filter changed, so the engine must be rebuilt. Release validation requires a gold ARMv7 APK and verification of its application ID, signature and version. The owner approved publication on 2026-12-23 without a draft first; TV checks follow publication.

### 0.1.22 release candidate

Version 0.1.22 maps to Android version code 122. Source changes since the unpublished 0.1.21 draft (`7a0326c`):
- The [runtime audit fixes](#runtime-audit-fixes-2026-12-22): queue order, hidden channels in search, Screen off between videos, frame-rate fallback and menu corrections.
- The on-screen audio format no longer disappears when one itag repeats across languages or stable-volume (DRC) variants. The player's selected track narrows the match. When only the DRC flag differs, the shared codec and layout are named. Two tests in `native-services.test.ts` fail on the previous code.
- The unified logo in the launcher, FluxUI and Settings.

It also carries the [0.1.21 changes](#0121-release-candidate), which were never published. The engine must be rebuilt. Release validation requires a gold ARMv7 APK and verification of its signature and version. The owner chose on 2026-12-22 to publish without a draft or a TV check first, so the TV checks above follow publication.

### 0.1.21 release candidate

Version 0.1.21 maps to Android version code 121. Source changes since 0.1.20 (`f6cf9c6`):
- FluxShield uses the adblock crate 0.14.0 ([adblock 0.14.0 review](#fluxshield-adblock-0140-and-upstream-review-2026-12-22)).
- A channel row is followed card by card in the client's order, and repeated autoplay is replaced by a fresh card ([fresh autoplay](#fresh-autoplay-2026-12-22)).
- Menu switches for behavior that is always on are removed ([menu review](#menu-review-2026-12-22)).
- Resolution and audio choices stay playable and titles with DRM are left untouched ([resolution and audio](#resolution-and-audio-in-the-tv-client-2026-12-22)).
- oxlint 1.99.0 ([efficiency review](#runtime-efficiency-review-and-lint-update-2026-12-22)).

No engine patch changed. The native content filter changed, so the engine must be rebuilt. Release validation requires a gold ARMv7 APK and verification of its signature and version.

### 0.1.20 release candidate

Version 0.1.20 maps to Android version code 120. Source changes since 0.1.19 (`6a6cff4`):
- Titles with DRM leave quality, HDR, frame rate ceiling, codec, audio track, channels and bitrate to the player, in the runtime and in the native preference filter; the next clear title restores the saved preferences ([protected playback](#protected-playback)). Owner report: free movies with DRM stayed loading once the resolution and audio preferences acted on them, while the ad blocker alone did not affect them.
- Player quality and audio menus are rebuilt from copies, never edited in place ([menu reuse](#menu-reuse)).
- FluxShield uses the adblock crate 0.13.10 (0.14.0 since [2026-12-22](#fluxshield-adblock-0140-and-upstream-review-2026-12-22)), compacts adjacent removals and follows a replaced player root ([matcher and response scan](#fluxshield-matcher-and-response-scan)).
- Format lists of up to 512 entries are read in both layers, and list size is not a protection signal.

No engine patch changed. The native content filter changed, so the engine must be rebuilt. Release validation requires a gold ARMv7 APK and verification of its signature and version. On TV, play a free movie with DRM to sustained progress, then a clear video, and check that the saved quality and audio preferences apply to the clear video.

## Protected playback

Baseline at 6a6cff4 (0.1.19 code). The supplied Android TV capture from 15:44:35 to 15:52:47 contains 90 secure decoder creations (71 VP9 and 19 AV1) and 10 clear ones. The first secure creation at 15:45:00.760 precedes renderer destruction at 15:45:01.451, an unknown session at 15:45:01.658 and the first of 305 key-not-loaded errors at 15:45:13.846. These timestamps establish order only. Neither a forced resolution nor HDMI audio is established as the trigger. The mixed workload averaged 67.3% process CPU across 84 readings and 423.8 MiB PSS across 15 samples.

The same app process logged 2,200 MEDIA_CODEC_NO_KEY retries (799 audio, 1,401 video). These are retry messages, not separate license failures. Pairing CreateVideoMediaCodec and MediaDecoder creation by worker thread showed use_dual_threads=false on all 90 secure video creations. [Cobalt decoder initialization](https://github.com/youtube/cobalt/blob/bfcce9d/starboard/android/shared/media_codec_decoder.cc#L248-L250) requires dual threads for the optional key-state wait. Switching that flag alone would not select this path. Compare the same title and resume position before and after, including decoder teardown times and playback progress through the first two minutes.

Host regression coverage for early protection. A matching player response can carry protection only in `streamingData.formats` and disappear before loadedmetadata. The native preference planner now checks that list as well as `adaptiveFormats`. The runtime records the signal on route synchronization before the media element is ready. Both regression cases failed on d435022 and passed locally with the changes (375 runtime suite tests and 72 Rust tests each in debug and release). Clippy, formatting, host ABI and Android ARMv7 and ARM64 link checks passed (22 exports). Repeat the protected movie and then a clear title on Android TV to verify sustained progress, decoder lifecycle and preference restoration. The capture alone cannot establish causality.
The runtime follows [Encrypted Media Extensions](https://www.w3.org/TR/encrypted-media/) signals and matching response metadata. It remembers protection across player retries, releases an existing app range once per player, cancels range recovery and leaves automatic track selection and the player's format controls alone. An attached MediaKeys object also leaves selection to the player. Format list size is not a protection signal: a clear title with many dubbed audio tracks can exceed 128 formats, so every entry is checked for `drmFamilies` (2026-12-21; `tests/unit/media-session-binding.test.ts` oversized list case fails on the previous rule, which treated a 200-format clear title as protected and dropped the quality preference).
- **Format list bound (2026-12-21).** The format readers for HDR level, FPS ceiling, original audio and the playback report, and the native per-title filter in `engine/content-filter/src/codec.rs`, skipped any list over 128 entries; the native filter also skipped lists over 128 KiB. A clear sample response from the service measured 26 formats at about 1.6 KB each, so the byte bound cut near 80 formats. Both layers now share a 512-entry bound, and the native list byte bound is the 512 KiB response bound. Over the bound, a list is left untouched (not treated as protected). Host evidence: the TypeScript large-list case (300 formats, Auto with Prefer HDR selects `hd1080` and audio formats are read) and the Rust case `a_large_clear_list_is_still_planned` (300 formats of about 1.6 KB) fail on the previous bounds and pass now. Worst case measured on the x86 host: 510 audio formats planned in 1.3 ms; ARM timing not measured. The 128-entry bounds on player audio tracks and popup rows are unchanged, since they count languages and menu rows, not formats. Dubbed format counts on Android TV are not measured: the service required sign-in for a dubbed sample from the host. No change to license handling, decoder security, display matching or the native filter.

Host regressions in media-session-binding.test.ts and flux-architecture.test.ts cover early and late signals, previews, range release, menu forwarding and saved choices. Six signal cases failed before the change. After the change, npm run check passed all 367 tests, type checking, lint, documentation checks and bundle generation. On device, repeat the three affected titles with identical settings, output and connection. Verify first picture, sustained playback for two minutes, seek, resume, then a clear music video with saved preferences. Compare secure decoder creations per minute, actual output, session errors, CPU and PSS over equal intervals. Device outcome and resource savings remain unverified.

## Menu reuse

Follow-up to [protected playback](#protected-playback), baseline 809670c. The previous adapter edited reusable playback commands. Two host cases failed before this change. A 2160p preference checked 720p ahead of an available 1080p entry, and an automatic-only list lost its only row.

- Maintain the popup mappings and setting names in core/commands/player-menu.ts. The command adapter handles dispatch and forwarding. Only the three recognized player panels are copied with [structuredClone](https://html.spec.whatwg.org/multipage/structured-data.html#dom-structuredclone), with a 128-row gate. Uncloneable panels pass through. The protected quality and audio selectors pass through unchanged.
- In clear playback a numbered quality is shared. Keep unfamiliar rows and remove the automatic row only when recognized numbered choices exist. Surround changes channels only, preserving codec and bitrate. Avoid rewriting identical channel settings. A preferred language applies to the next title. The saved quality and the actual video size are separate observations.
- Run tests/unit/flux-architecture.test.ts for the reused panels, tests/regression/player-api.test.ts for language changes and tests/unit/media-session-binding.test.ts for protected range release. The full host check passed 370 tests, types, lint and module build. The bundle grew from 235049 to 236002 bytes. No timing benefit measured.
- Device check pending. Open both menus with the remote in both orders, then repeat with a protected movie and return to a clear title. Verify native controls, actual decoded format, track selection, Back, restart persistence and uninterrupted playback. Repeat after switching the FPS preference at the same level.

### FluxShield matcher and response scan

Baseline 2f0acfb. The registry build of [0.13.10](https://github.com/brave/adblock-rust/releases/tag/v0.13.10) passed 69 of the original 70 tests and incorrectly blocked the misleading suffix in [network matcher regressions](#network-matcher-regressions). Retain that boundary check. The rest of the library source matches the verified archive in [notices](../THIRD_PARTY_NOTICES.md). Updated the compatible lock entries for psl 2.1.282, libc 0.2.192 and smallvec 1.16.7 and their development source revisions. No rule generation or signature changes.

- Development review. The matcher at f66b438 adds serialized-buffer ownership support. This application builds from verified text. The 18 side-line commits through 36cecb8 include popup typing and API changes. No popup request type is supplied here. The separate host-key and domain-index branches change data structures and are not part of the release. No unmeasured backport. All eight reference files produced no reviewable change with the upstream rule watch.
- The serde and JSON sources match their development heads. The hash backend changes concern documentation and interpreter builds. No change to signature verification. The active libc-0.2 and smallvec v1 branches match the lock. Reviewed the [FlatBuffers release](https://github.com/google/flatbuffers/releases/tag/v26.12.11) in an isolated host trial. It passed 71 tests but exceeds the matcher's declared 25.x compatibility. The 64-bit scalar alignment check already reports eight bytes on both Android Rust targets. Keep the supported dependency range.
- Response scanning now keeps one pending run per open container instead of a span per item. In a local x86-64 Rust 1.100.1 optimized harness, compare the same bundled rules with empty options on a browse array of 10,000 objects. For 9,000 tiles and 1,000 evenly spaced ad slots (623,001 input bytes), allocator calls during planning went from 20,026 to 13 and cumulative requested bytes from 2,739,424 to 33,088. The resulting size was 594,001 bytes in both cases. These figures exclude input, rules and compaction. They do not measure device PSS or ad coverage.
- Differential check. Compare in-place return lengths and bytes for all 4,096 patterns of 12 kept or removed items in arrays, truncated arrays and objects, plus browse, search and guide fixtures. All 12,291 comparisons matched. The regression in response.rs checks merged runs and cancellation of nested removals.
- Host tests reproduced stale cosmetic results on Back and a missed ad container when a video element survived replacement of its parent. The cached route now cancels pending results. The opt-in ad observer follows the current root on session synchronization and preference changes. Verify on TV with fast-forward on and off, a return from a feed before the next paint, playback volume and rate restoration, protected movies and clear videos. No new polling.

Verification for the matcher update. The signed generation 1797305912 matched the bundled rules byte for byte. The reference extension's master at 5f4b98cf0 differed from 1.78.0 only in browser auto-update behavior. No extension code is shipped. The development report now checks libc-0.2 and smallvec v1 alongside their default branches. Compared 55 of 56 registry source rows against their default heads. The SeaHash upstream returned HTTP 403, and long histories were sampled. A separate registry index check found no withdrawn pins. The advisory scan against 1,666 entries at 0be408651 reported zero vulnerabilities.

Passed 371 client tests, type checks, lint, bundle build, offline watcher tests, 71 Rust tests in each profile, format and Clippy checks, and the Linux module smoke test. The NDK r28 links for armeabi-v7a and arm64-v8a passed export and hardening checks with 22 C functions. Android execution and the complete APK are pending.

## Runtime efficiency review and lint update (2026-12-22)

Baseline f6cf9c6 (0.1.20 source). Owner request: polish the existing client for smoothness, updates and efficiency, without new features.

- **Review, no defect found.** The playback event path (`media-session-binding.ts` to the state machine, SmartSkip, FluxDim, FluxQueue, discovery and the HUD), the remote key listeners, the FluxUI list movement, ClearView's observers and the native response pruner were re-read against the [earlier latency review](#review-before-010-sign-in-guest-mode-ui-and-latency-2026-12-09). The runtime has no interval timer; state updates stop at an unchanged snapshot; the HUD writes only changed text and rests during input; the panel reads layout once per key press; ClearView observes only while on (off by default); the pruner plans ranges and compacts in place. Patch 0004 already skips the load-time bundle evaluation when the document-start script was registered before the page committed (checked by applying 0004, 0006, 0007, 0008 and 0011 to `CobaltActivity.java` at `bfcce9d`). No change was made without a demonstrated cost, and no gain is claimed.
- **Dependency freshness.** `npm outdated` listed one stable update: [oxlint 1.99.0](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.99.0) (`e1be2ed`, published 2026-12-21; peer `oxlint-tsgolint >=7.0.2008`, installed 7.1.2000, the npm `latest`). Lock regenerated with npm 12.2.3; only the oxlint package and its platform bindings changed. Cobalt `27.lts.30`, Rust 1.100.1 and Node.js 26.15.1 are the latest stable; `cargo update --dry-run` locks 0 packages. BUILD.md listed an outdated `oxlint-tsgolint` and is corrected.
- **Checks.** `npm run check`: documentation checks, types, lint (oxlint 1.99.0, no findings), 375 tests in 37 files, bundle 236,148 bytes with sha256 `0b74e7e9…`, the same as before the update. Run with Node.js 22.24.0 on the host, not the pinned 26.15.1. No engine input changed, so no engine build is needed.
- **Next step.** Smoothness on the TV needs device numbers: `tooling/measure-tv-baseline.sh` on the gold APK (cold and warm start, PSS, CPU during playback), plus a description of where the owner sees stutter, before any further optimization.


## FluxShield adblock 0.14.0 and upstream review (2026-12-22)

Baseline f6cf9c6. Owner request: audit FluxShield and the parts around it, adopt available updates, and review upstream development branches for fixes we lack.

- **Matcher 0.13.10 → [0.14.0](https://github.com/brave/adblock-rust/releases/tag/v0.14.0)** (published 2026-12-21, release merge `c69c815`, crates.io archive SHA-256 `1422320b…6ac32b47`, equal to the index checksum). The vendored library is the archive's `src` with one change, the terminal hostname boundary check in `filters/network_matchers.rs`, carried over unchanged; the library manifest differs from the archive only in the version. Relevant upstream changes: domain hashes for `domain=`/`from=`/`to=` and cosmetic locations are now confirmed by value, which closes hash-collision matches; comment lines are no longer parse errors. Removed upstream: `$tag`, `Dtd`/`Xlst` request types and internal APIs; none is used by FluxShield or its rules. `Request::new` now rejects a non-empty invalid source URL; patch 0001 passes either an empty string or a valid `https://www.youtube.com` origin (`ResolveSourceUrl`, `IsAuthorizedTvInitiator`), so no request changes path. No FluxShield source change was needed.
- **Boundary correction still needed.** With the override removed, the registry 0.14.0 build fails `bundled_production_rules_verify_sha256_and_filter_pagead` (71 of 72 pass) on the misleading suffix case; with the vendored correction all 72 pass. ADR 0003 updated.
- **Development branches after 0.14.0.** `fix/hash-collisions`, `fix/hostkeys` and `fix/network-domain-collisions` are alternative forms of the value comparison that 0.14.0 already ships; `fix-empty-strings-sharing` (`447bd1a`) saves a few bytes per empty string in serialized engines, which FluxShield does not use (it builds from verified text); `improve-domain-test-coverage` adds a test only. Nothing to backport.
- **Host measurements (x86-64, Rust 1.100.1, release, LTO).** Stripped module: 3,413,520 → 3,401,176 bytes. Packaged rules, 200 engine builds and 5,000 rounds of the coverage requests per sample, 21 samples, three interleaved runs: build 21–22 µs and lookup 1.7–1.8 µs per request in both versions, within noise. No speed gain is claimed.
- **Upstream watch scope (ADR 0006).** Unchanged: the watcher keeps tracking every YouTube service (owner decision, 2026-12-22). Against the live reference lists of 2026-12-22, `check` reports no change (48 rules, 5 keys).
- **Feature providers.** SponsorBlock, SponsorBlockServer and DeArrow heads after the reviewed revisions carry mobile-site fixes, server tests and a URL start-time parser FluxSkip does not use; DeArrowThumbnailCache is unchanged. The reviewed revisions in `check-upstream-versions.py` move to the current heads.
- **Other dependencies.** sha2 0.11.3, ed25519-dalek 3.0.0, serde 1.0.230 and serde_json 1.0.157 are the latest stable; `cargo update --dry-run` locks 0 other packages.
- **Checks.** `cargo fmt --check`; `cargo clippy --locked --release --all-targets -- -D warnings`; `cargo test --locked` and `--release` (72 each); `tooling/check-content-filter-module.sh` on x86-64 (22 exports, hardening, C++ smoke test); `npm run check`. The Android ARMv7 and ARM64 links run in CI (`content-filter-native`); no NDK on this host. Rules and signatures are unchanged. The native module changed, so the engine must be rebuilt; on TV check blocking, the masthead and ad tiles, and playback with FluxShield on and off.
- **Live rule audit.** Every network rule, `!vf-prune` path and cosmetic rule was checked against the live TV client in the cloud ([evidence](evidence/2026-12-22-fluxshield-live-rule-audit.md)). Four network rules and twelve prune targets act on observed traffic. The rest were not observed in a guest session without playback and are kept. The four `@@` exceptions have no effect with the bundled list and stay as guards. Nothing was removed. The four observed blocked requests were added to `tests/fixtures/network-coverage.tsv` (72 Rust tests pass).

## Menu review (2026-12-22)

Owner request: check that the settings menu works and remove what makes no sense. Owner rule: behavior that is already implicit in the client is not a menu option, and rows are not kept disabled. Baseline: PR 217 head (`4935be3`), which already removed the four manual FluxDiscovery actions.

- **Method (static).** Every row of the 12 pages was traced to the code that applies it. No row was broken. The rows below only switched on behavior that is harmless or neutral at its initial values, gated other rows, or repeated information shown elsewhere.
- **Removed, behavior now implicit.**
  - FluxDiscovery page: "Fresh autoplay", "Local playback history" and "Avoid repeats". Fresh autoplay always runs; local history always records plays after 30 seconds and counts a repeat within 7 days (`REPEAT_DAYS` in `modules/interface/flux-discovery.ts`). "Clear playback history" moves to FluxUI → Saved settings. Settings fields `ui.freshAutoplay`, `ui.discoveryEnabled` and `ui.discoveryDays` are dropped on load.
  - "Custom speed" (`smartSpeed.enabled`). The speed module always runs; at its initial 1× default with no channel speed it changes nothing. Default speed, channel speed and pitch are no longer disabled rows.
  - "Caption style" (`captions.enabled`). FluxCaptions applies the style once any value differs from the initial values (`DEFAULT_CAPTION_STYLE`); at those values the player's own style stays. Stored custom values now apply, also where the old switch was off.
- **Removed, no use.** "Playback info" toggled the player's own stats panel; "Playing video" and the on-screen resolution already report what plays. "Time saved" counted only since the app opened and was never stored; its counter and the internal `trackSavedTime` field go with it.
- **Leftover text.** "Clear discovery history" is now "Clear playback history". Unreachable strings go: seven audio `value.*` names, the speed, captions and discovery prerequisites, the removed rows' text and the empty section titles.
- **Kept.** FluxShield, Skip segments and Clear titles stay as switches: they turn on ad blocking or opt in to external community services (ENGINEERING-GUIDE). Match frame rate changes the display mode. Every other row is a real choice or action.
- **Checks.** `npm run check`: docs and locks, type check, lint, 372 tests, bundle. The menu audit test checks that the removed rows have no place and that speed and caption rows are never disabled; the captions test checks that the initial values leave the player's style and any change applies. Device check pending: menu pages, caption style on a captioned title, fresh autoplay with history across a restart.

## Resolution and audio in the TV client (2026-12-22)

Owner request: run the client in the cloud and check that resolution and audio settings work on clear titles, while protected titles keep the player's own parameters.

- **Method.** The live `https://www.youtube.com/tv` client (player `e03ac44d`, guest) ran in headless Chromium with a TV user agent, the product bundle and a simulated 2160p SDR device. Settings were changed through the VireoPlayTV menu with the D-pad. Google refused live player requests from this network with an automated-query page, so player responses and media were local fixtures. Each player response passed through the compiled Rust filter. Results come from the decoded frame height and the player's active itags.
- **Works on clear titles.** Auto, 2160p, 1440p, 1080p, 720p, 480p and 360p each decoded that height, during playback and on the next title. VP9 changed itag 399 to 248. Opus high played 251. The audio-only Music title followed the audio setting. A `/shorts?v=` link opens the watch route and follows the settings. Response-level checks with every decoder allowed kept 140 for AAC, 380 for AC-3 and 328 for E-AC-3. Without a decoder, each choice kept a playable stereo track.
- **Fixed: Opus low bitrate never started.** The filter left only itag 249, which the TV player's itag table does not contain. The filter now keeps a preference only when a listed itag matches (`PLAYER_AUDIO` in `codec.rs`), so 250 plays. This needs a new engine build.
- **Fixed: a fixed level that cannot load blocked the title.** The player fell back from 2160p to 1440p, the reload started a new session, and the runtime forced 2160p again without end. Adaptive state now belongs to the title. If a source has no metadata after 8 seconds, the fixed request is released. With 2160p media delayed by 6 seconds, playback started at 1440p after 10.9 seconds and continued.
- **Fixed: a protected title started at the previous title's level.** The range is now released when the response arrives, before the first media request. A clear title then receives its range at the same point and starts at the saved level without a source reload.
- **Protected titles.** The filter left every format in place for each audio preference. The range was `auto` from the first request, and saved settings returned on the next clear title.
- **Checks.** `npm run check`: 374 tests. Rust: format, Clippy and 73 tests. The two new runtime tests fail on the previous runtime.
- **Not covered.** Real protected playback, HDR, AVC, AAC, AC-3 and E-AC-3 decoding, live streams and Shorts opened from a shelf need the TV. Responses marked as live content keep their full format list; only the resolution applies there.

## Runtime audit fixes (2026-12-22)

Baseline 970a75f. Owner request: audit the 0.1.21 draft while it runs, then fix every finding and document it.

- **Method.** The bundle of the 0.1.21 draft APK ran in headless Chromium with an emulated native bridge and the Rust filter compiled for the host. One set of runs used local fixtures; another loaded the live `https://www.youtube.com/tv` client as a guest. Real media hosts were not reachable, so playback used local WebM files.
- **Fixed: a queue of several videos played only the last one.** On the live client the route and the player's video id change while the element still holds the finished video. Each new session saw `ended`, closed at once and opened the next entry: three queued videos opened in about 0.1 seconds. `MediaSessionBinding.bind` no longer reports a phase for media that has already ended. On the live client the first queued video now opens and the others wait.
- **Fixed: a hidden channel stayed in search.** The packaged rule read `tileRenderer`, and a live search response carried only `lockupViewModel` cards. A second rule reads the channel entry of their long-press menu. On a captured response of 68 cards with 7 from the hidden channel, 61 stayed and no mention of the channel was left. Bundled list generation `1797979006`, 7188 bytes, grammar 3.
- **Fixed: Screen off ended with each video.** The black layer now stays while another video follows. If none plays within 60 seconds (`BLACK_SCREEN_WAIT_MS`), the picture returns. A key still wakes it at once.
- **Fixed: frame-rate fallback.** Without the player's own FPS figure, the rate came from the median of three intervals. Media times rounded to the millisecond made 30 fps read as 30.303 and 60 fps as 58.824. The rate is now the mean of 12 intervals without outliers, set to the standard rate within 1%. Limit: 12 rounded intervals cannot separate 59.94 from 60, or 23.976 from 24. In one run a 60 fps file asked for 59.94. The player's figure, used first, has no such limit.
- **Added: queue rows.** FluxPlayback → Queue shows the next three videos and how many more wait, and "Clear queue" empties the list after a confirmation. Titles come from the card on screen when the video is queued; without a card the row shows the id. Information rows are now read again after an action that keeps the panel open.
- **Added: notice after an automatic skip**, with the segment category.
- **Player menu.** "Next in queue" and "Undo skip" appear only when they have something to act on.
- **Text.** "Play next" now confirms that the video plays after the current one. Showing one hidden channel again reads in the singular. The preferred quality description is shorter.
- **Removed.** The bridge guard key `autoFrameRateEnabled`, which no native code reads; `FluxUpdate.canInstallFromWeb`, used only by a test; the `display.restoreOnExit` setting, which had no menu row (the rate is always restored); the segment `actionType` field, always `skip`; and misplaced comments.
- **Kept.** The quality list still has no Automatic entry, by [owner decision](#quality-list-without-an-automatic-entry-2026-12-20). Test-only accessors stay, as [decided on 2026-12-07](evidence/2026-12-07-host-audits.md).
- **Checks.** `npm run check`: documentation checks, types, lint, 381 tests, bundle. Rust: format, Clippy and 74 tests. The new or changed tests for the queue, black screen, frame rate, player menu, skip notice and hidden channel were run against the previous code and fail there. In Chromium: menu rows, choices, D-pad, skips, queue, hidden channel, frame rate and Screen off with the new bundle. Run with Node.js 22.24.0, not the pinned 26.15.1.
- **Pending.** The engine must be rebuilt to carry the bundle and the bundled list. The signed rules channel serves generation `1797979006` since 2026-12-22. On TV: a queue of three videos, a hidden channel in search, home and suggestions, Screen off across autoplay, and Match frame rate at 30 and 60 fps.

## Second runtime audit (2026-12-23)

Baseline 76d33ea. Owner request: audit the client again while it runs, then fix what fails, update every dependency and remove excess work without losing function.

- **Method.** The same host setup as the [first audit](#runtime-audit-fixes-2026-12-22): the bundle in headless Chromium with an emulated native bridge, the Rust filter compiled for the host, local fixtures and the live TV client as a guest. CPU figures use a 4x slowdown on an x86-64 host. They show proportions, not TV timing.
- **Fixed: a queue started from Home could not be played.** The only control that opened the next entry was in the menu of a playing video. The same gap left the viewer stuck when a queued video was unavailable: the live client shows its error page, sends no media event, and offers only Back. FluxPlayback → Queue now has "Play queue", which opens the next waiting video in both cases.
- **Fixed: the queue stopped accepting videos.** The limit of 100 also counted videos already played, and a refused video gave no message. At the limit the oldest played entry now gives way. A waiting entry is never dropped, and a full queue says so.
- **Fixed: the count after "Add to queue"** included videos already played. It now counts the waiting ones.
- **Added: rule for the older mid-roll request.** One of seven live player responses carried an ad schedule: a pause placement whose `adBreakServiceRenderer.getAdBreakUrl` was `https://www.youtube.com/get_midroll_info`. The prune rules removed the schedule. The packaged list did not block that address, so a schedule the prune rules missed could still have loaded an ad. `||youtube.com/get_midroll_info` closes that path. "Fast-forward video ads" keeps its exception for it, as for `player/ad_break`.
- **FluxShield on live responses.** 18 responses (3 guide, 2 search, 7 player, 6 browse) kept no `adPlacements`, `adSlots`, `playerAds` or `adSlotRenderer` after pruning. The requests to `initplayback`, `log_event` and `ad_status.js` were blocked. No ad video was served, so blocking one remains a TV check. The client also calls `*-panelresearch.googlevideo.com` and `userpaneltv-pa.googleapis.com`. Their purpose is covered in the [source review](#source-development-review-2026-12-23).
- **FluxShield cost (host, no slowdown, median).** Pruning took 1.31 ms for a 1,047 KiB search response, 0.36 ms for 258 KiB of browse and 0.05 ms for a 49 KiB player response. With the feed options on and 200 hidden channels the search response took 1.70 ms. A network decision took about 2 microseconds. No change was justified.
- **Bundle cost (4x slowdown).** While moving through the live client it used 3.4 ms of 645 ms of script time with default settings and 18.4 ms with every feature on; 0.8 ms in 8 seconds at rest. A key in the open panel took 4 to 18 ms in the handler, most of it style and layout for the new focus, and 16 to 40 ms to paint. No permanent timer or polling was found. No change was justified.
- **Codec and audio preferences on live responses.** On an unprotected title AVC, VP9, Opus and AAC preferences removed only the formats they should and kept every resolution. Four of the seven titles arrived with DRM and two were live. By [contract](#codec-preference-by-player-order-2026-12-13) those stay as the player sends them, so the preference has no effect there.
- **Dependencies.** Updated in their ranges: `psl` 2.1.283, `magic-string` 1.5.3, `tinybench` 6.2.6, `tinyexec` 1.6.0 and `vite` 8.4.5. Their source commits come from the crate metadata and npm provenance. The scheduled [freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/51090940783) of 2026-12-22 found no newer stable Cobalt, Rust, Node, SDK or Actions release. Build Tools, NDK and sccache have newer releases that stay coupled to the next Cobalt update.
- **Checks.** `npm run check` passed (384 tests, Node 22, not the pinned 26.15.1). With Rust 1.100.1: `cargo fmt --check`, clippy with warnings denied and 74 tests passed. The two queue tests fail on the baseline. The harness then ran with the new bundle and filter. Two of its checks failed while several browsers ran at once and passed alone, on the old and the new bundle.
- **Not verified.** A real ad video, HDR, 5.1 audio, refresh rate changes, DRM playback and TV timing.

## Source development review (2026-12-23)

Owner request: read the development branches of every source this product takes code, rules or data from, and apply what solves a problem here.

- **Coverage.** The [freshness run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/51090940783) of 2026-12-22 compares each pinned engine, provider and locked package in `tooling/development-sources.txt` with its development head. The filter list check ran again on 2026-12-23. The deltas of Cobalt and the lists were read, with public work on the same TV client. The deltas of the Rust and npm packages were compared by commit count and use, not read line by line.
- **Added: promotion bar.** The live client script shows `mealbarPromoRenderer` over the video, from the player response `messages` or the watch overlay. No list or rule here covered it. With a bar inserted in a live player response, the client drew it under the old list and did not under the new one. No live response carried one during the review.
- **Added: shopping cards.** The client draws a `timelyActionRenderer` of type `TIMELY_ACTION_TYPE_SHOPPING` over the video. No code was copied. Up next, skip intro and the other types stay. Checked in the Rust tests only.
- **Added: audience measurement.** After its `eligibility_check` probe fails, the client asks `userpaneltv-pa.googleapis.com` for a device token, and uses that host to register the device and log playback. The host is now blocked, and the live client opened and moved between pages without it. The probe is not blocked, because its failure is what starts those requests.
- **Rule list.** Generation `1798020780`, 7993 bytes, grammar 3, with the three rules above and `get_midroll_info`. It needs the owner's signature to reach installed versions.
- **Cobalt 27.lts.** 15 commits follow `27.lts.30`, among them [DRM session provisioning](https://github.com/youtube/cobalt/commit/cffbec935552c07e7d78b9a55c0e8b0ab3ddaedd), [audio focus on Android 7](https://github.com/youtube/cobalt/commit/e6eae6db1a6272e094bfc74f35f542326be53238) and [time zones](https://github.com/youtube/cobalt/commit/c738a27d92c6ef5b3fa56cb224e678a464615126). All eleven patches apply on that head. Not adopted from the branch: none matches a defect reproduced here, and each needs an engine build and a TV check. They arrive with the next `27.lts` release.
- **Cobalt main.** Eight of the eleven patches do not apply. [#14152](https://github.com/youtube/cobalt/pull/14152), [#14554](https://github.com/youtube/cobalt/pull/14554) and [#13848](https://github.com/youtube/cobalt/pull/13848) stay off by default there. [#14636](https://github.com/youtube/cobalt/pull/14636) and [#14637](https://github.com/youtube/cobalt/pull/14637) concern AAudio, which this APK does not enable. The frame-rate changes are already in patch 0010.
- **Other sources.** adblock-rust master equals 0.14.0. SponsorBlock, SponsorBlockServer, DeArrow and DeArrowThumbnailCache have no commit after the reviewed heads. Development commits of build tools do not reach the APK. Library deltas have no linked symptom here, so the stable pins stay.
- **Not solved upstream.** No source reviewed has a fix for ads that return after a while. DRM titles staying with the player is this product's contract, not an open problem.
- **Limits.** GitHub limited page reads: the open adblock-rust pull requests were not read in full, nor were Cobalt #14152, #14554 and #14637 beyond title, area and earlier notes. Real ads and TV playback were not tested.

## Protected titles and menu tools (2026-12-23)

Owner decision: on DRM titles only the blocker acts, and the player picks its own best version, to avoid damage.

- **Fixed: two settings still acted on DRM titles.** Quality, codec and audio were already left to the player. A saved speed and Match frame rate were not: with a 1.5x default and matching on, a DRM fixture played at 1.5x and asked for a display rate. It now plays at 1x with no rate request, a speed chosen in the player stays, and the next clear title gets both settings back. Segment skipping still works there, because it does not touch format or output.
- **Limit.** A film with DRM no longer switches the TV to 24 Hz through this app.
- **Menu tools.** In Chromium, the switches and choices, D-pad, skips, captions, queue, hidden channels, update and sharing checks ran with the new bundle. In the live client the panel opened with its eleven pages, the Shorts option reached the filter and DeArrow titles were requested. Four mismatches came from the host scripts: rows that need their parent option, one that needs a channel, a two-step confirmation and a stored value held under other keys.
- **FluxSkip against SponsorBlock.** The [source configuration](https://github.com/ajayyy/SponsorBlock/blob/master/config.json.example) also defines `mute` segments and `poi_highlight`. In a sample of 1,562 videos from the public API, 5 had a mute segment and 154 a highlight. Mute is not worth its code.
- **Added at the owner's request: jump to the highlight.** FluxSkip has a "Jump to the highlight" switch, off by default. With it on, a video with a community highlight at least 10 seconds ahead shows a button once, after any segment prompt has left the screen. The player menu keeps the same action while the highlight is ahead. "Undo skip" returns to the earlier position. With it off, the request to SponsorBlock is unchanged. Checked in Chromium with a fixture: button, jump, saved switch and the default.
- **Checks.** `npm run check` passed (385 tests). The seven protected playback cases fail on the previous code.
- **Not verified.** Real video in the live client: the build environment blocks `googlevideo.com`. Real DRM, HDR and refresh rate changes need a TV.

## Rename to VireoPlayTV (2026-12-23)

Owner decision: everything uses the new name, not only the label.

- **Renamed.** Application ID `com.reiniertutoriales.vireoplaytv`, repository and update addresses, APK file name `VireoPlayTV-<version>-<abi>-<type>.apk`, native module `libvireoplay_content_filter.so`, bundle, bridge, storage keys and log tags. Older sections of this file and `docs/evidence` keep the names that were current when they were written.
- **Effect.** Android treats it as a new application. An installed VireoFlux TV does not update to it, and settings and sign-in stay in the old application. The APK signing key and the rule signing key do not change.
- **Rule channel.** The manifest header is now `vireoplay-rules 1`, with generation `1798025381` and the same rules. The channel needs the owner's signature after the merge; until then the application uses the packaged list. Versions with the old name reject the new manifest and keep the rules they have.
- **Order.** The repository must be renamed on GitHub before the first release: the updater asks for `ReinierTutoriales/VireoPlayTV` and does not follow redirects.
- **Checks.** `npm run check` passed (385 tests), as did `cargo test --locked` (74 tests) and every `tooling/test-*`. The QR code of the repository link equals the output of the `qrcode` 8 Python library with the same mask.

## FluxShield TV initialization requests (2026-12-23)

On 6afed48 the bundled matcher missed a TV initialization request when the positive oad parameter preceded the client parameter. Generation 1798049240 matches all six orders of the three complete parameters on the existing host, path, request type and source domain. The single signed-list rule retains the playback exception elsewhere and the explicit fast-forward option. It uses positive decimal values based on the captured 3200 and the existing 1 fixture. The meaning of zero is unconfirmed and the rule leaves it alone.

The new native regression failed before the change and passed after it. It checks all six orders, extra parameters, fast-forward, lookalike names, missing or empty values, zero, URL fragments and a different client. All 75 Rust tests passed in debug and release. Formatting, Clippy and the ARMv7 API 24 link and hardening checks passed with 22 exports.

The upstream rule watch found no new reviewable entries. The matcher development head e164df5 adds an empty-domain test and string sharing since 0.14.0. The experimental host and domain hash changes at 694feb1 and f15b312 affect matcher internals and do not address parameter order. The reviewed list heads 6fd6d4e and b58bb1e supplied no replacement TV rule. No compatible lock update was available. The public TV page returned HTTP 403 from the audit host. After signed publication, check the active generation on ARMv7 and replay a previously affected title with fast-forward disabled. Check preroll, a mid-roll boundary, a protected title and normal seeking. Live ad delivery and playback remain unverified.

## Combined watch responses and TV ad playback

Compared the 0.1.20 and 0.1.23 host filters with both APK lists. Each blocked eight of ten fixture requests with the earlier list and ten with the later list. Neither covered reordered initialization parameters before the rule update. These fixtures cannot identify the cause of a device ad.

Generation 1798050937 retains the initialization fix and covers the exact get_watch API endpoint already tracked by the rule inventory. A synthetic combined response passed through unchanged on cd5f369. The updated native rules remove schedules and ad tiles while preserving license metadata, formats and normal tiles. The optional fast-forward mode keeps schedules. TV use of this endpoint remains unconfirmed.

Four runtime cases failed before correction and pass with the updated bundle. An opted-in session can find the TV player by ancestor ID if the standard class is absent. A reused video that resets its rate and mute state during an ad is handled again on synchronization without losing the user's original state. Protected playback only mutes a marked ad and leaves playback speed to the player. A late protection signal releases only a rate still owned by the ad handler. No seeking or extra polling. The signed list can reach installed clients independently. Runtime changes require a new ARMv7 APK.

On device compare the same title, account and settings on both packages. Record active generation, preroll and mid-roll, seek behavior, return to normal audio, and protected playback. Check normal blocking first with fast-forward off, then opt in separately. No live playback claim.

## FluxShield generations, startup race and local counters (2026-12-23)

Owner request: compare the rule generations on both engines and correct the initialization rule, the rule inventory and the startup race, and add local counters. Baseline d3adae3. The owner's original architecture stays: ad blocking does not depend on DRM.

Rule generations from the signed channel, each run on the 0.1.20 engine (adblock 0.13.10) and the current one (0.14.0). Both engines gave the same result in every network and JSON case. They differ only in the manifest they accept.

| Case | 1797305912 | 1797979006 | 1798020780 | 1798025381 | 1798050937 | 1798058124 |
|---|---|---|---|---|---|---|
| Manifest accepted by 0.1.20 | yes | yes | yes | no | no | no |
| Manifest accepted by 0.1.23 and this branch | no | no | no | yes | yes | yes, once signed |
| `initplayback`, usual order, `oad=3200` | blocked | blocked | blocked | blocked | blocked | blocked |
| Same, other parameter orders | passes | passes | passes | passes | blocked | blocked |
| `oad` zero, empty or a list, usual order | blocked | blocked | blocked | blocked | passes | blocked |
| `notoad=1` (not an ad parameter) | blocked | blocked | blocked | blocked | passes | passes |
| `get_midroll_info`, `userpaneltv-pa` | passes | passes | blocked | blocked | blocked | blocked |
| `player/ad_break`, `pagead`, DoubleClick | blocked | blocked | blocked | blocked | blocked | blocked |
| Ad schedules in `player` and `reel` | removed | removed | removed | removed | removed | removed |
| Ad schedules and tiles in `get_watch` | kept | kept | kept | kept | removed | removed |
| Shopping card, promotion bar | kept | kept | removed | removed | removed | removed |
| Hidden channels on lockup cards | no | yes | yes | yes | yes | yes |

- **Reading.** Up to 1798025381 every change adds coverage, and 1798020780 and 1798025381 differ only in the product name. No tested case that 0.1.20 blocked was lost in the rules shipped with 0.1.23, so these cases do not explain the regression seen on the TV. Generation 1798050937, published later, did lose one: `oad` values other than a positive decimal.
- **Rule.** Generation `1798058124` keeps the six orders and accepts any `oad` value, as uBlock Origin does. The new cases fail on 1798050937.
- **Inventory.** The four HTML `/watch?` and `/playlist?` entries said "covered" with no rule for them. They are now "rejected" with the reason.
- **Startup race.** Startup and the restore of stored rules can load the packaged list at the same time. The second load was refused because the first had finished, and the restore took that for a failure: the stored rules stayed inactive until a later channel check. The service now checks again before reporting a failure. `tooling/test-content-engine-service.py` compiles the service from patch 0001 with host stand-ins and forces that order; both loading cases fail before the change. The race exists in 0.1.20 and 0.1.23 and was not observed on a TV.
- **Counters.** FluxShield has an "Activity since start" row: requests checked, blocked and changed, responses cleaned and left out, with the reason. Twelve 32-bit counters in memory, with relaxed atomic additions. No URL or personal data, no storage, no sending. Media responses stop at one prefix comparison. The cost on ARMv7 was not measured.
- **Checks.** `npm run check` (392 tests, Node 22, not the pinned 26.15.1), 78 Rust tests in debug and release, formatting, Clippy, the module link with 22 exports, every `tooling/test-*` and the upstream rule check passed. All eleven patches apply in order on the pinned Cobalt commit.
- **Not verified.** The Cobalt build, the new GTests (`ConcurrentBundledLoadsAllSucceed`, `CountsWorkAndTheReasonOfEachSkippedResponse`), the ARMv7 module and a TV. No independent review of the native patches was available. The [guest comparison](#residual-ad-playback) below subsequently isolated the acceleration setting for the two reported videos.

### Residual ad playback

Owner ADB report, 2026-12-23, Android 14 ARMv7 guest playback. On jarvis2, 0.1.23 with generation 1798025381 and FluxShield enabled showed sponsored prerolls at 4× on aAkMkVFwAoo and E8gmARGvPlI. After turning off acceleration and restarting, both started without visible prerolls. On wayne, 0.1.20 with generation 1797305912 and acceleration off also showed neither preroll. Ad delivery varies. These observations cover two music videos and do not establish removal rates or DRM behavior.

0.1.24 keeps the playback preference while dropping the native exception. Before the fix the encoder emitted the bypass, the Android restore test retained it and the prompt remained visible. Host checks cover option isolation, legacy restore, HUD suppression and media reuse. No change to the signed list is needed for this switch.

Pending on the new APK: upgrade with acceleration on, check preserved settings and active generation after cold start, compare both titles with the toggle off and on, and verify no startup stall. During a residual ad check focus, skip controls, rate and mute restoration. On a protected movie check mute only and intact playback. Record any black screen separately.

### Maintenance checks after the guest comparison

- With residual acceleration enabled, the previous runtime consumed a highlight during an ad and forwarded manual prompts to a hidden UI. Three media binding cases failed before the fix. FluxSkip now waits for content time after speed restoration, rechecks the live position, and suppresses expired segments. A fourth regression reproduced stale title restoration after the TV client updated the same node during a pending lookup.
- The bundled 0.14.0 matcher uses upstream empty-string sharing. Exercise empty domain entries alongside the existing hostname boundary cases. The SABR fixture includes field 9 and compares all bytes outside the backoff value. No change to the 500 ms policy, rule generation or protected playback selection. The eight downloaded reference lists produced no reviewable changes with the offline rule watch. The validation planner previously missed native changes confined to the vendored crate.
- Host checks: npm run check (398 tests), cargo test --locked in debug and release (79 each), cargo fmt --check, Clippy with warnings denied, and the Java logic, content engine service, APK verifier and upstream watcher harnesses. All 13 patches applied in sequence to the affected files at bfcce9d. The Java harness tests scheduling and cancellation with a substitute handler.
- Pending: independent native review, Blink tests in Chromium, full android-arm build and physical TV validation. On the same ARMv7 device compare repeated D-pad focus, text entry, Back, and scrolling with focus optimization enabled and disabled. Check media keys across a short interruption, a gap longer than three seconds and Home. Repeat the residual ad matrix above, including a segment ending during an ad. No ARM performance result yet.
- Keep [HDR initialization](https://github.com/youtube/cobalt/pull/14152) and [media timing](https://github.com/youtube/cobalt/pull/14555) out of this build. The upstream changes depend on different decoder reset and renderer bypass paths. Reassess against a compatible LTS with protected and clear playback evidence.

### Engine fixes and features (2026-12-24)

- **V8 (patch 0014).** `TryFastAddDataProperty` continued on a fast path after `PrepareForDataProperty` had returned a dictionary map ([CVE-2026-11645](https://github.com/youtube/cobalt/pull/14404)). It now returns to the regular path. 27.lts.30 and the head of `27.lts` lack the fix. The upstream mjsunit case is included.
- **Decoded statistics (patch 0015).** The renderer sent running byte totals where the media pipeline adds up deltas, and its frame counts stopped advancing after a player counter reset until they passed the old total. Cobalt [#13807](https://github.com/youtube/cobalt/pull/13807) sends deltas and keeps the total across a reset. The fixed quality check in `core/runtime/tv-document.ts` reads these frame counts through `getVideoPlaybackQuality()`; its thresholds are unchanged. The previous cached counters and output-pointer struct are gone.
- **Features (patch 0002).** `CobaltAnimationTileLookahead` and `CobaltSkipSyncGpuChannelWhenHidden` are on in every build. Both are compiled in 27.lts.30 and off there. The compositor files of the first are identical at the pin and at the upstream commit that turned it on.
- **Upstream results for lookahead**, from [#14762](https://github.com/youtube/cobalt/pull/14762), `android-arm` qa on main, not measured on this product: row-to-row hitch rate 6.59% to 1.58% on sabrina and 8.16% to 3.00% on kirkwood; peak memory in the Shorts scroll test 16.4 and 18.2 MB higher on sabrina.
- **Owner decision.** Both features were enabled together without the one-at-a-time TV run of the [feature protocol](#cobalt-27-runtime-feature-candidates-not-enabled). On a qa build, `--disable-features=<name>` in `commandLineArgs` turns off one of them for comparison.
- **Host checks.** All 15 patches apply in order on `bfcce9d`. The manifest template renders one `cobalt.ENABLE_FEATURES` entry with the expected value for both `debuggable` values. The four changed Starboard sources and tests pass a Clang 20 syntax check with `-Wall -Wshadow` against the pinned headers, on a Linux x64 configuration with generated headers and tracing replaced by stand-ins. This does not link or run them.
- **Pending.** Independent native review was not available. The full `android-arm` build, the V8 and `media_unittests` cases and a TV run have not been done. On a TV compare fast scrolling and Shorts memory, Home and return during playback, and fixed quality after a seek.

## FluxUI menu redesign (2026-12-24)

Owner request: the menu had options without a clear purpose, a confusing order and a dated look. The owner approved an interactive mock with every change, Google Sans Flex included. This replaces the system typeface decision of 2026-12-09 and the "no left and right steppers" rule of 2026-12-20. The quality list still has no Automatic entry.

- **Before, at 1920 × 1080.** The first screen showed 5 of 11 pages and FluxShield 4 of its 14 rows. The menu had 69 rows.
- **Structure.** Six categories by purpose stay in view: Ads, Home and lists, Video, Audio and captions, Playback, System. No category has more than seven rows and none scrolls at 1280 × 720, 1920 × 1080 or 3840 × 2160. Rarely used settings are one level down. The module names stay as a small reference in each header.
- **Selectors.** Options are drawn in the row. Left and Right move over them and the choice is stored 400 ms after the last press, or at once on leaving the row, so passing over options writes nothing. OK goes to the next option, or opens the full list for quality, sound and language.
- **HDR** is a switch, off limits on a display without HDR. The player's own quality list keeps one entry per level and dynamic range, and stores both.
- **Merged rows, same stored settings.** The clock and its format are one selector; titles and thumbnails need no master switch; each side menu entry is a switch. Every previous setting and action is still reachable. No settings migration.
- **Sound.** Surround and stereo no longer force a codec in the short selector. The full list still names each codec.
- **Help and sample.** One line under the page explains the focused row or why it is unavailable, so rows no longer grow with their descriptions. The caption settings are drawn on a sample next to the panel before they are stored.
- **Font.** The page's `font-src` refuses `data:` URLs, so the 26,712 byte WOFF2 subset is added as bytes with `FontFace`. Until it loads, or without it, text uses the system typeface. Disabling FluxUI removes it.
- **Not moved.** Share, picture-in-picture and screen off stay under Playback, More options. The mock put them in the player's own menu, but the icon names the client accepts for them are not confirmed. Since the same day they are also in the player's menu, see [below](#player-menu-actions-marked-parts-on-the-bar-and-the-nfl-watermark-2026-12-24).
- **Performance, desktop Chromium, 6× CPU throttling, 1920 × 1080, median.** Opening a page took 15.7 ms before and 8 to 14 ms after; a held key 5.9 ms before and 2 ms after. The script bundle grew from 239 KB to 276 KB.
- **Checks.** `npm run check` (404 tests). Twenty views rendered in Spanish and English without clipped text or console errors. New cases cover category and page navigation, one write per selector change, leaving from the first option, held keys, HDR against the player's list, the merged rows, the font and text contrast of at least 4.5:1.
- **Not verified.** No APK was built and nothing ran on a TV: remote feel, reading distance, font loading in the engine and speed on ARMv7 remain in [pending work](PENDING-WORK.md).

### Panel on screen when entering the app (2026-12-24)

Owner report on 0.1.24: the panel is sometimes on the right when the app opens, without going to Settings.

- **Every way it opens.** The remote's Menu or Settings key, the VireoPlayTV entry in Settings, and the entries in the player's menu. No timer, startup step or update check opens it.
- **Defect.** The panel stayed open when the app went to the background. After Home, Android keeps the page in memory, so the panel was there on return. It now closes when the page is hidden, and the option a selector rests on is stored. The regression case failed before the change.
- **Other possible cause.** Android turns the HDMI-CEC Setup Menu command into `KEYCODE_SETTINGS` ([HdmiCecKeycode](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/services/core/java/com/android/server/hdmi/HdmiCecKeycode.java)), one of the two keys that open the panel. A TV remote with CEC could therefore open it. Not observed on the owner's device, and the key behavior is unchanged.

## Player menu actions, marked parts on the bar and the NFL watermark (2026-12-24)

Owner decision: offer three existing actions from the player's own menu, show FluxSkip's parts on the progress bar and remove one more overlay. Original code.

- **Player menu.** FluxShare, picture-in-picture (FluxDisplay) and Screen off (FluxDim) existed before this change under Playback, More options. They now have a shortcut in the player's own settings menu. Nothing is implemented twice: each shortcut runs the same row through `ui.runAction`, which accepts only those three, takes its name from that row and shows its module as the second line. Share needs an open video and picture-in-picture needs a TV that offers it; otherwise the row is left out. The icon names `OPEN_IN_NEW`, `TV` and `EYE_OFF` were not read from the client's icon table and need a check on the TV.
- **Screen off with a held key.** The repeats of the key that chose Screen off woke the screen again. They are now ignored until the key is released.
- **FluxSkip on the progress bar.** New: until now FluxSkip only skipped or asked. `modules/playback/flux-skip-bar.ts` draws the parts of the categories in use, and the highlight when it is on, in SponsorBlock's default colors. A row in Playback, More parts turns it off. It is on by default, and does nothing while Skip marked parts is off, which is its default. No extra request is made: it uses the answer the skipper already has.
  - The layer is a sibling of the client's bar, takes no focus and changes none of the client's elements. It hides with the bar, during ads and in live streams.
  - The bar's structure comes from public descriptions of the TV page, not from a capture of the current client. Without a recognized line at least half the screen wide, nothing is drawn.
  - One page observer runs only while a video has marks. It watches for the bar, then only the bar.
- **NFL watermark.** A rule removes `TIMELY_ACTION_TYPE_NFL_WATERMARK` from `next`, beside the shopping cards. No captured response carried one here. Other timely actions stay. Rule generation `1798089776`, 8528 bytes, grammar 3. It needs the owner's signature to reach installed versions. Network rules, SABR, the player request and DRM are unchanged.
- **Checks.** `npm run check` (408 tests; script bundle 281849 bytes), 79 Rust tests, `cargo fmt`, clippy with warnings denied, the rule source check and the native Java logic tests passed. In Chromium the full path ran: SponsorBlock answer, marks, switch, next video, and the three menu rows. The held key case fails on the previous code.
- **Not verified.** YouTube was not reachable from the build environment, so the bar was checked on a page that reproduces the documented structure, with and without chapters, at 1280 × 720, 1920 × 1080 and 3840 × 2160. The real client's bar, the three icons and Picture-in-picture from this menu need a TV. No APK was built.

## FluxShield scanner cost and blind-spot counters (2026-12-24)

Owner request: make the blocker lighter and more effective without losing coverage. Baseline `caebe47`. Rules, size and depth limits, the 500 ms wait cap, the DRM separation and the delivery of the original body on any doubt are unchanged.

- **Scanner.** `response.rs` skips string contents one machine word at a time, and compares a key only when its length matches a rule. Synthetic TV-shaped bodies, packaged rules, x86-64 instructions counted by Callgrind over ten prunes (five with default options, five with the feed filters and 200 hidden channels):

| Body | Before | After |
|---|---|---|
| Player, 40 KB | 6.4 million | 3.6 million (43% fewer) |
| Search, 1.1 MB | 286 million | 171 million (40% fewer) |

- **Same result.** 180,000 mutated guide, browse, search and player bodies, over seven endpoints and three option sets, gave the same status and bytes before and after. 21,660 of them had content removed. Both new Rust tests cover the word scan at every offset and byte value, and key lengths that share a filter bit.
- **Counters.** The activity row adds `initplayback` requests that no rule blocked, playback requests sent without the no-ads mark by reason, streaming waits lowered, and streaming responses without a declared length. The bundle counts ad breaks shown by the player from the time updates it already receives, with no new observer, whatever the acceleration setting. No URL, title or identifier is kept.
- **Why counters before rules.** Run against the engine, these cases pass today: `initplayback` without `oad`, playback requests through `get_watch` or `reel/reel_item_watch` for the mark, streaming responses without a length for the cap, and `adSlotRenderer` nested in another renderer, outside an array or in `reel`. Whether the TV client uses them is not known. New rules or marks wait for a device reading or a captured response. A `member` rule for `adSlotRenderer` would leave an empty object in its list; use `element`.
- **Checks.** `npm run check` (409 tests, Node 22, not the pinned 26.15.1), 81 Rust tests in debug and release, formatting, Clippy with warnings denied and the x86-64 module link with 22 exports passed. The same 81 tests passed as a 32-bit ARMv7 Linux build under emulation, which exercises the 4-byte word. Every `tooling/test-*` and the upstream rule check passed. The host service harness covers each new counter, its exclusions and the switch off. All 15 patches apply in order on the pinned Cobalt commit. The Android NDK was not reachable, so the Android module link is left to CI.
- **Not verified.** The Cobalt build, the new GTest `CountsPlaybackThatTheRulesDoNotReach` and a TV. No independent review of the native patch was available. On ARMv7 compare Home and search with the previous APK, and read the activity row after a video with and without an ad.

## FluxShield wider coverage and a smaller engine (2026-12-24)

Owner request: block more with our own approach, simplify the engine without losing effect, and document the method. Baseline `6f9827e`. The method is in [FLUXSHIELD.md](FLUXSHIELD.md#método-de-la-fuente-a-la-tv).

| Case, run against the engine | Before | After | Delivery |
|---|---|---|---|
| Ad schedules in a prefetched player response, `navigation/resolve_url` | kept | removed | rules |
| Ad tile in a Shorts list, `reel/*` | kept | removed | rules |
| No-ads mark on `get_watch` | not sent | sent | APK |
| No-ads mark on `reel/reel_item_watch` | not sent | sent | APK |

- **Sources.** The eight reference lists had no reviewable change. The first case comes from an endpoint and keys they already named, crossed with the endpoints the TV client was seen calling. Whether the TV client receives ads through these four paths today is not known.
- **Rules.** Generation 1798121142, grammar 3. Installed 0.1.24 clients can read them.
- **Domain resolver.** `src/domains.rs` replaces `addr`, `psl` and `psl-types` through the extension point of adblock-rust; the vendored source is untouched. The stripped x86-64 module goes from 3,573,288 to 2,770,496 bytes (22% smaller). 7,680 network decisions take 123 million instructions instead of 139 million (11% fewer, Callgrind, start-up included).
- **Same decisions.** 218,880 network decisions gave the same result before and after: 1,710 hosts, mostly from the reference lists, four paths, eight page origins and four resource types, with the packaged rules plus five synthetic `third-party` and `domain=` rules. 4,150 were blocked in both. 60,000 mutated guide, browse, search and player bodies outside the changed endpoints gave the same status and bytes.
- **Regression guard.** `packaged_rules_cover_every_reviewed_endpoint_and_key` reads the endpoint names from the rule inventory and fails if one loses its schedule rules or a new one appears.
- **Counters.** The other-route counter is gone, because those routes are now marked. The unsupported-body and nothing-to-change counters cover them.
- **Checks.** `npm run check` (409 tests, Node 22, not the pinned 26.15.1), 86 Rust tests in debug, release and as a 32-bit ARMv7 Linux build under emulation, formatting, Clippy with warnings denied, the x86-64 module link with 22 exports, every `tooling/test-*` and the upstream rule check passed. Only files that patch 0001 adds changed in the patch series.
- **Not verified.** The Cobalt build, the updated GTest, the Android NDK link and a TV. No independent review of the native patch was available. On a TV, open a link that resolves to a video, play several Shorts, and check that playback starts and that the activity row counts changed requests.

## FluxShield: missed ad hosts, crash reports and source list (2026-12-24)

Owner request: find what still escapes for ads and telemetry, and what is superfluous in the reference sources. Baseline `dce0662`.

- **Gap in the sources.** The watch read only lists that name YouTube. General ad-server lists were not among them, so it could not see a new Google ad host. With five such lists added and the two allowlists removed, 34 more rules came into review and 3 left it. The inventory has 79 rules: 10 adopted, 32 covered, 37 rejected.
- **Rules.** Generation 1798122434, grammar 3, 9,105 bytes. `2mdn.net` and `adservice.google.` widen the previous exact hosts. `adtrafficquality.google`, `google.*/pagead/`, `fcmatch.google.com`, `fcmatch.youtube.com` and `csi.gstatic.com` are new. None was seen in the guest captures, where no ad played; they are preventive.
- **Before and after.** 13 of the 31 new samples passed with the previous rules and are blocked now; the other 18 were already blocked. Over the same 218,880 decisions as the previous section, nothing that was blocked is allowed. The 1,232 new blocks are on `2mdn.net`, `adservice.google.*` and `/pagead/` under Google hosts. Seven allowed cases were added, among them sign-in, fonts, thumbnails, the cast script and `watchtime`.
- **Crash reports (patch 0016).** At the pin, `cobalt_main_delegate.cc` starts Crashpad on Android TV with upload consent on, and `cobalt_crash_reporter_client.cc` sends to `https://clients2.google.com/cr/report` as `Cobalt_ATV`. That request is native, so FluxShield never reviews it. Consent is now off. `SetUploadConsent` writes the value to the Crashpad settings on each start, so an updated installation changes too. Dumps are still written locally. Read in source, not observed on a network.
- **Checked and already closed.** Chromium's Reporting and Network Error Logging uploads need a permission that Cobalt's `ShellBrowserContext` cannot grant (`GetPermissionControllerDelegate` returns null, so the result is denied).
- **Checks.** Rust tests, `npm run check`, the upstream check against the lists downloaded today and every `tooling/test-*` passed. Patch 0016 applies to the pinned file, which no other patch changes.
- **Not verified.** The Cobalt build and a TV. On a TV, check playback, sign-in and casting with the new generation, and that a forced crash leaves its dump on the device without a request to `clients2.google.com`.

## Engine: startup, network and graphics memory (2026-12-24)

Owner request: apply the improvements found in the latest Cobalt work. Pinned base unchanged: 27.lts.30, `bfcce9d`.

| Change | Where | Upstream result, not measured on this product |
|---|---|---|
| GPU tile memory 64 to 96 MB on 32-bit builds | Patch 0017 | From [#14357](https://github.com/youtube/cobalt/pull/14357), measured on a 32-bit set-top box, not on Android TV |
| Skia GPU resource cache 2 to 16 MB | Patch 0018 ([#14430](https://github.com/youtube/cobalt/pull/14430)), on through patch 0002 | Chromecast 4K: drawing p95 3.4% lower between shelves and 6.0% between rows; no clear change on another device |
| APK directory listings kept in memory | Patch 0019 ([#14701](https://github.com/youtube/cobalt/pull/14701)) | 64 ms less to the home screen |
| `CobaltStartupPreconnect` | Patch 0002 | On by default upstream since [#14372](https://github.com/youtube/cobalt/pull/14372) |
| `CobaltFlushHttpServerPropertiesOnPause` | Patch 0002 | Keeps connection data when the app is closed in the background |
| Eight compromised eMudhra intermediates refused | Patch 0020 ([#13797](https://github.com/youtube/cobalt/pull/13797)) | Security, no speed change |

- **Memory limit.** 27.lts.30 writes the 64 MB default as a command-line switch, and that switch wins over the upstream feature, so the default itself changes. A value the server sends still wins. The upstream test now expects 96. More tile memory can raise peak memory together with the lookahead of patch 0002.
- **Adaptation.** Patches 0018 and 0020 are the upstream changes without edits. Patch 0019 differs only in the neighboring line of the test list in `starboard/android/shared/BUILD.gn`.
- **Not included.** R8 ([#14613](https://github.com/youtube/cobalt/pull/14613)), which can strip methods the page calls by name; [#14441](https://github.com/youtube/cobalt/pull/14441), which conflicts with the pinned line; the native splash ([#14413](https://github.com/youtube/cobalt/pull/14413)); and [#14332](https://github.com/youtube/cobalt/pull/14332), already the behavior on Android TV.
- **Owner decision.** Turned on together, without the one-at-a-time TV run of the [feature protocol](#cobalt-27-runtime-feature-candidates-not-enabled). On a qa build `--disable-features=<name>` turns one off for comparison.
- **Checks.** The 20 patches apply in order on `bfcce9d`. A test pins the five names of the manifest entry. FluxShield, its rules and patch 0001 are unchanged; its 86 Rust tests and every `tooling/test-*` pass.
- **Not verified.** Nothing was compiled: the `android-arm` build, `gpu_unittests`, `net_unittests`, `starboard_platform_tests` and the flag map test have not run, and no independent native review was available. On a TV compare cold start, fast scrolling and memory while scrolling Shorts.

## FluxUI pointer, text size and contrast; sleep timer (2026-12-24)

Owner request: apply the interface proposals without damaging the menu, the blocker or the tools.

- **Pointer.** For mice and remotes that send pointer events. A row under the pointer takes focus, the wheel scrolls the list and never the page underneath, and the title of a page or list goes back one level. Categories only light up, so crossing them does not change the page. A panel that opens under a still pointer keeps focus where it was.
- **Not declared.** The manifest does not set the [`android.software.leanback.supports_touch`](https://developer.android.com/training/tv/get-started/hardware) property. It would replace the platform's D-pad emulation in the whole app, the TV client included, and how that client behaves without it is not known.
- **Text size.** Normal, 12% and 25% larger, for the panel, messages, HUD, clock and QR dialog, all through the shared base unit. At the larger sizes the categories still fit and long pages scroll. There the caption sample moves under the list, because no room is left beside the panel.
- **High contrast.** White text and outlines on surfaces and options. Outlines take no space, so nothing moves.
- **Place.** System, Accessibility: size, contrast and Reduce motion, which was in System. Categories keep seven rows at most.
- **Sleep timer.** `modules/display/flux-sleep.ts`, in Playback, More options: 30, 60 or 90 minutes, or the end of the video. It pauses and leaves the screen black until a key is pressed. It warns one minute before a timed pause. The choice is not stored.
  - The end of the video stops one second early, before the queue, a channel row or autoplay can open another. If a skip lands on the end, the video that follows is paused. A resume without a key, by voice for example, brings the picture back.
  - An ad's end does not count. A live stream has no end, so that choice waits for the next video.
- **Unchanged by default.** At 1920 × 1080 with the initial settings, 14 of the 16 earlier pages render pixel by pixel as before in Spanish and English. The other two are System, for the moved row, and Playback, More options, for the timer.
- **Checks.** `npm run check` (420 tests, Node 22, not the pinned 26.15.1). All 17 pages rendered in Chromium at 720p, 1080p and 4K, both languages and three sizes, and with high contrast at 1080p, without clipped text or overlaps; at Normal no category scrolls. A real pointer was driven over the panel in Chromium.
- **Not verified.** The APK and a TV: a pointer remote, reading distance, the pause at the end with the real player, and whether the YouTube client already offers a timer of its own.

## Picture-in-picture and settings that did not act (2026-12-24)

Owner report: picture-in-picture does not work when activated, and many settings are there but hardly act. Every row of the menu was traced again to the code that applies it, this time down to the engine and Android.

- **Picture-in-picture, cause (read in source at the pin).** The engine's window (`CobaltPictureInPictureActivity`) receives compositor output, so it only shows video in decode-to-texture mode, as its own demo says. `sbplayer_bridge.cc` picks that mode only when the page asks for it, and the TV player does not: its video goes to the hardware surface. The window had no picture, the menu still said it was on, and Cobalt closed it when the app left the screen.
- **Picture-in-picture, fix (patch 0021).** Android shrinks the main activity, so the video keeps its surface and fills the window. The refresh rate request is dropped while another app fills the screen and restored after. The menu reports the native answer.
- **Picture-in-picture, limits.** On a TV, Android offers the mode [from Android 14](https://developer.android.com/training/tv/get-started/multitasking) and only on models that report `FEATURE_PICTURE_IN_PICTURE`; elsewhere the row says so. Google's TV policy reserves the mode for calls, smart home, health and live tickers. No such category is declared, because it would be false. A TV that enforces the policy may refuse the window.
- **Match the TV refresh rate.** Android ignores a rate change that blanks the screen unless "Match content frame rate" is Always, and TVs come with Seamless only. Both of the owner's TVs report no seamless rates, so the option only showed a notice. Patch 0022 asks for the display mode instead, as the [Android guide](https://developer.android.com/media/optimize/performance/frame-rate) recommends for TV switches that blank. Never in the TV settings is respected. A TV without a fitting rate now says so. A rate that is already an even multiple, such as 30 fps at 60 Hz, no longer shows the notice or pauses the video.
- **Dim the screen.** Every stall and every new video started the count again, so videos shorter than the chosen time never dimmed. The count now lasts through them, and so does the dimmed picture. After 60 s without playback the picture returns.
- **Starting speed.** A rate set back to 1x by the player while a video starts was taken as the viewer's choice. It is now corrected, at most three times and only until 3 s after playback begins. That the TV player does this was not observed; the path existed.
- **Keep audio pitch, removed.** `starboard_renderer.h` does not support `preservesPitch=false`: the engine always keeps the pitch, so the switch did nothing in either position.
- **Act, with a condition that the row or its notice states.** Hidden Shorts, watched videos, end screens, reminders, menu entries and channels need Block ads. HDR needs an HDR display. Codec, sound format and HDR start with the next video, and do not apply to protected titles.
- **Checks.** `tests/regression/picture-in-picture.test.ts`, `frame-rate-strategy.test.ts`, `player-tools.test.ts` and `modules-acceptance.test.ts` cover each fix; `tooling/test-native-java-logic.py` compiles the window and mode logic of both patches. The 22 patches apply in order on `bfcce9d`.
- **Not verified.** The `android-arm` build and a TV; no independent native review was available. On a TV: enter picture-in-picture during playback, open another app, return to full screen and close the window; play 24, 25, 30 and 60 fps videos with the TV setting unchanged and check that the menu returns to its usual rate after the video.

## Updates, support and creator pages (2026-12-24)

Owner report: the redesign left updates, support and contributing to the creator without real work.

- **Found.** Updates had two rows and did not show the installed version or what a check found: the answer was a message that vanished. The startup notice did not say where to install. The native download showed no progress. Support had no way to report a problem, and closing a QR code left the viewer outside the menu.
- **Updates.** The page keeps the installed version, the result and the time of the last check. With a newer version the action reads "Install" with its number, System shows it beside Updates, and the startup notice names the path and stays 8 s. A failed check says so without hiding a version already found.
- **Download (patch 0008).** The dialog shows the version, a progress bar, the percentage and the size, then the verification. A resumed download counts the part already on the TV. Origin, digest, signer, ABI and consent checks are unchanged.
- **Support.** "Report a problem" opens a new GitHub issue with version, Android and ABI in the title, through the [documented `title` parameter](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue). The page says that it is public and needs a GitHub account. "This TV" shows the technical data. Nothing is sent from the TV.
- **Creator.** PayPal, recommending the app (latest release) and the source code. Each code has a title, what it is for, an address short enough to type and how to go back; closing it returns to its row. `.github/FUNDING.yml` adds the donation link to the repository page once it is in main.
- **QR.** Version 5-L (106 bytes) holds the report link. An independent decoder (jsQR) read the four codes from screenshots at 720p and 1080p in both languages, with the exact address.
- **Checks.** `npm run check` and `tooling/test-native-java-logic.py`, which covers progress on a resumed download. The pages were rendered in Chromium at 720p and 1080p in Spanish and English; Support does not scroll. The 22 patches apply in order on `bfcce9d`.
- **Not verified.** The `android-arm` build, the native progress dialog and a TV; no independent native review was available. The PayPal page could not be opened from the build environment, so only the address is checked.

## FluxUI cards, icons, color and motion from Material 3 (2026-12-26)

Owner report on 0.1.25: the release works, but the menu does not use Google's current cards, libraries and icons. Base `e2a5e1b`.

- **What was true.** Font and icons already came from Google's current sources, but only nine icons were bundled: no setting had one. Rows were plain lines, the palette was written by hand and the motion used the older easing curve.
- **What can be used.** The menu is drawn in the web page, over the TV client. [Compose for TV](https://developer.android.com/jetpack/androidx/releases/tv) (tv-material 1.1.0, stable since 2026-05-06) draws native Android views and cannot render there. [Material Web](https://github.com/material-components/material-web/discussions/5642) is in maintenance mode, and its documentation does not mention Material 3 Expressive. So the menu takes Google's sources, not a component library: Material Symbols, Google Sans Flex, `material-color-utilities` and the published tokens. No runtime dependency was added.
- **Cards.** Each setting is a card with its icon. Switches, links and actions share a line in pairs; selectors and information take the line. A card that is on is filled with its category's container color, its icon turns from outlined to filled, and its state is written below. Block ads is the page's main card. The focused card is inverted and 1.025 times larger, the first step of the [TV focus guide](https://developer.android.com/design/ui/tv/guides/styles/focus-system).
- **Icons.** 91 [Material Symbols Rounded](https://github.com/google/material-design-icons) in one variable font of 11,984 bytes, with the fill axis. They stay hidden until the font is ready; every label works without them.
- **Color.** Material 3 roles from `SchemeTonalSpot`, dark, one scheme per category. The library's 2025 color specification was compared and not used: its accents are duller on this panel.
- **Motion.** The fast and default spatial springs of `ExpressiveMotionTokens`, as `linear()` easings, only on transforms. A held key moves without them, and Reduce motion removes them.
- **D-pad.** Left and Right cross between two cards on a line; Up and Down keep to their side. Left with nothing to its left still returns one level, and a held key still does not cross.
- **Order.** To pair cards and keep every category on one screen, some rows moved within their page. Match the TV refresh rate is now under Quality, Accessibility is under App, and the caption background is with the color and edge in Letters. No stored setting changed.
- **States that hide.** Under Hide, "Shorts: On" could be read either way. Those switches now say Hidden or Shown, also in speech.
- **Cost, desktop Chromium, 1920 × 1080, mean main thread time per step, four alternating rounds.** Opening a page 4.3 ms before and 4.8 ms after; a held key 3.0 ms before and 2.7 ms after. The script bundle grew from 297,491 bytes by about 30 KB.
- **Checks.** `npm run check` (430 tests, Node 22, not the pinned 26.15.1). All 17 pages rendered in Chromium in Spanish and at 720p and 1080p, in English at 1080p, and in Spanish at the largest size with high contrast, without clipped text; at Normal no category scrolls. New tests cover an icon for every row, reaching every card with the arrows, the icon font's readiness, the springs and the contrast of the container colors.
- **Not verified.** The APK and a TV: loading of the icon font in the engine, reading distance, colors and smoothness on ARMv7.

## Engine, tools and dependency review (2026-12-26)

Owner request before merging the menu and building: review the engine, tools and dependencies, development branches included, without losing what 0.1.24 and 0.1.25 recovered. Base `787d4e8`.

- **Cobalt.** `27.lts.30` is still the latest stable tag. Branch `27.lts` (`4829593f`) carries 27.lts.31 work, not released. `main` was read to `11e9ce6d` and open proposals to #14891. The changes since the 2026-12-24 review bring no V8 or Chromium security fix that the patches lack. On the `27.lts` head 24 of the 25 patches apply; 0019 will need an update for 27.lts.31.
- **Patch 0023, crash after leaving early.** The pinned `StartupGuard` starts 120 s before a forced crash in `onCreate` and does not stop when the app is hidden. Opening the app and pressing Home before it loads ends in a crash. The author of [#14891](https://github.com/youtube/cobalt/pull/14891) reproduced it 6 of 6 times on two TVs, and 0 of 6 with the change. The timer now runs only on screen, so a real hang is still caught.
- **Patch 0024, memory.** A discardable segment that could not be mapped stayed recorded as in use. On 32-bit Android each one holds 4 MiB until the process ends ([#14847](https://github.com/youtube/cobalt/pull/14847)). Both failure paths are present in the pin.
- **Patch 0025, AAC.** From Android 14 a seek without DRM flushes the decoder instead of recreating it. A flush before the first output lost the AAC configuration ([#14774](https://github.com/youtube/cobalt/pull/14774)). It is sent again only in that case. Opus is unchanged.
- **Waiting for a merge or a measurement.** [#14858](https://github.com/youtube/cobalt/pull/14858) (fewer commits when animations start), [#14860](https://github.com/youtube/cobalt/pull/14860) (returns idle video memory), [#14795](https://github.com/youtube/cobalt/pull/14795) (video surface not ready on return), [#14888](https://github.com/youtube/cobalt/pull/14888) (native interfaces only for first-party frames), [#14434](https://github.com/youtube/cobalt/pull/14434) with [#14886](https://github.com/youtube/cobalt/pull/14886) (frame pacing, experimental).
- **FluxShield.** `fluxshield-upstream.mjs check` found no reviewable change. adblock-rust 0.14.0 is current; the vendored copy and rules are untouched. Proposals [#793](https://github.com/brave/adblock-rust/pull/793), [#794](https://github.com/brave/adblock-rust/pull/794) and [#795](https://github.com/brave/adblock-rust/pull/795) fix nested cosmetic selectors, pseudo-elements and `$redirect-rule`; our rules use none of them.
- **Tools adopted.** Rust 1.101.0 (LLVM 23.1.8, was 23.1.5), `proc-macro2` 1.0.108, vite 8.4.6, rolldown 1.6.0 and `@oxc-project/types` 0.164.0. The last three only run the tests. No yanked crate and no npm advisory.
- **Menu tools.** fonttools 4.60.1 → 4.69.1. The regenerated letter and icon files are byte for byte the same. Material Symbols, Google Sans Flex, material-color-utilities 0.4.0, brotli 1.2.1 and the Material 3 motion tokens (41.1.19) match their latest official source.
- **Tools kept.** Node 26.15.1, TypeScript 7.1.2, vitest 5.1.2, oxlint 1.99.0, esbuild 0.28.2 and every workflow action are current. sccache 0.23.0 waits for the next Cobalt pin, because it starts a cold cache. Newer es-module-lexer, nanoid, undici-types, why-is-node-running, flatbuffers, itertools, smallvec, syn 2 and thiserror exceed parent ranges.
- **Checks.** The 25 patches apply in order on `bfcce9d`. Typecheck, lint, 430 tests (Node 26.15.1) and the documentation check passed. With Rust 1.101.0: 86 tests in debug and release, `fmt` and `clippy`. `tooling/test-native-java-logic.py` compiles the watchdog methods of patch 0023 and checks pausing, resuming and disarming.
- **Not verified.** The `android-arm` build, the upstream unit tests in patches 0023 and 0025, and a TV. No independent native review was available. depot_tools, Android SDK and `seahash` sources could not be reached from this environment.

## Privacy: advertising ID, engine metrics and Google beacons (2026-12-26)

Owner request: let nothing escape, improve privacy and cut Google telemetry as far as possible, without breaking what 0.1.24 and 0.1.25 recovered. Base `fb2ead7`.

- **Advertising ID (patch 0026).** `AdvertisingId.java` asks Play services for the ID, or reads it from the system settings, and `h5vcc.system` hands it to the page. The manifest leaves out the `AD_ID` permission, which zeroes the ID only from Android 13. On earlier versions the page could read the real one, with tracking reported as not limited until the answer arrived. It now always gets the zeroed ID with tracking limited, without calling Play services. This corrects the scope of the 2026-12 manifest note, which covered Android 13 and later.
- **Engine metrics (patch 0026).** The page could turn on Cobalt's metrics, listen to them and request the histograms. All leave through `H5vccMetricsImpl`, which now keeps consent off, drops the listener and answers an empty string, the upstream answer without a client ID. The page's calls still complete. Where the page sent them is no longer relevant.
- **Crash and hang records (patch 0026).** Patch 0016 stopped the native upload, but `h5vcc` still listed the pending records to the page. It now lists none.
- **Rules.** Generation 1798254701, grammar 3, 9,393 bytes. New: `client_204`, `csi_204`, `gen_204`, `youtube.com/error_204`, `play.google.com/log`, `google-analytics.com` and `googletagmanager.com`. They are preventive; none is recorded in the guest captures. The reference lists block the first three, analytics and the tag manager. The error report and the activity log are our own rules, from their known use and without a capture.
- **Source watch.** It now also reads path-only beacon rules and the analytics hosts, which it missed. 14 more rules reviewed: 93 in total, 14 adopted, 40 covered, 39 rejected. No list changed otherwise.
- **Before and after.** 13 of the 14 new samples passed before and are blocked now. Over 213,632 network decisions, none that was blocked is allowed; the 640 new blocks are on the two analytics domains. History, resume position, quality reports, the connection check and the store stay allowed, with a test for each. Pruning, the no-ads mark and the streaming wait are untouched.
- **Ads that can still pass.** Unchanged: `initplayback` without `oad`, ads joined to the video by the server, compressed or oversized player requests, and streaming responses without a length. Each needs a TV capture before a rule, because the same traffic carries content.
- **Checks.** 86 Rust tests, formatting and Clippy with Rust 1.101.0, `npm run check` (430 tests, Node 22), the upstream check on lists downloaded today and every `tooling/test-*` passed. The new `AdvertisingId.java` compiles. No other patch changes the three files of patch 0026.
- **Not verified.** The Cobalt build and a TV. Upstream browser tests that expect metrics to be on, if run, will differ by design. On a TV check start, sign-in, phone pairing and playback.

## Dependencies reviewed for blocking and privacy (2026-12-26)

Owner request: check whether the dependencies improve blocking and privacy. The review earlier the same day looked for fixes and versions, not for what each library can send. Base `cd9ec40`.

- **Google libraries in the APK.** `cobalt_main_java` links the Play services advertising identifier library and its base library. `AdvertisingId.java` was their only caller in Cobalt's own code, so patch 0026 now drops both dependencies. The section below covers the ones Chromium links.
- **Browser reports (patch 0027).** Cobalt's development branch leaves out the Reporting API and Network Error Logging ([#14766](https://github.com/youtube/cobalt/pull/14766)) and measured about 80 KB less APK on `android-arm`. The pin denied the uploads but still kept the policies and the reports. The same `enable_reporting = false` is now set here. The pin already builds its tvOS version without it.
- **Already absent.** The pin leaves out Chromium's advertising interfaces (Topics, Protected Audience, attribution reports, Shared Storage and private aggregation) with `enable_privacy_sandbox_apis = false`. The storage partition creates none of their managers.
- **Already carried.** The eight compromised certificate authorities ([#13797](https://github.com/youtube/cobalt/pull/13797)) are patch 0020.
- **Matcher.** adblock-rust 0.14.0 is the latest release and includes the hostname boundary fix ([#780](https://github.com/brave/adblock-rust/pull/780)). Open proposals [#781](https://github.com/brave/adblock-rust/pull/781), [#782](https://github.com/brave/adblock-rust/pull/782) and [#795](https://github.com/brave/adblock-rust/pull/795) cover hash collisions and `$redirect-rule`, which our list does not use. None blocks more YouTube ads.
- **Versions.** 73 Rust crates checked, none withdrawn. `flatbuffers`, `itertools`, `smallvec`, `syn` and `thiserror` have a newer major version that their parent crates do not use. npm has nothing newer and no advisory. No npm package reaches the APK as a separate library.
- **Waiting.** [#14709](https://github.com/youtube/cobalt/pull/14709) removes a trace converter and about 576 KB. It changes tracing sources for a newer Chromium and sends nothing, so it waits for the next pin.
- **Checks.** The changed files take every patch that touches them, in order. Typecheck, lint, tests, tooling and documentation checks passed.
- **Not verified.** The `android-arm` build with both changes, the resulting APK size and a TV.

## Google Play services libraries and client hints (2026-12-26)

Follow-up to the review above, one library at a time, read in the pinned source. Base `89e3372`.

| Library | Used by | What it could send | Result |
| --- | --- | --- | --- |
| `auth-api-phone` | `SmsProviderGms`, for one-time codes in text messages (WebOTP) | Nothing until a page asks for a code; then it asks Play services to listen for a message | Removed |
| `location` | `LocationProviderGmsCore` | Nothing: the embedder never selects it and the app has no location permission | Removed |
| `base`, `basement`, `tasks` | Shared base of the two above | Nothing alone | Removed with them |
| `ads-identifier` | `AdvertisingId.java` | The advertising ID | Removed by patch 0026 |

- **Patch 0028.** The text message provider becomes absent, which its callers already accept on desktop. Location keeps the platform provider. Neither takes part in sign-in or playback in the source read: the client pairs with a code shown on screen and Widevine goes through Android's `MediaDrm`.
- **Not libraries.** Chromium can ask the Google font provider on the TV for five Google fonts by name. The request goes to an Android service, not to a linked library, and removing it could change text, so it stays. Android's advertising measurement library is still linked, but the native code that calls it is left out of the build.
- **Client hints.** The Play services version is one of four `Sec-CH-UA-Co-*` headers: build fingerprint, Play services version, Android TV type and YouTube certification scope. `NetworkServiceNetworkDelegate` added them to every secure request of the page, whoever received it. SponsorBlock and DeArrow never got them, because those requests go through Java.
- **Patch 0029.** Only `youtube.com`, `googleapis.com`, `googlevideo.com`, `google.com` and their subdomains receive the headers now. A redirect to another host drops them. Patch 0002 pins `CobaltSkipTrustedHeaderClient` on, because the older path adds them without checking the host.
- **Undetermined.** The source does not say what YouTube decides from these headers. They describe a certified device, so their values are unchanged for YouTube.
- **Checks.** Both patches come from the pinned files, and no other patch changes those files. The new location factory compiles against stand-ins. No other reference to the removed classes remains in the Java sources of `content` outside tests.
- **Not verified.** The `android-arm` build, the final list of libraries in the APK and a TV. Upstream tests for the removed providers would no longer build. On a TV check sign-in, phone pairing, voice search and playback.

## Fallback forms of the no-ads request (2026-12-26)

Owner request: stop depending on one way of asking for playback without ads, integrated in FluxShield, documented and without breaking what works. Base `daf43f8`.

- **Sources read.** Listed with revision and line in [FLUXSHIELD.md](FLUXSHIELD.md#origen-de-cada-técnica-y-cómo-repetir-la-revisión). They rotate request forms on desktop and exclude the TV client. No source was found that rotates forms on TV, so the fallback is not proven there.
- **Only what the TV client uses.** Published requests of the TV app from 2021 and 2023, one of them from an ARM Android device, carry `lactMilliseconds` and never `params`. The `params` form and its `?=` operator were removed. The engine changed form with the four captured bodies and only touched the expected member. Newer TV requests could not be captured here.
- **Change.** `request_policy.rs` edits one member named by a rule instead of one fixed member. `rotation.rs` decides when to move on. The contract is in [FLUXSHIELD.md](FLUXSHIELD.md#cambio-de-forma-al-pedir-el-vídeo) and [ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md). Rules generation 1798294868, grammar 3, 9,802 bytes. It needs an APK; 0.1.26 and earlier ignore the new lines.
- **Before and after.** 300,000 generated requests to six endpoints, valid and damaged, went through the 0.1.26 engine and the new one: same status and same bytes in all, 52,935 of them marked. The 0.1.26 engine loads the new list and gives the same result.
- **Cost on ARMv7** (release engine under `qemu-arm`, instructions executed, a captured TV request and a 198 KB synthetic response). A marked request goes from 37,800 to 38,300. A whole start without ads goes from 1.4489 to 1.4495 million. A start whose response schedules ads goes from 1.50 to 2.78 million, because it is read a second time, once per playback. The x86-64 module grows 16,680 bytes (0.4 %). Instruction counts are not times on a TV.
- **Tests.** 93 Rust tests in debug and release on x86-64 and in release on emulated ARMv7, `fmt` and `clippy` with Rust 1.101.0. They cover each form, a request nested in a combined one, a single sign, late waits, a refused video, exhausted forms and the whole path through the C ABI. `npm run check` (430 tests, Node 22), the module ABI check on x86-64, the upstream rule check and every `tooling/test-*.py` passed.
- **Not verified.** The Cobalt build, the new GTest `ChangesTheRequestFormTheServerRejects`, ARMv7 hardware and a TV. YouTube is not reachable from this environment. No independent native review was available.
- **Known limits.** The first video after a fallback fails shows its error; the next start uses another form. A streaming response without a declared length gives no signal. Ads joined to the video by the server are out of reach of this layer.

## Ad paths left open, telemetry and playback audit (2026-12-26)

Owner request: audit the app while it works, close what escapes and improve it without depending on the TV. Base `70b1b47`. The real Rust engine with the packaged rules answered hand-built requests and responses, and the real bundle ran in Chromium against a synthetic TV page, player and native bridge. No YouTube traffic was involved.

| Found at the base | Now |
|---|---|
| `client_204`, `csi_204`, `gen_204`, `error_204` and `google.com/log` passed when the address had no query | Blocked |
| `log_event` and `player/ad_break` passed on `youtubei.googleapis.com` | Blocked |
| `player` responses and requests on `youtubei.googleapis.com` kept their ads and got no mark | Pruned and marked |
| An ad tile alone inside `richItemRenderer`, `richSectionRenderer` or `shelfRenderer` stayed | Removed with its wrapper; a section with other content keeps it |
| A gzip or 64 to 256 KiB player request got no mark | Marked (C++, checked with host stand-ins only) |
| `initplayback` without `oad` passed | Refused only after an ad reached the screen: [contract](FLUXSHIELD.md#cierre-del-inicio-combinado) |
| Match frame rate restored the display between every two videos of a watch page, two mode changes per video | The rate is kept up to 5 seconds for the next video and sent again without a restore or a second pause |

- **Decisions.** 1,419 address and type pairs through both engines: 112 changed, all from allowed to blocked, on the 28 addresses intended. `generate_204`, sign-in, video, images, `watchtime` and `qoe` stay allowed.
- **Cost** (x86-64 release, instructions under callgrind). One address decision goes from 19,130 to 19,010. Pruning a synthetic 173 KB home response goes from 3.92 to 3.90 million with three more rules, because keys are now preselected by length and first byte. Stripped size unchanged. Instruction counts are not times on a TV.
- **Bundle in Chromium.** 90 consecutive videos, 12 new cards each, every module on. Event listeners stay at 40 and retained nodes at 194. The heap goes from 2,207 KB after 30 videos to 2,385 KB after 90, the same curve as the base. Six idle seconds schedule no timer, frame or native call, and no page error appeared. Frame rate restores: 90 in 90 videos at the base, 10 in 60 now, one per exit from the watch page.
- **Guard in Chromium.** An ad closes the start; two normal videos keep it closed; a broken video, a video without metadata for 15 seconds, and three more ad breaks each withdraw it.
- **Tests.** 98 Rust tests in debug and release, `fmt`, `clippy`, `npm run check` on Node 22, and the four `tooling/test-*.py` for the content service, codec preference, Java logic and APK verifier.
- **Not verified.** The Cobalt build: patch 0001 uses Chromium's `compression::GzipUncompress`, whose pinned source could not be read here, and its new GTest has not run. That the current TV client falls back from a refused `initplayback` to `player` was seen on a TV only for requests with `oad` (0.1.24). How often each path is used by real TV traffic is unknown. Whether a TV keeps its mode between videos needs a TV with frame rate matching on.
- **Known limits.** Ads joined to the media by the server, streaming responses without a declared length or above 4,096 bytes, and a loose `adSlotRenderer` member stay as they were.

## Playback that stays in the channel (2026-12-26)

Owner report: after entering a channel, music or creator, to listen to or watch it, playback jumps to an unrelated video. Queues should make sense, show what comes and change video smoothly. Base `45d8a37`.

| Cause at the base | Now |
|---|---|
| The sequence stopped at the first Short, collection or repeated card of the row | Passed over |
| At the end of the row nothing of the channel followed | The rest of the channel page follows, each video once |
| A row with its own playlist, common in music channels, ended in a recommendation | The channel goes on after the playlist |
| One queued video dropped the channel for good, and the last queued video ended in a recommendation | The channel resumes after the queue |
| The client's ended listener could start a recommendation over the queue's next video | The event stops at VireoPlayTV when the queue opened its next video |
| Going back, or the player's next button, dropped the channel | Going back keeps it; after a video from the next button the channel resumes |
| An unavailable video left the queue stopped on an error page | Passed over after 20 seconds |

- **Method.** The old and the new bundle ran in Chromium on the same synthetic TV page, with a client that starts a random video at each end, as autoplay does. Videos opened, in order, with A, B and C as rows of one channel:

| Case | Base | New |
|---|---|---|
| Row with a Short after the first video, 5 ends | A1, then stops | A1 A2 A3 B1 B2 C1 |
| Row with its own playlist, 4 ends | B1 B2, then three random | B1 B2, then A1 A2 A3 |
| A queued video in the middle, 3 ends | A1, queued, then random | A1, queued, A2 A3 |
| Next-track key | Nothing | A2 |
| A2 unavailable | A1, then stops | A1 A2 (no media) A3 |

- **Playlist case.** The client's own choice after its list appears in the address for an instant and is replaced before its media loads.
- **Cost.** The page's data is read once, when the row runs out, up to 60,000 values and 500 videos. The 60-video run keeps 42 listeners and the same heap curve, with nothing scheduled at rest.
- **Tests.** `tests/unit/channel-sequence.test.ts`, the channel cases of `tests/regression/clear-view-tv-dom.test.ts` and `npm run check` on Node 22.
- **Not verified.** A TV and the live client. That the client keeps the whole page's data on an element above the rows is an assumption; without it, the rows it has rendered are used. The player's next button is told from a chosen card by where OK was pressed. Videos the client has not loaded for the page are not reached. A video opened from Home or search does not start a channel sequence.

## Open faults closed (2026-12-26)

Owner request: solve the faults that kept being listed as pending, after reading how the main clients on the same engine handle them in their development branches, and design our own answer where none exists. Base `45ab527`.

| Fault at the base | Development branches read | Now | Delivery |
|---|---|---|---|
| Volume keys turned the picture back on from the black screen | Open in TizenTube; its proposal 816 keeps the screen off | Volume up, down and mute reach the TV and leave a dimmed or black screen as it is | APK |
| A link that opens the app could be lost when the app shell replaces its first document | TizenTube Cobalt issue 390, open | A document created within 20 seconds of the delivery gets the link again (patch 0030) | APK |
| The video could go on with the TV off or HDMI lost, except on Shield | Cobalt watches the display on Shield only, and HDMI on another platform only; bbm-tube waits 4 seconds | Display off or HDMI lost for 4 seconds hides the page, which pauses the video (patch 0031) | APK |
| 4K60 froze at 1.5x and 2x with sound going on | Measured in the TizenTube Cobalt VOT fork: the frame counters show nothing | The level is lowered beforehand when the TV does not decode it at that speed, and returns at normal speed | APK |
| Uneven motion when the TV changed its rate during a video | Open in all; TizenTube issue 795 | The release times follow the display mode and start again at the change (patch 0032) | APK |
| A fixed quality was watched for 8 seconds only | bbm-tube watches the whole video | 30-second windows for the whole video; two in a row with over 10% lost frames let the player adapt | APK |
| A load that never ended had no retry | None on this engine | After 12 seconds without progress it asks for the position again; after 12 more it loads the title again, once | APK |
| Streaming responses without a length skipped the wait cap | None | The first 32 of each playback are read (patch 0001) | APK |
| A loose `adSlotRenderer` stayed | VAG11TV removes it on a real TV | Removed; a list item it defines goes whole | Rules `1798306791` and APK |
| An ad with its own source played in full | None of the clients read skips it | Taken to its end: [contract](FLUXSHIELD.md#anuncios-que-llegan-a-la-pantalla) | APK |

- **Speed limit.** `MediaSource.isTypeSupported` is asked for each format of the title with its frame rate multiplied by the speed. The fork above measured on an RTD1325 that the answer matches what the TV plays: 2160p up to 60 frames, 1440p up to 150, 1080p up to 240. A change of range reloads the source, measured there at 1.3 to 3 seconds, so nothing changes when the current level fits and a speed must hold for 1.2 seconds.
- **HDMI.** A loss counts only after a connection to a screen. Televisions report no HDMI output, and a sound bar on the audio return channel can go away with the picture on; neither pauses the video. A TV that keeps its HDMI port alive in standby cannot be told from one that is on.
- **Loose rule.** With the previous engine the plain `member` rule left `{}` in lists, which a fixture test caught, so the line is `!vf-prune-loose` and installed engines read it as a comment.
- **Not solved.** Ads joined by the server to the video's own timeline. The claim made here that nobody passes over them was wrong; see [ads joined to the video](#ads-joined-to-the-video-2026-12-26). A failed media host at the start was left out here; see the [second media server](#second-media-server-2026-12-26).
- **Not a fault.** Waits in streaming responses above 4,096 bytes: they carry media, and the wait is the normal pace.
- **Left out.** A video opened from Home or search does not continue with its channel: the owner asked for it on entering a channel.
- **Tests.** 459 runtime tests, type check, lint and bundle on Node 22 (not the pinned 26.15.1), 99 Rust tests, Clippy with warnings denied, and the native Java, codec and content service tests. The 32 patches apply in order on `bfcce9d`.
- **Not verified.** Nothing native was compiled: patches 0001 and 0030 to 0032 and their GTests need the Cobalt build. Nothing ran on a TV. That the TV player offers `seekTo` and `loadVideoById` is an assumption; without them the position is set on the video element and there is no reload.

## Complete telemetry inventory (2026-12-26)

Owner request: review all the unnecessary telemetry at once, without touching sign-in, and close the faults still listed. Base `4a8f6b2`. The full table, with sources, is in [FLUXSHIELD.md](FLUXSHIELD.md#método-de-la-fuente-a-la-tv).

| Layer read | Found open at the base | Now | Delivery |
|---|---|---|---|
| Page requests | `api/stats/qoe`, `player_204`, `play.googleapis.com/log`, `log_event` on `youtube.googleapis.com` | Blocked | Rules `1798308291` |
| Page security policy reports | `csp.withgoogle.com`, `youtube.com/cspreport` | Blocked. The request type reaches the filter as `ping` | Same rules |
| Cobalt page interfaces (every `.mojom` under `cobalt/browser`) | Whether Android killed the app for memory in the previous session | Always answered as no (patch 0026) | APK |
| Cobalt and Chromium uploads (every fixed address in the Cobalt, metrics, variations, crash and reliability sources) | None: the metrics address is never contacted, no variations service is created, certificate audits are off and crash uploads were cut by patch 0016 | Unchanged | None |
| Android and VireoPlayTV's own requests | No usage statistics | Unchanged | None |

- **Correction.** This record said that `qoe` was left alone because it affects streaming quality and that no list blocks it in general. No source read supports the first claim, and a reference list does block it.
- **Left open on purpose.** `playback` and `watchtime` are the history. `atr` is the client check, and blocking it was linked to lower public view counts in 2025. Memory readings, screen size and device name stay available to the page: they configure the client or name the TV when pairing.
- **Stuck load.** `seekTo` and `loadVideoById` do not appear in the two TV projects read, so the reload no longer depends on them: without `loadVideoById`, the client's own watch command opens the title at the same second. A new test covers a player with neither method.
- **Not changed here.** A media host that does not answer at the start. Solved later without changing the address of the videos that load: [second media server](#second-media-server-2026-12-26).
- **Checks.** 99 Rust tests in debug and release, `fmt`, `clippy`, `npm run check` on Node 22 (not the pinned 26.15.1), the upstream rule check and the native Java, codec and content service tests. Sign-in, device pairing code, client check and Widevine provisioning addresses are asserted as allowed. Patch 0026 applies on `bfcce9d`; no other patch touches the added file. The upstream browser tests that simulate a memory kill would no longer pass.
- **Not verified.** The Cobalt build and a TV. YouTube is not reachable from this environment, so which of the new addresses the current TV client uses is unknown. On a TV check playback, quality, history, resume point and sign-in.

## Ads joined to the video (2026-12-26)

Owner question: whether really nobody has solved the ads that YouTube joins to the video itself, not even in development work. Base `d2cf46f`.

- **Correction.** The earlier record said that no client passes over them and that nothing public marks where they start and end. The six TV clients read have no answer, but two desktop filter lists do, in active rules: [one](https://github.com/uBlockOrigin/uAssets/blob/335b4885bc2d6722572bcd7e91aa5f0534b3a69c/filters/quick-fixes.txt#L25) reads the player's own report (`SSAP, AD`) and moves to the end of the ad, and [the other](https://github.com/AdguardTeam/AdguardFilters/blob/91f54ed43f0ec68367210843c35979d35b1449b9/BaseFilter/sections/specific.txt#L1075) reads the player's time ranges and moves to the start of the video. [A third project](https://github.com/ajayyy/maze-utils/blob/6ed7bd71b64c14b1c94f634b6669f8be90f06af9/src/injected/document.ts#L397) reads the same ranges to measure the offset.
- **Now.** With FluxShield on, `passStitchedAd` advances by what is left of the ad when the player declares it with a position and a length, and the source lasts the video plus the ad. No setting, and no page function is replaced. The player is asked only while `ad-showing` is present.
- **Against losing video.** The start of the ad must match in two readings a second of playback apart, so a report left over from the ad already passed is rejected. A test runs that case with a report 12 updates late. Unknown length, live streams, protected titles and ads longer than 180 seconds are left alone.
- **Cost of the caution.** About a second of each ad is seen.
- **Default setting.** "Speed up remaining ads" stays off and unchanged. It did not read the player's report; it acts on `ad-showing` alone.
- **Checks.** Full unit suite, type check, lint, bundle and document check on Node 22 (not the pinned 26.15.1).
- **Not verified.** Nothing ran on a TV and no real joined ad was seen: YouTube is not reachable from this environment. Whether the TV player offers `getProgressState` and writes the same mark is unknown; one of the two lists switches itself off on the TV page. Without them the ad plays as before. How the server reacts to the jump was not measured.
- **Known limit.** While a joined ad is part of the timeline, community segments keep the times of the original video and can be off by the length of the ad.

## Second media server (2026-12-26)

Request: end the wait when a media server does not answer at the start, acting only on that failure. Base `852ebf3`. The owner stopped the 0.1.27 build until this and everything else is finished, so it goes into 0.1.27.

- **Correction.** The earlier notes gave about 5 seconds as what the YouTube client waits. The figure is the connection timeout of another player ([5005 ms](https://github.com/yuliskov/SmartTube/blob/a71c1d78f14c9e8e9ab08a9efc76302b37e11633/exoplayer-amzn-2.10.6/library/sabr/src/main/java/com/google/android/exoplayer2/source/sabr/DefaultSabrChunkSource.java#L1198)). How long the TV client waits was not measured.
- **Evidence.** The same source records two starts that hung on the first server while the second answered in 92 to 137 ms, and builds the second address from the `mn` and `fvip` parameters of the first. The server is not part of the signature.
- **Now.** Patch 0033 keeps the request as it is. If the connection fails, or no response head arrives within 2 seconds, the same request also goes to the second server; the first head wins and the other request is cancelled. The server that did not answer is asked second for 10 minutes. Contract: [FLUXSHIELD.md](FLUXSHIELD.md#segundo-servidor-de-vídeo).
- **Rejected.** Rewriting the address in the player response, which changes every video. Asking both servers from the start, which doubles the requests of healthy videos.
- **Cost for a healthy video.** One small copy of the request and one timer per media request. Its media is not copied and its messages take no extra step. Not measured on ARMv7.
- **Checks.** `tooling/test-media-host-fallback.py` compiles the loader and the host selection from the patches against stand-ins for the Chromium types, with a simulated clock and memory checks. It covers a healthy, silent, slow, refused and redirected server, both failing in either order, no network, a cut after the head, a player that leaves, live streams, bodies that cannot be read twice and FluxShield off. Three deliberate faults put into the loader were each caught. A GTest for the Cobalt build was added.
- **Not verified.** The stand-ins do not prove that the patch compiles in Cobalt; the engine build does. No real server failure was seen on a TV. Whether 2 seconds is the best wait is a judgment: a slow connection can cause a second request, of which only the head would be received twice.
- **Not covered.** A server that answers and then stops sending. After 12 seconds without progress the stuck-load recovery acts, as before. With FluxShield off nothing changes.

## Features other clients had and this one lacked (2026-12-26)

Owner request: take what already exists elsewhere and is missing here. Read: the current and development branches of five TV clients and one mobile patch set, compared with this menu and code. Base `e9c0161`. Sources: [FLUXSHIELD.md](FLUXSHIELD.md#origen-de-cada-técnica-y-cómo-repetir-la-revisión).

| Change | Default | Delivery |
|---|---|---|
| Ad tiles named `TILE_CONTENT_TYPE_VIDEO_AD`, `promoShelfRenderer`, Shorts entries named `REEL_VIDEO_TYPE_AD` | Always, with FluxShield | Rules `1798316243` |
| Two more shapes of Shorts tiles (`feed.shorts`) | With the existing option | Same rules |
| Hide live streams (`feed.live`), upcoming premieres (`feed.upcoming`) and extra player buttons (`clarity.player-extras`) | Off | Same rules and APK (patch 0004) |
| Continue where you left off, repeat this video, page at start, start without the account question, sharper thumbnails | Off | APK |
| Notice for a video that is promotion from start to end | With Skip marked parts | APK |
| Next rows asked for four rows ahead instead of one | Always | APK |
| Connection speed, seconds loaded and frames lost in "Playing video" | Always, on request | APK |

- **Resume.** It acts once per visit, only when playback starts below 5 seconds, on videos of 3 minutes or more whose own metadata gives a length. Live streams, protected titles and ads are left alone. Up to 200 positions, 60 days, in local storage; "Clear playback history" removes them. Nothing is sent.
- **Checks.** 100 Rust tests, unit suite, types, lint, bundle, documents and the Java option test on Node 22 (not the pinned 26.15.1). The 33 patches apply in order on `bfcce9d`. In Chromium, with the real bundle and a page that imitates the client: resume after reopening, repeat without the page seeing the end, start page and its three exceptions, account record, thumbnail swap, missing size and a reused card.
- **Not verified.** Nothing ran on a TV or against YouTube. The new names of tiles, badges and buttons come from other projects, not from a capture of ours; if the TV client does not send them, those rules do nothing. The place of the extra buttons in `next` is inferred.
- **Cost.** Sharper thumbnails use more data and memory, so they are off. Asking for rows earlier brings the same data sooner.
- **Rejected.** Preloading the focused card (more data, unknown effect on ads); live catch-up speed (conflicts with the chosen speed); removing the client's low-memory look; trimming the media buffer and restarting a frozen decoder (webOS faults); crop zoom (the picture is a separate surface); chapters (the source disabled them); casting, downloads and dislike counts.
- **On hold.** 16-bit audio for crackling over eARC: [one report](https://github.com/reisxd/TizenTubeCobalt/issues/427) on one TV, and it changes the audio output of the engine without a build to check it.
- **Possible gap.** Another client opens a panel (`showEngagementPanelEndpoint`) on a long press for some accounts. There, "Play next", "Add to queue" and hidden channels, which rely on the menu, may not act. It needs a check with a signed-in account.

## What plays next in Music and channels (2026-12-26)

Owner report on 0.1.26: in Music, videos of subscriptions that have nothing to do with music play next; in the sections of a music channel playback leaves the channel instead of following the order. Base `123c3cd`.

| Cause | Since | Now |
|---|---|---|
| Our own fresh autoplay replaced a repeated song with a card of whatever page was behind the player, and preferred another channel | `4935be3`, 2026-12-22 | Only a video the client itself suggests under the one that ended |
| A video chosen in Music had no order of its own | Always | The row goes on |
| A song's card in a channel can carry a hidden mix (`RD…`), which plays other artists | Always | The channel's order wins; a chosen mix still plays as a mix |
| A repeated song inside a mix was replaced, which ended the mix | `4935be3` | Mixes are left alone |
| After an album, from its card or its own page, a recommendation followed | Always; rows with their own list were solved in `45ab527` | The channel goes on |
| The next album of a row played only its first song | `45ab527` | Opened with its list |

- **Why it kept coming back.** The replacement was written for repeats on Home and never asked what page the cards came from. Its tests used invented cards and checked that the pick was from *another channel*, which is the fault reported here. Channels were then fixed one route at a time.
- **How others choose.** The sources are in [FLUXSHIELD.md](FLUXSHIELD.md#funciones-fuera-del-bloqueo). The clients that run YouTube's own TV page do not replace its choice at all. A native client uses one fixed order: own queue, mix, selected row, related video.
- **Difference on purpose.** That client also follows the row on Home and in search. Here those pages stay with the related video, because their rows mix subjects.
- **Method.** The bundles of 0.1.26, of the base and of this change ran in Chromium with the same synthetic page and an imitation of the client that opens its own choice at every end. Videos opened, in order (`m` music row, `sub` another row of the page, `rel` suggested, `a` `b` rows of the channel, `t` album, `other` hidden mix, `random` unrelated):

| Case | 0.1.26 | Now |
|---|---|---|
| Music, the client returns to a song already played | m1 rel1 m1 **sub1** rel1 **sub2** | m1 rel1 m1 rel2 |
| Channel song with a hidden mix | a1 other1 other2 other3 random | a1 a2 a3 b1, stops |
| Channel row with its own list | z1 z2 random random random | z1 z2 b1 b2, stops |
| Album from its card | t1 t2 random random random | t1 t2 b1 b2, stops |
| Album from its own page | t1 t2 random random random | t1 t2 b1 b2, stops |

- **Brief start of the other video.** After a list ends, and on a replaced repeat, the client's choice is in the address for an instant before ours replaces it.
- **Cost.** The suggestions are read once per automatic end. The scan of the page at every selection is gone.
- **Checks.** Full unit and regression suite (488 tests), types, lint and bundle on Node 22.
- **Not verified.** Nothing ran on a TV or against YouTube. The addresses of channel, Music and playlist pages (`browse?c=…`) agree with what another client reads on real TVs; no capture of a music channel is in this repository. If the client keeps the suggestions outside its watch element, a repeat simply stays.
- **Limit.** A collection card that names no video cannot be opened next, so the order passes to the next videos of the page. Only what the client has loaded is followed.
