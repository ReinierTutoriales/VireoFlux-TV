#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
job_start="${COBALT_JOB_START:-$(date +%s)}"
job_budget="${COBALT_JOB_BUDGET:-360}"
[[ "$job_start" =~ ^[0-9]+$ && "$job_budget" =~ ^[1-9][0-9]*$ ]] || exit 2
stage="${1:-configure-only}"
platform="${2:-android-arm64}"
config="${3:-devel}"
case "$stage" in bootstrap-only|configure-only|content-engine-tests|full-apk) ;; *) exit 2;; esac
case "$platform" in android-arm64|android-arm|android-x86) ;; *) exit 2;; esac
case "$config" in devel|qa|gold) ;; *) exit 2;; esac
command -v docker >/dev/null
docker buildx version
uid="$(id -u)"
gid="$(id -g)"
[[ "$uid" != 0 && "$gid" != 0 ]] || { echo "Run as an unprivileged user" >&2; exit 2; }
key="$(cd "$root" && sha256sum engine/cobalt/Dockerfile engine/cobalt/upstream.lock | sha256sum | cut -c1-20)"
image="vireoflux-cobalt:$key-$uid-$gid"
# Dockerfile-only build context; no source tree transfer.
cache_flags=()
if [[ -n "${COBALT_BUILDKIT_CACHE:-}" ]]; then
  cache_flags+=(--cache-from "$COBALT_BUILDKIT_CACHE")
fi
if [[ -n "${COBALT_BUILDKIT_CACHE_EXPORT:-}" ]]; then
  cache_flags+=(--cache-to "$COBALT_BUILDKIT_CACHE_EXPORT")
fi
docker buildx build "${cache_flags[@]}" --load --build-arg "BUILDER_UID=$uid" --build-arg "BUILDER_GID=$gid" -t "$image" -f "$root/engine/cobalt/Dockerfile" "$root/engine/cobalt"
mkdir -p "$root/.work"
args=(--rm --init -e COBALT_JOB_START="$job_start" -e COBALT_JOB_BUDGET="$job_budget" --mount "type=bind,src=$root,dst=/workspace" --workdir /workspace)
if [[ -n "${COBALT_CACHE_ROOT:-}" ]]; then
  mkdir -p "$COBALT_CACHE_ROOT"
  cache="$(cd "$COBALT_CACHE_ROOT" && pwd)"
  args+=(--mount "type=bind,src=$cache,dst=/dependency-cache" -e COBALT_CACHE_ROOT=/dependency-cache)
fi
if [[ "$stage" == full-apk ]]; then
  (cd "$root" && npm ci --no-audit --no-fund && npm run build:modules)
  args+=(-e VIREOFLUX_HOST_BUILT_MODULES=1)
fi
docker run "${args[@]}" "$image" bash -euc '
  stage="$1"; platform="$2"; config="$3"
  if [[ "$stage" == bootstrap-only ]]; then
    bash tooling/sync-cobalt.sh --bootstrap-only
    exit
  fi
  bash tooling/sync-cobalt.sh --min-free-gb 50 --purge-cipd-cache
  flags=(--platform "$platform" --build-type "$config" --symbol-level 0)
  if [[ "$stage" == full-apk || "$stage" == content-engine-tests ]]; then
    command -v sccache >/dev/null
    export SCCACHE_DIR="${COBALT_CACHE_ROOT:-/workspace/.work/cobalt/cache}/sccache"
    mkdir -p "$SCCACHE_DIR"
    flags+=(--use-sccache)
    trap "sccache --show-stats || true" EXIT
  fi
  case "$stage" in
    configure-only) flags+=(--smoke-targets);;
    content-engine-tests) flags+=(--content-engine-tests);;
  esac
  if [[ "$stage" == full-apk ]]; then
    remaining=$((COBALT_JOB_BUDGET - ($(date +%s) - COBALT_JOB_START + 59) / 60 - 10))
    (( remaining > 0 )) || { echo "No build budget remains" >&2; exit 1; }
    flags+=(--max-build-minutes "$remaining")
  fi
  bash tooling/build-cobalt.sh "${flags[@]}"
  if [[ "$stage" == full-apk ]]; then
    python3 tooling/verify-cobalt-apk.py ".work/cobalt/src/out/${platform}_${config}"
  fi
' -- "$stage" "$platform" "$config"
