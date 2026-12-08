#ifndef VIREOFLUX_CONTENT_FILTER_H_
#define VIREOFLUX_CONTENT_FILTER_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct VireofluxContentFilter VireofluxContentFilter;

// Both buffers must remain readable and unchanged throughout the call.
// expected_sha256 is the trusted binary SHA-256 digest (32 bytes).
// Returns NULL if verification fails or the input exceeds its size budget.
// The first snapshot has generation 1.
VireofluxContentFilter* vireoflux_content_filter_create(const uint8_t* rules,
                                                       size_t length,
                                                       const uint8_t expected_sha256[32]);

// Verifies and compiles a newer generation before replacing the active rules.
// On failure, the previous snapshot stays active. Readers may use the handle
// during replacement. Call this on a worker since compilation is synchronous.
bool vireoflux_content_filter_replace(const VireofluxContentFilter* filter,
                                      uint64_t generation,
                                      const uint8_t* rules,
                                      size_t length,
                                      const uint8_t expected_sha256[32]);

// Each string is a non-null, NUL-terminated UTF-8 string. Use an empty source
// URL if the initiator is unknown. Use an ABP resource type (e.g. "script",
// "xmlhttprequest", "subdocument") and the HTTP method (e.g. "GET").
// Invalid input allows the request. Calls can share a live handle concurrently.
bool vireoflux_content_filter_blocks(const VireofluxContentFilter* filter,
                                     const char* url,
                                     const char* source_url,
                                     const char* resource_type,
                                     const char* method);

typedef enum VireofluxCosmeticStatus {
  VIREOFLUX_COSMETIC_OK = 0,
  VIREOFLUX_COSMETIC_EMPTY = 1,
  VIREOFLUX_COSMETIC_BUFFER_TOO_SMALL = 2,
  VIREOFLUX_COSMETIC_INVALID_INPUT = 3,
  VIREOFLUX_COSMETIC_INTERNAL_ERROR = 4
} VireofluxCosmeticStatus;

// Returns the active verified rule generation, or 0 if `filter` is NULL.
uint64_t vireoflux_content_filter_generation(const VireofluxContentFilter* filter);

// Writes newline-delimited CSS hide selectors for `url` into `out_buf` (up to `out_cap` bytes,
// NUL-terminated when `out_cap > 0`). Sets `*out_len` to the byte length written (or required
// buffer capacity including NUL when returning VIREOFLUX_COSMETIC_BUFFER_TOO_SMALL).
VireofluxCosmeticStatus vireoflux_content_filter_cosmetic_selectors(
    const VireofluxContentFilter* filter,
    const char* url,
    char* out_buf,
    size_t out_cap,
    size_t* out_len);

// Returns whether generic class or id hiding can match anything at `url`: the active snapshot
// holds a generic `##.class` or `###id` rule and the page is not excepted with `$generichide`.
// When false, the page need not report its classes and ids. False for a NULL `filter`.
bool vireoflux_content_filter_generic_hiding(const VireofluxContentFilter* filter,
                                             const char* url);

// Writes newline-delimited generic CSS hide selectors (`##.class`, `###id`) matching the
// whitespace-separated `classes` and `ids` observed at `url`, honoring `$generichide` and `#@#`
// exceptions cached per rule generation.
VireofluxCosmeticStatus vireoflux_content_filter_hidden_selectors(
    const VireofluxContentFilter* filter,
    const char* url,
    const char* classes,
    const char* ids,
    char* out_buf,
    size_t out_cap,
    size_t* out_len);

typedef enum VireofluxResponseStatus {
  VIREOFLUX_RESPONSE_PRUNED = 0,
  VIREOFLUX_RESPONSE_UNCHANGED = 1,
  VIREOFLUX_RESPONSE_BUFFER_TOO_SMALL = 2,
  VIREOFLUX_RESPONSE_INVALID_INPUT = 3,
  VIREOFLUX_RESPONSE_INTERNAL_ERROR = 4
} VireofluxResponseStatus;

// Returns true when the active snapshot has a `!vf-prune` rule for `url` with `options`, so
// the engine buffers only bodies it may rewrite. `options` is NULL or a comma-separated list
// such as "feed.shorts,feed.watched=80"; malformed options enable none. NULL `filter` or
// `url` and non-UTF-8 input return false.
bool vireoflux_content_filter_response_applies(const VireofluxContentFilter* filter,
                                               const char* url,
                                               const char* options);

// Maximum body length, in bytes, that vireoflux_content_filter_prune_response rewrites.
size_t vireoflux_response_max_bytes(void);

// Largest streaming response, in bytes, that vireoflux_content_filter_stream_rewrite inspects.
size_t vireoflux_stream_policy_max_bytes(void);

// Returns true when the active snapshot caps streaming waits (`!vf-sabr backoff-max <ms>`) and
// `url` is a streaming request (https://*.googlevideo.com/videoplayback?...sabr=1...). NULL
// `filter` or `url` and non-UTF-8 input return false.
bool vireoflux_content_filter_stream_applies(const VireofluxContentFilter* filter,
                                             const char* url);

// Lowers each next-request wait above the active cap in a streaming response body, in place and
// without changing its length. Returns true when the body changed; on false the body is
// untouched. `body` must be readable and writable for `length` bytes.
bool vireoflux_content_filter_stream_rewrite(const VireofluxContentFilter* filter,
                                             const char* url,
                                             uint8_t* body,
                                             size_t length);

// Largest player request body, in bytes, that vireoflux_content_filter_rewrite_request reads.
size_t vireoflux_request_max_bytes(void);

// Most bytes vireoflux_content_filter_rewrite_request adds to a request body.
size_t vireoflux_request_max_growth(void);

// Returns true when the active snapshot marks player requests (`!vf-request no-ad-playback`,
// optionally `unless <option>`) for these `options` and `url` is
// https://www.youtube.com/youtubei/v1/player. NULL `filter` or `url` and non-UTF-8 input
// return false.
bool vireoflux_content_filter_request_applies(const VireofluxContentFilter* filter,
                                              const char* url,
                                              const char* options);

// Marks a player request body as playback without ads: inside
// `playbackContext.contentPlaybackContext`, `isInlinePlaybackNoAd` is inserted as true or a
// false value is replaced. On VIREOFLUX_RESPONSE_PRUNED, `out_buf` holds the new body and
// `*out_len` its length, at most `length + vireoflux_request_max_growth()`. Any other status
// means the caller must send the original body unchanged. `out_buf` must not overlap `body`.
VireofluxResponseStatus vireoflux_content_filter_rewrite_request(
    const VireofluxContentFilter* filter,
    const char* url,
    const char* options,
    const uint8_t* body,
    size_t length,
    uint8_t* out_buf,
    size_t out_cap,
    size_t* out_len);

// Applies the active snapshot's prune rules for `url` and `options` to an authorized TV
// response body (https://www.youtube.com/youtubei/v1/ endpoints named by the rules). Safe to
// call concurrently with readers and replacement. On VIREOFLUX_RESPONSE_PRUNED, `out_buf`
// holds the rewritten body and `*out_len` its length; the result is never longer than
// `length`, so `out_cap >= length` suffices. Any other status means the caller must deliver
// the original body unchanged. `body` and `out_buf` must either be the same pointer or not
// overlap; the same pointer with `out_cap >= length` rewrites the body in place, and any status
// other than VIREOFLUX_RESPONSE_PRUNED then leaves it untouched.
VireofluxResponseStatus vireoflux_content_filter_prune_response(
    const VireofluxContentFilter* filter,
    const char* url,
    const char* options,
    const uint8_t* body,
    size_t length,
    uint8_t* out_buf,
    size_t out_cap,
    size_t* out_len);

// Returns true when `url` is https://www.youtube.com/youtubei/v1/account/get_setting, the
// Settings page response that receives the fixed VireoFlux TV category. Independent of rule
// snapshots and of the FluxShield switch. NULL or non-UTF-8 input returns false.
bool vireoflux_settings_entry_applies(const char* url);

// Most bytes vireoflux_settings_entry_insert adds to a body.
size_t vireoflux_settings_entry_max_growth(void);

// Adds the fixed VireoFlux TV category as the first item of the TV Settings page, in the
// language of `locale` (a system locale such as "es-US"; NULL or unknown means English). On
// VIREOFLUX_RESPONSE_PRUNED (rewritten), `out_buf` holds the new body and `*out_len` its
// length, at most `length + vireoflux_settings_entry_max_growth()`. Any other status means the
// caller must deliver the original body unchanged. `out_buf` must not overlap `body`.
VireofluxResponseStatus vireoflux_settings_entry_insert(const char* url,
                                                        const char* locale,
                                                        const uint8_t* body,
                                                        size_t length,
                                                        uint8_t* out_buf,
                                                        size_t out_cap,
                                                        size_t* out_len);

// Returns true when the module carries at least one trust anchor for the signed
// rule channel (keys/rules-signing.pub). Without one, every manifest is rejected.
bool vireoflux_rules_channel_available(void);

// Verifies a signed rule manifest (at most 256 bytes) and its detached 64-byte
// Ed25519 signature against the packaged trust anchors. On success writes the
// rule generation, the exact rule byte length and the rule SHA-256 digest; the
// caller downloads exactly that many bytes and passes them with the digest to
// vireoflux_content_filter_replace. A manifest that announces a rule grammar
// newer than this module reads is rejected before any rule download, so the
// active rules stay in place. On failure the outputs are zeroed.
bool vireoflux_rules_manifest_verify(const uint8_t* manifest,
                                     size_t length,
                                     const uint8_t signature[64],
                                     uint64_t* out_generation,
                                     size_t* out_size,
                                     uint8_t out_sha256[32]);

// The caller must wait for readers and updates before destruction. NULL is valid.
void vireoflux_content_filter_destroy(VireofluxContentFilter* filter);

#ifdef __cplusplus
}
#endif
#endif
