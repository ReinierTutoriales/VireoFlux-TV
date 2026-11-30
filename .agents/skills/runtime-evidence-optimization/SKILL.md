---
name: runtime-evidence-optimization
description: Use for Cobalt/Starboard performance, media, security, startup, memory and platform research.
---

# Evidence-driven runtime optimization
Adapted from webview-evidence-optimization; do not assume AndroidX WebKit features in Cobalt. Read AGENTS.md, docs/ARCHITECTURE.md, docs/VALIDATION.md, exact source and relevant skills.
Evidence ladder: official Cobalt/Chromium/Starboard and Android contracts/release notes -> matching upstream implementation/tests -> our exact SHA and gap matrix -> automated checks/CI -> physical hardware only for hardware-dependent claims. Record URL, revision/date, scope, availability gates and caveats. Do not block static work waiting for a TV; label residual gaps. Distinguish documented compliance, automated verification and empirical improvement.
Research once per scoped question; reuse evidence until dependencies change. Each candidate records observation, source, alternatives including no change, risk/maintenance/CPU/RAM/network/UX, baseline and acceptance test, decision and rollback. No invented gains. Group related findings, use smallest supported feature and bounded fallback.
Measure host plus renderer/native memory, cold/warm startup, first frame, input latency, dropped frames, A/V sync, decoder and display mode, rebuffering, CPU, cache/network and thermal behavior. Avoid speculative prefetch or extra engines. Prefer lifecycle events and bounded queues; cancel stale sessions, release resources under pressure. Validate local asset loading and runtime bridge independently; preserve TLS, DRM and account data. Detect codec/profile/display capabilities without model assumptions. Compare release builds on same hardware/content/network, report median/p95 and conditions. Revert or disable failed optimizations.
Sources: https://github.com/youtube/cobalt ; https://developers.google.com/youtube/cobalt/docs/overview ; https://developer.android.com/topic/performance ; https://developer.android.com/reference/android/media/MediaCodec ; https://developer.android.com/training/tv/get-started/navigation
