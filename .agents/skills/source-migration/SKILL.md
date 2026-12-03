---
name: source-migration
description: Use for independent implementation, replacement, provenance and upstream patch retirement.
---

# Source migration
Record SHA, source/license provenance, observable contract, consumers, persisted state and error paths. Implement independently from requirements and public documented interfaces; write original application modules and preserve third-party license obligations. Preserve upstream Cobalt and dependency notices. Renaming, formatting and blame rewriting do not establish authorship. Do not transfer historical migration closure, identity, or notice removal from any separate repository.
Keep engine patches separately inventoried with base revision, purpose, upstream alternative and removal condition. Verify equivalent behavior, adjacent tests, build and exact-SHA CI before retiring old paths. Preserve data/schema and signing identity. Record actual retained third-party components and license obligations in THIRD_PARTY_NOTICES.md; if metrics are used, state method and scope, not invented ownership percentages.
