//! FluxShield marking of the TV player request as playback without ads.
//!
//! The TV client asks `youtubei/v1/player` for each video with a JSON body whose
//! `playbackContext.contentPlaybackContext` object describes the playback. Its
//! `isInlinePlaybackNoAd` member tells the server that this playback runs without ads, so the
//! server has no ad to schedule for it. While FluxShield removes the player's ad schedules, the
//! server would otherwise still expect a preroll and can hold the media for it, which shows as a
//! black screen at the start of a video.
//!
//! `get_watch` and `reel/reel_item_watch` can start a playback too. Their body nests the same
//! context under `playerRequest`, or holds it at the top level like `player`.
//!
//! A verified rule snapshot enables the mark with one line, `!vf-request no-ad-playback`,
//! optionally followed by `unless <option>`, which older engines read as a comment. The body is
//! copied verbatim except for one member: `isInlinePlaybackNoAd` is inserted as `true`, or a
//! `false` value is replaced. Any uncertainty (another URL, malformed JSON, excessive size or
//! depth, no `contentPlaybackContext` object, a repeated or escaped key, a value of another type)
//! leaves the request unchanged.
//!
//! The server can stop honoring that mark. Lines `!vf-request-fallback <path>=<value>` name other
//! members that ask for the same, tried in order as [`crate::rotation`] rejects the active one.
//! The path is relative to the player request. Each request carries one form, never several.

use adblock::request::Request;
use adblock::url_parser::parse_url;

use std::time::Instant;

use crate::response::{self, FAST_FORWARD, Options};
use crate::rotation::{PlayerResponse, Rotation};

pub(crate) fn allows_ad_request<'a>(
    request: &Request,
    source_url: &str,
    options: impl FnOnce() -> &'a str,
) -> bool {
    let Some((path, query)) = path_and_query(request) else {
        return false;
    };
    let matches = match path {
        "/initplayback" => {
            is_stream_host(request) && pairs(query).any(|pair| pair.starts_with("oad="))
        }
        "/youtubei/v1/player/ad_break" | "/get_midroll_info" => {
            request.hostname == "youtube.com" || request.hostname.ends_with(".youtube.com")
        }
        _ => false,
    };
    // Avoid parsing the hidden channel list when fast-forward is absent.
    // Only the full parser can grant the exception.
    matches && has_option(source_url, options(), FAST_FORWARD)
}

/// Path of an HTTP(S) request and what follows it. Every request pays for this, and streaming
/// URLs are long, so the rest is left unread: see [`pairs`].
fn path_and_query(request: &Request) -> Option<(&str, &str)> {
    if !(request.is_http || request.is_https) {
        return None;
    }
    let url = request.url.as_str();
    // The path starts at the first delimiter after `scheme://`.
    let start = if request.is_https { 8 } else { 7 };
    let rest = url.get(start..)?;
    let rest = &rest[rest
        .bytes()
        .position(|byte| matches!(byte, b'/' | b'?' | b'#'))?..];
    let end = rest.bytes().position(|byte| matches!(byte, b'?' | b'#'));
    Some(rest.split_at(end.unwrap_or(rest.len())))
}

/// The query members of what follows a path, without the fragment.
fn pairs(after_path: &str) -> impl Iterator<Item = &str> {
    after_path
        .split('#')
        .next()
        .and_then(|query| query.strip_prefix('?'))
        .unwrap_or_default()
        .split('&')
}

fn is_stream_host(request: &Request) -> bool {
    request.hostname == "googlevideo.com" || request.hostname.ends_with(".googlevideo.com")
}

/// Whether the page is YouTube and the user options name `option`.
fn has_option(source_url: &str, options: &str, option: &str) -> bool {
    options.contains(option)
        && Options::parse(options).has(option)
        && parse_url(source_url).is_some_and(|source| source.domain() == "youtube.com")
}

/// First word of the line that closes the stream start after an ad was seen.
const STREAM_START_PREFIX: &str = "!vf-stream-start";

/// The `!vf-stream-start block if <option>` rule of a snapshot.
///
/// `initplayback` can bring the player response inside the video stream, where no JSON rule
/// reaches its ads. The player asks `player` instead when that request fails. The page sets the
/// option only after an ad reached the screen, and clears it if a video then does not start, so
/// playback without ads never pays for it.
#[derive(Debug)]
pub(crate) struct StreamStart {
    option: String,
}

impl StreamStart {
    pub(crate) fn blocks<'a>(
        &self,
        request: &Request,
        source_url: &str,
        options: impl FnOnce() -> &'a str,
    ) -> bool {
        if !is_stream_host(request) {
            return false;
        }
        let is_tv_start = path_and_query(request).is_some_and(|(path, query)| {
            let has = |wanted: &str| pairs(query).any(|pair| pair == wanted);
            path == "/initplayback" && has("source=youtube") && has("c=TVHTML5")
        });
        is_tv_start && has_option(source_url, options(), &self.option)
    }
}

/// Reads the optional `!vf-stream-start` line. The outer `None` means a malformed or repeated
/// line, which rejects the release. Older engines read the line as a comment.
pub(crate) fn parse_stream_start(list: &str) -> Option<Option<StreamStart>> {
    let mut rule = None;
    for line in list.lines() {
        let mut words = line.split_whitespace();
        if words.next() != Some(STREAM_START_PREFIX) {
            continue;
        }
        let words: Vec<_> = words.collect();
        match words[..] {
            ["block", "if", name] if rule.is_none() && Options::is_name(name) => {
                rule = Some(StreamStart {
                    option: name.to_owned(),
                });
            }
            _ => return None,
        }
    }
    Some(rule)
}

/// Largest request body that is inspected. Player requests are a few kilobytes; the room above
/// that covers long attestation and client state fields.
pub(crate) const MAX_REQUEST_BYTES: usize = 256 * 1024;
/// First word of the line that enables the mark inside the rule list.
const RULE_PREFIX: &str = "!vf-request";
/// Endpoints whose requests start a playback, besides `player`.
const COMBINED: [&str; 2] = ["get_watch", "reel/reel_item_watch"];
/// Deepest nesting the scanner follows.
const MAX_DEPTH: usize = 64;
/// Most bytes a rewrite adds: the longest member a rule may name and one comma.
pub(crate) const MAX_GROWTH: usize = 256;
/// First word of a line that adds a fallback form.
const FALLBACK_PREFIX: &str = "!vf-request-fallback";
/// Most forms of a snapshot, the first one included.
const MAX_FORMS: usize = 8;
/// Where a combined request can nest the player request.
const NESTED: &str = "playerRequest";

/// One way to ask for playback without ads: a member and its value.
#[derive(Debug, PartialEq, Eq)]
struct Form {
    /// Keys down to the member, starting with [`NESTED`]; a player request skips that one.
    path: Vec<Vec<u8>>,
    /// `"key":value`, as it is inserted.
    member: Vec<u8>,
    /// Offset of the value in `member`.
    value_at: usize,
}

impl Form {
    fn new(path: &str, value: &str) -> Option<Self> {
        let path: Vec<_> = std::iter::once(NESTED)
            .chain(path.split('.'))
            .map(|key| key.as_bytes().to_vec())
            .collect();
        if path.len() > MAX_DEPTH || !path.iter().all(|key| response::is_token(key)) {
            return None;
        }
        let value = response::parse_literal(value)?;
        let mut member = Vec::with_capacity(MAX_GROWTH);
        member.push(b'"');
        member.extend_from_slice(path.last()?);
        member.extend_from_slice(b"\":");
        let value_at = member.len();
        member.extend_from_slice(&value);
        (member.len() < MAX_GROWTH).then_some(Self {
            path,
            member,
            value_at,
        })
    }

    /// The form of `!vf-request no-ad-playback`.
    fn no_ad_playback() -> Option<Self> {
        let path = "playbackContext.contentPlaybackContext.isInlinePlaybackNoAd";
        Self::new(path, "true")
    }

    /// Reads `<path>=<value>`.
    fn parse(text: &str) -> Option<Self> {
        let (path, value) = text.split_once('=')?;
        Self::new(path, value)
    }

    fn value(&self) -> &[u8] {
        &self.member[self.value_at..]
    }
}

/// The `!vf-request` rules of a snapshot.
#[derive(Debug)]
pub(crate) struct NoAdPlayback {
    /// With `unless <option>`, the mark applies only while that option is absent.
    unless: Option<String>,
    /// The mark first, then its fallbacks in order.
    forms: Vec<Form>,
    rotation: Rotation,
}

impl NoAdPlayback {
    /// Whether requests are marked with these user options.
    pub(crate) fn active(&self, options: &Options) -> bool {
        self.unless.as_deref().is_none_or(|name| !options.has(name))
    }

    /// The edit that marks a playback request, or `None` when the body must stay unchanged,
    /// including when it is already marked. A request the active form does not fit gets the first
    /// one, and its answer then says nothing about the active form.
    pub(crate) fn mark(&self, url: &str, body: &[u8]) -> Option<Edit<'_>> {
        let first = &self.forms[0];
        let active = self.rotation.active();
        if let Some(edit) = plan(url, body, first, &self.forms[active]) {
            self.rotation.requested();
            return Some(edit);
        }
        (active != 0).then(|| plan(url, body, first, first))?
    }

    /// Reads what the answer to a playback request says about the active form. `pruned` tells
    /// whether the rules remove something from it: with nothing to remove there is no ad schedule,
    /// which is all the first form needs to know, so the usual answer is not read again.
    pub(crate) fn observe_response(&self, url: &str, body: &[u8], pruned: bool) {
        if !applies(url) || !self.rotation.awaits_response() {
            return;
        }
        let outcome = if pruned || self.rotation.active() != 0 {
            response::player_response(body)
        } else {
            Some(PlayerResponse::WithoutAds)
        };
        if let Some(outcome) = outcome {
            self.rotation.responded(outcome, Instant::now());
        }
    }

    /// Records that the server answered a playback request with an error.
    pub(crate) fn observe_error(&self, url: &str) {
        if applies(url) {
            self.rotation
                .responded(PlayerResponse::Refused, Instant::now());
        }
    }

    /// Records that a streaming response asked for a wait above the cap.
    pub(crate) fn observe_wait(&self) {
        self.rotation.held(Instant::now());
    }

    /// Forms rejected since these rules loaded.
    pub(crate) fn rejected_forms(&self) -> usize {
        self.rotation.rejected()
    }
}

/// Reads the optional `!vf-request` line of a verified rule list and its fallbacks. Returns
/// `Some(None)` without such a line, `Some(Some(rule))` with valid lines, and `None` when one is
/// malformed, repeated or a fallback without its rule, so a broken release is rejected as a whole.
/// Engines without fallbacks read their lines as comments.
pub(crate) fn parse_rule(list: &str) -> Option<Option<NoAdPlayback>> {
    let mut mark = None;
    let mut fallbacks = Vec::new();
    for line in list.lines() {
        let mut words = line.split_whitespace();
        match words.next() {
            Some(RULE_PREFIX) if mark.is_none() => {
                mark = Some(
                    match (words.next(), words.next(), words.next(), words.next()) {
                        (Some("no-ad-playback"), None, None, None) => None,
                        (Some("no-ad-playback"), Some("unless"), Some(name), None)
                            if Options::is_name(name) =>
                        {
                            Some(name.to_owned())
                        }
                        _ => return None,
                    },
                );
            }
            Some(RULE_PREFIX) => return None,
            Some(FALLBACK_PREFIX) => match (words.next(), words.next()) {
                (Some(text), None) => fallbacks.push(Form::parse(text)?),
                _ => return None,
            },
            _ => {}
        }
    }
    let Some(unless) = mark else {
        return fallbacks.is_empty().then_some(None);
    };
    let mut forms = vec![Form::no_ad_playback()?];
    forms.append(&mut fallbacks);
    if forms.len() > MAX_FORMS {
        return None;
    }
    Some(Some(NoAdPlayback {
        unless,
        rotation: Rotation::new(forms.len()),
        forms,
    }))
}

fn is_combined(url: &str) -> bool {
    response::endpoint_path(url).is_some_and(|path| COMBINED.contains(&path))
}

/// Whether requests to `url` start a playback, so they are marked.
pub(crate) fn applies(url: &str) -> bool {
    response::endpoint_path(url) == Some("player") || is_combined(url)
}

/// One change to the body: `start..end` gives way to the member of the form or to its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Edit<'f> {
    start: usize,
    end: usize,
    text: &'f [u8],
    /// A comma follows an inserted member when others come after it.
    comma: bool,
}

impl Edit<'_> {
    /// Length of the rewritten body.
    pub(crate) fn output_len(&self, body_len: usize) -> usize {
        body_len - (self.end - self.start) + self.text.len() + usize::from(self.comma)
    }

    /// Writes `body` with this edit into `out`, which holds exactly [`Edit::output_len`] bytes.
    pub(crate) fn write(&self, body: &[u8], out: &mut [u8]) {
        let comma: &[u8] = if self.comma { b"," } else { b"" };
        let mut at = 0;
        for part in [&body[..self.start], self.text, comma, &body[self.end..]] {
            out[at..at + part.len()].copy_from_slice(part);
            at += part.len();
        }
    }
}

/// Plans `form` on the player request of `body`, wherever it is. The path of `mark` finds it: the
/// playback context sits in the player request, and without one the body is not a playback.
fn plan<'f>(url: &str, body: &[u8], mark: &Form, form: &'f Form) -> Option<Edit<'f>> {
    if !applies(url) || body.is_empty() || body.len() > MAX_REQUEST_BYTES {
        return None;
    }
    let mut skipped = 1;
    let mut target = scan(body, &mark.path[1..])?;
    if target == Target::Absent && is_combined(url) {
        skipped = 0;
        target = scan(body, &mark.path)?;
    }
    if target != Target::Absent && form != mark {
        target = scan(body, &form.path[skipped..])?;
    }
    let (start, end, text, comma) = match target {
        Target::Absent => return None,
        Target::Missing { at, comma } => (at, at, form.member.as_slice(), comma),
        Target::Present { start, end } => {
            let current = &body[start..end];
            if current == form.value() {
                return None;
            }
            // Another type means the member no longer is what the rule describes.
            if kind(current)? != kind(form.value())? {
                return None;
            }
            (start, end, form.value(), false)
        }
    };
    Some(Edit {
        start,
        end,
        text,
        comma,
    })
}

/// Type of a scalar JSON token, or `None` for an object, an array or `null`.
fn kind(token: &[u8]) -> Option<u8> {
    match token.first()? {
        b't' | b'f' => Some(b'b'),
        b'"' => Some(b's'),
        b'-' | b'0'..=b'9' => Some(b'n'),
        _ => None,
    }
}

/// Reads the whole body and reports what is at the end of `path`, or `None` when it is unsafe
/// to edit.
fn scan(body: &[u8], path: &[Vec<u8>]) -> Option<Target> {
    let mut scanner = Scanner {
        path,
        bytes: body,
        pos: 0,
        target: Target::Absent,
    };
    scanner.skip_ws();
    scanner.object(0, Some(0))?;
    scanner.skip_ws();
    (scanner.pos == body.len()).then_some(scanner.target)
}

/// What the scanner found at the end of the path.
#[derive(Clone, Copy, PartialEq)]
enum Target {
    /// No object to hold the member.
    Absent,
    /// The object lacks the member, which goes at this offset, just after `{`.
    Missing { at: usize, comma: bool },
    /// The member has the value in this range.
    Present { start: usize, end: usize },
}

struct Scanner<'a> {
    path: &'a [Vec<u8>],
    bytes: &'a [u8],
    pos: usize,
    target: Target,
}

impl<'a> Scanner<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn expect(&mut self, byte: u8) -> Option<()> {
        (self.peek()? == byte).then(|| self.pos += 1)
    }

    /// A value. `level` is the index in `path` of the key this object may hold, or `None` off
    /// the path.
    fn value(&mut self, depth: usize, level: Option<usize>) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            b'{' => self.object(depth, level),
            b'[' => self.array(depth),
            b'"' => self.string().map(|_| ()),
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            _ => self.number(),
        }
    }

    fn object(&mut self, depth: usize, level: Option<usize>) -> Option<()> {
        self.expect(b'{')?;
        let after_open = self.pos;
        // The object that receives the member.
        let receiver = level == Some(self.path.len() - 1);
        if receiver {
            // Two such objects would make the target ambiguous.
            if self.target != Target::Absent {
                return None;
            }
            self.target = Target::Missing {
                at: after_open,
                comma: false,
            };
        }
        self.skip_ws();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(());
        }
        if receiver {
            self.target = Target::Missing {
                at: after_open,
                comma: true,
            };
        }
        let mut seen = false;
        loop {
            self.skip_ws();
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            let wanted = level.map(|index| self.path[index].as_slice());
            if let Some(wanted) = wanted {
                // An escaped key could spell the wanted key without matching it byte for byte.
                if key.contains(&b'\\') {
                    return None;
                }
                if key == wanted {
                    if seen {
                        return None;
                    }
                    seen = true;
                }
            }
            if receiver && wanted == Some(key) {
                self.skip_ws();
                let start = self.pos;
                self.value(depth + 1, None)?;
                self.target = Target::Present {
                    start,
                    end: self.pos,
                };
            } else {
                let child = match level {
                    Some(index) if wanted == Some(key) => Some(index + 1),
                    _ => None,
                };
                self.value(depth + 1, child)?;
            }
            self.skip_ws();
            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => {
                    self.pos += 1;
                    return Some(());
                }
                _ => return None,
            }
        }
    }

    fn array(&mut self, depth: usize) -> Option<()> {
        self.expect(b'[')?;
        self.skip_ws();
        if self.peek()? == b']' {
            self.pos += 1;
            return Some(());
        }
        loop {
            self.value(depth + 1, None)?;
            self.skip_ws();
            match self.peek()? {
                b',' => self.pos += 1,
                b']' => {
                    self.pos += 1;
                    return Some(());
                }
                _ => return None,
            }
        }
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        self.expect(b'"')?;
        let start = self.pos;
        loop {
            match self.peek()? {
                b'"' => {
                    let text = &self.bytes[start..self.pos];
                    self.pos += 1;
                    return Some(text);
                }
                b'\\' => self.pos += 2,
                byte if byte < 0x20 => return None,
                _ => self.pos += 1,
            }
        }
    }

    fn literal(&mut self, word: &[u8]) -> Option<()> {
        self.bytes
            .get(self.pos..)?
            .starts_with(word)
            .then(|| self.pos += word.len())
    }

    fn number(&mut self) -> Option<()> {
        let start = self.pos;
        while matches!(
            self.peek(),
            Some(b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
        ) {
            self.pos += 1;
        }
        (self.pos > start).then_some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";

    #[test]
    fn unrelated_requests_skip_fast_forward_options() {
        let source = "https://www.youtube.com";
        for url in [
            URL,
            "https://rr1.googlevideo.com/videoplayback?sabr=1&oad=1",
            "https://rr1.googlevideo.com/initplayback#?oad=1",
            "https://www.youtube.com/pagead/adview",
        ] {
            crate::domains::install();
            let request = Request::new(url, source, "xmlhttprequest", "GET").unwrap();
            assert!(!allows_ad_request(&request, source, || {
                panic!("unexpected options read for {url}")
            }));
        }
    }

    fn mark(url: &str, body: &str) -> Option<String> {
        mark_with(&Form::no_ad_playback().unwrap(), url, body)
    }

    fn mark_with(form: &Form, url: &str, body: &str) -> Option<String> {
        let first = Form::no_ad_playback().unwrap();
        let edit = plan(url, body.as_bytes(), &first, form)?;
        let mut out = vec![0; edit.output_len(body.len())];
        edit.write(body.as_bytes(), &mut out);
        Some(String::from_utf8(out).unwrap())
    }

    #[test]
    fn inserts_the_mark_into_the_playback_context() {
        assert_eq!(
            mark(
                URL,
                r#"{"context":{"client":{}},"videoId":"a","playbackContext":{"contentPlaybackContext":{"vis":0,"lactMilliseconds":"-1"}}}"#
            )
            .as_deref(),
            Some(
                r#"{"context":{"client":{}},"videoId":"a","playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":true,"vis":0,"lactMilliseconds":"-1"}}}"#
            )
        );
        assert_eq!(
            mark(
                URL,
                r#"{"playbackContext":{"contentPlaybackContext": { } }}"#
            )
            .as_deref(),
            Some(
                r#"{"playbackContext":{"contentPlaybackContext": {"isInlinePlaybackNoAd":true } }}"#
            )
        );
    }

    #[test]
    fn replaces_false_and_keeps_true() {
        assert_eq!(
            mark(
                URL,
                r#"{"playbackContext":{"contentPlaybackContext":{"a":1,"isInlinePlaybackNoAd" : false}}}"#
            )
            .as_deref(),
            Some(r#"{"playbackContext":{"contentPlaybackContext":{"a":1,"isInlinePlaybackNoAd" : true}}}"#)
        );
        assert_eq!(
            mark(
                URL,
                r#"{"playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":true}}}"#
            ),
            None
        );
    }

    #[test]
    fn leaves_uncertain_or_unrelated_bodies_unchanged() {
        let body = r#"{"playbackContext":{"contentPlaybackContext":{}}}"#;
        for url in [
            "https://www.youtube.com/youtubei/v1/next",
            "https://www.youtube.com/youtubei/v1/playerx",
            "http://www.youtube.com/youtubei/v1/player",
            "https://example.com/youtubei/v1/player",
        ] {
            assert_eq!(mark(url, body), None, "{url}");
        }
        for body in [
            "",
            "[]",
            r#"{"videoId":"a"}"#,
            r#"{"contentPlaybackContext":{}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":[]}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":1}}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{"isInlinePlaybackNoAd":true,"isInlinePlaybackNoAd":false}}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{}},"playbackContext":{"contentPlaybackContext":{}}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{},"contentPlaybackContext":{}}}"#,
            r#"{"playbackContext":{"contentPlayback\/Context":{}}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{}}"#,
            r#"{"playbackContext":{"contentPlaybackContext":{}}} x"#,
            r#"{"playbackContext":{"contentPlaybackContext":{"a":tru}}}"#,
        ] {
            assert_eq!(mark(URL, body), None, "{body}");
        }
        // Nested deeper than the path: not the request's playback context.
        assert_eq!(
            mark(
                URL,
                r#"{"a":{"playbackContext":{"contentPlaybackContext":{}}}}"#
            ),
            None
        );
        let deep = format!("{}{}", "[".repeat(MAX_DEPTH + 2), "]".repeat(MAX_DEPTH + 2));
        assert_eq!(mark(URL, &format!(r#"{{"x":{deep}}}"#)), None);
        let large = format!(
            r#"{{"pad":"{}","playbackContext":{{"contentPlaybackContext":{{}}}}}}"#,
            "x".repeat(MAX_REQUEST_BYTES)
        );
        assert_eq!(mark(URL, &large), None);
    }

    #[test]
    fn parses_the_stream_start_rule() {
        assert!(
            parse_stream_start("! comment\n||ads.example^")
                .unwrap()
                .is_none()
        );
        let rule = parse_stream_start("!vf-stream-start block if ads.seen").unwrap();
        assert_eq!(rule.unwrap().option, "ads.seen");
        for bad in [
            "!vf-stream-start",
            "!vf-stream-start block",
            "!vf-stream-start block if",
            "!vf-stream-start block if Bad!",
            "!vf-stream-start block unless ads.seen",
            "!vf-stream-start block if ads.seen extra",
            "!vf-stream-start block if a\n!vf-stream-start block if b",
        ] {
            assert!(parse_stream_start(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn marks_combined_requests_at_either_level() {
        let nested = r#"{"playerRequest":{"videoId":"a","playbackContext":{"contentPlaybackContext":{"vis":0}}},"watchNextRequest":{"a":1}}"#;
        let flat = r#"{"playerRequest":{"videoId":"a"},"playbackContext":{"contentPlaybackContext":{"vis":0}}}"#;
        for url in COMBINED.map(|path| format!("https://www.youtube.com/youtubei/v1/{path}")) {
            for body in [nested, flat] {
                let expected = body.replace(r#"{"vis""#, r#"{"isInlinePlaybackNoAd":true,"vis""#);
                assert_eq!(mark(&url, body), Some(expected.clone()), "{url}");
                assert_eq!(mark(&format!("{url}?prettyPrint=false"), &expected), None);
            }
            for body in [
                r#"{"playerRequest":{"videoId":"a"}}"#,
                r#"{"watchNextRequest":{"playbackContext":{"contentPlaybackContext":{}}}}"#,
                r#"{"playerRequest":{"playbackContext":{"contentPlaybackContext":{}}},"playerRequest":{}}"#,
                r#"{"playerRequest":{"playbackContext":{"contentPlaybackContext":{}}}"#,
            ] {
                assert_eq!(mark(&url, body), None, "{body}");
            }
            assert_eq!(mark(&format!("{url}x"), nested), None);
        }
        // The player endpoint takes no nested request.
        assert_eq!(mark(URL, nested), None);
    }

    #[test]
    fn fallback_forms_edit_the_player_request_that_holds_the_context() {
        let idle = Form::parse(
            r#"playbackContext.contentPlaybackContext.lactMilliseconds="1798000000000""#,
        )
        .unwrap();
        let flat = r#"{"videoId":"a","playbackContext":{"contentPlaybackContext":{"lactMilliseconds":"-1","vis":0}}}"#;
        let nested = format!(r#"{{"playerRequest":{flat},"watchNextRequest":{{}}}}"#);
        let idle_flat = flat.replace(r#""-1""#, r#""1798000000000""#);
        assert_eq!(mark_with(&idle, URL, flat).as_ref(), Some(&idle_flat));
        for url in COMBINED.map(|path| format!("https://www.youtube.com/youtubei/v1/{path}")) {
            assert_eq!(mark_with(&idle, &url, flat).as_ref(), Some(&idle_flat));
            assert_eq!(
                mark_with(&idle, &url, &nested),
                Some(nested.replace(flat, &idle_flat))
            );
        }
        // A missing member is added; an equal one is left alone.
        assert_eq!(
            mark_with(
                &idle,
                URL,
                r#"{"playbackContext":{"contentPlaybackContext":{}}}"#
            )
            .as_deref(),
            Some(
                r#"{"playbackContext":{"contentPlaybackContext":{"lactMilliseconds":"1798000000000"}}}"#
            )
        );
        assert_eq!(mark_with(&idle, URL, &idle_flat), None);
        // Not a playback.
        assert_eq!(mark_with(&idle, URL, r#"{"videoId":"a"}"#), None);
        for other in ["-1", "null", "[]", "{}", "true"] {
            let body = flat.replace(r#""-1""#, other);
            assert_eq!(mark_with(&idle, URL, &body), None, "{body}");
        }
    }

    #[test]
    fn growth_is_bounded() {
        let body = r#"{"playbackContext":{"contentPlaybackContext":{"a":1}}}"#;
        let longest = MAX_GROWTH - r#""":"","#.len();
        let form = |length: usize| {
            let key = "k".repeat(128);
            Form::parse(&format!(r#"{key}="{}""#, "v".repeat(length - key.len())))
        };
        let first = Form::no_ad_playback().unwrap();
        let form_at_limit = form(longest).unwrap();
        let edit = plan(URL, body.as_bytes(), &first, &form_at_limit).unwrap();
        assert_eq!(edit.output_len(body.len()), body.len() + MAX_GROWTH);
        assert!(form(longest + 1).is_none());
    }

    #[test]
    fn parses_the_rule_lines() {
        let parse = |list: &str| {
            parse_rule(list).map(|rule| rule.map(|rule| (rule.unless, rule.forms.len())))
        };
        assert_eq!(parse("! comment\n||ads.example^"), Some(None));
        assert_eq!(parse("!vf-request no-ad-playback"), Some(Some((None, 1))));
        assert_eq!(
            parse("  !vf-request no-ad-playback unless ads.fast-forward  "),
            Some(Some((Some("ads.fast-forward".to_owned()), 1)))
        );
        let fallback = r#"!vf-request-fallback a.b="a-b_1""#;
        let rule = "!vf-request no-ad-playback";
        assert_eq!(
            parse(&format!("{fallback}\n{rule}\n{fallback}")),
            Some(Some((None, 3)))
        );
        for bad in [
            "!vf-request",
            "!vf-request other",
            "!vf-request no-ad-playback unless",
            "!vf-request no-ad-playback unless Bad!",
            "!vf-request no-ad-playback unless a b",
            "!vf-request no-ad-playback extra",
            "!vf-request no-ad-playback\n!vf-request no-ad-playback",
            fallback,
        ] {
            assert!(parse_rule(bad).is_none(), "{bad}");
        }
        for bad in [
            "",
            "params",
            "params=",
            "=true",
            "?=true",
            "a?=true",
            "a..b=true",
            "a.[]=true",
            "a=b",
            "a={}",
            r#"a="b"c"#,
            r#"a="\u0041""#,
            "a=true b",
        ] {
            let list = format!("{rule}\n!vf-request-fallback {bad}");
            assert!(parse_rule(&list).is_none(), "{bad}");
        }
        let many = format!("{rule}{}", format!("\n{fallback}").repeat(MAX_FORMS));
        assert!(parse_rule(&many).is_none());
    }

    #[test]
    fn unless_disables_the_mark_while_the_option_is_set() {
        let rule = parse_rule("!vf-request no-ad-playback unless ads.fast-forward")
            .unwrap()
            .unwrap();
        assert!(rule.active(&Options::parse("")));
        assert!(rule.active(&Options::parse("feed.shorts")));
        assert!(!rule.active(&Options::parse("feed.shorts,ads.fast-forward")));
        let always = parse_rule("!vf-request no-ad-playback").unwrap().unwrap();
        assert!(always.active(&Options::parse("ads.fast-forward")));
    }
}
