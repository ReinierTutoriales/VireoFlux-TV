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
//! depth, no `contentPlaybackContext` object, a repeated or escaped key, a value that is not a
//! boolean) leaves the request unchanged.

use adblock::request::Request;
use adblock::url_parser::parse_url;

use crate::response::{FAST_FORWARD, Options};

pub(crate) fn allows_ad_request<'a>(
    request: &Request,
    source_url: &str,
    options: impl FnOnce() -> &'a str,
) -> bool {
    let Some((_, authority_and_path)) = request.url.split_once("://") else {
        return false;
    };
    let Some(path_start) = authority_and_path.find(['/', '?', '#']) else {
        return false;
    };
    let path_and_query = &authority_and_path[path_start..];
    let path = path_and_query.split(['?', '#']).next().unwrap_or_default();
    let matches = match path {
        "/initplayback" => {
            (request.hostname == "googlevideo.com"
                || request.hostname.ends_with(".googlevideo.com"))
                && path_and_query[path.len()..]
                    .strip_prefix('?')
                    .is_some_and(|query| {
                        query
                            .split('#')
                            .next()
                            .unwrap_or_default()
                            .split('&')
                            .any(|pair| pair.starts_with("oad="))
                    })
        }
        "/youtubei/v1/player/ad_break" | "/get_midroll_info" => {
            request.hostname == "youtube.com" || request.hostname.ends_with(".youtube.com")
        }
        _ => false,
    };
    if !(matches && (request.is_http || request.is_https)) {
        return false;
    }
    // Avoid parsing the hidden channel list when fast-forward is absent.
    // Only the full parser can grant the exception.
    let options = options();
    options.contains(FAST_FORWARD)
        && Options::parse(options).has(FAST_FORWARD)
        && parse_url(source_url).is_some_and(|source| source.domain() == "youtube.com")
}

/// Largest request body that is inspected. Player requests are a few kilobytes.
pub(crate) const MAX_REQUEST_BYTES: usize = 64 * 1024;
/// First word of the line that enables the mark inside the rule list.
const RULE_PREFIX: &str = "!vf-request";
const PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player";
/// The other endpoints whose requests start a playback.
const COMBINED_URLS: [&str; 2] = [
    "https://www.youtube.com/youtubei/v1/get_watch",
    "https://www.youtube.com/youtubei/v1/reel/reel_item_watch",
];
/// Deepest nesting the scanner follows.
const MAX_DEPTH: usize = 64;
/// Member inserted into `contentPlaybackContext`.
const MARK: &[u8] = br#""isInlinePlaybackNoAd":true"#;
/// Most bytes a rewrite adds: the member and one comma.
pub(crate) const MAX_GROWTH: usize = MARK.len() + 1;
/// Keys from the top level of a combined request down to the member. A player request is the
/// object under the first key.
const COMBINED_PATH: [&[u8]; 4] = [
    b"playerRequest",
    b"playbackContext",
    b"contentPlaybackContext",
    b"isInlinePlaybackNoAd",
];

/// The `!vf-request no-ad-playback` rule of a snapshot.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct NoAdPlayback {
    /// With `unless <option>`, the mark applies only while that option is absent.
    unless: Option<String>,
}

impl NoAdPlayback {
    /// Whether requests are marked with these user options.
    pub(crate) fn active(&self, options: &Options) -> bool {
        self.unless.as_deref().is_none_or(|name| !options.has(name))
    }
}

/// Reads the optional `!vf-request` line of a verified rule list. Returns `Some(None)` without
/// such a line, `Some(Some(rule))` with one valid line, and `None` when the line is malformed or
/// repeated, so a broken release is rejected as a whole.
pub(crate) fn parse_rule(list: &str) -> Option<Option<NoAdPlayback>> {
    let mut rule = None;
    for line in list.lines() {
        let mut words = line.split_whitespace();
        if words.next() != Some(RULE_PREFIX) {
            continue;
        }
        let unless = match (words.next(), words.next(), words.next(), words.next()) {
            (Some("no-ad-playback"), None, None, None) => None,
            (Some("no-ad-playback"), Some("unless"), Some(name), None)
                if Options::is_name(name) =>
            {
                Some(name.to_owned())
            }
            _ => return None,
        };
        if rule.is_some() {
            return None;
        }
        rule = Some(NoAdPlayback { unless });
    }
    Some(rule)
}

/// Whether `url` is `endpoint`, with or without a query.
fn is_endpoint(url: &str, endpoint: &str) -> bool {
    url.strip_prefix(endpoint)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('?'))
}

fn is_combined(url: &str) -> bool {
    COMBINED_URLS.iter().any(|known| is_endpoint(url, known))
}

/// Whether requests to `url` start a playback, so they are marked.
pub(crate) fn applies(url: &str) -> bool {
    is_endpoint(url, PLAYER_URL) || is_combined(url)
}

/// One change to the body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Edit {
    /// Insert the member at this offset, just after `{`, with a comma when members follow.
    Insert { at: usize, comma: bool },
    /// Replace the `false` value at `start` with `true`.
    Replace { start: usize },
}

impl Edit {
    /// Length of the rewritten body.
    pub(crate) fn output_len(self, body_len: usize) -> usize {
        match self {
            Edit::Insert { comma, .. } => body_len + MARK.len() + usize::from(comma),
            // `false` becomes `true`.
            Edit::Replace { .. } => body_len - 1,
        }
    }

    /// Writes `body` with this edit into `out`, which holds exactly [`Edit::output_len`] bytes.
    pub(crate) fn write(self, body: &[u8], out: &mut [u8]) {
        let (head, middle, tail): (&[u8], &[&[u8]], &[u8]) = match self {
            Edit::Insert { at, comma } => (
                &body[..at],
                if comma { &[MARK, b","] } else { &[MARK] },
                &body[at..],
            ),
            Edit::Replace { start } => (&body[..start], &[b"true"], &body[start + 5..]),
        };
        let mut at = 0;
        for part in std::iter::once(head)
            .chain(middle.iter().copied())
            .chain(std::iter::once(tail))
        {
            out[at..at + part.len()].copy_from_slice(part);
            at += part.len();
        }
    }
}

/// The edit that marks a playback request, or `None` when the body must stay unchanged, including
/// when it is already marked.
pub(crate) fn plan(url: &str, body: &[u8]) -> Option<Edit> {
    if !applies(url) || body.is_empty() || body.len() > MAX_REQUEST_BYTES {
        return None;
    }
    let top_level = scan(body, &COMBINED_PATH[1..])?;
    let target = match top_level {
        Target::Absent if is_combined(url) => scan(body, &COMBINED_PATH)?,
        found => found,
    };
    match target {
        Target::Edit(edit) => Some(edit),
        Target::Absent | Target::Marked => None,
    }
}

/// Reads the whole body and reports what is at the end of `path`, or `None` when it is unsafe
/// to edit.
fn scan(body: &[u8], path: &[&[u8]]) -> Option<Target> {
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
    /// No `contentPlaybackContext` object, so nothing to mark.
    Absent,
    /// The member is already `true`.
    Marked,
    Edit(Edit),
}

struct Scanner<'a> {
    path: &'a [&'a [u8]],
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
        // The object that receives the member: `contentPlaybackContext`.
        let receiver = level == Some(self.path.len() - 1);
        if receiver {
            // Two such objects would make the target ambiguous.
            if self.target != Target::Absent {
                return None;
            }
            self.target = Target::Edit(Edit::Insert {
                at: after_open,
                comma: false,
            });
        }
        self.skip_ws();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(());
        }
        if receiver {
            self.target = Target::Edit(Edit::Insert {
                at: after_open,
                comma: true,
            });
        }
        let mut seen = false;
        loop {
            self.skip_ws();
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            let wanted = level.map(|index| self.path[index]);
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
                self.target = match self.peek()? {
                    b't' => {
                        self.literal(b"true")?;
                        Target::Marked
                    }
                    b'f' => {
                        self.literal(b"false")?;
                        Target::Edit(Edit::Replace { start })
                    }
                    _ => return None,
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
        let edit = plan(url, body.as_bytes())?;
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
    fn marks_combined_requests_at_either_level() {
        let nested = r#"{"playerRequest":{"videoId":"a","playbackContext":{"contentPlaybackContext":{"vis":0}}},"watchNextRequest":{"a":1}}"#;
        let flat = r#"{"playerRequest":{"videoId":"a"},"playbackContext":{"contentPlaybackContext":{"vis":0}}}"#;
        for url in COMBINED_URLS {
            for body in [nested, flat] {
                let expected = body.replace(r#"{"vis""#, r#"{"isInlinePlaybackNoAd":true,"vis""#);
                assert_eq!(mark(url, body), Some(expected.clone()), "{url}");
                assert_eq!(mark(&format!("{url}?prettyPrint=false"), &expected), None);
            }
            for body in [
                r#"{"playerRequest":{"videoId":"a"}}"#,
                r#"{"watchNextRequest":{"playbackContext":{"contentPlaybackContext":{}}}}"#,
                r#"{"playerRequest":{"playbackContext":{"contentPlaybackContext":{}}},"playerRequest":{}}"#,
                r#"{"playerRequest":{"playbackContext":{"contentPlaybackContext":{}}}"#,
            ] {
                assert_eq!(mark(url, body), None, "{body}");
            }
            assert_eq!(mark(&format!("{url}x"), nested), None);
        }
        // The player endpoint takes no nested request.
        assert_eq!(mark(URL, nested), None);
    }

    #[test]
    fn growth_is_bounded() {
        let body = r#"{"playbackContext":{"contentPlaybackContext":{"a":1}}}"#;
        let edit = plan(URL, body.as_bytes()).unwrap();
        assert_eq!(edit.output_len(body.len()), body.len() + MAX_GROWTH);
    }

    #[test]
    fn parses_the_rule_line() {
        assert_eq!(parse_rule("! comment\n||ads.example^"), Some(None));
        assert_eq!(
            parse_rule("!vf-request no-ad-playback"),
            Some(Some(NoAdPlayback { unless: None }))
        );
        assert_eq!(
            parse_rule("  !vf-request no-ad-playback unless ads.fast-forward  "),
            Some(Some(NoAdPlayback {
                unless: Some("ads.fast-forward".to_owned())
            }))
        );
        for bad in [
            "!vf-request",
            "!vf-request other",
            "!vf-request no-ad-playback unless",
            "!vf-request no-ad-playback unless Bad!",
            "!vf-request no-ad-playback unless a b",
            "!vf-request no-ad-playback extra",
            "!vf-request no-ad-playback\n!vf-request no-ad-playback",
        ] {
            assert_eq!(parse_rule(bad), None, "{bad}");
        }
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
