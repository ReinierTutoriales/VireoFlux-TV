---
name: testing-discipline
description: Use for functional changes, CI routing, regressions and releases.
---

# Testing discipline
Start with failing behavior, smallest reliable regression fixture and neighboring contracts in docs/VALIDATION.md. Demonstrate before/after when possible; never weaken assertions or increase timeouts to hide defects. Classify failure: product, fixture, build, inventory or environment. Inspect evidence before changes. Map tests to contracts, ABI/API and cost; verify isolation before fixture reuse. Check actual generated assets and clean package producer dependencies; validate Android runtime rather than host JVM alone.
Use affected unit/lint/build and exact-head integration checks; minified release and hardware matrix before release. Test cold launch, audio/video, seeking, HDR/color, D-pad, suspend, deep links, recovery, memory and security (hostile origin/frame, invalid arguments, traversal, intents, TLS). Distinguish tests with doubles from real hardware. Benchmark under identical conditions; no performance claims without measurements.
Verify tracked diff, exclude generated caches. Do not reuse prior green after code changes. Before publication verify combined release SHA, version, signature, unchanged data contracts, tag, workflow conclusion and actual artifacts. A merged PR, green CI, published APK and installed APK are separate states. No polling after push; report pending checks.
A test double for a platform API must reproduce that API's documented semantics, or the test must not exercise the decision that depends on them. A bridge double must also use only fields returned by the production adapter. Frame-rate cases use the live mode read before submitting the hint and keep queued acceptance distinct from the observed display change. A verified failure motivated this rule: a simplified `PerformancePoint.covers` stand-in rejected 1080×1920@60 and 2048×858@60, which Android's implementation covers, so a passing host test endorsed a codec gate that would have refused playable formats. Turn on engine experiments one at a time, each with its own measurement, so a regression traces to one change.
Before pushing Rust changes in `engine/content-filter`, run the same first steps as the CI job `content-filter-native`: `cargo fmt --check`, then `cargo clippy --locked --release --all-targets -- -D warnings`, then `cargo test --locked --release`. Passing `cargo test` does not cover formatting (verified failure 2026-12-08: a hand-wrapped match arm failed `cargo fmt --check` in CI).
Cobalt compiles patch C++ with `-Wshadow -Werror`: a lambda parameter must not reuse the name of a local or structured binding in the enclosing function (verified failure 2026-12-08: `receiver` in the factory-sequence lambda of `filtering_url_loader_factory.cc` stopped the APK build). The `full-apk` stage skips the Content Engine GTests; after changing engine C++ also run the `content-engine-tests` stage, and never report a C++ test as passed from a `full-apk` run.

Advance the media clock independently of wall time in skip tests. Check a silent stall and recovery, then a changed playback rate. For asynchronous display hints, delay the first reply until the next session has sent its hint. Check both acceptance and rejection of the second hint and count restores on exit.

For codec preferences, test a title offering only a different codec and one where the preferred format exists but the platform rejects its actual mode or bitrate. A device-only MIME test missed both cases. Keep Starboard support and its cache independent of preference. Verify audio, unmatched resolutions and fallback with ad filtering off as well as on. For audio replacements, test two identical but malformed track descriptors as well as different languages. A malformed pair must never displace a fallback.

For hostname anchors, test a later valid label and a valid middle label followed by a partial suffix. Include an allowed path on the repeated domain.

When adding stored settings, match the key order of the defaults and the sanitized object. Their serialized forms are compared for changes. Test that a no-op update does not schedule a backup.

For audio selection, test normal and stable-volume variants of the same track together. Vary bitrate, codec and channels independently. Assert that both profiles survive and that ranking still works within each profile.

For video quality, vary the requested range, intrinsic video dimensions and output mode independently. Test mixed HDR and SDR at one level, then replace the video and dispatch a resize on the old element.

For a remote action that removes its own overlay, dispatch a second key-down without the repeat flag, then release and press again. Verify which events reach the underlying page. Also close the panel with a different key while a direction is held.

For feed changes, mutate an offscreen tile before intersection, delay a second lookup and verify the focused result is visible immediately. Move a card out of view before its response arrives and check that it cannot write stale metadata.

For opt-in local history, assert the disabled startup read count before testing persistence. Exercise the enabled action with captured cards and an existing queue entry.

Exercise fixed playback at time zero, with a changing media clock and with stale callbacks after unbind. A channel toggle must preserve dormant codec and bitrate choices through a round trip.

For playback preferences, test protection signals before metadata and after a fixed range, then a clear title on the same element. Verify native menu commands and saved settings independently. Order renderer teardown and session errors by timestamp before attributing the cause.
Replay the same player popup objects across clear, protected and clear titles. Assert the forwarded controls, the untouched source commands, a usable selector with unknown rows, and correct fallback with unsorted levels.
Before retiring a matcher override, test the unmodified registry build against positive and misleading suffix cases. Compare response compaction byte for byte with the prior revision, including adjacent deletions, nested removals and malformed input. Exercise a replaced player root and a cached Back navigation with a pending cosmetic lookup.
Test DRM markers in both progressive and adaptive lists, including route-matched metadata that disappears before the video becomes ready. Check the next clear title restores preferences.
For TV ad initialization rules test all query parameter orders, unrelated keys, fragment boundaries, normal playback and the legacy fast-forward exception through the bundled matcher.
Exercise combined player and watch-next responses, a reused TV-only player during an ad break, and protected ad rate ownership before changing ad handling.

For residual ads, verify identical native options with the toggle on and off, legacy Android restore with unrelated entries, protected mute-only playback, HUD and prompt suppression, and restoration on exit or element reuse. Check the first content time update after rate restoration: eligible prompts must appear exactly once and expired segments must stay silent. Separate guest observations from candidate device validation.
