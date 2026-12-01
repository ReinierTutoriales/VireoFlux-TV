#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$root/engine/cobalt/upstream.lock"
dest="${1:-$root/.work/cobalt/src}"

verify_checkout() {
  local checkout_dir="$1"
  python3 - "$lock" "$checkout_dir" <<'PY'
import json
import subprocess
import sys

lock_path, src_dir = sys.argv[1], sys.argv[2]
with open(lock_path, encoding="utf-8") as fh:
    lock = json.load(fh)

expected_commit = lock["commit"]
head_commit = subprocess.check_output(
    ["git", "-C", src_dir, "rev-parse", "HEAD"], text=True
).strip()
if head_commit != expected_commit:
    raise SystemExit(f"Commit mismatch: expected {expected_commit}, got {head_commit}")

for rel_path, expected_blob in lock["upstream_blobs"].items():
    actual_blob = subprocess.check_output(
        ["git", "-C", src_dir, "hash-object", rel_path], text=True
    ).strip()
    if actual_blob != expected_blob:
        raise SystemExit(
            f"Blob mismatch for {rel_path}: expected {expected_blob}, got {actual_blob}"
        )
PY
}

readarray -t pins < <(
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1], encoding="utf-8")); print(d["repository"]); print(d["commit"]); print(d["release"])' "$lock"
)
[[ "${#pins[@]}" == 3 ]] || { echo "Invalid lock" >&2; exit 1; }
repo="${pins[0]}"
commit="${pins[1]}"
tag="${pins[2]}"
[[ "$repo" == https://github.com/youtube/cobalt.git && "$commit" =~ ^[0-9a-f]{40}$ && "$tag" =~ ^[0-9]+\.lts\.[0-9]+$ ]] || {
  echo "Lock metadata validation failed" >&2
  exit 1
}

if [[ -e "$dest" ]]; then
  if [[ -d "$dest/.git" ]]; then
    # Verify staged changes against the exact authorized patch series using
    # an isolated index. Never reset or discard unknown user changes.
    python3 - "$root" "$dest" "$commit" <<'PY'
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root, src, commit = sys.argv[1:]
def git(*args, env=None):
    return subprocess.check_output(["git", "-C", src, *args], env=env, text=True).strip()

if git("rev-parse", "HEAD") != commit:
    raise SystemExit("Unexpected Cobalt HEAD")
if subprocess.run(["git", "-C", src, "diff", "--quiet", "--ignore-submodules"]).returncode:
    raise SystemExit("Unstaged Cobalt changes; refusing workspace reuse")
actual = git("write-tree")
base = git("rev-parse", "HEAD^{tree}")
if actual != base:
    patches = Path(root) / "engine/cobalt/patches"
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        git("read-tree", commit, env=env)
        for line in (patches / "SERIES").read_text().splitlines():
            entry = line.split("#", 1)[0].strip()
            if entry:
                git("apply", "--cached", str(patches / entry), env=env)
        if actual != git("write-tree", env=env):
            raise SystemExit("Unexpected staged Cobalt changes; refusing workspace reuse")
PY
    verify_checkout "$dest"
    echo "Existing official Cobalt checkout verified at $commit ($tag)."
    exit 0
  fi
  echo "Destination already exists and is not a clean verified Cobalt checkout: $dest" >&2
  exit 1
fi

mkdir -p "$dest"
git -c init.defaultBranch=main -C "$dest" init
git -C "$dest" remote add origin "$repo"
git -C "$dest" fetch --depth=1 --filter=blob:none origin "refs/tags/$tag"
[[ "$(git -C "$dest" rev-parse 'FETCH_HEAD^{commit}')" == "$commit" ]] || {
  echo "Tag/commit mismatch" >&2
  exit 1
}
git -C "$dest" checkout --detach "$commit"
verify_checkout "$dest"
echo "Official source verified at $commit ($tag). Run tooling/sync-cobalt.sh next."
