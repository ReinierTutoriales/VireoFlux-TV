#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$root/engine/cobalt/upstream.lock"
work_root="${COBALT_WORK_ROOT:-$root/.work/cobalt}"
min_free_gb="${COBALT_MIN_FREE_GB:-45}"
bootstrap_only=false
purge_cipd_cache=false

usage() {
  cat <<'EOF'
Usage: bash tooling/sync-cobalt.sh [--bootstrap-only] [--purge-cipd-cache] [--work-root DIR] [--min-free-gb GiB]

Synchronizes official Cobalt (release pinned in upstream.lock) coupled dependencies (sub-repositories,
CIPD toolchains/Android SDK/NDK, and gclient hooks) using the exact depot_tools
commit pinned in engine/cobalt/upstream.lock.

Options:
  --bootstrap-only     Fetch/verify pinned depot_tools, write .gclient, and run
                       `gclient validate` without executing full `gclient sync`.
  --purge-cipd-cache   Remove compressed CIPD archive cache after sync/hooks
                       complete to reclaim ~12-15 GiB before compilation.
  --work-root DIR      Workspace root containing src/ and depot_tools/
                       (default: .work/cobalt).
  --min-free-gb GiB    Minimum free disk threshold for full sync (default: 45).
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bootstrap-only)
      bootstrap_only=true
      shift
      ;;
    --purge-cipd-cache)
      purge_cipd_cache=true
      shift
      ;;
    --work-root)
      work_root="$2"
      shift 2
      ;;
    --min-free-gb)
      min_free_gb="$2"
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

readarray -t pins < <(
  python3 - "$lock" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)

env = data["upstream_build_env"]
print(data["repository"])
print(data["commit"])
print(env["depot_tools_repository"])
print(env["depot_tools_commit"])
PY
)
[[ "${#pins[@]}" == 4 ]] || { echo "Invalid upstream.lock" >&2; exit 1; }
cobalt_repo="${pins[0]}"
cobalt_commit="${pins[1]}"
depot_repo="${pins[2]}"
depot_commit="${pins[3]}"

[[ "$cobalt_repo" == "https://github.com/youtube/cobalt.git" ]] || exit 1
[[ "$depot_repo" == "https://chromium.googlesource.com/chromium/tools/depot_tools.git" ]] || exit 1
[[ "$cobalt_commit" =~ ^[0-9a-f]{40}$ && "$depot_commit" =~ ^[0-9a-f]{40}$ ]] || exit 1

mkdir -p "$work_root"
src_dir="$work_root/src"
depot_dir="$work_root/depot_tools"
cache_dir="${COBALT_CACHE_ROOT:-$work_root/cache}"
mkdir -p "$cache_dir"
cache_dir="$(cd "$cache_dir" && pwd)"
mkdir -p "$cache_dir/cipd" "$cache_dir/vpython"

bash "$root/tooling/fetch-cobalt.sh" "$src_dir"

if [[ -d "$depot_dir/.git" ]]; then
  current_depot="$(git -C "$depot_dir" rev-parse HEAD)"
  if [[ "$current_depot" != "$depot_commit" ]]; then
    git -C "$depot_dir" fetch --depth=1 origin "$depot_commit"
    git -C "$depot_dir" checkout --detach "$depot_commit"
  fi
else
  rm -rf "$depot_dir"
  mkdir -p "$depot_dir"
  git -c init.defaultBranch=main -C "$depot_dir" init
  git -C "$depot_dir" remote add origin "$depot_repo"
  git -C "$depot_dir" fetch --depth=1 origin "$depot_commit"
  git -C "$depot_dir" checkout --detach "$depot_commit"
fi

[[ "$(git -C "$depot_dir" rev-parse HEAD)" == "$depot_commit" ]] || {
  echo "depot_tools commit verification failed" >&2
  exit 1
}

export DEPOT_TOOLS_UPDATE=0
export DEPOT_TOOLS_REPORT_BUILD=0
export DEPOT_TOOLS_COLLECT_METRICS=0
export DEPOT_TOOLS_METRICS=0
export CIPD_CACHE_DIR="$cache_dir/cipd"
export VPYTHON_VIRTUALENV_ROOT="$cache_dir/vpython"
export PATH="$depot_dir:$PATH"

# Bootstrap depot_tools Python 3 environment explicitly because DEPOT_TOOLS_UPDATE=0 skips auto-bootstrap.
# shellcheck source=/dev/null
source "$depot_dir/bootstrap_python3"
bootstrap_python3
"$depot_dir/build_telemetry" opt-out || true

cat > "$work_root/.gclient" <<EOF
solutions = [
  {
    "name": "src",
    "url": "${cobalt_repo}@${cobalt_commit}",
    "managed": False,
    "custom_deps": {},
    "custom_vars": {
      "checkout_configuration": "small",
    },
  },
]
target_os = ["android"]
EOF

if [[ -n "${COBALT_CACHE_ROOT:-}" ]]; then
  python3 - "$work_root" "$cache_dir/git" <<'PY'
from pathlib import Path
import sys
work, cache = (Path(p).resolve() for p in sys.argv[1:])
if work == cache or work in cache.parents or cache in work.parents:
    raise SystemExit("Git cache must be outside the gclient workspace")
cache.mkdir(parents=True, exist_ok=True)
with (work / ".gclient").open("a", encoding="utf-8") as stream:
    stream.write(f"cache_dir = {str(cache)!r}\n")
PY
fi

(
  cd "$work_root"
  gclient validate
)

if [[ "$bootstrap_only" == true ]]; then
  echo "Bootstrap verified: Cobalt $cobalt_commit, depot_tools $depot_commit, and .gclient validated."
  exit 0
fi

avail_kb="$(df -Pk "$work_root" | awk 'NR==2 {print $4}')"
required_kb=$((min_free_gb * 1024 * 1024))
if (( avail_kb < required_kb )); then
  avail_gb=$((avail_kb / 1024 / 1024))
  echo "Insufficient free disk in $work_root: ${avail_gb} GiB available, ${min_free_gb} GiB required for Cobalt Android TV gclient sync." >&2
  exit 2
fi

(
  cd "$work_root"
  gclient sync \
    --verbose \
    --shallow \
    --no-history \
    --nohooks \
    --delete_unversioned_trees \
    --revision "src@${cobalt_commit}"
  gclient runhooks --verbose
)

if [[ "$purge_cipd_cache" == true && -z "${COBALT_CACHE_ROOT:-}" ]]; then
  rm -rf "$cache_dir/cipd"
  mkdir -p "$cache_dir/cipd"
  echo "Purged compressed CIPD archive cache after extraction."
fi

echo "Official Cobalt Android TV dependencies synchronized at $cobalt_commit."
