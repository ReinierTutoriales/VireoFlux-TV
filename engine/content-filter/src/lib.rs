mod channel;
mod codec;
mod domains;
mod request_policy;
mod response;
mod rotation;
mod settings_entry;
mod stream_policy;

use adblock::Engine;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use response::{Options, Plan, PruneRules};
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
    prune: PruneRules,
    /// Wait cap for streaming responses, from the `!vf-sabr` rule, if the snapshot has one.
    stream_backoff_cap: Option<u32>,
    /// Player request mark, from the `!vf-request` rules, if the snapshot has one.
    no_ad_playback: Option<request_policy::NoAdPlayback>,
    stream_start: Option<request_policy::StreamStart>,
}

impl Snapshot {
    fn new(generation: u64, compiled: Compiled) -> Self {
        let Compiled {
            engine,
            prune,
            stream_backoff_cap,
            no_ad_playback,
            stream_start,
        } = compiled;
        Self {
            generation,
            engine,
            prune,
            stream_backoff_cap,
            no_ad_playback,
            stream_start,
        }
    }
}

pub struct VireoplayContentFilter {
    update: Mutex<()>,
    active: RwLock<Snapshot>,
}

/// Verifies a UTF-8 rule snapshot and builds its network and cosmetic matcher.
///
/// # Safety
/// Non-null `rules` and `expected_sha256` must reference `length` and 32 bytes
/// respectively. Both buffers must remain readable and unchanged for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_create(
    rules: *const u8,
    length: usize,
    expected_sha256: *const u8,
) -> *mut VireoplayContentFilter {
    // SAFETY: Both buffers are provided by the caller for this call.
    let Some(compiled) = (unsafe { compile_snapshot(rules, length, expected_sha256) }) else {
        return ptr::null_mut();
    };
    // SAFETY: compile_snapshot checked the non-null 32-byte digest against these rules.
    let digest = unsafe { &*expected_sha256.cast::<[u8; 32]>() };
    let Some(generation) = channel::initial_generation(digest) else {
        return ptr::null_mut();
    };
    Box::into_raw(Box::new(VireoplayContentFilter {
        update: Mutex::new(()),
        active: RwLock::new(Snapshot::new(generation, compiled)),
    }))
}

/// Publishes a verified snapshot if its generation is newer than the active one.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// The buffers have the same requirements as in the constructor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_replace(
    filter: *const VireoplayContentFilter,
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
    let Some(compiled) = (unsafe { compile_snapshot(rules, length, expected_sha256) }) else {
        return false;
    };
    let Ok(mut active) = filter.active.write() else {
        return false;
    };
    let previous = std::mem::replace(&mut *active, Snapshot::new(generation, compiled));
    drop(active);
    drop(previous);
    true
}

/// Returns the active verified rule generation, or `0` if `filter` is null.
///
/// # Safety
/// When non-null, `filter` must be a live handle from `vireoplay_content_filter_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_generation(
    filter: *const VireoplayContentFilter,
) -> u64 {
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return 0;
    };
    filter.active.read().map_or(0, |active| active.generation)
}

unsafe fn compile_snapshot(
    rules: *const u8,
    length: usize,
    expected_sha256: *const u8,
) -> Option<Compiled> {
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
        // A malformed prune rule rejects the whole snapshot, like any invalid release.
        let prune = PruneRules::parse(text)?;
        let stream_backoff_cap = stream_policy::parse_cap(text)?;
        let no_ad_playback = request_policy::parse_rule(text)?;
        let stream_start = request_policy::parse_stream_start(text)?;
        domains::install();
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(
            text.to_owned(),
            ParseOptions {
                rule_types: RuleTypes::All,
                ..ParseOptions::default()
            },
        );
        Some(Compiled {
            engine: Engine::new_with_filter_set(filters),
            prune,
            stream_backoff_cap,
            no_ad_playback,
            stream_start,
        })
    })
    .ok()
    .flatten()
}

struct Compiled {
    engine: Engine,
    prune: PruneRules,
    stream_backoff_cap: Option<u32>,
    no_ad_playback: Option<request_policy::NoAdPlayback>,
    stream_start: Option<request_policy::StreamStart>,
}

/// Returns whether the rule snapshot blocks the specified network request.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// Every non-null string must be readable and NUL-terminated for the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_blocks(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    source_url: *const c_char,
    resource_type: *const c_char,
    method: *const c_char,
    response_options: *const c_char,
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
        // Only the ad endpoints and the stream start need to read the full options (up to 8 KiB).
        // SAFETY: The caller keeps the optional NUL-terminated string readable for the call.
        let options = || unsafe { optional_str(response_options).unwrap_or_default() };
        if request_policy::allows_ad_request(&request, source_url, options) {
            return false;
        }
        filter.active.read().is_ok_and(|active| {
            active.engine.check_network_request(&request).should_block()
                || active
                    .stream_start
                    .as_ref()
                    .is_some_and(|rule| rule.blocks(&request, source_url, options))
        })
    }))
    .unwrap_or(false)
}

const MAX_COSMETIC_SELECTORS: usize = 256;
const MAX_COSMETIC_SELECTOR_BYTES: usize = 256;
const MAX_COSMETIC_TOTAL_BYTES: usize = 16 * 1024;

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VireoplayCosmeticStatus {
    Ok = 0,
    Empty = 1,
    BufferTooSmall = 2,
    InvalidInput = 3,
    InternalError = 4,
}

unsafe fn write_validated_selectors<'a, I>(
    raw_selectors: I,
    out_buf: *mut c_char,
    out_cap: usize,
    out_len: *mut usize,
) -> VireoplayCosmeticStatus
where
    I: Iterator<Item = &'a str>,
{
    let mut selectors: Vec<&str> = raw_selectors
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
        return VireoplayCosmeticStatus::Empty;
    }
    selectors.sort_unstable();
    selectors.dedup();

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
        return VireoplayCosmeticStatus::Empty;
    }

    if total_bytes >= out_cap {
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = total_bytes + 1 };
        return VireoplayCosmeticStatus::BufferTooSmall;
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
    VireoplayCosmeticStatus::Ok
}

/// Writes newline-delimited CSS hide selectors for `url` into `out_buf`.
///
/// # Safety
/// A non-null `filter` must be a live handle, `url` a NUL-terminated UTF-8 string,
/// `out_len` a valid writable pointer, and `out_buf` writable for `out_cap` bytes when `out_cap > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_cosmetic_selectors(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    out_buf: *mut c_char,
    out_cap: usize,
    out_len: *mut usize,
) -> VireoplayCosmeticStatus {
    if !out_len.is_null() {
        // SAFETY: Caller provides writable out_len when non-null.
        unsafe { *out_len = 0 };
    }
    if filter.is_null() || url.is_null() || out_len.is_null() {
        return VireoplayCosmeticStatus::InvalidInput;
    }
    if out_cap > 0 && out_buf.is_null() {
        return VireoplayCosmeticStatus::InvalidInput;
    }

    // SAFETY: Caller guarantees live handle and NUL-terminated url.
    let (filter, url_res) = unsafe { (&*filter, CStr::from_ptr(url).to_str()) };
    let Ok(url_str) = url_res else {
        return VireoplayCosmeticStatus::InvalidInput;
    };

    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return VireoplayCosmeticStatus::InternalError;
        };
        let resources = active
            .engine
            .url_cosmetic_resources(url_str.split('#').next().unwrap_or(url_str));
        // SAFETY: out_buf/out_cap/out_len were validated above.
        unsafe {
            write_validated_selectors(
                resources.hide_selectors.iter().map(String::as_str),
                out_buf,
                out_cap,
                out_len,
            )
        }
    }))
    .unwrap_or(VireoplayCosmeticStatus::InternalError)
}

/// Releases the compiled snapshot.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
/// No other call may use it concurrently or after this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_destroy(filter: *mut VireoplayContentFilter) {
    if !filter.is_null() {
        // SAFETY: The caller transfers exclusive ownership of the live handle.
        drop(unsafe { Box::from_raw(filter) });
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VireoplayResponseStatus {
    Pruned = 0,
    Unchanged = 1,
    BufferTooSmall = 2,
    InvalidInput = 3,
    InternalError = 4,
    KeptByOption = 5,
    Unreadable = 6,
}

/// Reads an optional NUL-terminated UTF-8 string; NULL reads as empty.
///
/// # Safety
/// `text` must be NULL or NUL-terminated and readable for the call.
unsafe fn optional_str<'a>(text: *const c_char) -> Option<&'a str> {
    if text.is_null() {
        return Some("");
    }
    // SAFETY: Caller guarantees a NUL-terminated string.
    unsafe { CStr::from_ptr(text) }.to_str().ok()
}

/// Reports whether the active snapshot has a prune rule for `url` with these `options`,
/// so the engine buffers only responses it may rewrite.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` must be NULL or NUL-terminated;
/// `options` must be NULL or a NUL-terminated comma-separated option list.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_response_applies(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    options: *const c_char,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    if url.is_null() {
        return false;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return false;
    };
    catch_unwind(AssertUnwindSafe(|| {
        filter
            .active
            .read()
            .is_ok_and(|active| active.prune.applies(url, &Options::parse(options)))
    }))
    .unwrap_or(false)
}

/// Maximum body length, in bytes, that [`vireoplay_content_filter_prune_response`] rewrites.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_response_max_bytes() -> usize {
    response::MAX_RESPONSE_BYTES
}

/// Applies the active snapshot's prune rules for `url` and `options` to a response body.
///
/// On `Pruned`, `out_buf` holds the rewritten body and `*out_len` its length. The result is
/// never longer than `length`, so `out_cap >= length` always suffices. Every other status
/// means the caller must deliver the original body unchanged: `Unchanged` when nothing matched,
/// `KeptByOption` when nothing matched and `ads.fast-forward` keeps the ads, `Unreadable` when
/// the body is malformed or too deep. Passing `out_buf == body` with
/// `out_cap >= length` rewrites the body in place, without a second buffer; any status other
/// than `Pruned` then leaves it untouched.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` must be a NUL-terminated UTF-8 string,
/// `options` NULL or NUL-terminated, `body` readable for `length` bytes, `out_len` writable,
/// and `out_buf` writable for `out_cap` bytes when `out_cap > 0`. `body` and `out_buf` must
/// either be the same pointer or not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_prune_response(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    options: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireoplayResponseStatus {
    if !out_len.is_null() {
        // SAFETY: Caller provides writable out_len when non-null.
        unsafe { *out_len = 0 };
    }
    // SAFETY: The caller keeps the handle live for this call.
    let filter = unsafe { filter.as_ref() };
    if filter.is_none() || url.is_null() || out_len.is_null() || (length > 0 && body.is_null()) {
        return VireoplayResponseStatus::InvalidInput;
    }
    if out_cap > 0 && out_buf.is_null() {
        return VireoplayResponseStatus::InvalidInput;
    }
    let in_place = length > 0 && ptr::eq(out_buf.cast_const(), body);
    if in_place && out_cap < length {
        return VireoplayResponseStatus::InvalidInput;
    }
    if length > response::MAX_RESPONSE_BYTES {
        return VireoplayResponseStatus::Unchanged;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url_str), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return VireoplayResponseStatus::InvalidInput;
    };
    let input: &[u8] = if length == 0 {
        &[]
    } else {
        // SAFETY: body is non-null and readable for length bytes.
        unsafe { slice::from_raw_parts(body, length) }
    };

    catch_unwind(AssertUnwindSafe(|| {
        let Some(filter) = filter else {
            return VireoplayResponseStatus::InvalidInput;
        };
        let Ok(active) = filter.active.read() else {
            return VireoplayResponseStatus::InternalError;
        };
        let plan = active.prune.plan(url_str, &Options::parse(options), input);
        if let Some(rule) = &active.no_ad_playback {
            rule.observe_response(url_str, input, matches!(plan, Plan::Remove(_)));
        }
        let removals = match plan {
            Plan::Remove(removals) => removals,
            Plan::Nothing => return VireoplayResponseStatus::Unchanged,
            Plan::KeptByOption => return VireoplayResponseStatus::KeptByOption,
            Plan::Unreadable => return VireoplayResponseStatus::Unreadable,
        };
        let rewritten_len = removals.output_len(input.len());
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireoplayResponseStatus::BufferTooSmall;
        }
        if in_place {
            // SAFETY: out_buf is the body pointer, writable for out_cap >= length bytes, and
            // `input` is not used past the plan above.
            let buf = unsafe { slice::from_raw_parts_mut(out_buf, length) };
            // compact checks the ranges before its first write, so a refusal leaves the body
            // untouched, and on success it returns exactly `rewritten_len`.
            return match removals.compact(buf) {
                Some(_) => VireoplayResponseStatus::Pruned,
                None => VireoplayResponseStatus::InternalError,
            };
        }
        if rewritten_len > 0 {
            // SAFETY: out_buf is non-null (out_cap > 0), writable for out_cap >= rewritten_len
            // bytes and, per the contract, does not overlap `body`.
            let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
            removals.write_kept(input, out);
        }
        VireoplayResponseStatus::Pruned
    }))
    .unwrap_or(VireoplayResponseStatus::InternalError)
}

/// Largest streaming response, in bytes, that [`vireoplay_content_filter_stream_rewrite`]
/// inspects. The caller buffers only responses that declare a length up to this size.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_stream_policy_max_bytes() -> usize {
    stream_policy::MAX_STREAM_POLICY_BYTES
}

/// Reports whether the active snapshot caps streaming waits and `url` is a streaming request
/// (`https://*.googlevideo.com/videoplayback?...sabr=1...`) whose small response may carry one.
///
/// # Safety
/// A non-null `filter` must be a live handle and `url` NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_stream_applies(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    if url.is_null() {
        return false;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return false;
    };
    catch_unwind(AssertUnwindSafe(|| {
        filter.active.read().is_ok_and(|active| {
            active.stream_backoff_cap.is_some() && stream_policy::is_stream_url(url)
        })
    }))
    .unwrap_or(false)
}

/// Lowers next-request waits above the active snapshot's cap in a streaming response body, in
/// place, without changing its length. Returns true when the body changed; on false, including
/// any input it cannot read, the body is untouched.
///
/// # Safety
/// A non-null `filter` must be a live handle, `url` NULL or a NUL-terminated string, and `body`
/// readable and writable for `length` bytes, with no other access during the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_stream_rewrite(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    body: *mut u8,
    length: usize,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    if url.is_null()
        || body.is_null()
        || length == 0
        || length > stream_policy::MAX_STREAM_POLICY_BYTES
    {
        return false;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return false;
    };
    // SAFETY: body is non-null, writable for length bytes and not accessed elsewhere meanwhile.
    let body = unsafe { slice::from_raw_parts_mut(body, length) };
    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return false;
        };
        let capped = match active.stream_backoff_cap {
            Some(cap) if stream_policy::is_stream_url(url) => stream_policy::cap_backoff(body, cap),
            _ => false,
        };
        if capped && let Some(rule) = &active.no_ad_playback {
            rule.observe_wait();
        }
        capped
    }))
    .unwrap_or(false)
}

/// Largest request body, in bytes, that [`vireoplay_content_filter_rewrite_request`] inspects.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_request_max_bytes() -> usize {
    request_policy::MAX_REQUEST_BYTES
}

/// Most bytes [`vireoplay_content_filter_rewrite_request`] adds to a request body.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_request_max_growth() -> usize {
    request_policy::MAX_GROWTH
}

/// Reports whether the active snapshot marks player requests with these `options` and `url` is
/// an endpoint that starts a playback, so the engine reads only request bodies it may rewrite.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` and `options` must be NULL or
/// NUL-terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_request_applies(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    options: *const c_char,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    if url.is_null() {
        return false;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return false;
    };
    catch_unwind(AssertUnwindSafe(|| {
        request_policy::applies(url)
            && filter.active.read().is_ok_and(|active| {
                active
                    .no_ad_playback
                    .as_ref()
                    .is_some_and(|rule| rule.active(&Options::parse(options)))
            })
    }))
    .unwrap_or(false)
}

/// Marks a player request body as playback without ads, when the active snapshot enables it for
/// these `options`: with `isInlinePlaybackNoAd`, or with the fallback form in use.
///
/// On `Pruned` (rewritten), `out_buf` holds the new body and `*out_len` its length, at most
/// `length + vireoplay_request_max_growth()`. Every other status means the caller must send the
/// original body unchanged.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` must be a NUL-terminated string, `options`
/// NULL or NUL-terminated, `body` readable for `length` bytes, `out_len` writable, and `out_buf`
/// writable for `out_cap` bytes without overlapping `body`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_rewrite_request(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
    options: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireoplayResponseStatus {
    if out_len.is_null() {
        return VireoplayResponseStatus::InvalidInput;
    }
    // SAFETY: out_len is non-null and writable.
    unsafe { *out_len = 0 };
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return VireoplayResponseStatus::InvalidInput;
    };
    if url.is_null() || body.is_null() || length == 0 || out_buf.is_null() {
        return VireoplayResponseStatus::InvalidInput;
    }
    if ptr::eq(out_buf.cast_const(), body)
        || (out_buf.cast_const() < body.wrapping_add(length)
            && body < out_buf.cast_const().wrapping_add(out_cap))
    {
        return VireoplayResponseStatus::InvalidInput;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return VireoplayResponseStatus::InvalidInput;
    };
    if length > request_policy::MAX_REQUEST_BYTES {
        return VireoplayResponseStatus::Unchanged;
    }
    // SAFETY: body is non-null and readable for length bytes.
    let input = unsafe { slice::from_raw_parts(body, length) };
    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return VireoplayResponseStatus::InternalError;
        };
        let Some(edit) = active
            .no_ad_playback
            .as_ref()
            .filter(|rule| rule.active(&Options::parse(options)))
            .and_then(|rule| rule.mark(url, input))
        else {
            return VireoplayResponseStatus::Unchanged;
        };
        let rewritten_len = edit.output_len(length);
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireoplayResponseStatus::BufferTooSmall;
        }
        // SAFETY: out_buf is writable for out_cap >= rewritten_len bytes and does not overlap.
        let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
        edit.write(input, out);
        VireoplayResponseStatus::Pruned
    }))
    .unwrap_or(VireoplayResponseStatus::InternalError)
}

/// Tells the active snapshot that the server answered the request to `url` with an error, which
/// the engine never passes to [`vireoplay_content_filter_prune_response`].
///
/// # Safety
/// A non-null `filter` must be a live handle and `url` NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_request_failed(
    filter: *const VireoplayContentFilter,
    url: *const c_char,
) {
    // SAFETY: The caller keeps the handle live and the string readable for this call.
    let (Some(filter), Some(url)) = (unsafe { (filter.as_ref(), optional_str(url)) }) else {
        return;
    };
    // A failed update of the rotation leaves the request form as it was.
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if let Ok(active) = filter.active.read()
            && let Some(rule) = &active.no_ad_playback
        {
            rule.observe_error(url);
        }
    }));
}

/// Forms of the no-ads request mark rejected since the active snapshot loaded; 0 while the first
/// one is in use or if `filter` is null.
///
/// # Safety
/// A non-null `filter` must be a live handle from the matching constructor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_content_filter_rejected_forms(
    filter: *const VireoplayContentFilter,
) -> usize {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return 0;
    };
    filter.active.read().map_or(0, |active| {
        active
            .no_ad_playback
            .as_ref()
            .map_or(0, request_policy::NoAdPlayback::rejected_forms)
    })
}

/// Reports whether `url` is the TV settings endpoint that receives the VireoPlayTV category.
/// Independent of rule snapshots and of the FluxShield switch.
///
/// # Safety
/// `url` must be NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_settings_entry_applies(url: *const c_char) -> bool {
    if url.is_null() {
        return false;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return false;
    };
    catch_unwind(|| settings_entry::applies(url)).unwrap_or(false)
}

/// Most bytes [`vireoplay_settings_entry_insert`] adds to a body.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_settings_entry_max_growth() -> usize {
    settings_entry::MAX_ENTRY_LEN + 1
}

/// Adds the fixed VireoPlayTV category as the first item of the TV Settings page, in the
/// language of `locale` (a system locale such as `es-US`; NULL or unknown means English).
///
/// On `Pruned` (rewritten), `out_buf` holds the new body and `*out_len` its length, at most
/// `length + vireoplay_settings_entry_max_growth()`. Every other status means the caller must
/// deliver the original body unchanged.
///
/// # Safety
/// `url` must be a NUL-terminated string, `locale` NULL or a NUL-terminated string, `body`
/// readable for `length` bytes, `out_len`
/// writable, and `out_buf` writable for `out_cap` bytes without overlapping `body`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_settings_entry_insert(
    url: *const c_char,
    locale: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireoplayResponseStatus {
    if out_len.is_null() {
        return VireoplayResponseStatus::InvalidInput;
    }
    // SAFETY: out_len is non-null and writable.
    unsafe { *out_len = 0 };
    if url.is_null() || body.is_null() || length == 0 || out_buf.is_null() {
        return VireoplayResponseStatus::InvalidInput;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return VireoplayResponseStatus::InvalidInput;
    };
    if length > response::MAX_RESPONSE_BYTES {
        return VireoplayResponseStatus::Unchanged;
    }
    // SAFETY: body is non-null and readable for length bytes.
    let input = unsafe { slice::from_raw_parts(body, length) };
    if ptr::eq(out_buf.cast_const(), body)
        || (out_buf.cast_const() < body.wrapping_add(length)
            && body < out_buf.cast_const().wrapping_add(out_cap))
    {
        return VireoplayResponseStatus::InvalidInput;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let Some((point, non_empty)) = settings_entry::insertion_point(url, input) else {
            return VireoplayResponseStatus::Unchanged;
        };
        // SAFETY: locale is NULL or NUL-terminated per the contract.
        let entry = settings_entry::entry(unsafe { optional_str(locale) }.unwrap_or(""));
        let rewritten_len = settings_entry::output_len(length, entry, non_empty);
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireoplayResponseStatus::BufferTooSmall;
        }
        // SAFETY: out_buf is writable for out_cap >= rewritten_len bytes and does not overlap.
        let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
        settings_entry::write(input, entry, point, non_empty, out);
        VireoplayResponseStatus::Pruned
    }))
    .unwrap_or(VireoplayResponseStatus::InternalError)
}

/// Returns `true` when the module carries at least one trust anchor for the signed rule channel.
#[unsafe(no_mangle)]
pub extern "C" fn vireoplay_rules_channel_available() -> bool {
    catch_unwind(|| !channel::packaged_anchors().is_empty()).unwrap_or(false)
}

/// Verifies a signed rule manifest against the packaged trust anchors.
///
/// On success writes the generation, the exact rule byte length and the rule SHA-256 digest,
/// which the caller then passes to [`vireoplay_content_filter_replace`] with the rule text.
/// On failure the outputs are zeroed.
///
/// # Safety
/// `manifest` must be readable for `length` bytes, `signature` for 64 bytes, `out_generation`
/// and `out_size` writable, and `out_sha256` writable for 32 bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoplay_rules_manifest_verify(
    manifest: *const u8,
    length: usize,
    signature: *const u8,
    out_generation: *mut u64,
    out_size: *mut usize,
    out_sha256: *mut u8,
) -> bool {
    if out_generation.is_null() || out_size.is_null() || out_sha256.is_null() {
        return false;
    }
    // SAFETY: The caller provides writable outputs.
    unsafe {
        *out_generation = 0;
        *out_size = 0;
        ptr::write_bytes(out_sha256, 0, 32);
    }
    if manifest.is_null() || signature.is_null() || length > channel::MAX_MANIFEST_BYTES {
        return false;
    }
    // SAFETY: Both buffers are readable for the stated lengths during this call.
    let (manifest, signature) = unsafe {
        (
            slice::from_raw_parts(manifest, length),
            &*signature.cast::<[u8; 64]>(),
        )
    };
    let verified = catch_unwind(|| {
        channel::verify(
            manifest,
            signature,
            &channel::packaged_anchors(),
            MAX_RULES_BYTES,
        )
    });
    let Ok(Some(parsed)) = verified else {
        return false;
    };
    // SAFETY: The caller provides writable outputs.
    unsafe {
        *out_generation = parsed.generation;
        *out_size = parsed.size;
        ptr::copy_nonoverlapping(parsed.sha256.as_ptr(), out_sha256, 32);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::{
        VireoplayContentFilter, VireoplayResponseStatus, vireoplay_content_filter_blocks,
        vireoplay_content_filter_cosmetic_selectors, vireoplay_content_filter_create,
        vireoplay_content_filter_destroy, vireoplay_content_filter_generation,
        vireoplay_content_filter_prune_response, vireoplay_content_filter_rejected_forms,
        vireoplay_content_filter_replace, vireoplay_content_filter_request_applies,
        vireoplay_content_filter_request_failed, vireoplay_content_filter_response_applies,
        vireoplay_content_filter_rewrite_request, vireoplay_content_filter_stream_applies,
        vireoplay_content_filter_stream_rewrite, vireoplay_request_max_bytes,
        vireoplay_request_max_growth, vireoplay_response_max_bytes,
        vireoplay_rules_channel_available, vireoplay_rules_manifest_verify,
    };
    use sha2::{Digest, Sha256};
    use std::ffi::{CStr, CString};
    use std::ptr;

    #[test]
    fn empty_domain_entries_do_not_match_unrelated_sources() {
        super::domains::install();
        let mut filters = super::FilterSet::new(false);
        filters.add_filter_list(
            "||include.test^$domain=|site.test\n||exclude.test^$domain=~|~site.test\n||empty.test^$domain=".to_owned(),
            super::ParseOptions::default(),
        );
        let engine = super::Engine::new_with_filter_set(filters);
        let blocked = |url, source| {
            let req = super::Request::new(url, source, "script", "GET").unwrap();
            engine.check_network_request(&req).should_block()
        };
        for source in ["", "https://other.test", "https://site.test"] {
            let site = source == "https://site.test";
            assert_eq!(blocked("https://include.test/", source), site);
            assert_eq!(blocked("https://exclude.test/", source), !site);
            assert!(!blocked("https://empty.test/", source));
        }
    }

    #[test]
    fn rules_channel_ffi_rejects_releases_not_signed_by_a_packaged_anchor() {
        // Every key line in keys/rules-signing.pub must parse: a malformed line would be
        // skipped silently and leave TVs without the owner's trust anchor.
        let key_lines = include_str!("../keys/rules-signing.pub")
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .count();
        assert!(key_lines > 0, "the owner trust anchor is missing");
        assert_eq!(crate::channel::packaged_anchors().len(), key_lines);
        assert!(vireoplay_rules_channel_available());
        // The fixture is signed with a test key that is not packaged, so it must be rejected.
        let manifest = include_bytes!("../tests/fixtures/channel/rules.manifest");
        let signature = include_bytes!("../tests/fixtures/channel/rules.manifest.sig");
        let (mut generation, mut size, mut sha) = (7u64, 7usize, [7u8; 32]);
        // SAFETY: All buffers are live locals of the stated sizes.
        let ok = unsafe {
            vireoplay_rules_manifest_verify(
                manifest.as_ptr(),
                manifest.len(),
                signature.as_ptr(),
                &mut generation,
                &mut size,
                sha.as_mut_ptr(),
            )
        };
        assert!(!ok);
        assert_eq!((generation, size, sha), (0, 0, [0u8; 32]));
        // SAFETY: Null outputs are rejected before any write.
        assert!(!unsafe {
            vireoplay_rules_manifest_verify(
                manifest.as_ptr(),
                manifest.len(),
                signature.as_ptr(),
                ptr::null_mut(),
                &mut size,
                sha.as_mut_ptr(),
            )
        });
    }

    #[test]
    fn native_handle_can_be_shared_between_threads() {
        fn assert_thread_safe<T: Send + Sync>() {}
        assert_thread_safe::<VireoplayContentFilter>();
    }

    #[test]
    fn bundled_production_rules_verify_sha256_and_filter_pagead() {
        let rules = include_bytes!("../lists/default-rules.txt");
        let sha_hex = include_str!("../lists/default-rules.sha256").trim();
        assert_eq!(sha_hex.len(), 64);
        let mut digest = [0u8; 32];
        for (idx, slot) in digest.iter_mut().enumerate() {
            *slot = u8::from_str_radix(&sha_hex[idx * 2..idx * 2 + 2], 16).expect("valid hex");
        }

        let handle = unsafe {
            vireoplay_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(
            !handle.is_null(),
            "bundled default-rules.txt must pass SHA-256 verification"
        );
        let generation = unsafe { vireoplay_content_filter_generation(handle) };
        assert!(generation > 1);
        for stale in [1, generation - 1, generation] {
            assert!(!unsafe {
                vireoplay_content_filter_replace(
                    handle,
                    stale,
                    rules.as_ptr(),
                    rules.len(),
                    digest.as_ptr(),
                )
            });
        }
        let text = std::str::from_utf8(rules).expect("UTF-8 rules");
        assert!(
            !text.contains(".invalid") && !text.contains("vireoplay-"),
            "verification fixtures must stay in tests/fixtures, not the packaged rules"
        );
        for (url, resource_type, method, expected_block) in [
            (
                c"https://xdoubleclick.net.doubleclick.net/p",
                c"script",
                c"GET",
                true,
            ),
            (
                c"https://xdoubleclick.net.doubleclick.net.xdoubleclick.net/p",
                c"script",
                c"GET",
                false,
            ),
            (c"https://xdoubleclick.net/p", c"script", c"GET", false),
            (
                c"https://xdoubleclick.net.invalid/doubleclick.net/p",
                c"script",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/pagead/adview?x=1",
                c"image",
                c"GET",
                true,
            ),
            (
                c"https://www.youtube.com/pagead/viewthroughconversion/123",
                c"xmlhttprequest",
                c"GET",
                true,
            ),
            (
                c"https://www.youtube.com/pagead/adview?x=1",
                c"media",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/pageadother/adview",
                c"image",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/youtubei/v1/player",
                c"xmlhttprequest",
                c"POST",
                false,
            ),
            (
                c"https://rr1---sn-x.googlevideo.com/videoplayback?sabr=1",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://www.google.com/pagead-help/a",
                c"image",
                c"GET",
                false,
            ),
            (
                c"https://accounts.google.com/pagead/a",
                c"image",
                c"GET",
                false,
            ),
            (
                c"https://www.gstatic.com/cv/js/sender/v1/cast_sender.js",
                c"script",
                c"GET",
                false,
            ),
            (
                c"https://fonts.gstatic.com/s/roboto/a.woff2",
                c"font",
                c"GET",
                false,
            ),
            (
                c"https://i.ytimg.com/vi/a/hqdefault.jpg",
                c"image",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/redirect?q=google.com/pagead/a",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/api/stats/watchtime?cpn=a",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/generate_204?a=1",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://play.google.com/store/apps",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/api/stats/playback?cpn=a",
                c"xmlhttprequest",
                c"GET",
                false,
            ),
            (
                c"https://www.youtube.com/api/stats/qoe?cpn=a",
                c"xmlhttprequest",
                c"GET",
                true,
            ),
        ] {
            let blocked = unsafe {
                vireoplay_content_filter_blocks(
                    handle,
                    url.as_ptr(),
                    c"https://www.youtube.com".as_ptr(),
                    resource_type.as_ptr(),
                    method.as_ptr(),
                    ptr::null(),
                )
            };
            assert_eq!(blocked, expected_block, "{url:?} as {resource_type:?}");
        }
        for sample in include_str!("../tests/fixtures/network-coverage.tsv").lines() {
            let (resource_type, url) = sample.split_once('\t').expect("invalid network sample");
            let resource_type = CString::new(resource_type).unwrap();
            let url = CString::new(url).unwrap();
            assert!(
                unsafe {
                    vireoplay_content_filter_blocks(
                        handle,
                        url.as_ptr(),
                        c"https://www.youtube.com".as_ptr(),
                        resource_type.as_ptr(),
                        c"GET".as_ptr(),
                        ptr::null(),
                    )
                },
                "{sample}"
            );
        }
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn tv_init_requires_complete_ad_parameters_in_any_order() {
        let handle = default_handle();
        let blocks = |query: &str, options: &CStr| {
            let url =
                CString::new(format!("https://rr1.googlevideo.com/initplayback?{query}")).unwrap();
            // SAFETY: All inputs live through this synchronous call.
            unsafe {
                vireoplay_content_filter_blocks(
                    handle,
                    url.as_ptr(),
                    c"https://www.youtube.com/tv".as_ptr(),
                    c"xmlhttprequest".as_ptr(),
                    c"GET".as_ptr(),
                    options.as_ptr(),
                )
            }
        };
        for query in [
            "source=youtube&c=TVHTML5&oad=3200",
            "source=youtube&oad=1&c=TVHTML5",
            "c=TVHTML5&source=youtube&oad=1",
            "c=TVHTML5&oad=1&source=youtube",
            "oad=1&source=youtube&c=TVHTML5",
            "oeis=1&oad=1&c=TVHTML5&x=y&source=youtube&z=1",
            // Any value counts: zero, empty, lists, encoded lists, decimals and negatives.
            "source=youtube&c=TVHTML5&oad=0",
            "source=youtube&c=TVHTML5&oad=",
            "oad=&c=TVHTML5&source=youtube",
            "source=youtube&c=TVHTML5&oad=3200,1500",
            "oad=3200%2C1500&source=youtube&c=TVHTML5",
            "c=TVHTML5&oad=0,1500&source=youtube",
            "source=youtube&oad=0%2C1500&c=TVHTML5",
            "source=youtube&c=TVHTML5&oad=3200.5",
            "source=youtube&c=TVHTML5&oad=-1#t=1",
        ] {
            assert!(blocks(query, c""), "{query}");
            assert!(!blocks(query, c"ads.fast-forward"));
        }
        for query in [
            "source=youtube&c=TVHTML5&notoad=1",
            "source=youtube&c=TVHTML5&road=1",
            "source=youtube&c=TVHTML5&oadx=1",
            "source=youtube&c=TVHTML5&oad",
            "source=youtube&c=TVHTML5_SIMPLY&oad=1",
            "source=youtube&c=TVHTML5&x=1#&oad=1",
            "source=youtube&c=WEB&oad=1",
            "source=youtube&c=TVHTML5",
        ] {
            assert!(!blocks(query, c""), "{query}");
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn fast_forward_only_allows_ad_requests_from_youtube() {
        let rules = b"||youtube.com/youtubei/v1/player/ad_break\n\
                      ||youtube.com/get_midroll_info\n\
                      ||googlevideo.com/initplayback^$important\n\
                      ||youtube.com/pagead/\n\
                      ||other.test/youtubei/v1/player/ad_break\n";
        let digest = Sha256::digest(rules);
        let handle = unsafe {
            vireoplay_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(!handle.is_null());
        let tv = c"https://www.youtube.com";
        let fast_forward = c"feed.shorts,ads.fast-forward";
        let blocks = |url: &CStr, source: &CStr, options: &CStr| unsafe {
            vireoplay_content_filter_blocks(
                handle,
                url.as_ptr(),
                source.as_ptr(),
                c"xmlhttprequest".as_ptr(),
                c"GET".as_ptr(),
                options.as_ptr(),
            )
        };

        for url in [
            c"https://www.youtube.com/youtubei/v1/player/ad_break?x=1",
            c"https://www.youtube.com/get_midroll_info?ei=x&m_pos=0",
            c"https://r1.googlevideo.com/initplayback?x=1&oad=1",
            c"https://r1.googlevideo.com/initplayback?oad=1",
        ] {
            assert!(blocks(url, tv, c""));
            assert!(blocks(url, tv, c"ads.fast-forward-extra"));
            assert!(blocks(url, tv, c"ads.fast-forward,bad!"));
            assert!(blocks(url, c"https://youtube.com.other.test", fast_forward));
            assert!(!blocks(url, tv, fast_forward));
        }
        for url in [
            c"https://r1.googlevideo.com/initplayback?x=1#&oad=1",
            c"https://r1.googlevideo.com/initplayback?notoad=1",
            c"https://other.test/youtubei/v1/player/ad_break",
            c"https://www.youtube.com/pagead/adview",
        ] {
            assert!(blocks(url, tv, fast_forward), "{url:?}");
        }
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn verification_fixtures_cover_exceptions_and_cosmetics() {
        let rules = include_bytes!("../tests/fixtures/verification-rules.txt");
        let sha_hex = include_str!("../tests/fixtures/verification-rules.sha256").trim();
        let digest = Sha256::digest(rules);
        assert_eq!(
            sha_hex,
            digest
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            "fixture SHA-256 file is stale"
        );
        let handle = unsafe {
            vireoplay_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(!handle.is_null());

        let check = |url: &str, source: &str, kind: &str| -> bool {
            let c_url = CString::new(url).unwrap();
            let c_source = CString::new(source).unwrap();
            let c_kind = CString::new(kind).unwrap();
            let c_method = CString::new("GET").unwrap();
            unsafe {
                vireoplay_content_filter_blocks(
                    handle,
                    c_url.as_ptr(),
                    c_source.as_ptr(),
                    c_kind.as_ptr(),
                    c_method.as_ptr(),
                    ptr::null(),
                )
            }
        };

        assert!(check(
            "https://tracker.vireoplay.invalid/collect.js",
            "https://app.example.com/",
            "script",
        ));
        assert!(!check(
            "https://tracker.vireoplay.invalid/allowed/bootstrap.js",
            "https://app.example.com/",
            "script",
        ));
        assert!(check(
            "https://telemetry-beacon.vireoplay.invalid/event",
            "https://app.example.com/",
            "xmlhttprequest",
        ));
        assert!(!check(
            "https://telemetry-beacon.vireoplay.invalid/healthcheck.json",
            "https://app.example.com/",
            "xmlhttprequest",
        ));
        assert!(check(
            "https://redirect-hop.vireoplay.invalid/landing",
            "https://app.example.com/",
            "subdocument",
        ));
        let mut css_buf = vec![0 as std::ffi::c_char; 2048];
        let mut out_len = 0usize;
        // Verify cosmetic exception (#@#) excludes `.vireoplay-exempted-slot`.
        let cosmetic_url = CString::new("https://cosmetic.vireoplay.invalid/watch").unwrap();
        let status_ex = unsafe {
            vireoplay_content_filter_cosmetic_selectors(
                handle,
                cosmetic_url.as_ptr(),
                css_buf.as_mut_ptr(),
                css_buf.len(),
                &mut out_len,
            )
        };
        assert_eq!(status_ex, super::VireoplayCosmeticStatus::Ok);
        let ex_str = unsafe { std::ffi::CStr::from_ptr(css_buf.as_ptr()) }
            .to_str()
            .unwrap();
        assert!(ex_str.contains(".vireoplay-ad-slot"));
        assert!(!ex_str.contains(".vireoplay-exempted-slot"));

        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn replace_publishes_only_newer_generations() {
        let gen1 = b"||ads.tv.test^\n";
        let gen1_sha = Sha256::digest(gen1);
        let handle = unsafe {
            vireoplay_content_filter_create(gen1.as_ptr(), gen1.len(), gen1_sha.as_ptr())
        };
        assert!(!handle.is_null());
        assert_eq!(unsafe { vireoplay_content_filter_generation(handle) }, 1);
        let blocks = |url: &str| -> bool {
            let (u, s, k, m) = (
                CString::new(url).unwrap(),
                CString::new("https://tv.test/watch").unwrap(),
                CString::new("script").unwrap(),
                CString::new("GET").unwrap(),
            );
            unsafe {
                vireoplay_content_filter_blocks(
                    handle,
                    u.as_ptr(),
                    s.as_ptr(),
                    k.as_ptr(),
                    m.as_ptr(),
                    ptr::null(),
                )
            }
        };
        assert!(blocks("https://ads.tv.test/sdk.js"));

        let gen2 = b"||beacon.tv.test^\n";
        let gen2_sha = Sha256::digest(gen2);
        let replace = |generation: u64, sha: &[u8]| unsafe {
            vireoplay_content_filter_replace(
                handle,
                generation,
                gen2.as_ptr(),
                gen2.len(),
                sha.as_ptr(),
            )
        };
        // A wrong digest or a generation that is not newer leaves the active rules in place.
        assert!(!replace(2, &gen1_sha));
        assert!(!replace(1, &gen2_sha));
        assert_eq!(unsafe { vireoplay_content_filter_generation(handle) }, 1);
        assert!(replace(2, &gen2_sha));
        assert_eq!(unsafe { vireoplay_content_filter_generation(handle) }, 2);
        assert!(!blocks("https://ads.tv.test/sdk.js"));
        assert!(blocks("https://beacon.tv.test/event"));

        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    fn default_handle() -> *mut VireoplayContentFilter {
        let rules = include_bytes!("../lists/default-rules.txt");
        let sha_hex = include_str!("../lists/default-rules.sha256").trim();
        let mut digest = [0u8; 32];
        for (idx, slot) in digest.iter_mut().enumerate() {
            *slot = u8::from_str_radix(&sha_hex[idx * 2..idx * 2 + 2], 16).expect("valid hex");
        }
        // SAFETY: Both buffers are live for the call.
        let handle = unsafe {
            vireoplay_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(!handle.is_null());
        handle
    }

    fn prune(
        handle: *const VireoplayContentFilter,
        url: &str,
        options: &str,
        body: &[u8],
    ) -> (VireoplayResponseStatus, Vec<u8>) {
        let c_url = CString::new(url).unwrap();
        let c_options = CString::new(options).unwrap();
        let mut out = vec![0u8; body.len()];
        let mut out_len = usize::MAX;
        // SAFETY: Valid pointers and capacities for the call.
        let status = unsafe {
            vireoplay_content_filter_prune_response(
                handle,
                c_url.as_ptr(),
                c_options.as_ptr(),
                body.as_ptr(),
                body.len(),
                out.as_mut_ptr(),
                out.len(),
                &mut out_len,
            )
        };
        out.truncate(if status == VireoplayResponseStatus::Pruned {
            out_len
        } else {
            0
        });

        // Every call also runs in place, as the engine does: same status and output, and any
        // other status leaves the body untouched.
        let mut in_place = body.to_vec();
        let mut in_place_len = usize::MAX;
        // SAFETY: out_buf is the body pointer with out_cap equal to its length.
        let in_place_status = unsafe {
            vireoplay_content_filter_prune_response(
                handle,
                c_url.as_ptr(),
                c_options.as_ptr(),
                in_place.as_ptr(),
                in_place.len(),
                in_place.as_mut_ptr(),
                in_place.len(),
                &mut in_place_len,
            )
        };
        assert_eq!(in_place_status, status);
        if status == VireoplayResponseStatus::Pruned {
            in_place.truncate(in_place_len);
            assert_eq!(in_place, out);
        } else {
            assert_eq!(in_place, body);
        }
        (status, out)
    }

    /// Whether the packaged rules block `url`, asked for by the TV page with these `options`.
    fn page_blocks(handle: *const VireoplayContentFilter, url: &str, options: &str) -> bool {
        let (url, options) = (CString::new(url).unwrap(), CString::new(options).unwrap());
        // SAFETY: All inputs live through this synchronous call.
        unsafe {
            vireoplay_content_filter_blocks(
                handle,
                url.as_ptr(),
                c"https://www.youtube.com".as_ptr(),
                c"xmlhttprequest".as_ptr(),
                c"POST".as_ptr(),
                options.as_ptr(),
            )
        }
    }

    #[test]
    fn telemetry_is_blocked_with_and_without_a_query() {
        let handle = default_handle();
        for url in [
            "https://www.youtube.com/client_204",
            "https://www.google.com/client_204?a=1",
            "https://www.youtube.com/csi_204",
            "https://www.google.com/gen_204",
            "https://www.youtube.com/gen_204?a=1",
            "https://www.youtube.com/error_204",
            "https://play.google.com/log",
            "https://play.google.com/log?format=json",
            "https://youtubei.googleapis.com/youtubei/v1/log_event",
            "https://youtubei.googleapis.com/youtubei/v1/log_event?alt=json",
            "https://youtubei.googleapis.com/youtubei/v1/player/ad_break?key=1",
            "https://youtube.googleapis.com/youtubei/v1/log_event?alt=json",
            "https://play.googleapis.com/log",
            "https://play.googleapis.com/play/log?format=raw",
            "https://www.youtube.com/player_204?event=x",
            "https://www.youtube.com/api/stats/qoe",
            "https://s.youtube.com/api/stats/qoe?event=streamingstats&fmt=337",
            "https://csp.withgoogle.com/csp/youtube_tv",
            "https://www.youtube.com/cspreport",
        ] {
            assert!(page_blocks(handle, url, ""), "{url}");
        }
        for url in [
            "https://www.youtube.com/generate_204",
            "https://i.ytimg.com/generate_204?a=1",
            "https://www.google.com/login",
            "https://accounts.google.com/log",
            "https://rr1.googlevideo.com/videoplayback?x=/gen_204",
            "https://youtubei.googleapis.com/youtubei/v1/player",
            "https://youtubei.googleapis.com/youtubei/v1/browse",
            "https://www.youtube.com/api/stats/watchtime?a=1",
            "https://s.youtube.com/api/stats/playback?a=1",
            "https://www.youtube.com/api/stats/delayplay?a=1",
            "https://www.youtube.com/api/stats/atr?a=1",
            "https://www.youtube.com/youtubei/v1/att/get",
            "https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/Create",
            "https://oauth2.googleapis.com/token",
            "https://www.youtube.com/o/oauth2/device/code",
            "https://www.googleapis.com/certificateprovisioning/v1/devicecertificates/create",
        ] {
            assert!(!page_blocks(handle, url, ""), "{url}");
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn stream_start_closes_only_with_its_option_and_only_for_the_tv_client() {
        const SEEN: &str = "feed.shorts,ads.block-stream-start";
        let handle = default_handle();
        let start = "https://rr1.googlevideo.com/initplayback?oeis=1&c=TVHTML5&source=youtube";
        assert!(!page_blocks(handle, start, ""));
        assert!(!page_blocks(handle, start, "feed.shorts"));
        assert!(page_blocks(handle, start, SEEN));
        // Malformed options enable nothing.
        assert!(!page_blocks(handle, start, "ads.block-stream-start,=="));
        for url in [
            "https://rr1.googlevideo.com/videoplayback?c=TVHTML5&source=youtube&sabr=1",
            "https://rr1.googlevideo.com/initplayback?c=WEB&source=youtube",
            "https://rr1.googlevideo.com/initplayback?c=TVHTML5#source=youtube",
            "https://example.com/initplayback?c=TVHTML5&source=youtube",
            "https://www.youtube.com/youtubei/v1/player",
        ] {
            assert!(!page_blocks(handle, url, SEEN), "{url}");
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn wrapped_ad_tiles_go_and_mixed_sections_stay() {
        const AD: &str = r#"{"adSlotRenderer":{"slotId":1}}"#;
        let handle = default_handle();
        for wrapper in ["richItemRenderer", "richSectionRenderer", "shelfRenderer"] {
            for endpoint in ["browse", "search", "next"] {
                let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
                let body = format!(
                    r#"{{"contents":[{{"{wrapper}":{{"content":{AD},"trackingParams":"a"}}}},{{"{wrapper}":{{"content":{{"tileRenderer":{{}}}}}}}}]}}"#
                );
                let kept = format!(
                    r#"{{"contents":[{{"{wrapper}":{{"content":{{"tileRenderer":{{}}}}}}}}]}}"#
                );
                let (status, out) = prune(handle, &url, "", body.as_bytes());
                assert_eq!(
                    status,
                    VireoplayResponseStatus::Pruned,
                    "{wrapper} {endpoint}"
                );
                assert_eq!(String::from_utf8(out).unwrap(), kept);
            }
        }
        // A shelf that mixes an ad with videos loses only the ad.
        let mixed = format!(
            r#"{{"contents":[{{"shelfRenderer":{{"content":{{"horizontalListRenderer":{{"items":[{AD},{{"tileRenderer":{{}}}}]}}}}}}}}]}}"#
        );
        let (_, out) = prune(
            handle,
            "https://www.youtube.com/youtubei/v1/browse",
            "",
            mixed.as_bytes(),
        );
        assert_eq!(
            String::from_utf8(out).unwrap(),
            mixed.replace(&format!("{AD},"), "")
        );
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_rules_know_the_newer_shapes_of_ads_shorts_and_live_tiles() {
        // Names published by other clients; no capture of ours holds them yet.
        const LIVE: &str = "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE";
        let badge = format!(r#"[{{"thumbnailBadgeViewModel":{{"badgeStyle":"{LIVE}"}}}}]"#);
        let lockup = |overlay: String| {
            format!(
                r#"{{"lockupViewModel":{{"contentImage":{{"thumbnailViewModel":{{"overlays":[{overlay}]}}}}}}}}"#
            )
        };
        let time = |style: &str| {
            format!(
                r#"{{"tileRenderer":{{"header":{{"tileHeaderRenderer":{{"thumbnailOverlays":[{{"thumbnailOverlayTimeStatusRenderer":{{"style":"{style}"}}}}]}}}}}}}}"#
            )
        };
        let tile = |member: &str| format!(r#"{{"tileRenderer":{{{member}}}}}"#);
        let lists: &[&str] = &["browse", "search", "next"];
        let cases: Vec<(&[&str], &str, String)> = vec![
            (
                lists,
                "",
                tile(r#""contentType":"TILE_CONTENT_TYPE_VIDEO_AD""#),
            ),
            (lists, "", r#"{"promoShelfRenderer":{"title":"x"}}"#.into()),
            (
                &["reel/reel_watch_sequence"],
                "",
                r#"{"command":{"reelWatchEndpoint":{"videoType":"REEL_VIDEO_TYPE_AD"}}}"#.into(),
            ),
            (
                lists,
                "feed.shorts",
                tile(r#""style":"TILE_STYLE_YTLR_SHORTS""#),
            ),
            (
                lists,
                "feed.shorts",
                tile(r#""contentType":"TILE_CONTENT_TYPE_SHORTS""#),
            ),
            (
                lists,
                "feed.live",
                tile(r#""contentType":"TILE_CONTENT_TYPE_LIVE""#),
            ),
            (lists, "feed.live", time("LIVE")),
            (
                lists,
                "feed.live",
                time("THUMBNAIL_OVERLAY_TIME_STATUS_RENDERER_STYLE_LIVE"),
            ),
            (
                lists,
                "feed.live",
                lockup(format!(
                    r#"{{"thumbnailBottomOverlayViewModel":{{"badges":{badge}}}}}"#
                )),
            ),
            (
                lists,
                "feed.live",
                lockup(format!(
                    r#"{{"thumbnailOverlayBadgeViewModel":{{"thumbnailBadges":{badge}}}}}"#
                )),
            ),
            (lists, "feed.upcoming", time("UPCOMING")),
            (
                &["next"],
                "clarity.player-extras",
                r#"{"type":"TRANSPORT_CONTROLS_BUTTON_TYPE_SUPER_THANKS","button":{}}"#.into(),
            ),
            (
                &["next"],
                "clarity.player-extras",
                r#"{"type":"TRANSPORT_CONTROLS_BUTTON_TYPE_SHOPPING","button":{}}"#.into(),
            ),
            (
                &["next"],
                "clarity.player-extras",
                r#"{"type":"TRANSPORT_CONTROLS_BUTTON_TYPE_YOUCHAT_BUTTON","button":{}}"#.into(),
            ),
        ];
        let keep = [
            tile(r#""contentType":"TILE_CONTENT_TYPE_VIDEO""#),
            time("DEFAULT"),
            lockup(r#"{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"badgeStyle":"THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT","text":"LIVE"}}]}}"#.into()),
            r#"{"type":"TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE_BUTTON","button":{}}"#.into(),
        ]
        .join(",");
        let kept = format!(r#"{{"contents":[{keep}]}}"#);
        const EVERY: &str = "feed.shorts,feed.live,feed.upcoming,clarity.player-extras";
        let handle = default_handle();
        for (endpoints, option, item) in &cases {
            for endpoint in *endpoints {
                let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
                let body = format!(r#"{{"contents":[{item},{keep}]}}"#);
                let (status, out) = prune(handle, &url, option, body.as_bytes());
                assert_eq!(status, VireoplayResponseStatus::Pruned, "{endpoint} {item}");
                assert_eq!(String::from_utf8(out).unwrap(), kept);
                let others = EVERY.replace(option, "");
                if !option.is_empty() {
                    let (status, _) = prune(handle, &url, &others, body.as_bytes());
                    assert_ne!(status, VireoplayResponseStatus::Pruned, "{option} {item}");
                }
            }
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn an_ad_slot_outside_a_list_goes_without_leaving_empty_tiles() {
        const AD: &str = r#"{"adSlotRenderer":{"slotId":1,"nested":[{"adSlotRenderer":2}]}}"#;
        let handle = default_handle();
        let cases = [
            // Alone in a container, and beside other members.
            (
                format!(r#"{{"masthead":{AD},"v":1}}"#),
                r#"{"masthead":{},"v":1}"#,
            ),
            (
                r#"{"a":1,"adSlotRenderer":{"x":1},"v":2}"#.to_string(),
                r#"{"a":1,"v":2}"#,
            ),
            // In a list the whole tile goes, as before.
            (
                format!(r#"{{"contents":[{AD},{{"tileRenderer":1}}]}}"#),
                r#"{"contents":[{"tileRenderer":1}]}"#,
            ),
            (
                format!(
                    r#"{{"contents":[{{"richItemRenderer":{{"content":{AD}}}}},{{"tileRenderer":1}}]}}"#
                ),
                r#"{"contents":[{"tileRenderer":1}]}"#,
            ),
        ];
        for endpoint in ["browse", "search", "next"] {
            let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
            for (body, kept) in &cases {
                let (status, out) = prune(handle, &url, "", body.as_bytes());
                assert_eq!(status, VireoplayResponseStatus::Pruned, "{endpoint} {body}");
                assert_eq!(String::from_utf8(out).unwrap(), *kept);
            }
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn the_api_host_is_filtered_like_the_site() {
        let handle = default_handle();
        for host in ["www.youtube.com", "youtubei.googleapis.com"] {
            let url = format!("https://{host}/youtubei/v1/player?key=1");
            let (_, out) = prune(handle, &url, "", br#"{"adPlacements":[{}],"v":1}"#);
            assert_eq!(out, br#"{"v":1}"#, "{host}");
            let c_url = CString::new(url).unwrap();
            // SAFETY: The handle and the string are live.
            assert!(unsafe {
                vireoplay_content_filter_request_applies(handle, c_url.as_ptr(), ptr::null())
            });
        }
        for host in ["youtubei.googleapis.com.evil.com", "other.googleapis.com"] {
            let url = format!("https://{host}/youtubei/v1/player");
            let (status, _) = prune(handle, &url, "", br#"{"adPlacements":[{}],"v":1}"#);
            assert_eq!(status, VireoplayResponseStatus::Unchanged, "{host}");
        }
        // SAFETY: This is the only owner.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn response_applies_ffi_follows_the_packaged_rules_and_options() {
        let handle = default_handle();
        let applies = |url: &str, options: &str| {
            let c_url = CString::new(url).unwrap();
            let c_options = CString::new(options).unwrap();
            // SAFETY: Live handle and NUL-terminated strings.
            unsafe {
                vireoplay_content_filter_response_applies(
                    handle,
                    c_url.as_ptr(),
                    c_options.as_ptr(),
                )
            }
        };
        for url in [
            "https://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com/youtubei/v1/next?prettyPrint=false",
            "https://www.youtube.com/youtubei/v1/browse",
            "https://www.youtube.com/youtubei/v1/search",
            "https://www.youtube.com/youtubei/v1/guide",
            "https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence",
        ] {
            assert!(applies(url, ""), "{url}");
        }
        for url in [
            "https://www.youtube.com/youtubei/v1/player/heartbeat",
            "https://www.youtube.com/youtubei/v1/log_event",
            "https://www.youtube.com/youtubei/v1/reel",
            "https://other.googleapis.com/youtubei/v1/player",
            "http://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com.evil.example/youtubei/v1/player",
        ] {
            assert!(!applies(url, "feed.shorts,feed.watched=80"), "{url}");
        }
        // SAFETY: NULL handle and url are rejected.
        assert!(!unsafe {
            vireoplay_content_filter_response_applies(ptr::null(), ptr::null(), ptr::null())
        });
        assert!(!unsafe {
            vireoplay_content_filter_response_applies(handle, ptr::null(), ptr::null())
        });
        assert_eq!(vireoplay_response_max_bytes(), 8 * 1024 * 1024);
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn response_prune_ffi_reports_status_and_fails_open() {
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/player?x=1";
        let body = br#"{"playerAds":[1],"videoDetails":{"videoId":"abc"}}"#;
        assert_eq!(
            prune(handle, url, "", body),
            (
                VireoplayResponseStatus::Pruned,
                br#"{"videoDetails":{"videoId":"abc"}}"#.to_vec()
            )
        );

        let c_url = CString::new(url).unwrap();
        let mut small = [0u8; 4];
        let mut out_len = 0usize;
        // SAFETY: Valid pointers and capacities for the call.
        let status = unsafe {
            vireoplay_content_filter_prune_response(
                handle,
                c_url.as_ptr(),
                ptr::null(),
                body.as_ptr(),
                body.len(),
                small.as_mut_ptr(),
                small.len(),
                &mut out_len,
            )
        };
        assert_eq!(status, VireoplayResponseStatus::BufferTooSmall);
        assert!(out_len > small.len());

        let other = "https://www.youtube.com/youtubei/v1/log_event";
        assert_eq!(
            prune(handle, other, "", body).0,
            VireoplayResponseStatus::Unchanged
        );
        // A malformed option list enables nothing but never fails the call.
        assert_eq!(
            prune(handle, url, "Bad Option", body).0,
            VireoplayResponseStatus::Pruned
        );

        let mut out = vec![0u8; body.len()];
        // SAFETY: NULL handle and url are rejected before any dereference.
        for (h, u) in [
            (ptr::null(), c_url.as_ptr()),
            (handle as *const _, ptr::null()),
        ] {
            let status = unsafe {
                vireoplay_content_filter_prune_response(
                    h,
                    u,
                    ptr::null(),
                    body.as_ptr(),
                    body.len(),
                    out.as_mut_ptr(),
                    out.len(),
                    &mut out_len,
                )
            };
            assert_eq!(status, VireoplayResponseStatus::InvalidInput);
            assert_eq!(out_len, 0);
        }
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_rules_mark_the_player_request_through_the_c_abi() {
        let handle = default_handle();
        let player =
            CString::new("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").unwrap();
        let next = CString::new("https://www.youtube.com/youtubei/v1/next").unwrap();
        let none = CString::new("").unwrap();
        let fast_forward = CString::new("ads.fast-forward").unwrap();
        let body = br#"{"videoId":"a","playbackContext":{"contentPlaybackContext":{"vis":0}}}"#;
        let rewrite = |url: &CString, options: &CString, out_cap: usize| {
            let mut out = vec![0u8; out_cap];
            let mut out_len = usize::MAX;
            // SAFETY: Live handle, NUL-terminated strings, readable body, writable and
            // non-overlapping output.
            let status = unsafe {
                vireoplay_content_filter_rewrite_request(
                    handle,
                    url.as_ptr(),
                    options.as_ptr(),
                    body.as_ptr(),
                    body.len(),
                    out.as_mut_ptr(),
                    out.len(),
                    &raw mut out_len,
                )
            };
            out.truncate(out_len.min(out.len()));
            (status, out_len, out)
        };
        // SAFETY: Live handle and NUL-terminated strings.
        unsafe {
            assert!(vireoplay_content_filter_request_applies(
                handle,
                player.as_ptr(),
                none.as_ptr()
            ));
            assert!(vireoplay_content_filter_request_applies(
                handle,
                player.as_ptr(),
                ptr::null()
            ));
            assert!(!vireoplay_content_filter_request_applies(
                handle,
                player.as_ptr(),
                fast_forward.as_ptr()
            ));
            assert!(!vireoplay_content_filter_request_applies(
                handle,
                next.as_ptr(),
                none.as_ptr()
            ));
        }
        let cap = body.len() + vireoplay_request_max_growth();
        let (status, _, out) = rewrite(&player, &none, cap);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(
            out,
            br#"{"videoId":"a","playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":true,"vis":0}}}"#
        );
        assert_eq!(
            rewrite(&player, &fast_forward, cap).0,
            VireoplayResponseStatus::Unchanged
        );
        assert_eq!(
            rewrite(&next, &none, cap).0,
            VireoplayResponseStatus::Unchanged
        );
        let (status, needed, _) = rewrite(&player, &none, body.len());
        assert_eq!(status, VireoplayResponseStatus::BufferTooSmall);
        assert_eq!(needed, out.len());
        assert!(vireoplay_request_max_bytes() >= 64 * 1024);
    }

    #[test]
    fn packaged_rules_change_the_request_form_through_the_c_abi() {
        reject_the_mark_and_its_fallback(false);
        reject_the_mark_and_its_fallback(true);
    }

    /// Rejects the first form, and then the fallback with a refused video or an HTTP error.
    fn reject_the_mark_and_its_fallback(http_error: bool) {
        const AD_RESPONSE: &str =
            r#"{"playabilityStatus":{"status":"OK"},"adPlacements":[{"a":1}],"v":1}"#;
        let handle = default_handle();
        let player = CString::new("https://www.youtube.com/youtubei/v1/player").unwrap();
        let stream =
            CString::new("https://rr1---sn-x.googlevideo.com/videoplayback?sabr=1").unwrap();
        let request = |form: &str| {
            let body = br#"{"videoId":"a","playbackContext":{"contentPlaybackContext":{"lactMilliseconds":"-1"}}}"#;
            let mut out = vec![0u8; body.len() + vireoplay_request_max_growth()];
            let mut out_len = 0;
            // SAFETY: Live handle, NUL-terminated url, readable body, writable and
            // non-overlapping output.
            let status = unsafe {
                vireoplay_content_filter_rewrite_request(
                    handle,
                    player.as_ptr(),
                    ptr::null(),
                    body.as_ptr(),
                    body.len(),
                    out.as_mut_ptr(),
                    out.len(),
                    &raw mut out_len,
                )
            };
            assert_eq!(status, VireoplayResponseStatus::Pruned);
            let sent = std::str::from_utf8(&out[..out_len]).unwrap();
            assert!(sent.contains(form), "{form}: {sent}");
        };
        let respond = |response: &str| {
            let mut body = response.as_bytes().to_vec();
            let mut out_len = 0;
            // SAFETY: Live handle, NUL-terminated url and one buffer rewritten in place.
            unsafe {
                vireoplay_content_filter_prune_response(
                    handle,
                    player.as_ptr(),
                    ptr::null(),
                    body.as_ptr(),
                    body.len(),
                    body.as_mut_ptr(),
                    body.len(),
                    &raw mut out_len,
                )
            }
        };
        let hold = || {
            let mut body = vec![35, 3, 0x20, 0xe0, 0x5d];
            // SAFETY: Live handle, NUL-terminated url and a writable body.
            assert!(unsafe {
                vireoplay_content_filter_stream_rewrite(
                    handle,
                    stream.as_ptr(),
                    body.as_mut_ptr(),
                    body.len(),
                )
            });
        };
        // SAFETY: Live handle.
        let rejected = || unsafe { vireoplay_content_filter_rejected_forms(handle) };
        let mark = r#""isInlinePlaybackNoAd":true"#;
        for _ in 0..2 {
            assert_eq!(rejected(), 0);
            request(mark);
            assert_eq!(respond(AD_RESPONSE), VireoplayResponseStatus::Pruned);
            hold();
            hold();
        }
        assert_eq!(rejected(), 1);
        request(r#""lactMilliseconds":"1798"#);
        // SAFETY: Live handle and NUL-terminated or null strings.
        unsafe {
            vireoplay_content_filter_request_failed(handle, ptr::null());
            vireoplay_content_filter_request_failed(handle, stream.as_ptr());
            vireoplay_content_filter_request_failed(ptr::null(), player.as_ptr());
            assert_eq!(vireoplay_content_filter_rejected_forms(ptr::null()), 0);
        }
        assert_eq!(rejected(), 1);
        if http_error {
            // SAFETY: Live handle and NUL-terminated url.
            unsafe { vireoplay_content_filter_request_failed(handle, player.as_ptr()) };
        } else {
            respond(r#"{"playabilityStatus":{"status":"UNPLAYABLE"}}"#);
        }
        // The only fallback failed: the first form stays.
        for _ in 0..4 {
            assert_eq!(rejected(), 2);
            request(mark);
            respond(AD_RESPONSE);
            hold();
        }
        // SAFETY: handle came from the constructor and is no longer used.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_rules_cap_streaming_waits_through_the_c_abi() {
        let handle = default_handle();
        let stream =
            CString::new("https://rr1---sn-x.googlevideo.com/videoplayback?sabr=1&rn=3").unwrap();
        let api = CString::new("https://www.youtube.com/youtubei/v1/player").unwrap();
        // SAFETY: Live handle and NUL-terminated strings.
        unsafe {
            assert!(vireoplay_content_filter_stream_applies(
                handle,
                stream.as_ptr()
            ));
            assert!(!vireoplay_content_filter_stream_applies(
                handle,
                api.as_ptr()
            ));
            assert!(!vireoplay_content_filter_stream_applies(
                handle,
                ptr::null()
            ));
        }
        // Part 35 (next-request policy) holding backoff_time_ms = 12000 (field 4).
        let mut body = vec![35, 3, 0x20, 0xe0, 0x5d];
        let original = body.clone();
        // SAFETY: body is writable for its length.
        let changed = unsafe {
            vireoplay_content_filter_stream_rewrite(
                handle,
                stream.as_ptr(),
                body.as_mut_ptr(),
                body.len(),
            )
        };
        assert!(changed);
        assert_eq!(
            body,
            [35, 3, 0x20, 0xf4, 0x03],
            "500 ms in the same two bytes"
        );
        // Not a streaming request: untouched.
        let mut same = original.clone();
        // SAFETY: as above.
        let changed = unsafe {
            vireoplay_content_filter_stream_rewrite(
                handle,
                api.as_ptr(),
                same.as_mut_ptr(),
                same.len(),
            )
        };
        assert!(!changed);
        assert_eq!(same, original);
        // SAFETY: handle came from the constructor and is no longer used.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_rules_need_a_grammar_this_engine_reads() {
        let text = include_str!("../lists/default-rules.txt");
        let grammar = crate::response::PruneRules::parse(text)
            .unwrap()
            .required_grammar();
        // The player ad rules use `unless`; tooling/rules-release.mjs announces grammar 3.
        assert_eq!(grammar, 3);
        assert!(grammar <= crate::channel::RULES_GRAMMAR);
    }

    #[test]
    fn packaged_rule_drops_tiles_of_hidden_channels_only() {
        // Tile and menu structure as observed in the TV client's browse response (2026-12-07);
        // ids are placeholders in the observed form.
        let tile = |video: &str, channel: &str| {
            format!(
                r#"{{"tileRenderer":{{"contentId":"{video}","onLongPressCommand":{{"showMenuCommand":{{"menu":{{"menuRenderer":{{"items":[{{"menuNavigationItemRenderer":{{"navigationEndpoint":{{"watchEndpoint":{{"videoId":"{video}"}}}}}}}},{{"menuNavigationItemRenderer":{{"navigationEndpoint":{{"browseEndpoint":{{"browseId":"{channel}"}}}}}}}}]}}}}}}}}}}}}"#
            )
        };
        let a = "UCaaaaaaaaaaaaaaaaaaaaaa";
        let b = "UCbbbbbbbbbbbbbbbbbbbbbb";
        let c = "UCcccccccccccccccccccccc";
        let body = format!(
            r#"{{"contents":[{{"shelfRenderer":{{"content":{{"horizontalListRenderer":{{"items":[{},{},{}]}}}}}}}}]}}"#,
            tile("v1", a),
            tile("v2", b),
            tile("v3", a)
        );
        let handle = default_handle();
        let browse = "https://www.youtube.com/youtubei/v1/browse";
        assert_eq!(
            prune(handle, browse, "", body.as_bytes()).0,
            VireoplayResponseStatus::Unchanged
        );
        assert_eq!(
            prune(
                handle,
                browse,
                &format!("channel.hidden={c}"),
                body.as_bytes()
            )
            .0,
            VireoplayResponseStatus::Unchanged
        );
        let (status, out) = prune(
            handle,
            browse,
            &format!("channel.hidden={c}|{a}"),
            body.as_bytes(),
        );
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        let out = String::from_utf8(out).unwrap();
        assert!(
            !out.contains(a) && out.contains(b) && out.contains(r#""v2""#),
            "{out}"
        );
        assert!(is_balanced_json(&out), "{out}");
    }

    #[test]
    fn packaged_rule_drops_lockups_of_hidden_channels_only() {
        // Lockup and menu structure as observed in a live TV search response (2026-12-22), where
        // every result was a lockup; ids are placeholders in the observed form.
        let lockup = |video: &str, channel: &str| {
            format!(
                r#"{{"lockupViewModel":{{"contentId":"{video}","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","rendererContext":{{"commandContext":{{"onLongPress":{{"innertubeCommand":{{"showMenuCommand":{{"menu":{{"menuRenderer":{{"items":[{{"menuNavigationItemRenderer":{{"navigationEndpoint":{{"watchEndpoint":{{"videoId":"{video}"}}}}}}}},{{"menuNavigationItemRenderer":{{"navigationEndpoint":{{"browseEndpoint":{{"browseId":"{channel}"}}}}}}}}]}}}}}}}}}}}}}}}}}}"#
            )
        };
        let a = "UCaaaaaaaaaaaaaaaaaaaaaa";
        let b = "UCbbbbbbbbbbbbbbbbbbbbbb";
        let body = format!(
            r#"{{"contents":[{},{},{}]}}"#,
            lockup("v1", a),
            lockup("v2", b),
            lockup("v3", a)
        );
        let handle = default_handle();
        for endpoint in ["search", "browse", "next"] {
            let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
            assert_eq!(
                prune(handle, &url, "", body.as_bytes()).0,
                VireoplayResponseStatus::Unchanged
            );
            let options = format!("channel.hidden={a}");
            let (status, out) = prune(handle, &url, &options, body.as_bytes());
            assert_eq!(status, VireoplayResponseStatus::Pruned);
            let out = String::from_utf8(out).unwrap();
            assert!(
                !out.contains(a) && out.contains(b) && out.contains(r#""v2""#),
                "{out}"
            );
            assert!(is_balanced_json(&out), "{out}");
        }
    }

    /// Bracket balance check for pruned output, enough to show no partial element remains.
    fn is_balanced_json(text: &str) -> bool {
        let mut depth = 0i32;
        let mut in_string = false;
        for c in text.chars() {
            match (in_string, c) {
                (true, '"') | (false, '"') => in_string = !in_string,
                (false, '{' | '[') => depth += 1,
                (false, '}' | ']') => depth -= 1,
                _ => {}
            }
            if depth < 0 {
                return false;
            }
        }
        depth == 0 && !in_string && !text.contains(",]") && !text.contains("[,")
    }

    #[test]
    fn combined_watch_preserves_playback_and_keeps_the_fast_forward_exception() {
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/get_watch?prettyPrint=false";
        let body = br#"[{"playerResponse":{"adPlacements":[1],"adSlots":[],"playerAds":[],"streamingData":{"licenseInfos":[1],"adaptiveFormats":[{"itag":137}]}}},{"watchNextResponse":{"items":[{"adSlotRenderer":{}},{"tileRenderer":{"videoId":"keep"}}]}}]"#;
        let (status, out) = prune(handle, url, "", body);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(out, br#"[{"playerResponse":{"streamingData":{"licenseInfos":[1],"adaptiveFormats":[{"itag":137}]}}},{"watchNextResponse":{"items":[{"tileRenderer":{"videoId":"keep"}}]}}]"#);
        let (_, fast) = prune(handle, url, "ads.fast-forward", body);
        assert_eq!(fast, br#"[{"playerResponse":{"adPlacements":[1],"adSlots":[],"playerAds":[],"streamingData":{"licenseInfos":[1],"adaptiveFormats":[{"itag":137}]}}},{"watchNextResponse":{"items":[{"tileRenderer":{"videoId":"keep"}}]}}]"#);
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn ad_removal_is_the_same_for_protected_and_clear_titles() {
        let handle = default_handle();
        for endpoint in [
            "player",
            "get_watch",
            "reel/reel_item_watch",
            "navigation/resolve_url",
        ] {
            let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
            for streams in [
                r#""adaptiveFormats":[{"itag":137}]"#,
                r#""licenseInfos":[{"drmFamily":"WIDEVINE"}]"#,
                r#""drmParams":"Q0FB""#,
                r#""adaptiveFormats":[{"itag":137,"drmFamilies":["WIDEVINE"]}]"#,
            ] {
                let kept = format!(r#""streamingData":{{{streams}}}"#);
                let body =
                    format!(r#"{{"adPlacements":[1],"adSlots":[1],"playerAds":[1],{kept}}}"#);
                let (status, out) = prune(handle, &url, "", body.as_bytes());
                assert_eq!(status, VireoplayResponseStatus::Pruned);
                assert_eq!(String::from_utf8(out).unwrap(), format!("{{{kept}}}"));
            }
        }
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_rules_cover_every_reviewed_endpoint_and_key() {
        // Names from upstream/youtube-rules.lock.json. A new one there must be placed here, and
        // dropping coverage of any of them fails.
        let lock: serde_json::Value =
            serde_json::from_str(include_str!("../upstream/youtube-rules.lock.json")).unwrap();
        let named: Vec<&str> = lock["scriptletEndpoints"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|name| name.as_str())
            // Browser pages in HTML, outside the TV API.
            .filter(|name| !matches!(*name, "playlist" | "watch"))
            .map(|name| match name {
                "resolve_url" => "navigation/resolve_url",
                "reel_watch_sequence" => "reel/reel_watch_sequence",
                name => name,
            })
            .collect();
        assert_eq!(named.len(), 4, "{named:?}");
        let handle = default_handle();
        for endpoint in
            named
                .into_iter()
                .chain(["next", "browse", "search", "reel/reel_item_watch"])
        {
            let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false");
            for key in ["adPlacements", "adSlots", "playerAds"] {
                for (body, kept) in [
                    (format!(r#"{{"{key}":[{{}}],"v":1}}"#), r#"{"v":1}"#),
                    (
                        format!(r#"[{{"playerResponse":{{"v":1,"{key}":[{{}}]}}}}]"#),
                        r#"[{"playerResponse":{"v":1}}]"#,
                    ),
                ] {
                    let (status, out) = prune(handle, &url, "", body.as_bytes());
                    assert_eq!(status, VireoplayResponseStatus::Pruned, "{endpoint} {key}");
                    assert_eq!(out, kept.as_bytes(), "{endpoint} {key}");
                }
            }
        }
        for endpoint in [
            "next",
            "browse",
            "search",
            "guide",
            "get_watch",
            "reel/reel_watch_sequence",
        ] {
            let url = format!("https://www.youtube.com/youtubei/v1/{endpoint}");
            let (_, out) = prune(
                handle,
                &url,
                "",
                br#"{"entries":[{"adSlotRenderer":{}},{"v":1}]}"#,
            );
            assert_eq!(out, br#"{"entries":[{"v":1}]}"#, "{endpoint}");
        }
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn prefetched_playback_loses_its_ads_and_keeps_the_rest() {
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/navigation/resolve_url";
        let body = br#"{"endpoint":{"watchEndpoint":{"videoId":"a","unserializedPrefetchData":{"playerResponse":{"adPlacements":[1],"streamingData":{"licenseInfos":[1]},"playerAds":[1],"adBreakHeartbeatParams":"Q0FB","adSlots":[1]}}}}}"#;
        let (status, out) = prune(handle, url, "", body);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(out, br#"{"endpoint":{"watchEndpoint":{"videoId":"a","unserializedPrefetchData":{"playerResponse":{"streamingData":{"licenseInfos":[1]},"adBreakHeartbeatParams":"Q0FB"}}}}}"#);
        let plain = br#"{"endpoint":{"browseEndpoint":{"browseId":"UCa"}}}"#;
        let (status, out) = prune(handle, url, "", plain);
        assert_eq!(status, VireoplayResponseStatus::Unchanged);
        assert!(out.is_empty());
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn packaged_prune_rules_cover_shorts_ads_and_user_options() {
        let handle = default_handle();
        let reel = "https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence";
        let sequence = br#"{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"a"}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":true}}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":false}}}}]}"#;
        let (status, out) = prune(handle, reel, "", sequence);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"a"}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":false}}}}]}"#
        );

        let search = "https://www.youtube.com/youtubei/v1/search";
        let results = br#"{"contents":[{"shelfRenderer":{"tvhtml5ShelfRendererType":"TVHTML5_SHELF_RENDERER_TYPE_SHORTS"}},{"shelfRenderer":{"tvhtml5ShelfRendererType":"TVHTML5_SHELF_RENDERER_TYPE_GRID","items":[{"tileRenderer":{"header":{"tileHeaderRenderer":{"thumbnailOverlays":[{"thumbnailOverlayTimeStatusRenderer":{}},{"thumbnailOverlayResumePlaybackRenderer":{"percentDurationWatched":95}}]}}}},{"tileRenderer":{"header":{"tileHeaderRenderer":{"thumbnailOverlays":[{"thumbnailOverlayResumePlaybackRenderer":{"percentDurationWatched":20}}]}}}},{"adSlotRenderer":{}}]}}]}"#;
        // Without options only the ad tile goes.
        let (status, out) = prune(handle, search, "", results);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        let out = String::from_utf8(out).unwrap();
        assert!(out.contains("SHORTS") && out.contains(":95") && !out.contains("adSlotRenderer"));
        // With the options, the Shorts shelf and the tile watched at or above 80% go too.
        let (_, out) = prune(handle, search, "feed.shorts,feed.watched=80", results);
        let out = String::from_utf8(out).unwrap();
        assert!(!out.contains("SHORTS") && !out.contains(":95"), "{out}");
        assert!(
            out.contains("TVHTML5_SHELF_RENDERER_TYPE_GRID") && out.contains(":20"),
            "{out}"
        );
        // A threshold option without a number enables nothing for that rule.
        let (_, out) = prune(handle, search, "feed.watched", results);
        assert!(String::from_utf8(out).unwrap().contains(":95"));

        // Player ad schedules go by default and stay with ads.fast-forward; feeds lose them always.
        let player = "https://www.youtube.com/youtubei/v1/player";
        let schedule = br#"{"adPlacements":[{"x":1}],"adSlots":[],"playerAds":[],"v":1}"#;
        let (status, out) = prune(handle, player, "", schedule);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(String::from_utf8(out).unwrap(), r#"{"v":1}"#);
        assert_eq!(
            prune(handle, player, "ads.fast-forward", schedule).0,
            VireoplayResponseStatus::KeptByOption
        );
        let next = "https://www.youtube.com/youtubei/v1/next";
        let (status, _) = prune(handle, next, "ads.fast-forward", schedule);
        assert_eq!(status, VireoplayResponseStatus::Pruned);

        // The Home masthead is an ad section beside the shelves: it goes, the shelves stay.
        let browse = "https://www.youtube.com/youtubei/v1/browse";
        let home = br#"{"contents":{"sectionListRenderer":{"contents":[{"tvMastheadRenderer":{"adBadge":{"metadataBadgeRenderer":{"style":"BADGE_STYLE_TYPE_AD_STARK"}}}},{"shelfRenderer":{"title":"kept"}}]}}}"#;
        let (status, out) = prune(handle, browse, "", home);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"contents":{"sectionListRenderer":{"contents":[{"shelfRenderer":{"title":"kept"}}]}}}"#
        );

        let next = "https://www.youtube.com/youtubei/v1/next";
        let watch = br#"{"endscreen":{"x":1},"paidContentOverlay":{"y":1},"messages":[{"youThereRenderer":{}},{"other":1}],"v":1}"#;
        assert_eq!(
            prune(handle, next, "", watch).0,
            VireoplayResponseStatus::Unchanged
        );
        let (_, out) = prune(
            handle,
            next,
            "clarity.end-screen,clarity.paid-overlay,presence.still-watching",
            watch,
        );
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"messages":[{"other":1}],"v":1}"#
        );

        // Shopping cards, the league watermark and promotion bars over the video go without any
        // option; the other timely actions and messages stay.
        let overlays = br#"{"playerOverlays":{"playerOverlayRenderer":{"timelyActionRenderers":[{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_SHOPPING"}},{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_NFL_WATERMARK"}},{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_UP_NEXT"}},{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_SKIP_INTRO"}}]}},"overlay":{"mealbarPromoRenderer":{"isVisible":true}}}"#;
        let (status, out) = prune(handle, next, "", overlays);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"playerOverlays":{"playerOverlayRenderer":{"timelyActionRenderers":[{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_UP_NEXT"}},{"timelyActionRenderer":{"type":"TIMELY_ACTION_TYPE_SKIP_INTRO"}}]}},"overlay":{}}"#
        );
        let messages = br#"{"messages":[{"mealbarPromoRenderer":{}},{"youThereRenderer":{}}]}"#;
        let (_, out) = prune(handle, player, "", messages);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"messages":[{},{"youThereRenderer":{}}]}"#
        );
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn real_tv_client_fixtures_prune_only_targeted_elements_and_preserve_kept_bytes() {
        let handle = default_handle();
        let browse_url = "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false";
        let search_url = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
        let browse_raw = include_bytes!("../../../tests/fixtures/tv-client/browse.json");
        let search_raw = include_bytes!("../../../tests/fixtures/tv-client/search.json");

        // Helper proving that `out` is formed strictly by concatenating non-overlapping byte slices
        // of `original` around the exact removed object spans (zero re-serialization or mutation).
        let drop_spans = |original: &[u8], spans_to_drop: &[(&[u8], bool)]| -> Vec<u8> {
            let text = std::str::from_utf8(original).unwrap();
            let mut cuts = Vec::new();
            for &(needle, trailing_comma) in spans_to_drop {
                let needle_str = std::str::from_utf8(needle).unwrap();
                let pos = text
                    .find(needle_str)
                    .unwrap_or_else(|| panic!("missing span: {needle_str}"));
                if trailing_comma {
                    // Inner span: drop from `{` of this element up to `{` of the next element.
                    let after = pos + needle_str.len();
                    let comma = text[after..].find(',').unwrap() + after + 1;
                    let next_obj = text[comma..].find('{').unwrap() + comma;
                    cuts.push((pos, next_obj));
                } else {
                    // Trailing span: drop from the end `}` of the preceding kept element through `}` of this span.
                    let prev_close = text[..pos].rfind('}').unwrap() + 1;
                    cuts.push((prev_close, pos + needle_str.len()));
                }
            }
            cuts.sort_by_key(|c| c.0);
            let mut merged: Vec<(usize, usize)> = Vec::new();
            for (s, e) in cuts {
                if let Some(last) = merged.last_mut()
                    && s <= last.1
                {
                    last.1 = last.1.max(e);
                    continue;
                }
                merged.push((s, e));
            }
            let mut expected = Vec::with_capacity(original.len());
            let mut cursor = 0usize;
            for (s, e) in merged {
                expected.extend_from_slice(&original[cursor..s]);
                cursor = e;
            }
            expected.extend_from_slice(&original[cursor..]);
            expected
        };

        let browse_str = std::str::from_utf8(browse_raw).unwrap();
        fn extract_element_obj<'a>(src: &'a str, marker: &str, element_indent: usize) -> &'a [u8] {
            let m = src.find(marker).unwrap();
            let mut open = m;
            let bytes = src.as_bytes();
            loop {
                open = src[..open].rfind('{').unwrap();
                let line_start = src[..open].rfind('\n').map_or(0, |i| i + 1);
                let indent = open - line_start;
                if indent == element_indent && bytes[line_start..open].iter().all(|b| *b == b' ') {
                    break;
                }
            }
            let mut depth = 0usize;
            let mut i = open;
            let mut in_str = false;
            while i < bytes.len() {
                match bytes[i] {
                    b'"' => in_str = !in_str,
                    b'\\' if in_str => {
                        i += 1;
                    }
                    b'{' if !in_str => depth += 1,
                    b'}' if !in_str => {
                        depth -= 1;
                        if depth == 0 {
                            return &bytes[open..=i];
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            panic!("unclosed object for {marker}");
        }

        let ad_slot_span = extract_element_obj(browse_str, "\"adSlotRenderer\"", 26);
        let nudge_span = extract_element_obj(browse_str, "\"feedNudgeRenderer\"", 16);
        let watched90_span = extract_element_obj(browse_str, "\"vidWatch090\"", 26);
        let short_tile_span = extract_element_obj(browse_str, "\"vidShort001\"", 26);
        let short_shelf_span =
            extract_element_obj(browse_str, "\"TVHTML5_SHELF_RENDERER_TYPE_SHORTS\"", 16);

        // 1. browse.json with all options OFF removes only adSlotRenderer: the signed-out Home
        //    nudge stays unless sign-in reminders are hidden.
        let (status_off, out_off) = prune(handle, browse_url, "", browse_raw);
        assert_eq!(status_off, VireoplayResponseStatus::Pruned);
        assert_eq!(out_off, drop_spans(browse_raw, &[(ad_slot_span, true)]));
        // With sign-in reminders hidden it also removes feedNudgeRenderer and keeps vidKeep0001,
        // vidWatch090, vidShort001 and the Shorts shelf byte-for-byte.
        let (status_off, out_off) =
            prune(handle, browse_url, "clarity.signin-reminder", browse_raw);
        assert_eq!(status_off, VireoplayResponseStatus::Pruned);
        let expected_off = drop_spans(browse_raw, &[(ad_slot_span, true), (nudge_span, true)]);
        assert_eq!(out_off, expected_off);

        // Threshold 95 leaves vidWatch090 (90%) untouched and produces the exact same bytes.
        let (status_w95, out_w95) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.watched=95",
            browse_raw,
        );
        assert_eq!(status_w95, VireoplayResponseStatus::Pruned);
        assert_eq!(out_w95, expected_off);

        // 2. browse.json with feed.watched=80: also removes vidWatch090 (inner span before vidShort001).
        let (status_w80, out_w80) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.watched=80",
            browse_raw,
        );
        assert_eq!(status_w80, VireoplayResponseStatus::Pruned);
        assert_eq!(
            out_w80,
            drop_spans(
                browse_raw,
                &[
                    (ad_slot_span, true),
                    (watched90_span, true),
                    (nudge_span, true),
                ]
            )
        );

        // 3. browse.json with feed.shorts: removes adSlotRenderer, vidShort001 (trailing in shelf 0),
        //    feedNudgeRenderer, and the trailing Shorts shelf (leaving shelf 0 as the sole section).
        let (status_shorts, out_shorts) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.shorts",
            browse_raw,
        );
        assert_eq!(status_shorts, VireoplayResponseStatus::Pruned);
        let nudge_and_shorts_tail = {
            let shelf0_end = browse_str[..browse_str.find("\"feedNudgeRenderer\"").unwrap()]
                .rfind('}')
                .unwrap()
                + 1;
            let shorts_end = browse_str
                .find("\"TVHTML5_SHELF_RENDERER_TYPE_SHORTS\"")
                .map(|_| {
                    let s = short_shelf_span.as_ptr() as usize - browse_raw.as_ptr() as usize;
                    s + short_shelf_span.len()
                })
                .unwrap();
            (shelf0_end, shorts_end)
        };
        let mut expected_shorts = drop_spans(
            browse_raw,
            &[(ad_slot_span, true), (short_tile_span, false)],
        );
        // Also drop the trailing [feedNudgeRenderer, Shorts shelf] tail from sectionListRenderer.contents.
        let tail_len = nudge_and_shorts_tail.1 - nudge_and_shorts_tail.0;
        let tail_needle = &browse_raw[nudge_and_shorts_tail.0..nudge_and_shorts_tail.1];
        let tail_pos = expected_shorts
            .windows(tail_len)
            .position(|w| w == tail_needle)
            .unwrap();
        expected_shorts.drain(tail_pos..tail_pos + tail_len);
        assert_eq!(out_shorts, expected_shorts);

        // 4. browse.json with BOTH feed.shorts and feed.watched=80: leaves only vidKeep0001.
        let (status_both, out_both) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.shorts,feed.watched=80",
            browse_raw,
        );
        assert_eq!(status_both, VireoplayResponseStatus::Pruned);
        let out_both_str = std::str::from_utf8(&out_both).unwrap();
        assert!(out_both_str.contains("\"vidKeep0001\""));
        for removed_key in [
            "adSlotRenderer",
            "feedNudgeRenderer",
            "vidWatch090",
            "vidShort001",
            "vidShort002",
            "TVHTML5_SHELF_RENDERER_TYPE_SHORTS",
        ] {
            assert!(!out_both_str.contains(removed_key), "{removed_key}");
        }

        // 5. search.json with all options OFF: nothing matches, so Unchanged (100% byte-identical).
        assert_eq!(
            prune(handle, search_url, "", search_raw).0,
            VireoplayResponseStatus::Unchanged
        );
        assert_eq!(
            prune(
                handle,
                search_url,
                "clarity.paid-overlay,clarity.end-screen,clarity.signin-reminder,presence.still-watching,feed.watched=50",
                search_raw,
            )
            .0,
            VireoplayResponseStatus::Unchanged
        );

        // 6. search.json with feed.shorts ON: removes LOCKUP_CONTENT_TYPE_SHORT item and Shorts shelf;
        //    keeps UC_PLACEHOLDER_01 and vidSearch01 byte-for-byte.
        let search_str = std::str::from_utf8(search_raw).unwrap();
        let search_short_item = extract_element_obj(search_str, "\"vidShortS01\"", 18);
        let search_short_shelf =
            extract_element_obj(search_str, "\"TVHTML5_SHELF_RENDERER_TYPE_SHORTS\"", 8);
        let (status_s_shorts, out_s_shorts) = prune(handle, search_url, "feed.shorts", search_raw);
        assert_eq!(status_s_shorts, VireoplayResponseStatus::Pruned);
        assert_eq!(
            out_s_shorts,
            drop_spans(
                search_raw,
                &[(search_short_item, false), (search_short_shelf, false)]
            )
        );

        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn captured_guide_entries_follow_their_own_options() {
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/guide?prettyPrint=false";
        let raw = include_bytes!("../../../tests/fixtures/tv-client/guide.json");
        let entries = [
            ("feed.shorts", "\"reelWatchEndpoint\""),
            ("guide.hide-music", "\"FEtopics_music\""),
            ("guide.hide-live", "\"FEtopics_live\""),
            ("guide.hide-gaming", "\"FEtopics_gaming\""),
            ("guide.hide-news", "\"FEtopics_news\""),
            ("guide.hide-sports", "\"FEtopics_sports\""),
        ];
        let kept = [
            "\"SEARCH\"",
            "\"FEtopics\"",
            "\"FEsubscriptions\"",
            "\"FElibrary\"",
            "\"applicationSettingsEndpoint\"",
            "\"SIGN_IN\"",
        ];
        let text = std::str::from_utf8(raw).unwrap();
        assert_eq!(text.matches("guideEntryRenderer").count(), 12);
        for (_, marker) in entries {
            assert!(text.contains(marker), "fixture lacks {marker}");
        }

        // Without options the guide is left as the client sent it.
        let (status, _) = prune(handle, url, "", raw);
        assert_ne!(status, VireoplayResponseStatus::Pruned);

        // Each option removes its own entry and nothing else.
        for (option, marker) in entries {
            let (status, out) = prune(handle, url, option, raw);
            assert_eq!(status, VireoplayResponseStatus::Pruned, "{option}");
            let out = String::from_utf8(out).unwrap();
            assert_eq!(out.matches("guideEntryRenderer").count(), 11, "{option}");
            assert!(!out.contains(marker), "{option}: {out}");
            for (other, other_marker) in entries {
                if other != option {
                    assert!(out.contains(other_marker), "{option} removed {other}");
                }
            }
            for keep in kept {
                assert!(out.contains(keep), "{option} removed {keep}");
            }
        }

        // All options together leave the fixed entries only.
        let all = entries.map(|(option, _)| option).join(",");
        let (_, out) = prune(handle, url, &all, raw);
        let out = String::from_utf8(out).unwrap();
        assert_eq!(out.matches("guideEntryRenderer").count(), 6, "{out}");
        assert!(
            !out.contains(",]") && !out.contains("[,") && !out.contains(",,"),
            "{out}"
        );

        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }

    #[test]
    fn shorts_option_removes_the_guide_entry_by_icon_and_the_shorts_startup() {
        // Shapes from the guest guide of 2026-12-15 (client 7.20261213.19.00): the Shorts entry
        // carries the YOUTUBE_SHORTS_FILL_24 icon, and startupBehaviours can resume into Shorts.
        // The browseEndpoint form of the entry is a hypothesis for other account states.
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/guide?prettyPrint=false";
        let raw = br#"{"items":[{"guideSectionRenderer":{"items":[{"guideEntryRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"FEtopics"}},"icon":{"iconType":"WHAT_TO_WATCH"}}},{"guideEntryRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"FEshorts"}},"icon":{"iconType":"YOUTUBE_SHORTS_FILL_24"}}},{"guideEntryRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"FEtopics_music"}},"icon":{"iconType":"YOUTUBE_MUSIC"}}}]}}],"startupBehaviours":[{"launchToShorts":{"resumeToShorts":{"reelWatchEndpoint":{"playerParams":"x"}}}},{"otherBehaviour":{}}]}"#;

        let (status, _) = prune(handle, url, "", raw);
        assert_ne!(status, VireoplayResponseStatus::Pruned);

        let (status, out) = prune(handle, url, "feed.shorts", raw);
        assert_eq!(status, VireoplayResponseStatus::Pruned);
        let out = String::from_utf8(out).unwrap();
        assert_eq!(
            out,
            r#"{"items":[{"guideSectionRenderer":{"items":[{"guideEntryRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"FEtopics"}},"icon":{"iconType":"WHAT_TO_WATCH"}}},{"guideEntryRenderer":{"navigationEndpoint":{"browseEndpoint":{"browseId":"FEtopics_music"}},"icon":{"iconType":"YOUTUBE_MUSIC"}}}]}}],"startupBehaviours":[{"otherBehaviour":{}}]}"#
        );
        assert!(is_balanced_json(&out), "{out}");

        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoplay_content_filter_destroy(handle) };
    }
}
