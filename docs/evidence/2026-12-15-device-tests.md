# Device test ledger, 2026-12-15

Every device run of the player resize and ADB diagnostics work, with the build, the steps and the measured result. Logs stay with the owner: they can hold account data and are not committed. Figures below were counted from those logs. The contract each run checks is in [VALIDATION.md](../VALIDATION.md#player-resize-animation-2026-12-15).

## Devices

| Name | Box | Panel (from `dumpsys display`) | Active mode | HDR types | Seamless refresh alternatives |
|---|---|---|---|---|---|
| TV A, `192.168.1.197` | Realtek, Android 14, 1.9 GB RAM | Samsung, 2013 | 1920×1080 60 Hz (mode 1) | none, 50 nits | none in any mode |
| TV B, `192.168.1.209` | onn 4K Pro, Amlogic S905X5M | Samsung, 2016 | 3840×2160 60 Hz (mode 5784) | HDR10, HLG, 1000 nits | none in any mode |

Both panels offer 24, 25, 30, 50 and 60 Hz modes (and the 1000/1001 rates), but `alternativeRefreshRates` is empty in every mode, so any refresh change blanks the HDMI link.

## Builds

| Build | Source | Signer | Content |
|---|---|---|---|
| 0.1.12 release | tag `v0.1.12` | release key | baseline |
| Test 1 | [cobalt-engine 49640307795](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/49640307795), `003cefe`, gold `full-apk` `android-arm` | build key | resize flag hook only |
| Test 2 | [cobalt-engine 49671140699](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/49671140699), `37fa660`, gold `full-apk` `android-arm` | build key | flag hook, player stylesheet, ADB diagnostics |

## Runs

The transition is always: play a video, open the description, press Back. "Bounds" counts `Set bounds to` lines; "surface" counts `Video surface changed; decoding may break` lines.

| # | TV | Build | Setting | Bounds | Surface | Result |
|---|---|---|---|---|---|---|
| 1 | A | 0.1.12 | Reduce motion off | 41 (19 shrinking, 22 growing) | 40 | animation resizes the surface every frame |
| 2 | A | 0.1.12 | Reduce motion on | 2 | 2 | one step each way |
| 3 | B | 0.1.12 | Reduce motion off | 37 (16, 21) | 33 | same; 33 `frameRateDisplay` calls, 14 turn the video layer on again |
| 4 | B | 0.1.12 | Reduce motion on | 2 | 2 | one step each way |
| 5 | A | Test 1 | Reduce motion off | 37 (15, 22) | not counted | **failed**: hook alone did not stop the animation |
| 6 | A | Test 2 | Reduce motion off, 13.8 min free use | 57 in total, one per size change | 45 | **passed** |
| 7 | B | Test 2 | Reduce motion off, 60 fps video | 2 | 2 | **passed** |
| 8 | A | Test 2 | FluxDisplay frame-rate matching on, 25 fps video of 4:38 | not part of the run | 0 | hint accepted, display stayed at 60 Hz |

### Run 5 detail
No crash. PSS 272,716 KB at video start and 242,200 KB after 10 minutes; Native Heap 20,564 → 20,592 KB.

### Run 6 detail (Test 2, TV A)
- Three process starts (two force stops by the tester from TV Settings, `pid 1902` = `com.android.tv.settings`). Each logged `bundle verified` in 16–24 ms, `document-start registered=true` and `runtime.start injection=document-start resizeFlagFromServer=true resizeFlagNow=false playerCss=applied`.
- 23 playback sessions, each with `playerTransition=0s playerChildTransition=0s`. No `module.error`.
- Crash buffer empty. GPU "context lost" lines only after the force stops.
- Memory, 23 `meminfo` samples: PSS 152–409 MB, Native Heap 12.6–26.3 MB with no upward trend, Graphics 5–50 MB. System `MemAvailable` minimum 196 MB, during 2160p60 playback; `lmkd` killed `android.process.media` once at start.
- CPU, 145 `top` samples: app 0–230 % of 400 %; system idle never below 18 %.
- Decoder (`RTKC2Vdec frame-info`): 2160p60 streams were decoded on this 1080p panel in 13 of 34 stream starts. Every stream was SDR (`color-transfer=3`), which this panel requires.
- `dumpsys media.metrics`, 24 codec sessions:

  | Stream | Sessions | Dropped per session | Freeze count | Judder count |
  |---|---|---|---|---|
  | 2160p VP9 secure, first video | 1 | 1 | 1 | **642** in 32 s (813 frames, about 25 fps on 60 Hz) |
  | 2160p60 AV1 and VP9 | 6 | 0–10 | 0–6 | 1–10 |
  | 1080p and below | 17 | 0–4 | 0–3 | 0–77 (77 in a 4 s session) |

- One burst of 16 dropped frames at 20:27:36 in a 2160p60 stream; 17 `kStatusRetry` lines, each right before a stream resolution change.

### Run 8 detail (frame-rate matching)
- Settings: FluxDisplay on, "Adjust frame rate" on, "Seamless only" off.
- Page: `display.frame-rate fps=25 result=true`. Decoder `Set operating rate to 25.0`. One dropped frame at start.
- Display after the request: mode 1, 1920×1080 at 60 Hz.
- Why: videos under 10 minutes request `CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS` (`LONG_FORM_SECONDS` in `modules/display/flux-display.ts`), and this panel has no seamless 25 Hz alternative. Earlier ADB reads also found `match_content_frame_rate` unset on both TVs, so Android applies its seamless-only default to any request ([`DisplayManager.getMatchContentFrameRateUserPreference`](https://developer.android.com/reference/android/hardware/display/DisplayManager#getMatchContentFrameRateUserPreference())).
- `result=true` only meant Android accepted the hint. The codec session had not ended, so judder for this run is not in the capture.

## Final runs (Test 2 build, 2026-12-15, 21:00–21:05)

Setup on both TVs: TV setting "Match content frame rate" = Always (`settings get secure match_content_frame_rate` = `2`); FluxDisplay "Adjust frame rate" on, "Seamless only" off; FluxVideo quality and codec Automatic. Each video was left with Back before `dumpsys media.metrics`, so every codec session below is complete.

| # | TV | Video | Display mode before → during → after | Page lines | Codec session (`media.metrics`) | Result |
|---|---|---|---|---|---|---|
| 9 (P1) | A | 24 fps film, 2048×872 AV1, 22 s | 1 → 535 (24 Hz) → 1 | `fps=24 result=true`, restore `true` | 295 rendered, **269 dropped**, freeze count 251 (score 23,300) | **failed**: about 13 frames per second shown after the switch |
| 10 (P2) | B | same film, 23 s | 5824 (60 Hz) → 5830 (24 Hz) → 5824 | `fps=24 result=true`, restore `true` | 568 rendered, 4 dropped, freeze 2, no judder | **passed** |
| 11 (P3) | A | 25 fps music video 1080p AV1, 4:38, 2 min | 1 → 1 → 1 (under 10 min: seamless only) | `fps=25 result=true` | 2,980 rendered, 0 dropped, **judder 2,440** | 25 fps on 60 Hz: judder on most frames |
| 12 (P4) | A | 60 fps 4K source, 1 min | 1 → 1 → 1 | `fps=60 result=already-matched` | decoded **1920×1080** (Auto bounded to the 1080p output), 3,539 rendered, 1 dropped | **passed** |
| 13 (P5) | B | 4K 60 fps HDR, 1 min | 5824 → 5824 → 5824 | `fps=60 result=true` | AV1 10-bit 3840×2160, HDR10 (PQ, SMPTE ST 2084, 1000 nits), `hdr-format=2`, 3,532 rendered, 1 dropped, judder 4 | **passed** |
| 14 (P6) | A | panel, `adb shell input keyevent --longpress` | — | — | — | (b) held OK on a switch toggled once: **passed**. (a) held Right inside the FluxVideo quality row stepped twice (Automatic → 1440p); the contract case, held Right while entering FluxVideo, was not run. (c) Share was opened with no video playing, so it showed nothing: not a valid run. |

Run 14 (a) left the quality of TV A at 1440p; set it back to Automatic.

## Findings

1. **Player resize: fixed on both TVs** (runs 6, 7).
2. **Frame drops after a refresh switch on TV A** (run 9). Static cause in Cobalt `27.lts.30`: [`VideoFrameReleaseTimeHelper`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/media/VideoFrameReleaseTimeHelper.java#L72-L87) reads the display refresh rate once, when the video decoder is created, into a `final` vsync duration ([line 54](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/cobalt/android/apk/app/src/main/java/dev/cobalt/media/VideoFrameReleaseTimeHelper.java#L54)), and snaps every release time to that grid; [`VideoRenderAlgorithmAndroid`](https://github.com/youtube/cobalt/blob/bfcce9d91fc7c9da5083a071314d27be49874031/starboard/android/shared/video_render_algorithm_android.cc#L136) then releases frames against it. In run 9 the decoder started at 21:00:27.235 and the 24 Hz request followed at 21:00:27.292, so the helper kept a 60 Hz (16.7 ms) grid on a 24 Hz (41.7 ms) display, and drops ran at 11 per second for the whole playback. Cobalt `main` still has the `final` field. The Jetpack Media3 equivalent, [`VideoFrameReleaseHelper`](https://github.com/androidx/media/blob/8c6678b657ede1e7883fc164ef73ed483c7796c3/libraries/exoplayer/src/main/java/androidx/media3/exoplayer/video/VideoFrameReleaseHelper.java#L405-L510), registers a `DisplayManager.DisplayListener` and recomputes the vsync duration on every display change. TV B did not drop frames in the same case (run 10); why the Amlogic pipeline is not affected is not known. This is a hypothesis with a matching static path and timing, not yet proven by a fixed build.
3. **Short videos keep judder** (runs 8, 11): under 10 minutes FluxDisplay asks for a seamless switch only, and neither panel has one (`alternativeRefreshRates` empty), so 24/25/30 fps videos play on 60 Hz. Run 11: judder on 2,440 of 2,980 frames.
4. **Quality ceiling works** (run 12): with Automatic, a 4K source on the 1080p TV decoded at 1080p. The 2160p decodes on TV A in run 6 came from the owner choosing 2160p by hand in the player during that run (confirmed by the owner, 2026-12-16); after leaving and opening the app again, Automatic bounded to 1080p applied again.
5. **HDR works on TV B** (run 13). TV A has no HDR panel, so SDR there is correct.
6. **`result=true` is not a mode change** (runs 8, 11): fixed in the diagnostics on `maintenance/vireoflux-tv`, which log the native answer and `seamlessOnly`.

## Solutions

| # | Change | Basis | Build | Status |
|---|---|---|---|---|
| S1 | Engine patch: `VideoFrameReleaseTimeHelper` follows display changes (DisplayListener, vsync duration recomputed), as Media3 does. Removal: when Cobalt ships the same. | Finding 2; Media3 reference above | engine | patch 0009 on the branch, device run pending |
| S2 | Until S1 is on the device: on TV A keep FluxDisplay "Adjust frame rate" off, or the TV setting at its default. | Run 9 | none | done by the owner (FluxDisplay "Adjust frame rate" off on TV A, quality back to Automatic) |
| S3 | Honor "Seamless only" off for all video lengths (switch with a short blank also under 10 minutes). Only together with S1, or TV A would trade judder for drops. | Findings 2, 3; [Android frame rate guide](https://developer.android.com/media/optimize/performance/frame-rate) (seamless by default, non-seamless when the user chose it) | bundle | approved by the owner, on the branch with S1 |
| S4 | Diagnostics with exact native answers, TV setting and quality | Finding 6 | bundle | done on the branch |

## Not tested yet
- Held Right while entering FluxVideo (must keep Automatic) and held OK on Share during playback (code stays open), with the physical remote.
- Runs 9 and 11 (P1, P3) again after the S1 and S3 build, on TV A with "Adjust frame rate" on again: expect the 24 and 25 Hz switch and frames dropped near zero.
- Time the HDMI blank of each refresh switch in P1 and P3 to choose a "Pause while switching" default.

## 0.1.13 owner audit (2026-12-16)

Build: published [0.1.13](https://github.com/ReinierTutoriales/VireoFlux-TV/releases/tag/v0.1.13), release key, code 113. Device: TV B, active mode id 5884 (3840×2160 60 Hz; mode ids are assigned by the system and differ from the earlier run). Window 15:05:52–15:14:33, one app process. Steps: play videos of several resolutions, open and leave them with the remote, enable frame-rate matching with "Seamless only" during the run.

| Session start | Codec | Size | Content fps | Rendered | Dropped | Judder | Matching |
|---|---|---|---|---|---|---|---|
| 15:07:35 | AV1 | 3840×2160 | 25 | 896 | 1 | 88 % | off |
| 15:08:39 | VP9 | 3840×2160 | 59 | 1618 | 4 | 0 % | off |
| 15:09:02 | VP9 | 1920×1080 | 60 | 804 | 2 | 0 % | off |
| 15:09:16 | VP9 | 2560×1440 | 60 | 490 | 2 | — | off |
| 15:09:47 | AV1 HDR | 3840×2160 | 60 | 1814 | 6 | 0 % | off |
| 15:12:52 | VP9 | 3840×2160 | 59 | 4687 | 7 | 0 % | seamless only, 60 fps accepted |
| 15:13:44 | AV1 | 3840×2160 | 25 | 555 | 0 | 82 % | seamless only, 25 fps accepted, mode kept |
| 15:13:51 | AV1 | 3840×2160 | 25 | 78 | 0 | 70 % | seamless only, 25 fps accepted, mode kept |

Figures come from `dumpsys media.metrics` (frames rendered, dropped, judder rate). Resize: 8 of 8 sessions `playerTransition=0s`. Crashes and ANRs: 0. Native heap 21–30 MB; PSS peak 508 MB. Thermal status 0.
