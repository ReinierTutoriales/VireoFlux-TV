#!/usr/bin/env python3
"""Compiles and checks the pure validation logic that patches 0004 and 0006 add to CobaltActivity.

The methods are copied verbatim from the patch's added lines, so the test exercises the code that
ships. Android and Chromium classes are not needed: these methods use only java.net and java.util.
Requires a JDK (javac and java) on PATH.
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PATCHES = (
    ROOT / "engine/cobalt/patches/0004-vireoflux-runtime-bridge.patch",
    ROOT / "engine/cobalt/patches/0006-vireoflux-native-services.patch",
)
TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java"
METHODS = ("sanitizeResponseOptions", "classifyCommunityUrl", "isValidCommunityToken", "isValidEtag", "acceptedImageMime")
CONSTANTS = (
    "VIREOFLUX_MAX_RESPONSE_OPTIONS_CHARS",
    "VIREOFLUX_MAX_RESPONSE_OPTIONS",
    "VIREOFLUX_HIDDEN_CHANNELS_OPTION",
    "VIREOFLUX_CHANNEL_LIST_PATTERN",
    "VIREOFLUX_RESPONSE_OPTIONS",
    "VIREOFLUX_COMMUNITY_REJECTED",
    "VIREOFLUX_COMMUNITY_JSON",
    "VIREOFLUX_COMMUNITY_IMAGE",
    "VIREOFLUX_MAX_COMMUNITY_URL_CHARS",
    "VIREOFLUX_RELEASES_PATH",
    "VIREOFLUX_VIDEO_CODEC_PREFERENCES",
)

HARNESS_MAIN = r"""
  static int failures = 0;

  static void check(boolean condition, String what) {
    if (!condition) {
      failures++;
      System.err.println("FAIL: " + what);
    }
  }

  public static void main(String[] args) {
    String release = "https://api.github.com/repos/ReinierTutoriales/VireoFlux-TV/releases/latest";
    check(classifyCommunityUrl("https://sponsor.ajay.app/api/skipSegments/1a2b"
        + "?categories=%5B%22sponsor%22%5D&actionTypes=%5B%22skip%22%5D") == VIREOFLUX_COMMUNITY_JSON,
        "segment prefix with query");
    check(classifyCommunityUrl("https://sponsor.ajay.app/api/branding/0f9e") == VIREOFLUX_COMMUNITY_JSON,
        "branding prefix");
    check(classifyCommunityUrl(release) == VIREOFLUX_COMMUNITY_JSON, "latest release");
    check(classifyCommunityUrl("https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=abcdefghijk&time=1")
        == VIREOFLUX_COMMUNITY_IMAGE, "thumbnail");
    String[] rejected = {
      null,
      "",
      "http://sponsor.ajay.app/api/branding/0f9e",
      "https://sponsor.ajay.app:8443/api/branding/0f9e",
      "https://user@sponsor.ajay.app/api/branding/0f9e",
      "https://sponsor.ajay.app/api/branding/0f9e#x",
      "https://sponsor.ajay.app/api/branding/0F9E",
      "https://sponsor.ajay.app/api/branding/0f9",
      "https://sponsor.ajay.app/api/branding/0f9e/../../postVideo",
      "https://sponsor.ajay.app/api/branding/0f9e%2F..",
      "https://sponsor.ajay.app/api/userInfo",
      "https://sponsor.ajay.app.evil.example/api/branding/0f9e",
      "https://SPONSOR.ajay.app/api/branding/0f9e",
      "https://dearrow-thumb.ajay.app/api/v1/getThumbnail",
      "https://dearrow-thumb.ajay.app/other",
      release + "?per_page=100",
      "https://api.github.com/repos/someone/else/releases/latest",
      "https://www.youtube.com/youtubei/v1/player",
      "javascript:alert(1)",
      "https://sponsor.ajay.app/api/branding/" + "a".repeat(2100),
    };
    for (String url : rejected) {
      check(classifyCommunityUrl(url) == VIREOFLUX_COMMUNITY_REJECTED, "rejects " + url);
    }

    check(isValidCommunityToken("0a1b2c3d4e5f60718293a4b5-12"), "token");
    for (String token : new String[] {null, "", "a b", "a'b", "x".repeat(41), "a\nb"}) {
      check(!isValidCommunityToken(token), "rejects token " + token);
    }

    check(isValidEtag("W/\"abc\""), "weak etag");
    for (String etag : new String[] {null, "", "a b", "a\"\nb", "x".repeat(257)}) {
      check(!isValidEtag(etag), "rejects etag " + etag);
    }

    check("image/webp".equals(acceptedImageMime("image/webp")), "webp");
    check("image/jpeg".equals(acceptedImageMime("IMAGE/JPEG; charset=binary")), "jpeg with params");
    check("image/png".equals(acceptedImageMime("image/png")), "png");
    for (String type : new String[] {null, "", "image/svg+xml", "text/html", "image/gif"}) {
      check(acceptedImageMime(type) == null, "rejects type " + type);
    }

    check(VIREOFLUX_VIDEO_CODEC_PREFERENCES.equals(Set.of("auto", "av1", "vp9", "avc")),
        "codec preference names");

    String channel = "UC" + "a".repeat(22);
    check("feed.shorts,feed.watched=90".equals(sanitizeResponseOptions("feed.shorts,feed.watched=90")),
        "known options");
    String hidden = "channel.hidden=" + String.join("|", Collections.nCopies(200, channel));
    check(hidden.equals(sanitizeResponseOptions(hidden)), "200 hidden channels");
    String thirtyTwo = String.join(",", Collections.nCopies(32, "feed.shorts"));
    check(thirtyTwo.equals(sanitizeResponseOptions(thirtyTwo)), "32 entries");
    for (String options : new String[] {
      thirtyTwo + ",feed.shorts",
      "channel.hidden=" + String.join("|", Collections.nCopies(201, channel)),
      "feed.watched=101",
      "unknown.option",
      "channel.hidden",
      "feed.shorts," + "x".repeat(8192),
    }) {
      check(sanitizeResponseOptions(options).isEmpty(), "rejects options " + options.length());
    }

    if (failures > 0) {
      System.exit(1);
    }
    System.out.println("native Java logic: all checks passed");
  }
"""


def added_source() -> str:
    parts = []
    for patch in PATCHES:
        section = re.search(
            rf"^diff --git a/{re.escape(TARGET)} .*?(?=^diff --git |\Z)", patch.read_text(), re.M | re.S
        )
        if not section:
            sys.exit(f"{TARGET} not found in {patch.name}")
        parts.extend(
            line[1:] for line in section.group(0).splitlines() if line.startswith("+") and not line.startswith("+++")
        )
    return "\n".join(parts)


def extract_method(source: str, name: str) -> str:
    match = re.search(rf"^(?:  @VisibleForTesting\n)?(?:  @Nullable\n)?  static [^\n]*\b{name}\(", source, re.M)
    if not match:
        sys.exit(f"method {name} not found")
    start = match.start()
    depth = 0
    for index in range(source.index("{", match.end()), len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    sys.exit(f"unbalanced braces in {name}")


def extract_constant(source: str, name: str) -> str:
    match = re.search(rf"^  (?:@VisibleForTesting\s+)?(?:private )?static final [^=]*\b{name} =.*?;", source, re.M | re.S)
    if not match:
        sys.exit(f"constant {name} not found")
    return match.group(0)


def main() -> None:
    source = added_source()
    body = "\n".join(extract_constant(source, c) for c in CONSTANTS)
    body += "\n" + "\n".join(extract_method(source, m) for m in METHODS)
    body = body.replace("@VisibleForTesting", "").replace("@Nullable", "")
    java = (
        "import java.net.URI;\nimport java.net.URISyntaxException;\nimport java.util.Arrays;\n"
        "import java.util.Collections;\nimport java.util.HashSet;\nimport java.util.Locale;\n"
        "import java.util.Set;\n\npublic class NativeLogicTest {\n" + body + "\n" + HARNESS_MAIN + "}\n"
    )
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "NativeLogicTest.java"
        path.write_text(java)
        subprocess.run(["javac", "-Xlint:all", "-Werror", "-d", tmp, str(path)], check=True)
        subprocess.run(["java", "-cp", tmp, "NativeLogicTest"], check=True)


if __name__ == "__main__":
    main()
