# ADR 0004 — FluxShield signed rule channel

Status: accepted. Host-verified; engine build and device validation pending. The channel stays inactive until the owner adds a trust anchor (see Activation).

## Context
FluxShield rules change whenever YouTube changes its ad and telemetry endpoints or renderer names. Until now the only rule source was `assets/vireoflux/default-rules.txt` inside the APK, so every rule fix needed a full engine build (hours) and a reinstall. [FEATURES.md](../FEATURES.md) (delivery gate 2) requires independent signed rule data releases with a packaged Ed25519 trust anchor, a signed manifest covering digest, size and monotonic generation, bounded download, atomic activation, last-known-good fallback and rollback protection. The rules stay data, never executable code. The scope stays YouTube ads and telemetry.

## Decision
- **Format.** A release holds `rules-<generation>.txt`, `rules.manifest` and `rules.manifest.sig` (a 64-byte Ed25519 signature over the exact manifest bytes). The manifest is canonical ASCII of at most 256 bytes: `vireoflux-rules 1`, `generation`, `size` and `sha256` lines ([channel.rs](../../engine/content-filter/src/channel.rs)). Non-canonical numbers, uppercase hex, extra lines and sizes over the 2 MiB rule budget are rejected.
- **Verification in the owned module.** `vireoflux_rules_manifest_verify` uses `ed25519-dalek` 3.0.0 `verify_strict` against the keys in [rules-signing.pub](../../engine/content-filter/keys/rules-signing.pub). Weak keys are skipped. The existing `vireoflux_content_filter_replace` then checks the SHA-256 digest and the generation, compiles the rules off the request path and swaps them atomically. A failure keeps the active rules.
- **Android adapter.** `VireoFluxRulesUpdater` (patch 0001) runs on one low-priority daemon thread, started from `MainActivity.onStart`:
  - It restores the last verified release from app-private storage once per process, re-verifying it natively.
  - While visible with FluxShield enabled, every 12 hours after a successful check, it downloads the manifest and signature over HTTPS from the `rules-channel` branch of this repository (`https://raw.githubusercontent.com/ReinierTutoriales/VireoFlux-TV/rules-channel/`). APKs up to 0.1.1 read the former `fluxshield-rules` release instead. Each response is bounded; timeouts are 10 s to connect and 20 s to read.
  - It downloads the rules only for a generation newer than the active one and not older than the persisted generation floor (rollback protection).
  - After native activation it writes the manifest, signature and rule bytes as one app-private `AtomicFile` snapshot. A process-wide lock coordinates restore, check timing and commit across activities. The watermark advances after opening the committed snapshot and matching its manifest. If storage fails after activation, the process retains one already-verified, size-bounded snapshot. The next scheduled check or activity start retries its write before checking the network interval. A newer verified activation supersedes the pending snapshot.
  - Restore verifies the manifest before allocating the signed rule length, checks exact input consumption, then verifies and activates in native code. It can read the older three-file layout when the new snapshot is missing or invalid, subject to the generation floor. Once a snapshot is committed and confirmed, the three older files are deleted, so they do not keep a superseded rule copy in storage. Pending physical validation covers an interrupted write and an offline restart. [Android AtomicFile contract](https://developer.android.com/reference/android/util/AtomicFile)
  - One scheduled task observes the remaining interval. Failures back off from one minute to one hour. Stopping the activity cancels the timer. Returning or changing the switch rechecks the deadline. An in-flight read may finish, with a lifecycle check before each further request and activation.
- **Publishing.** [rules-release.yml](../../.github/workflows/rules-release.yml) runs on rule-list changes on `main` or manual dispatch, in the protected `fluxshield-rules` environment. It signs with the `RULES_SIGNING_KEY` secret, checks the result against the committed anchors, and commits the rules, manifest and signature together to the `rules-channel` branch using the owner's Git identity (preserving `latest-release.json` mirrored by `release-apk.yml`). It keeps the three newest rule files there and makes no commit when nothing changed. It also runs when the workflow itself changes, so a new channel location is published on merge. [rules-release.mjs](../../tooling/rules-release.mjs) implements keygen, sign and verify with Node's built-in Ed25519.
- **Generation.** [default-rules.manifest](../../engine/content-filter/lists/default-rules.manifest) binds the APK and channel to one generation for the same bytes. The APK authenticates its local copy. Remote and stored snapshots still require Ed25519 verification. A changed manifest must advance the generation in the PR, on push to main and at publication. Push checks compare with the prior tip and report a violation after the push. Requiring the PR check in branch settings prevents a failing merge. To update the list, regenerate its SHA-256 and call `buildManifest(rules, generation)` from the release tool with a new positive integer greater than the published and committed values. Use Unix seconds at rule revision time, independent of APK build time. The workflow verifies the canonical bytes before publishing. Test fixtures retain generation 1.
- **Rule grammar (2026-12-07).** A list that needs a newer rule syntax announces it with a fifth manifest line, `grammar <n>`. Grammar 1 is written by omission, so lists every engine reads keep the four-line format.
  - The release tool derives the grammar from the rules and refuses to verify a release whose manifest understates it. Grammar 2 means an `=@` prune test and grammar 3 adds the `unless` gate (ADR 0005).
  - The module accepts grammars up to `RULES_GRAMMAR` (3). It rejects a newer one in `vireoflux_rules_manifest_verify`, before the rules are downloaded, and the active rules stay in place.
  - Engines older than the `grammar` line reject such a manifest as non-canonical, with the same effect.
  - Reason: generation 1796641576 published the first `=@` rule in a four-line manifest. Engines built before grammar 2 downloaded it every 12 hours and rejected it only when compiling it.
  - The fluxshield-rules workflow also runs when `tooling/rules-release.mjs` changes, so a manifest format change reaches the published channel.

## Activation (owner)
1. On a trusted computer: `node tooling/rules-release.mjs keygen --private-out <file outside the repository>`. Keep a backup of the private key.
2. Commit the printed public key line to `engine/content-filter/keys/rules-signing.pub`. The trust anchor is compiled into the module, so it reaches TVs with the next APK.
3. Store the private key PEM as the `RULES_SIGNING_KEY` secret of the `fluxshield-rules` environment. Restrict the environment to `main` and require owner approval.
4. Run the `fluxshield-rules` workflow once. After that, every rule-list merge to `main` publishes automatically.

Rotation: add the new key line, ship an APK, switch the secret, then remove the old line in a later APK.

**Channel moved off Releases (2026-12-10).** The signed channel was a `fluxshield-rules` release. It was the only published entry on the releases page and read as an app version. It now lives on the `rules-channel` branch: the signature and digest checks are unchanged, so the host stays untrusted. A branch file is served by `raw.githubusercontent.com`, with no repository setting to enable. Its CDN may serve an older manifest for a few minutes, which only delays an update: each generation has its own file name. APKs up to 0.1.1 still read the release. Delete it once the TVs in use run 0.1.2 or later. After that, those older APKs keep their active rules and stop updating them.

## Alternatives rejected
- **BoringSSL `ED25519_verify` in the C++ adapter.** No new dependency and no size cost, but the security check would live in the engine patch, testable only in multi-hour engine runs. The owned Rust module is tested on the host in seconds, and CI `content-filter-native` covers it on every change.
- **Unsigned download with a pinned SHA-256.** A digest pinned in the APK cannot describe future rules.
- **Fetching from the page (TypeScript).** That runs under the page CSP and with page privileges, contradicting the local-first and least-privilege rules.
- **Remote code modules.** Forbidden. Only rule data is delivered.

## Consequences
- The stripped x86-64 module grows from 3,233,280 to 3,307,016 bytes (+73,736 bytes, +2.3%), measured with `tooling/check-content-filter-module.sh` on the same host and toolchain. The ARM64 size is not yet measured.
- New Rust dependencies: `ed25519-dalek` 3.0.0, `curve25519-dalek` 5.1.0, `ed25519` 3.0.0, `signature` 3.0.0 and `subtle` 2.6.1 (see [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)). `sha2` is shared.
- The TV contacts `raw.githubusercontent.com` on the schedule above. Requests carry no account data; GitHub sees the IP address.
- A rule change still updates the bundled copy only with the next APK.

Removal condition: replace when FluxShield moves to a different signed distribution mechanism with equal or stronger guarantees.

## Hosting decision (2026-12-07)

Moving the channel to GitHub Pages was tried and reverted the same day: Pages needs a repository setting and records a deployment per publication. The channel stays the `fluxshield-rules` prerelease, never marked latest. The signing job uses its environment with `deployment: false`, so publications no longer add entries to the repository's deployments.
