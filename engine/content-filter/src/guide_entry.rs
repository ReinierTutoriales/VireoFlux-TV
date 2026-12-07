//! VireoFlux TV entry in the TV client's side menu (guide).
//!
//! The TV client builds its settings page itself, so it cannot be extended with data. The side
//! menu arrives as the `youtubei/v1/guide` response, and its footer section holds the client's
//! own Settings entry. One fixed entry is added at the start of that footer section, just above
//! Settings, so the VireoFlux TV settings panel is reachable with the D-pad on every remote.
//!
//! The entry is fixed data compiled into the module: it is not read from rule lists, and its only
//! command is the `flux.ui.guideEntry` custom action that the local module bundle handles.
//! The scanner copies the body verbatim and inserts bytes at one position. Any uncertainty
//! (another URL, malformed JSON, excessive size or depth, no footer section, an entry already
//! present) leaves the response unchanged.

use crate::response::MAX_RESPONSE_BYTES;

/// The only endpoint that receives the entry.
const GUIDE_URL_PREFIX: &str = "https://www.youtube.com/youtubei/v1/guide";
/// Deepest nesting the scanner follows.
const MAX_DEPTH: usize = 128;
/// Custom action the local module bundle handles; also marks an inserted entry.
const ENTRY_ACTION: &[u8] = b"flux.ui.guideEntry";
/// The inserted footer element.
pub(crate) const ENTRY_JSON: &[u8] = br#"{"guideEntryRenderer":{"formattedTitle":{"simpleText":"VireoFlux TV"},"accessibility":{"accessibilityData":{"label":"VireoFlux TV"}},"icon":{"iconType":"TUNE"},"navigationEndpoint":{"signalAction":{"customAction":{"action":"flux.ui.guideEntry"}}}}}"#;

/// Reports whether `url` is the guide endpoint that receives the entry.
pub(crate) fn applies(url: &str) -> bool {
    let Some(rest) = url.strip_prefix(GUIDE_URL_PREFIX) else {
        return false;
    };
    rest.is_empty() || rest.starts_with('?') || rest.starts_with('#')
}

/// Byte offset just after the `[` of the top-level `footer.guideSectionRenderer.items`, and
/// whether that array already has elements. `None` when the body must stay unchanged.
pub(crate) fn insertion_point(url: &str, body: &[u8]) -> Option<(usize, bool)> {
    if !applies(url) || body.len() > MAX_RESPONSE_BYTES || contains(body, ENTRY_ACTION) {
        return None;
    }
    let mut scanner = Scanner {
        bytes: body,
        pos: 0,
        found: None,
    };
    scanner.skip_ws();
    scanner.object(0, Want::Footer)?;
    scanner.skip_ws();
    if scanner.pos != body.len() {
        return None;
    }
    scanner.found
}

/// Length of the body with the entry inserted at `point`.
pub(crate) fn output_len(body_len: usize, non_empty: bool) -> usize {
    body_len + ENTRY_JSON.len() + usize::from(non_empty)
}

/// Writes `body` with the entry inserted at `point` into `out`, which holds exactly
/// [`output_len`] bytes.
pub(crate) fn write(body: &[u8], point: usize, non_empty: bool, out: &mut [u8]) {
    let (head, tail) = body.split_at(point);
    let mut at = 0;
    for part in [head, ENTRY_JSON, if non_empty { b"," } else { b"" }, tail] {
        out[at..at + part.len()].copy_from_slice(part);
        at += part.len();
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/// Which member the scanner is looking for inside the current object.
#[derive(Clone, Copy, PartialEq)]
enum Want {
    Footer,
    Section,
    Items,
    /// The value of `items`: the array that receives the entry.
    Array,
    Nothing,
}

impl Want {
    fn key(self) -> &'static [u8] {
        match self {
            Want::Footer => b"footer",
            Want::Section => b"guideSectionRenderer",
            Want::Items => b"items",
            Want::Array | Want::Nothing => b"",
        }
    }

    fn next(self) -> Want {
        match self {
            Want::Footer => Want::Section,
            Want::Section => Want::Items,
            Want::Items => Want::Array,
            Want::Array | Want::Nothing => Want::Nothing,
        }
    }
}

struct Scanner<'a> {
    bytes: &'a [u8],
    pos: usize,
    found: Option<(usize, bool)>,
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

    fn value(&mut self, depth: usize, want: Want) -> Option<()> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            b'{' => self.object(depth, want),
            b'[' => self.array(depth, want == Want::Array),
            b'"' => self.string().map(|_| ()),
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            _ => self.number(),
        }
    }

    fn object(&mut self, depth: usize, want: Want) -> Option<()> {
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(());
        }
        loop {
            self.skip_ws();
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            let child = if !want.key().is_empty() && key == want.key() {
                // A repeated key would make the target ambiguous.
                if want == Want::Items && self.found.is_some() {
                    return None;
                }
                want.next()
            } else {
                Want::Nothing
            };
            self.value(depth + 1, child)?;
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

    fn array(&mut self, depth: usize, target: bool) -> Option<()> {
        self.expect(b'[')?;
        let after_open = self.pos;
        self.skip_ws();
        if self.peek()? == b']' {
            self.pos += 1;
            if target {
                self.found = Some((after_open, false));
            }
            return Some(());
        }
        if target {
            self.found = Some((after_open, true));
        }
        loop {
            self.value(depth + 1, Want::Nothing)?;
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
        self.bytes[self.pos..]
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

    const URL: &str = "https://www.youtube.com/youtubei/v1/guide?prettyPrint=false";

    fn insert(url: &str, body: &str) -> Option<String> {
        let (point, non_empty) = insertion_point(url, body.as_bytes())?;
        let mut out = vec![0; output_len(body.len(), non_empty)];
        write(body.as_bytes(), point, non_empty, &mut out);
        Some(String::from_utf8(out).unwrap())
    }

    fn entry() -> &'static str {
        std::str::from_utf8(ENTRY_JSON).unwrap()
    }

    #[test]
    fn inserts_the_entry_before_the_first_footer_entry() {
        let body = r#"{"items":[{"guideSectionRenderer":{"items":[1]}}],"footer":{"guideSectionRenderer":{"items":[{"guideEntryRenderer":{"applicationSettingsEndpoint":{"hack":true}}}]}},"topbar":{}}"#;
        let out = insert(URL, body).unwrap();
        let expected = body.replace(
            r#""footer":{"guideSectionRenderer":{"items":["#,
            &format!(
                r#""footer":{{"guideSectionRenderer":{{"items":[{},"#,
                entry()
            ),
        );
        assert_eq!(out, expected);
        // The main section is untouched.
        assert!(out.starts_with(r#"{"items":[{"guideSectionRenderer":{"items":[1]}}]"#));
    }

    #[test]
    fn inserts_into_an_empty_footer_without_a_separator() {
        let body = r#"{"footer":{"guideSectionRenderer":{"items":[ ]}}}"#;
        assert_eq!(
            insert(URL, body).unwrap(),
            format!(
                r#"{{"footer":{{"guideSectionRenderer":{{"items":[{} ]}}}}}}"#,
                entry()
            )
        );
    }

    #[test]
    fn keeps_every_other_byte_including_whitespace_and_escapes() {
        let body = "{ \"a\" : \"x\\\"]}\" ,\n \"footer\" : { \"guideSectionRenderer\" : { \"items\" : [ 1 , 2 ] } } }";
        let out = insert(URL, body).unwrap();
        assert_eq!(out.replacen(&format!("{},", entry()), "", 1), body);
    }

    #[test]
    fn leaves_other_endpoints_and_unexpected_bodies_unchanged() {
        let body = r#"{"footer":{"guideSectionRenderer":{"items":[]}}}"#;
        for url in [
            "https://www.youtube.com/youtubei/v1/browse",
            "https://www.youtube.com/youtubei/v1/guides",
            "http://www.youtube.com/youtubei/v1/guide",
            "https://example.com/youtubei/v1/guide",
        ] {
            assert_eq!(insert(url, body), None, "{url}");
        }
        assert!(insert("https://www.youtube.com/youtubei/v1/guide", body).is_some());
        for bad in [
            r#"{"footer":{"guideSectionRenderer":{"items":[}}}"#,
            r#"{"footer":{"guideSectionRenderer":{"items":[]}}} x"#,
            r#"{"items":[]}"#,
            r#"{"footer":{"items":[]}}"#,
            r#"[]"#,
            "",
        ] {
            assert_eq!(insert(URL, bad), None, "{bad}");
        }
    }

    #[test]
    fn never_inserts_twice_or_into_ambiguous_documents() {
        let body = r#"{"footer":{"guideSectionRenderer":{"items":[]}}}"#;
        let once = insert(URL, body).unwrap();
        assert_eq!(insert(URL, &once), None);
        let repeated = r#"{"footer":{"guideSectionRenderer":{"items":[],"items":[]}}}"#;
        assert_eq!(insert(URL, repeated), None);
    }

    #[test]
    fn fails_open_beyond_the_depth_limit() {
        let deep = format!(
            r#"{{"footer":{{"guideSectionRenderer":{{"items":[]}}}},"x":{}{}}}"#,
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(insert(URL, &deep), None);
    }
}
