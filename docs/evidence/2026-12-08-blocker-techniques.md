# How content blockers act on the YouTube TV client, and what FluxShield covers (2026-12-08)

> **Scope:** Research only. Public filter lists, public TV-client filter scripts, guest TVHTML5 API captures and a Playwright load of `https://www.youtube.com/tv` with the Cobalt Android TV User-Agent, in a cloud Linux VM. This is page-level and static evidence, **not** Cobalt or Android TV hardware evidence. Techniques are described generically; no third-party product is named.

## 1. Where blockers act, by platform

| Platform | Layer | Technique | Cost |
|---|---|---|---|
| Smart TV web runtimes (script injected into the TV client) | Page script, loaded before the client | Hook on `JSON.parse`. It deletes `adPlacements`, `playerAds`, `adSlots`, and in some scripts `adBreakHeartbeatParams`. It drops feed items by ad renderer keys or by an AD badge style. To bound the walk, it skips large subtrees (`streamingData`, `formats`, `adaptiveFormats`, `captionTracks`, `thumbnails`, `heatmap`) and stops at depth 12. Late-loaded ad slots are hidden with CSS (`ytlr-ad-slot-renderer`) and focus is moved off them. | A second walk of every parsed JSON object on the page's main JS thread, on every parse. A page script also adds attack surface. |
| Android TV builds on Cobalt that are not FluxShield | Same script, injected into the Cobalt web module, plus some network rules | Same as above. | Same as above. |
| Browser filter lists | Response rules and network rules | `json-prune` of `adPlacements`, `adSlots` and `playerAds`, also under `playerResponse` and `[].playerResponse`. A regex replacement on `/player` that removes `adPlacements` and **keeps** `adBreakHeartbeatParams`. A network rule for `initplayback` with `c=TVHTML5` and `oad=`. Their client switch against server-inserted ads returns early on `/tv#/`. | Network and response rules are cheap. Scriptlets have page-script cost. |
| Closed TV and console apps | DNS or router only | Not effective against YouTube ads, which come from the same hosts as the content. | — |
| All platforms | — | Server-side inserted ads (SSAI) cannot be removed by a client. | — |

Cobalt 27.lts.22 has no built-in content blocker. Its only embedder hook for request filtering is `WillCreateURLLoaderFactory`, which FluxShield already uses.

## 2. FluxShield against those techniques

| Concern | Other blockers | FluxShield ([ADR 0005](../adr/0005-fluxshield-document-start-injection-and-prune-rules.md)) |
|---|---|---|
| Removing ad data from JSON | Page-script hook, which walks objects after they are parsed | Native `!vf-prune` byte pruning **before** the JS engine parses. Capped at 8 MB and limited to authorized `youtubei/v1` responses. There is no page script and no second walk. |
| Walk cost | Subtree skip lists and a depth limit | Pruning visits only the paths that rules name. There is no generic walk. |
| Network | `initplayback ... oad=` rule | adblock-rust network rules. Every redirect is re-checked. |
| Late cosmetic fallback | Permanent CSS and an observer | Static stylesheet. The observer runs only while the engine reports generic `##.class`/`###id` rules (PR #134). |
| Thread | Page main JS thread | Each URL loader factory runs on its own sequence, never on the browser UI thread (PR #134). |
| SSAI | Not possible | Not possible, the same limit. |

## 3. Signals found in the live TV client code

Client `7.20261206.19.00`; player scripts `tv-player-es6` `4478f82b` and a TCL variant `b1b8fc03`. The app code is in the kabuki bundles.

| Signal | What the client does with it | FluxShield today | Decision |
|---|---|---|---|
| `tvMastheadRenderer` | The Home masthead ad. It is a direct section of the browse section list, sized and rendered beside `adSlotRenderer`, and its metadata carries an ad badge (`BADGE_STYLE_TYPE_AD_STARK`) and an ad disclosure banner. The ad slot component can also render it as its fulfilled content. | **Adopted 2026-12-08.** | `!vf-prune browse element tvMastheadRenderer` plus the cosmetic fallback `www.youtube.com##ytlr-tv-masthead-renderer`. Reference TV scripts remove the same key. The live client code fixes the structure. A captured response must still confirm the path. |
| `BADGE_STYLE_TYPE_AD`, `BADGE_STYLE_TYPE_AD_STARK`, `AD_BADGE_ATTRIBUTE_TYPE_SPONSORED` | Ad badges. In the TV client they are read from `adBadge` on the masthead metadata and from `adBadgeRenderer` in the ad attribution of ad slots. Both sit inside `tvMastheadRenderer` or `adSlotRenderer`. | Covered through the parent elements | **No separate badge rule.** The reference TV script keys on `BADGE_STYLE_TYPE_ADS`, a value that does not appear in the current TV client code, so on TV that check matches nothing. Normal tiles carry badges under `tileMetadataRenderer.lines[].lineRenderer.items[].lineItemRenderer.badge` (seen with `BADGE_STYLE_TYPE_SIMPLE` in captures). Add a badge rule only if a capture shows an AD badge there. |
| `adsControlFlowOpportunityReceivedCommand` | Its resolver only schedules delayed telemetry (`enableDelayedPacfLoggingTvMs`). It renders no ad. | Not covered | **No rule.** Pruning it costs CPU and removes nothing visible. |
| `adBreakHeartbeatParams` | Player heartbeat during ad breaks. Public lists keep it on purpose; one TV script removes it. | Kept | **Keep it.** Removing it risks playback start and removes nothing visible. |
| Player ad slots (`adSlots`, which trigger `OPPORTUNITY_TYPE_PLAYER_RESPONSE_RECEIVED`) | Schedule player ads | Pruned | No change. |

## 3b. Server-stitched ads (SSAI): published methods and the TV player

Published methods, by technique:
- **Avoid the stitch (web client only).** The `/youtubei/v1/player` request body is edited (`clientScreen: "CHANNEL"` or alternative `params`, with a user-agent marker). When the player still reports a stitched ad (`getStatsForNerds().debug_info` starting with `SSAP, AD`), the video is reloaded with the next variant. The same code returns early on `https://www.youtube.com/tv#/`, so it is not applied to the TV client.
- **Skip while it plays (a Smart TV build).** A stitched ad is recognized by a player response that carries `adBreakHeartbeatParams` without `adPlacements`, `adSlots` or `playerAds`. During the ad, the player state is checked (`ad-showing`/`ad-interrupting`, `getAdState()`, a Skip button). The ad is muted, played at 16x, and skipped, then sound and speed are restored. No success rate is published.

What the current TV player script (`tv-player-es6`) shows:
- SSAI is configured per video by `playerResponse.playerConfig.daiConfig`. Its fields are `enableDai`, `enableServerStitchedDai`, `ssaEnabledPlayback`, `enablePreroll`, and `daiType` (`DAI_TYPE_SS_DISABLED`, `DAI_TYPE_CLIENT_STITCHED`, `DAI_TYPE_UNSPECIFIED`).
- The player reports a DAI state code derived from `daiConfig` with its streaming requests: 3 when `daiConfig` is absent.
- Content/ad transitions inside one stream switch the player type (1 = content, 2 = ad) and publish `serverstitchedvideochange`.
- The player has its own skip for stitched ads (`Unexpected failure to skip a server stitched ad` is its failure log). It exposes `getAdState`, and sets the `ad-showing`/`ad-interrupting` classes from ad slot layouts.

Consequence for FluxShield:
- The Smart TV report identifies stitched responses as ones that carry no `adPlacements`, `adSlots` or `playerAds`. Native pruning therefore has nothing to remove from them. In that case the player's ad state comes from the stream, not from the pruned response (**hypothesis** until a device capture shows a stitched ad).
- **Implemented 2026-12-08 (host-verified):** `modules/playback/stitched-ad-skipper.ts`, wired through `MediaSessionBinding`.
  - While FluxShield is on, it observes only the `class` attribute of the bound video's player root (`.html5-video-player`).
  - While `ad-showing` is present, it mutes the video and sets the fastest rate the media element keeps (16, 8, 4, then 2), and FluxSpeed is held. When the ad ends, or the session ends during it, the user's mute and rate are restored and FluxSpeed reapplies its rate.
  - It never seeks and never edits requests. It is part of the local module bundle, not a page script, so ADR 0005's rule against filtering page scripts is kept.
  - Tests: `tests/unit/stitched-ad-skipper.test.ts` and the runtime case in `tests/unit/media-session-binding.test.ts`.
- **Not done:** pruning `daiConfig`, because its effect on the server is unknown and a report shows streams stalling with it; and editing player requests, which the published method applies to the web client only.
- **Device gates:**
  1. The class appears on the player root during a stitched ad.
  2. Cobalt's media pipeline accepts a rate above 2 (otherwise 2 is used).
  3. Audio stays muted only during the ad.
  4. Content after the ad plays at the user's rate.

## 4. Evidence limits

- From this VM's IP, guest captures return the player as `UNPLAYABLE` or `LOGIN_REQUIRED`, and the feeds carry no ad-bearing items. The new candidate rules therefore have no captured response path yet.
- [FEATURES.md](../FEATURES.md) requires a captured response before a rule is added. The capture must come from a TV or a residential network, both signed out and signed in, and cover `browse` (home and other tabs), `search` and `next`.

## 5. Next actions

1. Done 2026-12-08: the masthead rule and its cosmetic fallback are in `default-rules.txt`, with a host Rust test that removes the masthead section and keeps the shelves byte for byte. The rule reaches TVs through the signed rule channel ([ADR 0004](../adr/0004-fluxshield-signed-rule-channel.md)) once merged, without a new APK.
2. Of the 14 keys in the reference TV script's list, only `adSlotRenderer`, `tvMastheadRenderer`, `inFeedAdLayoutRenderer` and `adPlacementRenderer` appear in the current TV client code. The first two are pruned. `inFeedAdLayoutRenderer` appears only as a type declaration, and `adPlacementRenderer` lives inside `adPlacements`, which is already pruned. The other ten are web or mobile renderers.
3. During the device capture session ([PENDING-WORK.md](../PENDING-WORK.md#3-sequencing)), confirm the masthead path, and check whether any tile carries an AD badge outside an ad slot.
4. Do not add rules for `adsControlFlowOpportunityReceivedCommand` or `adBreakHeartbeatParams`.
