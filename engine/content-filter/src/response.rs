//! FluxShield response pruning for authorized TV responses.
//!
//! Prune rules are data carried in the verified rule snapshot as `!vf-prune` lines, which
//! the network matcher reads as comments. Each rule names the `youtubei/v1` endpoints it
//! applies to and either removes an object member at any depth or drops array elements
//! whose object matches a path test. Rules can depend on a user option passed per call.
//! The scanner works on raw bytes: members and elements that are kept are copied verbatim,
//! so numbers, escapes and key order are never re-encoded.
//! Any uncertainty (malformed JSON, excessive depth or size, unexpected URL) leaves the
//! response unchanged: pruning fails open and never blocks playback.

use crate::rotation::PlayerResponse;

/// Largest response body that is inspected. Larger bodies pass through unchanged.
pub(crate) const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
/// Deepest nesting that is inspected. Deeper documents pass through unchanged.
const MAX_DEPTH: usize = 256;
/// Only responses under these API prefixes are ever pruned: the site and its own API host.
const API_PREFIXES: [&str; 2] = [
    "https://www.youtube.com/youtubei/v1/",
    "https://youtubei.googleapis.com/youtubei/v1/",
];
/// Keeps player ads so the bundle can speed them up, the only option that does.
pub(crate) const FAST_FORWARD: &str = "ads.fast-forward";
/// Line prefix of a prune rule inside the rule list.
pub(crate) const RULE_PREFIX: &str = "!vf-prune ";
/// A `member` rule for a key that `element` rules also name. Engines before 0.1.27 removed only the
/// member and left an empty list item, so the line has a name they read as a comment.
const LOOSE_RULE_PREFIX: &str = "!vf-prune-loose ";
const MAX_RULES: usize = 256;
const MAX_PATH_STEPS: usize = 16;
const MAX_TOKEN_BYTES: usize = 128;
const MAX_OPTIONS: usize = 32;
/// Room for the option list including up to 200 hidden channel ids.
const MAX_OPTIONS_BYTES: usize = 8192;
/// Most items in one text option value, e.g. channel ids separated by `|`.
const MAX_OPTION_ITEMS: usize = 256;
const MAX_OPTION_ITEM_BYTES: usize = 64;

#[derive(Debug, PartialEq, Eq)]
#[cfg(test)]
pub(crate) enum PruneOutcome {
    /// At least one member or element was removed; holds the rewritten body.
    Pruned(Vec<u8>),
    /// Nothing to remove, or the input could not be inspected safely.
    Unchanged,
}

#[derive(Debug, Clone, PartialEq)]
enum Endpoint {
    /// Path after the API prefix, e.g. `player`.
    Exact(String),
    /// Path prefix ending in `/`, written `reel/*`.
    Under(String),
}

#[derive(Debug, Clone, PartialEq)]
enum Step {
    Key(Vec<u8>),
    /// `[]`: any element of an array.
    Element,
}

#[derive(Debug, Clone, PartialEq)]
enum Test {
    Exists,
    /// Exact raw JSON token: `true`, `"TEXT"` or a number written as in the response.
    Equals(Vec<u8>),
    /// Numeric value at least this large.
    AtLeast(f64),
    /// Numeric value at least the number given with the rule's option.
    AtLeastOption,
    /// String equal to one of the `|`-separated items given with the rule's option.
    EqualsOption,
    /// Raw string token equal to one of these quoted tokens, sorted for binary search.
    OneOf(Vec<Vec<u8>>),
}

#[derive(Debug, Clone, PartialEq)]
enum Action {
    /// Removes this member, with its value, wherever it appears.
    Member(Vec<u8>),
    /// Drops every array element whose object matches the path test.
    Element { path: Vec<Step>, test: Test },
}

#[derive(Debug, Clone, PartialEq)]
struct Rule {
    endpoints: Vec<Endpoint>,
    action: Action,
    option: Option<String>,
    /// With `unless`, the rule applies only while its option is absent.
    negated: bool,
}

/// The prune rules of one verified rule snapshot.
#[derive(Debug, Default)]
pub(crate) struct PruneRules {
    rules: Vec<Rule>,
}

/// Options enabled by the user for one call, e.g. `feed.shorts,feed.watched=80`. A value is a
/// number or a `|`-separated list of plain items such as channel ids.
pub(crate) struct Options<'a> {
    entries: Vec<(&'a str, Option<&'a str>)>,
}

impl<'a> Options<'a> {
    /// Parses a comma-separated option list. Invalid input enables no option.
    pub(crate) fn parse(text: &'a str) -> Self {
        let none = Self {
            entries: Vec::new(),
        };
        if text.len() > MAX_OPTIONS_BYTES {
            return none;
        }
        let mut entries = Vec::new();
        for item in text
            .split(',')
            .map(str::trim)
            .filter(|item| !item.is_empty())
        {
            let (name, value) = match item.split_once('=') {
                Some((name, value)) if number(value).is_some() || is_item_list(value) => {
                    (name, Some(value))
                }
                Some(_) => return none,
                None => (item, None),
            };
            if !is_option_name(name) || entries.len() == MAX_OPTIONS {
                return none;
            }
            entries.push((name, value));
        }
        Self { entries }
    }

    /// Whether the option `name` is enabled, with or without a value.
    pub(crate) fn has(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    /// Whether `name` is a valid option name.
    pub(crate) fn is_name(name: &str) -> bool {
        is_option_name(name)
    }

    fn get(&self, name: &str) -> Option<Option<&'a str>> {
        self.entries
            .iter()
            .find(|(known, _)| *known == name)
            .map(|(_, value)| *value)
    }
}

fn number(value: &str) -> Option<f64> {
    value.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// `|`-separated items of ASCII letters, digits, `_` and `-`.
fn is_item_list(value: &str) -> bool {
    let mut count = 0;
    value.split('|').all(|item| {
        count += 1;
        count <= MAX_OPTION_ITEMS
            && !item.is_empty()
            && item.len() <= MAX_OPTION_ITEM_BYTES
            && item
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

fn is_option_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

pub(crate) fn is_token(bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes.len() <= MAX_TOKEN_BYTES
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

impl PruneRules {
    /// Reads every `!vf-prune` line of a verified rule list. Returns `None` when any prune
    /// line is malformed, so a broken release is rejected as a whole.
    pub(crate) fn parse(list: &str) -> Option<Self> {
        let mut rules = Vec::new();
        for line in list.lines() {
            let line = line.trim();
            let Some(rest) = line
                .strip_prefix(RULE_PREFIX)
                .or_else(|| line.strip_prefix(LOOSE_RULE_PREFIX))
            else {
                continue;
            };
            if rules.len() == MAX_RULES {
                return None;
            }
            rules.push(parse_rule(rest)?);
        }
        Some(Self { rules })
    }

    fn active<'r, 's>(
        &'r self,
        url: &'s str,
        options: &'s Options<'s>,
    ) -> impl Iterator<Item = (&'r Rule, Option<&'s str>)> + use<'r, 's> {
        let path = endpoint_path(url);
        self.rules
            .iter()
            .filter(move |rule| {
                path.is_some_and(|path| rule.endpoints.iter().any(|e| e.matches(path)))
            })
            .filter_map(move |rule| match &rule.option {
                None => Some((rule, None)),
                Some(name) if rule.negated => options.get(name).is_none().then_some((rule, None)),
                Some(name) => options.get(name).map(|value| (rule, value)),
            })
            .filter(|(rule, value)| match &rule.action {
                // A threshold taken from an option needs that option to carry a number, and a
                // list test needs that option to carry items.
                Action::Element {
                    test: Test::AtLeastOption,
                    ..
                } => value.and_then(number).is_some(),
                Action::Element {
                    test: Test::EqualsOption,
                    ..
                } => value.is_some_and(is_item_list),
                _ => true,
            })
    }

    /// Rule syntax these rules need, as the release tool computes it for the manifest.
    #[cfg(test)]
    pub(crate) fn required_grammar(&self) -> u64 {
        if self.rules.iter().any(|rule| rule.negated) {
            return 3;
        }
        let uses_lists = self.rules.iter().any(|rule| {
            matches!(
                rule.action,
                Action::Element {
                    test: Test::EqualsOption,
                    ..
                }
            )
        });
        if uses_lists { 2 } else { 1 }
    }

    /// Returns true when at least one rule applies to `url` with these options.
    pub(crate) fn applies(&self, url: &str, options: &Options<'_>) -> bool {
        self.active(url, options).next().is_some()
    }

    /// Whether the fast-forward option disables a rule for `url`.
    fn keeps_ads(&self, url: &str, options: &Options<'_>) -> bool {
        options.has(FAST_FORWARD)
            && endpoint_path(url).is_some_and(|path| {
                self.rules.iter().any(|rule| {
                    rule.negated
                        && rule.option.as_deref() == Some(FAST_FORWARD)
                        && rule.endpoints.iter().any(|e| e.matches(path))
                })
            })
    }

    /// Finds what the rules for `url` and `options` remove from `body`, or why it stays unchanged.
    pub(crate) fn plan(&self, url: &str, options: &Options<'_>, body: &[u8]) -> Plan {
        if body.len() > MAX_RESPONSE_BYTES {
            return Plan::Unreadable;
        }
        let mut members = Vec::new();
        let mut elements = Vec::new();
        for (rule, value) in self.active(url, options) {
            match &rule.action {
                Action::Member(key) => members.push(key.as_slice()),
                Action::Element { path, test } => elements.push(ElementTest {
                    path,
                    test: match test {
                        Test::AtLeastOption => {
                            Test::AtLeast(value.and_then(number).unwrap_or(f64::INFINITY))
                        }
                        Test::EqualsOption => {
                            let mut tokens: Vec<Vec<u8>> = value
                                .unwrap_or_default()
                                .split('|')
                                .map(|item| format!("\"{item}\"").into_bytes())
                                .collect();
                            tokens.sort_unstable();
                            tokens.dedup();
                            Test::OneOf(tokens)
                        }
                        other => other.clone(),
                    },
                }),
            }
        }
        let unchanged = if self.keeps_ads(url, options) {
            Plan::KeptByOption
        } else {
            Plan::Nothing
        };
        if members.is_empty() && elements.is_empty() {
            return unchanged;
        }
        let mut scanner = Scanner::new(body, members, elements);
        if scanner.document().is_none() {
            return Plan::Unreadable;
        }
        if scanner.removals.is_empty() {
            return unchanged;
        }
        let mut ranges = scanner.removals;
        ranges.sort_unstable_by_key(|range| range.0);
        Plan::Remove(Removals::new(ranges))
    }

    /// Prunes `body` into a new buffer; the engine path writes into its own buffer instead.
    #[cfg(test)]
    pub(crate) fn prune(&self, url: &str, options: &Options<'_>, body: &[u8]) -> PruneOutcome {
        match self.plan(url, options, body) {
            Plan::Nothing | Plan::KeptByOption | Plan::Unreadable => PruneOutcome::Unchanged,
            Plan::Remove(removals) => {
                let mut out = vec![0; removals.output_len(body.len())];
                removals.write_kept(body, &mut out);
                PruneOutcome::Pruned(out)
            }
        }
    }
}

/// What to do with one response body. Every variant but `Remove` leaves it unchanged.
pub(crate) enum Plan {
    Remove(Removals),
    /// The rules matched nothing.
    Nothing,
    /// The rules matched nothing else, and the fast-forward option keeps this response's ads.
    KeptByOption,
    /// Malformed JSON, or beyond the depth or size limits.
    Unreadable,
}

/// Sorted, non-overlapping byte ranges to drop from the body they were planned for.
pub(crate) struct Removals {
    ranges: Vec<(usize, usize)>,
    removed: usize,
}

impl Removals {
    pub(crate) fn new(ranges: Vec<(usize, usize)>) -> Self {
        let removed = ranges.iter().map(|(start, end)| end - start).sum();
        Self { ranges, removed }
    }

    /// Length of the rewritten body; never more than `body_len`.
    pub(crate) fn output_len(&self, body_len: usize) -> usize {
        body_len - self.removed
    }

    /// Moves every kept byte of `buf` to its front, in place, and returns `output_len`. Returns
    /// `None`, before writing anything, when the ranges do not fit `buf`.
    pub(crate) fn compact(&self, buf: &mut [u8]) -> Option<usize> {
        let mut cursor = 0;
        let mut removed = 0;
        for &(start, end) in &self.ranges {
            if start < cursor || end < start || end > buf.len() {
                return None;
            }
            removed += end - start;
            cursor = end;
        }
        if removed != self.removed {
            return None;
        }
        let mut cursor = 0;
        let mut written = 0;
        for &(start, end) in &self.ranges {
            buf.copy_within(cursor..start, written);
            written += start - cursor;
            cursor = end;
        }
        buf.copy_within(cursor.., written);
        Some(written + buf.len() - cursor)
    }

    /// Copies every kept byte of `body` into `out`, which holds exactly `output_len` bytes.
    pub(crate) fn write_kept(&self, body: &[u8], out: &mut [u8]) {
        let mut cursor = 0;
        let mut written = 0;
        for &(start, end) in &self.ranges {
            let kept = &body[cursor..start];
            out[written..written + kept.len()].copy_from_slice(kept);
            written += kept.len();
            cursor = end;
        }
        out[written..].copy_from_slice(&body[cursor..]);
    }
}

impl Endpoint {
    fn matches(&self, path: &str) -> bool {
        match self {
            Self::Exact(name) => path == name,
            Self::Under(prefix) => path
                .strip_prefix(prefix.as_str())
                .is_some_and(|rest| !rest.is_empty()),
        }
    }
}

/// Returns the endpoint path after the API prefix, without query or fragment.
pub(crate) fn endpoint_path(url: &str) -> Option<&str> {
    let rest = API_PREFIXES
        .iter()
        .find_map(|prefix| url.strip_prefix(prefix))?;
    let path = rest.split(['?', '#']).next().unwrap_or(rest);
    (!path.is_empty()).then_some(path)
}

/// Grammar: `<endpoints> member <key> [if <option>]` or
/// `<endpoints> element <path>[=<token>|=@|>=<number>|>=@] [if <option>]`. `@` stands for the
/// value given with the rule's option: `>=@` a number, `=@` a list of strings to match.
/// `unless <option>` (grammar 3) applies a rule only while that option is absent; it cannot be
/// combined with `@`.
fn parse_rule(text: &str) -> Option<Rule> {
    let mut words = text.split_whitespace();
    let endpoints = words
        .next()?
        .split(',')
        .map(|name| {
            let segment_ok =
                |s: &str| !s.is_empty() && s.split('/').all(|part| is_token(part.as_bytes()));
            if let Some(prefix) = name.strip_suffix("/*") {
                segment_ok(prefix).then(|| Endpoint::Under(format!("{prefix}/")))
            } else {
                segment_ok(name).then(|| Endpoint::Exact(name.to_owned()))
            }
        })
        .collect::<Option<Vec<_>>>()?;
    let kind = words.next()?;
    let target = words.next()?;
    let (option, negated) = match (words.next(), words.next(), words.next()) {
        (None, _, _) => (None, false),
        (Some("if"), Some(name), None) if is_option_name(name) => (Some(name.to_owned()), false),
        (Some("unless"), Some(name), None) if is_option_name(name) => (Some(name.to_owned()), true),
        _ => return None,
    };
    let action = match kind {
        "member" => {
            is_token(target.as_bytes()).then(|| Action::Member(target.as_bytes().to_vec()))?
        }
        "element" => {
            let (path_text, test) = if let Some((path, value)) = target.split_once(">=") {
                let test = if value == "@" {
                    Test::AtLeastOption
                } else {
                    Test::AtLeast(value.parse::<f64>().ok().filter(|n| n.is_finite())?)
                };
                (path, test)
            } else if let Some((path, value)) = target.split_once('=') {
                let test = if value == "@" {
                    Test::EqualsOption
                } else {
                    Test::Equals(parse_literal(value)?)
                };
                (path, test)
            } else {
                (target, Test::Exists)
            };
            let path = parse_path(path_text)?;
            Action::Element { path, test }
        }
        _ => return None,
    };
    if matches!(
        &action,
        Action::Element {
            test: Test::AtLeastOption | Test::EqualsOption,
            ..
        }
    ) && (option.is_none() || negated)
    {
        return None;
    }
    Some(Rule {
        endpoints,
        action,
        option,
        negated,
    })
}

fn parse_path(text: &str) -> Option<Vec<Step>> {
    let mut steps = Vec::new();
    for part in text.split('.') {
        let (key, element) = match part.strip_suffix("[]") {
            Some(key) => (key, true),
            None => (part, false),
        };
        if !is_token(key.as_bytes()) {
            return None;
        }
        steps.push(Step::Key(key.as_bytes().to_vec()));
        if element {
            steps.push(Step::Element);
        }
    }
    // The path must end at a member so the test has a value to read.
    if steps.len() > MAX_PATH_STEPS || matches!(steps.last(), Some(Step::Element) | None) {
        return None;
    }
    Some(steps)
}

/// Accepts `true`, `false`, `null`, a plain decimal number or a quoted string without
/// escapes, kept as the exact raw token to compare.
pub(crate) fn parse_literal(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    let ok = match bytes {
        b"true" | b"false" | b"null" => true,
        [b'"', inner @ .., b'"'] => {
            !inner.is_empty()
                && inner.len() <= MAX_TOKEN_BYTES
                && inner
                    .iter()
                    .all(|b| b.is_ascii_graphic() && *b != b'"' && *b != b'\\')
        }
        _ => {
            text.parse::<f64>().is_ok_and(f64::is_finite)
                && bytes
                    .iter()
                    .all(|b| b.is_ascii_digit() || *b == b'-' || *b == b'.')
        }
    };
    ok.then(|| bytes.to_vec())
}

/// What a player response says: refused, or playable with or without an ad schedule. Looks at the
/// top level, in `playerResponse` and in the elements of a combined response. `None` when the body
/// holds no player response or cannot be read.
pub(crate) fn player_response(body: &[u8]) -> Option<PlayerResponse> {
    let mut status = None;
    let mut ads = false;
    let mut inner = None;
    items(body.trim_ascii(), |key, value| match key {
        b"adPlacements" | b"adSlots" | b"playerAds" => ads |= !is_empty_array(value),
        b"playabilityStatus" => status = Some(value),
        // An array element has no key.
        b"" | b"playerResponse" if inner.is_none() => inner = player_response(value),
        _ => {}
    })?;
    let Some(status) = status else {
        return inner;
    };
    let mut refused = false;
    items(status, |key, value| {
        refused |= key == b"status" && matches!(value, br#""UNPLAYABLE""# | br#""ERROR""#);
    })?;
    Some(if refused {
        PlayerResponse::Refused
    } else if ads {
        PlayerResponse::WithAds
    } else {
        PlayerResponse::WithoutAds
    })
}

fn is_empty_array(value: &[u8]) -> bool {
    value
        .strip_prefix(b"[")
        .is_some_and(|rest| rest.trim_ascii_start() == b"]")
}

/// Calls `visit` with the key and raw value of each member of an object, or with an empty key and
/// the value of each element of an array.
fn items<'a>(container: &'a [u8], mut visit: impl FnMut(&'a [u8], &'a [u8])) -> Option<()> {
    let mut scanner = Scanner::new(container, Vec::new(), Vec::new());
    let close = match scanner.peek()? {
        b'{' => b'}',
        b'[' => b']',
        _ => return None,
    };
    scanner.pos += 1;
    scanner.skip_ws();
    if scanner.peek()? == close {
        scanner.pos += 1;
    } else {
        loop {
            let mut key: &[u8] = b"";
            if close == b'}' {
                key = scanner.string()?;
                scanner.skip_ws();
                scanner.expect(b':')?;
                scanner.skip_ws();
            }
            let start = scanner.pos;
            scanner.value(1, false)?;
            visit(key, &container[start..scanner.pos]);
            scanner.skip_ws();
            let next = scanner.peek()?;
            scanner.pos += 1;
            match next {
                b',' => scanner.skip_ws(),
                _ if next == close => break,
                _ => return None,
            }
        }
    }
    (scanner.pos == container.len()).then_some(())
}

struct ElementTest<'r> {
    path: &'r [Step],
    test: Test,
}

/// One step of the current position: a member key (raw bytes of the input) or an array
/// element.
#[derive(Clone, Copy)]
enum Seg<'a> {
    Key(&'a [u8]),
    Element,
}

/// An array element being scanned: where its own path starts and whether a test matched.
struct Open {
    base: usize,
    matched: bool,
}

/// Single-pass validating JSON scanner that records byte ranges to delete.
struct Scanner<'a, 'r> {
    input: &'a [u8],
    pos: usize,
    removals: Vec<(usize, usize)>,
    members: Vec<&'r [u8]>,
    elements: Vec<ElementTest<'r>>,
    path: Vec<Seg<'a>>,
    open: Vec<Open>,
    /// [`key_bit`] of `members` and of the last path key of `elements`. Most keys of a response
    /// have another bit, so they need no comparison.
    member_bits: u64,
    leaf_bits: u64,
}

/// Bit of a key's length and first byte. Other keys can share it, so a set bit still needs the
/// comparison. The length alone let through `trackingParams`, on every tile, for `adSlotRenderer`.
#[inline(always)]
fn key_bit(key: &[u8]) -> u64 {
    let first = key.first().map_or(0, |byte| usize::from(*byte));
    1 << ((key.len() + first * 17) % 64)
}

/// Only a run at the end needs the preceding comma. Keep its bounds until
/// another item survives or the container closes, without buffering kept items.
#[derive(Default)]
struct PendingRun {
    last_kept_end: Option<usize>,
    removed: Option<(usize, usize)>,
}

impl PendingRun {
    fn item(&mut self, start: usize, end: usize, pruned: bool, ranges: &mut Vec<(usize, usize)>) {
        if pruned {
            self.removed.get_or_insert((start, end)).1 = end;
        } else {
            if let Some((first, _)) = self.removed.take() {
                ranges.push((first, start));
            }
            self.last_kept_end = Some(end);
        }
    }

    fn finish(self, ranges: &mut Vec<(usize, usize)>) {
        if let Some((first, end)) = self.removed {
            ranges.push((self.last_kept_end.unwrap_or(first), end));
        }
    }
}

fn path_matches(rule: &[Step], actual: &[Seg]) -> bool {
    rule.len() == actual.len()
        && rule
            .iter()
            .zip(actual)
            .all(|(step, seg)| match (step, seg) {
                (Step::Key(want), Seg::Key(have)) => want.as_slice() == *have,
                (Step::Element, Seg::Element) => true,
                _ => false,
            })
}

impl<'a, 'r> Scanner<'a, 'r> {
    fn new(input: &'a [u8], members: Vec<&'r [u8]>, elements: Vec<ElementTest<'r>>) -> Self {
        let member_bits = members.iter().fold(0, |bits, key| bits | key_bit(key));
        let leaf_bits = elements
            .iter()
            .fold(0, |bits, element| match element.path.last() {
                Some(Step::Key(key)) => bits | key_bit(key),
                _ => bits,
            });
        Self {
            input,
            pos: 0,
            removals: Vec::new(),
            members,
            elements,
            path: Vec::new(),
            open: Vec::new(),
            member_bits,
            leaf_bits,
        }
    }

    fn document(&mut self) -> Option<()> {
        self.skip_ws();
        self.value(0, true)?;
        self.skip_ws();
        (self.pos == self.input.len()).then_some(())
    }

    fn peek(&self) -> Option<u8> {
        self.input.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn expect(&mut self, byte: u8) -> Option<()> {
        (self.peek()? == byte).then(|| self.pos += 1)
    }

    /// Marks every open element for which an element test matches the current path.
    /// `value` is the raw token of a scalar, or `None` before scanning any value.
    fn check_elements(&mut self, value: Option<&[u8]>) {
        let leaf = match self.path.last() {
            Some(Seg::Key(key)) if self.leaf_bits & key_bit(key) != 0 => *key,
            _ => return,
        };
        for test in &self.elements {
            if !matches!(test.path.last(), Some(Step::Key(want)) if want.as_slice() == leaf) {
                continue;
            }
            let hit = match (&test.test, value) {
                (Test::Exists, None) => true,
                (Test::Equals(want), Some(raw)) => want.as_slice() == raw,
                (Test::OneOf(set), Some(raw)) => set
                    .binary_search_by(|token| token.as_slice().cmp(raw))
                    .is_ok(),
                (Test::AtLeast(min), Some(raw)) => std::str::from_utf8(raw)
                    .ok()
                    .and_then(|s| s.parse::<f64>().ok())
                    .is_some_and(|n| n >= *min),
                _ => false,
            };
            if !hit {
                continue;
            }
            for open in &mut self.open {
                if !open.matched && path_matches(test.path, &self.path[open.base..]) {
                    open.matched = true;
                }
            }
        }
    }

    /// Scans one value. `record` is false inside a value that is already being removed, so
    /// nested matches never produce overlapping ranges.
    fn value(&mut self, depth: usize, record: bool) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        let start = self.pos;
        let scalar = match self.peek()? {
            b'{' => return self.object(depth + 1, record),
            b'[' => return self.array(depth + 1, record),
            b'"' => self.string().map(|_| ()),
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            b'-' | b'0'..=b'9' => self.number(),
            _ => None,
        };
        scalar?;
        if record && !self.elements.is_empty() && !self.open.is_empty() {
            let raw = &self.input[start..self.pos];
            self.check_elements(Some(raw));
        }
        Some(())
    }

    fn object(&mut self, depth: usize, record: bool) -> Option<()> {
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(());
        }
        let mut run = PendingRun::default();
        loop {
            let key_start = self.pos;
            let key = self.string()?;
            let pruned =
                record && self.member_bits & key_bit(key) != 0 && self.members.contains(&key);
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();
            let record_child = record && !pruned;
            if pruned && !self.open.is_empty() {
                // The list item that this member alone defines goes whole, without an empty rest.
                self.path.push(Seg::Key(key));
                self.check_elements(None);
                self.path.pop();
            }
            if record_child && !self.elements.is_empty() {
                self.path.push(Seg::Key(key));
                if !self.open.is_empty() {
                    self.check_elements(None);
                }
                let scanned = self.value(depth, true);
                self.path.pop();
                scanned?;
            } else {
                self.value(depth, record_child)?;
            }
            if record && !self.members.is_empty() {
                run.item(key_start, self.pos, pruned, &mut self.removals);
            }
            self.skip_ws();
            match self.peek()? {
                b',' => {
                    self.pos += 1;
                    self.skip_ws();
                }
                b'}' => {
                    self.pos += 1;
                    break;
                }
                _ => return None,
            }
        }
        run.finish(&mut self.removals);
        Some(())
    }

    fn array(&mut self, depth: usize, record: bool) -> Option<()> {
        self.expect(b'[')?;
        self.skip_ws();
        if self.peek()? == b']' {
            self.pos += 1;
            return Some(());
        }
        let mut run = PendingRun::default();
        loop {
            if record && !self.elements.is_empty() {
                let start = self.pos;
                let nested_removals = self.removals.len();
                self.path.push(Seg::Element);
                self.open.push(Open {
                    base: self.path.len(),
                    matched: false,
                });
                let scanned = self.value(depth, true);
                let pruned = self.open.pop().is_some_and(|open| open.matched);
                self.path.pop();
                scanned?;
                if pruned {
                    // The whole element goes; ranges recorded inside it would overlap.
                    self.removals.truncate(nested_removals);
                }
                run.item(start, self.pos, pruned, &mut self.removals);
            } else {
                // Keep validating the bytes without tracking array elements that cannot match.
                self.value(depth, record)?;
            }
            self.skip_ws();
            match self.peek()? {
                b',' => {
                    self.pos += 1;
                    self.skip_ws();
                }
                b']' => {
                    self.pos += 1;
                    break;
                }
                _ => return None,
            }
        }
        run.finish(&mut self.removals);
        Some(())
    }

    /// Scans a string and returns its raw contents. Keys containing escapes never equal a
    /// rule key, which keeps matching conservative.
    fn string(&mut self) -> Option<&'a [u8]> {
        self.expect(b'"')?;
        let start = self.pos;
        loop {
            self.skip_plain();
            match self.peek()? {
                b'"' => {
                    let raw: &'a [u8] = &self.input[start..self.pos];
                    self.pos += 1;
                    return Some(raw);
                }
                b'\\' => {
                    self.pos += 1;
                    match self.peek()? {
                        b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => self.pos += 1,
                        b'u' => {
                            let hex = self.input.get(self.pos + 1..self.pos + 5)?;
                            if !hex.iter().all(u8::is_ascii_hexdigit) {
                                return None;
                            }
                            self.pos += 5;
                        }
                        _ => return None,
                    }
                }
                0x00..=0x1f => return None,
                _ => self.pos += 1,
            }
        }
    }

    /// Moves to the next quote, backslash or control byte, one machine word at a time. Stops
    /// early only when less than a word is left, where `string` goes on byte by byte.
    #[inline(always)]
    fn skip_plain(&mut self) {
        const WORD: usize = size_of::<usize>();
        const ONES: usize = usize::MAX / 255;
        const HIGH_BITS: usize = ONES << 7;
        while let Some((word, _)) = self.input[self.pos..].split_first_chunk::<WORD>() {
            let word = usize::from_le_bytes(*word);
            // The lowest high bit set by `x - n & !x` marks the first byte of `x` below `n`.
            let below = |x: usize, n: usize| x.wrapping_sub(ONES * n) & !x;
            let stops = (below(word ^ (ONES * 0x22), 1)
                | below(word ^ (ONES * 0x5c), 1)
                | below(word, 0x20))
                & HIGH_BITS;
            if stops != 0 {
                self.pos += stops.trailing_zeros() as usize / 8;
                return;
            }
            self.pos += WORD;
        }
    }

    fn literal(&mut self, word: &[u8]) -> Option<()> {
        let end = self.pos.checked_add(word.len())?;
        (self.input.get(self.pos..end)? == word).then(|| self.pos = end)
    }

    fn number(&mut self) -> Option<()> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek()? {
            b'0' => self.pos += 1,
            b'1'..=b'9' => self.digits(),
            _ => return None,
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            self.require_digits()?;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            self.require_digits()?;
        }
        (self.pos > start).then_some(())
    }

    fn digits(&mut self) {
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
    }

    fn require_digits(&mut self) -> Option<()> {
        let start = self.pos;
        self.digits();
        (self.pos > start).then_some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_player_response_says() {
        use PlayerResponse::{Refused, WithAds, WithoutAds};
        let ok = r#""playabilityStatus":{"status":"OK","playableInEmbed":true}"#;
        for (body, expected) in [
            (format!("{{{ok}}}"), Some(WithoutAds)),
            (
                format!(r#" {{ {ok} , "adSlots" : [ ] , "adPlacements":[]}} "#),
                Some(WithoutAds),
            ),
            (format!(r#"{{"adPlacements":[{{}}],{ok}}}"#), Some(WithAds)),
            (format!(r#"{{{ok},"playerAds":[1]}}"#), Some(WithAds)),
            (
                format!(r#"{{"playerResponse":{{{ok},"adSlots":[1]}},"adSlots":[]}}"#),
                Some(WithAds),
            ),
            (
                format!(r#"[{{"watchNextResponse":{{}}}},{{"playerResponse":{{{ok}}}}}]"#),
                Some(WithoutAds),
            ),
            (
                r#"{"playabilityStatus":{"reason":"x","status":"UNPLAYABLE"},"adSlots":[1]}"#
                    .into(),
                Some(Refused),
            ),
            (
                r#"{"playabilityStatus":{"status":"ERROR"}}"#.into(),
                Some(Refused),
            ),
            // Signing in or a check solves these; the request form has no part in them.
            (
                r#"{"playabilityStatus":{"status":"LOGIN_REQUIRED"}}"#.into(),
                Some(WithoutAds),
            ),
            (r#"{"adPlacements":[1]}"#.into(), None),
            (
                r#"{"a":{"playabilityStatus":{"status":"ERROR"}}}"#.into(),
                None,
            ),
            (format!("{{{ok}"), None),
            (format!("{{{ok}}} x"), None),
            ("[]".into(), None),
            (String::new(), None),
            ("1".into(), None),
        ] {
            assert_eq!(player_response(body.as_bytes()), expected, "{body}");
        }
    }

    #[test]
    fn compacts_in_place_and_refuses_ranges_that_do_not_fit_before_writing() {
        let mut buf = *b"a[1]b[22]c";
        let removals = Removals {
            ranges: vec![(1, 4), (5, 9)],
            removed: 7,
        };
        assert_eq!(removals.compact(&mut buf), Some(3));
        assert_eq!(&buf[..3], b"abc");

        for (ranges, removed) in [
            (vec![(5, 9), (1, 4)], 7),
            (vec![(1, 4), (3, 9)], 9),
            (vec![(1, 11)], 10),
            (vec![(1, 4)], 2),
        ] {
            let mut buf = *b"a[1]b[22]c";
            assert_eq!(Removals { ranges, removed }.compact(&mut buf), None);
            assert_eq!(&buf, b"a[1]b[22]c");
        }
    }

    #[test]
    fn word_scan_stops_where_a_byte_scan_does() {
        // Every byte value at every offset of three words, alone and before a second stop.
        const LEN: usize = 3 * size_of::<usize>();
        for start in 0..size_of::<usize>() {
            for at in start..LEN {
                for byte in 0..=u8::MAX {
                    for filler in [b' ', b'a', 0x7f, 0x80, 0xff] {
                        let mut input = [filler; LEN];
                        input[at] = byte;
                        input[LEN - 1] = b'"';
                        let mut scanner = Scanner::new(&input, Vec::new(), Vec::new());
                        scanner.pos = start;
                        scanner.skip_plain();
                        let stop = input[start..]
                            .iter()
                            .position(|b| matches!(b, b'"' | b'\\' | 0..=0x1f))
                            .map(|offset| start + offset)
                            .unwrap();
                        let words_end = LEN - (LEN - start) % size_of::<usize>();
                        assert_eq!(scanner.pos, stop.min(words_end), "{input:?} from {start}");
                    }
                }
            }
        }
    }

    #[test]
    fn keys_that_share_a_bit_are_still_compared() {
        let alias = "x".repeat("adPlacements".len() + 64);
        let body = format!(r#"{{"{alias}":1,"adPlacementz":2,"adPlacements":3}}"#);
        let PruneOutcome::Pruned(out) = run(PLAYER, body.as_bytes()) else {
            panic!("the schedule stays");
        };
        assert_eq!(
            out,
            format!(r#"{{"{alias}":1,"adPlacementz":2}}"#).as_bytes()
        );

        let alias = "x".repeat("adSlotRenderer".len() + 64);
        let body = format!(r#"{{"c":[{{"{alias}":1}},{{"adSlotRenderer":2}}]}}"#);
        let PruneOutcome::Pruned(out) = run(PLAYER, body.as_bytes()) else {
            panic!("the ad tile stays");
        };
        assert_eq!(out, format!(r#"{{"c":[{{"{alias}":1}}]}}"#).as_bytes());
    }

    const PLAYER: &str = "https://www.youtube.com/youtubei/v1/player?key=abc";
    const BASE_RULES: &str = "\
!vf-prune player,next,browse member adPlacements
!vf-prune player,next,browse member adSlots
!vf-prune player,next,browse member playerAds
!vf-prune player,next,browse element adSlotRenderer
!vf-prune player,next,browse element feedNudgeRenderer
";

    fn rules(text: &str) -> PruneRules {
        PruneRules::parse(text).expect("valid rules")
    }

    fn run(url: &str, body: &[u8]) -> PruneOutcome {
        rules(BASE_RULES).prune(url, &Options::parse(""), body)
    }

    fn pruned(body: &str) -> String {
        match run(PLAYER, body.as_bytes()) {
            PruneOutcome::Pruned(out) => String::from_utf8(out).expect("output stays UTF-8"),
            PruneOutcome::Unchanged => panic!("expected pruning for {body}"),
        }
    }

    #[test]
    fn merges_adjacent_removals_and_discards_runs_inside_pruned_parents() {
        let body = br#"[ {"adSlotRenderer":1}, {"adSlotRenderer":2}, {"keep":3,"adSlots":4,"playerAds":5}, {"adSlotRenderer":[{"playerAds":6}]}, {"adSlotRenderer":7} ]"#;
        let Plan::Remove(plan) = rules(BASE_RULES).plan(PLAYER, &Options::parse(""), body) else {
            panic!("nothing to remove");
        };
        assert_eq!(plan.ranges.len(), 3);
        let mut bytes = body.to_vec();
        let len = plan.compact(&mut bytes).unwrap();
        assert_eq!(&bytes[..len], br#"[ {"keep":3} ]"#);
        assert_eq!(pruned(r#"{"adSlots":1, "playerAds":2}"#), "{}");
        assert_eq!(
            pruned(r#"[{"adSlotRenderer":1}, {"adSlotRenderer":2}]"#),
            "[]"
        );
    }

    fn assert_valid(json: &str) {
        let mut scanner = Scanner::new(json.as_bytes(), Vec::new(), Vec::new());
        assert!(
            scanner.document().is_some(),
            "invalid JSON produced: {json}"
        );
    }

    #[test]
    fn removes_ad_members_in_any_position_and_keeps_valid_json() {
        let cases = [
            (
                r#"{"adPlacements":[1],"videoDetails":{"id":"x"}}"#,
                r#"{"videoDetails":{"id":"x"}}"#,
            ),
            (
                r#"{"videoDetails":1,"playerAds":[{"a":1}]}"#,
                r#"{"videoDetails":1}"#,
            ),
            (r#"{"a":1,"adSlots":[],"b":2}"#, r#"{"a":1,"b":2}"#),
            (
                r#"{"adPlacements":[],"playerAds":[],"adSlots":[]}"#,
                r#"{}"#,
            ),
            (r#"{"a":1,"adSlots":[],"playerAds":{}}"#, r#"{"a":1}"#),
            (r#"{"adSlots":[],"a":1,"playerAds":{}}"#, r#"{"a":1}"#),
        ];
        for (input, expected) in cases {
            let output = pruned(input);
            assert_eq!(output, expected, "input: {input}");
            assert_valid(&output);
        }
    }

    #[test]
    fn prunes_nested_members_and_preserves_untouched_bytes_exactly() {
        let input = concat!(
            "{ \"responseContext\": {\"n\": 12345678901234567890123, \"f\": -1.5e+10},\n",
            "  \"playerResponse\": {\"adPlacements\": [{\"adPlacementRenderer\": {}}],\n",
            "    \"title\": \"caf\\u00e9 \\\"quoted\\\"\"} }"
        );
        let output = pruned(input);
        assert!(
            output.contains("12345678901234567890123"),
            "large number re-encoded: {output}"
        );
        assert!(output.contains("-1.5e+10"));
        assert!(
            output.contains(r#""caf\u00e9 \"quoted\"""#),
            "escapes re-encoded: {output}"
        );
        assert!(!output.contains("adPlacements"));
        assert!(output.len() < input.len());
        assert_valid(&output);
    }

    #[test]
    fn removes_members_inside_arrays_without_overlapping_ranges() {
        let input = r#"[{"playerAds":{"playerAds":[1]},"k":[{"adSlots":[]}]}]"#;
        let output = pruned(&format!(r#"{{"items":{input}}}"#));
        assert_eq!(output, r#"{"items":[{"k":[{}]}]}"#);
        assert_valid(&output);
    }

    #[test]
    fn validates_subtrees_without_recording_removals_inside_a_removed_member() {
        let body = r#"{"adPlacements":[{"adSlots":[1,2,3]}],"keep":[{"adSlots":[4],"x":5}]}"#;
        assert_eq!(pruned(body), r#"{"keep":[{"x":5}]}"#);
        let malformed = br#"{"adPlacements":[{"adSlots":[1,]}],"keep":true}"#;
        assert!(matches!(
            run("https://www.youtube.com/youtubei/v1/player", malformed),
            PruneOutcome::Unchanged
        ));
    }

    #[test]
    fn leaves_responses_without_ad_members_unchanged() {
        let body = br#"{"videoDetails":{"videoId":"abc"},"adsEnabled":true}"#;
        assert_eq!(run(PLAYER, body), PruneOutcome::Unchanged);
    }

    #[test]
    fn fails_open_on_malformed_or_trailing_input() {
        for body in [
            &br#"{"adPlacements":[1],"#[..],
            br#"{"adPlacements":[1]} trailing"#,
            br#"{"adPlacements":[01]}"#,
            br#"{"adPlacements":"\x"}"#,
            b"{\"adPlacements\":\"line\nbreak\"}",
            br#"{"adPlacements" [1]}"#,
            b"",
        ] {
            assert_eq!(run(PLAYER, body), PruneOutcome::Unchanged, "{body:?}");
        }
    }

    #[test]
    fn fails_open_beyond_depth_and_size_limits() {
        let deep = format!(
            r#"{{"adPlacements":[],"d":{}{}}}"#,
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(run(PLAYER, deep.as_bytes()), PruneOutcome::Unchanged);

        let mut large = br#"{"adPlacements":[],"pad":""#.to_vec();
        large.resize(MAX_RESPONSE_BYTES, b'a');
        large.extend_from_slice(br#""}"#);
        assert_eq!(run(PLAYER, &large), PruneOutcome::Unchanged);
    }

    #[test]
    fn matches_only_exact_unescaped_keys() {
        let body = br#"{"adPlacementsExtra":1,"ad\u0053lots":[],"xplayerAds":2}"#;
        assert_eq!(run(PLAYER, body), PruneOutcome::Unchanged);
    }

    #[test]
    fn scopes_pruning_to_authorized_tv_endpoints() {
        let body = br#"{"adPlacements":[1],"a":1}"#;
        for url in [
            "https://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
            "https://www.youtube.com/youtubei/v1/next#x",
            "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
        ] {
            assert!(matches!(run(url, body), PruneOutcome::Pruned(_)), "{url}");
        }
        for url in [
            "http://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com/youtubei/v1/players",
            "https://www.youtube.com/youtubei/v1/search",
            "https://www.youtube.com/youtubei/v1/browse/edit_playlist",
            "https://evil.example/youtubei/v1/player",
            "https://www.youtube.com.evil.example/youtubei/v1/player",
            "",
        ] {
            assert_eq!(run(url, body), PruneOutcome::Unchanged, "{url}");
        }
    }

    #[test]
    fn removes_ad_and_promotional_feed_tiles_in_any_position() {
        let cases = [
            (
                r#"{"contents":[{"adSlotRenderer":{"x":1}},{"tileRenderer":{"id":"a"}}]}"#,
                r#"{"contents":[{"tileRenderer":{"id":"a"}}]}"#,
            ),
            (
                r#"{"contents":[{"tileRenderer":1},{"feedNudgeRenderer":{}},{"tileRenderer":2}]}"#,
                r#"{"contents":[{"tileRenderer":1},{"tileRenderer":2}]}"#,
            ),
            (
                r#"{"contents":[{"tileRenderer":1},{"adSlotRenderer":{}},{"feedNudgeRenderer":{}}]}"#,
                r#"{"contents":[{"tileRenderer":1}]}"#,
            ),
            (
                r#"{"contents":[ {"adSlotRenderer":{}} , {"adSlotRenderer":[1]} ]}"#,
                r#"{"contents":[  ]}"#,
            ),
        ];
        for (input, expected) in cases {
            let output = pruned(input);
            assert_eq!(output, expected, "input: {input}");
            assert_valid(&output);
        }
    }

    #[test]
    fn drops_nested_ranges_inside_a_removed_tile_and_keeps_other_containers() {
        // A tile that itself holds pruned members is removed whole, without overlap.
        let input = r#"[{"adSlotRenderer":{"playerAds":[1],"k":[{"adSlotRenderer":1}]}},{"a":1}]"#;
        let output = pruned(input);
        assert_eq!(output, r#"[{"a":1}]"#);
        assert_valid(&output);

        // The marker key only counts as a direct member of an array element.
        let nested = r#"{"contents":[{"wrapper":{"adSlotRenderer":1}}]}"#;
        assert_eq!(run(PLAYER, nested.as_bytes()), PruneOutcome::Unchanged);
        // An object member that merely holds a tile object is not an array element.
        let member = r#"{"slot":{"adSlotRenderer":1},"a":1}"#;
        assert_eq!(run(PLAYER, member.as_bytes()), PruneOutcome::Unchanged);
    }

    #[test]
    fn rejects_malformed_rule_lines_as_a_whole() {
        for line in [
            "!vf-prune player member",
            "!vf-prune player remove adSlots",
            "!vf-prune player member ad-slots",
            "!vf-prune ,player member adSlots",
            "!vf-prune ../player member adSlots",
            "!vf-prune player element a.b[]",
            "!vf-prune player element a..b",
            "!vf-prune player element a=\"x y\"",
            "!vf-prune player element a=\"q\\\"\"",
            "!vf-prune player element a>=@",
            "!vf-prune player element a>=abc if x",
            "!vf-prune player member adSlots if",
            "!vf-prune player member adSlots when x",
            "!vf-prune player member adSlots if Bad",
            "!vf-prune player member adSlots unless",
            "!vf-prune player element a>=@ unless x",
            "!vf-prune player element a=@ unless x",
        ] {
            assert!(PruneRules::parse(line).is_none(), "{line}");
        }
        assert!(
            PruneRules::parse("! comment\n!vf-prunex\n||ads.example^")
                .is_some_and(|r| r.rules.is_empty())
        );
        let too_many = "!vf-prune player member a\n".repeat(MAX_RULES + 1);
        assert!(PruneRules::parse(&too_many).is_none());
    }

    #[test]
    fn parses_options_strictly() {
        let options = Options::parse(" feed.shorts , feed.watched=80 ");
        assert_eq!(options.get("feed.shorts"), Some(None));
        assert_eq!(options.get("feed.watched"), Some(Some("80")));
        assert_eq!(options.get("feed"), None);
        let list = Options::parse("channel.hidden=UCa_1|UC-b2");
        assert_eq!(list.get("channel.hidden"), Some(Some("UCa_1|UC-b2")));
        let long_item = format!("a={}", "x".repeat(MAX_OPTION_ITEM_BYTES + 1));
        let many_items = format!("a={}", vec!["x"; MAX_OPTION_ITEMS + 1].join("|"));
        let too_long = format!("a={}", "x|".repeat(MAX_OPTIONS_BYTES / 2));
        for bad in [
            "Feed",
            "a=",
            "a=b|",
            "a=|b",
            "a=b.c",
            "a=\"b\"",
            "a=b c",
            "a b",
            &"x,".repeat(MAX_OPTIONS + 1),
            &long_item,
            &many_items,
            &too_long,
        ] {
            assert!(Options::parse(bad).entries.is_empty(), "{bad}");
        }
    }

    #[test]
    fn unless_rules_apply_only_while_their_option_is_absent() {
        let r = rules("!vf-prune player member adSlots unless ads.fast-forward");
        assert_eq!(r.required_grammar(), 3);
        let url = "https://www.youtube.com/youtubei/v1/player";
        let body = br#"{"adSlots":[1],"v":1}"#;
        match r.prune(url, &Options::parse("feed.shorts"), body) {
            PruneOutcome::Pruned(out) => assert_eq!(String::from_utf8(out).unwrap(), r#"{"v":1}"#),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            r.prune(url, &Options::parse("feed.shorts,ads.fast-forward"), body),
            PruneOutcome::Unchanged
        );
        assert!(!r.applies(url, &Options::parse("ads.fast-forward")));
    }

    #[test]
    fn plans_say_why_a_response_stays_unchanged() {
        let r = rules(
            "!vf-prune player member adSlots unless ads.fast-forward\n\
             !vf-prune player member mealbarPromoRenderer",
        );
        let url = "https://www.youtube.com/youtubei/v1/player";
        let clear = br#"{"v":1}"#;
        for options in ["", "ads.fast-forward"] {
            let options = Options::parse(options);
            assert!(matches!(
                r.plan(url, &options, br#"{"adSlots":[1]"#),
                Plan::Unreadable
            ));
        }
        assert!(matches!(
            r.plan(url, &Options::parse(""), clear),
            Plan::Nothing
        ));
        assert!(matches!(
            r.plan(url, &Options::parse("ads.fast-forward"), clear),
            Plan::KeptByOption
        ));
    }

    #[test]
    fn list_options_drop_elements_whose_string_is_one_of_the_items() {
        let r = rules("!vf-prune browse element t.menu[].id=@ if hidden");
        assert!(PruneRules::parse("!vf-prune browse element t.id=@").is_none());
        let url = "https://www.youtube.com/youtubei/v1/browse";
        let body = br#"[{"t":{"menu":[{"id":"Q"},{"id":"A"}]}},{"t":{"menu":[{"id":"B"}]}},{"t":{"menu":[{"id":"\u0041"}]}},{"t":{"menu":[{"id":7}]}},{"t":{}}]"#;
        assert_eq!(
            r.prune(url, &Options::parse(""), body),
            PruneOutcome::Unchanged
        );
        // The option without items enables nothing; a string never equals a number token.
        assert_eq!(
            r.prune(url, &Options::parse("hidden"), body),
            PruneOutcome::Unchanged
        );
        assert_eq!(
            r.prune(url, &Options::parse("hidden=C"), body),
            PruneOutcome::Unchanged
        );
        match r.prune(url, &Options::parse("hidden=B|A|A|7"), body) {
            PruneOutcome::Pruned(out) => assert_eq!(
                String::from_utf8(out).unwrap(),
                r#"[{"t":{"menu":[{"id":"\u0041"}]}},{"t":{"menu":[{"id":7}]}},{"t":{}}]"#
            ),
            other => panic!("{other:?}"),
        }
        assert!(r.applies(url, &Options::parse("hidden=A")));
        assert!(!r.applies(url, &Options::parse("hidden")));
    }

    #[test]
    fn element_tests_follow_paths_through_arrays_relative_to_each_element() {
        let r = rules(
            "!vf-prune browse element a.list[].b.v>=50 if opt\n!vf-prune browse element k=\"S\"",
        );
        let url = "https://www.youtube.com/youtubei/v1/browse";
        let on = Options::parse("opt");
        let body = br#"[{"a":{"list":[{"b":{"v":10}},{"b":{"v":60}}]}},{"a":{"list":[{"b":{"v":5}}]}},{"k":"S"},{"k":"\u0053"},{"w":{"k":"S"}}]"#;
        match r.prune(url, &on, body) {
            PruneOutcome::Pruned(out) => assert_eq!(
                String::from_utf8(out).unwrap(),
                r#"[{"a":{"list":[{"b":{"v":5}}]}},{"k":"\u0053"},{"w":{"k":"S"}}]"#
            ),
            PruneOutcome::Unchanged => panic!("expected pruning"),
        }
        // The optional rule is off without its option; the escaped token never matches.
        match r.prune(url, &Options::parse(""), body) {
            PruneOutcome::Pruned(out) => {
                assert_eq!(
                    String::from_utf8(out).unwrap(),
                    r#"[{"a":{"list":[{"b":{"v":10}},{"b":{"v":60}}]}},{"a":{"list":[{"b":{"v":5}}]}},{"k":"\u0053"},{"w":{"k":"S"}}]"#
                );
            }
            PruneOutcome::Unchanged => panic!("expected pruning"),
        }
        assert!(!r.applies("https://www.youtube.com/youtubei/v1/next", &on));
    }
}
