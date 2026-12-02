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

    if text.lines().any(|line| {
        let trimmed = line.trim();
        !trimmed.starts_with('!')
            && (trimmed.contains("+js(")
                || trimmed.contains("#%#")
                || trimmed.contains("scriptlet"))
    }) {
        return None;
    }

    catch_unwind(|| {
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(
            text.to_owned(),
            ParseOptions {
                rule_types: RuleTypes::All,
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

const MAX_COSMETIC_SELECTORS: usize = 256;
const MAX_COSMETIC_SELECTOR_BYTES: usize = 256;
const MAX_COSMETIC_TOTAL_BYTES: usize = 16 * 1024;

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VireofluxCosmeticStatus {
    Ok = 0,
    Empty = 1,
    BufferTooSmall = 2,
    InvalidInput = 3,
    InternalError = 4,
}

/// Writes newline-delimited CSS hide selectors for `url` into `out_buf`.
///
/// # Safety
/// A non-null `filter` must be a live handle, `url` a NUL-terminated UTF-8 string,
/// `out_len` a valid writable pointer, and `out_buf` writable for `out_cap` bytes when `out_cap > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_cosmetic_selectors(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
    out_buf: *mut c_char,
    out_cap: usize,
    out_len: *mut usize,
) -> VireofluxCosmeticStatus {
    if !out_len.is_null() {
        // SAFETY: Caller provides writable out_len when non-null.
        unsafe { *out_len = 0 };
    }
    if filter.is_null() || url.is_null() || out_len.is_null() {
        return VireofluxCosmeticStatus::InvalidInput;
    }
    if out_cap > 0 && out_buf.is_null() {
        return VireofluxCosmeticStatus::InvalidInput;
    }

    // SAFETY: Caller guarantees live handle and NUL-terminated url.
    let (filter, url_res) = unsafe { (&*filter, CStr::from_ptr(url).to_str()) };
    let Ok(url_str) = url_res else {
        return VireofluxCosmeticStatus::InvalidInput;
    };

    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return VireofluxCosmeticStatus::InternalError;
        };
        let resources = active.engine.url_cosmetic_resources(url_str);
        let mut selectors: Vec<&str> = resources
            .hide_selectors
            .iter()
            .map(String::as_str)
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= MAX_COSMETIC_SELECTOR_BYTES
                    && !s.contains('\n')
                    && !s.contains('\r')
                    && !s.contains('\0')
                    && !s.contains('{')
                    && !s.contains('}')
            })
            .take(MAX_COSMETIC_SELECTORS)
            .collect();
        if selectors.is_empty() {
            return VireofluxCosmeticStatus::Empty;
        }
        selectors.sort_unstable();

        let mut total_bytes = 0usize;
        let mut accepted_count = 0usize;
        for sel in &selectors {
            let sep = usize::from(accepted_count > 0);
            let next = total_bytes + sep + sel.len();
            if next >= MAX_COSMETIC_TOTAL_BYTES {
                break;
            }
            total_bytes = next;
            accepted_count += 1;
        }
        if accepted_count == 0 {
            return VireofluxCosmeticStatus::Empty;
        }

        if total_bytes >= out_cap {
            // SAFETY: out_len is non-null and writable.
            unsafe { *out_len = total_bytes + 1 };
            return VireofluxCosmeticStatus::BufferTooSmall;
        }

        // SAFETY: out_cap > total_bytes >= 1 and out_buf is non-null and writable for out_cap bytes.
        let out_slice = unsafe { slice::from_raw_parts_mut(out_buf.cast::<u8>(), out_cap) };
        let mut cursor = 0usize;
        for (idx, sel) in selectors.iter().take(accepted_count).enumerate() {
            if idx > 0 {
                out_slice[cursor] = b'\n';
                cursor += 1;
            }
            let sb = sel.as_bytes();
            out_slice[cursor..cursor + sb.len()].copy_from_slice(sb);
            cursor += sb.len();
        }
        out_slice[cursor] = 0;
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = cursor };
        VireofluxCosmeticStatus::Ok
    }))
    .unwrap_or(VireofluxCosmeticStatus::InternalError)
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
    use super::{
        VireofluxContentFilter, vireoflux_content_filter_blocks,
        vireoflux_content_filter_cosmetic_selectors, vireoflux_content_filter_create,
        vireoflux_content_filter_destroy, vireoflux_content_filter_replace,
    };
    use std::ffi::CString;

    #[test]
    fn native_handle_can_be_shared_between_threads() {
        fn assert_thread_safe<T: Send + Sync>() {}
        assert_thread_safe::<VireofluxContentFilter>();
    }

    #[test]
    fn bundled_default_rules_verify_sha256_and_enforce_exceptions() {
        let rules = include_bytes!("../lists/default-rules.txt");
        let sha_hex = include_str!("../lists/default-rules.sha256").trim();
        assert_eq!(sha_hex.len(), 64);
        let mut digest = [0u8; 32];
        for (idx, slot) in digest.iter_mut().enumerate() {
            *slot = u8::from_str_radix(&sha_hex[idx * 2..idx * 2 + 2], 16).expect("valid hex");
        }

        let handle =
            unsafe { vireoflux_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr()) };
        assert!(!handle.is_null(), "bundled default-rules.txt must pass SHA-256 verification");

        let check = |url: &str, source: &str, kind: &str| -> bool {
            let c_url = CString::new(url).unwrap();
            let c_source = CString::new(source).unwrap();
            let c_kind = CString::new(kind).unwrap();
            let c_method = CString::new("GET").unwrap();
            unsafe {
                vireoflux_content_filter_blocks(
                    handle,
                    c_url.as_ptr(),
                    c_source.as_ptr(),
                    c_kind.as_ptr(),
                    c_method.as_ptr(),
                )
            }
        };

        assert!(check(
            "https://tracker.vireoflux.invalid/collect.js",
            "https://app.example.com/",
            "script",
        ));
        assert!(!check(
            "https://tracker.vireoflux.invalid/allowed/bootstrap.js",
            "https://app.example.com/",
            "script",
        ));
        assert!(check(
            "https://telemetry-beacon.vireoflux.invalid/event",
            "https://app.example.com/",
            "xmlhttprequest",
        ));
        assert!(!check(
            "https://telemetry-beacon.vireoflux.invalid/healthcheck.json",
            "https://app.example.com/",
            "xmlhttprequest",
        ));
        assert!(check(
            "https://redirect-hop.vireoflux.invalid/landing",
            "https://app.example.com/",
            "subdocument",
        ));
        assert!(check(
            "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
            "https://www.youtube.com/tv",
            "script",
        ));
        assert!(!check(
            "https://rr1---sn-4g5e6nsz.googlevideo.com/videoplayback",
            "https://www.youtube.com/tv",
            "media",
        ));
        assert!(!check(
            "https://accounts.google.com/ServiceLogin",
            "https://www.youtube.com/tv",
            "document",
        ));

        let mut bad_digest = digest;
        bad_digest[0] ^= 0xff;
        assert!(!unsafe {
            vireoflux_content_filter_replace(
                handle,
                2,
                rules.as_ptr(),
                rules.len(),
                bad_digest.as_ptr(),
            )
        });
        assert!(check(
            "https://tracker.vireoflux.invalid/collect.js",
            "https://app.example.com/",
            "script",
        ));

        let tv_url = CString::new("https://www.youtube.com/tv").unwrap();
        let mut css_buf = vec![0 as std::ffi::c_char; 1024];
        let mut out_len = 0usize;
        let status = unsafe {
            vireoflux_content_filter_cosmetic_selectors(
                handle,
                tv_url.as_ptr(),
                css_buf.as_mut_ptr(),
                css_buf.len(),
                &mut out_len,
            )
        };
        assert_eq!(status, super::VireofluxCosmeticStatus::Ok);
        assert!(out_len > 0);
        let css_str = unsafe { std::ffi::CStr::from_ptr(css_buf.as_ptr()) }
            .to_str()
            .unwrap();
        assert!(css_str.contains("ytlr-ad-slot-renderer"));
        assert!(!css_str.contains("ytlr-feed-nudge-renderer"));

        // Verify cosmetic exception (#@#) excludes `.vireoflux-exempted-slot`.
        let cosmetic_url = CString::new("https://cosmetic.vireoflux.invalid/watch").unwrap();
        let status_ex = unsafe {
            vireoflux_content_filter_cosmetic_selectors(
                handle,
                cosmetic_url.as_ptr(),
                css_buf.as_mut_ptr(),
                css_buf.len(),
                &mut out_len,
            )
        };
        assert_eq!(status_ex, super::VireofluxCosmeticStatus::Ok);
        let ex_str = unsafe { std::ffi::CStr::from_ptr(css_buf.as_ptr()) }
            .to_str()
            .unwrap();
        assert!(ex_str.contains(".vireoflux-ad-slot"));
        assert!(!ex_str.contains(".vireoflux-exempted-slot"));

        // Verify Empty on unmatched domain, BufferTooSmall on tiny buffer, InvalidInput on null.
        let other_url = CString::new("https://example.org/").unwrap();
        assert_eq!(
            unsafe {
                vireoflux_content_filter_cosmetic_selectors(
                    handle,
                    other_url.as_ptr(),
                    css_buf.as_mut_ptr(),
                    css_buf.len(),
                    &mut out_len,
                )
            },
            super::VireofluxCosmeticStatus::Empty
        );
        let mut tiny = [0 as std::ffi::c_char; 4];
        assert_eq!(
            unsafe {
                vireoflux_content_filter_cosmetic_selectors(
                    handle,
                    tv_url.as_ptr(),
                    tiny.as_mut_ptr(),
                    tiny.len(),
                    &mut out_len,
                )
            },
            super::VireofluxCosmeticStatus::BufferTooSmall
        );
        assert!(out_len > tiny.len());
        assert_eq!(
            unsafe {
                vireoflux_content_filter_cosmetic_selectors(
                    std::ptr::null(),
                    tv_url.as_ptr(),
                    css_buf.as_mut_ptr(),
                    css_buf.len(),
                    &mut out_len,
                )
            },
            super::VireofluxCosmeticStatus::InvalidInput
        );

        unsafe { vireoflux_content_filter_destroy(handle) };
    }
}
