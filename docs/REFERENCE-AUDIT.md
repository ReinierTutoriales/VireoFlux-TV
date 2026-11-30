# Competitive engineering requirements

This document records independent engineering requirements derived from comparative review. Competitor identifiers are not part of public product documentation. Detailed source references and reproduction evidence belong in a private owner-controlled research record; this summary is not independently traceable to those sources and is not a completed audit.

## Requirements derived from static observations
- Package original functional modules locally; avoid mutable remote executable code, cache-busting requests and redundant connectivity probes.
- Keep runtime integration narrowly scoped; preserve original content security policy, validate origin/frame and operation at the native boundary. Do not expose installation commands to web content.
- Use production signing, explicit update consent, verified artifact identity and bounded downloads. Development signing configuration is not production evidence.
- Use one lifecycle owner for optional discovery, media surfaces and playback state. Validate nullability, cancellation, audio routes and display refresh preferences.
- Prefer typed events and bounded fallback over repeated player discovery. Verify codec/profile capability, actual frame metadata, quality selection, semantic version comparison and module teardown.
- Use official upstream synchronization, maintain minimal independently authored patches and review transitive dependencies.

## Regression candidates
Video freeze with continuing audio, silent sessions, VP9 SDR color errors, connection recovery, preview freezes, thumbnail latency, seek transitions, cold-start deep links, refresh-rate behavior, font coverage, independent settings and focus. These are comparative research inputs, not independently reproduced failures of VireoFlux TV.

## Validation
See VALIDATION.md for acceptance criteria. Compare against a privately documented reference build under identical hardware, content and network conditions. Keep actual benchmark provenance and evidence available for authorized review. No measured superiority, exploitability or complete differential audit is claimed.
