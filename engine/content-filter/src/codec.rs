//! Per-title preferences. Require a Starboard-approved replacement at the
//! same SDR mode for video or on the same audio track for channel selection.

use crate::{response::Removals, stream_policy};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::ffi::{CString, c_char};
use std::panic::catch_unwind;

const MAX_PLAYER_BYTES: usize = 512 * 1024;
// A clear title with many dubbed audio tracks can exceed 128 formats. Only DRM,
// not list size, leaves a title to the player; the body bound limits memory.
const MAX_FORMATS: usize = 512;
// Audio itags the TV player can select (its itag table, player e03ac44d). It drops
// others before it asks the decoder: a title left with only 249 or 139 never starts.
const PLAYER_AUDIO: [u32; 8] = [140, 141, 250, 251, 328, 380, 600, 774];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Player<'a> {
    #[serde(borrow)]
    streaming_data: Streams<'a>,
    playability_status: Status<'a>,
    video_details: Details,
}

#[derive(Deserialize)]
struct Status<'a> {
    status: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Details {
    is_live_content: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Streams<'a> {
    #[serde(borrow)]
    adaptive_formats: &'a RawValue,
    formats: Option<Vec<Progressive>>,
    server_abr_streaming_url: Option<String>,
    drm_params: Option<&'a RawValue>,
    license_infos: Option<&'a RawValue>,
    hls_manifest_url: Option<&'a RawValue>,
    dash_manifest_url: Option<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Progressive {
    drm_families: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Format<'a> {
    itag: u32,
    url: Option<String>,
    mime_type: String,
    #[serde(default)]
    is_drc: bool,
    #[serde(default)]
    is_vb: bool,
    #[serde(default)]
    is_descriptive: bool,
    xtags: Option<String>,
    audio_channels: Option<u8>,
    audio_sample_rate: Option<&'a str>,
    audio_track: Option<&'a RawValue>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
    bitrate: Option<u32>,
    quality_label: Option<&'a str>,
    projection_type: Option<&'a str>,
    drm_families: Option<&'a RawValue>,
    signature_cipher: Option<&'a RawValue>,
    cipher: Option<&'a RawValue>,
    #[serde(borrow)]
    color_info: Option<Color<'a>>,
}

#[derive(Deserialize)]
struct Color<'a> {
    #[serde(rename = "transferCharacteristics")]
    transfer: Option<&'a str>,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Codec {
    Avc,
    Vp9,
    Av1,
}

#[derive(Clone, Copy)]
struct Audio<'a> {
    role: (bool, bool, bool, Option<&'a str>),
    track: &'a str,
    channels: u8,
    codec: u8,
    rate: &'a str,
    bitrate: u32,
}

impl Audio<'_> {
    // Never compare bitrate across languages, codecs or sample rates.
    fn replaces(self, other: Self, preference: u8) -> bool {
        if self.track != other.track || self.role != other.role {
            return false;
        }
        if self.channels != other.channels {
            return self.channels == preference & 7;
        }
        if self.codec != other.codec {
            return self.codec == preference & 0x38;
        }
        self.rate == other.rate
            && match preference & 0xc0 {
                64 => self.bitrate > other.bitrate,
                128 => self.bitrate < other.bitrate,
                _ => false,
            }
    }
}

impl Format<'_> {
    fn codec(&self) -> Option<Codec> {
        let (container, code) = self
            .mime_type
            .strip_suffix('"')?
            .split_once("; codecs=\"")?;
        match (container, code.as_bytes()) {
            ("video/mp4", [b'a', b'v', b'c', b'1', b'.', profile @ ..])
                if profile.len() == 6 && profile.iter().all(u8::is_ascii_hexdigit) =>
            {
                Some(Codec::Avc)
            }
            ("video/webm", b"vp9") => Some(Codec::Vp9),
            ("video/webm", _)
                if code
                    .strip_prefix("vp09.00.")
                    .and_then(|s| s.strip_suffix(".08"))
                    .is_some_and(|level| {
                        matches!(
                            level,
                            "10" | "11"
                                | "20"
                                | "21"
                                | "30"
                                | "31"
                                | "40"
                                | "41"
                                | "50"
                                | "51"
                                | "52"
                                | "60"
                                | "61"
                                | "62"
                        )
                    }) =>
            {
                Some(Codec::Vp9)
            }
            ("video/mp4", _)
                if code
                    .strip_prefix("av01.0.")
                    .and_then(|s| s.strip_suffix(".08"))
                    .is_some_and(|level| {
                        matches!(
                            level.as_bytes(),
                            [b'0'..=b'1', b'0'..=b'9', b'M' | b'H']
                                | [b'2', b'0'..=b'3', b'M' | b'H']
                        )
                    }) =>
            {
                Some(Codec::Av1)
            }
            _ => None,
        }
    }

    // Match only understood clear audio profiles. No channel synthesis.
    fn audio(&self) -> Option<Audio<'_>> {
        if self.itag == 0 || !(1..=i32::MAX as u32).contains(&self.bitrate?) {
            return None;
        }
        let channels = self.audio_channels?;
        let rate = self.audio_sample_rate?;
        let codec = match (channels, self.mime_type.as_str(), rate) {
            (2, r#"audio/webm; codecs="opus""#, "48000") => 8,
            (2, r#"audio/mp4; codecs="mp4a.40.2""#, "44100" | "48000") => 16,
            (6, r#"audio/mp4; codecs="ac-3""#, "48000") => 24,
            (6, r#"audio/mp4; codecs="ec-3""#, "48000") => 32,
            _ => return None,
        };
        // Identical descriptors also preserve language, dubbing and accessibility roles.
        // Missing descriptors denote the default single track only in an untagged set.
        let track = self.audio_track.map_or("", RawValue::get);
        if !track.is_empty() {
            #[derive(Deserialize)]
            struct Track<'a> {
                id: &'a str,
            }
            if track.len() > 2048
                || serde_json::from_str::<Track>(track)
                    .ok()?
                    .id
                    .trim()
                    .is_empty()
            {
                return None;
            }
        }
        Some(Audio {
            role: (
                self.is_drc,
                self.is_vb,
                self.is_descriptive,
                self.xtags.as_deref(),
            ),
            channels,
            track,
            rate,
            codec,
            bitrate: self.bitrate?,
        })
    }

    // A decodable HDR format: the probe names its transfer, so the platform checks the display.
    fn hdr_probe(&self) -> Option<(String, (u32, u32, u32))> {
        let eotf = match self.color_info.as_ref()?.transfer? {
            "COLOR_TRANSFER_CHARACTERISTICS_SMPTEST2084" => "smpte2084",
            "COLOR_TRANSFER_CHARACTERISTICS_ARIB_STD_B67" => "arib-std-b67",
            _ => return None,
        };
        if self.itag == 0
            || self.projection_type != Some("RECTANGULAR")
            || !self.mime_type.starts_with("video/")
            || !(1..=i32::MAX as u32).contains(&self.bitrate?)
        {
            return None;
        }
        match (self.width?, self.height?, self.fps?) {
            (width @ 1..=8192, height @ 1..=8192, fps @ 1..=120) => Some((
                format!(
                    "{}; width={width}; height={height}; framerate={fps}; bitrate={}; eotf={eotf}",
                    self.mime_type, self.bitrate?
                ),
                (width, height, fps),
            )),
            _ => None,
        }
    }

    fn mode(&self) -> Option<(u32, u32, u32)> {
        if self.itag == 0
            || self.projection_type != Some("RECTANGULAR")
            || self.quality_label?.contains("HDR")
            || self
                .color_info
                .as_ref()
                .is_some_and(|c| c.transfer != Some("COLOR_TRANSFER_CHARACTERISTICS_BT709"))
            || !(1..=i32::MAX as u32).contains(&self.bitrate?)
        {
            return None;
        }
        match (self.width?, self.height?, self.fps?) {
            mode @ (1..=8192, 1..=8192, 1..=120) => Some(mode),
            _ => None,
        }
    }
}

fn plan(
    body: &[u8],
    preferred: Option<Codec>,
    hdr: bool,
    audio_pref: u8,
    supported: impl Fn(&str) -> bool,
) -> Option<Removals> {
    let player: Player = serde_json::from_slice(body).ok()?;
    let data = player.streaming_data;
    if player.playability_status.status != "OK"
        || player.video_details.is_live_content
        || data.drm_params.is_some()
        || data.license_infos.is_some()
        || data
            .formats
            .iter()
            .flatten()
            .any(|f| f.drm_families.is_some())
        || data.hls_manifest_url.is_some()
        || data.dash_manifest_url.is_some()
    {
        return None;
    }
    let array = data.adaptive_formats.get();
    if array.len() > MAX_PLAYER_BYTES {
        return None;
    }
    // Every valid format includes an itag. Bound even a malformed array of tiny values.
    if array.bytes().filter(|b| *b == b',').count() > MAX_FORMATS * 64 {
        return None;
    }
    let raw: Vec<&RawValue> = serde_json::from_str(array).ok()?;
    if !(2..=MAX_FORMATS).contains(&raw.len()) {
        return None;
    }
    let mut formats = Vec::with_capacity(raw.len());
    for item in &raw {
        let format: Format = serde_json::from_str(item.get()).ok()?;
        if format.drm_families.is_some()
            || format.signature_cipher.is_some()
            || format.cipher.is_some()
        {
            return None;
        }
        formats.push(format);
    }

    let sabr = data
        .server_abr_streaming_url
        .as_deref()
        .is_some_and(stream_policy::is_stream_url);
    let mut modes = Vec::new();
    let mut hdr_modes = Vec::new();
    let mut tracks = Vec::new();
    let tagged = audio_pref != 0 && formats.iter().any(|f| f.audio_track.is_some());
    for f in &formats {
        if !sabr
            && f.url
                .as_deref()
                .and_then(stream_policy::playback_query)
                .is_none()
        {
            continue;
        }
        if audio_pref != 0
            && let Some(audio) = f.audio()
        {
            if PLAYER_AUDIO.contains(&f.itag)
                && (!tagged || !audio.track.is_empty())
                && supported(&format!(
                    "{}; channels={}; bitrate={}",
                    f.mime_type, audio.channels, audio.bitrate
                ))
            {
                tracks.push(audio);
            }
            continue;
        }
        if hdr && let Some((mime, key)) = f.hdr_probe() {
            if !hdr_modes.contains(&key) && supported(&mime) {
                hdr_modes.push(key);
            }
            continue;
        }
        if preferred.is_none() || f.codec() != preferred {
            continue;
        }
        let Some(mode @ (width, height, fps)) = f.mode() else {
            continue;
        };
        if !modes.contains(&mode)
            && supported(&format!(
                "{}; width={width}; height={height}; framerate={fps}; bitrate={}",
                f.mime_type, f.bitrate?
            ))
        {
            modes.push(mode);
        }
    }
    if modes.is_empty() && tracks.is_empty() && hdr_modes.is_empty() {
        return None;
    }

    // RawValue borrows directly from body. Delete runs with one adjacent comma.
    let offset = |i: usize| (raw[i].get().as_ptr() as usize).checked_sub(body.as_ptr() as usize);
    let end = |i: usize| offset(i)?.checked_add(raw[i].get().len());
    let mut ranges = Vec::new();
    let mut start = None;
    for (i, f) in formats.iter().enumerate() {
        let earlier = matches!(f.codec(), Some(Codec::Av1))
            || preferred == Some(Codec::Avc) && f.codec() == Some(Codec::Vp9);
        let replace_audio = !tracks.is_empty()
            && f.audio().is_some_and(|current| {
                tracks
                    .iter()
                    .any(|candidate| candidate.replaces(current, audio_pref))
            });
        let sdr_replaced = f.mode().is_some_and(|mode| hdr_modes.contains(&mode));
        if replace_audio
            || sdr_replaced
            || earlier && f.mode().is_some_and(|mode| modes.contains(&mode))
        {
            start.get_or_insert(i);
        } else if let Some(first) = start.take() {
            ranges.push((offset(first)?, offset(i)?));
        }
    }
    if let Some(first) = start {
        ranges.push((end(first.checked_sub(1)?)?, end(raw.len() - 1)?));
    }
    (!ranges.is_empty()).then(|| Removals::new(ranges))
}

/// # Safety
/// The caller owns length writable bytes for the call. The synchronous probe
/// must neither retain its string nor access the response.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vireoflux_prefer_formats(
    body: *mut u8,
    length: usize,
    preference: u8,
    audio_pref: u8,
    probe: Option<extern "C" fn(*const c_char) -> bool>,
) -> usize {
    if body.is_null() || length == 0 || length > MAX_PLAYER_BYTES {
        return length;
    }
    // Bits 0-3: codec; bit 4: drop SDR where a decodable HDR format has the same size.
    let hdr = preference & 0x10 != 0;
    let preferred = match preference & !0x10 {
        0 => None,
        1 => Some(Codec::Vp9),
        2 => Some(Codec::Avc),
        _ => return length,
    };
    if !matches!(audio_pref & 7, 0 | 2 | 6)
        || audio_pref & 0x38 > 32
        || audio_pref & 0xc0 == 0xc0
        || (audio_pref == 0 && preferred.is_none() && !hdr)
    {
        return length;
    }
    let Some(probe) = probe else { return length };
    // SAFETY: exclusive slice under the caller's contract; planning only borrows it.
    let buf = unsafe { std::slice::from_raw_parts_mut(body, length) };
    let Ok(Some(removals)) = catch_unwind(|| {
        plan(buf, preferred, hdr, audio_pref, |mime| {
            CString::new(mime).is_ok_and(|s| probe(s.as_ptr()))
        })
    }) else {
        return length;
    };
    removals.compact(buf).unwrap_or(length)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(body: &[u8], preferred: Codec, supported: impl Fn(&str) -> bool) -> Option<Removals> {
        super::plan(body, Some(preferred), false, 0, supported)
    }

    const VP9: &str = r#"{"itag":248,"mimeType":"video/webm; codecs=\"vp9\"","width":1920,"height":1080,"fps":30,"bitrate":2000000,"projectionType":"RECTANGULAR","qualityLabel":"1080p"}"#;
    const AVC: &str = r#"{"itag":137,"mimeType":"video/mp4; codecs=\"avc1.640028\"","width":1920,"height":1080,"fps":30,"bitrate":4000000,"projectionType":"RECTANGULAR","qualityLabel":"1080p"}"#;
    const AV1: &str = r#"{"itag":399,"mimeType":"video/mp4; codecs=\"av01.0.08M.08\"","width":1920,"height":1080,"fps":30,"bitrate":1200000,"projectionType":"RECTANGULAR","qualityLabel":"1080p"}"#;
    const AUDIO: &str = r#"{"itag":140,"mimeType":"audio/mp4; codecs=\"mp4a.40.2\""}"#;

    fn player(items: &[&str]) -> String {
        let list = items.join(", ");
        format!(
            r#"{{"playabilityStatus":{{"status":"OK"}},"videoDetails":{{"isLiveContent":false}},"streamingData":{{"serverAbrStreamingUrl":"https://rr1.googlevideo.com/videoplayback?id=sample&sabr=1","adaptiveFormats":[{list}],"formats":[{{"itag":18}}]}},"opaque":9007199254740993}}"#
        )
    }

    #[test]
    fn missing_or_unsupported_preference_keeps_unmatched_formats() {
        for (preferred, only) in [(Codec::Avc, VP9), (Codec::Vp9, AV1)] {
            assert!(
                plan(player(&[only, AUDIO]).as_bytes(), preferred, |_| panic!(
                    "missing codec"
                ))
                .is_none()
            );
        }
        let body = player(&[VP9, AVC]);
        let rejected = plan(body.as_bytes(), Codec::Avc, |mime| {
            assert_eq!(
                mime,
                r#"video/mp4; codecs="avc1.640028"; width=1920; height=1080; framerate=30; bitrate=4000000"#
            );
            false
        });
        assert!(rejected.is_none());
        for variant in [
            AVC.replace("30,", "60,"),
            AVC.replace("1080", "720"),
            AVC.replace("1920", "1280"),
            AVC.replace("1080p", "1080p HDR"),
            AVC.replace("4000000", "0"),
        ] {
            assert!(plan(player(&[VP9, &variant]).as_bytes(), Codec::Avc, |_| true).is_none());
        }
    }

    #[test]
    fn manual_choice_preserves_audio_other_resolutions_and_unrelated_bytes() {
        let uhd = VP9
            .replace("1920", "3840")
            .replace("1080", "2160")
            .replace("248", "313");
        for (preferred, items, expected) in [
            (
                Codec::Avc,
                vec![AV1, VP9, AVC, AUDIO, uhd.as_str()],
                vec![AVC, AUDIO, uhd.as_str()],
            ),
            (Codec::Avc, vec![AVC, AUDIO, AV1, VP9], vec![AVC, AUDIO]),
            (
                Codec::Vp9,
                vec![AVC, AV1, AUDIO, VP9],
                vec![AVC, AUDIO, VP9],
            ),
            (Codec::Avc, vec![AV1, AVC, AUDIO, VP9], vec![AVC, AUDIO]),
        ] {
            let mut body = player(&items).into_bytes();
            let edits = plan(&body, preferred, |_| true).unwrap();
            let len = edits.compact(&mut body).unwrap();
            assert_eq!(&body[..len], player(&expected).as_bytes());
        }
    }

    #[test]
    fn malformed_urls_and_codec_tokens_cannot_displace_tracks() {
        let url = "https://rr1.googlevideo.com/videoplayback?id=sample&sabr=1";
        let direct = AVC.replace("{", r#"{"url":"https://","#);
        for input in [
            player(&[VP9, &direct]).replace("serverAbrStreamingUrl", "missing"),
            player(&[VP9, AVC]).replace(url, "https://"),
            player(&[VP9, AVC]).replace(url, "https://.googlevideo.com/videoplayback?sabr=1"),
            player(&[VP9, AVC]).replace(url, "https://example.invalid/"),
            player(&[AV1, AVC]).replace("av01.0.08M.08", "av01.0.bad.08"),
            player(&[VP9, AVC]).replace("vp9", "vp09.00.bad.08"),
        ] {
            assert!(
                plan(input.as_bytes(), Codec::Avc, |_| true).is_none(),
                "{input}"
            );
        }
    }

    #[test]
    fn uncertain_player_data_is_untouched() {
        let body = player(&[AV1, VP9, AVC]);
        for input in [
            body.replace(r#""itag":18}"#, r#""itag":18,"drmFamilies":["WIDEVINE"]}"#),
            body.replace("false", "true"),
            body.replace("OK", "LOGIN_REQUIRED"),
            body.replace("serverAbrStreamingUrl", "missing"),
            body.replace("serverAbrStreamingUrl", "hlsManifestUrl"),
            body.replace("serverAbrStreamingUrl", "licenseInfos"),
            body.replace("serverAbrStreamingUrl", "drmParams"),
            body.replace("\"itag\":137", "\"itag\":137,\"drmFamilies\":[1]"),
            body.replace("\"itag\":137", "\"itag\":137,\"signatureCipher\":\"x\""),
            body.replace("\"itag\":137", "\"itag\":137,\"itag\":5"),
            body.replace("adaptiveFormats", "unknown"),
            player(&[VP9; MAX_FORMATS + 1]),
            format!("{body}!"),
        ] {
            assert!(plan(input.as_bytes(), Codec::Avc, |_| true).is_none());
        }
    }

    #[test]
    fn a_large_clear_list_is_still_planned() {
        // 300 formats of about 1.6 KB each exceed both earlier bounds (128 entries, 128 KiB).
        let pad = format!(r#","signal":"{}"}}"#, "x".repeat(1400));
        let vp9 = VP9.replace('}', "").to_owned() + &pad;
        let avc = AVC.replace('}', "").to_owned() + &pad;
        let audio = AUDIO.replace('}', "").to_owned() + &pad;
        let mut items: Vec<&str> = vec![vp9.as_str(), avc.as_str()];
        items.extend(std::iter::repeat_n(audio.as_str(), 298));
        let body = player(&items);
        assert!(body.len() > 128 * 1024 && body.len() < MAX_PLAYER_BYTES);
        let mut bytes = body.into_bytes();
        let edits = plan(&bytes, Codec::Avc, |_| true).expect("planned");
        let length = edits.compact(&mut bytes).expect("compacted");
        let kept: serde_json::Value = serde_json::from_slice(&bytes[..length]).expect("valid");
        let formats = kept["streamingData"]["adaptiveFormats"]
            .as_array()
            .expect("array");
        assert_eq!(formats.len(), 299);
        assert_eq!(formats[0]["itag"], 137);
        let drm = player(&items).replacen(r#""itag":137"#, r#""itag":137,"drmFamilies":[1]"#, 1);
        assert!(plan(drm.as_bytes(), Codec::Avc, |_| true).is_none());
    }

    const STEREO: &str = r#"{"itag":251,"mimeType":"audio/webm; codecs=\"opus\"","audioSampleRate":"48000","audioChannels":2,"bitrate":128000}"#;
    const SURROUND: &str = r#"{"itag":328,"mimeType":"audio/mp4; codecs=\"ec-3\"","audioSampleRate":"48000","audioChannels":6,"bitrate":384000}"#;

    #[test]
    fn channels_require_a_supported_alternative_on_the_same_track() {
        let body = player(&[STEREO, VP9, SURROUND, AVC]);
        for (count, keep) in [(2, vec![STEREO, AVC]), (6, vec![SURROUND, AVC])] {
            let mut bytes = body.clone().into_bytes();
            let edits = super::plan(&bytes, Some(Codec::Avc), false, count, |mime| {
                mime.starts_with("video/")
                    || mime.contains(&format!("; channels={count}; bitrate="))
            })
            .unwrap();
            let len = edits.compact(&mut bytes).unwrap();
            assert_eq!(&bytes[..len], player(&keep).as_bytes());
        }
        assert!(super::plan(body.as_bytes(), None, false, 6, |_| false).is_none());
        let english = STEREO.replace("{", r#"{"audioTrack":{"id":"en"},"#);
        let spanish = SURROUND.replace("{", r#"{"audioTrack":{"id":"es"},"#);
        for input in [
            player(&[&english, &spanish]),
            body.replace(r#""audioChannels""#, r#""audioTrack":{},"audioChannels""#),
            body.replace(
                r#""audioChannels""#,
                r#""audioTrack":false,"audioChannels""#,
            ),
            player(&[&english, SURROUND]),
            player(&[STEREO, VP9]),
            body.replace("false", "true"),
            body.replace("ec-3", "unknown"),
            body.replace("48000", "44100"),
            body.replace("serverAbrStreamingUrl", "missing"),
            body.replace("serverAbrStreamingUrl", "drmParams"),
        ] {
            assert!(super::plan(input.as_bytes(), None, false, 6, |_| true).is_none());
        }
    }

    #[test]
    fn audio_bitrate_and_codec_are_independent_and_require_a_playable_replacement() {
        let low = STEREO.replace("251", "250").replace("128000", "64000");
        let aac = STEREO
            .replace("251", "140")
            .replace("webm", "mp4")
            .replace("opus", "mp4a.40.2")
            .replace("48000", "44100")
            .replace("128000", "192000");
        let body = player(&[STEREO, &low, &aac, SURROUND]);
        for (pref, expected) in [
            (64, vec![STEREO, aac.as_str(), SURROUND]),
            (128, vec![low.as_str(), aac.as_str(), SURROUND]),
            (2 | 8 | 64, vec![STEREO]),
            (2 | 16, vec![aac.as_str()]),
            (6 | 8 | 64, vec![SURROUND]),
        ] {
            let mut bytes = body.clone().into_bytes();
            let edits = super::plan(&bytes, None, false, pref, |_| true).unwrap();
            let len = edits.compact(&mut bytes).unwrap();
            assert_eq!(&bytes[..len], player(&expected).as_bytes());
        }
        assert!(super::plan(body.as_bytes(), None, false, 64, |m| !m.contains("128000")).is_none());
        assert!(super::plan(body.as_bytes(), None, false, 16, |m| !m.contains("mp4a")).is_none());
    }

    #[test]
    fn audio_the_tv_player_ignores_never_replaces_a_playable_track() {
        let mid = STEREO.replace("251", "250").replace("128000", "64000");
        let low = STEREO.replace("251", "249").replace("128000", "50000");
        let aac = STEREO.replace("webm", "mp4").replace("opus", "mp4a.40.2");
        let aac_low = aac.replace("251", "139").replace("128000", "48000");
        let aac = aac.replace("251", "140");
        let body = player(&[STEREO, &mid, &low]);
        let mut bytes = body.into_bytes();
        let edits = super::plan(&bytes, None, false, 2 | 8 | 128, |_| true).unwrap();
        let len = edits.compact(&mut bytes).unwrap();
        // 249 stays listed, but only beside the track the player can choose.
        assert_eq!(&bytes[..len], player(&[&mid, &low]).as_bytes());
        for body in [player(&[STEREO, &low]), player(&[&aac, &aac_low])] {
            assert!(super::plan(body.as_bytes(), None, false, 128, |_| true).is_none());
        }
        assert!(
            super::plan(
                player(&[STEREO, &aac_low]).as_bytes(),
                None,
                false,
                16,
                |_| true
            )
            .is_none()
        );
    }

    #[test]
    fn distinct_audio_roles_are_never_bitrate_substitutes() {
        for marker in [
            r#""isVb":true"#,
            r#""xtags":"alternate""#,
            r#""isDescriptive":true"#,
        ] {
            let alternate = STEREO
                .replace('{', &format!("{{{marker},"))
                .replace("128000", "96000");
            let body = player(&[STEREO, &alternate]);
            assert!(super::plan(body.as_bytes(), None, false, 64, |_| true).is_none());
        }
    }

    #[test]
    fn equivalent_escaped_audio_tags_still_allow_bitrate_selection() {
        let high = STEREO.replace('{', r#"{"xtags":"lang=en","#);
        let low = high.replace('=', r"\u003d").replace("128000", "96000");
        let mut bytes = player(&[&low, &high]).into_bytes();
        let len = super::plan(&bytes, None, false, 64, |_| true)
            .unwrap()
            .compact(&mut bytes)
            .unwrap();
        assert_eq!(&bytes[..len], player(&[&high]).as_bytes());
    }

    #[test]
    fn drc_is_independent_of_bitrate_codec_and_channels() {
        let drc = STEREO
            .replace("{", r#"{"isDrc":true,"#)
            .replace("128000", "96000");
        let aac = STEREO.replace("webm", "mp4").replace("opus", "mp4a.40.2");
        for (preference, other) in [
            (64, STEREO),
            (128, STEREO),
            (16, aac.as_str()),
            (6, SURROUND),
        ] {
            let body = player(&[other, &drc]);
            assert!(super::plan(body.as_bytes(), None, false, preference, |_| true).is_none());
        }
        let low = drc.replace("96000", "64000");
        let mut bytes = player(&[&low, STEREO, &drc]).into_bytes();
        let edits = super::plan(&bytes, None, false, 64, |_| true).unwrap();
        let len = edits.compact(&mut bytes).unwrap();
        assert_eq!(&bytes[..len], player(&[STEREO, &drc]).as_bytes());
        let bad = drc.replace("true", "123");
        assert!(
            super::plan(player(&[STEREO, &bad]).as_bytes(), None, false, 64, |_| {
                true
            })
            .is_none()
        );
    }

    #[test]
    fn hdr_replaces_sdr_only_at_a_decodable_size_and_rate() {
        let sdr = VP9.replace("1920", "3840").replace("1080", "2160");
        let hdr = r#"{"itag":337,"mimeType":"video/webm; codecs=\"vp09.02.51.10.01.09.16.09.00\"","width":3840,"height":2160,"fps":30,"bitrate":20000000,"projectionType":"RECTANGULAR","qualityLabel":"2160p HDR","colorInfo":{"primaries":"COLOR_PRIMARIES_BT2020","transferCharacteristics":"COLOR_TRANSFER_CHARACTERISTICS_SMPTEST2084"}}"#;
        let probe = |mime: &str| mime.contains("eotf=smpte2084") && mime.contains("height=2160");
        let mut bytes = player(&[&sdr, hdr, VP9, AUDIO]).into_bytes();
        let edits = super::plan(&bytes, None, true, 0, probe).unwrap();
        let len = edits.compact(&mut bytes).unwrap();
        assert_eq!(&bytes[..len], player(&[hdr, VP9, AUDIO]).as_bytes());
        let unlabeled = hdr.replace("2160p HDR", "2160p");
        assert!(
            super::plan(player(&[&sdr, &unlabeled]).as_bytes(), None, true, 0, probe).is_some()
        );
        // The display or decoder refuses HDR, another rate, or an unknown transfer: SDR stays.
        assert!(super::plan(player(&[&sdr, hdr]).as_bytes(), None, true, 0, |_| false).is_none());
        let narrower = sdr.replace("3840", "2880");
        assert!(super::plan(player(&[&narrower, hdr]).as_bytes(), None, true, 0, probe).is_none());
        let other_rate = sdr.replace(r#""fps":30"#, r#""fps":60"#);
        assert!(
            super::plan(player(&[&other_rate, hdr]).as_bytes(), None, true, 0, probe).is_none()
        );
        let unknown = hdr.replace("SMPTEST2084", "BT2020_10");
        assert!(
            super::plan(player(&[&sdr, &unknown]).as_bytes(), None, true, 0, |_| {
                true
            })
            .is_none()
        );
        // Without the HDR bit nothing changes.
        assert!(super::plan(player(&[&sdr, hdr]).as_bytes(), None, false, 0, |_| true).is_none());

        extern "C" fn accept(_: *const c_char) -> bool {
            true
        }
        let body = player(&[&sdr, hdr]);
        for (preference, kept) in [(0x10, hdr.len()), (0x11, hdr.len()), (0x20, 0), (0x13, 0)] {
            let mut bytes = body.clone().into_bytes();
            let len = unsafe {
                vireoflux_prefer_formats(
                    bytes.as_mut_ptr(),
                    bytes.len(),
                    preference,
                    0,
                    Some(accept),
                )
            };
            let expected = if kept == 0 {
                body.len()
            } else {
                player(&[hdr]).len()
            };
            assert_eq!(len, expected, "preference {preference:#x}");
        }
    }
}
