#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$root/.work"
fixture="$(mktemp -d "$root/.work/cobalt-node-test.XXXXXXXX")"
trap 'rm -rf -- "$fixture"' EXIT

work_root="$fixture/cobalt"
mkdir -p "$work_root/src/cobalt/build" "$work_root/depot_tools"
cat > "$work_root/src/cobalt/build/cjs-generator.js" <<'JS'
const assert = require('node:assert/strict');
assert.equal(module.exports, exports);
JS
cat > "$work_root/src/cobalt/build/esm-generator.js" <<'JS'
import assert from 'node:assert/strict';
assert.equal(1 + 1, 2);
JS
cat > "$work_root/src/cobalt/build/gn.py" <<'PY'
import subprocess

subprocess.run(["node", "cobalt/build/cjs-generator.js"], check=True)
subprocess.run(["node", "cobalt/build/esm-generator.js"], check=True)
PY
for tool in gn ninja; do
  printf '#!/usr/bin/env bash\nexit 0\n' > "$work_root/depot_tools/$tool"
  chmod +x "$work_root/depot_tools/$tool"
done

bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only
bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only

# Verify legacy {"type":"commonjs"} boundary is automatically migrated to typeless {}.
printf '%s\n' '{"type":"commonjs"}' > "$work_root/package.json"
bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only
[[ "$(cat "$work_root/package.json")" == '{}' ]]

# Verify custom package.json with explicit "type" is rejected without overwriting user file.
printf '%s\n' '{"type":"module","name":"custom-work-root"}' > "$work_root/package.json"
if output="$(bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only 2>&1)"; then
  echo "Expected a conflicting package.json to be rejected" >&2
  exit 1
fi
[[ "$output" == *"must omit 'type'"* ]]
[[ "$(cat "$work_root/package.json")" == '{"type":"module","name":"custom-work-root"}' ]]
