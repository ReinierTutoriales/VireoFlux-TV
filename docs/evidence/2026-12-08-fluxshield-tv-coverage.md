# FluxShield coverage of the YouTube TV client (2026-12-08)

> Historical behavior. The [current blocking contract](../FLUXSHIELD.md#prioridad-del-bloqueo) supersedes the alternative ad mode below from 0.1.24 onward.

> **Scope:** Static evidence only: guest TVHTML5 API captures and a Playwright load of `https://www.youtube.com/tv` with the Cobalt Android TV User-Agent, in a cloud Linux VM. This is **not** Cobalt or Android TV hardware evidence.

The later [maintenance audit](2026-12-08-fluxshield-maintenance-audit.md) records the source-level findings and the targeted device validation plan.

## 1. Where FluxShield acts

| Concern | FluxShield ([ADR 0005](../adr/0005-fluxshield-document-start-injection-and-prune-rules.md)) |
|---|---|
| Ad data in JSON | Native `!vf-prune` byte pruning **before** the JS engine parses. Capped at 8 MB; only authorized `youtubei/v1` responses. No page script, no second walk of parsed objects. |
| Walk cost | Pruning visits only the paths that rules name; no generic walk, no depth-unbounded search. |
| Network | adblock-rust network rules; every redirect is re-checked. |
| Cosmetic fallback | Static stylesheet. The observer runs only while the engine reports generic `##.class`/`###id` rules (PR #134). |
| Thread | Each URL loader factory runs on its own sequence, never on the browser UI thread (PR #134). |
| Server-stitched ads | Cannot be pruned; a playback fallback applies (section 3). |

Cobalt 27.lts.22 has no built-in content blocker. Its only embedder hook for request filtering is `WillCreateURLLoaderFactory`, which FluxShield already uses.

## 2. Signals found in the live TV client code

Client `7.20261206.19.00`; player scripts `tv-player-es6` `4478f82b` and a TCL variant `b1b8fc03`. The app code is in the kabuki bundles.

| Signal | What the client does with it | Decision |
|---|---|---|
| `tvMastheadRenderer` | The Home masthead ad. A direct section of the browse section list, sized and rendered beside `adSlotRenderer`; its metadata carries an ad badge (`BADGE_STYLE_TYPE_AD_STARK`) and an ad disclosure banner. The ad slot component can also render it as fulfilled content. | **Adopted 2026-12-08:** `!vf-prune browse element tvMastheadRenderer` plus the cosmetic fallback `www.youtube.com##ytlr-tv-masthead-renderer`. A captured response must still confirm the path. |
| `BADGE_STYLE_TYPE_AD`, `BADGE_STYLE_TYPE_AD_STARK`, `AD_BADGE_ATTRIBUTE_TYPE_SPONSORED` | Read from `adBadge` on the masthead metadata and from `adBadgeRenderer` in the ad attribution of ad slots; both sit inside `tvMastheadRenderer` or `adSlotRenderer`. | **No separate badge rule.** Normal tiles carry badges under `tileMetadataRenderer.lines[].lineRenderer.items[].lineItemRenderer.badge` (seen with `BADGE_STYLE_TYPE_SIMPLE`). Add a rule only if a capture shows an AD badge there. |
| `adsControlFlowOpportunityReceivedCommand` | Its resolver only schedules delayed telemetry (`enableDelayedPacfLoggingTvMs`). | **No rule.** Pruning it costs CPU and removes nothing visible. |
| `adBreakHeartbeatParams` | Player heartbeat during ad breaks. | **Keep it.** Removing it risks playback start and removes nothing visible. |
| `adSlots` (trigger `OPPORTUNITY_TYPE_PLAYER_RESPONSE_RECEIVED`) | Schedule player ads. | Already pruned. |
| Other ad renderer names | Of the web and mobile ad renderer names checked, only `adSlotRenderer`, `tvMastheadRenderer`, `inFeedAdLayoutRenderer` and `adPlacementRenderer` appear in the TV client. `inFeedAdLayoutRenderer` is only declared; `adPlacementRenderer` lives inside `adPlacements`, already pruned. | No further rules. |

## 3. Server-stitched ads and the TV player

What the TV player script shows:
- Stitching is configured per video by `playerResponse.playerConfig.daiConfig` (`enableDai`, `enableServerStitchedDai`, `ssaEnabledPlayback`, `enablePreroll`, `daiType`: `DAI_TYPE_SS_DISABLED`, `DAI_TYPE_CLIENT_STITCHED`, `DAI_TYPE_UNSPECIFIED`).
- The player reports a DAI state code derived from `daiConfig` with its streaming requests (3 when `daiConfig` is absent).
- Content/ad transitions inside one stream switch the player type (1 = content, 2 = ad) and publish `serverstitchedvideochange`. The player exposes `getAdState` and marks its root with `ad-showing`/`ad-interrupting` during an ad.

**Implemented 2026-12-08 (host-verified):** `modules/playback/stitched-ad-skipper.ts`, wired through `MediaSessionBinding`.
- While FluxShield and "Fast-forward video ads" are both on, it observes only the `class` attribute of the bound video's player root (`.html5-video-player`).
- While `ad-showing` is present, it mutes the video and sets 4, the fastest rate the engine plays (2 if the element refuses 4), with FluxSpeed held. Cobalt's Blink accepts up to 16, but the Starboard player clamps every rate to 4 (`player_worker.h`, `kMaximumPlaybackRate`, at `5b112bd`), so a higher request would only make the page read a rate the video never runs at. With audio passthrough to a receiver, Starboard plays only at 1 (`audio_renderer_passthrough.cc`), so ads are muted but not sped up. When the ad ends, or the session ends during it, mute and rate are restored and FluxSpeed reapplies its rate.
- It never seeks and never edits requests. It is part of the local module bundle, not a page script.
- Tests: `tests/unit/stitched-ad-skipper.test.ts` and the runtime case in `tests/unit/media-session-binding.test.ts`.

**Not done:** pruning `daiConfig` (server effect unknown; stalls reported on streams that carry it) and editing player requests.

**Hypothesis:** a stitched response carries no `adPlacements`, `adSlots` or `playerAds`, so the player's ad state comes from the stream and pruning does not hide it. A device capture of a stitched ad decides.

**Device gates:**
1. The class appears on the player root during a stitched ad.
2. Cobalt's media pipeline accepts a rate above 2 (otherwise 2 is used).
3. Audio stays muted only during the ad.
4. Content after the ad plays at the user's rate.

## 3b. Black video with FluxShield on: the player's preroll check

What the TV player script shows (`tv-player-es6`):
- When the streaming server sends a context update of type 5 (scope 4), and `html5_enable_t1_enf_on_sabr` is on, the player checks its player response for a preroll. The preroll is an `adPlacements` entry of kind `AD_PLACEMENT_KIND_START`, or an `adSlots` entry triggered `SLOT_TRIGGER_EVENT_BEFORE_CONTENT`.
- Without one, it logs `MBSTAT` 0 and publishes `onAbnormalityDetected`. The update is also stored and sent back with later streaming requests.
- FluxShield removes those schedules from `player`, so this check always fails while it is on.

**Hypothesis:** the server then holds the media for a while, and the screen stays black until it releases it. Nothing in the client code shows how long the hold lasts.

**Implemented 2026-12-08 (host-verified): the FluxShield switch "Fast-forward video ads"** (`contentFilter.fastForwardPlayerAds`, response option `ads.fast-forward`, default off).
- With it on, the `player` and `reel/*` ad schedules are kept. The player then runs its ads, and the stitched-ad fallback (section 3) mutes them and plays them at the fastest accepted rate.
- Ad data in `next`, `browse` and `search` is still removed.
- The rules use the new `unless <option>` form (rule grammar 3). Engines that read grammar 2 or older refuse such a rule release and keep their current rules.

**Second cause, implemented 2026-12-08 (host-verified): the streaming wait.** The streaming server tells the player how long to wait before its next video request, in the next-request policy of a streaming response. When the ads of a playback were removed, that wait can hold the player for several seconds with nothing on screen, for an ad that no longer exists. The engine now lowers waits above 500 ms to 500 ms in small streaming responses, natively and before the player reads them ([ADR 0005](../adr/0005-fluxshield-document-start-injection-and-prune-rules.md)). It applies whenever FluxShield is on, with or without "Fast-forward video ads".

**Third measure, implemented 2026-12-08 (host-verified): the player request mark.** The player request tells the server about the playback in `playbackContext.contentPlaybackContext`. The engine now adds `isInlinePlaybackNoAd: true` there, natively and before the request is sent, so the server is told that the playback runs without ads and has no preroll to expect. It applies while FluxShield is on and "Fast-forward video ads" is off ([ADR 0005](../adr/0005-fluxshield-document-start-injection-and-prune-rules.md)). Whether the server honors the mark on every playback is not established; the streaming wait cap stays as the fallback.

**Device test that decides the cause:** on the same video, compare three runs:
1. FluxShield off.
2. FluxShield on.
3. FluxShield on with "Fast-forward video ads".

If only run 2 stays black, record the timing of the first audio and frame. A start delayed by seconds that ends on its own points to the streaming wait; a screen that stays black points to the preroll check. In a devel network log, check that the small streaming responses carry `application/vnd.yt-ump` with a declared length (otherwise the cap never applies), and that the request rate stays bounded. This comparison changes both the scheduling data and the local fast-forward policy. It does not assign causality to the server or justify changing the default on its own.

## 4. Evidence limits

- From this VM's IP, guest captures return the player as `UNPLAYABLE` or `LOGIN_REQUIRED`, and feeds carry no ad-bearing items.
- [FEATURES.md](../FEATURES.md) requires a captured response before a rule is relied on. Capture on a TV or residential network, signed out and signed in, covering `browse` (home and other tabs), `search`, `next` and `player`.

## 5. Next actions

1. During the device capture session ([PENDING-WORK.md](../PENDING-WORK.md#3-sequencing)), confirm the masthead path, check for AD badges outside ad slots, and run the stitched-ad gates.
2. The masthead rule reaches TVs through the signed rule channel ([ADR 0004](../adr/0004-fluxshield-signed-rule-channel.md)) once merged, without a new APK.
