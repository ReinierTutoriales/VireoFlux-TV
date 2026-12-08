---
name: testing-discipline
description: Use for functional changes, CI routing, regressions and releases.
---

# Testing discipline
Start with failing behavior, smallest reliable regression fixture and neighboring contracts in docs/VALIDATION.md. Demonstrate before/after when possible; never weaken assertions or increase timeouts to hide defects. Classify failure: product, fixture, build, inventory or environment. Inspect evidence before changes. Map tests to contracts, ABI/API and cost; verify isolation before fixture reuse. Check actual generated assets and clean package producer dependencies; validate Android runtime rather than host JVM alone.
Use affected unit/lint/build and exact-head integration checks; minified release and hardware matrix before release. Test cold launch, audio/video, seeking, HDR/color, D-pad, suspend, deep links, recovery, memory and security (hostile origin/frame, invalid arguments, traversal, intents, TLS). Distinguish tests with doubles from real hardware. Benchmark under identical conditions; no performance claims without measurements.
Verify tracked diff, exclude generated caches. Do not reuse prior green after code changes. Before publication verify combined release SHA, version, signature, unchanged data contracts, tag, workflow conclusion and actual artifacts. A merged PR, green CI, published APK and installed APK are separate states. No polling after push; report pending checks.
A test double for a platform API must reproduce that API's documented semantics, or the test must not exercise the decision that depends on them. A verified failure motivated this rule: a simplified `PerformancePoint.covers` stand-in rejected 1080×1920@60 and 2048×858@60, which Android's implementation covers, so a passing host test endorsed a codec gate that would have refused playable formats. Turn on engine experiments one at a time, each with its own measurement, so a regression traces to one change.
