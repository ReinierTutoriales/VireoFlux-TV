//! Signed FluxShield rule channel: manifest format and Ed25519 verification.
//!
//! A release publishes the rule text, a manifest and a detached Ed25519 signature over the exact
//! manifest bytes. The manifest is canonical ASCII with four LF-terminated lines, plus a fifth
//! when the rule text needs a newer rule syntax:
//!
//! ```text
//! vireoflux-rules 1
//! generation <decimal, 1..=u64::MAX, no leading zeros>
//! size <decimal byte length of the rule text, 1..=MAX_RULES_BYTES>
//! sha256 <64 lowercase hex digits of the rule text digest>
//! grammar <decimal, 2..=RULES_GRAMMAR; omitted for grammar 1>
//! ```
//!
//! A manifest whose grammar is newer than this engine reads is rejected before the rule text is
//! downloaded, so an older engine keeps its active rules. Engines older than the `grammar` line
//! reject such a manifest as non-canonical, which has the same effect.
//!
//! Only keys listed in `keys/rules-signing.pub` are trusted. Without a key the channel is
//! unavailable and every manifest is rejected.

use ed25519_dalek::{Signature, VerifyingKey};

const HEADER: &str = "vireoflux-rules 1";
/// Highest rule syntax this engine reads. Grammar 2 adds list-valued options and the `=@`
/// prune test (ADR 0005). Raise it with every syntax extension, together with
/// `requiredGrammar` in `tooling/rules-release.mjs`.
pub(crate) const RULES_GRAMMAR: u64 = 3;
pub(crate) const MAX_MANIFEST_BYTES: usize = 256;

/// Trust anchors packaged with the module: one 64-digit hex public key per line, `#` comments.
const PACKAGED_ANCHORS: &str = include_str!("../keys/rules-signing.pub");

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Manifest {
    pub generation: u64,
    pub size: usize,
    pub sha256: [u8; 32],
    pub grammar: u64,
}

pub(crate) fn packaged_anchors() -> Vec<VerifyingKey> {
    parse_anchors(PACKAGED_ANCHORS)
}

/// Parses trust anchors. A malformed or weak key line is skipped, never trusted.
pub(crate) fn parse_anchors(text: &str) -> Vec<VerifyingKey> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| {
            let bytes = decode_hex::<32>(line)?;
            let key = VerifyingKey::from_bytes(&bytes).ok()?;
            (!key.is_weak()).then_some(key)
        })
        .collect()
}

/// Verifies `signature` over the exact `manifest` bytes with any anchor, then parses it.
pub(crate) fn verify(
    manifest: &[u8],
    signature: &[u8; 64],
    anchors: &[VerifyingKey],
    max_rules_bytes: usize,
) -> Option<Manifest> {
    if manifest.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    let signature = Signature::from_bytes(signature);
    if !anchors
        .iter()
        .any(|key| key.verify_strict(manifest, &signature).is_ok())
    {
        return None;
    }
    parse_manifest(manifest, max_rules_bytes)
}

/// The APK authenticates its embedded manifest. Remote manifests always go through verify().
pub(crate) fn initial_generation(digest: &[u8; 32]) -> Option<u64> {
    let bundled = parse_manifest(
        include_bytes!("../lists/default-rules.manifest"),
        super::MAX_RULES_BYTES,
    )?;
    Some(if bundled.sha256 == *digest {
        bundled.generation
    } else {
        1
    })
}

fn parse_manifest(manifest: &[u8], max_rules_bytes: usize) -> Option<Manifest> {
    let text = std::str::from_utf8(manifest).ok()?;
    let body = text.strip_suffix('\n')?;
    let mut lines = body.split('\n');
    if lines.next()? != HEADER {
        return None;
    }
    let generation = parse_decimal(lines.next()?.strip_prefix("generation ")?)?;
    let size = usize::try_from(parse_decimal(lines.next()?.strip_prefix("size ")?)?).ok()?;
    let sha256 = decode_hex::<32>(lines.next()?.strip_prefix("sha256 ")?)?;
    // Grammar 1 is written by omission, so every manifest has exactly one form.
    let grammar = match lines.next() {
        None => 1,
        Some(line) => parse_decimal(line.strip_prefix("grammar ")?)
            .filter(|grammar| (2..=RULES_GRAMMAR).contains(grammar))?,
    };
    if lines.next().is_some() || size > max_rules_bytes {
        return None;
    }
    Some(Manifest {
        generation,
        size,
        sha256,
        grammar,
    })
}

/// Canonical positive decimal: digits only, no sign, no leading zero.
fn parse_decimal(text: &str) -> Option<u64> {
    let canonical =
        !text.is_empty() && !text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit());
    if canonical { text.parse().ok() } else { None }
}

/// Lowercase hexadecimal of exactly `N` bytes.
fn decode_hex<const N: usize>(text: &str) -> Option<[u8; N]> {
    let digits = text.as_bytes();
    if digits.len() != N * 2 {
        return None;
    }
    let nibble = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        _ => None,
    };
    let mut out = [0u8; N];
    for (i, pair) in digits.as_chunks::<2>().0.iter().enumerate() {
        out[i] = (nibble(pair[0])? << 4) | nibble(pair[1])?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use sha2::Digest;

    const FIXTURE_ANCHOR: &str = include_str!("../tests/fixtures/channel/test-signing.pub");
    const FIXTURE_MANIFEST: &[u8] = include_bytes!("../tests/fixtures/channel/rules.manifest");
    const FIXTURE_SIGNATURE: &[u8] = include_bytes!("../tests/fixtures/channel/rules.manifest.sig");
    const FIXTURE_RULES: &[u8] = include_bytes!("../tests/fixtures/channel/rules.txt");
    const LIMIT: usize = 2 * 1024 * 1024;

    fn key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }

    fn manifest(generation: &str, size: &str, sha: &str) -> Vec<u8> {
        format!("{HEADER}\ngeneration {generation}\nsize {size}\nsha256 {sha}\n").into_bytes()
    }

    const SHA: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    #[test]
    fn verifies_the_release_tool_fixture() {
        // Produced by `node tooling/rules-release.mjs sign` with the test-only key whose seed is
        // 0x2a repeated (tests/unit/rules-release.test.ts re-signs it byte for byte).
        let anchors = parse_anchors(FIXTURE_ANCHOR);
        assert_eq!(anchors.len(), 1);
        let signature: [u8; 64] = FIXTURE_SIGNATURE.try_into().unwrap();
        let parsed = verify(FIXTURE_MANIFEST, &signature, &anchors, LIMIT).unwrap();
        assert_eq!(parsed.size, FIXTURE_RULES.len());
        assert_eq!(parsed.generation, 1_733_400_000);
        assert_eq!(
            parsed.sha256.as_slice(),
            sha2::Sha256::digest(FIXTURE_RULES).as_slice()
        );
    }

    #[test]
    fn verifies_the_release_tool_grammar_2_fixture() {
        // Signed by the release tool with the same test-only key; the tool announces grammar 2
        // because the list uses an `=@` prune test.
        let anchors = parse_anchors(FIXTURE_ANCHOR);
        let manifest = include_bytes!("../tests/fixtures/channel/rules-grammar2.manifest");
        let signature: [u8; 64] =
            include_bytes!("../tests/fixtures/channel/rules-grammar2.manifest.sig")
                .as_slice()
                .try_into()
                .unwrap();
        let rules = include_bytes!("../tests/fixtures/channel/rules-grammar2.txt");
        let parsed = verify(manifest, &signature, &anchors, LIMIT).unwrap();
        assert_eq!(parsed.grammar, 2);
        assert_eq!(parsed.size, rules.len());
        assert_eq!(
            parsed.sha256.as_slice(),
            sha2::Sha256::digest(rules).as_slice()
        );
        let required = crate::response::PruneRules::parse(std::str::from_utf8(rules).unwrap())
            .unwrap()
            .required_grammar();
        assert_eq!(required, parsed.grammar);
    }

    #[test]
    fn accepts_only_trusted_signatures_over_exact_bytes() {
        let signer = key(7);
        let anchors = vec![signer.verifying_key()];
        let bytes = manifest("42", "10", SHA);
        let signature = signer.sign(&bytes).to_bytes();
        let parsed = verify(&bytes, &signature, &anchors, LIMIT).unwrap();
        assert_eq!(parsed.generation, 42);
        assert_eq!(parsed.size, 10);
        assert_eq!(parsed.grammar, 1);

        assert!(verify(&bytes, &key(8).sign(&bytes).to_bytes(), &anchors, LIMIT).is_none());
        assert!(verify(&bytes, &signature, &[], LIMIT).is_none());
        let mut altered = bytes.clone();
        altered[20] ^= 1;
        assert!(verify(&altered, &signature, &anchors, LIMIT).is_none());
    }

    #[test]
    fn reads_a_supported_grammar_and_rejects_newer_or_non_canonical_ones() {
        let signer = key(5);
        let anchors = vec![signer.verifying_key()];
        let with = |line: &str| [manifest("4", "10", SHA), line.as_bytes().to_vec()].concat();
        let bytes = with("grammar 2\n");
        let parsed = verify(&bytes, &signer.sign(&bytes).to_bytes(), &anchors, LIMIT).unwrap();
        assert_eq!(parsed.grammar, 2);
        let newer = format!("grammar {}\n", RULES_GRAMMAR + 1);
        for line in [
            newer.as_str(),
            "grammar 1\n",
            "grammar 0\n",
            "grammar 02\n",
            "grammar 2",
            "grammar 2\ngrammar 2\n",
            "grammar  2\n",
        ] {
            let bytes = with(line);
            let signature = signer.sign(&bytes).to_bytes();
            assert!(
                verify(&bytes, &signature, &anchors, LIMIT).is_none(),
                "{line:?}"
            );
        }
    }

    #[test]
    fn rejects_non_canonical_or_out_of_budget_manifests() {
        let signer = key(9);
        let anchors = vec![signer.verifying_key()];
        let upper = SHA.to_uppercase();
        let cases: Vec<Vec<u8>> = vec![
            manifest("0", "10", SHA),
            manifest("042", "10", SHA),
            manifest("+4", "10", SHA),
            manifest("18446744073709551616", "10", SHA),
            manifest("4", "0", SHA),
            manifest("4", "2097153", SHA),
            manifest("4", "10", &upper),
            manifest("4", "10", &SHA[2..]),
            manifest("4", "10", SHA)[..60].to_vec(),
            [manifest("4", "10", SHA), b"extra 1\n".to_vec()].concat(),
            manifest("4", "10", SHA).replace_header(),
            vec![b'a'; MAX_MANIFEST_BYTES + 1],
        ];
        for bytes in cases {
            let signature = signer.sign(&bytes).to_bytes();
            assert!(
                verify(&bytes, &signature, &anchors, LIMIT).is_none(),
                "{bytes:?}"
            );
        }
    }

    #[test]
    fn skips_malformed_and_weak_anchor_lines() {
        let valid = hex(&key(3).verifying_key().to_bytes());
        // The identity point is a weak key: it would accept forged signatures.
        let mut identity = [0u8; 32];
        identity[0] = 1;
        let text = format!(
            "# comment\n\n{valid}\n{}\nnot-hex\n{}\n",
            hex(&identity),
            valid.to_uppercase()
        );
        assert_eq!(parse_anchors(&text).len(), 1);
        assert!(parse_anchors("").is_empty());
    }

    trait ReplaceHeader {
        fn replace_header(self) -> Vec<u8>;
    }

    impl ReplaceHeader for Vec<u8> {
        fn replace_header(self) -> Vec<u8> {
            String::from_utf8(self)
                .unwrap()
                .replace(HEADER, "vireoflux-rules 2")
                .into_bytes()
        }
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }
}
