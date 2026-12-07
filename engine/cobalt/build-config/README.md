# Cobalt 27.LTS.20 Android TV Build Configuration

Authoritative upstream revision and pins live in [upstream.lock](../upstream.lock).

## Verified upstream parameters (`2696eee848323a48fb4812923b61f63e7ed94409`)
- **Platform:** `android-arm64` (primary), `android-arm` (32-bit TV devices), `android-x86` (emulator).
- **GN config chain:** `cobalt/build/configs/android-arm64/args.gn` -> `cobalt/build/configs/android_common.gn` -> `cobalt/build/configs/chromium_android.gn` + `cobalt/build/configs/common.gn`.
- **Effective Android TV flavor flags:** `is_androidtv = true`, `use_starboard_media = true`, `use_evergreen = false`, `is_starboard = false`.
- **Supported build types:** `devel`, `qa`, `gold`. Upstream disables `debug` on Android (`.github/workflows/main.yaml` skips `android` + `debug`).
- **Mandatory non-Google flag:** `--no-rbe` must be passed to `cobalt/build/gn.py`; without it, `gn.py` enables `use_remoteexec = true` and `use_siso = true` against Google's internal RBE instance.
- **Primary targets:** `cobalt_apk` (`out/<platform>_<type>/apks/Cobalt.apk`, published as `VireoFlux-TV-<version>-<abi>-<type>.apk`) and `cobalt_coat_junit_tests` (host Robolectric suite).

## Workflow commands
1. Fetch and verify pinned Cobalt source blobs:
   `bash tooling/fetch-cobalt.sh`
2. Bootstrap pinned `depot_tools` and validate `.gclient`:
   `bash tooling/sync-cobalt.sh --bootstrap-only`
3. Synchronize full Chromium/Cobalt dependencies and CIPD Android SDK/NDK (requires >= 55 GiB free disk):
   `bash tooling/sync-cobalt.sh`
4. Configure and build unmodified `cobalt_apk`:
   `bash tooling/build-cobalt.sh --platform android-arm64 --build-type qa`
