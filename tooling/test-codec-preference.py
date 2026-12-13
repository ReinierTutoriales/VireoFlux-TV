"""Exercise the Android codec hint from patch 0006 without a Chromium checkout."""
from pathlib import Path
import subprocess
import tempfile

patch = (Path(__file__).resolve().parents[1] / "engine/cobalt/patches/0006-vireoflux-native-services.patch").read_text()
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
# Only the platform's actual support result may reach the shared MIME cache.
for forbidden in ("SetCacheEnabled(", "ClearCachedMimeSupportabilities(", "CacheMimeSupportability("):
    if forbidden in added:
        raise AssertionError(f"Codec preference must not change native support: {forbidden}")

start = added.index("SbMediaSupportType MediaVideoSupportHint(")
policy = added[start:added.index("\n}", start) + 2]
if added.count("supported_result()") != 2:
    raise AssertionError("Apply the hint to both fresh and cached support")
start = added.index("  const auto supported_result =")
hint = added[start:added.index("\n  };", start) + 5]
fixture = r"""
#include <cassert>
#include <initializer_list>
enum SbMediaVideoCodec { kSbMediaVideoCodecNone, kSbMediaVideoCodecAv1,
  kSbMediaVideoCodecVp9, kSbMediaVideoCodecH264, other };
enum SbMediaSupportType { kSbMediaSupportTypeNotSupported, kSbMediaSupportTypeMaybe,
  kSbMediaSupportTypeProbably };
struct Size { int w, h; Size(int x,int y):w(x),h(y){} };
struct ParsedMimeInfo {
  SbMediaVideoCodec codec = kSbMediaVideoCodecVp9;
  int frame_width=3840, frame_height=2160, fps=60, bitrate=10000000;
  int bit_depth=8, primary_id=0, transfer_id=0, matrix_id=0;
  bool tunnel=false, audio=false, video=true;
  bool has_video_info() const { return video; }
  bool has_audio_info() const { return audio; }
  const auto& video_info() const { return *this; }
  const auto& mime_type() const { return *this; }
  bool GetParamBoolValue(const char*,bool) const { return tunnel; }
};
struct StarboardBridge {
  static inline SbMediaVideoCodec preferred=kSbMediaVideoCodecNone;
  static auto GetVideoCodecPreference(){return preferred;}
};
auto SupportedVideoCodecToMimeType(SbMediaVideoCodec codec){return codec;}
bool Is8BitSDRVideo(int depth,int,int,int){return depth==8;}
struct MediaCapabilitiesCache {
  static MediaCapabilitiesCache* GetInstance(){static MediaCapabilitiesCache c;return &c;}
  int calls=0, max_height=2160;
  bool HasHardwareVideoDecoderFor(SbMediaVideoCodec codec,bool secure,bool hdr,
                                  bool tunnel,Size size,int bitrate,int fps){
    ++calls;
    return codec==kSbMediaVideoCodecAv1 && !secure && !hdr && !tunnel &&
           size.h<=max_height && size.w<=3840 && bitrate<=20000000 && fps<=60;
  }
};
"""
policy += """
SbMediaSupportType supported(const ParsedMimeInfo* mime_info, const char* key_system="") {
""" + hint + """
  return supported_result();
}
"""
cases = r"""
int main(){
  ParsedMimeInfo vp9;
  auto& pref=StarboardBridge::preferred;
  auto& hardware=*MediaCapabilitiesCache::GetInstance();
  const auto normal=kSbMediaSupportTypeProbably;
  const auto fallback=kSbMediaSupportTypeMaybe;
  assert(supported(&vp9)==normal && hardware.calls==0);
  pref=kSbMediaVideoCodecAv1;
  assert(supported(&vp9,"drm")==normal);
  vp9.audio=true;
  assert(supported(&vp9)==normal);
  vp9.video=false;
  assert(supported(&vp9)==normal && hardware.calls==0);
  vp9.video=true;
  vp9.audio=false;
  // The only representation can be VP9. Both hints keep it playable in MSE.
  for(int rate : {10000000,30000000,30000000,10000000}){
    vp9.bitrate=rate;
    assert(supported(&vp9)==(rate>20000000 ? normal : fallback));
  }
  auto old=supported(&vp9);
  pref=kSbMediaVideoCodecNone;
  assert(old==fallback && supported(&vp9)==normal);
  pref=kSbMediaVideoCodecAv1;
  vp9.codec=kSbMediaVideoCodecAv1;
  assert(supported(&vp9)==normal);
  vp9.codec=other;
  assert(supported(&vp9)==normal);
  vp9.codec=kSbMediaVideoCodecH264;
  assert(supported(&vp9)==fallback);
  vp9.bitrate=0;
  assert(supported(&vp9)==normal);
  vp9.bitrate=10000000;
  vp9.tunnel=true;
  assert(supported(&vp9)==normal);
  vp9.tunnel=false;
  vp9.bit_depth=10;
  assert(supported(&vp9)==normal);
  vp9.bit_depth=8;
  hardware.max_height=1080;
  assert(supported(&vp9)==normal);
}
"""
with tempfile.TemporaryDirectory() as directory:
    binary = Path(directory) / "codec"
    subprocess.run(["g++", "-std=c++17", "-Wall", "-Wextra", "-Wshadow", "-Werror",
                    "-D__ANDROID__", "-x", "c++", "-", "-o", binary],
                   input=fixture + policy + cases, text=True, check=True)
    subprocess.run([binary], check=True)
print("Codec preference: host checks passed")
