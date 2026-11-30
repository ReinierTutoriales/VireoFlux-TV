#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$root/engine/cobalt/upstream.lock"
dest="${1:-$root/.work/cobalt/src}"
readarray -t pins < <(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["repository"]); print(d["commit"]); print(d["release"]); print(d["upstream_blobs"]["DEPS"])' "$lock")
[[ "${#pins[@]}" == 4 ]] || { echo "Invalid lock" >&2; exit 1; }
repo="${pins[0]}"; commit="${pins[1]}"; tag="${pins[2]}"; deps_blob="${pins[3]}"
[[ "$repo" == https://github.com/youtube/cobalt.git && "$commit" =~ ^[0-9a-f]{40}$ && "$tag" =~ ^[0-9]+\.lts\.[0-9]+$ ]] || exit 1
if [[ -e "$dest" ]]; then
  echo "Destination already exists; refusing to overwrite: $dest" >&2
  exit 1
fi
mkdir -p "$dest"
git -C "$dest" init
git -C "$dest" remote add origin "$repo"
git -C "$dest" fetch --depth=1 origin "refs/tags/$tag"
[[ "$(git -C "$dest" rev-parse 'FETCH_HEAD^{commit}')" == "$commit" ]] || { echo "Tag/commit mismatch" >&2; exit 1; }
git -C "$dest" checkout --detach "$commit"
[[ "$(git -C "$dest" hash-object DEPS)" == "$deps_blob" ]] || { echo "DEPS mismatch" >&2; exit 1; }
echo "Official source verified at $commit. Dependency sync and build not executed."
