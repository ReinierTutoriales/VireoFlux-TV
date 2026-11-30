#include "content_filter.h"

#include <cassert>
#include <cstdint>

int main() {
  constexpr char rules[] =
      "||tracker.example.org^$script,third-party\n"
      "@@||tracker.example.org/allowed.js$script\n";
  auto* filter = vireoflux_content_filter_create(
      reinterpret_cast<const uint8_t*>(rules), sizeof(rules) - 1);
  assert(filter);
  const auto blocks = [filter](const char* url, const char* source,
                               const char* kind) {
    return vireoflux_content_filter_blocks(filter, url, source, kind, "GET");
  };

  assert(blocks("https://tracker.example.org/pixel.js",
                "https://example.net/", "script"));
  assert(!blocks("https://tracker.example.org/pixel.js",
                 "https://example.org/", "script"));
  assert(!blocks("https://tracker.example.org/pixel.js",
                 "https://example.net/", "image"));
  assert(!blocks("https://tracker.example.org/allowed.js",
                 "https://example.net/", "script"));
  assert(!blocks("not a URL", "https://example.net/", "script"));
  assert(!blocks(nullptr, "https://example.net/", "script"));
  assert(!vireoflux_content_filter_create(nullptr, 0));
  assert(!vireoflux_content_filter_create(reinterpret_cast<const uint8_t*>(rules),
                                         2 * 1024 * 1024 + 1));
  vireoflux_content_filter_destroy(filter);
  vireoflux_content_filter_destroy(nullptr);
}
