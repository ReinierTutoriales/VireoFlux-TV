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
content_engine_tests=false
use_sccache=false
run_junit=false
resumable=false
# Fixed source timestamp for resumable builds (2000-01-01T00:00:00Z).
readonly source_epoch=946684800
# Exit status that tells the caller the build budget ran out with resumable state.
readonly exit_budget_exhausted=75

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
  --resumable                    Pin source timestamps so a restored out/ directory stays
                                 up to date, and exit 75 when --max-build-minutes runs out
  --configure-only               Run GN generation and print Ninja build plan without compiling
  --smoke-targets                Build Android TV manifest, build_info, and JNI headers to verify
                                 toolchain execution without compiling all ~40k Chromium objects
  --content-engine-tests         Build Content Engine ARM64 targets/assets/JNI and execute the
                                 host C++ Mojo/adblock-rust end-to-end GTest suite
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
    --content-engine-tests)
      content_engine_tests=true
      shift
      ;;
    --use-sccache)
      use_sccache=true
      shift
      ;;
    --resumable)
      resumable=true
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

if [[ "$resumable" == true ]] && [[ -z "$max_build_minutes" ]]; then
  echo "--resumable requires --max-build-minutes" >&2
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

if [[ "$content_engine_tests" == true && "$platform" != android-arm64 ]]; then
  echo "Content Engine integration tests currently require android-arm64" >&2
  exit 2
fi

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
cache_dir="${COBALT_CACHE_ROOT:-$work_root/cache}"
export CIPD_CACHE_DIR="$cache_dir/cipd"
export VPYTHON_VIRTUALENV_ROOT="$cache_dir/vpython"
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
    if [[ ! -d "$src_dir/.git" ]]; then
      if [[ "$configure_only" == true ]]; then
        echo "Skipping patch $patch_rel on synthetic non-git work tree: $src_dir"
        continue
      fi
      echo "Cannot apply patch $patch_rel: $src_dir is missing .git metadata." >&2
      exit 1
    fi
    if git -C "$src_dir" --git-dir=".git" apply --reverse --check "$patch_path" >/dev/null 2>&1; then
      echo "Patch already applied: $patch_rel"
    else
      git -C "$src_dir" --git-dir=".git" apply --index "$patch_path"
      echo "Applied patch: $patch_rel"
    fi
  done < "$series_file"
fi

content_filter_dir="$root/engine/content-filter"
has_content_engine_gn=false
if [[ -f "$src_dir/cobalt/browser/vireoflux_content_engine/BUILD.gn" ]]; then
  has_content_engine_gn=true
fi

if [[ "$has_content_engine_gn" == true && "$configure_only" != true ]]; then
  case "$platform" in
    android-arm64) rust_target="aarch64-linux-android" ;;
    android-arm) rust_target="armv7-linux-androideabi" ;;
    android-x86) rust_target="i686-linux-android" ;;
    *)
      echo "Unsupported Content Engine Rust target for platform '$platform'" >&2
      exit 1
      ;;
  esac

  # Cobalt links its own Rust std into libchrobalt.so and the host GTests. The
  # filter's staticlib carries another std, and both define the unmangled
  # rust_eh_personality. Rename it, and its references, inside the filter
  # archive so each std keeps its own unwind personality. GNU objcopy on an
  # x86-64 host skips foreign-architecture members yet exits 0, so use the
  # pinned LLVM tools and verify the result instead of trusting the exit code.
  llvm_bin="$src_dir/third_party/llvm-build/Release+Asserts/bin"
  objcopy_tool="$llvm_bin/llvm-objcopy"
  nm_tool="$llvm_bin/llvm-nm"
  [[ -x "$objcopy_tool" ]] || objcopy_tool="$(command -v llvm-objcopy || true)"
  [[ -x "$nm_tool" ]] || nm_tool="$(command -v llvm-nm || true)"
  if [[ ! -x "$objcopy_tool" || ! -x "$nm_tool" ]]; then
    echo "llvm-objcopy and llvm-nm are required to isolate the Content Engine archive" >&2
    exit 1
  fi

  isolate_rust_archive() {
    local archive="$1"
    local isolated="${archive%.a}-cobalt.a"
    local staged
    staged="$(mktemp "${isolated}.XXXXXXXX")"
    "$objcopy_tool" --redefine-sym rust_eh_personality=vireoflux_rust_eh_personality \
      "$archive" "$staged" || { rm -f -- "$staged"; return 1; }
    local symbols
    symbols="$("$nm_tool" --defined-only "$staged" 2>/dev/null)" || {
      rm -f -- "$staged"
      echo "Cannot read symbols of $staged" >&2
      return 1
    }
    if grep -qE '[[:space:]][A-Za-z][[:space:]]rust_eh_personality$' <<<"$symbols" ||
      ! grep -qE '[[:space:]]T[[:space:]]vireoflux_rust_eh_personality$' <<<"$symbols"; then
      rm -f -- "$staged"
      echo "Failed to isolate rust_eh_personality in $archive" >&2
      return 1
    fi
    mv -f -- "$staged" "$isolated"
    echo "Isolated Rust unwind personality: $isolated"
  }

  (
    cd "$content_filter_dir"
    if command -v rustup >/dev/null 2>&1; then
      rustup target add "$rust_target"
      if [[ "$content_engine_tests" == true ]]; then
        rustup target add x86_64-unknown-linux-gnu
      fi
    fi
    cargo build --locked --release --target "$rust_target" --target-dir "$content_filter_dir/target"
    isolate_rust_archive "$content_filter_dir/target/$rust_target/release/libvireoflux_content_filter.a"
    if [[ "$content_engine_tests" == true ]]; then
      cargo build --locked --release --target x86_64-unknown-linux-gnu --target-dir "$content_filter_dir/target"
      isolate_rust_archive "$content_filter_dir/target/x86_64-unknown-linux-gnu/release/libvireoflux_content_filter.a"
    fi
  )
fi

package_modules=false
if [[ "$configure_only" == false && "$smoke_targets" == false && "$content_engine_tests" == false ]]; then
  package_modules=true
  if [[ "${VIREOFLUX_HOST_BUILT_MODULES:-0}" != 1 ]]; then
    (cd "$root" && npm ci --no-audit --no-fund && npm run build:modules)
  fi
  module_assets="$src_dir/cobalt/android/vireoflux_modules"
  mkdir -p "$module_assets"
  install -m 644 "$root/dist/modules/"{vireoflux-modules.js,manifest.json} "$module_assets/"
fi

if [[ "$resumable" == true ]]; then
  # A fresh sync gives every source a new mtime, which would make a restored out/
  # directory look stale. Every input is identical for the same pinned revision,
  # patch series and module bundle, so pin source timestamps to one fixed value
  # before GN runs. Restored outputs then stay newer than their inputs, while
  # changed commands are still rebuilt through the recorded command hashes.
  # Pinned timestamps also hide content changes: only restore out/ state that was
  # built from the same commit and Cobalt pin (the workflow verifies this).
  started=$SECONDS
  find "$src_dir" \( -path "$src_dir/out" -o -name .git \) -prune -o \
    -exec touch -h -c -d "@$source_epoch" -- {} +
  if [[ "$has_content_engine_gn" == true ]]; then
    # GN also reads Content Engine inputs from this checkout: headers, rule lists,
    # test sources and the locked, reproducible Rust archives cargo rebuilt above.
    find "$content_filter_dir" -path "$content_filter_dir/target" -prune -o \
      -exec touch -h -c -d "@$source_epoch" -- {} +
    find "$content_filter_dir/target" -name 'libvireoflux_content_filter*.a' \
      -exec touch -h -c -d "@$source_epoch" -- {} +
  fi
  echo "Pinned source timestamps in $((SECONDS - started)) s"
fi

out_rel="out/${platform}_${build_type}"
gn_flags=(-p "$platform" -C "$build_type" --no-rbe)
if [[ "$use_sccache" == true ]]; then
  gn_flags+=(--use-sccache)
fi

(
  cd "$src_dir"
  python3 cobalt/build/gn.py "${gn_flags[@]}"
  need_regen=false
  if [[ -n "$symbol_level" ]]; then
    sed -i -E "s/^symbol_level = [0-9]+/symbol_level = ${symbol_level}/" "$out_rel/args.gn"
    need_regen=true
  fi
  if [[ "$has_content_engine_gn" == true ]]; then
    sed -i -E '/^vireoflux_content_filter_dir = /d' "$out_rel/args.gn"
    printf 'vireoflux_content_filter_dir = "%s"\n' "$content_filter_dir" >> "$out_rel/args.gn"
    sed -i -E '/^vireoflux_package_modules = /d' "$out_rel/args.gn"
    printf 'vireoflux_package_modules = %s\n' "$package_modules" >> "$out_rel/args.gn"
    need_regen=true
  fi
  if [[ "$need_regen" == true ]]; then
    gn gen "$out_rel" --check
  fi
  echo "=== Effective GN args ($out_rel) ==="
  gn args --list --short --overrides-only "$out_rel"
  if [[ "$configure_only" == true ]]; then
    step_count="$(ninja -C "$out_rel" -n cobalt_apk | wc -l)"
    echo "Planned Ninja build steps for cobalt_apk: $step_count"
  fi
)

if [[ "$configure_only" == true ]]; then
  echo "GN configuration verified at $src_dir/$out_rel"
  exit 0
fi

if [[ "$smoke_targets" == true ]]; then
  smoke_list=(
    cobalt/android:cobalt_manifest
    cobalt/android:cobalt_build_info_srcjar
    cobalt/android:jni_headers
  )
  if [[ "$has_content_engine_gn" == true ]]; then
    smoke_list+=(
      cobalt/android:browser_jni_headers
      cobalt/browser/vireoflux_content_engine:stage_default_rules
    )
    if [[ "$platform" == android-arm64 ]]; then
      smoke_list+=(cobalt/browser/vireoflux_content_engine:vireoflux_content_filter_arm64_smoke)
    fi
  fi
  (
    cd "$src_dir"
    autoninja -C "$out_rel" "${smoke_list[@]}"
  )
  echo "Smoke targets compiled at $src_dir/$out_rel"
  exit 0
fi

if [[ "$content_engine_tests" == true ]]; then
  [[ "$has_content_engine_gn" == true ]] || {
    echo "Content Engine patch is not applied in $src_dir" >&2
    exit 1
  }
  (
    cd "$src_dir"
    # Validate Java's direct classpath before scheduling the native test build.
    autoninja -C "$out_rel" cobalt/android:cobalt_apk_java__validate
    autoninja -C "$out_rel" \
      cobalt/browser/vireoflux_content_engine:stage_default_rules \
      cobalt/browser/vireoflux_content_engine:vireoflux_content_filter_arm64_smoke \
      cobalt/browser/vireoflux_content_engine:vireoflux_content_engine \
      cobalt/shell/android:cobalt_shell_java_resources \
      cobalt/android:cobalt_browser_java__compile_java \
      cobalt/android:cobalt_main_java__compile_java \
      cobalt/android:cobalt_apk_java__compile_java \
      clang_x64/vireoflux_content_engine_unittests
    "./$out_rel/clang_x64/vireoflux_content_engine_unittests"
  )
  echo "Content Engine ARM64 targets, Android TV Java/JNI, and host C++ GTest suite passed at $src_dir/$out_rel"
  exit 0
fi

targets=("cobalt_apk")
if [[ "$run_junit" == true ]]; then
  targets+=("cobalt_coat_junit_tests")
fi

(
  cd "$src_dir"
  # Keep the Java preflight and APK compilation inside one timeout budget.
  # The child shell expands these positional arguments.
  # shellcheck disable=SC2016
  build_command=(bash -ec '
    out_dir="$1"
    shift
    echo "=== Validate APK Java direct dependencies ==="
    autoninja -C "$out_dir" cobalt/android:cobalt_apk_java__validate
    exec autoninja -C "$out_dir" "$@"
  ' -- "$out_rel" "${targets[@]}")
  if [[ -z "$max_build_minutes" ]]; then
    exec "${build_command[@]}"
  fi
  # SIGINT lets the build tool stop scheduling, finish in-flight steps and
  # write its state files. The grace period covers the slowest compile or
  # link in flight; SIGKILL only follows if the tool does not exit.
  status=0
  timeout --signal=INT --kill-after=300s "${max_build_minutes}m" "${build_command[@]}" || status=$?
  if (( status == 124 || status == 137 )) && [[ "$resumable" == true ]]; then
    if (( status == 137 )); then
      echo "Build tool did not stop within the grace period; its state may be partial." >&2
    fi
    echo "Build budget of ${max_build_minutes} minutes exhausted; out/ can be resumed." >&2
    exit "$exit_budget_exhausted"
  fi
  exit "$status"
)

apk_path="$src_dir/$out_rel/apks/Cobalt.apk"
[[ -f "$apk_path" ]] || {
  echo "Expected APK not produced at $apk_path" >&2
  exit 1
}

manifest_out="$src_dir/$out_rel/vireoflux-artifact-manifest.json"
python3 - "$lock" "$platform" "$build_type" "$apk_path" "$manifest_out" "$root/dist/modules/manifest.json" <<'PY'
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

with open(sys.argv[6], "rb") as module_manifest:
    module_manifest_digest = hashlib.sha256(module_manifest.read()).hexdigest()

manifest = {
    "module_manifest_sha256": module_manifest_digest,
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
