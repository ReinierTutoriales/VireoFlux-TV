# Mandatory engineering rules

## Workflow
1. Inspect current code, relevant history, and official upstream documentation before editing. Reproduce defects or identify a precise static invariant violation; label hypotheses separately.
2. Design the smallest coherent change; prefer existing platform APIs, latest compatible stable dependencies, and upstream fixes. Pin exact verified revisions; never upgrade blindly.
3. Implement with clear ownership, typed contracts, cancellation, lifecycle cleanup and bounded resources. Avoid duplicate engines, redundant polling, unnecessary observers, speculative abstractions and dead code. Prove reachability before deleting.
4. Run affected tests and dependency-aware integration checks; use one consolidated validation pass where practical, with targeted retries only. Never skip required security or release gates to save time.
5. Report commit, tests actually executed, results, remaining risks and blockers. Never claim unmeasured optimization or hardware support.

## Non-negotiable
- Independent original product code; no TizenTube scripts, packages, infrastructure or copied GPL implementation.
- Official-first, upstream-first, local-first, event-driven, least privilege.
- No remote executable product modules; restrict native bridge by origin, frame, operation and validated arguments. No secrets in Git/logs. No privileged APK installation from web content.
- Support Android TV broadly through capability detection, not model assumptions. D-pad focus, accessibility, suspend/resume, audio focus and low-memory behavior are mandatory.
- Every reproducible bug gets a regression test when feasible; benchmarks require controlled baseline and identical conditions.
- Keep engine changes minimal and separately reviewable; document each patch and its removal condition.
- Preserve third-party licenses; verify service authorization and distribution requirements.
- PR-based changes, no force pushes; protect main with required checks and signed commits where configured. Do not claim repository settings have been applied without verification.
- Maintain docs/ROADMAP.md, docs/VALIDATION.md and architecture decision records as evidence changes.
