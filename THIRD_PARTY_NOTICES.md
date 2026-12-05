# Third-party policy

No third-party application source or binary is included. The prose-only no-ai-slop skill is third-party MIT; its original LICENSE and eval.md are retained under .agents/skills/no-ai-slop/. Original owner-controlled software is licensed under GPL-3.0-only; third-party materials retain their licenses. Preserve all applicable notices and obligations before importing or distributing any component. Official Cobalt/Chromium contains multiple licenses; inspect exact revision and dependency inventory, not just root license. Verify and preserve all applicable licensing obligations. Reference links do not confer ownership of third-party code, branding or services. Review YouTube terms and API policies before service integration and distribution: https://developers.google.com/youtube/terms/developer-policies . No affiliation with Google or YouTube implied.

Workflow provenance: docs/WORKFLOW-PROVENANCE.md.

The native Content Engine build depends on Brave `adblock-rust` 0.13.6 (MPL-2.0). The source is available at https://github.com/brave/adblock-rust/tree/v0.13.6 and dependency versions and registry checksums are recorded in `engine/content-filter/Cargo.lock`. Review and include the applicable licenses, source availability notices and transitive dependency notices before distributing an APK.

The signed rule channel ([ADR 0004](docs/adr/0004-fluxshield-signed-rule-channel.md)) adds `ed25519-dalek` 3.0.0, `curve25519-dalek` 5.1.0 and `subtle` 2.6.1 (BSD-3-Clause), `ed25519` 3.0.0 and `signature` 3.0.0 (Apache-2.0 OR MIT), and the build-time macro `curve25519-dalek-derive` 0.1.1 (MIT/Apache-2.0). BSD-3-Clause requires their copyright notice and license text in the APK's notices.

Previously published default rule revisions marked Apache-2.0 retain any valid grants. Do not remove that notice from unchanged rules. New original software is GPL-3.0-only unless expressly stated otherwise. GPL distribution requires corresponding source and applicable notices; verify compatibility of all linked and bundled components. uBlock Origin GPL-3.0 code may be considered only after exact provenance, compatibility and attribution review; lists and provider data require separate review.

Distribution inventory pending: Cobalt, Chromium, Starboard and their exact transitive dependencies; Android NDK/toolchain runtime components actually distributed; Brave MPL-2.0 covered source and notices; SponsorBlock and DeArrow API/data terms and attribution separately verified before enablement. This inventory is not a completed compliance review.
