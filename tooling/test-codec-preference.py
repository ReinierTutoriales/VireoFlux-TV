"""Exercise the codec preference gate from patch 0006 without a Chromium checkout."""
from pathlib import Path
import re
import subprocess
import tempfile

patch = (Path(__file__).resolve().parents[1] / "engine/cobalt/patches/0006-vireoflux-native-services.patch").read_text()
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))

# The preference must not switch Starboard's MIME cache off or bypass it.
if "SetCacheEnabled(" in added:
    raise AssertionError("The codec preference must keep MimeSupportabilityCache enabled")
# A changed preference invalidates answers cached under the previous one.
if not re.search(r"g_preferred_video_codec\.exchange\(codec,[^;]*\)\s*!=\s*codec\)\s*\{\s*"
                 r"MimeSupportabilityCache::GetInstance\(\)->ClearCachedMimeSupportabilities\(\);", added):
    raise AssertionError("The JNI setter must clear the MIME cache when the preference changes")

start = added.index("int VireoFluxCodecRank(")
rank = added[start:added.index("\n}", start) + 2]
start = added.index("  const int preferred_rank =")
gate = added[start:added.index("\n  }", start) + 4]
# Cached answers drop the bitrate, so the gate must not depend on it, or on size or rate.
for name in ("bitrate", "frame_width", "frame_height", "fps"):
    if re.search(rf"\b{name}\b", gate):
        raise AssertionError(f"The gate must not depend on {name}")

source = r"""
#include <cassert>
#include <climits>
#include <initializer_list>
#include <map>
enum SbMediaVideoCodec { kSbMediaVideoCodecNone, kSbMediaVideoCodecH264, kSbMediaVideoCodecH265,
  kSbMediaVideoCodecVp9, kSbMediaVideoCodecAv1 };
struct StarboardBridge {
  static inline SbMediaVideoCodec preferred = kSbMediaVideoCodecNone;
  static SbMediaVideoCodec GetVideoCodecPreference() { return preferred; }
};
""" + rank + r"""
// Platform support below the gate: every codec is decodable up to 20 Mbps.
bool MediaIsVideoSupported(SbMediaVideoCodec video_codec, int bitrate) {
""" + gate + r"""
  return bitrate <= 20000000;
}
// Bookkeeping transcribed from MimeSupportabilityCache at Cobalt bfcce9d.
struct Entry { int max_supported = -1, min_unsupported = INT_MAX; };
std::map<SbMediaVideoCodec, Entry> cache;
bool CanPlay(SbMediaVideoCodec codec, int bitrate) {
  Entry& entry = cache[codec];
  if (bitrate <= entry.max_supported) return true;
  if (bitrate >= entry.min_unsupported) return false;
  const bool supported = MediaIsVideoSupported(codec, bitrate);
  if (supported) {
    assert(bitrate < entry.min_unsupported);
    if (bitrate > entry.max_supported) entry.max_supported = bitrate;
  } else {
    assert(bitrate > entry.max_supported);
    if (bitrate < entry.min_unsupported) entry.min_unsupported = bitrate;
  }
  return supported;
}
void SetPreference(SbMediaVideoCodec codec) {
  if (StarboardBridge::preferred != codec) cache.clear();
  StarboardBridge::preferred = codec;
}
int main() {
  const SbMediaVideoCodec all[] = {kSbMediaVideoCodecAv1, kSbMediaVideoCodecVp9,
                                   kSbMediaVideoCodecH264, kSbMediaVideoCodecH265};
  struct { SbMediaVideoCodec preferred; bool av1, vp9, avc, hevc; } table[] = {
    {kSbMediaVideoCodecNone, true, true, true, true},
    {kSbMediaVideoCodecAv1, true, true, true, true},
    {kSbMediaVideoCodecVp9, false, true, true, true},
    {kSbMediaVideoCodecH264, false, false, true, true},
  };
  for (const auto& row : table) {
    SetPreference(row.preferred);
    const bool expected[] = {row.av1, row.vp9, row.avc, row.hevc};
    // Both bitrate orders give the same answers through the cache.
    for (int pass = 0; pass < 2; ++pass) {
      for (int i = 0; i < 4; ++i) {
        const int low = 5000000, high = 15000000;
        const int first = pass ? high : low, second = pass ? low : high;
        assert(CanPlay(all[i], first) == expected[i]);
        assert(CanPlay(all[i], second) == expected[i]);
        assert(!CanPlay(all[i], 30000000));
      }
      cache.clear();
    }
    // AVC, the last codec in the order, is never hidden.
    assert(CanPlay(kSbMediaVideoCodecH264, 5000000));
  }
  // Returning to Auto drops the answers cached under the preference.
  SetPreference(kSbMediaVideoCodecH264);
  assert(!CanPlay(kSbMediaVideoCodecAv1, 5000000));
  SetPreference(kSbMediaVideoCodecNone);
  assert(CanPlay(kSbMediaVideoCodecAv1, 5000000));
}
"""

with tempfile.TemporaryDirectory() as directory:
    binary = Path(directory) / "codec"
    subprocess.run(["g++", "-std=c++17", "-Wall", "-Wextra", "-Wshadow", "-Werror", "-x", "c++", "-", "-o", binary],
                   input=source, text=True, check=True)
    subprocess.run([binary], check=True)
print("Codec preference: host checks passed")
