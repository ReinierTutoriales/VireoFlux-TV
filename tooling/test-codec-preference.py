"""Exercise the codec preference from patch 0006 without a Chromium checkout."""
from pathlib import Path
import re
import subprocess
import tempfile

patch = (Path(__file__).resolve().parents[1] / "engine/cobalt/patches/0006-vireoflux-native-services.patch").read_text()
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))

# The preference stays out of Starboard's MIME cache: no cache call of its own.
for forbidden in ("SetCacheEnabled(", "ClearCachedMimeSupportabilities(", "CacheMimeSupportability("):
    if forbidden in added:
        raise AssertionError(f"The codec preference must not touch MimeSupportabilityCache: {forbidden}")

mime_util = patch[patch.index("+++ b/starboard/shared/starboard/media/mime_util.cc"):]
mime_util = "\n".join(line[1:] for line in mime_util.split("\ndiff --git", 1)[0].splitlines()
                      if line.startswith("+") and not line.startswith("+++"))
start = mime_util.index("#if defined(__ANDROID__)")
apply_preference = mime_util[start:mime_util.index("\n", mime_util.index("#endif", start)) + 1]
start = added.index("int VireoFluxCodecRank(")
rank = added[start:added.index("\n}", start) + 2]
start = added.index("bool IsVideoCodecHiddenByPreference(SbMediaVideoCodec video_codec) {")
hidden = added[start:added.index("\n}", start) + 2]
# Cached answers drop the bitrate, and the preference must not depend on it, or on size or rate.
for name in ("bitrate", "frame_width", "frame_height", "fps"):
    if re.search(rf"\b{name}\b", rank + hidden + apply_preference):
        raise AssertionError(f"The codec preference must not depend on {name}")

source = r"""
#include <cassert>
#include <climits>
#include <functional>
#include <map>
#include <optional>
enum SbMediaVideoCodec { kSbMediaVideoCodecNone, kSbMediaVideoCodecH264, kSbMediaVideoCodecH265,
  kSbMediaVideoCodecVp9, kSbMediaVideoCodecAv1 };
enum SbMediaSupportType { kSbMediaSupportTypeNotSupported, kSbMediaSupportTypeMaybe,
  kSbMediaSupportTypeProbably };
struct StarboardBridge {
  static inline SbMediaVideoCodec preferred = kSbMediaVideoCodecNone;
  static SbMediaVideoCodec GetVideoCodecPreference() { return preferred; }
};
namespace {
""" + rank + r"""
}  // namespace
""" + hidden + r"""
struct ParsedMimeInfo {
  struct VideoCodecInfo { SbMediaVideoCodec codec; } video;
  bool has_video_info() const { return true; }
  const VideoCodecInfo& video_info() const { return video; }
};
// Bookkeeping transcribed from MimeSupportabilityCache at Cobalt bfcce9d, its DCHECKs as asserts.
struct Entry { int max_supported = -1, min_unsupported = INT_MAX; };
std::map<SbMediaVideoCodec, Entry> cache;
// Platform support below the preference: every codec is decodable up to 20 Mbps.
bool PlatformSupports(SbMediaVideoCodec, int bitrate) { return bitrate <= 20000000; }
// CanPlayMimeAndKeySystem order: cache lookup, the preference, the platform, the cache write.
// |before_write| runs between the platform answer and the cache write, as another thread could.
SbMediaSupportType CanPlay(SbMediaVideoCodec codec, int bitrate,
                           const std::function<void()>& before_write = {}) {
  std::optional<ParsedMimeInfo> mime_info = ParsedMimeInfo{{codec}};
  Entry& entry = cache[codec];
  if (bitrate >= entry.min_unsupported) return kSbMediaSupportTypeNotSupported;
""" + apply_preference + r"""
  if (bitrate <= entry.max_supported) return kSbMediaSupportTypeProbably;
  const bool supported = PlatformSupports(codec, bitrate);
  if (before_write) before_write();
  if (supported) {
    assert(bitrate < entry.min_unsupported);
    if (bitrate > entry.max_supported) entry.max_supported = bitrate;
  } else {
    assert(bitrate > entry.max_supported);
    if (bitrate < entry.min_unsupported) entry.min_unsupported = bitrate;
  }
  return supported ? kSbMediaSupportTypeProbably : kSbMediaSupportTypeNotSupported;
}
bool Playable(SbMediaVideoCodec codec, int bitrate) {
  return CanPlay(codec, bitrate) != kSbMediaSupportTypeNotSupported;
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
  // The preference changes at any moment, with no cache invalidation, between these checks.
  for (const auto& row : table) {
    StarboardBridge::preferred = row.preferred;
    const bool expected[] = {row.av1, row.vp9, row.avc, row.hevc};
    for (int pass = 0; pass < 2; ++pass) {  // both bitrate orders
      for (int i = 0; i < 4; ++i) {
        const int first = pass ? 15000000 : 5000000, second = pass ? 5000000 : 15000000;
        assert(Playable(all[i], first) == expected[i]);
        assert(Playable(all[i], second) == expected[i]);
        assert(!Playable(all[i], 30000000));  // the platform limit still holds
      }
    }
  }
  // Hidden answers are never cached: switching back restores every codec at once.
  StarboardBridge::preferred = kSbMediaVideoCodecH264;
  assert(!Playable(kSbMediaVideoCodecVp9, 10000000) && !Playable(kSbMediaVideoCodecAv1, 10000000));
  StarboardBridge::preferred = kSbMediaVideoCodecNone;
  assert(Playable(kSbMediaVideoCodecVp9, 10000000) && Playable(kSbMediaVideoCodecAv1, 10000000));
  // A query still running when the preference changes writes only platform support.
  cache.clear();
  StarboardBridge::preferred = kSbMediaVideoCodecNone;
  CanPlay(kSbMediaVideoCodecVp9, 12000000, [] { StarboardBridge::preferred = kSbMediaVideoCodecH264; });
  assert(!Playable(kSbMediaVideoCodecVp9, 12000000));
  StarboardBridge::preferred = kSbMediaVideoCodecNone;
  assert(Playable(kSbMediaVideoCodecVp9, 12000000));
  cache.clear();
  StarboardBridge::preferred = kSbMediaVideoCodecVp9;
  CanPlay(kSbMediaVideoCodecH264, 12000000, [] { StarboardBridge::preferred = kSbMediaVideoCodecNone; });
  assert(Playable(kSbMediaVideoCodecAv1, 12000000) && Playable(kSbMediaVideoCodecH264, 12000000));
}
"""

with tempfile.TemporaryDirectory() as directory:
    binary = Path(directory) / "codec"
    subprocess.run(["g++", "-std=c++17", "-Wall", "-Wextra", "-Wshadow", "-Werror", "-D__ANDROID__", "-x", "c++", "-", "-o", binary],
                   input=source, text=True, check=True)
    subprocess.run([binary], check=True)
print("Codec preference: host checks passed")
