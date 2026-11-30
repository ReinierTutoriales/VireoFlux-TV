use adblock::Engine;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use sha2::{Digest, Sha256};
use std::ffi::{CStr, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::slice;
use std::sync::{Mutex, RwLock};

const MAX_RULES_BYTES: usize = 2 * 1024 * 1024;
const MAX_RULE_LINES: usize = 50_000;

struct Snapshot {
    generation: u64,
    engine: Engine,
}

pub struct VireofluxContentFilter {
    update: Mutex<()>,
    active: RwLock<Snapshot>,
}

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
    // SAFETY: Both buffers are provided by the caller for this call.
    let Some(engine) = (unsafe { compile_snapshot(rules, length, expected_sha256) }) else {
        return ptr::null_mut();
    };
    Box::into_raw(Box::new(VireofluxContentFilter {
        update: Mutex::new(()),
        active: RwLock::new(Snapshot {
            generation: 1,
            engine,
        }),
    }))
}

/// Publishes a verified snapshot if its generation is newer than the active one.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// The buffers have the same requirements as in the constructor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_replace(
    filter: *const VireofluxContentFilter,
    generation: u64,
    rules: *const u8,
    length: usize,
    expected_sha256: *const u8,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    // Serialize compilers without blocking readers on verification or compilation.
    let Ok(_update) = filter.update.lock() else {
        return false;
    };
    let Ok(active) = filter.active.read() else {
        return false;
    };
    if generation <= active.generation {
        return false;
    }
    drop(active);

    // SAFETY: Both buffers are provided by the caller for this call.
    let Some(engine) = (unsafe { compile_snapshot(rules, length, expected_sha256) }) else {
        return false;
    };
    let Ok(mut active) = filter.active.write() else {
        return false;
    };
    let previous = std::mem::replace(&mut *active, Snapshot { generation, engine });
    drop(active);
    drop(previous);
    true
}

unsafe fn compile_snapshot(
    rules: *const u8,
    length: usize,
    expected_sha256: *const u8,
) -> Option<Engine> {
    if rules.is_null() || expected_sha256.is_null() || length > MAX_RULES_BYTES {
        return None;
    }
    // SAFETY: The caller provides readable storage for the specified length.
    let (bytes, expected) = unsafe {
        (
            slice::from_raw_parts(rules, length),
            slice::from_raw_parts(expected_sha256, 32),
        )
    };
    if Sha256::digest(bytes)[..] != *expected {
        return None;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return None;
    };
    if text.lines().take(MAX_RULE_LINES + 1).count() > MAX_RULE_LINES {
        return None;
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
        Engine::new_with_filter_set(filters)
    })
    .ok()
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
        let Ok(request) = Request::new(url, source_url, resource_type, method) else {
            return false;
        };
        filter
            .active
            .read()
            .is_ok_and(|active| active.engine.check_network_request(&request).should_block())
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
