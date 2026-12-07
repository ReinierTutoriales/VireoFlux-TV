# Validation and release gates

Host-level automated verification is active for lock/documentation integrity, bundled rule SHA-256 verification, Cobalt sync/build tooling guards, `BridgeGuard` security invariants, `PlaybackStateMachine` session cancellation, `ConfigurationStore` schema migration, functional acceptance of `SmartSpeed`, `SmartSkip` and `ClearView` (`npm run check`), standalone Rust/NDK r28 ARM64 module linkage and exported ABI (`tooling/check-content-filter-android.sh`), and Cobalt GN/Mojo + `adblock-rust` end-to-end request/redirect/toggle/snapshot C++ GTests (`vireoflux_content_engine_unittests`). Physical Android TV playback tests and performance benchmarks have **not** been executed yet. Proposed relative targets against a reproducible hardware baseline: cold startup -20%, PSS RAM -15%, idle CPU -30%; first frame no slower; smaller APK if compatible; zero own unverified remote executable modules, zero redundant permanent polling. Targets require baseline and may be revised with documented rationale.

## Integrated build validation

The current lock pins Cobalt `27.lts.22` at `5b112bd0155049c22771f98910d8c207dc94cd18` (2026-12-06; previously `27.lts.21` at `a71a19c62e537baf44ed606dc2d71d9865c05e9d`). The two native jobs on `6d087651` ended in failure in the [Content Engine test stage](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/46975989093) and the [full APK build stage](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/46975994665). [PR #62](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/62) subsequently corrected the GN assets target name and updated the series baseline comment. The earlier jobs predate those changes.

The native ARM64 Content Engine build and Linux Mojo/adblock-rust tests passed on `a1c74a3` in [Cobalt CI](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47025045982). [PR #66](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/66) integrated the Crashpad RandBytes and host Rust link fixes. The combined product revision also includes the preferred-quality and D-pad focus fixes. Full APK packaging and Android TV hardware verification remain pending.

The full APK stage on `3f5a5b3` ([run 47153578909](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47153578909)) compiled 28,072 of 37,686 steps with no failed step before the 6 hour hosted job limit. The hosted runner had 4 cores and 15 GiB RAM. Setup took 16 minutes. sccache served 30% of compilations from the 10 GB Actions cache, with 10 write errors. Siso did not stop within the 120 second grace period after SIGINT and was killed (exit 137). The workflow now chains up to four resumable segments (`cobalt-engine-job.yml`):
- Each segment pins source timestamps before GN (`build-cobalt.sh --resumable`) and stops the build tool with SIGINT and a 300 second grace period.
- When the budget runs out, the segment saves `out/` as a POSIX tar archive with nanosecond mtimes and exits 75. The next segment restores the archive only for the same commit and `upstream.lock` digest.
- A local Ninja reproduction of interrupt, fresh sync, pin and restore planned only the 2 unfinished of 4 steps. Without pinning it replanned all 4. Siso records every source mtime in `.siso_fs_state` and invalidates dependents of any source newer than its record (`hashfs/state.go`, `handleBeforeLocal`), so pinning is required for resumption; an interrupted build is recovered from `.siso_fs_state.journal`, which the `out/` archive includes. This was read in the current Siso source, not the exact Siso revision pinned by Cobalt, and resumption on the hosted runner is not yet measured. Record the planned step count of the next segment as evidence.

The first segmented run on `d083c1c` ([run 47311685570](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47311685570)) reached the final `libchrobalt.so` link inside segment 1, with 33,134 of 33,138 steps done after 3 h 33 min. sccache served 73% of compilations. The link failed with `duplicate symbol: rust_eh_personality`:
- Cobalt links its own Rust std, and the filter staticlib carries a second std that defines the same unmangled personality.
- The host GTests already renamed the symbol with GNU `objcopy`. On an x86-64 host, GNU `objcopy` cannot read ARM64 members but still exits 0, so the same command would not have fixed the Android archive.
- [PR #84](https://github.com/ReinierTutoriales/VireoFlux-TV/pull/84) renamed the symbol inside each archive with the pinned `llvm-objcopy` and checked the result with `llvm-nm`.

With that change, [run 47355066226](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47355066226) built the first complete `cobalt_apk` within segment 1:
- 33,135 steps; compilation took 51 min.
- sccache served 99.56% of compilations.
- The artifact `cobalt-android-arm64-devel-apk` contains a 230,251,843-byte APK (SHA-256 `fd9997e2d4c67a5db9a1e3d8f509400f564a94058c29511ac6291c5d05928913`, ABI `arm64-v8a`).
- The rules and module digests were verified. It is a `devel` build signed with the debug key and has not been installed on a device.

[ADR 0003](adr/0003-fluxshield-shared-module.md) replaces the archive rewrite with a separate `libvireoflux_content_filter.so` module that exports only the C ABI. Evidence from the engine workflow:
- `content-engine-tests` on `df93fdc` ([run 47390542686](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47390542686)) passed:
  - GN linked the source-less module (`SOLINK ./libvireoflux_content_filter.so`).
  - The ARM64 targets and Java/JNI compiled.
  - All 10 host GTests passed against the module.
- `full-apk` on `89cb2b7` ([run 47391963356](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47391963356)) passed:
  - The APK is 230,169,467 bytes (SHA-256 `302dbbeaea1a16029eb11173bfa7a9f938a4e6c7faeabf1092fa71a680deb565`).
  - The verifier accepted the packaged module's ABI and ELF hardening.
  - The APK is 82,376 bytes smaller than in run 47355066226. The revisions differ in several ways, so the change is not attributed to one cause.
  - The APK has not been installed on a device.

That `full-apk` run needed two segments: 5 h 33 min and 1 h 33 min. Run 47355066226 needed one segment of 1 h 18 min. The sccache hit rate fell from 99.56% to 79.94% in segment 1 and to 0.04% in segment 2. GitHub Actions lets a branch read only its own cache entries and those of the default branch. The 99.56% run wrote its entries on `feat/cobalt-resumable-apk-build`, so they were invisible to this branch. The only engine run on `main` ([run 47153578909](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47153578909)) stopped at 28,072 of 37,686 steps. After an engine change merges, dispatch one `full-apk` on `main` to seed the cache that every branch can read. Total cache size stays bounded by the 10 GB repository limit.

The first `gold` build ([run 47459664184](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47459664184), `2655aa7`) produced the following:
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

Status: connected to the Cobalt request path in [0001-vireoflux-content-engine.patch](../engine/cobalt/patches/0001-vireoflux-content-engine.patch); host-verified in Rust; the player/watch-next hook and its GTests built and passed in the [Cobalt engine workflow on `e46a667`](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47243922796) (Android ARM64 engine targets and host Mojo/adblock-rust GTests). The browse feed extension awaits its own run. Not validated on Android TV hardware.

Rules are data: `!vf-prune` lines in the verified rule list ([ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md)), parsed strictly by `engine/content-filter/src/response.rs`; a malformed line rejects the whole snapshot. `vireoflux_content_filter_response_applies` and `vireoflux_content_filter_prune_response` (declared in `include/content_filter.h`) apply the rules of the active snapshot to `https://www.youtube.com/youtubei/v1/` responses, given the user's option list. The packaged rules remove ad scheduling members (`adPlacements`, `adSlots`, `playerAds`) from player, watch-next, browse, search and Shorts responses, ad tiles (`adSlotRenderer`) and Shorts entries marked as ads. Only when the matching option is on, they also remove paid promotion overlays, end screens, sign-in reminders (including the signed-out Home nudge `feedNudgeRenderer`, which with no history is the only Home content besides search), the idle prompt, Shorts shelves and tiles (`feed.shorts`) and feed items watched at least the chosen percent (`feed.watched`). A removed element is dropped whole. Kept members and elements are copied byte for byte; output is never longer than input. Malformed JSON, nesting beyond 256 levels, bodies over 8 MiB and any URL without a matching rule leave the body unchanged (fail open). `vireoflux_response_max_bytes` exposes the size limit to the engine. Member, renderer and path names come from observed payloads; the Shorts `reel` rules were not observed live and must be confirmed against captured device responses.

Engine hook (`RedirectFilteringURLLoader` in `filtering_url_loader_factory.cc`): only while FluxShield is enabled, and only for a `200` `application/json` fetch (`xmlhttprequest`) whose initiator is `https://www.youtube.com` and whose current URL, after redirects, has at least one rule for the current options (`ContentEngineService::ShouldPruneResponse`). The body is drained into a buffer of at most `vireoflux_response_max_bytes()`, pruned on the thread pool, and served through a new data pipe with `content_length` and `decoded_body_length` updated. A declared length over the limit bypasses the hook. An undeclared body that grows past the limit is streamed through unchanged, with at most 16 MiB queued. Upstream errors are forwarded as is. Every other response keeps its original pipe. No URL or body content is logged; devel builds with `DVLOG(1)` report only the number of bytes removed.

Host evidence: `cargo test --locked` (pruning positions, ad tiles in any array position, nested ranges inside removed tiles, direct-member-only tile matching, nested arrays, byte preservation of large numbers and escapes, malformed and oversize input, exact key matching, endpoint scoping, FFI status codes, endpoint/limit FFI parity), `cargo clippy --all-targets -- -D warnings`, `tests/network_smoke.cc` compiled with `-Wall -Wextra -Werror` and run against `libvireoflux_content_filter.so` (`tooling/check-content-filter-module.sh`, which also proves the module exports exactly the header's 10 functions and passes the APK verifier's ELF hardening check), and sequential `git apply --cached` of every `SERIES` entry against `git read-tree a71a19c62e537baf44ed606dc2d71d9865c05e9d`. The C++ hook and its GTests (`PrunesAdSchedulingFromAuthorizedPlayerResponse`, `PrunesAdTilesFromAuthorizedBrowseResponse`, `LeavesResponsesOutsidePrunerScopeUnchanged`, `DeliversMalformedPlayerResponseUnchanged`, `StreamsOverBudgetPlayerResponseThroughUnchanged` in `vireoflux_content_engine_unittests`) were not compiled locally: they need the synced Chromium tree and generated Mojo bindings, so they run in the Cobalt engine workflow. Android cross-compilation (`tooling/check-content-filter-android.sh`) was not run locally because the NDK is not installed.

Rule and option evidence on this change (host): `cargo test --release --locked` in `engine/content-filter` passes 25 tests, including strict rule parsing, whole-snapshot rejection of malformed rules, strict option parsing, array paths relative to each element, the packaged rules covering ads, Shorts and user options, and FFI status and fail-open behavior. `cargo clippy --all-targets -- -D warnings` is clean. `tooling/check-content-filter-module.sh` (x86-64) proves the module exports exactly the header's 12 functions, and `tests/network_smoke.cc` passes against the new ABI and the verification fixture. `CobaltActivity.sanitizeResponseOptions` was compiled with `javac` and exercised standalone (known names, values 0 to 100, separators, length bound); this is not an Android build. `npm run check` passes, with 83 tests including `tests/regression/fluxshield-response-options.test.ts` (encoding, bridge validation before native, identical option names in the bundle, the native bridge and the packaged rules, schema 3 to 4 migration, single runtime across the document-start and load-time evaluations with deferral to `DOMContentLoaded`). The single-runtime test fails when the earlier module-scoped guard is restored. The pruner plans byte ranges and the FFI writes the kept bytes straight into the engine's buffer, with no intermediate copy; checking whether a rule applies allocates nothing. Every `SERIES` entry applies to the locked upstream tree. Engine evidence: the [Cobalt engine workflow, content-engine-tests stage, on `6ad2063`](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547746342) built the Content Engine targets for Android ARM64 `devel` and ran all 13 host GTests of `vireoflux_content_engine_unittests`, which passed. They include `AppliesOptionGatedRulesOnlyWhenEnabled`, the player and browse pruning tests, fail-open on malformed and over-budget responses, and `LoadsBundledProductionSnapshot`, which loads the packaged rules with the new `!vf-prune` block. The full APK build of the same revision, which compiles the patch 0004 Java and Shell changes, was still running when this was recorded.

Remaining gates: a passing Cobalt engine workflow run on the revision under test; capture of real player, browse, search, watch-next and Shorts responses on device to confirm member names and paths; a device check that each FluxShield option hides only its target and that the bundle activates at document start; device comparison of playback, seek and resume with FluxShield on and off; filtering latency and memory measured under the protocol below.

## FluxShield signed rule channel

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
Done: owner trust anchor (`keys/rules-signing.pub`) and secret; `fluxshield-rules` prerelease, with generations 1796641576, 1796644156 and 1796652817 published on 2026-12-07 (release assets checked through the GitHub API). Pending, in order: engine build with GTest `SignedRuleChannelRejectsUpdatesWithoutAPackagedTrustAnchor`; device check that a newer generation activates without reinstalling, survives an app restart, and that an older signed manifest is ignored.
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

## FluxDisplay picture-in-picture

Status: host-verified; not validated on Android TV hardware.

The pinned engine implements the standard HTMLVideoElement Picture-in-Picture API on Android TV through its native `CobaltPictureInPictureActivity` (`cobalt/shell/browser/picture_in_picture/README.md` at the pinned revision). `FluxPictureInPicture` (`modules/display/flux-picture-in-picture.ts`) calls only that API, so no native bridge method is added. It is offered as the FluxUI **Display → Picture-in-picture** action and the `display.togglePictureInPicture` command, both started by a remote key press as the API requires. It checks `document.pictureInPictureEnabled`, the video's `disablePictureInPicture` flag and metadata readiness, shares one request across repeated presses, and reports unsupported devices instead of failing.

Host evidence: `tests/regression/picture-in-picture.test.ts` covers enter and exit, unsupported engines and videos, missing or unloaded videos, contained rejections, deduplicated presses, the overlay closing before the action runs, contiguous menu grouping and the runtime command. Device gates: PiP entry from the menu during playback, return to full screen, Home while in PiP, and behavior on devices without PiP support.

## FluxUI settings panel

`FluxUI` (`modules/interface/flux-ui.ts`) draws a right-side panel over the TV client and mounts no permanently visible button. It does not restyle TV client tiles, focus or layout. The **AMOLED black** setting (`ui.theme`, default `amoled`) only sets pure black backgrounds on the document, `body>#container` (the client's `#0f0f0f` page surface), `ytlr-app`, `ytlr-guide-response` and `ytlr-watch-page`, and switches VireoFlux surfaces to black. VireoFlux surfaces are flat: there is no full-screen blending layer and no blurred shadows, and one 160 ms opacity/transform entrance animation remains. Frame cost has not been measured on TV hardware. The main menu lists one card per technology (FluxShield, FluxPlayback, FluxSkip, FluxClarity, FluxDisplay, FluxCaptions, FluxUI, FluxUpdate) with an original line icon, a tagline and the live state of its main switch. OK or Right opens that technology's page of switches and value steppers. Up and Down move without wrapping, and Left and Right change steppers; on a switch, Left returns to the menu. OK toggles. Back (`Escape`, `Backspace`, `GoBack`, `BrowserBack`) returns to the menu, focused on the page just left. From the menu, Back closes the panel and restores the previous focus. The panel's height follows its content. While open, a window capture listener consumes navigation keys so they never reach the client underneath. Text comes from `modules/interface/flux-strings.ts`, in English or Spanish. An explicit `ui.locale` of `en` or `es` sets the language; the default `auto` follows the TV system language. The clock is off by default.

Entry points:

- The remote Menu or Settings key. `MainActivity` calls `CobaltActivity.requestVireoFluxSettingsPanel()` (patch 0004), which evaluates one fixed script that dispatches `vireoflux:open-settings`. It does so only when the verified bundle was injected into the current primary page of an authorized TV URL. Otherwise the native FluxShield dialog opens as a fallback.
- The VireoFlux entry injected into the in-player playback-settings menu.

The event carries no data and only toggles the panel. A page that dispatches it gains nothing beyond opening the panel.

Live TV client check, 2026-12-05. The live TV document (`https://www.youtube.com/tv`, client `TVHTML5` 7.20261202.16.00) was loaded in Chromium with a Cobalt user agent through the session proxy, and the module bundle was evaluated the way patch 0004 does.

- **CSP blocks inline styles (fixed).** The document sends `require-trusted-types-for 'script'` and `style-src 'self' 'nonce-…' fonts.googleapis.com www.gstatic.com`. A `<style>` element inserted by script is never applied there, which affected FluxUI, CosmeticShield and FluxCaptions. All three now use `core/runtime/document-stylesheet.ts`, an adopted constructed `CSSStyleSheet`, without weakening the policy. On the live page, the inline element did not apply and the adopted sheet did. Regression test: `tests/regression/csp-stylesheets.test.ts`.
- **Panel on the live page.** It opens through `vireoflux:open-settings`, navigates its pages, and Back twice closes it and returns focus to the client. With AMOLED on, no client element larger than 600×400 keeps a non-black background.
- **Measured settings list metrics** (1920×1080), now used by FluxUI rows: 24px Roboto 400 labels, 81px rows, 18px radius, 19.5/24/19.5/18px padding, focused `#f1f1f1` with `#0f0f0f` text, `YTSans` 700 titles, and 24px 700 `#aaaaaa` section headings.
- **Settings page data.** The client's settings page is filled from `/youtubei/v1/account/get_setting` as `items[] → settingCategoryCollectionRenderer → items[] → settingActionRenderer` (`title`, `summary`, `thumbnail`, `itemId`, `serviceEndpoint`, `actionButton`). Only the field structure was recorded, no values. Adding a VireoFlux entry there is a separate change.

Host-verified: unit tests cover panel structure, focus movement, steppers, Back focus restoration, Spanish rendering, locale resolution, localized menu labels and the native open event. Chromium screenshots at 1920×1080 show no console errors. Physical-remote focus, Menu key delivery, font rendering and low-memory behavior on a TV are pending device validation.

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
- **FluxSeek**: with **Playback → Number keys jump** on (off by default), keys 0 to 9 jump to 0% to 90% of the bound video through the `seek.toPercent` command. The command declines when the option is off, no video is bound or the duration is unknown or infinite (live), so the key then reaches the TV client unchanged. Keys typed into a text field are never taken. Whether the TV client already handles number keys itself must be checked on a device.
- **FluxDim** (`modules/display/flux-dim.ts`): **Display → Dim while watching** (off, 5, 10, 15 or 30 minutes) darkens the screen with a 75% black layer after that long without remote input during playback. **Display → Screen off** shows a fully black layer while audio continues. The first remote key restores the picture and is consumed. One timer, re-armed by remote input and playback phase changes; pausing cancels dimming, and the end of playback removes the black layer. The layer is part of the web content above the video. Whether it covers video drawn on a separate surface, and any effect on panel power, are not measured.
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
- **Engine build (2026-12-07).** [Run 47676592512](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47676592512) on `5fb4cb0`, `android-arm` `devel` `full-apk`, succeeded in two segments (ninja 5 h 4 min). The log shows the official source verified at `5b112bd`, patches 0001 to 0006 applied, `android_override_version_name = "0.1.0"` and `android_override_version_code = "100"`, and `verify-cobalt-apk.py`: "Verified APK integrity, native ABI armeabi-v7a and content filter module". APK 122,933,952 bytes, SHA-256 `fb861b370b5cf4e21088e5ba15f55974862bfc26bd23a1b0b7c590acd5a5a917`. The artifact itself was not inspected from the maintainer environment (artifact storage host not reachable).
- **Static audit (2026-12-07).** Cobalt Android forces `--single-process` (`cobalt/app/cobalt_switch_defaults_android.cc`), so the codec gate's `StarboardBridge` JNI call runs in the process that initialized the bridge, as the existing audio output and ExoPlayer paths do. Found and fixed: FluxUpdate treated GitHub's 404 for `releases/latest` (no stable release, only the rule channel prerelease) as a failure and entered backoff; it now reports up to date (`tests/regression/community-contracts.test.ts`). Found and fixed (second pass): the stored codec preference was sent to native even when this TV has no hardware decoder for it (for example, restored from another TV's backup), while the menu showed Auto; native now receives the effective preference (`effectiveVideoCodec`, `tests/regression/native-services.test.ts`).
- **FluxCaptions finding (2026-12-07, open).** The TV player script (`tv-player-es6`, player 05692067) renders on-demand captions in its own DOM (`ytp-caption-window-container`, `SPAN.ytp-caption-segment` with inline styles) and reads `video.textTracks` only for HLS live streams. FluxCaptions selects `textTracks` and styles `video::cue`, so it has no effect on on-demand captions. Its fixed `preferredLanguage` (`en`, no menu row) can also turn off a live caption track the user chose. Owner decision pending: remove FluxCaptions in favor of the client's own subtitle settings, or retarget it to the player DOM.
- **Pending device gates.** Release check through the native fetch; SponsorBlock segments and DeArrow titles and thumbnails with the features enabled; codec preference changes the selected format; `bmgr` backup set holds only `vireoflux_backup.xml`; `versionName` shown in the Updates panel.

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

Host-verified 2026-12-07. Built into the `android-arm` `devel` APK of [run 47815231854](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47815231854) on `010d8c8` (succeeded in 81 min: sync 12 min, APK build 68 min); no device run yet. Evidence: a passive capture of the TV client's Live browse response as a guest (2026-12-07) showed 20 of 20 video tiles carrying the channel id at `tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items[].menuNavigationItemRenderer.navigationEndpoint.browseEndpoint.browseId`; the other menu entry of each tile was a `watchEndpoint`. Home, search and suggestion responses were not captured.
- Rust (`cargo test`, 29 passed; `clippy -D warnings` and `fmt --check` clean):
  - `parses_options_strictly`: numbers and `|` lists are accepted; empty items, bad characters, more than 256 items, items over 64 bytes and lists over 8192 bytes enable nothing.
  - `list_options_drop_elements_whose_string_is_one_of_the_items`: only string tokens equal to an item match; `\u` escapes, numbers and an option without items do not.
  - `packaged_rule_drops_tiles_of_hidden_channels_only`: the packaged rule removes only the tiles of the hidden channel from the observed tile structure, and leaves the response unchanged without the option.
- Java: `sanitizeResponseOptions` extracted from patch 0004 and compiled with the host JDK: 1 and 200 ids accepted; 201 ids, missing or empty values, short ids, trailing separators and numbers rejected. 200 ids encode to 5013 characters.
- Patch series 0001-0006 applies to the Cobalt 27.lts.22 tree (`git apply --cached`).
- TypeScript: `fluxshield-response-options.test.ts` (sanitizing, bound, encoding, guard grammar) and `channel-actions.test.ts` (hide, show, clear, limit, unknown channel).
- Review 2026-12-07: the per-channel toggles (hide channel, segment-skip exemption) read the list before the queued settings update, so two overlapping presses both added the channel. They now decide inside the update; regression test `toggles from the stored list when presses overlap` failed before the fix and passes after it.

## Audit of `main` at 010d8c8 (2026-12-07)

An independent read-only audit; each finding below was rechecked against the source before acting.
- **FluxShield switch race (fixed).** Two overlapping presses where native accepted the first write and rejected the second left the switch on while the engine was on the other value: the second press restored a value read before the first press finished. Presses on the switch now run one at a time, and a rejected write restores the value read inside the update. Regression: `keeps FluxShield in step with native when overlapping presses get different answers` in `tests/unit/flux-architecture.test.ts` failed before the change and passes after it.
- **Response option entry cap (fixed).** The content engine enables no option past 32 entries; the Java sanitizer accepted any number, so 33 entries were stored and reported as applied while the engine enabled nothing. Java now rejects more than 32 entries. The bundle encodes at most 12. `tooling/test-native-java-logic.py` now also compiles `sanitizeResponseOptions` from patch 0004 and checks 32 and 33 entries, 200 and 201 channel ids, out-of-range values, unknown names and oversized input.
- **Bridge frame identity (open).** `VireoFluxNativeBridge` is injected by origin (`https://www.youtube.com`) into every matching frame. Java checks the committed URL of the main frame but cannot tell which frame or script made a call, and `isTopFrame` is checked only in the bundle. So any script of that origin, in the top document or a same-origin subframe, can call the typed operations. It cannot install packages or run native code; it can change FluxShield, response options, frame rate, codec and the allow-listed community fetches. The architecture documents require frame validation at the privileged boundary, which this does not meet. Removal needs a design decision (frame-aware messaging through the shell's JavaScript communication host, or taking the object out of the page at document start while keeping page restore and duplicate activation working) and a device test.
- **Provenance note (fixed).** `THIRD_PARTY_NOTICES.md` described the `ad_break` rule both as adapted from EasyList and as an own rule; it now matches the list header: an own rule, with EasyList credited as a reference.
- **Attribution (open, owner action).** The descriptions of PRs #104 to #113 end with a tool attribution footer, against the owner identity rules. The maintainer environment's GitHub proxy appends it to every PR description it writes and puts it back after an edit (verified: a `PATCH` without the footer returned the body with it), so only an edit in the GitHub web interface removes it. No commit in `main` carries an attribution trailer.

## Audit of `main` at 126f68f (2026-12-07)

A second independent read-only audit; each finding was rechecked against the source before acting.
- **Frame rate probe (fixed).** The probe read player statistics and ran up to 16 frame callbacks per video even with frame rate matching off, and it read the statistics of the first player in the document, which can be a preview. It now runs only while matching is on (`FluxDisplayModule.wantsVideoFrameRate`) and reads the player that owns the bound video. A session skipped while matching was off is measured on the next sync after it is turned on.
- **Caption target (fixed).** Every playback sync attached a new caption target, rebinding the track list listeners and reapplying the preferences, and the target held a snapshot of the tracks, so a track added later was matched only on the next sync. The document now attaches one live target per video element. The module contract is covered by `applies the preferred language to a track added after the target was attached`; the document wiring has no host test.
- **FluxShare focus (fixed).** The QR dialog did not take focus, so a screen reader did not announce it. It is now a modal dialog that takes focus and returns it on close. Regression test in `tests/regression/playback-efficiency.test.ts`.
- **Response rewrite buffer (fixed, not measured).** The engine allocated and zero-filled a second buffer the size of each filterable response (up to 8 MiB) on every call, even when nothing was removed. The Rust entry point now accepts the body pointer as the output and compacts in place; it checks every range before its first write, so any status other than `Pruned` leaves the body untouched. Every response prune test also runs in place and compares status and bytes with the two-buffer call. The memory and time saved on a device are not measured.
- **Signed-out Home nudge (changed).** `feedNudgeRenderer` was removed whenever FluxShield was on; for a guest with no history it is the only Home content besides search ([evidence](evidence/2026-12-05-tv-client-cloud.md)). It is a sign-in prompt, not an ad, so it now follows the sign-in reminder option (off by default).
- **Dependencies.** `oxlint` 1.96.0 to 1.97.0 (npm, published 2026-12-07) and `block-buffer` 0.12.1 to 0.12.2 (Cargo, through `digest`).
- **Frame rate request after a slow capability query (fixed).** Found by a follow-up audit of this branch: when the capability query was still pending, turning matching off or starting another video did not stop the request that followed. The setting and the video are now checked again after the query. Regression: `is not sent when matching is turned off or the video changes during the capability query`.
- **Frame rate request after playback stopped (fixed).** Found by the audit of #115 at 72fe26f: playback that went idle or ended during the capability query keeps its session id, so the request was still sent. The phase is now checked too, and the same regression test covers it. A probe callback already scheduled when matching is turned off now stops at its next frame; that document wiring has no host test.
- **Caption target after `emptied` (accepted).** The live caption target stays attached to an emptied video element until the next `loadedmetadata` or `playing` sync rebinds or clears it. The load that empties the element removes its media-resource tracks, so the target points at the same element and its current tracks, not at a stale video; unbinding on `emptied` would also end the playback binding between videos, so it is not changed.
- **Rule version on the TV (added).** FluxShield has a Rule version row that shows the active generation (packaged, a published generation, or not loaded), so a device round can confirm the rules without a computer. Test: `rule version action` in `tests/unit/channel-actions.test.ts`.
- **Open.** Bridge frame identity (above); `content-engine-tests` on `android-arm` for the current SHA; device measurements of first frame, dropped frames and PSS; the second build segment repeats the dependency sync (about 13 min) when a build needs two segments.

## Signed-out and signed-in matrix

Every feature is accepted in both modes ([requirement](FEATURES.md#owner-approved-architecture-baseline-2026-12-01)). The rules rest on guest captures only ([2026-12-05](evidence/2026-12-05-tv-client-cloud.md), Live 2026-12-07); no signed-in response has been captured. Run each row on the same APK and device, first signed out, then signed in, with FluxShield on and off, and record pass, fail or not offered. Keep codes, tokens, cookies and account identifiers out of reports and captures.

Before a round, confirm which rule generation is active, from the TV alone. The APK restores the signed rules it stored earlier, which can be older than its packaged list, and checks the channel at most every 12 hours. So wait until the rule channel has published the generation built from the tested commit, clear the app's data in the TV settings (Apps, VireoFlux TV, Clear data) so the first start with FluxShield on checks at once, then open FluxShield and select Rule version; record the generation it shows with the results.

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

## Integral audit of 68684d0 (2026-12-07)

Host-verified; each item has a regression test that fails without its fix.
- FluxQueue advanced its position even when the queued video could not be opened; it now keeps the position (`flux-architecture.test.ts`).
- Media keys that FluxSeek handles were consumed only after an asynchronous dispatch, so the page also received them. `FluxCommandDispatcher.executeNow` decides synchronously and the adapter consumes only handled keys (`player-tools.test.ts`).
- Turning automatic frame rate on did not rearm the FPS probe until the next video. The probe now restarts when matching turns on.
- The manual SmartSkip prompt seeked without recording the skip, so undo and saved time missed it. `acceptManualSkip` uses the same path as automatic skips and rejects a stale session (`modules-acceptance.test.ts`).
- "Check now" returned the cached update result for the cache lifetime. A manual check now asks GitHub again, as a conditional request with the stored ETag (`community-contracts.test.ts`).
- A 24 fps video was normalized to 23.976, and the dedupe tolerance merged both rates. The nearest standard rate is now used, with an exact dedupe.
- Native capabilities reported `Build.SUPPORTED_ABIS[0]`, the device's preferred ABI, not the ABI of the installed APK. Patch 0004 now reports the first ABI for the process bitness (`Process.is64Bit()`, API 23; minSdk is 24).
- Not confirmed: codec forcing. The default is `auto` in TypeScript (`configuration-store.ts`) and in native (`getVideoCodecPreference`), which keeps Cobalt's own selection.
- Frame-rate requests are hints (`Surface.setFrameRate`). The module records the requested rate, not the display mode in effect; there is no device evidence of the applied mode yet.

## Audit of PR #120 (aef1427, 2026-12-07)

The audit reproduced five cases that #120 fixed only partly. Host-verified; each has a regression test that fails without its fix.
- **Queue.** `TvCommandAdapter.dispatchWatchVideo` answered true whatever the client did. It now reports a refused (`false`) or throwing `resolveCommand` as not opened. A client that accepts the command and never opens the video is still counted as opened.
- **Frame-rate matching.** Turning Display on together with matching probed before the module was enabled. The probe now waits for `VireoFluxRuntime.whenModulesSettled()`.
- **Frame-rate HUD.** The HUD showed the requested rate as "Hz", as if it were the display mode. It now shows the requested video rate in fps. The display mode Android applies is not read back; `display.setFrameRateHint` answering `accepted` means "queued on the UI thread".
- **Manual skip.** A held prompt still skipped after its session failed. Accepting now requires SmartSkip to be enabled and the video to be playing, paused, buffering or seeking. D-pad access to the prompt button is not verified.
- **ABI.** Native now reports the ABI of the native libraries packaged in the installed APK, chosen among the ABIs the process can run (`ApplicationInfo.sourceDir`, `java.util.zip.ZipFile`). When it is unknown, FluxUpdate offers only an APK whose name carries no ABI, instead of assuming `arm64-v8a`. The Java is checked only by applying the patch series; it compiles only in the engine build.

## Unused code removed (2026-12-07)

Reachability checked on `09e973e`: every export, class member and file under `core/` and `modules/` was searched for references outside its declaration; `tv-document.ts` is the only bundle entry point.
- `ContentFilterCoordinator` (`modules/content/filter-coordinator.ts`) and `VireoFluxRuntimeOptions.contentFilterCompiler`: a second TypeScript matcher. Production never called `loadValidatedSnapshot` or `evaluateRequest`; filtering is native (FluxShield). Its registry tests now use ClearView.
- Bridge operation `diagnostics.recordEvent` and `FluxBridgeClient.recordDiagnosticEvent`: allowed by `BridgeGuard`, never called, and not implemented by native.
- `FluxCommandDispatcher.registerFallback`: never registered in production.
- `TypedEventBus.listenerCount`, `CosmeticShield.isEnabled`, `SmartSkipModule.getActiveSegments`: no callers.
Accessors used only by tests (`getTrackedCount`, `listStatuses`, `openPage`) stay. Bundle `vireoflux-modules.js`: 152,495 bytes before, 148,411 after (same `bundle-modules.mjs`).

## Audit of PRs #121 and #122 (b588473, 2026-12-07)

Host-verified; each fix has a regression test that fails without it.
- **Update APK by ABI.** With the ABI unknown, FluxUpdate offered any APK whose name lacked the three known ABI tokens, such as `VireoFlux-aarch64.apk`. It now offers nothing and reports `Installed ABI unknown`. With a known ABI, the ABI must appear as a whole name token, so `x86` no longer matches `x86_64`. No release workflow publishes APKs yet; the naming convention is to be fixed with it.
- **Player HUD.** Every playback state change rewrote the HUD text, a `polite` live region. Unchanged text is no longer written.
- **Not adopted: failing a segment after SIGKILL** (`build-cobalt.sh`, exit 137). The proposal discards `out/` when the build tool is killed after the 300 s grace period. Ninja treats an output without a `.ninja_log` entry as dirty, and recovers a truncated `.ninja_log` or `.ninja_deps` on load, so the next segment rebuilds what was in flight. Failing would discard up to 6 h of work. To revisit if a resumed segment is shown to produce a wrong output.
- **Open, not reproduced on the TV:** a watch command that the client neither refuses nor opens still advances the queue. Confirming by the new session would need a timeout and retry policy; it waits for device evidence.
- **Unused code, second pass:** every `VireoFluxNativeBridge` method has a TypeScript caller and a Java implementation. Patches 0001, 0004 and 0006 have no private Java method or constant without a reference. Every Rust `pub fn` has a reference outside its declaration.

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
| AFR | verify actual display mode or report unsupported |
| Fonts | multilingual glyph coverage and no clipping |
| Offline/CDN failure | own modules available locally; graceful service error |
| Settings | independent keys and migration tests; host: `tests/regression/settings-persistence-and-shield.test.ts` covers persistence across store instances, in-memory fallback when Web Storage is denied, and FluxShield rollback when native does not confirm. `tests/regression/player-tools.test.ts` covers CFG-01 (a failed write leaves memory equal to storage), ordered concurrent updates, backup, restore and reset. Device persistence across relaunch is pending. |
| Lifecycle | suspend/resume, audio routes, memory pressure, rapid video transitions |
| Security | reject untrusted origin/frame/arguments; no install API; no secret logs |

## Release gates
Reproducible build from pinned sources, dependency/license/SBOM review, signed APK with verification, no unresolved release-blocking defects, tested device matrix, integration and regression evidence, rollback/update strategy, service compliance. Hardware/DRM/codec claims only for verified configurations. A green CI alone does not prove playback.

## Functional acceptance
See FEATURES.md. Validate rate/pitch and session replacement; segment overlap, seek, undo and rate changes; metadata cancellation, cache limits and original fallback; filter rule correctness, cache generation invalidation, offline startup, failed update rollback, bounded DOM work and legitimate playback. Assert no provider requests when disabled, no stale session effects, no duplicate in-flight requests and no surviving owned work after disposal. Measure filter hot-path p50/p95, allocations, PSS and compilation time on target devices. No claims before evidence.

## YouTube account activation and phone pairing on TV

Status: pending on the signed VireoFlux TV APK. Use the service-provided screens in the existing YouTube TV surface. Record the APK revision, device, OS, filter state and pass/fail for each step. Keep codes, QR images, tokens and account identifiers out of the report.

1. Start signed out. Using only the TV remote, select Sign in and choose the phone option. Verify that the TV shows the activation instructions. On a separate device open the official activation page, enter the displayed code and select the intended Google account. Confirm the same account becomes active on the TV and its Library is accessible.
2. Relaunch the app and check that the session persists. Sign out, relaunch, and confirm the private Library is no longer accessible. Cancel a fresh activation attempt and verify that guest playback still works. Check retry after an expired code.
3. Independently test phone playback control through YouTube's Link with TV code setting. Enter that pairing code in the mobile YouTube app, send a video, pause and resume. Remove the link and verify that the removed pairing no longer controls playback.
4. Repeat the sign-in and pairing journeys with the bundled filter enabled and disabled. If the service does not offer a flow on this client, record the visible outcome and stop that case.

Official instructions: [sign in on a TV](https://support.google.com/youtube/answer/3015415), [connect a phone using a TV code](https://support.google.com/youtube/answer/7640706).
