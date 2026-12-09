#!/usr/bin/env bash
# Signs a verified gold APK with the release key and updates its artifact manifest.
#
# Usage: sign-release-apk.sh <out-dir> <apksigner>
# Environment: RELEASE_KEYSTORE (path), RELEASE_KEY_ALIAS, RELEASE_KEYSTORE_PASSWORD, RELEASE_KEY_PASSWORD.
# Passwords reach apksigner through env: references, never on its command line.
set -euo pipefail

out=${1:?output directory}
apksigner=${2:?apksigner path}
: "${RELEASE_KEYSTORE:?}" "${RELEASE_KEY_ALIAS:?}" "${RELEASE_KEYSTORE_PASSWORD:?}" "${RELEASE_KEY_PASSWORD:?}"

manifest="$out/vireoflux-artifact-manifest.json"
apk_file=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["apk_file"])' "$manifest")
[[ "$apk_file" =~ ^VireoFlux-TV-[0-9]+\.[0-9]+\.[0-9]+-[a-z0-9_-]+-gold\.apk$ ]] || {
  echo "Only gold APKs are release signed: $apk_file" >&2
  exit 1
}
apk="$out/apks/$apk_file"
signed="$apk.signed"
trap 'rm -f "$signed"' EXIT

# apksigner keeps the page alignment Chromium's zipalign -p gave native libraries; the verifier checks it.
"$apksigner" sign \
  --ks "$RELEASE_KEYSTORE" \
  --ks-key-alias "$RELEASE_KEY_ALIAS" \
  --ks-pass env:RELEASE_KEYSTORE_PASSWORD \
  --key-pass env:RELEASE_KEY_PASSWORD \
  --alignment-preserved \
  --out "$signed" \
  "$apk"
mv "$signed" "$apk"

python3 - "$manifest" "$apk" <<'PY'
import hashlib
import json
import os
import sys

manifest_path, apk_path = sys.argv[1:3]
with open(manifest_path, encoding="utf-8") as fh:
    manifest = json.load(fh)
with open(apk_path, "rb") as fh:
    manifest["apk_sha256"] = hashlib.file_digest(fh, "sha256").hexdigest()
manifest["apk_size_bytes"] = os.path.getsize(apk_path)
with open(manifest_path, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)
    fh.write("\n")
PY
echo "Signed $apk_file with the release key"
