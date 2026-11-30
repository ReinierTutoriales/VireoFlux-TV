#include "content_filter.h"

#include <cassert>
#include <cstdint>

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
  assert(!vireoflux_content_filter_create(rule_bytes, sizeof(rules) - 2, digest));
  assert(!vireoflux_content_filter_create(rule_bytes, sizeof(rules) - 1, nullptr));
  auto* filter = vireoflux_content_filter_create(
      rule_bytes, sizeof(rules) - 1, digest);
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
  assert(!vireoflux_content_filter_create(nullptr, 0, digest));
  assert(!vireoflux_content_filter_create(rule_bytes, 2 * 1024 * 1024 + 1, digest));
  vireoflux_content_filter_destroy(filter);
  vireoflux_content_filter_destroy(nullptr);
}
