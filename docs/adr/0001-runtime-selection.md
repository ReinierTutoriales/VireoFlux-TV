# ADR 0001 — runtime selection

Status: proposed. Prefer official Cobalt, evaluate Evergreen first, then source build and WebView control. Do not assume Evergreen is supported for independent Android APKs. Record exact stable release and security support after verification. Decision gate: reproducible build, authorized integration, functional playback/D-pad/audio/lifecycle, capability coverage, benchmark and maintenance cost. Reject options requiring unmaintainable patches or unsupported service assumptions. No engine imported or selected definitively yet.
