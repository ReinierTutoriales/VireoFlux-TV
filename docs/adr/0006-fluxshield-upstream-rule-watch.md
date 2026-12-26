# ADR 0006 — FluxShield upstream rule watch and update policy

Status: accepted. The daily watcher and the signed rules channel are active. The watcher last reported success on December 7, 2026, in [run 47898687932](https://github.com/ReinierTutoriales/VireoPlayTV/actions/runs/47898687932). A live comparison against the eight configured source files on December 8 reported no reviewable changes.

## Context
- YouTube changes its ad delivery often. The reference filter lists react within hours to days: uBlock Origin uAssets (`filters.txt`, `quick-fixes.txt`, `privacy.txt`, `unbreak.txt`) and the EasyList and EasyPrivacy lists that uBlock Origin enables by default.
- TVs already fetch the signed rule list every 12 hours without a new APK ([ADR 0004](0004-fluxshield-signed-rule-channel.md)), and response pruning is data in that list ([ADR 0005](0005-fluxshield-document-start-injection-and-prune-rules.md)). Nothing detected upstream changes: the review was manual.
- Copying upstream rules automatically is unsafe. On 2026-12-05, `quick-fixes.txt` carried a `videoplayback?expire=` rule bound to a timestamp range that would block every stream from January 2027. Most daily YouTube changes upstream are executable scriptlets, which FluxShield excludes by policy.

## Decision
- **Daily detection.** The `fluxshield-upstream-watch` workflow runs `node tooling/fluxshield-upstream.mjs check` every day. It extracts the YouTube TV-relevant rules of the eleven reference files and compares them with `engine/content-filter/upstream/youtube-rules.lock.json`.
  - Network rules count when their pattern or `domain=` names a YouTube host.
  - Since 2026-12-24, blocks for the Google ad and measurement hosts that serve YouTube count too, even when they name no site. The files that hold them (`easylist_adservers`, `easylist_thirdparty`, `easyprivacy_general`, `easyprivacy_thirdparty`, `easyprivacy_trackingservers_thirdparty`) replace the two allowlist files, whose only matches disabled cosmetic filters that FluxShield does not package.
  - Cosmetic rules count when they target TV client elements (`ytlr`).
  - Scriptlets count only through the ad-data keys they remove and the endpoints they match. Changes to scriptlet text alone are not review signals.
- **Read-only signal.** The workflow has `contents: read`, never edits rules and never opens pull requests. A changed upstream set fails the run, and its step summary lists each change. Upstream text is parsed as data, never executed, and printed only on indented lines, so it cannot start a workflow command.
- **Every upstream rule has a recorded decision.**
  - `adopted` names the exact line in `default-rules.txt`.
  - `covered` explains which FluxShield rule already does the job.
  - `rejected` gives the reason.
  - Every ad-data key that upstream removes must be pruned by a `!vf-prune` rule, or rejected with a reason.
  - `update-lock` records new entries as `pending`. `verify-docs-and-locks.mjs` and the unit tests fail on any pending or inconsistent decision, so an unreviewed change cannot merge.
- **Known-fix check.** Before designing a solution for a FluxShield failure, check the latest upstream watch, the relevant upstream change history and the pinned Cobalt implementation. If a maintained fix covers the same TV request, response path or renderer, confirm its match on the TV client and adapt the smallest relevant rule or supported platform change. Record the source revision, matching evidence and playback regression check. If the fix is already covered, record that decision and keep one implementation.
- **Adoption criteria.**
  - Network block or prune-key data only; no scriptlets, no `redirect` resources.
  - A rule is adopted only when the current TV client requests the target, checked by passive observation or in its scripts. Exception: a host that only serves Google's ad system can be adopted as prevention, with a note, because ad playback has not been observed in full and such a host carries no content. Since 2026-12-26 the same applies to Google addresses that only collect measurements (`*_204` beacons, the activity log, analytics).
  - Rules that touch `googlevideo` playback, depend on dates, or depend on the interface language need explicit evidence that playback is unaffected.
  - Each adopted rule carries a host test and its source attribution.
- **Release path.**
  1. Review PR.
  2. Merge with owner authorization.
  3. The `fluxshield-rules` workflow signs and publishes the list.
  4. TVs activate it within 12 hours.
  - The app version is not involved.

## Alternatives rejected
- **Automatic import of upstream rules.** It would ship upstream mistakes and executable code to every TV.
- **Running upstream lists unmodified on the device.** That means downloading third-party lists at runtime, which ADR 0004 rejects (unsigned data, oversized lists, scriptlets).
- **A bot that commits or opens pull requests.** It needs write permissions and a non-owner commit identity. The read-only signal plus an owner-identity review keeps least privilege.

## Consequences and removal
- **Latency.** Detection takes at most one day. Delivery takes review time plus up to 12 hours. The signed channel must be active (trust anchor and `RULES_SIGNING_KEY`).
- **Cost to keep.** The lock contains upstream rule text. Its attribution and licence review are recorded in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md). Source URLs and the TV relevance filter must follow upstream file moves; a fetch failure fails the run with exit code 2.
- **Removal.** Replace or remove this process if FluxShield stops using these reference lists.
