#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$root/engine/cobalt/upstream.lock"
work_root="${COBALT_WORK_ROOT:-$root/.work/cobalt}"
platform="android-arm64"
build_type="devel"
symbol_level=""
max_build_minutes=""
configure_only=false
smoke_targets=false
use_sccache=false
run_junit=false

usage() {
  cat <<'EOF'
Usage: bash tooling/build-cobalt.sh [options]

Configures and builds the official Cobalt 27.LTS.20 Android TV target (`cobalt_apk`)
without Google internal RBE (`--no-rbe`).

Options:
  -p, --platform PLATFORM        Target platform: android-arm64 | android-arm | android-x86
                                 (default: android-arm64)
  -C, --build-type TYPE          Build type: devel | qa | gold
                                 (default: devel; debug is broken upstream)
  --symbol-level 0|1|2           Optional GN symbol_level override (0 reduces disk/RAM on CI)
  --max-build-minutes MINUTES    Optional graceful timeout budget for autoninja
  --configure-only               Run GN generation and print Ninja build plan without compiling
  --smoke-targets                Build Android TV manifest, build_info, and JNI headers to verify
                                 toolchain execution without compiling all ~40k Chromium objects
  --use-sccache                  Enable sccache compiler wrapper in GN configuration
  --with-junit                   Also build cobalt_coat_junit_tests
  --work-root DIR                Workspace root containing src/ and depot_tools/ (default: .work/cobalt)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -p|--platform)
      platform="$2"
      shift 2
      ;;
    -C|--build-type)
      build_type="$2"
      shift 2
      ;;
    --symbol-level)
      symbol_level="$2"
      shift 2
      ;;
    --max-build-minutes)
      max_build_minutes="$2"
      shift 2
      ;;
    --configure-only)
      configure_only=true
      shift
      ;;
    --smoke-targets)
      smoke_targets=true
      shift
      ;;
    --use-sccache)
      use_sccache=true
      shift
      ;;
    --with-junit)
      run_junit=true
      shift
      ;;
    --work-root)
      work_root="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -n "$symbol_level" ]] && [[ ! "$symbol_level" =~ ^[012]$ ]]; then
  echo "Invalid --symbol-level '$symbol_level' (expected 0, 1, or 2)" >&2
  exit 1
fi

if [[ -n "$max_build_minutes" ]] && [[ ! "$max_build_minutes" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid --max-build-minutes '$max_build_minutes'" >&2
  exit 1
fi

python3 - "$lock" "$platform" "$build_type" <<'PY'
import json
import sys

lock_path, platform, build_type = sys.argv[1:4]
with open(lock_path, encoding="utf-8") as fh:
    lock = json.load(fh)

env = lock["upstream_build_env"]
if platform not in env["supported_platforms"]:
    raise SystemExit(
        f"Unsupported platform '{platform}'. Supported: {', '.join(env['supported_platforms'])}"
    )
if build_type == "debug":
    raise SystemExit(
        "Android 'debug' build_type is disabled upstream in Cobalt 27.lts.20; use devel, qa, or gold."
    )
if build_type not in env["supported_build_types"]:
    raise SystemExit(
        f"Unsupported build_type '{build_type}'. Supported: {', '.join(env['supported_build_types'])}"
    )
PY

src_dir="$work_root/src"
depot_dir="$work_root/depot_tools"
[[ -d "$src_dir/cobalt/build" ]] || {
  echo "Cobalt source tree missing at $src_dir; run tooling/fetch-cobalt.sh and tooling/sync-cobalt.sh first." >&2
  exit 1
}
[[ -d "$depot_dir" ]] || {
  echo "Pinned depot_tools missing at $depot_dir; run tooling/sync-cobalt.sh first." >&2
  exit 1
}

# Isolate upstream Node.js generators from the enclosing VireoFlux ESM package.json
# using a typeless `{}` package boundary so Node v22 runs CommonJS scripts (such as
# html_minifier.js) as CJS while still auto-detecting ESM scripts (such as minify_js.js).
python3 - "$work_root/package.json" <<'PY'
import json
from pathlib import Path
import sys

manifest = Path(sys.argv[1])
if manifest.exists():
    try:
        package = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise SystemExit(f"Cannot read Node package scope {manifest}: {error}")
    if not isinstance(package, dict):
        raise SystemExit(f"{manifest} must contain a JSON object")
    if package == {"type": "commonjs"}:
        manifest.write_text("{}\n", encoding="utf-8")
    elif "type" in package:
        raise SystemExit(
            f"{manifest} must omit 'type' so both CommonJS and ESM Chromium tools work"
        )
else:
    manifest.write_text("{}\n", encoding="utf-8")
PY

export DEPOT_TOOLS_UPDATE=0
export DEPOT_TOOLS_REPORT_BUILD=0
export DEPOT_TOOLS_COLLECT_METRICS=0
export DEPOT_TOOLS_METRICS=0
export CIPD_CACHE_DIR="$work_root/cache/cipd"
export VPYTHON_VIRTUALENV_ROOT="$work_root/cache/vpython"
export PATH="$depot_dir:$PATH"

series_file="$root/engine/cobalt/patches/SERIES"
if [[ -f "$series_file" ]]; then
  while IFS= read -r entry || [[ -n "$entry" ]]; do
    patch_rel="${entry%%#*}"
    patch_rel="${patch_rel#"${patch_rel%%[![:space:]]*}"}"
    patch_rel="${patch_rel%"${patch_rel##*[![:space:]]}"}"
    [[ -z "$patch_rel" ]] && continue
    patch_path="$root/engine/cobalt/patches/$patch_rel"
    [[ -f "$patch_path" ]] || {
      echo "Missing patch listed in SERIES: $patch_path" >&2
      exit 1
    }
    if git -C "$src_dir" apply --reverse --check "$patch_path" >/dev/null 2>&1; then
      echo "Patch already applied: $patch_rel"
    else
      git -C "$src_dir" apply --index "$patch_path"
      echo "Applied patch: $patch_rel"
    fi
  done < "$series_file"
fi

out_rel="out/${platform}_${build_type}"
gn_flags=(-p "$platform" -C "$build_type" --no-rbe)
if [[ "$use_sccache" == true ]]; then
  gn_flags+=(--use-sccache)
fi

(
  cd "$src_dir"
  python3 cobalt/build/gn.py "${gn_flags[@]}"
  if [[ -n "$symbol_level" ]]; then
    sed -i -E "s/^symbol_level = [0-9]+/symbol_level = ${symbol_level}/" "$out_rel/args.gn"
    gn gen "$out_rel" --check
  fi
  echo "=== Effective GN args ($out_rel) ==="
  gn args --list --short --overrides-only "$out_rel"
  step_count="$(ninja -C "$out_rel" -n cobalt_apk | wc -l)"
  echo "Planned Ninja build steps for cobalt_apk: $step_count"
)

if [[ "$configure_only" == true ]]; then
  echo "GN configuration verified at $src_dir/$out_rel"
  exit 0
fi

if [[ "$smoke_targets" == true ]]; then
  (
    cd "$src_dir"
    autoninja -C "$out_rel" \
      cobalt/android:cobalt_manifest \
      cobalt/android:cobalt_build_info_srcjar \
      cobalt/android:jni_headers
  )
  echo "Smoke targets (AndroidManifest, CobaltBuildInfo, JNI headers) compiled at $src_dir/$out_rel"
  exit 0
fi

targets=("cobalt_apk")
if [[ "$run_junit" == true ]]; then
  targets+=("cobalt_coat_junit_tests")
fi

(
  cd "$src_dir"
  if [[ -n "$max_build_minutes" ]]; then
    timeout --signal=INT "${max_build_minutes}m" autoninja -C "$out_rel" "${targets[@]}"
  else
    autoninja -C "$out_rel" "${targets[@]}"
  fi
)

apk_path="$src_dir/$out_rel/apks/Cobalt.apk"
[[ -f "$apk_path" ]] || {
  echo "Expected APK not produced at $apk_path" >&2
  exit 1
}

manifest_out="$src_dir/$out_rel/vireoflux-artifact-manifest.json"
python3 - "$lock" "$platform" "$build_type" "$apk_path" "$manifest_out" <<'PY'
import hashlib
import json
import os
import sys

lock_path, platform, build_type, apk_path, manifest_out = sys.argv[1:6]
with open(lock_path, encoding="utf-8") as fh:
    lock = json.load(fh)

sha256 = hashlib.sha256()
with open(apk_path, "rb") as apk_fh:
    for chunk in iter(lambda: apk_fh.read(1024 * 1024), b""):
        sha256.update(chunk)

manifest = {
    "cobalt_release": lock["release"],
    "cobalt_commit": lock["commit"],
    "depot_tools_commit": lock["upstream_build_env"]["depot_tools_commit"],
    "platform": platform,
    "build_type": build_type,
    "apk_file": os.path.basename(apk_path),
    "apk_size_bytes": os.path.getsize(apk_path),
    "apk_sha256": sha256.hexdigest(),
}
with open(manifest_out, "w", encoding="utf-8") as out_fh:
    json.dump(manifest, out_fh, indent=2)
    out_fh.write("\n")
print(json.dumps(manifest, indent=2))
PY
