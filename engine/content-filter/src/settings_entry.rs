//! VireoFlux TV section in the TV client's Settings page.
//!
//! The Settings page is built from the `youtubei/v1/account/get_setting` response, whose
//! top-level `items` array lists the setting categories. One fixed category holding a "VireoFlux TV
//! settings" action is added as the first item, so the VireoFlux TV settings panel is reachable with the D-pad on
//! every remote, including those without a Menu key.
//!
//! The category is fixed data compiled into the module: it is not read from rule lists, and its
//! only command is the `flux.ui.toggleSettings` custom action that the local module bundle
//! handles. The scanner copies the body verbatim and inserts bytes at one position. Any
//! uncertainty (another URL, malformed JSON, excessive size or depth, no top-level `items`, a
//! category already present) leaves the response unchanged.

use crate::response::MAX_RESPONSE_BYTES;

/// The only endpoint that receives the category.
const SETTINGS_URL_PREFIX: &str = "https://www.youtube.com/youtubei/v1/account/get_setting";
/// Deepest nesting the scanner follows.
const MAX_DEPTH: usize = 128;
/// Category id of the inserted category; also marks a body that already holds it.
const CATEGORY_ID: &[u8] = b"SETTING_CAT_VIREOFLUX_TV";
/// The entry icon: an original 240x240 PNG, inline so the page loads no extra resource.
macro_rules! icon_png_base64 {
    () => {
        "iVBORw0KGgoAAAANSUhEUgAAAPAAAADwCAMAAAAJixmgAAAASFBMVEUv1JIw05Ev0I8x2JX///80snv///9VqqoAf38Aqqop1XIAAAD///////8v0I////////8uzo4A//8txIdV/6r///////8A/3+/pfMcAAAAGHRSTlOgWyPiLwVrAwIDBgD9Bv5BvP0BEQPPjgIB0KDLAAAE0UlEQVR42u3d7XaiMBAG4GhTdDdGoha8/ztdQLcWlBBChs6YN+fs2faHPTwOiZMPHGUyawpggAEGGGCAAQYYYIABBhhggAEGGGCAAQYYYIABBhhggAEGGGCAAQYY4PcBW+4tIXjO3/u9FniRKuAPyYlwgFkFcG1Zu+rAvFWuLu0jPpHg9tVlfRDTXGu28eCW6w6iWlVYv1h5vVYYtyNr722tfN7yILIVPrHyeIuD0FZ7xOoNvV6xekdvJ54HFtt/J8VqLE07CG/liHgEbJx0cDWSZqq3vKE9N7UKC7ArNPO5w3MG/DrEKiTATkuY2tv6Kf8IBrvBK/lPDrtwlsNeHAZuUujwTI3VCoDRvQvXr0KsJu9oJ8T7nC3VweB68n1iu8rzc6HC2VCw6wdYzpLkIMSvpsavwL23qbSiwHo+eDBmaUkRHgYrBmxlgXvdEWCAAQYYYIABBhhggAEGGGAu4P01L/DOmK9zPuCz2aqtMZ/nfMCfx6O6NFHOBnw5HjvyfpcT+ONjY8z1mgv4dDo1Qd6sM3qxALfmhrxdoyszAa9HZgO+/bf5pO7KjMDdD+3o9bXPBfx9XxMmIrzAK3RlbuDbb23utcsF3P7eJCJUoxdHcHtfd7kXRSLCEvxj9MoFTDd6sQU/EpFdLmCaRIQ1+Ph/GpUwEeENJujK3MEP8p9cwF0ikm4aJQHcBTlVIiICnDIREQK+kxOs54oBfyci510u4Ecics0FfEywnisLnCARkQZ+kHe5gO+j11+TD/ieiPw9ZwPuXqIu+2xu6XsvzmnQ2kSP0+LA9+QjeuokDLw8vZSVWiaYQEiaPCSZIsoBJ1oEkAJOtlsuA5xwIU/EIl7KjSYhy7TpthLZg1OscggCp99Q472ZRrBlynm7lGRTnPOGOMmxB67gpPtJ/MHd0aUtydEllseWKA+nMTyYRnv8kB2Y+oApMzD9EWJex4dXOCTO6YD4KmfiOT0CQHa+kiOY9AQtPzDxGWl24NOKj+MxeRRvvQcuGTxsucpYxQe8/dhcVnrskAPYmO06YxUf8IqPDjMBn01mYAMwwAADDDDAAAMMMMAAAwwwA3DMV6aL/lL8ye+3nyx7UIsqe2DLmLIH/cIWVlCI+7GqbFTpEkEhDrnygOI0pZRiLS8uPAj8VH5IB5V9/fXu23j7JWVtOHhQYKq4lX3lXo23DKkhpl6/WdWwBKpmH+GnsrI6GPyySFzlWLfn+shuTpG4pxALbHpGGcBhGR+hJWpNOFh66VJPXazxYq21ZG81+jk6ChYtruzc6rSyxR6vr8K02H7sfHN4Xw3x5uNY4qdTYUxc0fQuGxd3W9f+IvF+cPtO2bqSxZ2YzaqpOUjzTxciyi9XdWnN5FRWTU+77msnzJu2j6tdBL7NC2UsaIVcpwr/Y/zrD4c0ZTJrAAMMMMAAAwwwwG8DpsoQmYJjLp/YrIi5URG2MsHNZcesHFQ16TkaRdl7IxdKKk0opgTHLwwR9mNFd0MvWNV2RiB40Y4rXTdWZAG2izZ3cwOX4sDZ3dLLNpgriaP0khBrgaP0knMihcjEI3rv0WmZqeVt71HP3iSyYicPJvJQqtzpoYnbk8ISD8AAAwwwwAADDDDAAAMMMMAAAwwwwAADDDDAAAMMMMAA/0r7BwBz/Lni6z6GAAAAAElFTkSuQmCC"
    };
}

/// The inserted category, shaped like the client's first native category: no heading, one
/// action with a title, a summary, an icon and a button label. Its only command is the
/// `flux.ui.toggleSettings` custom action.
macro_rules! entry_json {
    ($title:literal, $summary:literal, $action:literal) => {
        concat!(
            r#"{"settingCategoryCollectionRenderer":{"categoryId":"SETTING_CAT_VIREOFLUX_TV","focused":false,"items":[{"settingActionRenderer":{"title":{"runs":[{"text":""#,
            $title,
            r#""}]},"summary":{"runs":[{"text":""#,
            $summary,
            r#""}]},"actionLabel":{"runs":[{"text":""#,
            $action,
            r#""}]},"itemId":"VIREOFLUX_TV_SETTINGS","thumbnail":{"thumbnails":[{"url":"data:image/png;base64,"#,
            icon_png_base64!(),
            r#""}]},"serviceEndpoint":{"signalAction":{"customAction":{"action":"flux.ui.toggleSettings"}}}}}]}}"#
        )
    };
}

/// English entry; the default for every language without its own entry.
pub(crate) const ENTRY_EN: &[u8] = entry_json!(
    "VireoFlux TV settings",
    "Ad blocking, segment skipping, playback, captions and appearance",
    "Open settings"
)
.as_bytes();
/// Spanish entry.
pub(crate) const ENTRY_ES: &[u8] = entry_json!(
    "Ajustes de VireoFlux TV",
    "Bloqueo de anuncios, salto de segmentos, reproducción, subtítulos y apariencia",
    "Abrir ajustes"
)
.as_bytes();
/// Longest entry, for buffer sizing.
pub(crate) const MAX_ENTRY_LEN: usize = if ENTRY_EN.len() > ENTRY_ES.len() {
    ENTRY_EN.len()
} else {
    ENTRY_ES.len()
};

/// The entry for a BCP 47 or POSIX locale such as `es-US` or `es_ES`; English otherwise. The
/// VireoFlux TV panel resolves its own language from the same system locale.
pub(crate) fn entry(locale: &str) -> &'static [u8] {
    let language = locale.trim().as_bytes();
    if language.len() >= 2
        && language[..2].eq_ignore_ascii_case(b"es")
        && matches!(language.get(2), None | Some(b'-' | b'_'))
    {
        ENTRY_ES
    } else {
        ENTRY_EN
    }
}

/// Reports whether `url` is the settings endpoint that receives the category.
pub(crate) fn applies(url: &str) -> bool {
    let Some(rest) = url.strip_prefix(SETTINGS_URL_PREFIX) else {
        return false;
    };
    rest.is_empty() || rest.starts_with('?') || rest.starts_with('#')
}

/// Byte offset just after the `[` of the top-level `items` array, and whether that array
/// already has elements. `None` when the body must stay unchanged.
pub(crate) fn insertion_point(url: &str, body: &[u8]) -> Option<(usize, bool)> {
    if !applies(url) || body.len() > MAX_RESPONSE_BYTES || contains(body, CATEGORY_ID) {
        return None;
    }
    let mut scanner = Scanner {
        bytes: body,
        pos: 0,
        found: None,
    };
    scanner.skip_ws();
    scanner.object(0, Want::Items)?;
    scanner.skip_ws();
    if scanner.pos != body.len() {
        return None;
    }
    scanner.found
}

/// Length of the body with `entry` inserted at `point`.
pub(crate) fn output_len(body_len: usize, entry: &[u8], non_empty: bool) -> usize {
    body_len + entry.len() + usize::from(non_empty)
}

/// Writes `body` with `entry` inserted at `point` into `out`, which holds exactly
/// [`output_len`] bytes.
pub(crate) fn write(body: &[u8], entry: &[u8], point: usize, non_empty: bool, out: &mut [u8]) {
    let (head, tail) = body.split_at(point);
    let mut at = 0;
    for part in [head, entry, if non_empty { b"," } else { b"" }, tail] {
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
    /// The top-level `items` member.
    Items,
    /// The value of `items`: the array that receives the category.
    Array,
    Nothing,
}

impl Want {
    fn key(self) -> &'static [u8] {
        match self {
            Want::Items => b"items",
            Want::Array | Want::Nothing => b"",
        }
    }

    fn next(self) -> Want {
        match self {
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

    const URL: &str = "https://www.youtube.com/youtubei/v1/account/get_setting?prettyPrint=false";

    fn insert(url: &str, body: &str) -> Option<String> {
        let (point, non_empty) = insertion_point(url, body.as_bytes())?;
        let mut out = vec![0; output_len(body.len(), ENTRY_EN, non_empty)];
        write(body.as_bytes(), ENTRY_EN, point, non_empty, &mut out);
        Some(String::from_utf8(out).unwrap())
    }

    fn english() -> &'static str {
        std::str::from_utf8(ENTRY_EN).unwrap()
    }

    #[test]
    fn inserts_the_category_first_in_the_top_level_items() {
        let body = r#"{"responseContext":{"items":[0]},"items":[{"settingCategoryCollectionRenderer":{"categoryId":"SETTING_CAT_TVHTML5_DEVICE","items":[1]}}],"title":{}}"#;
        let out = insert(URL, body).unwrap();
        let expected = body.replace(
            r#"},"items":[{"settingCategoryCollectionRenderer""#,
            &format!(
                r#"}},"items":[{},{{"settingCategoryCollectionRenderer""#,
                english()
            ),
        );
        assert_eq!(out, expected);
        // Nested `items` arrays are untouched.
        assert!(out.starts_with(r#"{"responseContext":{"items":[0]}"#));
    }

    #[test]
    fn inserts_into_empty_items_without_a_separator() {
        let body = r#"{"items":[ ]}"#;
        assert_eq!(
            insert(URL, body).unwrap(),
            format!(r#"{{"items":[{} ]}}"#, english())
        );
    }

    #[test]
    fn keeps_every_other_byte_including_whitespace_and_escapes() {
        let body = "{ \"a\" : \"x\\\"]}\" ,\n \"items\" : [ 1 , 2 ] }";
        let out = insert(URL, body).unwrap();
        assert_eq!(out.replacen(&format!("{},", english()), "", 1), body);
    }

    #[test]
    fn leaves_other_endpoints_and_unexpected_bodies_unchanged() {
        let body = r#"{"items":[]}"#;
        for url in [
            "https://www.youtube.com/youtubei/v1/browse",
            "https://www.youtube.com/youtubei/v1/account/get_settings",
            "https://www.youtube.com/youtubei/v1/account/set_setting",
            "http://www.youtube.com/youtubei/v1/account/get_setting",
            "https://example.com/youtubei/v1/account/get_setting",
        ] {
            assert_eq!(insert(url, body), None, "{url}");
        }
        assert!(
            insert(
                "https://www.youtube.com/youtubei/v1/account/get_setting",
                body
            )
            .is_some()
        );
        for bad in [
            r#"{"items":[}"#,
            r#"{"items":[]} x"#,
            r#"{"other":[]}"#,
            r#"{"items":{}}"#,
            r#"[]"#,
            "",
        ] {
            assert_eq!(insert(URL, bad), None, "{bad}");
        }
    }

    #[test]
    fn never_inserts_twice_or_into_ambiguous_documents() {
        let body = r#"{"items":[]}"#;
        let once = insert(URL, body).unwrap();
        assert_eq!(insert(URL, &once), None);
        assert_eq!(insert(URL, r#"{"items":[],"items":[]}"#), None);
    }

    #[test]
    fn picks_the_entry_language_from_the_system_locale() {
        for locale in ["es", "es-US", "es_ES", "ES-mx", " es-419 "] {
            assert_eq!(entry(locale), ENTRY_ES, "{locale}");
        }
        for locale in ["", "en-US", "e", "est", "fr-FR", "pt_BR"] {
            assert_eq!(entry(locale), ENTRY_EN, "{locale}");
        }
        assert_eq!(MAX_ENTRY_LEN, ENTRY_EN.len().max(ENTRY_ES.len()));
    }

    #[test]
    fn every_entry_is_one_json_object_with_the_settings_action() {
        for entry in [ENTRY_EN, ENTRY_ES] {
            let mut scanner = Scanner {
                bytes: entry,
                pos: 0,
                found: None,
            };
            assert_eq!(scanner.value(0, Want::Nothing), Some(()));
            assert_eq!(scanner.pos, entry.len());
            assert_eq!(entry.iter().filter(|&&b| b == b'"').count() % 2, 0);
            for part in [
                &b"\"categoryId\":\"SETTING_CAT_VIREOFLUX_TV\""[..],
                b"\"itemId\":\"VIREOFLUX_TV_SETTINGS\"",
                b"\"url\":\"data:image/png;base64,iVBORw0KGgo",
                b"{\"signalAction\":{\"customAction\":{\"action\":\"flux.ui.toggleSettings\"}}}",
            ] {
                assert!(contains(entry, part));
            }
            // No heading: the action sits at the top of the list like the first native category.
            assert!(!entry.starts_with(b"{\"settingCategoryCollectionRenderer\":{\"title\""));
        }
    }

    #[test]
    fn fails_open_beyond_the_depth_limit() {
        let deep = format!(
            r#"{{"items":[],"x":{}{}}}"#,
            "[".repeat(MAX_DEPTH + 1),
            "]".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(insert(URL, &deep), None);
    }
}
