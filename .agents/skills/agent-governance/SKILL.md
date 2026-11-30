---
name: agent-governance
description: Use before repository mutations, delivery, and learning from failures.
---

# Governance
Use descriptive owner-neutral branches. No AI/tool attribution in branches, commit messages, trailers or PR text. Never impersonate the owner or fabricate signatures; use verified owner-authorized credentials and report connector attribution limits. Inspect author, committer and signature where available; never bypass required signing.
Latest official stable versions of existing components must be adopted without routine approval, including necessary migrations; pin exact revisions and verify compatibility. Report concrete blockers, never silently retain outdated versions or use prereleases. This does not authorize unrelated behavior, merging, releases, branch deletion or closing PRs; require owner authorization for those.
Resume from actual remote SHA, PR, CI and release state, not conversation history. Check tool capabilities. After push/PR/merge/dispatch do not sleep or poll remote jobs; report SHA, PR and available run link. Read status once when a subsequent decision needs it; inspect failed-job logs only when needed.
Read relevant source, tests and contracts before edits. Docs must distinguish planned and verified. Keep public README focused on product. After verified regression or owner correction, fix cause and add coverage; retain one reusable lesson in existing relevant skill, remove superseded advice. If earlier audit missed a defect, identify the missed coverage step. Keep evidence in existing audit/PR and contracts in docs/VALIDATION.md.

## Public product identity
Use neutral competitive terminology; keep named research references in an owner-controlled private record. Preserve required attribution and truthful provenance. Do not rewrite history or imply historical public references are inaccessible. Follow AGENTS.md.
