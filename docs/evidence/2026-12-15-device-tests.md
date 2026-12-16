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

## Not tested yet
- HDR playback on TV B.
- The held-key panel checks (FluxVideo Right, held OK on a switch, held OK on Share).
- A switch with the TV setting at "Always" and a video of at least 10 minutes.
