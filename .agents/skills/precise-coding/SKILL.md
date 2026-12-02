---
name: precise-coding
description: Use for any implementation or correction; verify APIs and consumers and deliver a complete minimal slice.
---

# Precise coding
Read affected Kotlin, TypeScript, C++, GN/Gradle, resources, tests and pinned upstream source. Verify official API signatures and release notes; no invented APIs or capabilities. Distinguish Cobalt/Starboard, web player, WebView and native player; DRM and service compatibility do not transfer automatically. Never infer capability from UA.
Map the complete vertical slice and all consumers (JNI/IDL, generated code, reflection, R8, resources, scripts, CI, baseline profiles). Use unique edit anchors, assert matches, inspect final diff. Prefer one cohesive change, with logically distinct causes separated when needed. No filler wrappers, speculative refactors or unused code; comments explain why. Keep trailing newline and fail-fast shell commands. Run available focused checks before pushing; no repeated status polling. Report exact SHA and actual checks.
Preserve DOM mutation references and attachment ordering; own-property JSON edits and stable array indices. Treat rule precedence explicitly if multiple rules exist. Verify Android versus host runtime differences. For Kotlin signature changes regenerate or verify affected baseline profiles. Do not claim integration merely because source compiles.
Never infer hardware capabilities (HDR, seamless AFR) from Android SDK_INT alone; query Display.getHdrCapabilities() and Display.getSupportedModes(). Never call the API 31+ 3-argument Surface.setFrameRate overload under an API 30 (R) guard; branch API 30 (2-arg) vs API 31+ (3-arg). Never report async UI-thread Surface operations as applied before confirmation, and cancel stale generations on surface/session/lifecycle changes. Never confuse JavascriptInjector origin allowlists with primary-main-frame isolation or alter upstream Cobalt bridge objects' allowlists without auditing all callers.
