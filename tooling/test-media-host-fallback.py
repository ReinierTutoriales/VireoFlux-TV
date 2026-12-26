"""Run the second-host logic of the content engine, taken from the patches, on a simulated clock.

The Chromium types are small stand-ins: messages are delivered in order from a queue and a closed
pipe reports to its other end. What runs is the product's own loader and host selection.
"""
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PATCHES = ROOT / "engine/cobalt/patches"
DIRECTORY = "cobalt/browser/vireoplay_content_engine"
FILES = ("filtering_url_loader_factory.h", "filtering_url_loader_factory.cc",
         "media_host_fallback.h", "media_host_fallback.cc")

STUBS = r"""
#pragma once
#include <algorithm>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <ranges>
#include <span>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <utility>
#include <vector>

// The queue every message goes through, and the clock.
using Task = std::move_only_function<void()>;
inline std::deque<Task> queue;
inline int64_t now_ms = 1000;
inline std::multimap<int64_t, std::pair<int, Task>> timers;
inline int next_timer = 0;
inline void Flush() {
  while (!queue.empty()) { Task t = std::move(queue.front()); queue.pop_front(); t(); }
}
inline void Advance(int64_t ms) {
  const int64_t end = now_ms + ms;
  Flush();
  while (!timers.empty() && timers.begin()->first <= end) {
    auto node = timers.extract(timers.begin());
    now_ms = node.key();
    node.mapped().second();
    Flush();
  }
  now_ms = end;
}

struct Location {};
#define FROM_HERE Location()
#define MOJO_RESULT_OK 0
#define MOJO_RESULT_CANCELLED 1
#define MOJO_RESULT_SHOULD_WAIT 2
#define MOJO_RESULT_FAILED_PRECONDITION 3
#define MOJO_HANDLE_SIGNAL_READABLE 1
#define MOJO_HANDLE_SIGNAL_PEER_CLOSED 2
#define MOJO_WATCH_CONDITION_SATISFIED 1
#define MOJO_READ_DATA_FLAG_NONE 0
using MojoResult = int;

namespace base {
template <typename T, size_t N = std::dynamic_extent> using span = std::span<T, N>;
template <typename T> struct NoDestructor {
  T* value = new T();
  T& operator*() { return *value; }
};
struct Lock {};
struct AutoLock { explicit AutoLock(Lock&) {} };
struct TimeDelta { int64_t ms; };
constexpr TimeDelta Seconds(int64_t s) { return {s * 1000}; }
constexpr TimeDelta Minutes(int64_t m) { return {m * 60000}; }
struct TimeTicks {
  int64_t ms = 0;
  static TimeTicks Now() { return {now_ms}; }
  bool operator>(const TimeTicks& o) const { return ms > o.ms; }
  TimeTicks operator+(TimeDelta d) const { return {ms + d.ms}; }
};
template <typename S> struct OnceCallback;
template <typename... A> struct OnceCallback<void(A...)> : std::move_only_function<void(A...)> {
  using std::move_only_function<void(A...)>::move_only_function;
  void Run(A... args) && { auto run = std::move(*this); run(std::forward<A>(args)...); }
};
inline bool StringToInt(const std::string& text, int* out) { *out = std::atoi(text.c_str()); return !text.empty(); }
using OnceClosure = OnceCallback<void()>;
template <typename S> using RepeatingCallback = std::function<S>;

template <typename T> struct WeakPtr {
  std::weak_ptr<T*> cell;
};
template <typename T> struct WeakPtrFactory {
  explicit WeakPtrFactory(T* p) : cell(std::make_shared<T*>(p)) {}
  WeakPtr<T> GetWeakPtr() { return {cell}; }
  std::shared_ptr<T*> cell;
};
template <typename T> T* Unretained(T* p) { return p; }

template <typename F, typename T, typename... R> void Call(F f, T* p, R&&... rest) {
  std::invoke(f, p, std::forward<R>(rest)...);
}
template <typename F, typename T, typename... R> void Call(F f, WeakPtr<T>& p, R&&... rest) {
  if (auto cell = p.cell.lock()) std::invoke(f, *cell, std::forward<R>(rest)...);
}
template <typename F, typename... B> auto BindOnce(F f, B&&... bound) {
  return [f, args = std::make_tuple(std::decay_t<B>(std::forward<B>(bound))...)](auto&&... rest) mutable {
    return std::apply([&](auto&... b) {
      if constexpr (std::is_member_function_pointer_v<F>) Call(f, b..., std::forward<decltype(rest)>(rest)...);
      else return f(std::move(b)..., std::forward<decltype(rest)>(rest)...);
    }, args);
  };
}
template <typename F, typename... B> auto BindRepeating(F f, B... bound) {
  return [f, args = std::make_tuple(bound...)](auto&&... rest) mutable {
    std::apply([&](auto&... b) { Call(f, b..., std::forward<decltype(rest)>(rest)...); }, args);
  };
}

struct OneShotTimer {
  int id = -1;
  void Start(Location, TimeDelta d, OnceClosure task) {
    Stop();
    id = next_timer++;
    timers.emplace(now_ms + d.ms, std::make_pair(id, std::move(task)));
  }
  void Stop() {
    std::erase_if(timers, [this](const auto& t) { return t.second.first == id; });
    id = -1;
  }
  ~OneShotTimer() { Stop(); }
};
struct MayBlock {};
enum class TaskPriority { USER_BLOCKING };
enum class TaskShutdownBehavior { SKIP_ON_SHUTDOWN };
struct Traits { Traits(TaskPriority, TaskShutdownBehavior) {} Traits(MayBlock, TaskPriority, TaskShutdownBehavior) {} };
struct SequencedTaskRunner {
  void PostTask(Location, OnceClosure t) { queue.push_back(std::move(t)); }
};
struct ThreadPool {
  static std::shared_ptr<SequencedTaskRunner> CreateSequencedTaskRunner(Traits) {
    return std::make_shared<SequencedTaskRunner>();
  }
  template <typename A, typename B> static void PostTaskAndReplyWithResult(Location, Traits, A a, B b) {
    queue.push_back([a = std::move(a), b = std::move(b)]() mutable { b(a()); });
  }
};
}  // namespace base
template <typename T> using scoped_refptr = std::shared_ptr<T>;
template <typename T> using raw_ptr = T*;

namespace url {
constexpr char kHttpsScheme[] = "https";
}
struct GURL {
  std::string scheme, host, path, query, port;
  GURL() = default;
  explicit GURL(std::string_view u) {
    const size_t s = u.find("://");
    if (s == u.npos) return;
    scheme = u.substr(0, s);
    u.remove_prefix(s + 3);
    const size_t p = u.find('/');
    host = u.substr(0, p);
    if (const size_t c = host.find(':'); c != host.npos) { port = host.substr(c); host.resize(c); }
    u = p == u.npos ? "" : u.substr(p);
    const size_t q = u.find('?');
    path = u.substr(0, q);
    if (q != u.npos) query = u.substr(q + 1);
  }
  struct Replacements {
    std::optional<std::string> host;
    void SetHostStr(std::string_view h) { host = h; }
  };
  GURL ReplaceComponents(const Replacements& r) const { GURL g = *this; if (r.host) g.host = *r.host; return g; }
  bool is_valid() const { return !host.empty(); }
  bool SchemeIs(std::string_view s) const { return scheme == s; }
  bool SchemeIsHTTPOrHTTPS() const { return scheme == "https" || scheme == "http"; }
  int EffectiveIntPort() const { return 443; }
  std::string_view host_piece() const { return host; }
  std::string_view path_piece() const { return path; }
  std::string spec() const { return scheme + "://" + host + port + path + (query.empty() ? "" : "?" + query); }
};
namespace url {
struct Origin {
  GURL url;
  bool opaque() const { return false; }
  GURL GetURL() const { return url; }
};
}
namespace net {
enum Error { OK = 0, ERR_FAILED = -2, ERR_ABORTED = -3, ERR_TIMED_OUT = -7, ERR_INSUFFICIENT_RESOURCES = -12,
  ERR_BLOCKED_BY_CLIENT = -20, ERR_CONNECTION_CLOSED = -100, ERR_CONNECTION_RESET = -101,
  ERR_CONNECTION_REFUSED = -102, ERR_CONNECTION_FAILED = -104, ERR_NAME_NOT_RESOLVED = -105,
  ERR_INTERNET_DISCONNECTED = -106, ERR_ADDRESS_UNREACHABLE = -109, ERR_CONNECTION_TIMED_OUT = -118,
  ERR_EMPTY_RESPONSE = -324 };
inline bool GetValueForKeyInQuery(const GURL& u, std::string_view key, std::string* out) {
  std::string_view q = u.query;
  while (!q.empty()) {
    const size_t amp = q.find('&');
    std::string_view pair = q.substr(0, amp);
    q = amp == q.npos ? "" : q.substr(amp + 1);
    const size_t eq = pair.find('=');
    if (pair.substr(0, eq) != key) continue;
    *out = eq == pair.npos ? "" : pair.substr(eq + 1);
    for (size_t p; (p = out->find("%2C")) != out->npos;) out->replace(p, 3, ",");
    return true;
  }
  return false;
}
inline GURL AppendQueryParameter(const GURL& u, std::string_view k, std::string_view v) {
  GURL g = u;
  g.query += (g.query.empty() ? "" : "&") + std::string(k) + "=" + std::string(v);
  return g;
}
struct HttpRequestHeaders {
  static constexpr char kPostMethod[] = "POST";
  static constexpr char kContentLength[] = "Content-Length";
  std::optional<std::string> GetHeader(std::string_view) const { return std::nullopt; }
  void RemoveHeader(std::string_view) {}
};
struct HttpResponseHeaders { int response_code() const { return 200; } };
struct RedirectInfo { std::string new_method; GURL new_url; };
enum RequestPriority { MEDIUM };
struct MutableNetworkTrafficAnnotationTag {};
}  // namespace net

namespace mojo_base { struct BigBuffer {}; }
namespace mojo {
struct HandleSignalsState {};
struct Pipe {
  void* impl = nullptr;
  bool closed = false;
  std::move_only_function<void()> remote_gone, receiver_gone;
};
template <typename T> struct Proxy;
// One end of a pipe; the other end hears about it once.
struct End {
  std::shared_ptr<Pipe> pipe;
  bool is_remote = false;
  End() = default;
  End(std::shared_ptr<Pipe> p, bool r) : pipe(std::move(p)), is_remote(r) {}
  End(End&& o) noexcept : pipe(std::move(o.pipe)), is_remote(o.is_remote) {}
  End& operator=(End&& o) noexcept { Close(); pipe = std::move(o.pipe); is_remote = o.is_remote; return *this; }
  ~End() { Close(); }
  void Close() {
    if (!pipe) return;
    auto p = std::move(pipe);
    pipe.reset();
    if (!is_remote) p->impl = nullptr;
    (is_remote ? p->remote_gone : p->receiver_gone) = nullptr;
    if (p->closed) return;
    p->closed = true;
    queue.push_back([p, remote = is_remote] {
      auto heard = std::move(remote ? p->receiver_gone : p->remote_gone);
      if (heard) heard();
    });
  }
};
template <typename T> struct PendingRemote { End end; bool is_valid() const { return !!end.pipe; } };
template <typename T> struct PendingReceiver { End end; bool is_valid() const { return !!end.pipe; } };
template <typename T> struct Remote {
  End end;
  Proxy<T> proxy;
  Remote() = default;
  explicit Remote(PendingRemote<T> p) : end(std::move(p.end)) { proxy.pipe = end.pipe; }
  Remote(Remote&& o) noexcept : end(std::move(o.end)) { proxy.pipe = std::move(o.proxy.pipe); }
  Remote& operator=(Remote&& o) noexcept { end = std::move(o.end); proxy.pipe = std::move(o.proxy.pipe); return *this; }
  bool is_bound() const { return !!end.pipe; }
  void reset() { end.Close(); proxy.pipe.reset(); }
  template <typename F> void set_disconnect_handler(F f) { end.pipe->remote_gone = std::move(f); }
  PendingReceiver<T> BindNewPipeAndPassReceiver() {
    auto p = std::make_shared<Pipe>();
    end = End(p, true);
    proxy.pipe = p;
    return {End(p, false)};
  }
  T* get() { return &proxy; }
  T* operator->() { return &proxy; }
};
template <typename T> struct Receiver {
  T* impl;
  End end;
  explicit Receiver(T* i) : impl(i) {}
  void Bind(PendingReceiver<T> p) { end = std::move(p.end); end.pipe->impl = impl; }
  PendingRemote<T> BindNewPipeAndPassRemote() {
    auto p = std::make_shared<Pipe>();
    p->impl = impl;
    end = End(p, false);
    return {End(p, true)};
  }
  template <typename F> void set_disconnect_handler(F f) { end.pipe->receiver_gone = std::move(f); }
  void reset() { end.Close(); }
};
template <typename T> struct ReceiverSet {
  std::deque<Receiver<T>> all;
  size_t open = 0;
  std::function<void()> gone;
  void Add(T* impl, PendingReceiver<T> p) {
    all.emplace_back(impl).Bind(std::move(p));
    ++open;
    all.back().set_disconnect_handler([this] { --open; if (gone) { auto g = gone; g(); } });
  }
  template <typename F> void set_disconnect_handler(F f) { gone = f; }
  bool empty() const { return open == 0; }
};
struct Consumer {
  bool valid = false;
  bool is_valid() const { return valid; }
  int get() const { return 0; }
  void reset() { valid = false; }
  int BeginReadData(int, base::span<const uint8_t>&) { return MOJO_RESULT_SHOULD_WAIT; }
  void EndReadData(size_t) {}
  Consumer* operator->() { return this; }
};
using ScopedDataPipeConsumerHandle = Consumer;
struct ScopedDataPipeProducerHandle {};
inline int CreateDataPipe(uint32_t, ScopedDataPipeProducerHandle&, Consumer&) { return MOJO_RESULT_OK; }
struct StringDataSource {
  enum class AsyncWritingMode { STRING_STAYS_VALID_UNTIL_COMPLETION };
  StringDataSource(base::span<const char>, AsyncWritingMode) {}
};
struct DataPipeProducer {
  explicit DataPipeProducer(ScopedDataPipeProducerHandle) {}
  template <typename F> void Write(std::unique_ptr<StringDataSource>, F) {}
};
struct SimpleWatcher {
  enum class ArmingPolicy { MANUAL };
  SimpleWatcher(Location, ArmingPolicy) {}
  template <typename F> int Watch(int, int, int, F) { return MOJO_RESULT_OK; }
  void ArmOrNotify() {}
  void Cancel() {}
};
}  // namespace mojo

namespace network {
struct DataElementBytes { base::span<const uint8_t> bytes() const { return {}; } };
struct DataElement {
  enum class Tag { kBytes, kDataPipe };
  Tag tag;
  Tag type() const { return tag; }
  template <typename T> T As() const { return {}; }
};
struct ResourceRequestBody {
  std::vector<DataElement> list;
  const std::vector<DataElement>* elements() const { return &list; }
  static std::shared_ptr<ResourceRequestBody> CreateFromBytes(std::vector<uint8_t>&&) { return nullptr; }
  void set_identifier(int64_t) {}
  int64_t identifier() const { return 0; }
  void set_contains_sensitive_info(bool) {}
  bool contains_sensitive_info() const { return false; }
};
struct URLLoaderCompletionStatus {
  int error_code = 0;
  int64_t decoded_body_length = 0;
  URLLoaderCompletionStatus() = default;
  explicit URLLoaderCompletionStatus(int e) : error_code(e) {}
};
namespace mojom {
enum class RequestDestination { kEmpty, kDocument, kIframe, kFrame, kFencedframe, kEmbed, kObject, kScript,
  kAudioWorklet, kPaintWorklet, kSharedStorageWorklet, kServiceWorker, kSharedWorker, kWorker, kJson, kStyle,
  kXslt, kImage, kFont, kAudio, kVideo, kTrack, kReport, kSpeculationRules };
struct URLResponseHead {
  std::shared_ptr<net::HttpResponseHeaders> headers;
  std::string mime_type = "video/mp4";
  int64_t content_length = -1;
};
using URLResponseHeadPtr = std::unique_ptr<URLResponseHead>;
struct EarlyHints {};
using EarlyHintsPtr = std::unique_ptr<EarlyHints>;
struct URLLoader {
  virtual ~URLLoader() = default;
  virtual void FollowRedirect(const std::vector<std::string>&, const net::HttpRequestHeaders&,
                              const net::HttpRequestHeaders&, const std::optional<GURL>&) = 0;
  virtual void SetPriority(net::RequestPriority, int32_t) = 0;
};
struct URLLoaderClient {
  using OnUploadProgressCallback = base::OnceCallback<void()>;
  virtual ~URLLoaderClient() = default;
  virtual void OnReceiveEarlyHints(EarlyHintsPtr) = 0;
  virtual void OnReceiveResponse(URLResponseHeadPtr, mojo::ScopedDataPipeConsumerHandle,
                                 std::optional<mojo_base::BigBuffer>) = 0;
  virtual void OnReceiveRedirect(const net::RedirectInfo&, URLResponseHeadPtr) = 0;
  virtual void OnUploadProgress(int64_t, int64_t, OnUploadProgressCallback) = 0;
  virtual void OnTransferSizeUpdated(int32_t) = 0;
  virtual void OnComplete(const URLLoaderCompletionStatus&) = 0;
};
}  // namespace mojom
struct ResourceRequest {
  GURL url;
  std::string method = "GET";
  mojom::RequestDestination destination = mojom::RequestDestination::kEmpty;
  std::optional<url::Origin> request_initiator;
  std::shared_ptr<ResourceRequestBody> request_body;
  net::HttpRequestHeaders headers;
};
namespace mojom {
struct URLLoaderFactory {
  virtual ~URLLoaderFactory() = default;
  virtual void CreateLoaderAndStart(mojo::PendingReceiver<URLLoader>, int32_t, uint32_t, const ResourceRequest&,
                                    mojo::PendingRemote<URLLoaderClient>,
                                    const net::MutableNetworkTrafficAnnotationTag&) = 0;
  virtual void Clone(mojo::PendingReceiver<URLLoaderFactory>) = 0;
};
}  // namespace mojom
struct URLLoaderFactoryBuilder {
  mojo::PendingReceiver<mojom::URLLoaderFactory> receiver;
  mojo::PendingRemote<mojom::URLLoaderFactory> target;
  std::tuple<mojo::PendingReceiver<mojom::URLLoaderFactory>, mojo::PendingRemote<mojom::URLLoaderFactory>> Append() {
    return {std::move(receiver), std::move(target)};
  }
};
}  // namespace network

namespace mojo {
template <typename T> struct ProxyBase : T {
  std::shared_ptr<Pipe> pipe;
  template <typename F> void Send(F f) {
    queue.push_back([p = pipe, f = std::move(f)]() mutable {
      if (p && p->impl) f(static_cast<T*>(p->impl));
    });
  }
};
using namespace network;
template <> struct Proxy<mojom::URLLoader> : ProxyBase<mojom::URLLoader> {
  void FollowRedirect(const std::vector<std::string>& a, const net::HttpRequestHeaders& b,
                      const net::HttpRequestHeaders& c, const std::optional<GURL>& d) override {
    Send([=](mojom::URLLoader* t) { t->FollowRedirect(a, b, c, d); });
  }
  void SetPriority(net::RequestPriority p, int32_t i) override { Send([=](mojom::URLLoader* t) { t->SetPriority(p, i); }); }
};
template <> struct Proxy<mojom::URLLoaderClient> : ProxyBase<mojom::URLLoaderClient> {
  using C = mojom::URLLoaderClient;
  void OnReceiveEarlyHints(mojom::EarlyHintsPtr h) override {
    Send([h = std::move(h)](C* t) mutable { t->OnReceiveEarlyHints(std::move(h)); });
  }
  void OnReceiveResponse(mojom::URLResponseHeadPtr h, Consumer b, std::optional<mojo_base::BigBuffer> m) override {
    Send([h = std::move(h), b, m](C* t) mutable { t->OnReceiveResponse(std::move(h), b, m); });
  }
  void OnReceiveRedirect(const net::RedirectInfo& r, mojom::URLResponseHeadPtr h) override {
    Send([r, h = std::move(h)](C* t) mutable { t->OnReceiveRedirect(r, std::move(h)); });
  }
  void OnUploadProgress(int64_t a, int64_t b, OnUploadProgressCallback c) override {
    Send([a, b, c = std::move(c)](C* t) mutable { t->OnUploadProgress(a, b, std::move(c)); });
  }
  void OnTransferSizeUpdated(int32_t d) override { Send([=](C* t) { t->OnTransferSizeUpdated(d); }); }
  void OnComplete(const URLLoaderCompletionStatus& s) override { Send([=](C* t) { t->OnComplete(s); }); }
};
template <> struct Proxy<mojom::URLLoaderFactory> : ProxyBase<mojom::URLLoaderFactory> {
  using F = mojom::URLLoaderFactory;
  void CreateLoaderAndStart(PendingReceiver<mojom::URLLoader> l, int32_t id, uint32_t o, const ResourceRequest& r,
                            PendingRemote<mojom::URLLoaderClient> c,
                            const net::MutableNetworkTrafficAnnotationTag& a) override {
    Send([=, l = std::move(l), c = std::move(c)](F* t) mutable {
      t->CreateLoaderAndStart(std::move(l), id, o, r, std::move(c), a);
    });
  }
  void Clone(PendingReceiver<F> r) override { Send([r = std::move(r)](F* t) mutable { t->Clone(std::move(r)); }); }
};
}  // namespace mojo

inline int host_changes = 0;
inline size_t vireoplay_stream_policy_max_bytes() { return 4096; }
namespace cobalt::vireoplay {
enum class ContentEngineCounter { kSkippedSize, kSkippedStatus, kSkippedType, kUnmarkedForm };
struct ContentEngineService {
  static ContentEngineService* GetInstance() { static ContentEngineService s; return &s; }
  bool enabled = true;
  bool IsEnabled() const { return enabled; }
  size_t JsonBufferLimit(const GURL&) const { return 0; }
  bool ShouldBlock(const GURL&, const std::string&, const std::string&, const std::string&) const { return false; }
  std::string PruneResponse(const std::string&, std::string b) const { return b; }
  std::optional<std::vector<uint8_t>> MarkPlayerRequest(const GURL&, base::span<const uint8_t>, bool) const { return {}; }
  void RecordUnmarkedRequest(const GURL&, ContentEngineCounter) const {}
  void RecordSkippedResponse(const GURL&, ContentEngineCounter) const {}
  bool ShouldRewriteStreamResponse(const GURL&) const { return false; }
  void RecordStreamWithoutLength() const {}
  void RecordMediaHostChange() const { ++host_changes; }
};
}  // namespace cobalt::vireoplay
"""

MAIN = r"""
#undef NDEBUG
#include <cassert>
#include <cstdio>
#include "cobalt/browser/vireoplay_content_engine/filtering_url_loader_factory.h"
#include "cobalt/browser/vireoplay_content_engine/media_host_fallback.h"
using namespace network;
using namespace cobalt::vireoplay;

const std::string kTail = ".googlevideo.com/videoplayback?source=youtube&fvip=5&mn=sn-one%2Csn-two&sig=A%3D";
const std::string kFirst = "https://rr1---sn-one" + kTail;
const std::string kSecond = "https://r5---sn-two" + kTail + "&fallback_count=1";

// One request that reached the network, answered by hand.
struct Sent {
  GURL url;
  mojo::Remote<mojom::URLLoaderClient> client;
  mojo::PendingReceiver<mojom::URLLoader> loader;
  bool cancelled() const { return loader.end.pipe->closed; }
  void Head() { client->OnReceiveResponse(std::make_unique<mojom::URLResponseHead>(), {}, std::nullopt); Flush(); }
  void Done(int error = net::OK) { client->OnComplete(URLLoaderCompletionStatus(error)); Flush(); }
};
struct Network : mojom::URLLoaderFactory {
  std::deque<Sent> sent;
  mojo::ReceiverSet<mojom::URLLoaderFactory> receivers;
  void CreateLoaderAndStart(mojo::PendingReceiver<mojom::URLLoader> l, int32_t, uint32_t, const ResourceRequest& r,
                            mojo::PendingRemote<mojom::URLLoaderClient> c,
                            const net::MutableNetworkTrafficAnnotationTag&) override {
    sent.push_back({r.url, mojo::Remote<mojom::URLLoaderClient>(std::move(c)), std::move(l)});
  }
  void Clone(mojo::PendingReceiver<mojom::URLLoaderFactory>) override {}
};
struct Page : mojom::URLLoaderClient {
  int heads = 0, completions = 0, error = 1, redirects = 0;
  mojo::Receiver<mojom::URLLoaderClient> receiver{this};
  mojo::Remote<mojom::URLLoader> loader;
  void OnReceiveEarlyHints(mojom::EarlyHintsPtr) override {}
  void OnReceiveResponse(mojom::URLResponseHeadPtr, mojo::Consumer, std::optional<mojo_base::BigBuffer>) override { ++heads; }
  void OnReceiveRedirect(const net::RedirectInfo&, mojom::URLResponseHeadPtr) override { ++redirects; }
  void OnUploadProgress(int64_t, int64_t, OnUploadProgressCallback) override {}
  void OnTransferSizeUpdated(int32_t) override {}
  void OnComplete(const URLLoaderCompletionStatus& s) override { ++completions; error = s.error_code; }
  void Leave() { loader.reset(); receiver.reset(); Flush(); }
};
struct Test {
  Network network;
  mojo::Remote<mojom::URLLoaderFactory> factory;
  Page page;
  explicit Test(const std::string& url = kFirst, bool replayable = true, bool keep_hosts = false) {
    host_changes = 0;
    if (!keep_hosts) ResetMediaHostsForTesting();
    URLLoaderFactoryBuilder builder;
    mojo::Remote<mojom::URLLoaderFactory> target;
    network.receivers.Add(&network, target.BindNewPipeAndPassReceiver());
    builder.target = {std::move(target.end)};
    builder.receiver = factory.BindNewPipeAndPassReceiver();
    MaybeInterceptURLLoaderFactory(builder, url::Origin{GURL("https://www.youtube.com/")}, false);
    ResourceRequest request;
    request.url = GURL(url);
    request.method = "POST";
    request.request_body = std::make_shared<ResourceRequestBody>();
    request.request_body->list = {{replayable ? DataElement::Tag::kBytes : DataElement::Tag::kDataPipe}};
    factory->CreateLoaderAndStart(page.loader.BindNewPipeAndPassReceiver(), 1, 0, request,
                                  page.receiver.BindNewPipeAndPassRemote(), {});
    Flush();
  }
  ~Test() { page.Leave(); factory.reset(); Flush(); assert(timers.empty()); }
};
#define CHECK(x) do { if (!(x)) { std::printf("line %d: %s\n", __LINE__, #x); return 1; } } while (0)

int main() {
  // The second host comes from the URL itself; everything else stays as it is.
  CHECK(MediaHostFallbackUrl(GURL(kFirst))->spec() == kSecond);
  for (std::string url : {
           kSecond, kFirst + "&live=1", "http" + kFirst.substr(5),
           std::string("https://www.youtube.com/videoplayback?source=youtube&fvip=5&mn=a,b"),
           std::string("https://rr1---sn-one.googlevideo.com/generate_204?source=youtube&fvip=5&mn=a,b"),
           std::string("https://rr1---sn-one.googlevideo.com/videoplayback?source=yt_live_broadcast&fvip=5&mn=a,b"),
           std::string("https://rr1---sn-one.googlevideo.com/videoplayback?source=youtube&fvip=5&mn=a"),
           std::string("https://rr1---sn-one.googlevideo.com/videoplayback?source=youtube&mn=a,b"),
           std::string("https://rr1---sn-one.googlevideo.com/videoplayback?source=youtube&fvip=5&mn=a,b.evil.com/"),
       }) {
    CHECK(!MediaHostFallbackUrl(GURL(url)));
  }

  {  // A host that answers in time is the only one asked, however long the body takes.
    Test t;
    CHECK(t.network.sent.size() == 1 && t.network.sent[0].url.spec() == kFirst);
    Advance(1999);
    t.network.sent[0].Head();
    Advance(60000);
    CHECK(t.network.sent.size() == 1 && timers.empty() && t.page.completions == 0);
    t.network.sent[0].Done();
    CHECK(t.page.heads == 1 && t.page.completions == 1 && t.page.error == net::OK && host_changes == 0);
  }
  {  // A silent host: the other one is asked at two seconds and takes over.
    Test t;
    Advance(2000);
    CHECK(t.network.sent.size() == 2 && t.network.sent[1].url.spec() == kSecond && t.page.heads == 0);
    t.network.sent[1].Head();
    CHECK(t.page.heads == 1 && t.network.sent[0].cancelled() && !t.network.sent[1].cancelled());
    t.network.sent[0].Head();  // Too late: nobody listens.
    t.network.sent[0].Done(net::ERR_FAILED);
    t.network.sent[1].Done();
    CHECK(t.page.heads == 1 && t.page.completions == 1 && t.page.error == net::OK && host_changes == 1);
    // The next requests start on the host that answered, with the silent one as the second.
    Test next(kFirst, true, true);
    CHECK(next.network.sent[0].url.spec() == kSecond);
    Advance(2000);
    CHECK(next.network.sent[1].url.spec() == kFirst);
    next.network.sent[1].Head();
    next.network.sent[1].Done();
    Test again(kFirst, true, true);  // The first host works again.
    CHECK(again.network.sent[0].url.spec() == kFirst);
  }
  {  // The memory ends.
    ResetMediaHostsForTesting();
    NoteMediaHostFailure(GURL(kFirst), GURL(kSecond), base::TimeTicks::Now());
    Advance(10 * 60000 - 1);
    CHECK(IsMediaHostFailing(GURL(kFirst), base::TimeTicks::Now()));
    Advance(1);
    CHECK(!IsMediaHostFailing(GURL(kFirst), base::TimeTicks::Now()));
  }
  {  // A slow but working host that answers first keeps the request, and is not marked.
    Test t;
    Advance(2500);
    t.network.sent[0].Head();
    CHECK(t.page.heads == 1 && t.network.sent[1].cancelled() && !t.network.sent[0].cancelled());
    t.network.sent[1].Head();
    t.network.sent[0].Done();
    CHECK(t.page.heads == 1 && t.page.completions == 1 && host_changes == 0);
    CHECK(!IsMediaHostFailing(GURL(kFirst), base::TimeTicks::Now()));
  }
  {  // A refused connection does not wait for the two seconds.
    Test t;
    t.network.sent[0].Done(net::ERR_CONNECTION_REFUSED);
    CHECK(t.network.sent.size() == 2 && t.page.completions == 0 && timers.empty());
    t.network.sent[1].Head();
    t.network.sent[1].Done();
    CHECK(t.page.heads == 1 && t.page.error == net::OK);
  }
  {  // Both fail: the page gets the first error, once, as it does without this.
    Test t;
    t.network.sent[0].Done(net::ERR_CONNECTION_RESET);
    t.network.sent[1].Done(net::ERR_TIMED_OUT);
    CHECK(t.page.completions == 1 && t.page.error == net::ERR_CONNECTION_RESET && t.network.sent.size() == 2);
  }
  {  // The second fails first: the first request goes on.
    Test t;
    Advance(2000);
    t.network.sent[1].Done(net::ERR_CONNECTION_REFUSED);
    CHECK(t.page.completions == 0 && !t.network.sent[0].cancelled());
    t.network.sent[0].Head();
    t.network.sent[0].Done();
    CHECK(t.page.heads == 1 && t.page.error == net::OK && t.network.sent.size() == 2);
  }
  {  // No network, or an error after the head, says nothing about the host.
    Test offline;
    offline.network.sent[0].Done(net::ERR_INTERNET_DISCONNECTED);
    CHECK(offline.network.sent.size() == 1 && offline.page.error == net::ERR_INTERNET_DISCONNECTED);
    Test cut;
    cut.network.sent[0].Head();
    cut.network.sent[0].Done(net::ERR_CONNECTION_RESET);
    CHECK(cut.network.sent.size() == 1 && cut.page.error == net::ERR_CONNECTION_RESET);
  }
  {  // The player leaves: both requests are cancelled and nothing more is sent.
    Test t;
    Advance(2000);
    t.page.Leave();
    CHECK(t.network.sent[0].cancelled() && t.network.sent[1].cancelled());
    Test early;
    early.page.Leave();
    Advance(5000);
    CHECK(early.network.sent.size() == 1 && early.network.sent[0].cancelled());
  }
  {  // A redirect is an answer.
    Test t;
    t.network.sent[0].client->OnReceiveRedirect({"", GURL(kSecond)}, std::make_unique<mojom::URLResponseHead>());
    Advance(5000);
    CHECK(t.page.redirects == 1 && t.network.sent.size() == 1);
  }
  {  // A body that cannot be read twice, a live stream and FluxShield off are left alone.
    Test stream(kFirst, false);
    Advance(5000);
    CHECK(stream.network.sent.size() == 1);
    Test live(kFirst + "&live=1");
    Advance(5000);
    CHECK(live.network.sent.size() == 1);
    ContentEngineService::GetInstance()->enabled = false;
    Test off;
    Advance(5000);
    CHECK(off.network.sent.size() == 1);
    ContentEngineService::GetInstance()->enabled = true;
  }
}
"""

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    subprocess.run(["git", "init", "-q", root], check=True)
    for name in ("0001-vireoplay-content-engine.patch", "0033-second-media-host.patch"):
        subprocess.run(["git", "apply", *(f"--include={DIRECTORY}/{file}" for file in FILES), PATCHES / name],
                       cwd=root, check=True)
    (root / "stubs.h").write_text(STUBS)
    for file in FILES:
        for header in re.findall(r'#include "([^"]+)"', (root / DIRECTORY / file).read_text()):
            path = root / header
            if not path.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('#include "stubs.h"\n')
    (root / "main.cc").write_text(MAIN)
    binary = root / "hosts"
    subprocess.run(["c++", "-std=c++23", "-Wall", "-Wextra", "-Werror", "-Wno-overloaded-virtual",
                    "-fsanitize=address,undefined", "-I", root,
                    *(root / DIRECTORY / file for file in FILES if file.endswith(".cc")),
                    root / "main.cc", "-o", binary], check=True)
    subprocess.run([binary], check=True, timeout=60)
print("Second media host passed")
