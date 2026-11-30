---
name: code-quality
description: Use for audits, native-first modernization, optimization and cleanup.
---

# Code quality
Pin HEAD; inventory production, tests, resources, build, JNI/IDL, engine patches, injected scripts and generated/reflection paths. Record reviewed and excluded files. For each finding: path/symbol, evidence, violated contract, upstream reference, minimal fix, regression check. Complete scoped review before grouped changes; classify new, previously missed, upstream-enabled and speculative findings. Close when criteria pass, no repeated speculative audits.
Use official Android skills catalog https://developer.android.com/tools/agents/android-skills/browse before planning; read applicable full skill and references (TV, Compose performance, AGP, ANR, R8, permissions, intents, profiling, testing), plus matching Cobalt/Chromium/Starboard sources. Keep local rules separate. Prefer native APIs and one engine; replace only with proven correctness, security, compatibility or maintainability benefit, or measured performance opportunity. Inventory consumers and retire obsolete paths in same completed migration. R8 removal alone is not source dead-code proof.
Check codecs independently and per decoder/profile; hardware availability is not proof of efficiency. Share bounded capability inventory; preserve valid service playback and security. Validate packaged compressed assets through actual loader. Separate trust boundaries: origin, frame, native bridge, intent, update, asset path and TLS. Deny by default; no APK install bridge, certificate bypass or unverified remote code.
Map tests/workflows to contracts and cost; remove only retired or equivalently covered tests. Benchmark/profile deliberately rather than every PR; preserve functional gates. Use one coordinated push, no restarting expensive jobs for speculative changes. Review main-thread work, allocations, recompositions and resource ownership; report physical validation gaps.
