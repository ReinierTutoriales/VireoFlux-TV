# FluxShield rule audit against the live TV client (2026-12-22)

> **Scope:** A Playwright (Chromium) load of `https://www.youtube.com/tv` with a Cobalt 27.lts.30 Android TV user agent, in a cloud VM, signed out as a guest, **without** FluxShield. That shows what the client receives before filtering. This is not Cobalt or Android TV hardware evidence. Video media did not play, because the VM cannot reach `googlevideo.com` or `ytimg.com` media hosts.

Owner request: find which parts of FluxShield do real work and remove only what is shown to be unnecessary.

## Session

Home (five rows), the Music, Gaming, News, Sports and Live pages (four rows each), search ("musica"), one video opened from Music and one from a watch link: 307 requests, 25 `youtubei/v1` responses (1 guide, 12 browse, 1 search, 7 player, 1 next, plus handoff and feedback). Each network rule was checked with the bundled rules in adblock 0.14.0 against every request, in two ways: on its own, and by whether removing it from the full list changes any decision.

## Network rules

| Rule | Requests decided by it | Result |
|---|---:|---|
| `\|\|youtube.com/youtubei/v1/log_event` | 7 | Works |
| `\|\|googlevideo.com/initplayback?…c=TVHTML5&*oad=` | 2 | Works (ad stream initialization, `oad=3200`) |
| `\|\|doubleclick.net^$third-party` | 1 | Works (`static.doubleclick.net/instream/ad_status.js`) |
| `\|\|youtube.com/pagead/` | 1 | Works (`/pagead/adview`, as XHR) |
| googlesyndication, googleadservices, adservice, 2mdn, imasdk, googletagservices, `api/stats/ads`, `ptracking`, `player/ad_break` | 0 | Not observed: these follow ad playback, which did not run here. Kept. |
| `@@\|\|googlevideo.com^`, `@@\|\|accounts.google.com^`, `@@\|\|ytimg.com^`, `@@\|\|youtubei.googleapis.com^` | 0 | No effect with the bundled list. No block rule targets these hosts, and the only googlevideo block is `important`, which overrides the exception. They are kept as guards for sign-in, thumbnails and playback in case a later signed rule is broader. |

The four requests that work were added to `engine/content-filter/tests/fixtures/network-coverage.tsv`, so a rule change that stops blocking them fails `cargo test`.

## Response pruning (`!vf-prune`)

Observed in the responses, so the rules act on this client:
- `adPlacements` in `player`.
- `adSlotRenderer` in `search`.
- `feedNudgeRenderer` on signed-out Home.
- `endscreen` in `player`.
- Shorts: the shelf type `TVHTML5_SHELF_RENDERER_TYPE_SHORTS`, 82 `LOCKUP_CONTENT_TYPE_SHORT` items in search, `reelWatchEndpoint` in guide, browse and search, `launchToShorts`, and the `YOUTUBE_SHORTS_FILL_24` guide icon.
- Guide entries for Music, Live and Gaming.
- Watched progress (`percentDurationWatched`, 8).
- The long-press channel path used by hidden channels (154 browse and 107 search tiles).

Not observed in this guest session, kept:
- `adSlots`, `playerAds`, `tvMastheadRenderer`, Shorts `isAd`, `paidContentOverlay`, `alertWithActionsRenderer` and `youThereRenderer`.
- The tile Shorts type and the lockup `startPercent`.
- The News and Sports guide entries. They are absent from the guest guide, but their browse pages load.

These need signed-in, ad-bearing or longer sessions, which is why the earlier [coverage evidence](2026-12-08-fluxshield-tv-coverage.md) lists them.

## Cosmetic rules

The client rendered `ytlr-ad-slot-renderer`, so that rule works. `ytlr-tv-masthead-renderer` was not rendered for a guest and is kept.

## Decision

Nothing was shown to be unnecessary. No rule, path or code was removed, and the bundled and signed rules are unchanged. Next step: repeat the same audit on a TV with a devel build (signed in, playing ads) to observe the rules above that were not seen here.
