# ADR 0002 — Cobalt 27.LTS.20 Android TV integration boundaries and security findings

Status: accepted for P0/P1 implementation boundaries. The original review used Cobalt `27.lts.20` (`2696eee848323a48fb4812923b61f63e7ed94409`).

## Context
Following ADR 0001, we inspected the exact pinned upstream Cobalt `27.lts.20` source tree (`cobalt/build/gn.py`, `.github/workflows/main.yaml`, `.github/actions/depot_tools/action.yaml`, `.github/actions/build/action.yaml`, `cobalt/android/BUILD.gn`, `cobalt/shell/android/shell_apk/AndroidManifest.xml.jinja2`, `cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java`, and `cobalt/browser/cobalt_content_browser_client.h`) to establish reproducible build requirements, security hardening patches, and module integration boundaries before modifying engine files.

## Verified upstream findings

1. **Build toolchain and RBE boundary**
   - Upstream CI pins `depot_tools` at `4a978d8f1f3567d5bd729aec018bfc345a14e1cd` with `DEPOT_TOOLS_UPDATE=0`, explicit `bootstrap_python3`, `target_os = ["android"]`, and `gclient sync --shallow --no-history --nohooks --force --delete_unversioned_trees --revision 2696eee848323a48fb4812923b61f63e7ed94409` followed by `gclient runhooks`.
   - `cobalt/build/gn.py` defaults to `use_remoteexec = true` and `use_siso = true` unless `--no-rbe` is passed. All VireoPlayTV builds must pass `--no-rbe` (and optionally `--use-sccache`).
   - Upstream `.github/workflows/main.yaml` explicitly skips `debug` on Android (`TODO(bug?): android debug builds are broken`). Valid Android TV build types are `devel`, `qa`, and `gold`, targeting `//cobalt/android:cobalt_apk` and `//cobalt/android:cobalt_coat_junit_tests`.

2. **Security and identity gaps in upstream `is_androidtv` shell**
   - **Release debuggability (`cobalt/android/BUILD.gn:29-33`):** Upstream sets `debuggable=true` whenever `is_androidtv=true`, even when `cobalt_is_release_build=true` (`gold`), because Google uses CoAT as an internal 1P shell. VireoPlayTV release (`gold`) builds must set `debuggable=false`.
   - **Wildcard Java bridge allowlist (`CobaltActivity.java:555-569`):** `initializeJavaBridge()` calls `javascriptInjector.setAllowInspection(true)` unconditionally and registers `CobaltJavaScriptAndroidObject` instances via `addPossiblyUnsafeInterface(..., List.of("*"))` (`TODO(b/543808733)`). VireoPlayTV must disable WebContents inspection in release builds and restrict `originAllowlist` to explicit HTTPS origins (`https://www.youtube.com`) while validating top-level frame and arguments on every owned bridge call.
   - **Application identity and least-privilege manifest (`AndroidManifest.xml.jinja2`):** Upstream uses `manifest_package=dev.cobalt.coat`, label `Cobalt Shell`, test child services (`ChildProcessLauncherTestHelperService`, `TestChildProcessService*`), and broad permissions (`CAMERA`, `ACCESS_COARSE_LOCATION`, `WRITE_EXTERNAL_STORAGE`, `GET_ACCOUNTS`). Owned Android TV packaging must switch application identity to `com.reiniertutoriales.vireoplaytv` (`VireoPlayTV`), remove test-only services from production manifests, and retain only permissions required by verified Android TV playback and voice/network capabilities.

3. **Module delivery and Content Engine integration boundary**
   - **First stage (clean baseline):** Keep `engine/cobalt/patches/SERIES` empty until unmodified `cobalt_apk` build evidence is recorded.
   - **Owned functional modules (`SmartSpeed`, `SmartSkip`, `ClearView`):** Compile TypeScript modules into a deterministic, locally versioned bundle (`dist/modules/vireoplay-modules.js` + SHA-256 `manifest.json`) packaged in APK assets, injected only into allowlisted top-level frames, and gated by `BridgeGuard` and `ConfigurationStore`.
   - **Content Engine boundary (`CobaltContentBrowserClient`):** Because Cobalt 27 is Chromium M138 (`libchrobalt.so`), general authorized network filtering has full request/frame/redirect context in the browser process via `ContentBrowserClient::WillCreateURLLoaderFactory` / `URLLoaderThrottle` (`cobalt/browser/cobalt_content_browser_client.h`). When native filtering (`adblock-rust`) is introduced in P1 after policy review, a minimal C++/Rust static FFI boundary inside the browser process is preferred over routing per-request checks through Java JNI.

## Consequences
- `engine/cobalt/upstream.lock`, `tooling/sync-cobalt.sh`, `tooling/build-cobalt.sh`, and `engine/cobalt/Dockerfile` encode the exact verified upstream `depot_tools` and Debian 12 digests with `--no-rbe`.
- Owned core contracts (`core/`) and P1 modules (`modules/`) are developed, typechecked (`typescript@6.0.3`, the latest stable release within `typescript-eslint@8.74.0`'s `<6.1.0` peer range), linted, unit/regression tested, and bundled locally in this repository independently of Chromium tree vendoring.
- Each engine patch added to `engine/cobalt/patches/SERIES` maps to one of the three scoped gaps above and states its upstream removal condition. `0001-vireoplay-content-engine.patch` implements the `CobaltContentBrowserClient::WillCreateURLLoaderFactory` Mojo interceptor, bundled SHA-256 rule staging, and Android TV Settings JNI toggle in an isolated `cobalt/browser/vireoplay_content_engine` target without altering `CobaltTrustedURLLoaderHeaderClient`, CSP, CORS, TLS, or Starboard/Widevine DRM; it can be retired if upstream Cobalt exposes an embedder-provided `URLLoaderThrottle` / network filter registration API on `CobaltContentBrowserClient`.

## Second media server (patch 0033, 2026-12-26)

The intercepted loader may send a media request to the second server that the request's own URL names, once, and only when the first one fails or stays silent for 2 seconds. The destination stays under `googlevideo.com`, over HTTPS, with the same body and credentials mode, and the network service still applies its origin checks to the answer. Live streams and bodies that cannot be read twice are excluded. See [the contract](../FLUXSHIELD.md#segundo-servidor-de-vídeo).
