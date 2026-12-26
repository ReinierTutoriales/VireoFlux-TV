#ifndef VIREOPLAY_CONTENT_FILTER_H_
#define VIREOPLAY_CONTENT_FILTER_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct VireoplayContentFilter VireoplayContentFilter;

// Manual preference on a TV player JSON body. 1 = VP9, 2 = AVC, 0 = Auto;
// OR 16 to drop SDR video where a decodable HDR format has the same height and rate.
// Audio preference: OR channels (2 stereo, 6 surround), codec (8 Opus,
// 16 AAC, 24 AC-3, 32 E-AC-3), bitrate (64 highest, 128 lowest). Zero = Auto.
// The callback checks a clear MIME synchronously without retaining it or accessing
// body. Returns the new length, or length with body unchanged on any uncertainty.
size_t vireoplay_prefer_formats(uint8_t* body, size_t length,
                                    uint8_t preference, uint8_t audio_preference, bool (*probe)(const char*));

// Both buffers must remain readable and unchanged throughout the call.
// expected_sha256 is the trusted binary SHA-256 digest (32 bytes).
// Returns NULL if verification fails or the input exceeds its size budget.
// The packaged digest starts at its manifest generation. Other snapshots start at 1.
VireoplayContentFilter* vireoplay_content_filter_create(const uint8_t* rules,
                                                       size_t length,
                                                       const uint8_t expected_sha256[32]);

// Verifies and compiles a newer generation before replacing the active rules.
// On failure, the previous snapshot stays active. Readers may use the handle
// during replacement. Call this on a worker since compilation is synchronous.
bool vireoplay_content_filter_replace(const VireoplayContentFilter* filter,
                                      uint64_t generation,
                                      const uint8_t* rules,
                                      size_t length,
                                      const uint8_t expected_sha256[32]);

// Each string is a non-null, NUL-terminated UTF-8 string. Use an empty source
// URL if the initiator is unknown. Use an ABP resource type (e.g. "script",
// "xmlhttprequest", "subdocument") and the HTTP method (e.g. "GET").
// Pass NULL or an empty string for default response options.
// Invalid request input allows the request. Calls can share a live handle concurrently.
bool vireoplay_content_filter_blocks(const VireoplayContentFilter* filter,
                                     const char* url,
                                     const char* source_url,
                                     const char* resource_type,
                                     const char* method,
                                     const char* response_options);

typedef enum VireoplayCosmeticStatus {
  VIREOPLAY_COSMETIC_OK = 0,
  VIREOPLAY_COSMETIC_EMPTY = 1,
  VIREOPLAY_COSMETIC_BUFFER_TOO_SMALL = 2,
  VIREOPLAY_COSMETIC_INVALID_INPUT = 3,
  VIREOPLAY_COSMETIC_INTERNAL_ERROR = 4
} VireoplayCosmeticStatus;

// Returns the active verified rule generation, or 0 if `filter` is NULL.
uint64_t vireoplay_content_filter_generation(const VireoplayContentFilter* filter);

// Writes newline-delimited CSS hide selectors for `url` into `out_buf` (up to `out_cap` bytes,
// NUL-terminated when `out_cap > 0`). Sets `*out_len` to the byte length written (or required
// buffer capacity including NUL when returning VIREOPLAY_COSMETIC_BUFFER_TOO_SMALL).
VireoplayCosmeticStatus vireoplay_content_filter_cosmetic_selectors(
    const VireoplayContentFilter* filter,
    const char* url,
    char* out_buf,
    size_t out_cap,
    size_t* out_len);

typedef enum VireoplayResponseStatus {
  VIREOPLAY_RESPONSE_PRUNED = 0,
  VIREOPLAY_RESPONSE_UNCHANGED = 1,
  VIREOPLAY_RESPONSE_BUFFER_TOO_SMALL = 2,
  VIREOPLAY_RESPONSE_INVALID_INPUT = 3,
  VIREOPLAY_RESPONSE_INTERNAL_ERROR = 4,
  // Nothing removed: `ads.fast-forward` keeps the ads of this response.
  VIREOPLAY_RESPONSE_KEPT_BY_OPTION = 5,
  // Nothing removed: malformed JSON or beyond the depth limit.
  VIREOPLAY_RESPONSE_UNREADABLE = 6
} VireoplayResponseStatus;

// Returns true when the active snapshot has a `!vf-prune` rule for `url` with `options`, so
// the engine buffers only bodies it may rewrite. `options` is NULL or a comma-separated list
// such as "feed.shorts,feed.watched=80"; malformed options enable none. NULL `filter` or
// `url` and non-UTF-8 input return false.
bool vireoplay_content_filter_response_applies(const VireoplayContentFilter* filter,
                                               const char* url,
                                               const char* options);

// Maximum body length, in bytes, that vireoplay_content_filter_prune_response rewrites.
size_t vireoplay_response_max_bytes(void);

// Largest streaming response, in bytes, that vireoplay_content_filter_stream_rewrite inspects.
size_t vireoplay_stream_policy_max_bytes(void);

// Returns true when the active snapshot caps streaming waits (`!vf-sabr backoff-max <ms>`) and
// `url` is a streaming request (https://*.googlevideo.com/videoplayback?...sabr=1...). NULL
// `filter` or `url` and non-UTF-8 input return false.
bool vireoplay_content_filter_stream_applies(const VireoplayContentFilter* filter,
                                             const char* url);

// Lowers each next-request wait above the active cap in a streaming response body, in place and
// without changing its length. Returns true when the body changed; on false the body is
// untouched. `body` must be readable and writable for `length` bytes.
bool vireoplay_content_filter_stream_rewrite(const VireoplayContentFilter* filter,
                                             const char* url,
                                             uint8_t* body,
                                             size_t length);

// Largest player request body, in bytes, that vireoplay_content_filter_rewrite_request reads.
size_t vireoplay_request_max_bytes(void);

// Most bytes vireoplay_content_filter_rewrite_request adds to a request body.
size_t vireoplay_request_max_growth(void);

// Returns true when the active snapshot marks playback requests (`!vf-request no-ad-playback`,
// optionally `unless <option>`) for these `options` and `url` is an endpoint that starts a
// playback: player, get_watch or reel/reel_item_watch under https://www.youtube.com/youtubei/v1/.
// NULL `filter` or `url` and non-UTF-8 input return false.
bool vireoplay_content_filter_request_applies(const VireoplayContentFilter* filter,
                                              const char* url,
                                              const char* options);

// Marks a playback request body as playback without ads: inside
// `playbackContext.contentPlaybackContext`, which a combined request can nest in `playerRequest`,
// `isInlinePlaybackNoAd` is inserted as true or a false value is replaced. Once the server rejects
// that form, the member of the active `!vf-request-fallback` line is set instead. On
// VIREOPLAY_RESPONSE_PRUNED, `out_buf` holds the new body and `*out_len` its length, at most
// `length + vireoplay_request_max_growth()`. Any other status
// means the caller must send the original body unchanged. `out_buf` must not overlap `body`.
VireoplayResponseStatus vireoplay_content_filter_rewrite_request(
    const VireoplayContentFilter* filter,
    const char* url,
    const char* options,
    const uint8_t* body,
    size_t length,
    uint8_t* out_buf,
    size_t out_cap,
    size_t* out_len);

// Tells the active snapshot that the server answered the request to `url` with an error status.
// Such a response never reaches vireoplay_content_filter_prune_response, which reads the others to
// decide whether the request form still works. NULL arguments are ignored.
void vireoplay_content_filter_request_failed(const VireoplayContentFilter* filter,
                                             const char* url);

// Returns how many forms of the no-ads request mark were rejected since the active snapshot
// loaded: 0 while the first one is in use, or if `filter` is NULL.
size_t vireoplay_content_filter_rejected_forms(const VireoplayContentFilter* filter);

// Applies the active snapshot's prune rules for `url` and `options` to an authorized TV
// response body (https://www.youtube.com/youtubei/v1/ endpoints named by the rules). Safe to
// call concurrently with readers and replacement. On VIREOPLAY_RESPONSE_PRUNED, `out_buf`
// holds the rewritten body and `*out_len` its length; the result is never longer than
// `length`, so `out_cap >= length` suffices. Any other status means the caller must deliver
// the original body unchanged. `body` and `out_buf` must either be the same pointer or not
// overlap; the same pointer with `out_cap >= length` rewrites the body in place, and any status
// other than VIREOPLAY_RESPONSE_PRUNED then leaves it untouched.
VireoplayResponseStatus vireoplay_content_filter_prune_response(
    const VireoplayContentFilter* filter,
    const char* url,
    const char* options,
    const uint8_t* body,
    size_t length,
    uint8_t* out_buf,
    size_t out_cap,
    size_t* out_len);

// Returns true when `url` is https://www.youtube.com/youtubei/v1/account/get_setting, the
// Settings page response that receives the fixed VireoPlayTV category. Independent of rule
// snapshots and of the FluxShield switch. NULL or non-UTF-8 input returns false.
bool vireoplay_settings_entry_applies(const char* url);

// Most bytes vireoplay_settings_entry_insert adds to a body.
size_t vireoplay_settings_entry_max_growth(void);

// Adds the fixed VireoPlayTV category as the first item of the TV Settings page, in the
// language of `locale` (a system locale such as "es-US"; NULL or unknown means English). On
// VIREOPLAY_RESPONSE_PRUNED (rewritten), `out_buf` holds the new body and `*out_len` its
// length, at most `length + vireoplay_settings_entry_max_growth()`. Any other status means the
// caller must deliver the original body unchanged. `out_buf` must not overlap `body`.
VireoplayResponseStatus vireoplay_settings_entry_insert(const char* url,
                                                        const char* locale,
                                                        const uint8_t* body,
                                                        size_t length,
                                                        uint8_t* out_buf,
                                                        size_t out_cap,
                                                        size_t* out_len);

// Returns true when the module carries at least one trust anchor for the signed
// rule channel (keys/rules-signing.pub). Without one, every manifest is rejected.
bool vireoplay_rules_channel_available(void);

// Verifies a signed rule manifest (at most 256 bytes) and its detached 64-byte
// Ed25519 signature against the packaged trust anchors. On success writes the
// rule generation, the exact rule byte length and the rule SHA-256 digest; the
// caller downloads exactly that many bytes and passes them with the digest to
// vireoplay_content_filter_replace. A manifest that announces a rule grammar
// newer than this module reads is rejected before any rule download, so the
// active rules stay in place. On failure the outputs are zeroed.
bool vireoplay_rules_manifest_verify(const uint8_t* manifest,
                                     size_t length,
                                     const uint8_t signature[64],
                                     uint64_t* out_generation,
                                     size_t* out_size,
                                     uint8_t out_sha256[32]);

// The caller must wait for readers and updates before destruction. NULL is valid.
void vireoplay_content_filter_destroy(VireoplayContentFilter* filter);

#ifdef __cplusplus
}
#endif
#endif
