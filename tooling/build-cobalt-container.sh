#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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
key="$(sha256sum "$root/engine/cobalt/Dockerfile" "$root/engine/cobalt/upstream.lock" | sha256sum | cut -c1-20)"
image="vireoflux-cobalt:$key-$uid-$gid"
# Empty build context: the Dockerfile has no COPY instructions.
docker buildx build --load --build-arg "BUILDER_UID=$uid" --build-arg "BUILDER_GID=$gid" -t "$image" -f "$root/engine/cobalt/Dockerfile" - </dev/null
mkdir -p "$root/.work"
args=(--rm --init --mount "type=bind,src=$root,dst=/workspace" --workdir /workspace)
if [[ -n "${COBALT_CACHE_ROOT:-}" ]]; then
  mkdir -p "$COBALT_CACHE_ROOT"
  cache="$(cd "$COBALT_CACHE_ROOT" && pwd)"
  args+=(--mount "type=bind,src=$cache,dst=/dependency-cache" -e COBALT_CACHE_ROOT=/dependency-cache)
fi
docker run "${args[@]}" "$image" bash -euc '
  stage="$1"; platform="$2"; config="$3"
  if [[ "$stage" == bootstrap-only ]]; then
    bash tooling/sync-cobalt.sh --bootstrap-only
    exit
  fi
  bash tooling/sync-cobalt.sh --min-free-gb 50 --purge-cipd-cache
  flags=(--platform "$platform" --build-type "$config" --symbol-level 0)
  case "$stage" in
    configure-only) flags+=(--smoke-targets);;
    content-engine-tests) flags+=(--content-engine-tests);;
  esac
  bash tooling/build-cobalt.sh "${flags[@]}"
  if [[ "$stage" == full-apk ]]; then
    python3 tooling/verify-cobalt-apk.py ".work/cobalt/src/out/${platform}_${config}"
  fi
' -- "$stage" "$platform" "$config"
