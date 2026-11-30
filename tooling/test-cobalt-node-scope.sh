#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$root/.work"
fixture="$(mktemp -d "$root/.work/cobalt-node-test.XXXXXXXX")"
trap 'rm -rf -- "$fixture"' EXIT

work_root="$fixture/cobalt"
mkdir -p "$work_root/src/cobalt/build" "$work_root/depot_tools"
cat > "$work_root/src/cobalt/build/resource-generator.js" <<'JS'
const assert = require('node:assert/strict');
assert.equal(module.exports, exports);
JS
cat > "$work_root/src/cobalt/build/gn.py" <<'PY'
import subprocess

subprocess.run(["node", "cobalt/build/resource-generator.js"], check=True)
PY
for tool in gn ninja; do
  printf '#!/usr/bin/env bash\nexit 0\n' > "$work_root/depot_tools/$tool"
  chmod +x "$work_root/depot_tools/$tool"
done

bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only
bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only

printf '%s\n' '{"type":"module","name":"custom-work-root"}' > "$work_root/package.json"
if output="$(bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only 2>&1)"; then
  echo "Expected a conflicting package.json to be rejected" >&2
  exit 1
fi
[[ "$output" == *"must explicitly set type to commonjs"* ]]
[[ "$(cat "$work_root/package.json")" == '{"type":"module","name":"custom-work-root"}' ]]
