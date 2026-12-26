"""Compile the patched Content Engine service on the host and check loading and counters.

The service source comes from patch 0001. Small stand-ins replace Chromium's //base and the Rust
filter, so this covers the service's own logic, not the filter or Mojo.
"""
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PATCH = next((ROOT / "engine/cobalt/patches").glob("0001-*.patch")).read_text()
DIRECTORY = "cobalt/browser/vireoplay_content_engine/"


def added_file(name):
    section = PATCH.split(f"diff --git a/{DIRECTORY}{name} ", 1)[1].split("\ndiff --git ", 1)[0]
    return "\n".join(line[1:] for line in section.split("\n@@", 1)[1].splitlines()[1:]) + "\n"


BASE = r"""
#pragma once
#include <atomic>
#include <cstdint>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>
#define GUARDED_BY(x)
#define FROM_HERE 0
#define BUILDFLAG(x) 0
struct NullLog { template <typename T> NullLog& operator<<(const T&) { return *this; } };
#define LOG(x) NullLog()
#define DVLOG(x) NullLog()
template <typename T> class scoped_refptr {
 public:
  scoped_refptr() = default;
  scoped_refptr(std::shared_ptr<T> p) : p_(std::move(p)) {}
  template <typename U> scoped_refptr(const scoped_refptr<U>& o) : p_(o.p_) {}
  T* operator->() const { return p_.get(); }
  explicit operator bool() const { return !!p_; }
  bool operator==(const scoped_refptr& o) const { return p_ == o.p_; }
  void reset() { p_.reset(); }
  std::shared_ptr<T> p_;
};
namespace base {
template <typename T, size_t N = std::dynamic_extent> using span = std::span<T, N>;
template <typename T> struct NoDestructor {
  alignas(T) char bytes[sizeof(T)];
  NoDestructor() { new (bytes) T(); }
  T* get() { return reinterpret_cast<T*>(bytes); }
};
using Lock = std::mutex;
struct AutoLock { explicit AutoLock(Lock& l) : g(l) {} std::lock_guard<Lock> g; };
template <typename T> struct RefCountedThreadSafe {};
template <typename T> struct RefCountedData { explicit RefCountedData(T d) : data(std::move(d)) {} T data; };
template <typename T, typename... A> scoped_refptr<T> MakeRefCounted(A&&... a) {
  return std::shared_ptr<T>(new T(std::forward<A>(a)...), [](T*) {});
}
enum class BlockingType { MAY_BLOCK };
struct ScopedBlockingCall { ScopedBlockingCall(int, BlockingType) {} };
struct MayBlock {};
enum class TaskPriority { USER_BLOCKING };
enum class TaskShutdownBehavior { SKIP_ON_SHUTDOWN };
struct Traits { Traits(MayBlock, TaskPriority, TaskShutdownBehavior) {} };
struct ThreadPool { static void PostTask(int, Traits, std::function<void()>) {} };
template <typename T> T* Unretained(T* p) { return p; }
template <typename F, typename T> std::function<void()> BindOnce(F f, T* p) { return [=] { f(p); }; }
struct FilePath { static FilePath FromUTF8Unsafe(const char*) { return {}; } };
inline NullLog& operator<<(NullLog& l, const FilePath&) { return l; }
std::optional<std::vector<uint8_t>> ReadFileToBytes(const FilePath&);
struct Value {
  struct List { void Append(std::string_view) {} };
  struct Dict {
    std::map<std::string, double> numbers;
    void Set(const char* k, double v) { numbers[k] = v; }
    void Set(const char*, const char*) {}
    void Set(const char*, List) {}
  };
};
inline std::optional<std::string> WriteJson(const Value::Dict& d) {
  std::string out;
  for (const auto& [k, v] : d.numbers) if (v) out += k + "=" + std::to_string(int(v)) + " ";
  return out;
}
enum { TRIM_WHITESPACE, SPLIT_WANT_NONEMPTY };
inline std::vector<std::string_view> SplitStringPiece(std::string_view, const char*, int, int) { return {}; }
}  // namespace base
namespace base {
inline span<const uint8_t> as_byte_span(const std::string& s) {
  return {reinterpret_cast<const uint8_t*>(s.data()), s.size()};
}
}
// The trailer holds the size, as in gzip; the first byte says whether the data is valid.
namespace compression {
inline uint32_t GetUncompressedSize(base::span<const uint8_t> in) { return in.back(); }
inline bool GzipUncompress(base::span<const uint8_t> in, std::string* out) {
  out->assign(in.back(), '\0');
  return in.front() == 0x1f;
}
}
struct GURL {
  std::string value;
  explicit GURL(std::string v) : value(std::move(v)) {}
  bool is_valid() const { return !value.empty(); }
  bool SchemeIsHTTPOrHTTPS() const { return value.starts_with("http"); }
  const std::string& spec() const { return value; }
};
"""

MAIN = r"""
#undef NDEBUG
#include <cassert>
#include <condition_variable>
#include <cstring>
#include <thread>
#include "content_filter.h"
#include "cobalt/browser/vireoplay_content_engine/content_engine_service.h"
using namespace cobalt::vireoplay;
using enum ContentEngineCounter;

std::mutex mutex;
std::condition_variable changed;
bool hold = false, reading = false, released = false, marks = true;
size_t rejected = 0;
VireoplayResponseStatus next_status = VIREOPLAY_RESPONSE_UNCHANGED;

namespace base {
// The first reader stops here, after the service saw no active snapshot.
std::optional<std::vector<uint8_t>> ReadFileToBytes(const FilePath&) {
  std::unique_lock lock(mutex);
  if (hold) {
    hold = false;
    reading = true;
    changed.notify_all();
    changed.wait(lock, [] { return released; });
  }
  return std::vector<uint8_t>{1};
}
}
extern "C" {
VireoplayContentFilter* vireoplay_content_filter_create(const uint8_t*, size_t, const uint8_t*) {
  static char handle; return reinterpret_cast<VireoplayContentFilter*>(&handle);
}
void vireoplay_content_filter_destroy(VireoplayContentFilter*) {}
uint64_t vireoplay_content_filter_generation(const VireoplayContentFilter*) { return 5; }
bool vireoplay_content_filter_replace(const VireoplayContentFilter*, uint64_t, const uint8_t*, size_t, const uint8_t*) { return true; }
bool vireoplay_rules_channel_available(void) { return true; }
bool vireoplay_rules_manifest_verify(const uint8_t*, size_t, const uint8_t*, uint64_t* g, size_t* s, uint8_t*) {
  *g = 7; *s = 1; return true;
}
bool vireoplay_content_filter_blocks(const VireoplayContentFilter*, const char* url, const char*, const char*, const char*, const char*) {
  return std::strstr(url, "ad_break");
}
bool vireoplay_content_filter_response_applies(const VireoplayContentFilter*, const char* url, const char*) {
  return std::strstr(url, "/player");
}
bool vireoplay_settings_entry_applies(const char* url) { return std::strstr(url, "get_setting"); }
size_t vireoplay_response_max_bytes(void) { return 8; }
size_t vireoplay_request_max_bytes(void) { return 64; }
size_t vireoplay_request_max_growth(void) { return 4; }
size_t vireoplay_settings_entry_max_growth(void) { return 0; }
bool vireoplay_content_filter_stream_applies(const VireoplayContentFilter*, const char*) { return false; }
bool vireoplay_content_filter_stream_rewrite(const VireoplayContentFilter*, const char* url, uint8_t*, size_t) { return std::strstr(url, "sabr=1"); }
bool vireoplay_content_filter_request_applies(const VireoplayContentFilter*, const char* url, const char*) { return marks && (std::strstr(url, "v1/player") || std::strstr(url, "v1/get_watch")); }
VireoplayResponseStatus vireoplay_content_filter_rewrite_request(const VireoplayContentFilter*, const char*, const char*, const uint8_t* body, size_t, uint8_t*, size_t, size_t* n) {
  *n = 1; return *body ? VIREOPLAY_RESPONSE_UNCHANGED : VIREOPLAY_RESPONSE_PRUNED;
}
VireoplayResponseStatus vireoplay_content_filter_prune_response(const VireoplayContentFilter*, const char*, const char*, const uint8_t*, size_t, uint8_t*, size_t, size_t* n) {
  *n = 1; return next_status;
}
void vireoplay_content_filter_request_failed(const VireoplayContentFilter*, const char* url) { rejected += !!std::strstr(url, "/player"); }
size_t vireoplay_content_filter_rejected_forms(const VireoplayContentFilter* filter) { return filter ? rejected : 0; }
VireoplayResponseStatus vireoplay_settings_entry_insert(const char*, const char*, const uint8_t*, size_t, uint8_t*, size_t, size_t*) {
  return VIREOPLAY_RESPONSE_UNCHANGED;
}
VireoplayCosmeticStatus vireoplay_content_filter_cosmetic_selectors(const VireoplayContentFilter*, const char*, char*, size_t, size_t*) {
  return VIREOPLAY_COSMETIC_EMPTY;
}
size_t vireoplay_prefer_formats(uint8_t*, size_t, uint8_t, uint8_t, bool (*)(const char*)) { return 0; }
}

// Runs `late` until it has seen no snapshot, lets another thread finish the load, then resumes it.
template <typename F> auto RacingLoad(F late) {
  auto* service = ContentEngineService::GetInstance();
  service->ResetForTesting();
  hold = true; reading = released = false;
  decltype(late()) result{};
  std::thread thread([&] { result = late(); });
  { std::unique_lock lock(mutex); changed.wait(lock, [] { return reading; }); }
  assert(service->EnsureBundledRulesLoaded());
  { std::lock_guard lock(mutex); released = true; }
  changed.notify_all();
  thread.join();
  return result;
}

int main() {
  auto* service = ContentEngineService::GetInstance();
  const std::vector<uint8_t> one(1), signature(64);
  assert(RacingLoad([&] { return service->EnsureBundledRulesLoaded(); }));
  assert(service->ActiveGeneration() == 5);
  // Stored rules restored while startup loads the packaged ones.
  assert(RacingLoad([&] { return service->ApplySignedRules(one, signature, one); }) == 7);
  assert(service->ActiveGeneration() == 7);

  service->ResetForTesting();
  assert(service->GetCountersJson().empty());
  const std::string api = "https://www.youtube.com/youtubei/v1/";
  const GURL player(api + "player");
  service->ShouldBlock(player, "", "", "");
  service->RecordSkippedResponse(player, kSkippedStatus);  // No snapshot names it yet.
  assert(service->EnsureBundledRulesLoaded());
  service->ShouldBlock(player, "", "", "");
  service->ShouldBlock(GURL(api + "player/ad_break"), "", "", "");
  service->MarkPlayerRequest(player, one);
  next_status = VIREOPLAY_RESPONSE_PRUNED;
  service->PruneResponse(player.spec(), "ab");
  service->PruneResponse(api + "next", "ab");
  next_status = VIREOPLAY_RESPONSE_UNCHANGED;
  service->PruneResponse(player.spec(), "ab");
  service->PruneResponse(api + "account/get_setting", "ab");  // Held for the menu entry.
  next_status = VIREOPLAY_RESPONSE_KEPT_BY_OPTION;
  service->PruneResponse(player.spec(), "ab");
  next_status = VIREOPLAY_RESPONSE_UNREADABLE;
  service->PruneResponse(player.spec(), "ab");
  service->RecordSkippedResponse(player, kSkippedStatus);
  service->RecordSkippedResponse(player, kSkippedType);
  service->RecordSkippedResponse(player, kSkippedSize);
  service->RecordSkippedResponse(GURL(api + "browse"), kSkippedType);
  service->RecordSkippedResponse(GURL("https://a.googlevideo.com/videoplayback?u=/player"), kSkippedType);
  const std::string expected =
      "keptByOption=1 playerResponsesCleaned=1 requestFormsRejected=1 requestsBeforeRules=1 requestsBlocked=1 "
      "requestsExamined=2 requestsMarked=1 responsesCleaned=2 responsesUnmatched=1 "
      "skippedSize=1 skippedStatus=1 skippedType=1 skippedUnreadable=1 ";
  assert(service->GetCountersJson() == expected);
  // Paths the rules do not reach.
  const std::vector<uint8_t> unreadable(1, 1), large(65);
  const GURL watch(api + "get_watch?key=a");
  auto send = [&] {
    service->ShouldBlock(GURL("https://a.googlevideo.com/initplayback?source=youtube"), "", "", "");
    service->ShouldBlock(GURL("https://a.googlevideo.com/initplayback/source/youtube"), "", "", "");
    for (const char* other : {"https://a.googlevideo.com/videoplayback?u=/initplayback",
                              "https://example.com/.googlevideo.com/initplayback",
                              "https://a.googlevideo.com/initplaybacks"}) {
      service->ShouldBlock(GURL(other), "", "", "");
    }
    assert(!service->MarkPlayerRequest(player, unreadable));
    assert(!service->MarkPlayerRequest(player, large));
    service->RecordUnmarkedRequest(player, kUnmarkedForm);
    assert(!service->MarkPlayerRequest(watch, unreadable));
    assert(!service->MarkPlayerRequest(GURL(api + "next"), one));
    service->RecordUnmarkedRequest(GURL(api + "next"), kUnmarkedForm);
  };
  // A compressed body is marked and comes back uncompressed; a broken or oversized one is left.
  std::vector<uint8_t> gzip(18, 0x1f);
  gzip.back() = 60;
  const auto marked = service->MarkPlayerRequest(player, gzip, true);
  assert(marked && marked->size() == 1);
  assert(!service->MarkPlayerRequest(player, gzip));
  gzip.back() = 65;
  assert(!service->MarkPlayerRequest(player, gzip, true));
  gzip.back() = 60;
  gzip.front() = 0;
  assert(!service->MarkPlayerRequest(player, gzip, true));
  assert(!service->MarkPlayerRequest(player, one, true));
  service->ResetForTesting();
  assert(service->EnsureBundledRulesLoaded());

  const std::string before = service->GetCountersJson();
  send();
  service->PruneResponse("https://a.googlevideo.com/videoplayback?sabr=1", "ab");
  service->RecordStreamWithoutLength();
  const std::string reached = service->GetCountersJson();
  for (const char* total : {"streamStartsAllowed=2 ", "unmarkedContent=2 ", "unmarkedForm=2 ",
                            "streamWaitsCapped=1 ", "streamsWithoutLength=1 "}) {
    assert(reached.find(total) != std::string::npos);
    assert(before.find(total) == std::string::npos);
  }
  // Rules without the mark leave nothing unmarked.
  marks = false;
  send();
  assert(service->GetCountersJson().find("unmarkedContent=2 ") != std::string::npos);
  assert(service->GetCountersJson().find("unmarkedForm=2 ") != std::string::npos);
  marks = true;
  // With FluxShield off nothing is counted.
  service->SetEnabled(false);
  const std::string off = service->GetCountersJson();
  send();
  service->ShouldBlock(player, "", "", "");
  service->PruneResponse(player.spec(), "ab");
  service->RecordSkippedResponse(player, kSkippedType);
  assert(service->GetCountersJson() == off);
}
"""

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    files = {name: added_file(name) for name in ("content_engine_service.h", "content_engine_service.cc")}
    files["default_rules_digest.h"] = (
        "#pragma once\n#include <cstdint>\nconstexpr char kStagedDefaultRulesPath[] = \"rules\";\n"
        "constexpr uint8_t kDefaultRulesSha256[32] = {};\n")
    (root / "base_stub.h").write_text(BASE)
    for name, text in files.items():
        path = root / DIRECTORY / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        for line in text.splitlines():
            if line.startswith(('#include "base/', '#include "build/', '#include "third_party/', '#include "url/')):
                header = root / line.split('"')[1]
                header.parent.mkdir(parents=True, exist_ok=True)
                header.write_text('#include "base_stub.h"\n')
    (root / "main.cc").write_text(MAIN)
    binary = root / "service"
    subprocess.run(["c++", "-std=c++20", "-Wall", "-Wextra", "-Wshadow", "-Werror", "-pthread",
                    "-I", root, "-I", ROOT / "engine/content-filter/include",
                    root / DIRECTORY / "content_engine_service.cc", root / "main.cc", "-o", binary], check=True)
    subprocess.run([binary], check=True, timeout=30)
print("Content Engine loading and counters passed")
