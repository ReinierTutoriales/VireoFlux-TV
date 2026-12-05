#!/usr/bin/env bash
# Link the FluxShield Rust archive into libvireoflux_content_filter.so with the
# same boundary the Cobalt GN module uses, prove its dynamic ABI is exactly the
# C ABI in content_filter.h, check its ELF hardening, and link the C++ smoke
# test against the module.
set -euo pipefail

if (($# < 6)); then
  echo "Usage: $0 CXX NM ARCHIVE OUTPUT_DIR ABI RUN(0|1) [EXTRA_LINK_FLAGS...]" >&2
  exit 2
fi
cxx="$1" nm_tool="$2" archive="$3" output="$4" abi_name="$5" run_smoke="$6"
shift 6

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
crate="$root/engine/content-filter"
header="$crate/include/content_filter.h"
exports="$crate/content_filter.exports"
patch="$root/engine/cobalt/patches/0001-vireoflux-content-engine.patch"

mapfile -t abi < <(grep -o 'vireoflux_[a-z_]*(' "$header" | tr -d '(' | sort -u)
((${#abi[@]} > 0)) || { echo "No C ABI functions found in $header" >&2; exit 1; }

# The GN module pulls each export out of the archive by name; keep it in sync.
mapfile -t gn_abi < <(sed -n '/^+_vireoflux_exports = \[/,/^+\]/p' "$patch" |
  grep -o '"vireoflux_[a-z_]*"' | tr -d '"' | sort -u)
if [[ "${abi[*]}" != "${gn_abi[*]}" ]]; then
  echo "GN _vireoflux_exports differs from $header" >&2
  diff <(printf '%s\n' "${abi[@]}") <(printf '%s\n' "${gn_abi[@]}") >&2 || true
  exit 1
fi

mkdir -p "$output"
module="$output/libvireoflux_content_filter.so"
undefined=()
for symbol in "${abi[@]}"; do
  undefined+=("-Wl,-u,$symbol")
done
"$cxx" -shared -Wl,-soname,libvireoflux_content_filter.so \
  -Wl,--version-script="$exports" "${undefined[@]}" -Wl,--no-undefined \
  -Wl,--gc-sections -Wl,-z,relro,-z,now,-z,noexecstack \
  "$archive" "$@" -ldl -lm -o "$module"
# Same contract the APK verifier applies to the packaged module.
python3 "$root/tooling/verify-cobalt-apk.py" --module "$module" "$abi_name"

mapfile -t exported < <("$nm_tool" -D --defined-only "$module" |
  awk '$2 ~ /^[TtWw]$/ { print $3 }' | sed 's/@.*//' | sort -u)
if [[ "${abi[*]}" != "${exported[*]}" ]]; then
  echo "$module exports differ from $header" >&2
  diff <(printf '%s\n' "${abi[@]}") <(printf '%s\n' "${exported[@]}") >&2 || true
  exit 1
fi

"$cxx" -std=c++17 -Wall -Wextra -Werror -I"$crate/include" "$crate/tests/network_smoke.cc" \
  -L"$output" -lvireoflux_content_filter -Wl,-rpath,"\$ORIGIN" "$@" -o "$output/network_smoke"
if [[ "$run_smoke" == 1 ]]; then
  "$output/network_smoke"
fi
echo "Verified module $module: ${#abi[@]} exported C ABI functions"
