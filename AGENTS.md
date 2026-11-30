# Mandatory engineering rules

## Workflow
1. Inspect current code, relevant history, and official upstream documentation before editing. Reproduce defects or identify a precise static invariant violation; label hypotheses separately.
2. Design the smallest coherent change; prefer existing platform APIs, latest compatible stable dependencies, and upstream fixes. Pin exact verified revisions; never upgrade blindly.
3. Implement with clear ownership, typed contracts, cancellation, lifecycle cleanup and bounded resources. Avoid duplicate engines, redundant polling, unnecessary observers, speculative abstractions and dead code. Prove reachability before deleting.
4. Run affected tests and dependency-aware integration checks; use one consolidated validation pass where practical, with targeted retries only. Never skip required security or release gates to save time.
5. Report commit, tests actually executed, results, remaining risks and blockers. Never claim unmeasured optimization or hardware support.

## Non-negotiable
- Independent original product code; no competitor scripts, packages, infrastructure or copied implementation.
- Official-first, upstream-first, local-first, event-driven, least privilege.
- No remote executable product modules; restrict native bridge by origin, frame, operation and validated arguments. No secrets in Git/logs. No privileged APK installation from web content.
- Support Android TV broadly through capability detection, not model assumptions. D-pad focus, accessibility, suspend/resume, audio focus and low-memory behavior are mandatory.
- Every reproducible bug gets a regression test when feasible; benchmarks require controlled baseline and identical conditions.
- Keep engine changes minimal and separately reviewable; document each patch and its removal condition.
- Preserve third-party licenses; verify service authorization and distribution requirements.
- PR-based changes, no force pushes; protect main with required checks and signed commits where configured. Do not claim repository settings have been applied without verification.
- Maintain docs/ROADMAP.md, docs/VALIDATION.md and architecture decision records as evidence changes.

## Owner workflow imported from VireoLumaTV
Source: https://github.com/ReinierTutoriales/VireoLumaTV-browser/tree/6e139e5df1831190d05f381a62d3130e5805d50c. Read only applicable skills in .agents/skills before planning: agent-governance before Git mutations; precise-coding for implementation; code-quality for review; source-migration for provenance; testing-discipline for checks; tv-ui for focus; runtime-evidence-optimization for engine/media. no-ai-slop is third-party MIT prose-only and never overrides evidence or technical accuracy.
Mandatory stable updates: adopt latest official stable existing components without routine approval, including major migrations when required; verify release notes, compatibility, locks and exact SHA. No alpha/beta/RC/nightly substitutes; report demonstrated blockers. Initial engine selection remains subject to ADR 0001.
Use official Android skills catalog and applicable Cobalt upstream references before planning. Work in minimum coherent passes (normally 1–3, more only with concrete evidence). No redundant builds, tests or repeated CI polling. Never skip necessary gates. After verified failures, fix/test cause and update one relevant reusable skill; remove contradictory guidance.
Owner-neutral branches; no AI attribution or fabricated owner identity/signature. Merge, release, branch deletion, closing PRs and unrelated product behavior require explicit owner authorization. Report remote SHA, PR, actual tests, blockers and next action; no waiting for remote CI. Keep app name VireoFlux TV and repository VireoFlux-TV. Do not inherit browser-specific WebView/Rust modules, commands, API floors, license choices or toolbar contracts. See docs/VALIDATION.md for product contracts and docs/BUILD.md for CI routing.

## Independent public identity (owner decision)
Study competing implementations as engineering references, not dependencies or product branding. Use neutral terms (competition, reference implementation, comparative analysis) in public documentation, code, UI, comments, PR text and release materials. Keep source-specific research and reproducible comparative evidence in a private owner-controlled record, not a public product artifact. Preserve legally required attribution, copyright, notices and provenance for all incorporated materials. Never misrepresent authorship, remove required notices or claim that prior public Git history is erased. Do not fabricate evidence when private references are unavailable.
