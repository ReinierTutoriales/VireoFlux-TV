# Pending work and implementation plan

Status: plan, not implemented. Updated 2026-12-05. Statements marked **hypothesis** need device evidence before implementation starts. Scope stays under [FEATURES.md](FEATURES.md). Evidence goes to [VALIDATION.md](VALIDATION.md) and progress to [ROADMAP.md](ROADMAP.md).

## 1. Open gates on delivered work

| Item | State | Next action | Owner |
|---|---|---|---|
| Engine build of #94 (patches 0001 and 0004) | Dispatched on `6ad2063`: full APK [run 47547709820](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547709820), engine GTests [run 47547746342](https://github.com/ReinierTutoriales/VireoFlux-TV/actions/runs/47547746342) | Record the result in VALIDATION. On failure, fix the cause in the same PR and dispatch once | Maintainer |
| Merge order | #92, #93, #94 (FluxShield) and #95 (player tools) are open | Review and merge in that order; #95 targets the #94 branch | Owner |
| Signed rule channel activation | No trust anchor yet | Key generation, `RULES_SIGNING_KEY` secret and first release ([ADR 0004](adr/0004-fluxshield-signed-rule-channel.md#activation-owner)) | Owner |
| Device validation | Nothing validated on Android TV hardware | Run the device gates below on one target TV and record the device, OS and APK digest | Owner with maintainer |

Device gates, in this order:
1. Install the APK and confirm playback, D-pad, suspend and resume.
2. FluxShield:
   - Capture `player`, `next`, `browse`, `search`, `guide` and `reel` responses through a devel build's network log. Confirm every `!vf-prune` path in [default-rules.txt](../engine/content-filter/lists/default-rules.txt) and fix mismatches with a rule release, not an APK.
   - Check that each option hides only its target.
   - Confirm activation at document start.
3. Player tools:
   - Whether the TV client already handles number keys.
   - Whether the dim and black layers cover video drawn on a separate surface.
   - QR scanning from viewing distance.
   - Settings restore and reset after an app restart.

## 2. Features not implemented

### FluxCodec: codec preference (AV1, VP9, AVC)
- **Goal.** The user chooses a preferred video codec. Only codecs this TV decodes in hardware are offered, and the choice falls back to Auto when it is not available.
- **Facts.** The pinned engine answers video support in `MediaIsVideoSupported(SbMediaVideoCodec, ...)` (`starboard/android/shared/media_is_video_supported.cc`). The TV client chooses formats from what the engine reports as supported.
- **Design.** A native gate, not a page script:
  - **Patch 0004.** A bridge method `setVideoCodecPreference(String)` accepts `auto`, `av1`, `vp9` or `avc`, persists the choice and passes it over JNI.
  - **Starboard adapter patch.** `MediaIsVideoSupported` reports a disallowed codec as unsupported only while another allowed codec is available in hardware. The available set comes from `MediaCodecList`, once per process.
  - **`capabilities.query`.** Adds the hardware codec list, so FluxUI offers only real options.
- **Rejected.**
  - Overriding `MediaSource.isTypeSupported` in the page: a global API monkey-patch that page scripts can bypass.
  - Pruning formats from the player response: the TV client may negotiate formats with the server (**hypothesis**), so pruning could remove nothing or break playback.
- **Evidence first.** Confirm on the device that changing the reported support changes the selected format, and that an Auto fallback never leaves a video without a playable format.
- **Build impact.** Engine patch and engine build.
- **Tests.**
  - Java decision logic with `javac`.
  - Bridge validation in TS.
  - A GTest or Starboard unit test for the gate.
  - A device check per codec.

### FluxGuide: side menu (guide) visibility
- **Goal.** Hide side-menu entries the user does not want.
- **Design.**
  - **Hiding.** Option-gated `!vf-prune guide element ...` rules that match entries by their stable browse identifier. One option per known entry, named `guide.hide-<entry>`, added to `RESPONSE_OPTION_NAMES`, the native allow-list and FluxUI together; the existing drift test enforces this. No new engine code.
  - **Reordering.** Not planned. Prune rules only remove data, and reordering the rendered menu would mean moving focusable nodes the TV client owns, which risks broken D-pad focus. Reconsider only with a supported data-level ordering mechanism.
- **Evidence first.** Capture the `guide` response on the device. The exact entry structure and identifiers are not yet observed (**hypothesis**).
- **Build impact.** Rules and bundle only, after the identifiers are confirmed. The native option allow-list is in patch 0004, so new option names need one engine build. To avoid one build per future entry, allow `guide.hide-*` names by pattern in that same change.

### FluxActions: long-press menu
- **Already present.** "Play next" and "Add to queue", injected by `TvCommandAdapter` (`core/commands/tv-command-adapter.ts`).
- **Pending.** "Not interested" and "Open channel".
- **Design.** Add an entry only when the TV client's own long-press menu lacks it (**hypothesis** that it already offers both). A missing entry reuses `makeMenuActionItem` and dispatches the client's own command for that item. VireoFlux sends no feedback request of its own.
- **Evidence first.** A device check of the client's long-press menu on home, search and watch-next tiles.
- **Build impact.** Bundle only.

### FluxVault export and import between devices
- **Delivered.** Consistent writes (CFG-01), backup, restore and reset (#95).
- **Pending.** Moving settings to another TV.
- **Options**, for the owner to decide:
  1. **File.** Export and import through the Android storage picker (`ACTION_CREATE_DOCUMENT` / `ACTION_OPEN_DOCUMENT`), offered only when the device resolves those intents, since many TVs ship no document picker. Patch 0004 bridge methods; the schema is validated by the existing migration; bounded at 64 KiB. Needs an engine build.
  2. **QR export only.** Extend the FluxShare encoder to multi-block versions. Import would still need a channel, so this alone does not move settings.
  3. **Phone pairing.** A phone sends settings over the existing local pairing. It needs an authenticated local protocol and its own security review. Not recommended for v1.
- **Recommendation.** Option 1, with capability detection.

### Native screen brightness (dropped from FluxDim)
FluxDim uses a black layer in the page. Native window brightness would need an engine patch and gives no measured benefit, so it is not planned. Reconsider only if the device check shows that the layer cannot cover the video.

## 3. Sequencing
1. Close the open gates (section 1) on delivered work.
2. Run one device capture session that collects the evidence for FluxGuide, FluxActions, FluxCodec and the FluxShield rule paths.
3. Make the bundle-only and rule changes (FluxGuide hiding, missing FluxActions entries) in one PR.
4. Make the native changes (FluxCodec, the `guide.hide-*` allow-list pattern and, if approved, settings file export and import) in one PR, with a single engine build.

Each step follows the workflow in [AGENTS.md](../AGENTS.md): one coherent PR, local checks, one engine dispatch per native batch, and evidence recorded in VALIDATION.
