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
import sys

assert "--no-check" in sys.argv
subprocess.run(["node", "cobalt/build/cjs-generator.js"], check=True)
subprocess.run(["node", "cobalt/build/esm-generator.js"], check=True)
PY
cat > "$work_root/depot_tools/gn" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == gen ]]; then
  [[ "$3" == --check ]]
  grep -q '^android_override_version_name = ' "$2/args.gn"
  grep -q '^android_override_version_code = ' "$2/args.gn"
  printf '%s\n' "$2" >> "$GN_CHECKS"
fi
SH
printf '#!/usr/bin/env bash\nexit 0\n' > "$work_root/depot_tools/ninja"
chmod +x "$work_root/depot_tools/"{gn,ninja}
export GN_CHECKS="$fixture/gn-checks"

bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only
[[ "$(wc -l < "$GN_CHECKS")" == 1 ]]

# A resumed configuration still validates the final graph and keeps the restored Ninja state.
out_dir="$work_root/src/out/android-arm_devel"
printf '%s\n' '# ninja log v5' > "$out_dir/.ninja_log"
touch -d '@1760000000' "$out_dir/.ninja_log"
bash "$root/tooling/build-cobalt.sh" --work-root "$work_root" --configure-only \
  --resumable --max-build-minutes 1
[[ "$(wc -l < "$GN_CHECKS")" == 2 ]]
[[ "$(stat -c %Y "$out_dir/.ninja_log")" == 1760000000 ]]
[[ "$(cat "$out_dir/.ninja_log")" == '# ninja log v5' ]]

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
