//! FluxShield wait cap for streaming responses.
//!
//! The TV player streams video through `*.googlevideo.com/videoplayback` requests marked
//! `sabr=1`. Their responses use a framed binary format: a sequence of parts, each one a part
//! type, a payload length and the payload. One part, the next-request policy (type 35), tells the
//! player how long to wait before its next request (`backoff_time_ms`, protobuf field 4). When
//! the ads of a playback were removed, the server can answer with a policy that makes the player
//! wait several seconds, with nothing on screen, for an ad that no longer exists.
//!
//! A verified rule snapshot can enable a cap with one line, `!vf-sabr backoff-max <ms>`, which
//! older engines read as a comment. With the cap, every wait above it in a small streaming
//! response is lowered to it, in place and without changing the body length: the value keeps its
//! original encoded width. Media parts are never touched, only small responses are inspected,
//! and any framing the scanner does not fully understand leaves the body unchanged.

/// Largest streaming response that is inspected. Responses carrying media are far larger.
pub(crate) const MAX_STREAM_POLICY_BYTES: usize = 4096;
/// Line that enables the cap inside the rule list.
const RULE_PREFIX: &str = "!vf-sabr ";
/// Highest cap a rule may set, in milliseconds.
const MAX_CAP_MS: u32 = 5000;
/// Part type of the next-request policy.
const NEXT_REQUEST_POLICY_PART: u64 = 35;
/// `backoff_time_ms` in the next-request policy message.
const BACKOFF_FIELD: u64 = 4;
/// Most parts scanned in one response.
const MAX_PARTS: usize = 256;

/// Reads the optional `!vf-sabr backoff-max <ms>` line of a verified rule list. Returns
/// `Some(None)` without such a line, `Some(Some(ms))` with one valid line, and `None` when the
/// line is malformed or repeated, so a broken release is rejected as a whole.
pub(crate) fn parse_cap(list: &str) -> Option<Option<u32>> {
    let mut cap = None;
    for line in list.lines() {
        let Some(rest) = line.trim().strip_prefix(RULE_PREFIX) else {
            continue;
        };
        let mut words = rest.split_whitespace();
        let value = match (words.next(), words.next(), words.next()) {
            (Some("backoff-max"), Some(ms), None) => ms.parse::<u32>().ok()?,
            _ => return None,
        };
        if value > MAX_CAP_MS || cap.is_some() {
            return None;
        }
        cap = Some(value);
    }
    Some(cap)
}

/// Whether `url` is a streaming request whose response may carry a next-request policy:
/// `https://<host>.googlevideo.com/videoplayback?...sabr=1...`.
pub(crate) fn is_stream_url(url: &str) -> bool {
    playback_query(url).is_some_and(|query| query.split('&').any(|pair| pair == "sabr=1"))
}

/// Shared endpoint boundary for the wait cap and manual codec selection.
pub(crate) fn playback_query(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let (authority, path_and_query) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let host_ok = authority
        .strip_suffix(".googlevideo.com")
        .is_some_and(|sub| {
            !sub.is_empty()
                && sub
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        });
    if !host_ok
        || authority
            .split('.')
            .any(|label| label.is_empty() || label.starts_with('-') || label.ends_with('-'))
    {
        return None;
    }
    let query = path_and_query
        .split('#')
        .next()?
        .strip_prefix("/videoplayback?")?;
    (!query.is_empty()
        && !query
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control()))
    .then_some(query)
}

/// Lowers every next-request wait above `cap_ms` to `cap_ms`, in place. Returns true when at
/// least one value changed; otherwise, including on any framing it cannot read, `body` is left
/// exactly as it was.
pub(crate) fn cap_backoff(body: &mut [u8], cap_ms: u32) -> bool {
    if body.is_empty() || body.len() > MAX_STREAM_POLICY_BYTES {
        return false;
    }
    let Some(edits) = plan(body, cap_ms) else {
        return false;
    };
    if edits.is_empty() {
        return false;
    }
    for (start, width) in edits {
        write_padded_varint(&mut body[start..start + width], u64::from(cap_ms));
    }
    true
}

/// Positions and widths of the `backoff_time_ms` values to rewrite, or `None` when the body is
/// not a complete, well-formed sequence of parts.
fn plan(body: &[u8], cap_ms: u32) -> Option<Vec<(usize, usize)>> {
    let mut edits = Vec::new();
    let mut pos = 0;
    let mut parts = 0;
    while pos < body.len() {
        parts += 1;
        if parts > MAX_PARTS {
            return None;
        }
        let (part_type, next) = read_part_varint(body, pos)?;
        let (size, next) = read_part_varint(body, next)?;
        let end = next.checked_add(usize::try_from(size).ok()?)?;
        if end > body.len() {
            return None;
        }
        if part_type == NEXT_REQUEST_POLICY_PART {
            policy_edits(&body[next..end], next, cap_ms, &mut edits)?;
        }
        pos = end;
    }
    Some(edits)
}

/// Part header integer: the leading one bits of the first byte give the count of following
/// bytes (0 to 4), and the following bytes are little endian. With four following bytes the
/// first byte carries no value bits.
fn read_part_varint(body: &[u8], pos: usize) -> Option<(u64, usize)> {
    let first = *body.get(pos)?;
    let extra = first.leading_ones().min(4) as usize;
    let bytes = body.get(pos + 1..pos + 1 + extra)?;
    let value = match extra {
        0 => u64::from(first),
        4 => u64::from(u32::from_le_bytes(bytes.try_into().ok()?)),
        _ => {
            let low_bits = 7 - extra as u32;
            let mut value = u64::from(first & ((1u8 << low_bits) - 1));
            for (index, byte) in bytes.iter().enumerate() {
                value |= u64::from(*byte) << (low_bits + 8 * index as u32);
            }
            value
        }
    };
    Some((value, pos + 1 + extra))
}

/// Walks one next-request policy message and records each `backoff_time_ms` above the cap.
fn policy_edits(
    message: &[u8],
    offset: usize,
    cap_ms: u32,
    edits: &mut Vec<(usize, usize)>,
) -> Option<()> {
    let mut pos = 0;
    while pos < message.len() {
        let (key, value_start) = read_varint(message, pos)?;
        let field = key >> 3;
        pos = match key & 7 {
            0 => {
                let (value, end) = read_varint(message, value_start)?;
                // A negative int32 is encoded as ten bytes and never exceeds the cap.
                if field == BACKOFF_FIELD
                    && value > u64::from(cap_ms)
                    && value <= u64::from(i32::MAX as u32)
                {
                    edits.push((offset + value_start, end - value_start));
                }
                end
            }
            1 => value_start.checked_add(8)?,
            2 => {
                let (len, start) = read_varint(message, value_start)?;
                start.checked_add(usize::try_from(len).ok()?)?
            }
            5 => value_start.checked_add(4)?,
            _ => return None,
        };
        if pos > message.len() {
            return None;
        }
    }
    Some(())
}

/// Protobuf base-128 varint of at most ten bytes.
fn read_varint(bytes: &[u8], mut pos: usize) -> Option<(u64, usize)> {
    let mut value = 0u64;
    for shift in (0..70).step_by(7) {
        let byte = *bytes.get(pos)?;
        pos += 1;
        value |= u64::from(byte & 0x7f).checked_shl(shift)?;
        if byte & 0x80 == 0 {
            return Some((value, pos));
        }
    }
    None
}

/// Writes `value` as a varint that fills `out` exactly, padding with continuation bytes. The
/// caller guarantees that `value` fits: it is below the value `out` held before.
fn write_padded_varint(out: &mut [u8], mut value: u64) {
    let last = out.len() - 1;
    for (index, byte) in out.iter_mut().enumerate() {
        let bits = (value & 0x7f) as u8;
        value >>= 7;
        *byte = if index == last { bits } else { bits | 0x80 };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(mut value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        loop {
            let byte = (value & 0x7f) as u8;
            value >>= 7;
            if value == 0 {
                out.push(byte);
                return out;
            }
            out.push(byte | 0x80);
        }
    }

    fn part(kind: u8, payload: &[u8]) -> Vec<u8> {
        assert!(kind < 128 && payload.len() < 128);
        let mut out = vec![kind, payload.len() as u8];
        out.extend_from_slice(payload);
        out
    }

    /// Next-request policy with readahead, backoff, a cookie and a video id.
    fn policy(backoff: u64) -> Vec<u8> {
        let mut out = vec![0x08];
        out.extend(varint(15000));
        out.push(0x20);
        out.extend(varint(backoff));
        out.extend([0x3a, 3, 1, 2, 3]);
        out.extend([0x42, 2, b'a', b'b']);
        out.extend([0x48, 1]); // sendInitialSabrRequest (field 9)
        out
    }

    fn decode_backoff(message: &[u8]) -> Option<u64> {
        let mut found = None;
        let mut pos = 0;
        while pos < message.len() {
            let (key, start) = read_varint(message, pos).unwrap();
            pos = match key & 7 {
                0 => {
                    let (value, end) = read_varint(message, start).unwrap();
                    if key >> 3 == BACKOFF_FIELD {
                        found = Some(value);
                    }
                    end
                }
                2 => {
                    let (len, s) = read_varint(message, start).unwrap();
                    s + len as usize
                }
                _ => unreachable!(),
            };
        }
        found
    }

    #[test]
    fn caps_the_wait_in_place_and_keeps_every_other_byte() {
        let media = part(21, &[9; 40]);
        let mut body = part(20, &[1, 2, 3]);
        body.extend(part(35, &policy(12_000)));
        body.extend(&media);
        let original = body.clone();
        assert!(cap_backoff(&mut body, 100));
        assert_eq!(body.len(), original.len());
        let policy_start = 5 + 2;
        let policy_len = policy(12_000).len();
        assert_eq!(
            decode_backoff(&body[policy_start..policy_start + policy_len]),
            Some(100)
        );
        // Both 12000 and the padded replacement occupy two bytes after the field key.
        let backoff_start = policy_start + 4;
        assert_eq!(body[..backoff_start], original[..backoff_start]);
        assert_eq!(body[backoff_start + 2..], original[backoff_start + 2..]);
        assert_eq!(body[body.len() - media.len()..], media[..]);
        let changed = body.iter().zip(&original).filter(|(a, b)| a != b).count();
        assert!(changed <= 3, "only the backoff bytes change");
    }

    #[test]
    fn leaves_short_waits_and_unrelated_parts_alone() {
        let mut body = part(35, &policy(80));
        let original = body.clone();
        assert!(!cap_backoff(&mut body, 100));
        assert_eq!(body, original);
        // The same field number in another part type is not a wait.
        let mut other = part(57, &policy(12_000));
        let original = other.clone();
        assert!(!cap_backoff(&mut other, 100));
        assert_eq!(other, original);
    }

    #[test]
    fn rejects_truncated_or_unknown_framing_without_writing() {
        let mut full = part(35, &policy(12_000));
        for cut in 1..full.len() {
            let mut truncated = full[..cut].to_vec();
            let original = truncated.clone();
            assert!(!cap_backoff(&mut truncated, 100), "cut at {cut}");
            assert_eq!(truncated, original);
        }
        // Wire type 3 (group) is not expected in the policy.
        let mut group = part(35, &[0x23, 0x24]);
        let original = group.clone();
        assert!(!cap_backoff(&mut group, 100));
        assert_eq!(group, original);
        assert!(cap_backoff(&mut full, 100));
        let mut oversized = vec![0u8; MAX_STREAM_POLICY_BYTES + 1];
        assert!(!cap_backoff(&mut oversized, 100));
    }

    #[test]
    fn reads_every_part_header_width() {
        for (bytes, value) in [
            (vec![0x23], 35u64),
            (vec![0x80 | 0x05, 0x02], 5 | (2 << 6)),
            (vec![0xc0 | 0x03, 0x01, 0x02], 3 | (1 << 5) | (2 << 13)),
            (
                vec![0xe0 | 0x01, 1, 2, 3],
                1 | (1 << 4) | (2 << 12) | (3 << 20),
            ),
            (
                vec![0xf0, 1, 2, 3, 4],
                u64::from(u32::from_le_bytes([1, 2, 3, 4])),
            ),
        ] {
            assert_eq!(read_part_varint(&bytes, 0), Some((value, bytes.len())));
        }
        assert_eq!(read_part_varint(&[0xc0, 1], 0), None);
        // A wide part header still frames the policy.
        let payload = policy(9_000);
        let mut body = vec![0x80 | 35, 0, payload.len() as u8];
        body.extend(&payload);
        assert!(cap_backoff(&mut body, 100));
        assert_eq!(decode_backoff(&body[3..]), Some(100));
    }

    #[test]
    fn parses_the_cap_rule() {
        assert_eq!(parse_cap("! comment\n||ads.example^"), Some(None));
        assert_eq!(parse_cap("!vf-sabr backoff-max 100"), Some(Some(100)));
        assert_eq!(parse_cap("  !vf-sabr backoff-max 0  "), Some(Some(0)));
        for bad in [
            "!vf-sabr backoff-max",
            "!vf-sabr backoff-max -1",
            "!vf-sabr backoff-max 5001",
            "!vf-sabr backoff-max 100 extra",
            "!vf-sabr other 100",
            "!vf-sabr backoff-max 100\n!vf-sabr backoff-max 50",
        ] {
            assert_eq!(parse_cap(bad), None, "{bad}");
        }
    }

    #[test]
    fn matches_only_streaming_requests() {
        for url in [
            "https://rr3---sn-abc.googlevideo.com/videoplayback?sabr=1&rn=2",
            "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1&sabr=1",
        ] {
            assert!(is_stream_url(url), "{url}");
        }
        for url in [
            "http://rr3---sn-abc.googlevideo.com/videoplayback?sabr=1",
            "https://rr3---sn-abc.googlevideo.com/videoplayback?sabr=10",
            "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1",
            "https://rr3---sn-abc.googlevideo.com/initplayback?sabr=1",
            "https://googlevideo.com/videoplayback?sabr=1",
            "https://evil.com/x.googlevideo.com/videoplayback?sabr=1",
            "https://a.googlevideo.com.evil.com/videoplayback?sabr=1",
            "https://user@a.googlevideo.com/videoplayback?sabr=1",
            "https://a.googlevideo.com:8443/videoplayback?sabr=1",
            "https://www.youtube.com/youtubei/v1/player",
        ] {
            assert!(!is_stream_url(url), "{url}");
        }
    }
}
