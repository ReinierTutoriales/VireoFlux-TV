#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
crate="$root/engine/content-filter"
ndk="${1:-${ANDROID_NDK_HOME:-}}"

if [[ -z "$ndk" || ! -f "$ndk/source.properties" ]]; then
  echo "Usage: $0 /path/to/android-ndk-r28" >&2
  exit 2
fi
ndk="$(cd "$ndk" && pwd)"
if ! grep -Eq '^Pkg\.Revision[[:space:]]*=[[:space:]]*28\.0\.13004108[[:space:]]*$' "$ndk/source.properties"; then
  echo "Expected Android NDK r28 (28.0.13004108) for the pinned Cobalt build." >&2
  exit 2
fi

target=aarch64-linux-android
api=24
toolchain="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin"
compiler="$toolchain/$target$api-clang++"
if [[ ! -x "$compiler" ]]; then
  echo "The NDK ARM64 compiler is unavailable at $compiler." >&2
  exit 2
fi

cd "$crate"
cargo build --locked --release --target "$target" --target-dir "$crate/target"
output="$crate/target/$target/release"
"$compiler" -std=c++17 -Wall -Wextra -Werror -static-libstdc++ \
  -Iinclude tests/network_smoke.cc "$output/libvireoflux_content_filter.a" \
  -Wl,--no-undefined -ldl -lm -o "$output/network_smoke"
echo "Linked Android ARM64 API $api smoke executable: $output/network_smoke"
