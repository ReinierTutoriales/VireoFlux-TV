# Host audits of 2026-12-07

Findings of the host audits of `main` on 2026-12-07 and the changes that closed them (PRs #115 to #123). Moved from [VALIDATION.md](../VALIDATION.md), which keeps the current contracts and status. Nothing here was validated on an Android TV.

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
- **Signed-out Home nudge (changed).** `feedNudgeRenderer` was removed whenever FluxShield was on; for a guest with no history it is the only Home content besides search ([evidence](2026-12-05-tv-client-cloud.md)). It is a sign-in prompt, not an ad, so it now follows the sign-in reminder option (off by default).
- **Dependencies.** `oxlint` 1.96.0 to 1.97.0 (npm, published 2026-12-07) and `block-buffer` 0.12.1 to 0.12.2 (Cargo, through `digest`).
- **Frame rate request after a slow capability query (fixed).** Found by a follow-up audit of this branch: when the capability query was still pending, turning matching off or starting another video did not stop the request that followed. The setting and the video are now checked again after the query. Regression: `is not sent when matching is turned off or the video changes during the capability query`.
- **Frame rate request after playback stopped (fixed).** Found by the audit of #115 at 72fe26f: playback that went idle or ended during the capability query keeps its session id, so the request was still sent. The phase is now checked too, and the same regression test covers it. A probe callback already scheduled when matching is turned off now stops at its next frame; that document wiring has no host test.
- **Caption target after `emptied` (accepted).** The live caption target stays attached to an emptied video element until the next `loadedmetadata` or `playing` sync rebinds or clears it. The load that empties the element removes its media-resource tracks, so the target points at the same element and its current tracks, not at a stale video; unbinding on `emptied` would also end the playback binding between videos, so it is not changed.
- **Rule version on the TV (added).** FluxShield has a Rule version row that shows the active generation (packaged, a published generation, or not loaded), so a device round can confirm the rules without a computer. Test: `rule version action` in `tests/unit/channel-actions.test.ts`.
- **Open.** Bridge frame identity (above); `content-engine-tests` on `android-arm` for the current SHA; device measurements of first frame, dropped frames and PSS; the second build segment repeats the dependency sync (about 13 min) when a build needs two segments.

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
