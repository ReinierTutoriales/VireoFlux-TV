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

// Returns true only for the TV endpoints whose bodies vireoflux_response_prune rewrites.
// NULL and non-UTF-8 input return false.
bool vireoflux_response_is_prunable_endpoint(const char* url);

// Maximum body length, in bytes, that vireoflux_response_prune rewrites.
size_t vireoflux_response_max_bytes(void);

// Removes ad-scheduling members and ad or promotional feed tiles from an authorized TV
// response body (https://www.youtube.com/youtubei/v1/player, /next and /browse only).
// Stateless and safe to call concurrently. On VIREOFLUX_RESPONSE_PRUNED, `out_buf` holds
// the rewritten body and `*out_len` its length; the result is never longer than `length`, so `out_cap >= length`
// suffices. Any other status means the caller must deliver the original body unchanged.
// `body` and `out_buf` must not overlap.
VireofluxResponseStatus vireoflux_response_prune(const char* url,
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
// vireoflux_content_filter_replace. On failure the outputs are zeroed.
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
