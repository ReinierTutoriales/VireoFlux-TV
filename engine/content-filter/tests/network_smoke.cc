#include "content_filter.h"

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <thread>

namespace {

void require(bool condition) {
  if (!condition) {
    std::abort();
  }
}

}  // namespace

int main() {
  constexpr char rules[] =
      "||tracker.example.org^$script,third-party\n"
      "@@||tracker.example.org/allowed.js$script\n";
  constexpr uint8_t digest[] = {
      0x85, 0x7b, 0x9e, 0xeb, 0x08, 0xf9, 0xfe, 0x42,
      0x27, 0xf3, 0x22, 0x01, 0x1a, 0x1a, 0x68, 0x20,
      0x64, 0x0a, 0x89, 0x66, 0x3a, 0x4a, 0xe0, 0x5e,
      0x7c, 0xc0, 0x09, 0x2c, 0x8e, 0x0c, 0x28, 0x79,
  };
  const auto* rule_bytes = reinterpret_cast<const uint8_t*>(rules);
  require(!vireoflux_content_filter_create(rule_bytes, sizeof(rules) - 2, digest));
  require(!vireoflux_content_filter_create(rule_bytes, sizeof(rules) - 1, nullptr));
  auto* filter =
      vireoflux_content_filter_create(rule_bytes, sizeof(rules) - 1, digest);
  require(filter != nullptr);
  const auto blocks = [filter](const char* url, const char* source,
                               const char* kind) {
    return vireoflux_content_filter_blocks(filter, url, source, kind, "GET");
  };

  require(blocks("https://tracker.example.org/pixel.js",
                 "https://example.net/", "script"));
  require(!blocks("https://tracker.example.org/pixel.js",
                  "https://example.org/", "script"));
  require(!blocks("https://tracker.example.org/pixel.js",
                  "https://example.net/", "image"));
  require(!blocks("https://tracker.example.org/allowed.js",
                  "https://example.net/", "script"));
  require(!blocks("not a URL", "https://example.net/", "script"));
  require(!blocks(nullptr, "https://example.net/", "script"));
  require(!vireoflux_content_filter_create(nullptr, 0, digest));
  require(
      !vireoflux_content_filter_create(rule_bytes, 2 * 1024 * 1024 + 1, digest));

  constexpr char next_rules[] = "||other.example.org^$script,third-party\n";
  constexpr uint8_t next_digest[] = {
      0x28, 0xcb, 0xfd, 0x49, 0x59, 0xe9, 0xa9, 0xbd,
      0xd0, 0x4b, 0xcc, 0xcf, 0x34, 0x61, 0xba, 0x42,
      0x1d, 0x21, 0x37, 0x31, 0x28, 0x21, 0xb8, 0xbf,
      0xa6, 0xc3, 0xdd, 0xca, 0xa7, 0xb6, 0x49, 0xb1,
  };
  const auto* next_bytes = reinterpret_cast<const uint8_t*>(next_rules);
  require(!vireoflux_content_filter_replace(filter, 2, next_bytes,
                                            sizeof(next_rules) - 1, digest));
  require(blocks("https://tracker.example.org/pixel.js",
                 "https://example.net/", "script"));

  std::thread reader([&] {
    for (int i = 0; i < 256; ++i) {
      require(!blocks("https://unrelated.example.com/app.js",
                      "https://example.net/", "script"));
    }
  });
  require(vireoflux_content_filter_replace(
      filter, 2, next_bytes, sizeof(next_rules) - 1, next_digest));
  reader.join();
  require(!vireoflux_content_filter_replace(filter, 1, rule_bytes,
                                            sizeof(rules) - 1, digest));
  require(!vireoflux_content_filter_replace(filter, 2, rule_bytes,
                                            sizeof(rules) - 1, digest));
  require(!blocks("https://tracker.example.org/pixel.js",
                  "https://example.net/", "script"));
  require(blocks("https://other.example.org/pixel.js",
                 "https://example.net/", "script"));
  require(vireoflux_content_filter_generation(filter) == 2);
  require(vireoflux_content_filter_generation(nullptr) == 0);

  char css_buf[128] = {};
  size_t out_len = 0;
  require(vireoflux_content_filter_hidden_selectors(
              filter, "https://example.net/", "some-class", "some-id", css_buf,
              sizeof(css_buf), &out_len) == VIREOFLUX_COSMETIC_EMPTY);
  constexpr char player_url[] =
      "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
  constexpr char player_body[] =
      "{\"playerAds\":[{\"a\":1}],\"videoDetails\":{\"videoId\":\"abc\"}}";
  constexpr char pruned_body[] = "{\"videoDetails\":{\"videoId\":\"abc\"}}";
  const auto* body_bytes = reinterpret_cast<const uint8_t*>(player_body);
  uint8_t pruned[sizeof(player_body)] = {};
  size_t pruned_len = 0;
  require(vireoflux_response_prune(player_url, body_bytes,
                                   sizeof(player_body) - 1, pruned,
                                   sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_PRUNED);
  require(pruned_len == sizeof(pruned_body) - 1);
  require(std::memcmp(pruned, pruned_body, pruned_len) == 0);
  require(vireoflux_response_prune("https://www.youtube.com/youtubei/v1/search",
                                   body_bytes, sizeof(player_body) - 1, pruned,
                                   sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_UNCHANGED);
  require(vireoflux_response_is_prunable_endpoint(
      "https://www.youtube.com/youtubei/v1/browse"));
  require(!vireoflux_response_is_prunable_endpoint(
      "https://www.youtube.com/youtubei/v1/search"));
  require(vireoflux_response_prune(nullptr, body_bytes, sizeof(player_body) - 1,
                                   pruned, sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_INVALID_INPUT);

  vireoflux_content_filter_destroy(filter);
  vireoflux_content_filter_destroy(nullptr);
}
