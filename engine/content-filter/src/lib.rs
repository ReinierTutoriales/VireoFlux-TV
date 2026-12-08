mod channel;
mod request_policy;
mod response;
mod scoped;
mod settings_entry;
mod stream_policy;

use adblock::Engine;
use adblock::cosmetic_filter_cache::UrlSpecificResources;
use adblock::filters::cosmetic::CosmeticFilterMask;
use adblock::lists::{FilterSet, ParseOptions, ParsedLine, RuleTypes, parse_filter};
use adblock::request::Request;
use response::{Options, PruneRules};
use scoped::{Scoped, extract_hostname};
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::ffi::{CStr, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::slice;
use std::sync::{Arc, Mutex, RwLock};

const MAX_RULES_BYTES: usize = 2 * 1024 * 1024;
const MAX_RULE_LINES: usize = 50_000;
const MAX_CACHED_PAGES: usize = 16;

struct PageHiding {
    generichide: bool,
    exceptions: HashSet<String>,
}

struct Snapshot {
    generation: u64,
    engine: Engine,
    scoped: Option<Scoped>,
    prune: PruneRules,
    /// Wait cap for streaming responses, from the `!vf-sabr` rule, if the snapshot has one.
    stream_backoff_cap: Option<u32>,
    /// Player request mark, from the `!vf-request` rule, if the snapshot has one.
    no_ad_playback: Option<request_policy::NoAdPlayback>,
    /// Whether any generic `##.class` or `###id` rule exists. Without one, generic hiding can
    /// match nothing, so the page does not need to report its classes and ids.
    generic_hiding: bool,
    pages: Mutex<VecDeque<(String, Arc<PageHiding>)>>,
}

impl Snapshot {
    fn new(generation: u64, compiled: Compiled) -> Self {
        let Compiled {
            engine,
            scoped,
            prune,
            stream_backoff_cap,
            no_ad_playback,
            generic_hiding,
        } = compiled;
        Self {
            generation,
            engine,
            scoped,
            prune,
            stream_backoff_cap,
            no_ad_playback,
            generic_hiding,
            pages: Mutex::new(VecDeque::with_capacity(MAX_CACHED_PAGES)),
        }
    }

    fn remember_page(&self, key: &str, resources: &UrlSpecificResources) -> Arc<PageHiding> {
        let page = Arc::new(PageHiding {
            generichide: resources.generichide,
            exceptions: resources.exceptions.clone(),
        });
        let mut pages = self.pages.lock().unwrap_or_else(|e| e.into_inner());
        pages.retain(|(known, _)| known != key);
        pages.truncate(MAX_CACHED_PAGES - 1);
        pages.push_front((key.to_owned(), Arc::clone(&page)));
        page
    }

    fn page_hiding(&self, key: &str) -> Arc<PageHiding> {
        {
            let mut pages = self.pages.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(idx) = pages.iter().position(|(known, _)| known == key) {
                let entry = pages.remove(idx).unwrap();
                let page = Arc::clone(&entry.1);
                pages.push_front(entry);
                return page;
            }
        }
        let resources = self.engine.url_cosmetic_resources(key);
        self.remember_page(key, &resources)
    }

    fn check_request(&self, request: &Request, source_url: &str) -> bool {
        let result = self.engine.check_network_request(request);
        if result.should_block() {
            return true;
        }
        let Some(scoped_res) = self
            .scoped
            .as_ref()
            .and_then(|s| s.check(request, extract_hostname(source_url)))
        else {
            return false;
        };
        if !scoped_res.should_block() {
            return false;
        }
        if !scoped_res.important
            && (result.exception.is_some()
                || self
                    .engine
                    .check_network_request_subset(request, true, false)
                    .exception
                    .is_some())
        {
            return false;
        }
        true
    }
}

fn page_key(url: &str) -> &str {
    url.split('#').next().unwrap_or(url)
}

pub struct VireofluxContentFilter {
    update: Mutex<()>,
    active: RwLock<Snapshot>,
}

/// Verifies a UTF-8 rule snapshot and builds its network and cosmetic matcher.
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
    let Some(compiled) = (unsafe { compile_snapshot(rules, length, expected_sha256) }) else {
        return ptr::null_mut();
    };
    Box::into_raw(Box::new(VireofluxContentFilter {
        update: Mutex::new(()),
        active: RwLock::new(Snapshot::new(1, compiled)),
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
/// When non-null, `filter` must be a live handle from `vireoflux_content_filter_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_generation(
    filter: *const VireofluxContentFilter,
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
        let (main_rules, scoped) = scoped::partition(text);
        let generic_hiding = has_generic_class_id_hiding(&main_rules);
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(
            main_rules,
            ParseOptions {
                rule_types: RuleTypes::All,
                ..ParseOptions::default()
            },
        );
        Some(Compiled {
            engine: Engine::new_with_filter_set(filters),
            scoped,
            prune,
            stream_backoff_cap,
            no_ad_playback,
            generic_hiding,
        })
    })
    .ok()
    .flatten()
}

struct Compiled {
    engine: Engine,
    scoped: Option<Scoped>,
    prune: PruneRules,
    stream_backoff_cap: Option<u32>,
    no_ad_playback: Option<request_policy::NoAdPlayback>,
    generic_hiding: bool,
}

/// Whether `rules` hold a rule that adblock-rust files as generic class or id hiding: a plain
/// `##.class` or `###id` selector with no hostname, or with negated hostnames only. Exception
/// (`#@#`) and procedural rules hide nothing generically and are not counted. Only lines with
/// `##` are parsed, so network rules cost one substring search.
fn has_generic_class_id_hiding(rules: &str) -> bool {
    let options = ParseOptions {
        rule_types: RuleTypes::CosmeticOnly,
        ..ParseOptions::default()
    };
    rules
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('!') && line.contains("##"))
        .any(|line| {
            let Ok(ParsedLine::Cosmetic(rule)) = parse_filter(line, false, options) else {
                return false;
            };
            if rule.mask.contains(CosmeticFilterMask::UNHIDE) {
                return false;
            }
            let generic = if rule.has_hostname_constraint() {
                rule.hidden_generic_rule()
            } else {
                Some(rule)
            };
            generic.is_some_and(|rule| {
                rule.plain_css_selector()
                    .is_some_and(|selector| selector.starts_with('.') || selector.starts_with('#'))
            })
        })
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
            .is_ok_and(|active| active.check_request(&request, source_url))
    }))
    .unwrap_or(false)
}

const MAX_COSMETIC_SELECTORS: usize = 256;
const MAX_COSMETIC_SELECTOR_BYTES: usize = 256;
const MAX_COSMETIC_TOTAL_BYTES: usize = 16 * 1024;
const MAX_TOKEN_INPUT_BYTES: usize = 16 * 1024;

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VireofluxCosmeticStatus {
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
) -> VireofluxCosmeticStatus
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
        return VireofluxCosmeticStatus::Empty;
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
        let key = page_key(url_str);
        let resources = active.engine.url_cosmetic_resources(key);
        active.remember_page(key, &resources);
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
    .unwrap_or(VireofluxCosmeticStatus::InternalError)
}

/// Writes newline-delimited generic CSS hide selectors (`##.class`, `###id`) matching the
/// space-separated `classes` and `ids` observed at `url`, honoring `$generichide` and `#@#`.
///
/// # Safety
/// A non-null `filter` must be a live handle, `url`, `classes`, and `ids` NUL-terminated UTF-8
/// strings, `out_len` writable, and `out_buf` writable for `out_cap` bytes when `out_cap > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_hidden_selectors(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
    classes: *const c_char,
    ids: *const c_char,
    out_buf: *mut c_char,
    out_cap: usize,
    out_len: *mut usize,
) -> VireofluxCosmeticStatus {
    if !out_len.is_null() {
        // SAFETY: Caller provides writable out_len when non-null.
        unsafe { *out_len = 0 };
    }
    if filter.is_null() || url.is_null() || classes.is_null() || ids.is_null() || out_len.is_null()
    {
        return VireofluxCosmeticStatus::InvalidInput;
    }
    if out_cap > 0 && out_buf.is_null() {
        return VireofluxCosmeticStatus::InvalidInput;
    }

    // SAFETY: Caller guarantees live handle and NUL-terminated C strings.
    let (filter, url_res, classes_res, ids_res) = unsafe {
        (
            &*filter,
            CStr::from_ptr(url).to_str(),
            CStr::from_ptr(classes).to_str(),
            CStr::from_ptr(ids).to_str(),
        )
    };
    let (Ok(url_str), Ok(classes_str), Ok(ids_str)) = (url_res, classes_res, ids_res) else {
        return VireofluxCosmeticStatus::InvalidInput;
    };
    if classes_str.len() > MAX_TOKEN_INPUT_BYTES || ids_str.len() > MAX_TOKEN_INPUT_BYTES {
        return VireofluxCosmeticStatus::InvalidInput;
    }

    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return VireofluxCosmeticStatus::InternalError;
        };
        if !active.generic_hiding {
            return VireofluxCosmeticStatus::Empty;
        }
        let page = active.page_hiding(page_key(url_str));
        if page.generichide {
            return VireofluxCosmeticStatus::Empty;
        }
        let matched = active.engine.hidden_class_id_selectors(
            classes_str.split_ascii_whitespace(),
            ids_str.split_ascii_whitespace(),
            &page.exceptions,
        );
        // SAFETY: out_buf/out_cap/out_len were validated above.
        unsafe {
            write_validated_selectors(
                matched.iter().map(String::as_str),
                out_buf,
                out_cap,
                out_len,
            )
        }
    }))
    .unwrap_or(VireofluxCosmeticStatus::InternalError)
}

/// Reports whether generic class and id hiding can match anything at `url`: the active snapshot
/// holds a generic `##.class` or `###id` rule and the page is not excepted with `$generichide`.
/// When false, the page need not report its classes and ids to
/// [`vireoflux_content_filter_hidden_selectors`].
///
/// # Safety
/// A non-null `filter` must be a live handle and `url` NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_generic_hiding(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
) -> bool {
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return false;
    };
    // SAFETY: url is NULL or NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return false;
    };
    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return false;
        };
        active.generic_hiding && !active.page_hiding(page_key(url)).generichide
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

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VireofluxResponseStatus {
    Pruned = 0,
    Unchanged = 1,
    BufferTooSmall = 2,
    InvalidInput = 3,
    InternalError = 4,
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
pub unsafe extern "C" fn vireoflux_content_filter_response_applies(
    filter: *const VireofluxContentFilter,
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

/// Maximum body length, in bytes, that [`vireoflux_content_filter_prune_response`] rewrites.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_response_max_bytes() -> usize {
    response::MAX_RESPONSE_BYTES
}

/// Applies the active snapshot's prune rules for `url` and `options` to a response body.
///
/// On `Pruned`, `out_buf` holds the rewritten body and `*out_len` its length. The result is
/// never longer than `length`, so `out_cap >= length` always suffices. Every other status
/// means the caller must deliver the original body unchanged. Passing `out_buf == body` with
/// `out_cap >= length` rewrites the body in place, without a second buffer; any status other
/// than `Pruned` then leaves it untouched.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` must be a NUL-terminated UTF-8 string,
/// `options` NULL or NUL-terminated, `body` readable for `length` bytes, `out_len` writable,
/// and `out_buf` writable for `out_cap` bytes when `out_cap > 0`. `body` and `out_buf` must
/// either be the same pointer or not overlap.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_prune_response(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
    options: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireofluxResponseStatus {
    if !out_len.is_null() {
        // SAFETY: Caller provides writable out_len when non-null.
        unsafe { *out_len = 0 };
    }
    // SAFETY: The caller keeps the handle live for this call.
    let filter = unsafe { filter.as_ref() };
    if filter.is_none() || url.is_null() || out_len.is_null() || (length > 0 && body.is_null()) {
        return VireofluxResponseStatus::InvalidInput;
    }
    if out_cap > 0 && out_buf.is_null() {
        return VireofluxResponseStatus::InvalidInput;
    }
    let in_place = length > 0 && ptr::eq(out_buf.cast_const(), body);
    if in_place && out_cap < length {
        return VireofluxResponseStatus::InvalidInput;
    }
    if length > response::MAX_RESPONSE_BYTES {
        return VireofluxResponseStatus::Unchanged;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url_str), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return VireofluxResponseStatus::InvalidInput;
    };
    let input: &[u8] = if length == 0 {
        &[]
    } else {
        // SAFETY: body is non-null and readable for length bytes.
        unsafe { slice::from_raw_parts(body, length) }
    };

    catch_unwind(AssertUnwindSafe(|| {
        let Some(filter) = filter else {
            return VireofluxResponseStatus::InvalidInput;
        };
        let Ok(active) = filter.active.read() else {
            return VireofluxResponseStatus::InternalError;
        };
        let Some(removals) = active.prune.plan(url_str, &Options::parse(options), input) else {
            return VireofluxResponseStatus::Unchanged;
        };
        let rewritten_len = removals.output_len(input.len());
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireofluxResponseStatus::BufferTooSmall;
        }
        if in_place {
            // SAFETY: out_buf is the body pointer, writable for out_cap >= length bytes, and
            // `input` is not used past the plan above.
            let buf = unsafe { slice::from_raw_parts_mut(out_buf, length) };
            // compact checks the ranges before its first write, so a refusal leaves the body
            // untouched, and on success it returns exactly `rewritten_len`.
            return match removals.compact(buf) {
                Some(_) => VireofluxResponseStatus::Pruned,
                None => VireofluxResponseStatus::InternalError,
            };
        }
        if rewritten_len > 0 {
            // SAFETY: out_buf is non-null (out_cap > 0), writable for out_cap >= rewritten_len
            // bytes and, per the contract, does not overlap `body`.
            let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
            removals.write_kept(input, out);
        }
        VireofluxResponseStatus::Pruned
    }))
    .unwrap_or(VireofluxResponseStatus::InternalError)
}

/// Largest streaming response, in bytes, that [`vireoflux_content_filter_stream_rewrite`]
/// inspects. The caller buffers only responses that declare a length up to this size.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_stream_policy_max_bytes() -> usize {
    stream_policy::MAX_STREAM_POLICY_BYTES
}

/// Reports whether the active snapshot caps streaming waits and `url` is a streaming request
/// (`https://*.googlevideo.com/videoplayback?...sabr=1...`) whose small response may carry one.
///
/// # Safety
/// A non-null `filter` must be a live handle and `url` NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_stream_applies(
    filter: *const VireofluxContentFilter,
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
pub unsafe extern "C" fn vireoflux_content_filter_stream_rewrite(
    filter: *const VireofluxContentFilter,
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
        match active.stream_backoff_cap {
            Some(cap) if stream_policy::is_stream_url(url) => stream_policy::cap_backoff(body, cap),
            _ => false,
        }
    }))
    .unwrap_or(false)
}

/// Largest request body, in bytes, that [`vireoflux_content_filter_rewrite_request`] inspects.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_request_max_bytes() -> usize {
    request_policy::MAX_REQUEST_BYTES
}

/// Most bytes [`vireoflux_content_filter_rewrite_request`] adds to a request body.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_request_max_growth() -> usize {
    request_policy::MAX_GROWTH
}

/// Reports whether the active snapshot marks player requests with these `options` and `url` is
/// the player endpoint, so the engine reads only request bodies it may rewrite.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` and `options` must be NULL or
/// NUL-terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_request_applies(
    filter: *const VireofluxContentFilter,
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

/// Marks a player request body as playback without ads (`isInlinePlaybackNoAd`), when the
/// active snapshot enables it for these `options`.
///
/// On `Pruned` (rewritten), `out_buf` holds the new body and `*out_len` its length, at most
/// `length + vireoflux_request_max_growth()`. Every other status means the caller must send the
/// original body unchanged.
///
/// # Safety
/// A non-null `filter` must be a live handle. `url` must be a NUL-terminated string, `options`
/// NULL or NUL-terminated, `body` readable for `length` bytes, `out_len` writable, and `out_buf`
/// writable for `out_cap` bytes without overlapping `body`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_content_filter_rewrite_request(
    filter: *const VireofluxContentFilter,
    url: *const c_char,
    options: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireofluxResponseStatus {
    if out_len.is_null() {
        return VireofluxResponseStatus::InvalidInput;
    }
    // SAFETY: out_len is non-null and writable.
    unsafe { *out_len = 0 };
    // SAFETY: The caller keeps the handle live for this call.
    let Some(filter) = (unsafe { filter.as_ref() }) else {
        return VireofluxResponseStatus::InvalidInput;
    };
    if url.is_null() || body.is_null() || length == 0 || out_buf.is_null() {
        return VireofluxResponseStatus::InvalidInput;
    }
    if ptr::eq(out_buf.cast_const(), body)
        || (out_buf.cast_const() < body.wrapping_add(length)
            && body < out_buf.cast_const().wrapping_add(out_cap))
    {
        return VireofluxResponseStatus::InvalidInput;
    }
    // SAFETY: Both strings are NULL or NUL-terminated per the contract.
    let (Some(url), Some(options)) = (unsafe { optional_str(url) }, unsafe {
        optional_str(options)
    }) else {
        return VireofluxResponseStatus::InvalidInput;
    };
    if length > request_policy::MAX_REQUEST_BYTES {
        return VireofluxResponseStatus::Unchanged;
    }
    // SAFETY: body is non-null and readable for length bytes.
    let input = unsafe { slice::from_raw_parts(body, length) };
    catch_unwind(AssertUnwindSafe(|| {
        let Ok(active) = filter.active.read() else {
            return VireofluxResponseStatus::InternalError;
        };
        let enabled = active
            .no_ad_playback
            .as_ref()
            .is_some_and(|rule| rule.active(&Options::parse(options)));
        let Some(edit) = enabled.then(|| request_policy::plan(url, input)).flatten() else {
            return VireofluxResponseStatus::Unchanged;
        };
        let rewritten_len = edit.output_len(length);
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireofluxResponseStatus::BufferTooSmall;
        }
        // SAFETY: out_buf is writable for out_cap >= rewritten_len bytes and does not overlap.
        let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
        edit.write(input, out);
        VireofluxResponseStatus::Pruned
    }))
    .unwrap_or(VireofluxResponseStatus::InternalError)
}

/// Reports whether `url` is the TV settings endpoint that receives the VireoFlux TV category.
/// Independent of rule snapshots and of the FluxShield switch.
///
/// # Safety
/// `url` must be NULL or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_settings_entry_applies(url: *const c_char) -> bool {
    if url.is_null() {
        return false;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return false;
    };
    catch_unwind(|| settings_entry::applies(url)).unwrap_or(false)
}

/// Most bytes [`vireoflux_settings_entry_insert`] adds to a body.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_settings_entry_max_growth() -> usize {
    settings_entry::MAX_ENTRY_LEN + 1
}

/// Adds the fixed VireoFlux TV category as the first item of the TV Settings page, in the
/// language of `locale` (a system locale such as `es-US`; NULL or unknown means English).
///
/// On `Pruned` (rewritten), `out_buf` holds the new body and `*out_len` its length, at most
/// `length + vireoflux_settings_entry_max_growth()`. Every other status means the caller must
/// deliver the original body unchanged.
///
/// # Safety
/// `url` must be a NUL-terminated string, `locale` NULL or a NUL-terminated string, `body`
/// readable for `length` bytes, `out_len`
/// writable, and `out_buf` writable for `out_cap` bytes without overlapping `body`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_settings_entry_insert(
    url: *const c_char,
    locale: *const c_char,
    body: *const u8,
    length: usize,
    out_buf: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> VireofluxResponseStatus {
    if out_len.is_null() {
        return VireofluxResponseStatus::InvalidInput;
    }
    // SAFETY: out_len is non-null and writable.
    unsafe { *out_len = 0 };
    if url.is_null() || body.is_null() || length == 0 || out_buf.is_null() {
        return VireofluxResponseStatus::InvalidInput;
    }
    // SAFETY: url is non-null and NUL-terminated per the contract.
    let Some(url) = (unsafe { optional_str(url) }) else {
        return VireofluxResponseStatus::InvalidInput;
    };
    if length > response::MAX_RESPONSE_BYTES {
        return VireofluxResponseStatus::Unchanged;
    }
    // SAFETY: body is non-null and readable for length bytes.
    let input = unsafe { slice::from_raw_parts(body, length) };
    if ptr::eq(out_buf.cast_const(), body)
        || (out_buf.cast_const() < body.wrapping_add(length)
            && body < out_buf.cast_const().wrapping_add(out_cap))
    {
        return VireofluxResponseStatus::InvalidInput;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let Some((point, non_empty)) = settings_entry::insertion_point(url, input) else {
            return VireofluxResponseStatus::Unchanged;
        };
        // SAFETY: locale is NULL or NUL-terminated per the contract.
        let entry = settings_entry::entry(unsafe { optional_str(locale) }.unwrap_or(""));
        let rewritten_len = settings_entry::output_len(length, entry, non_empty);
        // SAFETY: out_len is non-null and writable.
        unsafe { *out_len = rewritten_len };
        if rewritten_len > out_cap {
            return VireofluxResponseStatus::BufferTooSmall;
        }
        // SAFETY: out_buf is writable for out_cap >= rewritten_len bytes and does not overlap.
        let out = unsafe { slice::from_raw_parts_mut(out_buf, rewritten_len) };
        settings_entry::write(input, entry, point, non_empty, out);
        VireofluxResponseStatus::Pruned
    }))
    .unwrap_or(VireofluxResponseStatus::InternalError)
}

/// Returns `true` when the module carries at least one trust anchor for the signed rule channel.
#[unsafe(no_mangle)]
pub extern "C" fn vireoflux_rules_channel_available() -> bool {
    catch_unwind(|| !channel::packaged_anchors().is_empty()).unwrap_or(false)
}

/// Verifies a signed rule manifest against the packaged trust anchors.
///
/// On success writes the generation, the exact rule byte length and the rule SHA-256 digest,
/// which the caller then passes to [`vireoflux_content_filter_replace`] with the rule text.
/// On failure the outputs are zeroed.
///
/// # Safety
/// `manifest` must be readable for `length` bytes, `signature` for 64 bytes, `out_generation`
/// and `out_size` writable, and `out_sha256` writable for 32 bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_rules_manifest_verify(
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
        VireofluxContentFilter, VireofluxResponseStatus, vireoflux_content_filter_blocks,
        vireoflux_content_filter_cosmetic_selectors, vireoflux_content_filter_create,
        vireoflux_content_filter_destroy, vireoflux_content_filter_generation,
        vireoflux_content_filter_generic_hiding, vireoflux_content_filter_hidden_selectors,
        vireoflux_content_filter_prune_response, vireoflux_content_filter_replace,
        vireoflux_content_filter_request_applies, vireoflux_content_filter_response_applies,
        vireoflux_content_filter_rewrite_request, vireoflux_content_filter_stream_applies,
        vireoflux_content_filter_stream_rewrite, vireoflux_request_max_bytes,
        vireoflux_request_max_growth, vireoflux_response_max_bytes,
        vireoflux_rules_channel_available, vireoflux_rules_manifest_verify,
    };
    use sha2::{Digest, Sha256};
    use std::ffi::{CString, c_char};
    use std::ptr;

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
        assert!(vireoflux_rules_channel_available());
        // The fixture is signed with a test key that is not packaged, so it must be rejected.
        let manifest = include_bytes!("../tests/fixtures/channel/rules.manifest");
        let signature = include_bytes!("../tests/fixtures/channel/rules.manifest.sig");
        let (mut generation, mut size, mut sha) = (7u64, 7usize, [7u8; 32]);
        // SAFETY: All buffers are live locals of the stated sizes.
        let ok = unsafe {
            vireoflux_rules_manifest_verify(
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
            vireoflux_rules_manifest_verify(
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
        assert_thread_safe::<VireofluxContentFilter>();
    }

    #[test]
    fn bundled_production_rules_verify_sha256_and_keep_playback_allowed() {
        let rules = include_bytes!("../lists/default-rules.txt");
        let sha_hex = include_str!("../lists/default-rules.sha256").trim();
        assert_eq!(sha_hex.len(), 64);
        let mut digest = [0u8; 32];
        for (idx, slot) in digest.iter_mut().enumerate() {
            *slot = u8::from_str_radix(&sha_hex[idx * 2..idx * 2 + 2], 16).expect("valid hex");
        }

        let handle = unsafe {
            vireoflux_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(
            !handle.is_null(),
            "bundled default-rules.txt must pass SHA-256 verification"
        );
        assert_eq!(unsafe { vireoflux_content_filter_generation(handle) }, 1);
        let text = std::str::from_utf8(rules).expect("UTF-8 rules");
        assert!(
            !text.contains(".invalid") && !text.contains("vireoflux-"),
            "verification fixtures must stay in tests/fixtures, not the packaged rules"
        );
        // The packaged rules hold no generic class or id hiding, so the TV page never needs to
        // report its classes and ids, and a query answers Empty without a lookup.
        let tv = CString::new("https://www.youtube.com/tv").unwrap();
        assert!(!unsafe { vireoflux_content_filter_generic_hiding(handle, tv.as_ptr()) });
        let tokens = CString::new("ytlr-app ad").unwrap();
        let mut sel_buf = vec![0 as c_char; 256];
        let mut sel_len = 0usize;
        assert_eq!(
            unsafe {
                vireoflux_content_filter_hidden_selectors(
                    handle,
                    tv.as_ptr(),
                    tokens.as_ptr(),
                    tokens.as_ptr(),
                    sel_buf.as_mut_ptr(),
                    sel_buf.len(),
                    &mut sel_len,
                )
            },
            super::VireofluxCosmeticStatus::Empty
        );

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
            "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
            "https://www.youtube.com/tv",
            "script",
        ));
        assert!(check(
            "https://www.youtube.com/api/stats/ads?ver=2",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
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
        // TV ad-stream initialization is blocked despite the googlevideo exception; content
        // initialization and playback are not.
        assert!(check(
            "https://rr1---sn-4g5e6nsz.googlevideo.com/initplayback?source=youtube&oeis=1&c=TVHTML5&oad=3200&ovd=1",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
        ));
        assert!(!check(
            "https://rr1---sn-4g5e6nsz.googlevideo.com/initplayback?source=youtube&oeis=1&c=TVHTML5&ovd=1",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
        ));
        assert!(!check(
            "https://rr1---sn-4g5e6nsz.googlevideo.com/initplayback?source=youtube&c=WEB&oad=3200",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
        ));
        assert!(check(
            "https://www.youtube.com/youtubei/v1/log_event?alt=json",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
        ));
        // Mid-roll ad-break requests of the TV player are blocked; the player request itself is
        // covered by the false-positive guards below.
        assert!(check(
            "https://www.youtube.com/youtubei/v1/player/ad_break?prettyPrint=false",
            "https://www.youtube.com/tv",
            "xmlhttprequest",
        ));
        // Ad-serving SDK and tag hosts are blocked as third-party requests.
        assert!(check(
            "https://imasdk.googleapis.com/js/sdkloader/ima3.js",
            "https://www.youtube.com/tv",
            "script",
        ));
        assert!(check(
            "https://www.googletagservices.com/tag/js/gpt.js",
            "https://www.youtube.com/tv",
            "script",
        ));
        // False-positive guards: the TV surface's own player, API, artwork and media stay allowed.
        for (url, kind) in [
            (
                "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                "xmlhttprequest",
            ),
            ("https://www.youtube.com/youtubei/v1/next", "xmlhttprequest"),
            (
                "https://youtubei.googleapis.com/youtubei/v1/browse",
                "xmlhttprequest",
            ),
            (
                "https://www.youtube.com/s/player/0123abcd/tv-player-ias.vflset/base.js",
                "script",
            ),
            ("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg", "image"),
            (
                "https://rr3---sn-a5mekn6r.googlevideo.com/videoplayback?itag=399",
                "xmlhttprequest",
            ),
        ] {
            assert!(
                !check(url, "https://www.youtube.com/tv", kind),
                "false positive: {url}"
            );
        }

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
        assert_eq!(unsafe { vireoflux_content_filter_generation(handle) }, 1);

        let tv_url = CString::new("https://www.youtube.com/tv#/watch?v=dQw4w9WgXcQ").unwrap();
        let mut css_buf = vec![0 as std::ffi::c_char; 2048];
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
        assert!(css_str.contains("ytlr-tv-masthead-renderer"));
        // Paid promotion notices are a user option (prune rule gated by clarity.paid-overlay), never
        // hidden unconditionally by cosmetic rules.
        assert!(!css_str.contains("ytlr-paid-content-overlay-renderer"));
        assert!(!css_str.contains("ytlr-feed-nudge-renderer"));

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

    #[test]
    fn verification_fixtures_cover_exceptions_scopes_and_cosmetics() {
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
            vireoflux_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(!handle.is_null());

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
        // Scoped `$denyallow=` fixture: blocks third-party ad beacon except on allowed host.
        assert!(check(
            "https://scoped-ad.vireoflux.invalid/pixel.js",
            "https://www.youtube.com/tv",
            "script",
        ));
        assert!(!check(
            "https://cdn-allowed.vireoflux.invalid/ad-sdk/pixel.js",
            "https://www.youtube.com/tv",
            "script",
        ));

        let mut css_buf = vec![0 as std::ffi::c_char; 2048];
        let mut out_len = 0usize;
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

        // Verify generic `##.class` / `###id` hidden selectors and `#@#.class` page exception.
        let classes =
            CString::new("vireoflux-generic-ad vireoflux-generic-exempt safe-card").unwrap();
        let ids = CString::new("vireoflux-generic-banner-id").unwrap();
        let status_gen = unsafe {
            vireoflux_content_filter_hidden_selectors(
                handle,
                cosmetic_url.as_ptr(),
                classes.as_ptr(),
                ids.as_ptr(),
                css_buf.as_mut_ptr(),
                css_buf.len(),
                &mut out_len,
            )
        };
        assert_eq!(status_gen, super::VireofluxCosmeticStatus::Ok);
        let gen_str = unsafe { std::ffi::CStr::from_ptr(css_buf.as_ptr()) }
            .to_str()
            .unwrap();
        assert!(gen_str.contains(".vireoflux-generic-ad"));
        assert!(gen_str.contains("#vireoflux-generic-banner-id"));
        assert!(!gen_str.contains(".vireoflux-generic-exempt"));
        assert!(unsafe { vireoflux_content_filter_generic_hiding(handle, cosmetic_url.as_ptr()) });
        assert!(!unsafe {
            vireoflux_content_filter_generic_hiding(ptr::null(), cosmetic_url.as_ptr())
        });

        unsafe { vireoflux_content_filter_destroy(handle) };
    }

    #[test]
    fn generic_hiding_follows_adblock_generic_class_and_id_rules() {
        use super::has_generic_class_id_hiding as generic;
        use adblock::Engine;
        use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
        // The classifier must agree with the engine itself: a rule counts as generic exactly
        // when adblock-rust returns a selector for the page's classes and ids.
        let engine_matches = |rules: &str| -> bool {
            let mut filters = FilterSet::new(false);
            filters.add_filter_list(
                rules.to_owned(),
                ParseOptions {
                    rule_types: RuleTypes::All,
                    ..ParseOptions::default()
                },
            );
            let engine = Engine::new_with_filter_set(filters);
            let exceptions = engine
                .url_cosmetic_resources("https://www.youtube.com/tv")
                .exceptions;
            !engine
                .hidden_class_id_selectors(["ad-banner"], ["ad-frame"], &exceptions)
                .is_empty()
        };
        for (rules, expected) in [
            ("##.ad-banner", true),
            ("###ad-frame", true),
            ("##.ad-banner > div", true),
            // Negated hostnames only: adblock-rust files the rule as generic.
            ("~example.com##.ad-banner", true),
            ("", false),
            ("||ads.example^\n@@||cdn.example^", false),
            ("! ##.ad-banner", false),
            ("www.youtube.com##ytlr-ad-slot-renderer", false),
            ("example.com##.ad-banner", false),
            ("##ytlr-ad-slot-renderer", false),
            ("#@#.ad-banner", false),
        ] {
            assert_eq!(generic(rules), expected, "classifier: {rules}");
            assert_eq!(engine_matches(rules), expected, "engine: {rules}");
        }
    }

    #[test]
    fn scoped_rules_and_generation_replacement_invalidate_page_hiding() {
        let gen1 = b"##.gen1-ad\ncosmetic.test#@#.gen1-ad\n/ad-sdk/*$script,domain=tv.test,denyallow=cdn.tv.test\n@@||partner.tv.test/ad-sdk/allow.js$script\n";
        let gen1_sha = Sha256::digest(gen1);
        let handle = unsafe {
            vireoflux_content_filter_create(gen1.as_ptr(), gen1.len(), gen1_sha.as_ptr())
        };
        assert!(!handle.is_null());
        assert_eq!(unsafe { vireoflux_content_filter_generation(handle) }, 1);

        let check = |url: &str, src: &str| -> bool {
            let cu = CString::new(url).unwrap();
            let cs = CString::new(src).unwrap();
            let ck = CString::new("script").unwrap();
            let cm = CString::new("GET").unwrap();
            unsafe {
                vireoflux_content_filter_blocks(
                    handle,
                    cu.as_ptr(),
                    cs.as_ptr(),
                    ck.as_ptr(),
                    cm.as_ptr(),
                )
            }
        };
        assert!(check(
            "https://ads.other.test/ad-sdk/init.js",
            "https://tv.test/watch"
        ));
        assert!(!check(
            "https://cdn.tv.test/ad-sdk/init.js",
            "https://tv.test/watch"
        ));
        assert!(!check(
            "https://partner.tv.test/ad-sdk/allow.js",
            "https://tv.test/watch"
        ));

        // On cosmetic.test, `.gen1-ad` is exempted in generation 1.
        let url = CString::new("https://cosmetic.test/page").unwrap();
        let cls = CString::new("gen1-ad").unwrap();
        let ids = CString::new("").unwrap();
        let mut buf = vec![0 as std::ffi::c_char; 256];
        let mut len = 0usize;
        assert_eq!(
            unsafe {
                vireoflux_content_filter_hidden_selectors(
                    handle,
                    url.as_ptr(),
                    cls.as_ptr(),
                    ids.as_ptr(),
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut len,
                )
            },
            super::VireofluxCosmeticStatus::Empty
        );

        // Replace with generation 2 removing the exception without changing URL: cached PageHiding must drop!
        let gen2 = b"##.gen1-ad\n";
        let gen2_sha = Sha256::digest(gen2);
        assert!(unsafe {
            vireoflux_content_filter_replace(
                handle,
                2,
                gen2.as_ptr(),
                gen2.len(),
                gen2_sha.as_ptr(),
            )
        });
        assert_eq!(unsafe { vireoflux_content_filter_generation(handle) }, 2);
        assert_eq!(
            unsafe {
                vireoflux_content_filter_hidden_selectors(
                    handle,
                    url.as_ptr(),
                    cls.as_ptr(),
                    ids.as_ptr(),
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut len,
                )
            },
            super::VireofluxCosmeticStatus::Ok
        );

        unsafe { vireoflux_content_filter_destroy(handle) };
    }

    fn default_handle() -> *mut VireofluxContentFilter {
        let rules = include_bytes!("../lists/default-rules.txt");
        let sha_hex = include_str!("../lists/default-rules.sha256").trim();
        let mut digest = [0u8; 32];
        for (idx, slot) in digest.iter_mut().enumerate() {
            *slot = u8::from_str_radix(&sha_hex[idx * 2..idx * 2 + 2], 16).expect("valid hex");
        }
        // SAFETY: Both buffers are live for the call.
        let handle = unsafe {
            vireoflux_content_filter_create(rules.as_ptr(), rules.len(), digest.as_ptr())
        };
        assert!(!handle.is_null());
        handle
    }

    fn prune(
        handle: *const VireofluxContentFilter,
        url: &str,
        options: &str,
        body: &[u8],
    ) -> (VireofluxResponseStatus, Vec<u8>) {
        let c_url = CString::new(url).unwrap();
        let c_options = CString::new(options).unwrap();
        let mut out = vec![0u8; body.len()];
        let mut out_len = usize::MAX;
        // SAFETY: Valid pointers and capacities for the call.
        let status = unsafe {
            vireoflux_content_filter_prune_response(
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
        out.truncate(if status == VireofluxResponseStatus::Pruned {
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
            vireoflux_content_filter_prune_response(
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
        if status == VireofluxResponseStatus::Pruned {
            in_place.truncate(in_place_len);
            assert_eq!(in_place, out);
        } else {
            assert_eq!(in_place, body);
        }
        (status, out)
    }

    #[test]
    fn response_applies_ffi_follows_the_packaged_rules_and_options() {
        let handle = default_handle();
        let applies = |url: &str, options: &str| {
            let c_url = CString::new(url).unwrap();
            let c_options = CString::new(options).unwrap();
            // SAFETY: Live handle and NUL-terminated strings.
            unsafe {
                vireoflux_content_filter_response_applies(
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
            "https://youtubei.googleapis.com/youtubei/v1/player",
            "http://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com.evil.example/youtubei/v1/player",
        ] {
            assert!(!applies(url, "feed.shorts,feed.watched=80"), "{url}");
        }
        // SAFETY: NULL handle and url are rejected.
        assert!(!unsafe {
            vireoflux_content_filter_response_applies(ptr::null(), ptr::null(), ptr::null())
        });
        assert!(!unsafe {
            vireoflux_content_filter_response_applies(handle, ptr::null(), ptr::null())
        });
        assert_eq!(vireoflux_response_max_bytes(), 8 * 1024 * 1024);
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoflux_content_filter_destroy(handle) };
    }

    #[test]
    fn response_prune_ffi_reports_status_and_fails_open() {
        let handle = default_handle();
        let url = "https://www.youtube.com/youtubei/v1/player?x=1";
        let body = br#"{"playerAds":[1],"videoDetails":{"videoId":"abc"}}"#;
        assert_eq!(
            prune(handle, url, "", body),
            (
                VireofluxResponseStatus::Pruned,
                br#"{"videoDetails":{"videoId":"abc"}}"#.to_vec()
            )
        );

        let c_url = CString::new(url).unwrap();
        let mut small = [0u8; 4];
        let mut out_len = 0usize;
        // SAFETY: Valid pointers and capacities for the call.
        let status = unsafe {
            vireoflux_content_filter_prune_response(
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
        assert_eq!(status, VireofluxResponseStatus::BufferTooSmall);
        assert!(out_len > small.len());

        let other = "https://www.youtube.com/youtubei/v1/log_event";
        assert_eq!(
            prune(handle, other, "", body).0,
            VireofluxResponseStatus::Unchanged
        );
        // A malformed option list enables nothing but never fails the call.
        assert_eq!(
            prune(handle, url, "Bad Option", body).0,
            VireofluxResponseStatus::Pruned
        );

        let mut out = vec![0u8; body.len()];
        // SAFETY: NULL handle and url are rejected before any dereference.
        for (h, u) in [
            (ptr::null(), c_url.as_ptr()),
            (handle as *const _, ptr::null()),
        ] {
            let status = unsafe {
                vireoflux_content_filter_prune_response(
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
            assert_eq!(status, VireofluxResponseStatus::InvalidInput);
            assert_eq!(out_len, 0);
        }
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoflux_content_filter_destroy(handle) };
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
                vireoflux_content_filter_rewrite_request(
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
            assert!(vireoflux_content_filter_request_applies(
                handle,
                player.as_ptr(),
                none.as_ptr()
            ));
            assert!(vireoflux_content_filter_request_applies(
                handle,
                player.as_ptr(),
                ptr::null()
            ));
            assert!(!vireoflux_content_filter_request_applies(
                handle,
                player.as_ptr(),
                fast_forward.as_ptr()
            ));
            assert!(!vireoflux_content_filter_request_applies(
                handle,
                next.as_ptr(),
                none.as_ptr()
            ));
        }
        let cap = body.len() + vireoflux_request_max_growth();
        let (status, _, out) = rewrite(&player, &none, cap);
        assert_eq!(status, VireofluxResponseStatus::Pruned);
        assert_eq!(
            out,
            br#"{"videoId":"a","playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":true,"vis":0}}}"#
        );
        assert_eq!(
            rewrite(&player, &fast_forward, cap).0,
            VireofluxResponseStatus::Unchanged
        );
        assert_eq!(
            rewrite(&next, &none, cap).0,
            VireofluxResponseStatus::Unchanged
        );
        let (status, needed, _) = rewrite(&player, &none, body.len());
        assert_eq!(status, VireofluxResponseStatus::BufferTooSmall);
        assert_eq!(needed, cap);
        assert!(vireoflux_request_max_bytes() >= 64 * 1024);
    }

    #[test]
    fn packaged_rules_cap_streaming_waits_through_the_c_abi() {
        let handle = default_handle();
        let stream =
            CString::new("https://rr1---sn-x.googlevideo.com/videoplayback?sabr=1&rn=3").unwrap();
        let api = CString::new("https://www.youtube.com/youtubei/v1/player").unwrap();
        // SAFETY: Live handle and NUL-terminated strings.
        unsafe {
            assert!(vireoflux_content_filter_stream_applies(
                handle,
                stream.as_ptr()
            ));
            assert!(!vireoflux_content_filter_stream_applies(
                handle,
                api.as_ptr()
            ));
            assert!(!vireoflux_content_filter_stream_applies(
                handle,
                ptr::null()
            ));
        }
        // Part 35 (next-request policy) holding backoff_time_ms = 12000 (field 4).
        let mut body = vec![35, 3, 0x20, 0xe0, 0x5d];
        let original = body.clone();
        // SAFETY: body is writable for its length.
        let changed = unsafe {
            vireoflux_content_filter_stream_rewrite(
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
            vireoflux_content_filter_stream_rewrite(
                handle,
                api.as_ptr(),
                same.as_mut_ptr(),
                same.len(),
            )
        };
        assert!(!changed);
        assert_eq!(same, original);
        // SAFETY: handle came from the constructor and is no longer used.
        unsafe { vireoflux_content_filter_destroy(handle) };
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
            VireofluxResponseStatus::Unchanged
        );
        assert_eq!(
            prune(
                handle,
                browse,
                &format!("channel.hidden={c}"),
                body.as_bytes()
            )
            .0,
            VireofluxResponseStatus::Unchanged
        );
        let (status, out) = prune(
            handle,
            browse,
            &format!("channel.hidden={c}|{a}"),
            body.as_bytes(),
        );
        assert_eq!(status, VireofluxResponseStatus::Pruned);
        let out = String::from_utf8(out).unwrap();
        assert!(
            !out.contains(a) && out.contains(b) && out.contains(r#""v2""#),
            "{out}"
        );
        assert!(is_balanced_json(&out), "{out}");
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
    fn packaged_prune_rules_cover_shorts_ads_and_user_options() {
        let handle = default_handle();
        let reel = "https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence";
        let sequence = br#"{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"a"}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":true}}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":false}}}}]}"#;
        let (status, out) = prune(handle, reel, "", sequence);
        assert_eq!(status, VireofluxResponseStatus::Pruned);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"a"}}},{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":false}}}}]}"#
        );

        let search = "https://www.youtube.com/youtubei/v1/search";
        let results = br#"{"contents":[{"shelfRenderer":{"tvhtml5ShelfRendererType":"TVHTML5_SHELF_RENDERER_TYPE_SHORTS"}},{"shelfRenderer":{"tvhtml5ShelfRendererType":"TVHTML5_SHELF_RENDERER_TYPE_GRID","items":[{"tileRenderer":{"header":{"tileHeaderRenderer":{"thumbnailOverlays":[{"thumbnailOverlayTimeStatusRenderer":{}},{"thumbnailOverlayResumePlaybackRenderer":{"percentDurationWatched":95}}]}}}},{"tileRenderer":{"header":{"tileHeaderRenderer":{"thumbnailOverlays":[{"thumbnailOverlayResumePlaybackRenderer":{"percentDurationWatched":20}}]}}}},{"adSlotRenderer":{}}]}}]}"#;
        // Without options only the ad tile goes.
        let (status, out) = prune(handle, search, "", results);
        assert_eq!(status, VireofluxResponseStatus::Pruned);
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
        assert_eq!(status, VireofluxResponseStatus::Pruned);
        assert_eq!(String::from_utf8(out).unwrap(), r#"{"v":1}"#);
        assert_eq!(
            prune(handle, player, "ads.fast-forward", schedule).0,
            VireofluxResponseStatus::Unchanged
        );
        let next = "https://www.youtube.com/youtubei/v1/next";
        let (status, _) = prune(handle, next, "ads.fast-forward", schedule);
        assert_eq!(status, VireofluxResponseStatus::Pruned);

        // The Home masthead is an ad section beside the shelves: it goes, the shelves stay.
        let browse = "https://www.youtube.com/youtubei/v1/browse";
        let home = br#"{"contents":{"sectionListRenderer":{"contents":[{"tvMastheadRenderer":{"adBadge":{"metadataBadgeRenderer":{"style":"BADGE_STYLE_TYPE_AD_STARK"}}}},{"shelfRenderer":{"title":"kept"}}]}}}"#;
        let (status, out) = prune(handle, browse, "", home);
        assert_eq!(status, VireofluxResponseStatus::Pruned);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"contents":{"sectionListRenderer":{"contents":[{"shelfRenderer":{"title":"kept"}}]}}}"#
        );

        let next = "https://www.youtube.com/youtubei/v1/next";
        let watch = br#"{"endscreen":{"x":1},"paidContentOverlay":{"y":1},"messages":[{"youThereRenderer":{}},{"other":1}],"v":1}"#;
        assert_eq!(
            prune(handle, next, "", watch).0,
            VireofluxResponseStatus::Unchanged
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
        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoflux_content_filter_destroy(handle) };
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
        assert_eq!(status_off, VireofluxResponseStatus::Pruned);
        assert_eq!(out_off, drop_spans(browse_raw, &[(ad_slot_span, true)]));
        // With sign-in reminders hidden it also removes feedNudgeRenderer and keeps vidKeep0001,
        // vidWatch090, vidShort001 and the Shorts shelf byte-for-byte.
        let (status_off, out_off) =
            prune(handle, browse_url, "clarity.signin-reminder", browse_raw);
        assert_eq!(status_off, VireofluxResponseStatus::Pruned);
        let expected_off = drop_spans(browse_raw, &[(ad_slot_span, true), (nudge_span, true)]);
        assert_eq!(out_off, expected_off);

        // Threshold 95 leaves vidWatch090 (90%) untouched and produces the exact same bytes.
        let (status_w95, out_w95) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.watched=95",
            browse_raw,
        );
        assert_eq!(status_w95, VireofluxResponseStatus::Pruned);
        assert_eq!(out_w95, expected_off);

        // 2. browse.json with feed.watched=80: also removes vidWatch090 (inner span before vidShort001).
        let (status_w80, out_w80) = prune(
            handle,
            browse_url,
            "clarity.signin-reminder,feed.watched=80",
            browse_raw,
        );
        assert_eq!(status_w80, VireofluxResponseStatus::Pruned);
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
        assert_eq!(status_shorts, VireofluxResponseStatus::Pruned);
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
        assert_eq!(status_both, VireofluxResponseStatus::Pruned);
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
            VireofluxResponseStatus::Unchanged
        );
        assert_eq!(
            prune(
                handle,
                search_url,
                "clarity.paid-overlay,clarity.end-screen,clarity.signin-reminder,presence.still-watching,feed.watched=50",
                search_raw,
            )
            .0,
            VireofluxResponseStatus::Unchanged
        );

        // 6. search.json with feed.shorts ON: removes LOCKUP_CONTENT_TYPE_SHORT item and Shorts shelf;
        //    keeps UC_PLACEHOLDER_01 and vidSearch01 byte-for-byte.
        let search_str = std::str::from_utf8(search_raw).unwrap();
        let search_short_item = extract_element_obj(search_str, "\"vidShortS01\"", 18);
        let search_short_shelf =
            extract_element_obj(search_str, "\"TVHTML5_SHELF_RENDERER_TYPE_SHORTS\"", 8);
        let (status_s_shorts, out_s_shorts) = prune(handle, search_url, "feed.shorts", search_raw);
        assert_eq!(status_s_shorts, VireofluxResponseStatus::Pruned);
        assert_eq!(
            out_s_shorts,
            drop_spans(
                search_raw,
                &[(search_short_item, false), (search_short_shelf, false)]
            )
        );

        // SAFETY: The handle is live and owned by this test.
        unsafe { vireoflux_content_filter_destroy(handle) };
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
        assert_ne!(status, VireofluxResponseStatus::Pruned);

        // Each option removes its own entry and nothing else.
        for (option, marker) in entries {
            let (status, out) = prune(handle, url, option, raw);
            assert_eq!(status, VireofluxResponseStatus::Pruned, "{option}");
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
        unsafe { vireoflux_content_filter_destroy(handle) };
    }
}
