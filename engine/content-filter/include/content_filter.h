#ifndef VIREOFLUX_CONTENT_FILTER_H_
#define VIREOFLUX_CONTENT_FILTER_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct VireofluxContentFilter VireofluxContentFilter;

// The caller verifies the SHA-256 of the complete UTF-8 snapshot first.
// Returns NULL for invalid input or if the snapshot exceeds its size budget.
VireofluxContentFilter* vireoflux_content_filter_create(const uint8_t* rules,
                                                       size_t length);

// Each string is a non-null, NUL-terminated UTF-8 string. Use an empty source
// URL if the initiator is unknown. Use an ABP resource type (e.g. "script",
// "xmlhttprequest", "subdocument") and the HTTP method (e.g. "GET").
// Invalid input allows the request. Calls can share a live handle concurrently.
bool vireoflux_content_filter_blocks(const VireofluxContentFilter* filter,
                                     const char* url,
                                     const char* source_url,
                                     const char* resource_type,
                                     const char* method);

// The caller must wait for readers before destroying a handle. NULL is valid.
void vireoflux_content_filter_destroy(VireofluxContentFilter* filter);

#ifdef __cplusplus
}
#endif
#endif
