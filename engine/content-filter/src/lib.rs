use adblock::Engine;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use sha2::{Digest, Sha256};
use std::ffi::{CStr, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::slice;

const MAX_RULES_BYTES: usize = 2 * 1024 * 1024;
const MAX_RULE_LINES: usize = 50_000;

pub struct VireofluxContentFilter(Engine);

/// Verifies a UTF-8 rule snapshot and builds its network matcher.
///
/// # Safety
/// Non-null `rules` and `expected_sha256` must reference `length` and 32 bytes
/// respectively. Both buffers must remain readable and unchanged for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_create(
    rules: *const u8,
    length: usize,
    expected_sha256: *const u8,
) -> *mut VireofluxContentFilter {
    if rules.is_null() || expected_sha256.is_null() || length > MAX_RULES_BYTES {
        return ptr::null_mut();
    }
    // SAFETY: The caller provides readable storage for the specified length.
    let (bytes, expected) = unsafe {
        (
            slice::from_raw_parts(rules, length),
            slice::from_raw_parts(expected_sha256, 32),
        )
    };
    if Sha256::digest(bytes)[..] != *expected {
        return ptr::null_mut();
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return ptr::null_mut();
    };
    if text.lines().take(MAX_RULE_LINES + 1).count() > MAX_RULE_LINES {
        return ptr::null_mut();
    }

    catch_unwind(|| {
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(
            text.to_owned(),
            ParseOptions {
                rule_types: RuleTypes::NetworkOnly,
                ..ParseOptions::default()
            },
        );
        Box::into_raw(Box::new(VireofluxContentFilter(
            Engine::new_with_filter_set(filters),
        )))
    })
    .unwrap_or(ptr::null_mut())
}

/// Returns whether the rule snapshot blocks the specified network request.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// Every non-null string must be readable and NUL-terminated for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_blocks(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
    source_url: *const c_char,
    resource_type: *const c_char,
    method: *const c_char,
) -> bool {
    if filter.is_null()
        || url.is_null()
        || source_url.is_null()
        || resource_type.is_null()
        || method.is_null()
    {
        return false;
    }

    // SAFETY: The caller keeps the handle and strings alive until this returns.
    let (filter, url, source_url, resource_type, method) = unsafe {
        (
            &*filter,
            CStr::from_ptr(url).to_str(),
            CStr::from_ptr(source_url).to_str(),
            CStr::from_ptr(resource_type).to_str(),
            CStr::from_ptr(method).to_str(),
        )
    };
    let (Ok(url), Ok(source_url), Ok(resource_type), Ok(method)) =
        (url, source_url, resource_type, method)
    else {
        return false;
    };

    catch_unwind(AssertUnwindSafe(|| {
        Request::new(url, source_url, resource_type, method)
            .is_ok_and(|request| filter.0.check_network_request(&request).should_block())
    }))
    .unwrap_or(false)
}

/// Releases the compiled snapshot.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// No other call may use it concurrently or after this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_destroy(filter: *mut VireofluxContentFilter) {
    if !filter.is_null() {
        // SAFETY: The caller transfers exclusive ownership of the live handle.
        drop(unsafe { Box::from_raw(filter) });
    }
}

#[cfg(test)]
mod tests {
    use super::VireofluxContentFilter;

    #[test]
    fn native_handle_can_be_shared_between_threads() {
        fn assert_thread_safe<T: Send + Sync>() {}
        assert_thread_safe::<VireofluxContentFilter>();
    }
}
