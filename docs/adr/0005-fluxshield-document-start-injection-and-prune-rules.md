# ADR 0005 — FluxShield data-driven response rules and document-start activation

Status: accepted. Host-verified; engine build and device validation pending.

## Context
- Response pruning hard-coded its endpoints and member names in Rust. Every change to a YouTube renderer name needed a new APK, and the signed rule channel ([ADR 0004](0004-fluxshield-signed-rule-channel.md)) could not deliver pruning fixes.
- Hiding Shorts, watched videos, end screens, paid promotion notices, sign-in reminders and the idle "still watching" prompt are user choices, not universal blocking. The pruner had no way to apply a rule only when the user turned it on. The owner approved Shorts hiding as a user option on 2026-12-05.
- The local bundle was activated by `evaluateJavaScript` once the primary page finished loading, so page scripts always ran before the runtime and cosmetic layer.
- A passive observation of the TV client in a desktop browser on 2026-12-05 found:
  - The `/tv` document has no `ytInitialData`, only `ytcfg`. Feed and player data arrive as `youtubei/v1` fetches: `guide`, `search`, `navigation/resolve_url`, `player`, `log_event` and `mdx/handoff`.
  - There is no service worker, so the browser-process response hook sees these requests.
  - Search returned Shorts shelves, and the player response carried `endscreen` and `adBreakHeartbeatParams`.
  - The Shorts `reel` endpoints were not observed. Their rules rely on field names that still have to be confirmed on a device.

## Decision
- **Rules are data in the verified list.** Rules of the form `!vf-prune <endpoints> member <key> [if <options>]` or `!vf-prune <endpoints> element <path>[=<token>|=@|>=<number>|>=@] [if <options>]` sit in the same SHA-256- and Ed25519-verified rule list as the network filters. adblock-rust reads them as comments. [response.rs](../../engine/content-filter/src/response.rs) parses them strictly:
  - Endpoints are relative to `https://www.youtube.com/youtubei/v1/`, either exact or `prefix/*`.
  - Paths are at most 16 `key` or `key[]` steps.
  - At most 256 rules, 128-byte tokens and 32 options are allowed.
  - A malformed line rejects the whole snapshot, so the active rules stay in place.
  - Matching keeps the existing single-pass byte-range design. It is bounded at 8 MiB and depth 256, and it fails open.
- **Options are explicit and validated three times.** The six names are `clarity.paid-overlay`, `clarity.end-screen`, `clarity.signin-reminder`, `presence.still-watching`, `feed.shorts` and `feed.watched=<0-100>`. Each layer validates them:
  - FluxSettings schema 4 stores them, all off by default.
  - The bridge guard accepts only `content.setResponseOptions` with `{options}` matching that grammar.
  - `CobaltActivity.sanitizeResponseOptions` rejects anything else before persisting it to `SharedPreferences`. It reapplies the stored value when the bridge initializes, so options apply from the first request after a restart.
  - The Rust parser treats unknown or malformed options as none.
- **List-valued option for hidden channels (extension, 2026-12-07).** `channel.hidden=<id>|<id>|...` carries the channel ids the user hid, and `=@` drops an element whose string at the path equals one of them.
  - FluxSettings stores `contentFilter.hiddenChannels`: ids matching `UC[A-Za-z0-9_-]{22}`, deduplicated, at most 200, exported with the other settings.
  - The bridge guard and `CobaltActivity.sanitizeResponseOptions` accept the name only with 1 to 200 ids of that form. The option string bound is 8192 characters in TypeScript, Java and Rust.
  - Rust accepts a value that is a finite number or a list of at most 256 items of `[A-Za-z0-9_-]{1,64}`. A `>=@` rule needs a number and a `=@` rule needs a list; otherwise the rule stays inactive. Items are compared as exact quoted string tokens, so escaped or numeric values never match.
  - The packaged rule targets `tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items[].menuNavigationItemRenderer.navigationEndpoint.browseEndpoint.browseId`, the "go to channel" entry every video tile carried in the observed browse response. A tile is dropped only when that entry names a hidden channel. A second rule reads the same entry of `lockupViewModel` cards, which carried every search result observed on 2026-12-22.
- **Document-start activation through the upstream API.** Patch 0004 exposes `Shell::AddDocumentStartJavaScript`, a thin wrapper over `components/js_injection` `JsCommunicationHost::AddDocumentStartJavaScript`. This is the same mechanism Cobalt uses for its own polyfills in `Shell::RegisterInjectedJavaScript`.
  - The verified bundle is registered for `https://www.youtube.com` only, once per shell.
  - The bundle activates only in the top-level `/tv` document.
  - The load-time `evaluateJavaScript` path stays as the fallback for a document that started before registration.
  - The two evaluations share no module scope, so the runtime claims the document with a non-enumerable `Symbol.for('vireoplay.tv.active-document')` property and releases it on `pagehide`. The runtime starts at `DOMContentLoaded` when the script runs while the document is still loading.
- **VireoPlayTV category in the Settings page (extension, 2026-12-07).** Many remotes have no Menu key. The TV client builds its Settings page from the `youtubei/v1/account/get_setting` response, fetched at startup, whose top-level `items` array lists the setting categories.
  - `engine/content-filter/src/settings_entry.rs` inserts one fixed `settingCategoryCollectionRenderer` (id `SETTING_CAT_VIREOPLAY_TV`) as the first item. Like the client's first native category it has no heading. It holds one `settingActionRenderer`, "VireoPlayTV settings", with a summary, an "Open settings" button label and an original 240x240 PNG icon inlined as a `data:` URL, so the page loads no extra resource. Its only command is the custom action `flux.ui.toggleSettings`, which `TvCommandAdapter` already handles and keeps from the client. The category is compiled into the module and never read from rule lists.
  - The texts follow the system locale, which the engine passes from `base::android::GetDefaultLocaleString()`: Spanish for `es`, English otherwise. The panel resolves its language from the same system locale, and `tests/regression/settings-entry.test.ts` checks that the action titles equal the panel names in both languages.
  - The insertion runs in the same browser-process response hook, for the authorized TV origin only, and also while the FluxShield switch is off, so the panel stays reachable. With the switch off nothing is blocked or pruned. It copies the body verbatim, inserts at one offset, skips bodies that already hold the category id, and fails open on malformed JSON, size above 8 MiB, depth above 128 or a missing top-level `items`.
  - Checked in the live client (signed out, Cobalt user agent, cloud browser, client 7.20261206): "VIREOPLAY TV" is the first section of Settings; D-pad focus on it opens nothing; OK on its action opens the panel; no new page error. Rechecked the same way after the entry gained its icon, summary and button: "Ajustes de VireoPlayTV" is the first row, the detail pane shows the icon, the summary and "Abrir ajustes", and OK opens the panel. The Rust insertion was run on the captured live response, giving the first category ids `SETTING_CAT_VIREOPLAY_TV`, `SETTING_CAT_TVHTML5_DEVICE`.
- **Streaming wait cap (extension, 2026-12-08).** `!vf-sabr backoff-max <ms>` (0 to 5000, at most one line) enables a cap on the wait the streaming server asks the player to observe before its next video request. Older engines read the line as a comment, so it needs no grammar change.
  - Format: a streaming response is a sequence of parts, each a part type, a payload length and the payload, with a variable-width integer header whose leading one bits give the count of following little-endian bytes. Part 35 is the next-request policy, a protobuf message whose field 4 is the wait in milliseconds.
  - [stream_policy.rs](../../engine/content-filter/src/stream_policy.rs) runs only for `https://*.googlevideo.com/videoplayback` requests with `sabr=1`, on bodies up to 4096 bytes. It walks every part and the whole policy message, lowers each wait above the cap in place by writing the cap with the same encoded width, and leaves the body unchanged on any framing it cannot read. Media parts are never touched.
  - The loader holds a streaming response only when it has status 200, type `application/vnd.yt-ump` and a declared length of 1 to 4096 bytes. Every other streaming response keeps its original pipe, with no added copy or delay.
  - The packaged rules set 500 ms. The cap still spaces requests if the server keeps answering with a wait, and a rule release can change or remove it without a new APK.
- **Player request mark (extension, 2026-12-08).** `!vf-request no-ad-playback`, optionally followed by `unless <option>` (at most one line), marks the TV player request as playback without ads. Older engines read the line as a comment.
  - Why: the player request carries `playbackContext.contentPlaybackContext`, which describes the playback to the server. With the player's ad schedules removed, the server can still treat the playback as one with a preroll due and hold the media for it. Its `isInlinePlaybackNoAd` member states that the playback runs without ads, so no preroll is due.
  - [request_policy.rs](../../engine/content-filter/src/request_policy.rs) runs only for `https://www.youtube.com/youtubei/v1/player` request bodies up to 64 KiB. It inserts `"isInlinePlaybackNoAd":true` as the first member of that object, or replaces a `false` value, and copies every other byte verbatim. It leaves the body unchanged on malformed JSON, depth above 64, a missing object, a repeated or escaped key on the path, or a value that is not a boolean.
  - Extension, 2026-12-24: the same line also marks `get_watch` and `reel/reel_item_watch`, the other requests that start a playback. There the context can sit at the top level or under `playerRequest`; the top level wins. The limits and the unchanged-on-doubt rule are the same.
  - The request proxy reads only a POST body held in one in-memory element, before the request leaves the browser process. It sends a copy of the request with the new body and lets the network stack derive its length. Every other request is forwarded as it was.
  - Since 0.1.24 the residual playback switch never emits `ads.fast-forward`. Android strips that legacy option on restore. Signed rules retain the gate for older clients. The player request mark and schedule pruning remain independent of residual playback and DRM.
  - This is a browser-process rewrite, not a page-world hook on `JSON.stringify` or `fetch`, which this decision rejects.
- **Prefetched playback (extension, 2026-12-24).** `navigation/resolve_url` loses `adPlacements`, `adSlots` and `playerAds`. The reference lists name `endpoint.watchEndpoint.unserializedPrefetchData.playerResponse` in that response, and the TV client calls the endpoint. The response observed on 2026-12-05 had no prefetched player response, so the rules are preventive there. `reel/*` also loses `adSlotRenderer` array elements.
- **Scope.** No local proxy or MITM, no remote scripts, and no patching of page `fetch` or `JSON.parse`. The bridge exposes no new privilege beyond setting the option string.

## Alternatives rejected
- **Page-world hooks on `fetch`, `XMLHttpRequest` or `JSON.parse`.** Page scripts can bypass or reorder them, they run in the page's realm, and the owner baseline forbids global JSON monkey-patching. The browser-process hook sees every authorized response before the page does.
- **A local proxy that decrypts TLS.** It would break certificate trust, widen privileges and duplicate the network stack.
- **CSS hiding only.** The data is still fetched and acted on (for example the idle prompt), and the layout keeps gaps. The cosmetic layer stays as a complement.
- **Hard-coded Rust rules per feature.** Each renderer change would need an APK. With data rules, signed rule releases can deliver fixes.

## Consequences and removal
- **Pending gates.** The engine build with GTests `AppliesOptionGatedRulesOnlyWhenEnabled` and `AddsVireoPlayCategoryToSettingsEvenWithFluxShieldOff`; a device check of the Settings category signed in and signed out; plus device capture of `reel`, `browse` and `next` responses to confirm the field names in [default-rules.txt](../../engine/content-filter/lists/default-rules.txt). A device check that each option hides only its target, and that playback, seek and resume are unchanged.
- **Removal.** Retire the document-start wrapper when upstream Cobalt offers embedder bundle injection. Retire the response hook when upstream exposes an embedder response filter.
