# FluxShield coverage of the YouTube TV client (2026-12-08)

> **Scope:** Static evidence only: guest TVHTML5 API captures and a Playwright load of `https://www.youtube.com/tv` with the Cobalt Android TV User-Agent, in a cloud Linux VM. This is **not** Cobalt or Android TV hardware evidence.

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
- While FluxShield is on, it observes only the `class` attribute of the bound video's player root (`.html5-video-player`).
- While `ad-showing` is present, it mutes the video and sets the fastest rate the media element keeps (16, 8, 4, then 2), with FluxSpeed held. When the ad ends, or the session ends during it, mute and rate are restored and FluxSpeed reapplies its rate.
- It never seeks and never edits requests. It is part of the local module bundle, not a page script.
- Tests: `tests/unit/stitched-ad-skipper.test.ts` and the runtime case in `tests/unit/media-session-binding.test.ts`.

**Not done:** pruning `daiConfig` (server effect unknown; stalls reported on streams that carry it) and editing player requests.

**Hypothesis:** a stitched response carries no `adPlacements`, `adSlots` or `playerAds`, so the player's ad state comes from the stream and pruning does not hide it. A device capture of a stitched ad decides.

**Device gates:**
1. The class appears on the player root during a stitched ad.
2. Cobalt's media pipeline accepts a rate above 2 (otherwise 2 is used).
3. Audio stays muted only during the ad.
4. Content after the ad plays at the user's rate.

## 4. Evidence limits

- From this VM's IP, guest captures return the player as `UNPLAYABLE` or `LOGIN_REQUIRED`, and feeds carry no ad-bearing items.
- [FEATURES.md](../FEATURES.md) requires a captured response before a rule is relied on. Capture on a TV or residential network, signed out and signed in, covering `browse` (home and other tabs), `search`, `next` and `player`.

## 5. Next actions

1. During the device capture session ([PENDING-WORK.md](../PENDING-WORK.md#3-sequencing)), confirm the masthead path, check for AD badges outside ad slots, and run the stitched-ad gates.
2. The masthead rule reaches TVs through the signed rule channel ([ADR 0004](../adr/0004-fluxshield-signed-rule-channel.md)) once merged, without a new APK.
