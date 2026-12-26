# Pending work and implementation plan

Updated 2026-12-26. Source version: `0.1.27`. See the [latest published APK](https://github.com/ReinierTutoriales/VireoPlayTV/releases/latest). [VALIDATION.md](VALIDATION.md) records build, host and device evidence. Statements marked **hypothesis** require device evidence before implementation. [FEATURES.md](FEATURES.md) defines the scope, and [ROADMAP.md](ROADMAP.md) tracks progress.

## 1. Open gates on delivered work

**Owner decision (2026-12-16):** the device evidence already recorded ([device ledger](evidence/2026-12-15-device-tests.md) and the earlier TV audits) is sufficient to keep working. No further physical test is a precondition for building, signing or publishing for now. TV checks listed below are deferred follow-ups, not release gates; results are recorded when the owner runs them.

| Item | State | Next action | Owner |
|---|---|---|---|
| Release 0.1.13 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.13) from `c6d3e55`, code 113 ([release checks](VALIDATION.md#0113-release-2026-12-16)). [Owner device audit](VALIDATION.md#0113-owner-device-audit-2026-12-16) on TV B: no crash, stable memory, resize fix confirmed, 60 fps playback smooth; 25 fps stayed at 60 Hz with "Seamless only" as designed. | Deferred, not a gate: a 25 or 24 fps video with "Seamless only" off to exercise patch 0009 after a refresh switch. | Owner with maintainer |
| Player settings and output | [Output checks](VALIDATION.md#playback-output-and-quality-policies), with [one quality and one audio list restored](VALIDATION.md#one-quality-and-one-audio-list-restored-2026-12-20): the player's Calidad row and own list share the saved quality; the surround toggle shares the saved channels. | Build with patch 0011. Check the Calidad row and list check marks, real format selection, HDR transfer, surround toggle, stereo and passthrough on both TVs. | Owner with maintainer |
| Release 0.1.19 | Published [v0.1.19](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.19) from `6a6cff4`, code 119. | None. | Done |
| Features other clients had | [Evidence](VALIDATION.md#features-other-clients-had-and-this-one-lacked-2026-12-26). In `maintenance/vireoplay-tv`, for 0.1.27, not compiled. | On a TV, turn on each new option in turn: live streams, premieres, extra buttons, resume, page at start, account question, sharper thumbnails. Signed in, hold OK on a card and see whether "Play next" appears. | Owner with maintainer |
| Second media server | [Evidence](VALIDATION.md#second-media-server-2026-12-26). Patch 0033 in `maintenance/vireoplay-tv`, for 0.1.27, not compiled. | Next `android-arm` build and the content engine tests. On a TV, after some days of use, read "Video servers replaced" in Activity. | Owner with maintainer |
| Ads joined to the video | [Evidence](VALIDATION.md#ads-joined-to-the-video-2026-12-26). In `maintenance/vireoplay-tv`, for 0.1.27; needs an APK. | On a TV, when an ad plays inside the video: it should end after about a second and the video go on where it was. | Owner with maintainer |
| Open faults closed 2026-12-26 | [Evidence](VALIDATION.md#open-faults-closed-2026-12-26). Merged in #239, not compiled. Patches 0030 to 0032 are new and 0001 changes. | Next `android-arm` build. On a TV: volume keys on the black screen; a link with the app closed; TV off for a minute; 4K60 at 1.5x and 2x; a rate change during a video; network cut for 30 seconds. | Owner with maintainer |
| Release 0.1.27 | Candidate for Android ARMv7, code 127: work merged in #238 and #239, not compiled. | 1. Build `android-arm` gold `full-apk` from main, patches 0030 to 0033 included. 2. Run `release-apk` with that run before main advances, when the owner asks. 3. Follow the [candidate checks](VALIDATION.md#0127-release-candidate). | Owner with maintainer |
| Release 0.1.26 | Published [v0.1.26](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.26) from `daf43f8`, code 126: [menu cards](VALIDATION.md#fluxui-cards-icons-color-and-motion-from-material-3-2026-12-26), engine fixes and privacy work merged in #236. | Follow the [candidate checks](VALIDATION.md#0126-release-candidate). | Owner with maintainer |
| Privacy after 0.1.25 | [Evidence](VALIDATION.md#privacy-advertising-id-engine-metrics-and-google-beacons-2026-12-26). Merged in #236; rule generation `1798254701` is signed and published. Patches 0026 to 0029 shipped in 0.1.26. | None. | Owner with maintainer |
| Complete telemetry inventory | [Evidence](VALIDATION.md#complete-telemetry-inventory-2026-12-26). Rule generation `1798308291` and an addition to patch 0026, merged in #239. The rules are signed and published; the patch is not compiled. | Ships in 0.1.27. On a TV check quality, history, resume point and sign-in. | Owner with maintainer |
| Release 0.1.25 | Published [v0.1.25](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.25), code 125: menu, engine and FluxShield work merged in #234. Evidence in the 2026-12-24 sections of VALIDATION.md: [engine fixes](VALIDATION.md#engine-fixes-and-features-2026-12-24), [menu](VALIDATION.md#fluxui-menu-redesign-2026-12-24), [scanner and counters](VALIDATION.md#fluxshield-scanner-cost-and-blind-spot-counters-2026-12-24), [coverage and engine size](VALIDATION.md#fluxshield-wider-coverage-and-a-smaller-engine-2026-12-24), [ad hosts and crash reports](VALIDATION.md#fluxshield-missed-ad-hosts-crash-reports-and-source-list-2026-12-24), [startup and graphics memory](VALIDATION.md#engine-startup-network-and-graphics-memory-2026-12-24), [pointer, text size and sleep timer](VALIDATION.md#fluxui-pointer-text-size-and-contrast-sleep-timer-2026-12-24), [picture-in-picture and settings](VALIDATION.md#picture-in-picture-and-settings-that-did-not-act-2026-12-24), [updates and support](VALIDATION.md#updates-support-and-creator-pages-2026-12-24). | None. Deferred TV checks are in the [candidate checks](VALIDATION.md#0125-release-candidate); the FluxShield activity row after playback decides the next rule. | Done |
| Engine review 2026-12-26 | Patches 0023 to 0025, Rust 1.101.0 and lock updates ([evidence](VALIDATION.md#engine-tools-and-dependency-review-2026-12-26)), merged in #236, shipped in 0.1.26. | On a TV: open the app, press Home before it loads, wait over 2 minutes and return; it must not have crashed. With AAC audio, seek right after a video starts and check that sound returns. | Owner with maintainer |
| Release 0.1.24 | Published [v0.1.24](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.24) from `c70789f`, code 124. | None. Deferred TV checks are in the [candidate checks](VALIDATION.md#0124-release-candidate). | Done |
| Second runtime audit | [Queue fixes, new FluxShield rules and dependency updates](VALIDATION.md#second-runtime-audit-2026-12-23), after 0.1.22. | Merged; the bundle ships in 0.1.23. The same rules are signed as generation `1798025381`. | Owner with maintainer |
| Release 0.1.22 | Published [v0.1.22](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.22), code 122. | TV checks follow publication (owner decision, 2026-12-22). See [candidate checks](VALIDATION.md#0122-release-candidate). | Owner |
| Release 0.1.21 | Signed draft from `7a0326c`, code 121. Not published; replaced by 0.1.22. | None. | Done |
| Release 0.1.20 | Published [v0.1.20](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.20) from `f6cf9c6`, code 120. | Device checks continue in 0.1.21. | Done |
| Release 0.1.18 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.18) with code 118. | Check upgrade retention and playback on TV. See [candidate checks](VALIDATION.md#0118-release-candidate). | Owner with maintainer |
| Release 0.1.17 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.17) from `7bf4801`, code 117. | Device checks continue in 0.1.18. | Owner with maintainer |
| Release 0.1.16 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.16) from `6781ce3`, code 116. | Device checks continue in 0.1.17. | Owner with maintainer |
| FluxVideo quality ladder and HDR, FluxAudio and menu order | [Output changes and playback shortcuts](VALIDATION.md#output-changes-and-playback-shortcuts-after-0117) pending TV checks. [Source change](VALIDATION.md#fluxvideo-2160p-hdr-on-screen-playback-info-and-menu-order-2026-12-19): HDR through the native format filter at any quality, qualities from 8K to 144p ([ladder](VALIDATION.md#fluxvideo-full-quality-ladder-and-hdr-at-any-quality-2026-12-19)) with HDR as its own switch ([menu redesign](VALIDATION.md#fluxui-menu-redesign-2026-12-24)), chosen level as an adaptive ceiling, audio formats in one list ([lists](VALIDATION.md#fluxvideo-and-fluxaudio-option-lists-2026-12-19)), on-screen resolution and audio switches, menu reordered. Needs an engine build. | Deferred, not a gate: HDR entries on an HDR TV and none on an SDR TV; a fixed ceiling lowering on a slow network; 8K, 5K and a level the video lacks; on-screen audio against the player panel; caption style rows and menu language ([menu audit](VALIDATION.md#menu-functionality-audit-2026-12-19)); menu text size and margins ([type size](VALIDATION.md#fluxui-type-size-and-overscan-margins-2026-12-19)); playback info hidden on home and while the controls are open ([HUD](VALIDATION.md#on-screen-playback-info-clear-of-the-client-screens-2026-12-19)). | Owner with maintainer |
| Release 0.1.15 | [Published from 64e8d4f](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.15), code 115. | Check [subsequent title recovery](VALIDATION.md#provider-and-dependency-maintenance) in the next APK. | Owner with maintainer |
| Release 0.1.14 | [Published from `5d663f7`](VALIDATION.md#maintenance-audit-2026-12-17). | Patch 0010 shipped in 0.1.15. Device follow-up remains open. | Owner with maintainer |
| Seamless-only notice | [Source change](VALIDATION.md#seamless-only-notice-2026-12-16): patch 0004 reports a seamless-only hint the display cannot follow, and the app tells the viewer once. Published in 0.1.14. | Deferred, not a gate: with "Seamless switches only" on, a 25 fps video on TV B shows the notice once. | Owner with maintainer |
| Release 0.1.12 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.12) from `dfc713c`, code 112 ([build](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49510289704), [release](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49529688757)). It does not contain the resize fix, the diagnostics or patch 0009. | Verify the signed upgrade over [0.1.11](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.11), including single and held D-pad movement in the panel. | Owner with maintainer |
| Player resize animation | Passed on both TVs ([ledger](evidence/2026-12-15-device-tests.md)). | None. The frame-rate fixes from the same runs (S1, patch 0009; S3) ship in 0.1.13; the ledger's measurements are their reference, not results of the new APK. | Owner with maintainer |
| Release 0.1.11 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.11) from `7ee5a71`, code 111. | Reports of Shorts still shown and a jerky panel are addressed in 0.1.12 and the signed rules channel; verify the banner and upgrade retention on TV. | Owner with maintainer |
| Release 0.1.10 | [ARMv7 gold, code 110](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.10) and [two TV reports](VALIDATION.md#0110-device-audits). | Verify upgrade retention, UHD Auto selection, held D-pad and sustained live playback with the next candidate. | Owner with maintainer |
| Installer and rule refresh | [0.1.9 device gates](VALIDATION.md#019-release-candidate) remain open. | Check settings retention, installer recovery and rule refresh on TV. | Owner with maintainer |
| Release 0.1.8 | [ARMv7 gold run](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49048950017) from `4ff6516`, code 108. | Check upgrade and settings retention on TV. | Owner |
| Release 0.1.7 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.7) from `1556075`, code 107. | Check upgrade and settings retention on TV. | Owner with maintainer |
| Branch protection | Applied by the owner on 2026-12-16 and verified through the API: ruleset "Protect main" (no deletion or force push, pull request required, `ci-gate` from GitHub Actions required with the branch up to date, no bypass; `protected: true`) and ruleset "Protect release tags" (`refs/tags/v*` cannot be updated or deleted, creation allowed for the release workflow, no bypass). Closes audit H01 and the tag window of [A193-01](VALIDATION.md#audit-of-pr-193-2026-12-16). | None. Re-check the effective rules if the CI job names change. | Owner |
| Release 0.1.6 | [Published](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.6) from `2a572f3` (code 106, ARMv7 gold). [Build and signature checks](VALIDATION.md#016-release) passed. | Verify upgrade from 0.1.5, remote focus, settings and session retention on TV. | Owner with maintainer |
| Release 0.1.5 | [Previous published version](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.5) from `932585c` (code 105). The owner confirmed a manual upgrade over 0.1.4, playback, and retained settings and session. | Test the in-app updater fix on Android 9 and 10 after manually installing the corrected build. | Owner with maintainer |
| Release 0.1.4 | [Previous published version](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.4) from `7374c6d` (version code 104). | Keep as the baseline for upgrade validation. | Owner with maintainer |
| Release 0.1.3 | [Previous published version](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.3) from `2b9ea10`. The owner confirmed installation over 0.1.2. The [signed release job](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48670295500) verified the signing certificate. | Check playback, the remote and manual update checks on the installed APK. | Owner with maintainer |
| Release 0.1.2 | [Previous published version](https://github.com/ReinierTutoriales/VireoPlayTV/releases/tag/v0.1.2). The owner verified upgrade to 0.1.3. | Retire legacy artifacts after TV migration and owner authorization. | Owner with maintainer |
| Signed FluxShield rules | [rules-channel](https://github.com/ReinierTutoriales/VireoPlayTV/tree/rules-channel) serves generation `1797979006` (grammar 3, 7,188 bytes, signed manifest; checked 2026-12-22; the source list is newer, generation `1798020780`, not signed yet), which adds [hidden channels on lockup cards](VALIDATION.md#runtime-audit-fixes-2026-12-22). | Deferred TV follow-up: activation, restart restoration and rollback rejection. | Owner with maintainer |
| Device regression | The [earlier Android 14 audit](VALIDATION.md#device-audit-on-onn-4k-and-onn-4k-pro-2026-12-09) passed FluxShield, Shorts hiding, D-pad, HOME/resume and low-memory checks. | Deferred TV follow-up: the default frame-rate notice and FluxUI with TalkBack on and off. | Owner with maintainer |
| Backup scope | Patch 0006 restricts backup to `vireoplay_backup.xml`. | Verify with `adb shell bmgr` on the TV. | Maintainer |
| Maintenance branch verification | [Local validation](VALIDATION.md#maintenance-branch-follow-up-2026-12-10) passed. | The [native CI checks](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/48891476095) passed for ARM64 and ARMv7. Native cancellation of queued and running requests is in patch 0006 ([PR 192 follow-up](VALIDATION.md#audit-of-the-pr-192-follow-up-2026-12-16)); it needs the next engine build and a network cancel check on a TV. | Maintainer |
| Android and settings follow-up | [Changes and host checks](VALIDATION.md#android-compatibility-and-settings-follow-up-2026-12-11). | Verify Android 9/10 upgrades, refresh-rate recovery, and the settings panel with a TV remote. | Maintainer |
| Signed fast-forward exemptions | The current two path exceptions remain in Rust. A signed directive needs a backward-compatible grammar and mixed-version tests. | Revisit when the rule channel needs to change these paths independently of the APK. | Maintainer |
| ARM64 APK distribution (low priority) | Published releases have an ARMv7 APK. The owner's onn 4K Pro runs a 32-bit-only Android user space and rejects arm64-v8a APKs as incompatible ([ABI check](VALIDATION.md#device-abi-check-on-onn-4k-pro-2026-12-20)). ARMv7 is the APK that installs there, and 64-bit Android TV devices also run it. | Only for devices with a 64-bit-only user space: build ARM64 and ARMv7 from the same commit, let `release-apk` take both builds, and validate signing, ABI selection and installation before publishing both assets. | Owner with maintainer |

Device gates, in this order:
1. Install the APK and confirm playback, D-pad, suspend and resume.
2. FluxShield:
   - Capture `player`, `next`, `browse`, `search`, `guide` and `reel` responses through a devel build's network log. Confirm every `!vf-prune` path in [default-rules.txt](../engine/content-filter/lists/default-rules.txt) and fix mismatches with a rule release, not an APK.
   - In the same capture, confirm the `tvMastheadRenderer` path of the masthead rule added on 2026-12-08, and check whether any tile carries an AD or SPONSORED badge outside an ad slot; see [FluxShield TV coverage](evidence/2026-12-08-fluxshield-tv-coverage.md#2-signals-found-in-the-live-tv-client-code).
   - Check that each option hides only its target.
   - Black video: closed. Owner report (2026-12-20): with the current APK, FluxShield blocks ads and videos start without a black screen ([record](VALIDATION.md#black-video-closed-2026-12-20)).
   - Streaming wait cap: in the same runs, confirm in a devel network log that small `videoplayback?sabr=1` responses are `application/vnd.yt-ump` with a declared length, that waits above 500 ms arrive at the player as 500 ms, and that video starts within about a second. The cap is a maximum: shorter waits the server sends are kept, so it gives no minimum spacing between requests. Record the request rate and check that it shows no tight loop.
   - Player request mark (0.1.24 onward): with FluxShield enabled, verify in a devel network log that eligible `youtubei/v1/player` requests carry `"isInlinePlaybackNoAd":true` with residual acceleration both off and on. Check history and resume points. Follow the [blocking contract](FLUXSHIELD.md#prioridad-del-bloqueo).
   - Fallback request forms ([2026-12-26](VALIDATION.md#fallback-forms-of-the-no-ads-request-2026-12-26)): play videos signed in and as a guest and read FluxShield → Activity. No rejected forms means the first one works. In a devel build, put the fallback first and check that videos open, sound is on, qualities are complete, and history, resume and live streams work. Remove it if it fails with a rule release.
   - Reduce motion: with the option on, browse every client page and play a video; confirm that no client screen stalls, because the option also stops the client's own transitions and animations.
   - Accessibility: with TalkBack on, check that list rows announce their value and that options announce whether they are selected (for example "Caption size: 125%" and "4K (2160p), selected").
   - Menu cards ([2026-12-26](VALIDATION.md#fluxui-cards-icons-color-and-motion-from-material-3-2026-12-26)): check that the icons appear, that Left and Right cross between paired cards, that the states read well from the sofa and that moving stays smooth on ARMv7.
   - Menu redesign ([2026-12-24](VALIDATION.md#fluxui-menu-redesign-2026-12-24)): with the remote, check that Left and Right move a selector and Left leaves it only from its first option, that Back never changes a value, that lists open on the stored option, Cancel is focused first in a confirmation, the caption sample follows the selector, the bundled font shows, and disabled rows and the help line read clearly from the couch.
   - Residual ads: with acceleration enabled, check mute and the actual accepted speed only during an ad. Protected playback must keep its own speed. Check restoration and focus after the ad. With acceleration disabled the native filter must still act.
   - Confirm activation at document start.
3. Player tools:
   - Video changes: in a devel log, check whether the TV client changes the route before or after loading the next video into the same element, and whether its player answers `getVideoData().video_id`; without it, the next video is still bound early and corrects itself on its metadata. Also confirm that a video that fails to load shows as an error in VireoPlayTV, and that seek keys do nothing on the home screen.
   - Pause while switching: with Match frame rate on, Seamless switches only off and a 1 s pause, play 24 and 60 fps videos; confirm that the video waits while the screen changes mode and resumes once, both when the switch happens before the video starts and during playback; that the player shows no error when its start is held; that a resume with the remote is respected; and record how long the TV takes to switch so the default steps can be checked.
   - Whether the TV client already handles number keys.
   - Whether the dim and black layers cover video drawn on a separate surface, and whether Screen off stays black from one video to the next.
   - Queue: from Home, add three videos, start them with FluxPlayback → Play queue and confirm that each plays to its end, and that Match frame rate asks for the right rate at 30 and 60 fps ([fixes](VALIDATION.md#runtime-audit-fixes-2026-12-22)).
   - QR scanning from viewing distance.
   - Auto quality bound (patch 0007): with Auto on a 1080p output, check that playback stays at or below 1080p; change the output resolution in system settings, return to the app, and check that the bound follows the new mode.
   - Rule storage: after the first signed rule update on a device that ran an earlier build, check that only `rules-snapshot.v1` remains in the app's `vireoplay-rules` folder.
   - Settings restore and reset after an app restart.
   - FluxUI and brand (2026-12-09): on every page longer than the panel (More options, More parts, the quality list), hold Down to the last row and back up, and check that the focused row always stays inside the panel. Check the launcher icon in the apps row and the banner on the home screen, and that neither shows Cobalt artwork.
   - Video page (2026-12-09): set a fixed quality and a codec, restart the app, and check both are kept and, with no level chosen, the default still follows the TV's display mode.
   - FluxSupport (2026-12-09): scan the four QR codes of Support and creator with a phone camera from the sofa; each opens the exact link, the report arrives with version, Android and ABI in its title, and closing a code returns to its row.

## 2. Features: implemented host-only and not implemented

### FluxCodec: codec preference (Auto, VP9, AVC)
- **Implemented 2026-12-06, updated 2026-12-13.** [Host checks](VALIDATION.md#fluxcodec-preference-and-decoder-discovery) passed. Device validation remains open ([ADR 0007](adr/0007-native-services.md)).
  - `capabilities.query` caches the hardware decoder list per activity. Display refreshes reuse this list. FluxUI offers Auto plus available VP9 and AVC on the FluxVideo page; the row stays visible with Auto alone when native reports none. When synchronizing settings, the runtime sends Auto if the configured codec is absent from the reported list.
  - The bridge method `setVideoCodecPreference` accepts only `auto`, `av1`, `vp9` or `avc` (BridgeGuard and Java) and stores it in SharedPreferences.
  - Patches 0001 and 0006 apply a [per-video preference](VALIDATION.md#codec-preference-by-player-order-2026-12-13) for matching modes after a native support check. Stored AV1 acts as Auto.
- **Rejected.** Page-wide overrides and unconditional codec removal. Limited replacement in an individual response supersedes the previous blanket rejection because a global gate can hide a title's only format.
- **Device gates.** Confirm actual codec choice, playback without the preferred format, return to Auto, SABR behavior and preservation of manual quality choices with FluxShield on and off. With VP9 or AVC set, the player response is buffered whole (up to 512 KiB) before the page receives it: measure time to first frame against Auto on the same TV and title.

### FluxGuide: side menu (guide) visibility
- **Implemented 2026-12-06, host-verified only.** See [VALIDATION](VALIDATION.md#fluxguide-and-per-channel-actions).
  - Five `!vf-prune guide element ...` rules match entries by the `browseId` each one opens: Music, Live, Gaming, News and Sports. Each is gated by its own option, `guide.hide-<entry>`.
  - The Shorts entry opens the Shorts player rather than a browse page. It follows the existing Hide Shorts option.
  - The option names were added to `RESPONSE_OPTION_NAMES`, to the exact Java allow-list in patch 0004 and to FluxUI together. The drift test enforces this. The exact list is kept instead of a pattern, so the native bridge still rejects unknown names.
  - Home, Search, Subscriptions, Library and Settings cannot be hidden.
- **Reordering.** Not planned. Prune rules only remove data, and reordering the rendered menu would mean moving focusable nodes the TV client owns, which risks broken D-pad focus.
- **Device gates.**
  - Confirm on the device that the signed-in guide uses the same `browseId` values.
  - Confirm that D-pad focus stays valid with entries removed.

### Shorts and FluxShield edits (2026-12-15)
- **Device gate.** Signed in, with Hide Shorts on: the side menu has no Shorts entry and the app does not reopen in Shorts. Change an option on Home, close the panel, and check that Home and the side menu reload once and keep focus. On the watch page nothing reloads. See [VALIDATION.md](VALIDATION.md#fluxguide-and-per-channel-actions).
- **Music header.** With FluxShield off, confirm that the Music page header carries an ad badge.
- **Remote in the panel.** Single presses glide the list; a held key snaps. The engine never sets the repeat flag, so the held-key tracker decides. Confirm on the TV that both feel smooth and the focused row stays visible, that held Right into Video does not change the quality, that held OK toggles a switch once, and that held OK on Share keeps the code open. See [VALIDATION.md](VALIDATION.md#repeated-remote-navigation-2026-12-14).

### FluxActions: long-press menu
- **Already present.**
  - "Play next" and "Add to queue", injected by `TvCommandAdapter` (`core/commands/tv-command-adapter.ts`).
  - "Go to channel": the TV client's own long-press menu has it. Signed-out capture, 2026-12-05.
- **Not interested.** Absent from the signed-out menu. It is probably an account feature (**hypothesis**). No VireoPlayTV entry is added: it would need a feedback request that VireoPlayTV does not send.
- **Device gate.** Check the signed-in long-press menu on home, search and watch-next tiles, and the playback-settings menu. The entries now follow the client's overlay panel format (`compactLinkRenderer`, 2026-12-13, see [VALIDATION.md](VALIDATION.md#menu-entries-in-the-tv-client-format-2026-12-13)); the uniqueId `playback-settings` was confirmed by an owner photo on 2026-12-19, and the entries now carry the client's icons ([VALIDATION.md](VALIDATION.md#player-settings-entries-with-the-clients-icons-2026-12-19)).

### FluxVault: settings carried to a new or reset TV (Android backup)
- **Implemented 2026-12-06, host-verified only** (patch 0006, [ADR 0007](adr/0007-native-services.md)). Platform Auto Backup and device transfer, not a custom export ([Auto Backup](https://developer.android.com/identity/data/autobackup)).
  - Manifest: `allowBackup="true"`, `fullBackupContent` and `dataExtractionRules`. Cloud backup (with `disableIfNoEncryptionCapabilities="true"`) and device transfer each include only `sharedpref/vireoplay_backup.xml`. The browser profile, cookies, caches, rule-channel files and `vireoplay_settings.xml` (which holds the rule-channel generation) are excluded by construction. This closes the pre-existing exposure of the default `allowBackup`.
  - Bridge: `storeSettingsSnapshot` keeps a JSON object of at most 64 KiB; `readSettingsSnapshot` returns it.
  - Bundle: every settings write is mirrored; on read, the native snapshot seeds settings only when Web Storage has none. The existing migration validates it.
- **Rejected.** Storage picker files, phone pairing, QR export; Block Store and Restore Credentials do not cover TV.
- **Device gates.** `adb shell bmgr backupnow com.reiniertutoriales.vireoplaytv`, uninstall, reinstall and restore; confirm the backup set holds only `vireoplay_backup.xml`.

### Installed version for FluxUpdate
- **Implemented 2026-12-06, host-verified only.** `build-cobalt.sh` sets `android_override_version_name` and `android_override_version_code` from `package.json` (versionCode = major × 10000 + minor × 100 + patch). Capabilities carry `appVersion`; the bundle accepts only `x.y.z`. The Updates panel has a "Check now" row, and one automatic check runs 60 s after start when enabled.
- **Release fetch.** The TV page CSP blocks `api.github.com`, so release, segment, branding and thumbnail requests go through the native community fetch (patch 0006): fixed HTTPS endpoints, GET only, no redirects, bounded size and concurrency, results delivered as a page event.

### VireoPlayTV section in Settings for remotes without a Menu key
- **Implemented 2026-12-07, host and live-client verified.** The Settings page comes from the `account/get_setting` response. The native engine adds a fixed category as its first item, with one "VireoPlayTV settings" action in the system language (Spanish or English), an icon, a summary and an "Open settings" button; OK on it opens the panel. See [ADR 0005](adr/0005-fluxshield-document-start-injection-and-prune-rules.md).
- **Device gates.** The entry appears signed in and signed out, with FluxShield on and off, in the system language; the icon loads; OK opens the panel and Back returns focus to the entry.

### Cobalt 27.lts.30 and Android build tools
- **Pinned 2026-12-11.** Official stable [`27.lts.30`](https://github.com/youtube/cobalt/releases/tag/27.lts.30) resolves to `bfcce9d91fc7c9da5083a071314d27be49874031` (build 1041523, Evergreen 7.30.2, Starboard 18). All eight patches applied then; nine since patch 0009 (2026-12-16), compiled in [build 90](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/49704822726). Device validation of the frame-rate fix is pending. The published 0.1.5 APK used `27.lts.22`.
- **Not adopted.** Build Tools 37.0.0 and NDK 30.0.16248370: Cobalt's DEPS does not pin them, and they are taken only as the engine pins them. Blocker recorded; recheck at the next Cobalt release.

### Rust lock: serde 1.0.230 (2026-12-09)
- **Adopted.** `serde`, `serde_core` and `serde_derive` 1.0.229 → 1.0.230 (crates.io, published 2026-12-08, not yanked), pulled in by `adblock` 0.13.6. The source diff removes configuration paths for old compilers and raises the minimum Rust to 1.71; the project uses 1.100.1. Only `Cargo.lock` changes.
- **Checks.** `cargo test --locked` (58 passed), `cargo clippy --all-targets -D warnings`, `cargo fmt --check`, and a release build for `aarch64-linux-android`. The `armv7-linux-androideabi` target is not installed here; the CI native job and the next engine build cover it.

### Native screen brightness (dropped from FluxDim)
FluxDim uses a black layer in the page. Native window brightness would need an engine patch and gives no measured benefit, so it is not planned. Reconsider only if the device check shows that the layer cannot cover the video.

## 2b. Candidate improvements (research 2026-12-07)

Ideas reviewed against the current TV client and player script (`tv-player-es6`, player 05692067). Candidates are not approved scope until the owner accepts them under [FEATURES.md](FEATURES.md). Statements marked **hypothesis** need device evidence first.

**Recommended**

1. **Prefer original audio.** Implemented 2026-12-07, host-verified only.
   - `core/runtime/player-api.ts` calls the player's own `getAudioTrack`, `getAvailableAudioTracks` and `setAudioTrack` after validating each function and track object.
   - When the current track reports `getIsAutoDubbed()`, it selects the single track that reports `getIsDefault()` and is not dubbed. It acts once per playback session, so a track the user then picks is kept.
   - FluxSpeed row "Original audio", default on.
   - Device gate: confirm that the player element exposes these methods on TV and that the switch is audible without a playback restart.
2. **Playback info.** Implemented 2026-12-07, host-verified only.
   - The player already has its own information panel (`showVideoInfo`, `hideVideoInfo`, `isVideoInfoVisible`, `getStatsForNerds`) with codec, resolution, dropped frames and buffer health.
   - A FluxSpeed action row toggles that panel instead of adding a second diagnostics engine. It is the quickest way to confirm FluxCodec on a device.
3. **Hide a channel everywhere.** Implemented 2026-12-07, host-verified only.
   - FluxShield actions "Hide this channel" (toggles the current video's channel) and "Show hidden channels" (clears the list). Ids are stored locally, at most 200, and export with the settings.
   - Native response pruning drops video tiles whose channel entry names a hidden channel, through the list-valued option `channel.hidden` (ADR 0005 extension). No page scripts.
   - Applies while FluxShield is on, to lists loaded after the change.
   - Build impact: native (Rust rule grammar and patch 0004 sanitizer); one engine build.
   - Device gates: tiles of a hidden channel disappear from home, search and suggestions after reload; other tiles and playback are unchanged. `tileRenderer` and `lockupViewModel` cards are covered ([2026-12-22](VALIDATION.md#runtime-audit-fixes-2026-12-22)).
   - Keyword blocking is not planned: text entry with a D-pad is impractical.
4. **Signed release provenance.**
   - Publish `SHA256SUMS.txt` and a build provenance attestation (`actions/attest-build-provenance`) for each APK release.
   - FluxUpdate already requires the SHA-256 digest; the attestation lets users verify which workflow run built the file.
5. **Segment markers.** Implemented 2026-12-24 for the categories in use, host-verified only ([evidence](VALIDATION.md#player-menu-actions-marked-parts-on-the-bar-and-the-nfl-watermark-2026-12-24)).
   - Device gates: the marks sit on the real progress bar with and without chapters, hide with it, and D-pad focus is unchanged. The three new rows of the player's menu show their icons.
   - Not included: a "mark only" mode that shows a category without skipping it.

**Evaluate with device evidence**

- **More FluxShield hide options:**
  - Live streams and premieres: implemented 2026-12-26 with field names from another client ([evidence](VALIDATION.md#features-other-clients-had-and-this-one-lacked-2026-12-26)); confirm them with a capture.
  - Members-only videos: needs a capture that shows the field marking them, then one rule with its own toggle.
- **FluxShield ad badge tiles** ([evidence 2026-12-08](evidence/2026-12-08-fluxshield-tv-coverage.md)):
  - The Home masthead rule is implemented and host-verified (2026-12-08).
  - In the current client, AD badges appear only inside the masthead and ad slots, and both are pruned. A separate badge rule needs a capture that shows an AD badge on a normal tile.
  - Not planned: rules for `adsControlFlowOpportunityReceivedCommand` (telemetry only) or `adBreakHeartbeatParams` (kept by public lists; removing it risks playback start).
- **Fill the screen for wide films:**
  - Scope: crop letterbox bars on 21:9 content.
  - Uncertainty: Cobalt may draw video on a separate surface that page CSS cannot transform (**hypothesis**).
- **Hold OK for 2× speed in the player:**
  - Risk: it may conflict with the TV client's own long-press handling.

**Not adopted, with reason**

- **"Most replayed" graph:** the TV player script has no such data.
- **Playing streams directly instead of the official client:** it bypasses the client's own controls, contradicts ADR 0001 and requires executing stream signature code.
- **Public dislike-count estimates:**
  - They come from a third-party service whose data terms are not reviewed.
  - Reconsider only on owner request, after review, default off as with the other community providers.
- **Not needed on TV:**
  - The client already provides audio-only playback, downloads and screenshots.
  - Frame stepping is not useful with a D-pad.
- **Local subscriptions without an account, and imports from other apps:** these expand product scope and need account-independent feed building.
- **Peer-to-peer delivery, federation and server-side plugins:** these do not apply to a client of one service, and remote executable modules are forbidden.

## 3. Sequencing
1. Close the open gates (section 1) on delivered work.
2. Run one device capture session that collects the evidence for FluxCodec, the signed-in guide and long-press menu, and the FluxShield rule paths.
3. FluxGuide hiding, per-channel actions and the FluxConnect removal are implemented (2026-12-06). They need one engine build for the guide option names in patch 0004.
4. The native batch is implemented in one PR (2026-12-06, host-verified): Cobalt 27.lts.22, backup rules, installed version, FluxVault backup, FluxCodec and the native community fetch. It needs one engine build, preferably after the rule signing key exists. The settings-page entry waits for the capture.

Each step follows the workflow in [AGENTS.md](../AGENTS.md): one coherent PR, local checks, one engine dispatch per native batch, and evidence recorded in VALIDATION.
