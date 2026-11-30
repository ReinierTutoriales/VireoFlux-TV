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

// The caller must wait for readers and updates before destruction. NULL is valid.
void vireoflux_content_filter_destroy(VireofluxContentFilter* filter);

#ifdef __cplusplus
}
#endif
#endif
