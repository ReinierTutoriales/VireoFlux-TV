//! FluxShield response pruning for authorized TV player responses.
//!
//! Removes ad-scheduling members from the JSON returned by the TV surface's player
//! endpoints before the page parses it. The scanner works on raw bytes: members that are
//! kept are copied verbatim, so numbers, escapes and key order are never re-encoded.
//! Any uncertainty (malformed JSON, excessive depth or size, unexpected URL) leaves the
//! response unchanged: pruning fails open and never blocks playback.

/// Largest response body that is inspected. Larger bodies pass through unchanged.
pub(crate) const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
/// Deepest nesting that is inspected. Deeper documents pass through unchanged.
const MAX_DEPTH: usize = 256;

/// Object members that carry ad scheduling in player responses. Matched only as exact,
/// unescaped keys. Their values are removed together with the key.
const PRUNED_KEYS: &[&[u8]] = &[b"adPlacements", b"adSlots", b"playerAds"];

/// Exact URL prefixes whose responses may be pruned. Each must be followed by the end of
/// the URL, `?` or `#`, so sibling paths are never matched.
const PRUNABLE_ENDPOINTS: &[&str] = &[
    "https://www.youtube.com/youtubei/v1/player",
    "https://www.youtube.com/youtubei/v1/next",
];

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PruneOutcome {
    /// At least one member was removed; holds the rewritten body.
    Pruned(Vec<u8>),
    /// Nothing to remove, or the input could not be inspected safely.
    Unchanged,
}

/// Returns true when `url` is one of the authorized player endpoints.
pub(crate) fn is_prunable_endpoint(url: &str) -> bool {
    PRUNABLE_ENDPOINTS.iter().any(|prefix| {
        url.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('?') || rest.starts_with('#'))
    })
}

/// Prunes ad-scheduling members from `body` when `url` is an authorized endpoint.
pub(crate) fn prune_response(url: &str, body: &[u8]) -> PruneOutcome {
    if !is_prunable_endpoint(url) || body.len() > MAX_RESPONSE_BYTES {
        return PruneOutcome::Unchanged;
    }
    let mut scanner = Scanner {
        input: body,
        pos: 0,
        removals: Vec::new(),
    };
    if scanner.document().is_none() || scanner.removals.is_empty() {
        return PruneOutcome::Unchanged;
    }
    let mut removals = scanner.removals;
    removals.sort_unstable_by_key(|range| range.0);

    let removed: usize = removals.iter().map(|(start, end)| end - start).sum();
    let mut out = Vec::with_capacity(body.len() - removed);
    let mut cursor = 0;
    for (start, end) in removals {
        out.extend_from_slice(&body[cursor..start]);
        cursor = end;
    }
    out.extend_from_slice(&body[cursor..]);
    PruneOutcome::Pruned(out)
}

/// Single-pass validating JSON scanner that records byte ranges to delete.
struct Scanner<'a> {
    input: &'a [u8],
    pos: usize,
    removals: Vec<(usize, usize)>,
}

struct Member {
    key_start: usize,
    value_end: usize,
    pruned: bool,
}

impl Scanner<'_> {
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

    /// Scans one value. `record` is false inside a value that is already being removed, so
    /// nested matches never produce overlapping ranges.
    fn value(&mut self, depth: usize, record: bool) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        match self.peek()? {
            b'{' => self.object(depth + 1, record),
            b'[' => self.array(depth + 1, record),
            b'"' => self.string().map(|_| ()),
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            b'-' | b'0'..=b'9' => self.number(),
            _ => None,
        }
    }

    fn object(&mut self, depth: usize, record: bool) -> Option<()> {
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(());
        }
        let mut members: Vec<Member> = Vec::new();
        loop {
            let key_start = self.pos;
            let key = self.string()?;
            let pruned = record && PRUNED_KEYS.contains(&key);
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();
            self.value(depth, record && !pruned)?;
            members.push(Member {
                key_start,
                value_end: self.pos,
                pruned,
            });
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
        if record {
            self.record_member_removals(&members);
        }
        Some(())
    }

    /// Converts pruned members into deletions that keep the object valid: an inner member
    /// is removed up to the next member's key (dropping its trailing comma); a trailing run
    /// is removed from the end of the last kept member (dropping the leading comma).
    fn record_member_removals(&mut self, members: &[Member]) {
        let Some(last_kept) = members.iter().rposition(|m| !m.pruned) else {
            // Every member is pruned: remove the whole interior.
            if let (Some(first), Some(last)) = (members.first(), members.last()) {
                self.removals.push((first.key_start, last.value_end));
            }
            return;
        };
        for (index, member) in members.iter().enumerate().take(last_kept) {
            if member.pruned {
                self.removals
                    .push((member.key_start, members[index + 1].key_start));
            }
        }
        if let Some(last) = members.last().filter(|_| last_kept + 1 < members.len()) {
            self.removals
                .push((members[last_kept].value_end, last.value_end));
        }
    }

    fn array(&mut self, depth: usize, record: bool) -> Option<()> {
        self.expect(b'[')?;
        self.skip_ws();
        if self.peek()? == b']' {
            self.pos += 1;
            return Some(());
        }
        loop {
            self.value(depth, record)?;
            self.skip_ws();
            match self.peek()? {
                b',' => {
                    self.pos += 1;
                    self.skip_ws();
                }
                b']' => {
                    self.pos += 1;
                    return Some(());
                }
                _ => return None,
            }
        }
    }

    /// Scans a string and returns its raw contents. Keys containing escapes never equal a
    /// pruned key, which keeps matching conservative.
    fn string(&mut self) -> Option<&[u8]> {
        self.expect(b'"')?;
        let start = self.pos;
        loop {
            match self.peek()? {
                b'"' => {
                    let raw = &self.input[start..self.pos];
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

    const PLAYER: &str = "https://www.youtube.com/youtubei/v1/player?key=abc";

    fn pruned(body: &str) -> String {
        match prune_response(PLAYER, body.as_bytes()) {
            PruneOutcome::Pruned(out) => String::from_utf8(out).expect("output stays UTF-8"),
            PruneOutcome::Unchanged => panic!("expected pruning for {body}"),
        }
    }

    fn assert_valid(json: &str) {
        let mut scanner = Scanner {
            input: json.as_bytes(),
            pos: 0,
            removals: Vec::new(),
        };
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
    fn leaves_responses_without_ad_members_unchanged() {
        let body = br#"{"videoDetails":{"videoId":"abc"},"adsEnabled":true}"#;
        assert_eq!(prune_response(PLAYER, body), PruneOutcome::Unchanged);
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
            assert_eq!(
                prune_response(PLAYER, body),
                PruneOutcome::Unchanged,
                "{body:?}"
            );
        }
    }

    #[test]
    fn fails_open_beyond_depth_and_size_limits() {
        let deep = format!(
            r#"{{"adPlacements":[],"d":{}{}}}"#,
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(
            prune_response(PLAYER, deep.as_bytes()),
            PruneOutcome::Unchanged
        );

        let mut large = br#"{"adPlacements":[],"pad":""#.to_vec();
        large.resize(MAX_RESPONSE_BYTES, b'a');
        large.extend_from_slice(br#""}"#);
        assert_eq!(prune_response(PLAYER, &large), PruneOutcome::Unchanged);
    }

    #[test]
    fn matches_only_exact_unescaped_keys() {
        let body = br#"{"adPlacementsExtra":1,"ad\u0053lots":[],"xplayerAds":2}"#;
        assert_eq!(prune_response(PLAYER, body), PruneOutcome::Unchanged);
    }

    #[test]
    fn scopes_pruning_to_authorized_player_endpoints() {
        let body = br#"{"adPlacements":[1],"a":1}"#;
        for url in [
            "https://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
            "https://www.youtube.com/youtubei/v1/next#x",
        ] {
            assert!(
                matches!(prune_response(url, body), PruneOutcome::Pruned(_)),
                "{url}"
            );
        }
        for url in [
            "http://www.youtube.com/youtubei/v1/player",
            "https://www.youtube.com/youtubei/v1/players",
            "https://www.youtube.com/youtubei/v1/browse",
            "https://evil.example/youtubei/v1/player",
            "https://www.youtube.com.evil.example/youtubei/v1/player",
            "",
        ] {
            assert_eq!(prune_response(url, body), PruneOutcome::Unchanged, "{url}");
        }
    }
}
