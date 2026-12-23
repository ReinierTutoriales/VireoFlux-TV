"""Compile the Android routing and Starboard probe from the actual patch."""
from pathlib import Path
import re
import subprocess
import tempfile

patches = Path(__file__).resolve().parents[1] / "engine/cobalt/patches"
patch = next(patches.glob("0001-*.patch")).read_text()
services = next(patches.glob("0006-*.patch")).read_text()
assert "diff --git a/starboard/" not in services
assert "syncVideoCodecPreference(this, null)" in services
assert "CobaltContentBrowserClient.setVideoCodecPreference(" in services
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+"))

# GN checks literal includes even under a preprocessor guard. Keep the
# Starboard header out of the host source set used by the Mojo tests.
android_file = "content_engine_service_android.cc"
owners = [section.split()[0] for section in patch.split("diff --git ")
          if '+#include "starboard/media.h"' in section]
assert owners == ["a/cobalt/browser/vireoplay_content_engine/" + android_file], "Starboard probe must be Android-only"
target = added.split('source_set("vireoplay_content_engine") {', 1)[1].split("\n}", 1)[0]
android = target.split("if (is_android) {", 1)[1].split("}", 1)[0]
assert f'sources += [ "{android_file}" ]' in android
assert 'deps += [ "//starboard:starboard_group" ]' in android
assert target.count(android_file) == 1


def function(signature):
    start = added.index(signature)
    return added[start:added.index("\n}", start) + 2]

rust = (patches.parents[1] / "content-filter/src/codec.rs").read_text()
budget = re.search(r"const MAX_PLAYER_BYTES: usize = (\d+) \* 1024;", rust)
assert budget and f"kCodecMaxBytes = {budget[1]} * 1024;" in added

source = r"""
#include <atomic>
#include <cassert>
#include <cstdint>
#include <string>
#include <string_view>
enum Support { No, Maybe, kSbMediaSupportTypeProbably };
Support result = No;
Support SbMediaCanPlayMimeAndKeySystem(const char* mime, const char* key) {
  assert(std::string_view(mime) == "probe" && !*key);
  return result;
}
struct GURL {
  std::string value;
  bool is_valid() const { return !value.empty(); }
  const std::string& spec() const { return value; }
};
template<typename T> using scoped_refptr = T*;
struct RefCountedFilterHandle { void* get() { return nullptr; } };
namespace base {
template<typename T> struct RefCountedData { T data; };
struct AutoLock { explicit AutoLock(int) {} };
}
bool rule = false;
size_t vireoplay_response_max_bytes() { return 8u * 1024 * 1024; }
bool vireoplay_content_filter_response_applies(void*, const char*, const char*) {
  return rule;
}
struct ContentEngineService {
  RefCountedFilterHandle filter;
  RefCountedFilterHandle* active_handle_ = &filter;
  const base::RefCountedData<std::string>* response_options_ = nullptr;
  int lock_ = 0;
  std::atomic<bool> enabled_{false};
  bool IsSettingsEntryRequest(const GURL& url) const { return url.spec() == "settings"; }
  size_t JsonBufferLimit(const GURL&) const;
  bool PruneRulesApply(const GURL&) const;
  std::atomic<uint8_t> video_codec_{0}, audio_preference_{0};
  void SetAudioPreference(const std::string&);
  void SetVideoCodecPreference(const std::string&);
  static bool SupportsClearFormat(const char*);
};
""" + "\n".join(function(s) for s in (
    "bool IsPlayerResponse(", "bool IsTvApiUrl(", "bool ContentEngineService::PruneRulesApply(", "bool ContentEngineService::SupportsClearFormat(const char* mime) {\n  return SbMedia",
    "void ContentEngineService::SetVideoCodecPreference(",
    "void ContentEngineService::SetAudioPreference(",
    "size_t ContentEngineService::JsonBufferLimit(")) + r"""
int main() {
  const std::string endpoint = "https://www.youtube.com/youtubei/v1/player";
  assert(IsPlayerResponse(endpoint) && IsPlayerResponse(endpoint + "?prettyPrint=false"));
  assert(!IsPlayerResponse(endpoint + "/ad_break") && !IsPlayerResponse(endpoint + "s"));
  assert(!IsPlayerResponse("https://other.invalid/youtubei/v1/player"));
  ContentEngineService service;
  for (auto pref : {"avc", "auto", "vp9", "av1", "unknown"}) {
    service.SetVideoCodecPreference(pref);
    const std::string_view name(pref);
    assert(service.video_codec_ == (name == "avc" ? 2 : name == "vp9" ? 1 : 0));
  }
  assert(!service.JsonBufferLimit({endpoint}));
  service.SetAudioPreference("5.1");
  assert(service.audio_preference_ == 6 && service.JsonBufferLimit({endpoint}) == 512u * 1024);
  service.SetAudioPreference("stereo");
  assert(service.audio_preference_ == 2);
  service.SetAudioPreference("stereo:opus:highest");
  assert(service.audio_preference_ == (2 | 8 | 64));
  service.SetAudioPreference("auto:aac:lowest");
  assert(service.audio_preference_ == (16 | 128));
  service.SetAudioPreference("5.1:eac3:auto");
  assert(service.audio_preference_ == (6 | 32));
  service.SetAudioPreference("7.1");
  assert(!service.JsonBufferLimit({endpoint}));
  service.SetVideoCodecPreference("avc");
  assert(service.JsonBufferLimit({endpoint}) == 512u * 1024);
  assert(!service.JsonBufferLimit({endpoint + "/ad_break"}));
  assert(service.JsonBufferLimit({"settings"}) == vireoplay_response_max_bytes());
  service.enabled_ = true;
  assert(service.JsonBufferLimit({endpoint}) == 512u * 1024);
  rule = true;
  assert(service.JsonBufferLimit({endpoint}) == vireoplay_response_max_bytes());
  service.SetVideoCodecPreference("auto");
  assert(service.JsonBufferLimit({endpoint}) == vireoplay_response_max_bytes());
  service.enabled_ = false;
  assert(!service.JsonBufferLimit({endpoint}));
  for (auto answer : {No, Maybe, kSbMediaSupportTypeProbably}) {
    result = answer;
    assert(ContentEngineService::SupportsClearFormat("probe") == (answer == kSbMediaSupportTypeProbably));
  }
}
"""
with tempfile.TemporaryDirectory() as directory:
    binary = Path(directory) / "codec"
    subprocess.run(["c++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow", "-Werror",
                    "-x", "c++", "-", "-o", binary], input=source, text=True, check=True)
    subprocess.run([binary], check=True)
print("Codec routing and support probe passed")
