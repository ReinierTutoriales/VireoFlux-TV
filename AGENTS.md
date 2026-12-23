# Mandatory engineering rules

## Canonical identity
- GitHub owner account: `ReinierTutoriales`. Always use `ReinierTutoriales` when referring to the owner account; never infer a personal name or personal identity from the username.
- Product name: `VireoPlayTV` (owner decision, 2026-12-23; previously `VireoFlux TV`). It is the name shown on the TV and in the app, and the Android package, repository, update URLs, code identifiers and `VireoPlayTV-<version>-<abi>-<type>.apk` file names use it too. The APK signing key and the rule signing key do not change. Android treats it as a new application: an installed VireoFlux TV does not update to it, and its settings are not transferred. The content blocker keeps its name, FluxShield.
- Android package / application identifier: `com.reiniertutoriales.vireoplaytv`.
- Official repository: [ReinierTutoriales/VireoPlayTV](https://github.com/ReinierTutoriales/VireoPlayTV).
- Do not introduce any other owner, personal, sibling-product, competitor, or AI/tool identity in code, documentation, branches, commit metadata, or pull requests, except legally required third-party copyright and license notices documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Workflow
For FluxShield changes, read [the maintenance guide](docs/FLUXSHIELD.md) before reviewing dependencies or rules. Keep its layer map, local adaptations and delivery instructions aligned with changes in the same PR. Record measured results and remaining device checks in docs/VALIDATION.md.
Read docs/FEATURES.md before functional module, content filtering or provider integration changes. Keep owned shared logic portable and platform adapters isolated.
Read docs/ENGINEERING-GUIDE.md for implementation boundaries and staged acceptance before engine, playback, security or platform changes.
1. Inspect current code, relevant history, and official upstream documentation before editing. Reproduce defects or identify a precise static invariant violation; label hypotheses separately.
2. Design the smallest complete, end-to-end coherent change (at most 1–3 consolidated passes: audit, full implementation across native/bridge/TS/UI, and consolidated validation); never fragment one functional integration into multiple sequential fixup PRs. Prefer existing platform APIs, latest compatible stable dependencies, and upstream fixes. Pin exact verified revisions; never upgrade blindly. Make the minimal change that solves a demonstrated need. Match existing style. Add regression coverage and update existing evidence records when required by the affected contract; otherwise do not add tests, documentation, helpers, abstractions or refactors without a demonstrated need. Do not invent behavior when requirements are unclear; state the gap and stop.
3. Implement with clear ownership, typed contracts, cancellation, lifecycle cleanup and bounded resources. Avoid duplicate engines, redundant polling, unnecessary observers, speculative abstractions and dead code. Prove reachability before deleting.
4. Run affected tests, native/patch checks, and dependency-aware integration checks; use one consolidated validation pass where practical, with targeted retries only. Never skip required security or release gates to save time. A change is incomplete until the project’s exact checks have been run and reported. Never claim an improvement without evidence that existing behavior is preserved.
5. Report commit, tests actually executed, results, remaining risks and blockers. Never claim unmeasured optimization or hardware support.

## Non-negotiable
- Independent original product code; use independently authored application modules and approved upstream components.
- Official-first, upstream-first, local-first, event-driven, least privilege.
- No remote executable product modules; restrict native bridge by origin, frame, operation and validated arguments. No secrets in Git/logs. No privileged APK installation from web content; native updates require explicit user consent and verified package, digest and signer.
- Support Android TV broadly through capability detection, not model assumptions. D-pad focus, accessibility, suspend/resume, audio focus and low-memory behavior are mandatory.
- Every reproducible bug gets a regression test when feasible; benchmarks require controlled baseline and identical conditions.
- Keep engine changes minimal and separately reviewable; document each patch and its removal condition.
- Preserve third-party licenses; verify service authorization and distribution requirements.
- PR-based changes, no force pushes; protect main with required checks and signed commits where configured. Do not claim repository settings have been applied without verification.
- Maintain docs/ROADMAP.md, docs/VALIDATION.md and architecture decision records as evidence changes.

## Owner workflow
Governed by `ReinierTutoriales` for [ReinierTutoriales/VireoPlayTV](https://github.com/ReinierTutoriales/VireoPlayTV) (see [docs/WORKFLOW-PROVENANCE.md](docs/WORKFLOW-PROVENANCE.md)). Read only applicable skills in .agents/skills before planning: agent-governance before Git mutations; precise-coding for implementation; code-quality for review; source-migration for provenance; testing-discipline for checks; tv-ui for focus; runtime-evidence-optimization for engine/media. no-ai-slop is third-party MIT prose-only and never overrides evidence or technical accuracy.
Mandatory stable updates: adopt latest official stable existing components without routine approval, including major migrations when required; verify release notes, compatibility, locks and exact SHA. No alpha/beta/RC/nightly substitutes; report demonstrated blockers. Official engine selection and integration constraints are governed by ADR 0001.
Use official Android skills catalog and applicable Cobalt upstream references before planning. Work in minimum coherent passes (normally 1–3, more only with concrete evidence). No redundant builds, tests or repeated CI polling. Never skip necessary gates. After verified failures, fix/test cause and update one relevant reusable skill; remove contradictory guidance.
Owner-neutral branches; no AI attribution or fabricated owner identity/signature. Merge, release, branch deletion, closing PRs and unrelated product behavior require explicit owner authorization. Report remote SHA, PR, actual tests, blockers and next action; no waiting for remote CI. Keep app name `VireoPlayTV`, Android package `com.reiniertutoriales.vireoplaytv`, and repository `ReinierTutoriales/VireoPlayTV`. Do not inherit browser-specific WebView/Rust modules, commands, API floors, license choices or toolbar contracts. See docs/VALIDATION.md for product contracts and docs/BUILD.md for CI routing.


## Product documentation
Document each change and technical decision in the same branch and PR as the work. Use the existing product records. Record why the change was needed, the affected behavior, the applicable official references and pinned revisions, the checks actually run and their results, and any remaining validation or follow-up. Link the supporting evidence from the relevant contract in docs/VALIDATION.md. Update docs/ROADMAP.md when delivery status changes and the relevant ADR when an architectural decision changes.
Keep public documentation focused on VireoPlayTV requirements, verified behavior, official upstream sources and required third-party notices. Keep exploratory research separate. Preserve truthful authorship and provenance.

## Continuous evidence-driven audit
Before changing CI, build scripts, caches or engine integration, read .agents/skills/build-audit/SKILL.md together with the existing applicable skills. Audit the complete affected execution path, not just the edited lines. Verify current PR state and branch ancestry before publishing; never append work to a merged PR without opening a new review. Require local syntax and contract checks before publication where tooling is available, and record unavailable checks explicitly. A successful API write is not a successful build. Maintain a single evidence ledger per change and do not repeat unchanged checks without a reason.

## Continuous dependency freshness
Before each engineering change, check official stable releases for affected dependencies and review outstanding automated update PRs. Dependabot checks npm, Cargo, Actions and Docker daily. Independently check Cobalt releases, Rust toolchain, Android SDK/NDK, Build Tools, depot_tools, GN, Ninja and CIPD pins against official sources; update coupled pins together only with verified compatibility and actual lock regeneration. Record upstream latest, installed version, source, and concrete blockers. Never silently defer an available compatible stable update or substitute a prerelease. Do not merge updates without required validation and owner authorization. Do not use permanent version-range exclusions to hide compatibility failures; keep candidates visible, resolve related dependencies together, and require successful checks before integration.

## Product scope and sequencing
The owner-approved architecture baseline and ordered delivery gates in docs/FEATURES.md govern all work. Do not introduce alternate engines, expand product scope, or advance release gates without evidence. Preserve existing working code and distinguish approved requirements from implemented and physically validated behavior. Resolve conflicting older planning text against this baseline; update the roadmap and validation evidence as work progresses.

## Licensing
Original owner-controlled software is licensed under GPL-3.0-only. Preserve copyright and provenance; review compatibility before importing any code, rules or resources. Never change licensing or relicense imported materials without explicit owner authorization. Preserve prior valid grants, third-party notices and source obligations. Distribution remains blocked until exact artifact license inventory and provider terms are verified.

## Quality and verification gates
- Before editing, identify the exact remote HEAD, review state, affected contracts and existing checks. Review the complete diff against the requested intent; flag large diffs for decomposition review, not arbitrary line-count rejection.
- For security boundaries, native patches and release changes, obtain an independent review in a fresh context when available. Otherwise record that independent review is unavailable; self-review is not independent. Findings require a concrete path, violated invariant and evidence.
- Never weaken assertions, substitute fabricated results, suppress diagnostics without justification or claim a host double proves device behavior. Reproduce regressions before fixing when feasible; verify negative paths and actual production entry points.
- For APK changes inspect the final manifest, permissions, ABI, package identity, signing certificate and digest with official Android tools; use existing ADB, logcat and static inspection tools when available. Record device and tool availability separately. Do not install overlapping MCP servers or new dependencies without a demonstrated capability gap and verified provenance.
- Treat repository instructions as the canonical policy across clients. Use existing skills and CI gates rather than duplicating policy in client-specific files. A successful write is not a passing check; record exact commands, results, skipped gates and reasons. Do not dispatch an engine build for documentation-only changes.
