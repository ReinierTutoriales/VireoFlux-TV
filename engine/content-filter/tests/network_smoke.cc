#include "content_filter.h"

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

namespace {

void require(bool condition) {
  if (!condition) {
    std::abort();
  }
}

}  // namespace

int main() {
  const std::string prefix =
      R"({"playabilityStatus":{"status":"OK"},"videoDetails":{"isLiveContent":false},"streamingData":{"adaptiveFormats":[)";
  const std::string avc =
      R"({"itag":137,"url":"https://rr1.googlevideo.com/videoplayback?id=sample","mimeType":"video/mp4; codecs=\"avc1.640028\"","width":1920,"height":1080,"fps":30,"bitrate":4000000,"projectionType":"RECTANGULAR","qualityLabel":"1080p"})";
  const std::string vp9 =
      R"({"itag":248,"mimeType":"video/webm; codecs=\"vp9\"","width":1920,"height":1080,"fps":30,"bitrate":2000000,"projectionType":"RECTANGULAR","qualityLabel":"1080p"})";
  const auto probe = [](const char* mime) {
    return std::strcmp(mime, R"(video/mp4; codecs="avc1.640028"; width=1920; height=1080; framerate=30; bitrate=4000000)") == 0;
  };
  const std::string original = prefix + vp9 + "," + avc + "]}}";
  for (uint8_t preference : {0, 1, 2, 3}) {
    std::string body = original;
    body.resize(vireoflux_prefer_formats(
        reinterpret_cast<uint8_t*>(body.data()), body.size(), preference, 0, probe));
    require(body == (preference == 2 ? prefix + avc + "]}}" : original));
  }

  const std::string stereo =
      R"({"itag":251,"mimeType":"audio/webm; codecs=\"opus\"","audioSampleRate":"48000","audioChannels":2,"bitrate":128000})";
  const std::string surround =
      R"({"itag":328,"url":"https://rr1.googlevideo.com/videoplayback?id=sample","mimeType":"audio/mp4; codecs=\"ec-3\"","audioSampleRate":"48000","audioChannels":6,"bitrate":384000})";
  const std::string audio = prefix + stereo + "," + surround + "]}}";
  for (bool supported : {false, true}) {
    std::string body = audio;
    const auto accepts = +[](const char* mime) {
      return std::strcmp(mime, R"(audio/mp4; codecs="ec-3"; channels=6; bitrate=384000)") == 0;
    };
    body.resize(vireoflux_prefer_formats(reinterpret_cast<uint8_t*>(body.data()),
                                        body.size(), 0, 6, supported ? accepts : +probe));
    require(body == (supported ? prefix + surround + "]}}" : audio));
  }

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
    return vireoflux_content_filter_blocks(filter, url, source, kind, "GET", nullptr);
  };

  require(blocks("https://tracker.example.org/pixel.js",
                 "https://example.net/", "script"));
  require(!blocks("https://tracker.example.org/pixel.js",
                  "https://example.org/", "script"));
  require(!blocks("https://tracker.example.org/pixel.js",
                  "https://example.net/", "image"));
  require(!blocks("https://tracker.example.org/allowed.js",
                  "https://example.net/", "script"));
  require(blocks("https://cdn.tracker.example.org/pixel.js",
                 "https://example.net/", "script"));
  require(!blocks("https://xtracker.example.org/pixel.js",
                  "https://example.net/", "script"));
  // Match the later label boundary and evaluate exceptions at that same boundary.
  require(blocks("https://xtracker.example.org.tracker.example.org/pixel.js",
                 "https://example.net/", "script"));
  require(!blocks("https://xtracker.example.org.tracker.example.org/allowed.js",
                  "https://example.net/", "script"));
  require(!blocks("https://xtracker.example.org.tracker.example.org.invalid/pixel.js",
                  "https://example.net/", "script"));
  require(!blocks("https://xtracker.example.org.tracker.example.org.xtracker.example.org/pixel.js",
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
  require(vireoflux_content_filter_cosmetic_selectors(
              filter, "https://example.net/", css_buf, sizeof(css_buf),
              &out_len) == VIREOFLUX_COSMETIC_EMPTY);
  require(vireoflux_content_filter_cosmetic_selectors(
              nullptr, "https://example.net/", css_buf, sizeof(css_buf),
              &out_len) == VIREOFLUX_COSMETIC_INVALID_INPUT);
  constexpr char prune_rules[] =
      "!vf-prune player,next,browse member playerAds\n"
      "!vf-prune browse element s.t=\"SHORTS\" if feed.shorts\n";
  constexpr uint8_t prune_digest[] = {
      0xf6, 0x84, 0x27, 0x0b, 0x8c, 0x18, 0xf0, 0xc0,
      0x13, 0xc9, 0x1f, 0xe4, 0x98, 0xe2, 0x17, 0xc5,
      0x11, 0x6e, 0x2a, 0x13, 0x37, 0x58, 0x1f, 0x79,
      0xa4, 0xe5, 0xcb, 0x43, 0x5c, 0x87, 0x97, 0x17,
  };
  auto* pruner = vireoflux_content_filter_create(
      reinterpret_cast<const uint8_t*>(prune_rules), sizeof(prune_rules) - 1,
      prune_digest);
  require(pruner != nullptr);
  constexpr char player_url[] =
      "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
  constexpr char player_body[] =
      "{\"playerAds\":[{\"a\":1}],\"videoDetails\":{\"videoId\":\"abc\"}}";
  constexpr char pruned_body[] = "{\"videoDetails\":{\"videoId\":\"abc\"}}";
  const auto* body_bytes = reinterpret_cast<const uint8_t*>(player_body);
  uint8_t pruned[sizeof(player_body)] = {};
  size_t pruned_len = 0;
  require(vireoflux_content_filter_prune_response(
              pruner, player_url, nullptr, body_bytes, sizeof(player_body) - 1,
              pruned, sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_PRUNED);
  require(pruned_len == sizeof(pruned_body) - 1);
  require(std::memcmp(pruned, pruned_body, pruned_len) == 0);
  require(vireoflux_content_filter_prune_response(
              pruner, "https://www.youtube.com/youtubei/v1/search", "",
              body_bytes, sizeof(player_body) - 1, pruned, sizeof(pruned),
              &pruned_len) == VIREOFLUX_RESPONSE_UNCHANGED);
  constexpr char browse_url[] = "https://www.youtube.com/youtubei/v1/browse";
  constexpr char shelves[] = "[{\"s\":{\"t\":\"SHORTS\"}},{\"s\":{\"t\":\"GRID\"}}]";
  require(vireoflux_content_filter_prune_response(
              pruner, browse_url, "feed.shorts",
              reinterpret_cast<const uint8_t*>(shelves), sizeof(shelves) - 1,
              pruned, sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_PRUNED);
  require(vireoflux_content_filter_response_applies(pruner, browse_url, nullptr));
  require(!vireoflux_content_filter_response_applies(
      pruner, "https://www.youtube.com/youtubei/v1/search", "feed.shorts"));
  require(!vireoflux_content_filter_response_applies(filter, browse_url, nullptr));
  require(vireoflux_content_filter_prune_response(
              pruner, nullptr, nullptr, body_bytes, sizeof(player_body) - 1,
              pruned, sizeof(pruned), &pruned_len) ==
          VIREOFLUX_RESPONSE_INVALID_INPUT);
  vireoflux_content_filter_destroy(pruner);

  constexpr char settings_url[] =
      "https://www.youtube.com/youtubei/v1/account/get_setting";
  constexpr char settings_body[] = "{\"items\":[]}";
  require(vireoflux_settings_entry_applies(settings_url));
  require(!vireoflux_settings_entry_applies(browse_url));
  require(!vireoflux_settings_entry_applies(nullptr));
  std::vector<uint8_t> with_entry(sizeof(settings_body) - 1 +
                                  vireoflux_settings_entry_max_growth());
  size_t with_entry_len = 0;
  for (const char* locale : {"es-US", "en-US", static_cast<const char*>(nullptr)}) {
    require(vireoflux_settings_entry_insert(
                settings_url, locale,
                reinterpret_cast<const uint8_t*>(settings_body),
                sizeof(settings_body) - 1, with_entry.data(),
                with_entry.size(), &with_entry_len) ==
            VIREOFLUX_RESPONSE_PRUNED);
    require(with_entry_len > sizeof(settings_body) - 1 &&
            with_entry_len <= with_entry.size());
    const std::string text(reinterpret_cast<const char*>(with_entry.data()),
                           with_entry_len);
    const bool spanish = locale != nullptr && std::strcmp(locale, "es-US") == 0;
    require((text.find("Ajustes de VireoFlux TV") != std::string::npos) ==
            spanish);
    require((text.find("VireoFlux TV settings") != std::string::npos) ==
            !spanish);
  }
  require(vireoflux_settings_entry_insert(
              browse_url, nullptr,
              reinterpret_cast<const uint8_t*>(settings_body),
              sizeof(settings_body) - 1, with_entry.data(), with_entry.size(),
              &with_entry_len) == VIREOFLUX_RESPONSE_UNCHANGED);

  vireoflux_content_filter_destroy(filter);
  vireoflux_content_filter_destroy(nullptr);
}
