#!/usr/bin/env python3
"""Compiles and checks pure Java logic from the Cobalt activity and rule updater patches.

The methods are copied verbatim from the patch's added lines, so the test exercises the code that
ships. Small stand-ins count codec enumeration, preference writes and native notifications.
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
    ROOT / "engine/cobalt/patches/0004-vireoplay-runtime-bridge.patch",
    ROOT / "engine/cobalt/patches/0006-vireoplay-native-services.patch",
)
TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java"
RULES_TARGET = "cobalt/android/apk/app/src/app/java/dev/cobalt/app/VireoPlayRulesUpdater.java"
RULES_PATCH = ROOT / "engine/cobalt/patches/0001-vireoplay-content-engine.patch"
APK_PATCH = ROOT / "engine/cobalt/patches/0008-native-apk-updater.patch"
PIP_PATCH = ROOT / "engine/cobalt/patches/0021-tv-picture-in-picture.patch"
MODE_PATCH = ROOT / "engine/cobalt/patches/0022-tv-display-mode-switch.patch"
GUARD_PATCH = ROOT / "engine/cobalt/patches/0023-startup-guard-pause.patch"
GUARD_TARGET = "cobalt/shell/android/java/src/dev/cobalt/shell/StartupGuard.java"
OUTPUT_WATCH_PATCH = ROOT / "engine/cobalt/patches/0031-picture-output-watch.patch"
OUTPUT_WATCH_TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/VireoPlayOutputWatch.java"
VSYNC_PATCH = ROOT / "engine/cobalt/patches/0032-vsync-after-a-mode-switch.patch"
VSYNC_TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/media/VideoFrameReleaseTimeHelper.java"
APK_TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/VireoPlayUpdater.java"
METHODS = ("sanitizeResponseOptions", "classifyCommunityUrl", "isValidCommunityToken", "isValidEtag", "acceptedImageMime")
CONSTANTS = (
    "VIREOPLAY_MAX_RESPONSE_OPTIONS_CHARS",
    "VIREOPLAY_MAX_RESPONSE_OPTIONS",
    "VIREOPLAY_HIDDEN_CHANNELS_OPTION",
    "VIREOPLAY_CHANNEL_LIST_PATTERN",
    "VIREOPLAY_RESPONSE_OPTIONS",
    "VIREOPLAY_COMMUNITY_REJECTED",
    "VIREOPLAY_COMMUNITY_JSON",
    "VIREOPLAY_COMMUNITY_IMAGE",
    "VIREOPLAY_MAX_COMMUNITY_URL_CHARS",
    "VIREOPLAY_RELEASES_PATH",
    "VIREOPLAY_CHANNEL_RELEASE_PATH",
    "VIREOPLAY_VIDEO_CODEC_PREFERENCES",
    "VIREOPLAY_PREFS_NAME",
)

CODEC_HARNESS = r"""
  static class Build {
    static class VERSION { static int SDK_INT = 29; }
    static class VERSION_CODES { static final int Q = 29; }
  }
  static class JSONArray extends java.util.ArrayList<String> {
    private static final long serialVersionUID = 1L;
    void put(String value) { add(value); }
  }
  record MediaCodecInfo(String getName, boolean isEncoder, boolean isHardwareAccelerated,
                        String... getSupportedTypes) {}
  static class MediaCodecList {
    static final int REGULAR_CODECS = 0;
    static int scans;
    static MediaCodecInfo[] entries;
    MediaCodecList(int kind) { scans++; }
    MediaCodecInfo[] getCodecInfos() { return entries; }
  }
  static class SharedPreferences {
    String stored = "vp9";
    int writes;
    String getString(String key, String fallback) { return stored; }
    SharedPreferences edit() { return this; }
    SharedPreferences putString(String key, String value) { stored = value; return this; }
    void apply() { writes++; }
  }
  static class Context {
    static final int MODE_PRIVATE = 0;
    final SharedPreferences prefs = new SharedPreferences();
    SharedPreferences getSharedPreferences(String name, int mode) { return prefs; }
  }
  static class CobaltContentBrowserClient {
    static final java.util.List<String> calls = new java.util.ArrayList<>();
    static void setAudioPreference(String value) { calls.add(value); }
    static void setVideoCodecPreference(String value) { calls.add(value); }
  }

  static void checkCodecs() {
    Context context = new Context();
    syncVideoCodecPreference(context, null);
    syncVideoCodecPreference(context, "vp9");
    syncVideoCodecPreference(context, "avc");
    syncVideoCodecPreference(context, null);
    syncVideoCodecPreference(context, "auto");
    check(context.prefs.writes == 2 && CobaltContentBrowserClient.calls.equals(
        Arrays.asList("vp9", "avc", "avc", "auto")), "restore, deduplicate and update codec");
    CobaltContentBrowserClient.calls.clear();
    syncVideoCodecPreference(context, "vp9:hdr");
    syncVideoCodecPreference(context, null);
    context.prefs.stored = "hevc:hdr";
    syncVideoCodecPreference(context, null);
    check(CobaltContentBrowserClient.calls.equals(Arrays.asList("vp9:hdr", "vp9:hdr", "auto")),
        "restore HDR choice, reject unknown stored codec");
    check(validVideoCodecPreference("auto:hdr") && validVideoCodecPreference("avc")
        && !validVideoCodecPreference(":hdr") && !validVideoCodecPreference("vp9:hdr:hdr")
        && !validVideoCodecPreference("hdr") && !validVideoCodecPreference(null), "video codec values");

    CobaltContentBrowserClient.calls.clear();
    syncAudioPreference(context, "stereo");
    syncAudioPreference(context, "5.1");
    syncAudioPreference(context, "5.1");
    syncAudioPreference(context, null);
    check(CobaltContentBrowserClient.calls.equals(Arrays.asList("stereo", "5.1", "5.1")), "audio restore");
    check(validAudioPreference("stereo:opus:highest") && validAudioPreference("5.1:eac3:lowest")
        && !validAudioPreference("auto:bad:highest") && !validAudioPreference("5x1:auto:auto")
        && !validAudioPreference("auto:aac:highest:1"), "bounded audio preferences");
    check(validAudioPreference("auto") && validAudioPreference("5.1") &&
        validAudioPreference("stereo") && !validAudioPreference("7.1") && !validAudioPreference(null), "audio values");
    NativeLogicTest activity = new NativeLogicTest();
    MediaCodecInfo avc = new MediaCodecInfo("vendor", false, true, "video/AVC");
    MediaCodecInfo software = new MediaCodecInfo("OMX.google.test", false, false, "video/av01");
    MediaCodecInfo encoder = new MediaCodecInfo("vendor", true, true, "video/x-vnd.on2.vp9");
    MediaCodecList.entries = new MediaCodecInfo[] {encoder, software, avc};
    check(activity.queryHardwareVideoCodecs().equals(Arrays.asList("avc")), "hardware decoders only");
    activity.queryHardwareVideoCodecs();
    check(MediaCodecList.scans == 1, "reuse decoder list after display refresh");
    Build.VERSION.SDK_INT = 28;
    MediaCodecList.entries = new MediaCodecInfo[] {software, avc,
        new MediaCodecInfo("c2.android.test", false, false, "video/x-vnd.on2.vp9")};
    check(new NativeLogicTest().queryHardwareVideoCodecs().equals(Arrays.asList("avc")),
        "legacy software exclusions");
    // Reaching the null sentinel would fail if discovery continued after the last codec.
    MediaCodecList.entries = new MediaCodecInfo[] {avc,
        new MediaCodecInfo("vendor", false, true, "video/x-vnd.on2.vp9", "video/av01"), null};
    check(new NativeLogicTest().queryHardwareVideoCodecs().equals(Arrays.asList("av1", "vp9", "avc")),
        "new activity rescans, returns stable order and stops at all three");
    MediaCodecList.entries = new MediaCodecInfo[0];
    check(new NativeLogicTest().queryHardwareVideoCodecs().isEmpty(), "no reported decoders");
  }
"""


HARNESS_MAIN = r"""
  static int failures = 0;

  static void check(boolean condition, String what) {
    if (!condition) {
      failures++;
      System.err.println("FAIL: " + what);
    }
  }

  public static void main(String[] args) {
    checkCodecs();
    String release = "https://api.github.com/repos/ReinierTutoriales/VireoPlayTV/releases/latest";
    String channelRelease =
        "https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/latest-release.json";
    check(classifyCommunityUrl("https://sponsor.ajay.app/api/skipSegments/1a2b"
        + "?categories=%5B%22sponsor%22%5D&actionTypes=%5B%22skip%22%5D") == VIREOPLAY_COMMUNITY_JSON,
        "segment prefix with query");
    check(classifyCommunityUrl("https://sponsor.ajay.app/api/branding/0f9e") == VIREOPLAY_COMMUNITY_JSON,
        "branding prefix");
    check(classifyCommunityUrl(release) == VIREOPLAY_COMMUNITY_JSON, "latest release");
    check(classifyCommunityUrl(channelRelease) == VIREOPLAY_COMMUNITY_JSON, "channel latest release mirror");
    check(classifyCommunityUrl("https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=abcdefghijk&time=1")
        == VIREOPLAY_COMMUNITY_IMAGE, "thumbnail");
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
      channelRelease + "?cache=0",
      "http://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/latest-release.json",
      "https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/main/latest-release.json",
      "https://raw.githubusercontent.com/ReinierTutoriales/VireoPlayTV/rules-channel/rules.manifest",
      "https://raw.githubusercontent.com/someone/else/rules-channel/latest-release.json",
      "https://api.github.com/repos/someone/else/releases/latest",
      "https://www.youtube.com/youtubei/v1/player",
      "javascript:alert(1)",
      "https://sponsor.ajay.app/api/branding/" + "a".repeat(2100),
    };
    for (String url : rejected) {
      check(classifyCommunityUrl(url) == VIREOPLAY_COMMUNITY_REJECTED, "rejects " + url);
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

    check(VIREOPLAY_VIDEO_CODEC_PREFERENCES.equals(Set.of("auto", "av1", "vp9", "avc")),
        "codec preference names");

    String channel = "UC" + "a".repeat(22);
    check("feed.shorts,feed.watched=90".equals(sanitizeResponseOptions("feed.shorts,feed.watched=90")),
        "known options");
    check("feed.shorts,feed.watched=90".equals(sanitizeResponseOptions(
        "ads.fast-forward,feed.shorts,ads.fast-forward,feed.watched=90,ads.fast-forward")),
        "restore unrelated choices without the old ad bypass");
    check(sanitizeResponseOptions("ads.fast-forward").isEmpty(), "legacy ad bypass alone");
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


def added_source(patches: tuple[pathlib.Path, ...], target: str, marks: tuple[str, ...] = ("+",)) -> str:
    parts = []
    for patch in patches:
        section = re.search(
            rf"^diff --git a/{re.escape(target)} .*?(?=^diff --git |\Z)", patch.read_text(), re.M | re.S
        )
        if not section:
            sys.exit(f"{target} not found in {patch.name}")
        parts.extend(
            line[1:] for line in section.group(0).splitlines() if line.startswith(marks) and not line.startswith("+++")
        )
    return "\n".join(parts)


def extract_method(source: str, name: str) -> str:
    match = re.search(rf"^(?:  @VisibleForTesting\n)?(?:  @Nullable\n)?  (?:static|private|public|boolean) [^\n]*\b{name}\(", source, re.M)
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


PERSISTENCE_DOUBLES = r"""
  private static final String PREF_GENERATION = "generation";
  private static PendingSnapshot sPendingSnapshot;
  private final Preferences mPrefs = new Preferences();
  private boolean failWrite = true;
  private int writes;

  private static final class Preferences {
    long generation;
    Preferences edit() { return this; }
    Preferences putLong(String name, long value) {
      if (!PREF_GENERATION.equals(name)) throw new AssertionError(name);
      generation = value;
      return this;
    }
    void apply() {}
  }

  private void store(byte[] manifest, byte[] signature, byte[] rules) throws IOException {
    if (failWrite) throw new IOException("test disk write failure");
    writes++;
  }
"""


RULES_MAIN = r"""
  public static void main(String[] args) throws IOException {
    byte[] manifest = { 1, 2, 3 };
    byte[] signature = new byte[64];
    byte[] rules = { 4, 5, 6 };
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    writeStoredSnapshot(new DataOutputStream(bytes), manifest, signature, rules);

    DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes.toByteArray()));
    if (!Arrays.equals(manifest, readStoredManifest(in))
        || !Arrays.equals(signature, readStoredPart(in, signature.length))
        || !Arrays.equals(rules, readStoredPart(in, rules.length))
        || in.read() != -1) {
      throw new AssertionError("stored snapshot did not round-trip");
    }

    for (int offset : new int[] {0, 2, 4, 6, 7, 70, 72, 73}) {
      DataInputStream cut = new DataInputStream(
          new ByteArrayInputStream(Arrays.copyOf(bytes.toByteArray(), offset)));
      try {
        readStoredManifest(cut);
        readStoredPart(cut, signature.length);
        readStoredPart(cut, rules.length);
        throw new AssertionError("partial snapshot accepted at " + offset);
      } catch (EOFException expected) {
        // Truncated header, manifest, signature or rules.
      }
    }
    for (int length : new int[] {-1, 0, 257, Integer.MAX_VALUE}) {
      byte[] header = ByteBuffer.allocate(4).putInt(length).array();
      try {
        readStoredManifest(new DataInputStream(new ByteArrayInputStream(header)));
        throw new AssertionError("invalid manifest size accepted: " + length);
      } catch (IOException expected) {
        if (expected instanceof EOFException) {
          throw new AssertionError("size should be rejected before reading", expected);
        }
      }
    }
    if (isAcceptable(3, 4, 1) || isAcceptable(4, 4, 4) || !isAcceptable(4, 4, 1)) {
      throw new AssertionError("rollback floor or active generation not respected");
    }
    long interval = 12 * 60 * 60_000L;
    if (remainingDelay(1, 0, 0) != 0 || remainingDelay(100, 101, 0) != 0
        || remainingDelay(200, 100, -1) != interval - 100
        || remainingDelay(interval + 100, 100, 0) != 0
        || remainingDelay(interval + 101, 100, 45_000) != 45_000
        || nextBackoff(0) != 60_000 || nextBackoff(60_000) != 120_000
        || nextBackoff(3_600_000) != 3_600_000) {
      throw new AssertionError("foreground delay, clock rollback or retry cap");
    }
    StoredRulesTest updater = new StoredRulesTest();
    sPendingSnapshot = new PendingSnapshot(7, manifest, signature, rules);
    try {
      updater.persistPendingSnapshot();
      throw new AssertionError("write failure was not propagated");
    } catch (IOException expected) {
      if (sPendingSnapshot == null || updater.mPrefs.generation != 0) {
        throw new AssertionError("write failure lost the pending snapshot or advanced the floor");
      }
    }
    updater.failWrite = false;
    updater.persistPendingSnapshot();
    updater.persistPendingSnapshot();
    if (sPendingSnapshot != null || updater.mPrefs.generation != 7 || updater.writes != 1) {
      throw new AssertionError("retried snapshot was not committed exactly once");
    }
    System.out.println("stored rule snapshot: all checks passed");
  }
"""



APK_MAIN = r'''
  private boolean closed;
  private static final List<Integer> PERCENTS = new ArrayList<>();
  private void showProgress(int percent, long size) { PERCENTS.add(percent); }
  private static final class SystemClock {
    static long elapsedRealtime() { return System.nanoTime() / 1_000_000L; }
  }
  private static final byte[] PAYLOAD = {1, 2, 3, 4, 5, 6};
  private static final List<String> RANGES = new ArrayList<>();
  private static final Deque<Integer> RESPONSES = new ArrayDeque<>();

  private static final class TestConnection extends HttpsURLConnection {
    private final int code = RESPONSES.remove();
    private String range;

    TestConnection(URL url) { super(url); }
    @Override public void setRequestProperty(String key, String value) {
      if ("Range".equals(key)) range = value;
    }
    @Override public int getResponseCode() {
      RANGES.add(range);
      if (code == 297) {
        Thread.currentThread().interrupt();
        return 503;
      }
      return code == 299 ? 200 : code == 298 ? 206 : code;
    }
    @Override public InputStream getInputStream() {
      return new ByteArrayInputStream(switch (code) {
        case 299 -> Arrays.copyOf(PAYLOAD, 3);
        case 298 -> Arrays.copyOfRange(PAYLOAD, 3, PAYLOAD.length);
        default -> PAYLOAD;
      });
    }
    @Override public String getHeaderField(String name) {
      if (!"Content-Range".equals(name)) return null;
      return code == 206 ? "bytes 1-5/6" : code == 298 ? "bytes 3-5/6" : null;
    }
    @Override public void connect() {}
    @Override public void disconnect() {}
    @Override public boolean usingProxy() { return false; }
    @Override public String getCipherSuite() { return ""; }
    @Override public Certificate[] getLocalCertificates() { return null; }
    @Override public Certificate[] getServerCertificates() { return null; }
  }

  public static void main(String[] args) throws Exception {
    URL.setURLStreamHandlerFactory(protocol -> new URLStreamHandler() {
      @Override protected URLConnection openConnection(URL url) { return new TestConnection(url); }
    });
    Path directory = Files.createTempDirectory("vireoplay-update-test");
    String digest = hex(MessageDigest.getInstance("SHA-256").digest(PAYLOAD));
    File obsolete = new File(directory.toFile(), "vireoplay-update-old.apk");
    Files.write(obsolete.toPath(), new byte[] {9});
    File apk = updateArchive(directory.toFile(), digest, PAYLOAD.length);
    try {
      if (obsolete.exists()) throw new AssertionError("Obsolete APK was not removed");
      String url = "https://github.com/test.apk";
      ApkDownloadTest updater = new ApkDownloadTest();
      AtomicBoolean cancelled = new AtomicBoolean();
      RESPONSES.addAll(List.of(299, 299, 299));
      try {
        updater.downloadForInstall(url, apk, PAYLOAD.length, digest, cancelled);
        throw new AssertionError("Truncated response was accepted");
      } catch (IOException expected) {
        if (apk.length() != 3) throw new AssertionError("Transfer failure lost the partial APK");
      }

      RESPONSES.add(297);
      try {
        updater.downloadForInstall(url, apk, PAYLOAD.length, digest, cancelled);
        throw new AssertionError("Interrupted retry was accepted");
      } catch (InterruptedException expected) {
        if (!Thread.interrupted() || apk.length() != 3) {
          throw new AssertionError("Interrupted retry lost its state or partial APK");
        }
      }

      RANGES.clear();
      PERCENTS.clear();
      RESPONSES.add(298);
      new ApkDownloadTest().downloadForInstall(url, apk, PAYLOAD.length, digest, cancelled);
      if (!RANGES.equals(List.of("bytes=3-"))
          || !Arrays.equals(PAYLOAD, Files.readAllBytes(apk.toPath()))) {
        throw new AssertionError("A later attempt did not resume and verify the APK");
      }
      if (!PERCENTS.equals(List.of(100)) || progressPercent(3, 6) != 50 || progressPercent(5, 0) != 0
          || progressPercent(250_000_000L, 256_000_000L) != 97) {
        throw new AssertionError("Download progress does not count the part already on the TV: " + PERCENTS);
      }

      Files.write(apk.toPath(), Arrays.copyOf(PAYLOAD, 3));
      cancelled.set(true);
      try {
        updater.downloadForInstall(url, apk, PAYLOAD.length, digest, cancelled);
        throw new AssertionError("Cancelled download was accepted");
      } catch (IOException expected) {
        if (apk.exists()) throw new AssertionError("Cancelled download left a partial APK");
      }
      cancelled.set(false);

      RESPONSES.add(200);
      try {
        updater.downloadForInstall(url, apk, PAYLOAD.length, "0".repeat(64), cancelled);
        throw new AssertionError("Incorrect digest was accepted");
      } catch (SecurityException expected) {
        if (apk.exists()) throw new AssertionError("Digest failure left an APK");
      }

      for (int rejected : new int[] {416, 206}) {
        Files.write(apk.toPath(), Arrays.copyOf(PAYLOAD, 3));
        File resumed = updateArchive(directory.toFile(), digest.toUpperCase(Locale.ROOT), PAYLOAD.length);
        if (!resumed.equals(apk) || resumed.length() != 3) {
          throw new AssertionError("The same signed release lost its partial download");
        }
        RANGES.clear();
        RESPONSES.addAll(List.of(rejected, 200));
        long start = SystemClock.elapsedRealtime();
        new ApkDownloadTest().download(
            "https://github.com/test.apk", resumed, PAYLOAD.length, digest, new AtomicBoolean());
        if (!RANGES.equals(Arrays.asList("bytes=3-", null))
            || !Arrays.equals(PAYLOAD, Files.readAllBytes(apk.toPath()))
            || SystemClock.elapsedRealtime() - start < 900) {
          throw new AssertionError("Failed range was not reset and retried after a pause: " + RANGES);
        }
      }
      Files.write(apk.toPath(), new byte[PAYLOAD.length + 1]);
      updateArchive(directory.toFile(), digest, PAYLOAD.length);
      if (apk.exists()) throw new AssertionError("Oversized partial APK was kept");
      System.out.println("APK download: partial archive, cross-attempt resume, cancellation, digest and range checks passed");
    } finally {
      Files.deleteIfExists(apk.toPath());
      Files.delete(directory);
    }
  }
'''

def run_java_class(name: str, java: str, doubles: dict[str, str] | None = None) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for relative, text in {f"{name}.java": java, **(doubles or {})}.items():
            path = pathlib.Path(tmp) / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
            paths.append(str(path))
        subprocess.run(["javac", "-Xlint:all", "-Werror", "-d", tmp, *paths], check=True)
        subprocess.run(["java", "-cp", tmp, name], check=True, timeout=120)


def run_output_test() -> None:
    patch = ROOT / "engine/cobalt/patches/0011-playback-output.patch"
    source = added_source((patch,), TARGET.replace("coat/CobaltActivity", "media/AudioTrackBridge"))
    methods = source[:source.index("\n  }") + 4].rstrip()
    methods = methods.replace("org.json.JSONObject", "java.util.Map<String, Integer>")
    methods = methods.replace(" throws org.json.JSONException", "").replace("android.media.AudioDeviceInfo", "Route")
    run_java_class("OutputTest", "public class OutputTest {\n" + methods + r"""
  record Route(int getType) {}
  static class AudioTrack {
    static final int PLAYSTATE_PLAYING = 3;
    int state = PLAYSTATE_PLAYING;
    boolean stopDuringQuery;
    int getPlayState() { return state; }
    int getAudioFormat() { return 2; }
    int getChannelCount() { return 2; }
    int getSampleRate() { return 48000; }
    Route getRoutedDevice() {
      if (Thread.holdsLock(sPlayingTracks)) throw new AssertionError("route under lock");
      if (stopDuringQuery) state = 1;
      return new Route(9);
    }
  }
  public static void main(String[] args) {
    var out = new java.util.HashMap<String, Integer>();
    var first = new AudioTrack();
    var second = new AudioTrack();
    sPlayingTracks.add(first);
    sPlayingTracks.add(second);
    appendAudioOutput(out);
    if (!out.isEmpty()) throw new AssertionError("ambiguous output");
    second.state = 1;
    appendAudioOutput(out);
    if (!out.equals(java.util.Map.of("rate", 48000, "channels", 2, "encoding", 2, "route", 9)))
      throw new AssertionError("unique active track");
    out.clear();
    first.stopDuringQuery = true;
    appendAudioOutput(out);
    if (!out.isEmpty()) throw new AssertionError("stale track");
  }
}
""")


def run_session_test() -> None:
    patch = ROOT / "engine/cobalt/patches/0013-tv-media-session.patch"
    source = added_source((patch,), TARGET.replace("CobaltActivity", "CobaltMediaSession"))
    methods = "\n".join(extract_method(source, m) for m in ("scheduleDeactivation", "cancelPendingDeactivation"))
    run_java_class("SessionTest", "public class SessionTest {\n" + methods + r"""
  final SessionTest mMainHandler = this;
  final Runnable mReleaseSession = this::deactivateMediaSession;
  Object mMediaSession;
  boolean mReleasePending;
  boolean stopped;
  Runnable queued;
  boolean postDelayed(Runnable task, long delay) {
    if (queued != null || delay != 3000L) throw new AssertionError();
    if (stopped) return false;
    queued = task;
    return true;
  }
  void removeCallbacks(Runnable task) {
    if (task != queued) throw new AssertionError();
    queued = null;
  }
  void deactivateMediaSession() {
    cancelPendingDeactivation();
    mMediaSession = null;
  }
  void test() {
    scheduleDeactivation();
    if (queued != null) throw new AssertionError();
    mMediaSession = this;
    scheduleDeactivation();
    scheduleDeactivation();
    if (queued == null || mMediaSession != this) throw new AssertionError();
    cancelPendingDeactivation();
    if (queued != null || mMediaSession != this) throw new AssertionError();
    scheduleDeactivation();
    queued.run();
    if (mMediaSession != null || mReleasePending) throw new AssertionError();
    mMediaSession = this;
    stopped = true;
    scheduleDeactivation();
    if (mMediaSession != null || mReleasePending) throw new AssertionError();
  }
  public static void main(String[] args) { new SessionTest().test(); }
}
""")


def run_startup_guard_test() -> None:
    # The diff keeps some unchanged braces inside the new methods.
    source = added_source((GUARD_PATCH,), GUARD_TARGET, ("+", " "))
    methods = "\n".join(extract_method(source, m) for m in ("scheduleCrashPaused", "pause", "resume"))
    run_java_class("GuardTest", "public class GuardTest {\n" + methods + r"""
  final Object mTimerLock = new Object();
  final java.util.concurrent.atomic.AtomicBoolean mIsArmed = new java.util.concurrent.atomic.AtomicBoolean();
  final Runnable mCrashRunnable = () -> {};
  boolean mIsPaused;
  long mDelaySeconds;
  final Timer mHandler = new Timer();
  static class Timer {
    long pending;
    void postDelayed(Runnable task, long delay) {
      if (pending != 0) throw new AssertionError("two timers");
      pending = delay;
    }
    void removeCallbacks(Runnable task) { pending = 0; }
  }
  void expect(boolean armed, long pending) {
    if (mIsArmed.get() != armed || mHandler.pending != pending) {
      throw new AssertionError(mIsArmed.get() + " " + mHandler.pending);
    }
  }
  public static void main(String[] args) {
    var guard = new GuardTest();
    guard.pause();
    guard.resume();
    guard.expect(false, 0);
    guard.scheduleCrashPaused(120);
    guard.expect(true, 0);
    guard.resume();
    guard.resume();
    guard.expect(true, 120000);
    guard.pause();
    guard.pause();
    guard.expect(true, 0);
    guard.resume();
    guard.expect(true, 120000);
    guard.scheduleCrashPaused(10);
    guard.expect(true, 0);
    guard.resume();
    guard.expect(true, 10000);
    guard.pause();
    guard.mIsArmed.set(false);
    guard.resume();
    guard.expect(false, 0);
  }
}
""")


def main() -> None:
    run_session_test()
    run_output_test()
    source = added_source(PATCHES, TARGET)
    body = "\n".join(extract_constant(source, c) for c in CONSTANTS)
    body += "\n" + "\n".join(extract_method(source, m) for m in METHODS)
    for method in ("validAudioPreference", "syncAudioPreference", "validVideoCodecPreference", "syncVideoCodecPreference"):
        body += "\n" + extract_method(source, method)
    body += "\n  private JSONArray mHardwareVideoCodecs;\n" + CODEC_HARNESS
    body += "\n".join(extract_method(source, m) for m in ("queryHardwareVideoCodecs", "isHardwareDecoder"))
    body = body.replace("@VisibleForTesting", "").replace("@Nullable", "")
    java = (
        "import java.net.URI;\nimport java.net.URISyntaxException;\nimport java.util.Arrays;\n"
        "import java.util.Collections;\nimport java.util.HashSet;\nimport java.util.Locale;\n"
        "import java.util.Set;\n\npublic class NativeLogicTest {\n" + body + "\n" + HARNESS_MAIN + "}\n"
    )
    run_java_class("NativeLogicTest", java)

    source = added_source((RULES_PATCH,), RULES_TARGET)
    checks = "\n".join(extract_method(source, name) for name in ("checkForUpdate", "isCurrent", "isAcceptable"))
    run_java_class("ChannelLifecycleTest", "import java.io.IOException;\npublic class ChannelLifecycleTest {\n"
                   + checks.replace("@VisibleForTesting", "") + r"""
  static final int MAX_MANIFEST_BYTES = 256, SIGNATURE_BYTES = 64;
  static final Object RULES_STORAGE_LOCK = new Object();
  static final String PREF_GENERATION = "generation", TAG = "rules";
  static class MainActivity { static final String PREF_CONTENT_ENGINE_ENABLED = "enabled"; }
  static class Log { static void i(String tag, String text) {} }
  static class CobaltContentBrowserClient {
    static int activations;
    static long[] verifyRulesManifest(byte[] manifest, byte[] signature) { return new long[]{7, 1}; }
    static long getContentEngineGeneration() { return 1; }
    static long applySignedRules(byte[] m, byte[] s, byte[] r) { activations++; return 7; }
  }
  static class PendingSnapshot { PendingSnapshot(long g, byte[] m, byte[] s, byte[] r) {} }
  static PendingSnapshot sPendingSnapshot;
  static class Preferences {
    boolean enabled = true;
    boolean getBoolean(String key, boolean fallback) { return enabled; }
    long getLong(String key, long fallback) { return fallback; }
  }
  final Preferences mPrefs = new Preferences();
  boolean mStarted = true;
  long mScheduleId = 1;
  int requests, stopAfter;
  void persistPendingSnapshot() {}
  byte[] fetch(String name, int limit) {
    if (++requests == stopAfter) {
      if (requests == 1) mStarted = false;
      if (requests == 2) mPrefs.enabled = false;
      if (requests == 3) mScheduleId++;
    }
    return new byte[limit];
  }
  public static void main(String[] args) throws IOException {
    for (int step = 1; step <= 3; step++) {
      ChannelLifecycleTest updater = new ChannelLifecycleTest();
      updater.stopAfter = step;
      if (updater.checkForUpdate(1) || updater.requests != step || CobaltContentBrowserClient.activations != 0)
        throw new AssertionError("stale update after request " + step);
    }
    if (!new ChannelLifecycleTest().checkForUpdate(1) || CobaltContentBrowserClient.activations != 1)
      throw new AssertionError("active check failed");
  }
}
""")
    methods = ("writeStoredSnapshot", "readStoredManifest", "readStoredPart", "isAcceptable",
               "persistPendingSnapshot", "remainingDelay", "nextBackoff")
    body = extract_constant(source, "CHECK_INTERVAL_MS") + "\n" + extract_constant(source, "MAX_MANIFEST_BYTES") + "\n"
    body += "\n".join(extract_method(source, method) for method in methods)
    pending = source.split("  private static final class PendingSnapshot {", 1)[1].split("\n  }", 1)[0]
    run_java_class(
        "StoredRulesTest",
        "import java.io.*;\nimport java.nio.ByteBuffer;\nimport java.util.Arrays;\n"
        + "public class StoredRulesTest {\n"
        + PERSISTENCE_DOUBLES
        + "  private static final class PendingSnapshot {" + pending + "\n  }\n"
        + body.replace("@VisibleForTesting", "")
        + RULES_MAIN
        + "}\n",
    )

    source = added_source((APK_PATCH,), APK_TARGET)
    cleanup = "\n".join(extract_method(source, method)
                        for method in ("recoverInterruptedSessions", "canDiscardSession"))
    run_java_class("SessionTest", "public class SessionTest {\n" + cleanup + r"""
  static class Build { static class VERSION { static int SDK_INT; } }
  static class PackageInstaller {
    record SessionInfo(int state) {
      int getSessionId() { return 7; }
      String getAppPackageName() { return "app"; }
      boolean isActive() { return false; }
      boolean isSealed() {
        if (Build.VERSION.SDK_INT < 26) throw new AssertionError("isSealed unavailable");
        return state == 1;
      }
      boolean isCommitted() {
        if (Build.VERSION.SDK_INT < 29) throw new AssertionError("isCommitted unavailable");
        return state == 2;
      }
    }
    int state;
    SessionInfo[] getMySessions() { return new SessionInfo[]{new SessionInfo(state)}; }
  }
  final SessionTest activity = this;
  final PackageInstaller installer = new PackageInstaller();
  SessionTest getPackageManager() { return this; }
  PackageInstaller getPackageInstaller() { return installer; }
  String getPackageName() { return "app"; }
  int sCommittedSession = -1;
  int discarded = -1;
  void abandon(int id) { discarded = id; }
  public static void main(String[] args) {
    for (int sdk : new int[]{24, 25, 26, 27, 28, 29, 36}) {
      Build.VERSION.SDK_INT = sdk;
      for (int state = 0; state <= 3; state++) {
        if (state == 2 && sdk < 29) continue;
        SessionTest test = new SessionTest();
        test.installer.state = state;
        if (state == 3) test.sCommittedSession = 7;
        test.recoverInterruptedSessions();
        if (test.discarded != (sdk >= 26 && state == 0 ? 7 : -1))
          throw new AssertionError("cleanup API " + sdk + " state " + state);
      }
    }
    for (String target : new String[] {"app", "other", null}) {
      for (int state = 0; state < 8; state++) {
        boolean discard = canDiscardSession("app", target, (state & 1) != 0, (state & 2) != 0,
            (state & 4) != 0);
        if (discard != ("app".equals(target) && state == 0)) {
          throw new AssertionError("unexpected cleanup for " + target + " state " + state);
        }
      }
    }
    System.out.println("installer sessions: all 24 state combinations passed");
  }
}
""")

    signer_logic = "\n".join(extract_method(source, method)
                             for method in ("archiveSigningFlags", "hasReleaseSigner", "hex"))
    run_java_class(
        "ApkSignerTest",
        "import java.security.MessageDigest;\npublic class ApkSignerTest {\n"
        + signer_logic + r'''
  static class Build { static class VERSION { static int SDK_INT; } }
  static class PackageManager {
    static final int GET_SIGNATURES = 64, GET_SIGNING_CERTIFICATES = 1 << 27;
  }
  record Signature(byte value) {
    byte[] toByteArray() { return new byte[] {value}; }
  }
  record SigningInfo(Signature[] signers) {
    Signature[] getApkContentsSigners() { return signers; }
  }
  static class PackageInfo {
    SigningInfo signingInfo;
    Signature[] signatures;
  }
  static final String RELEASE_SIGNER =
      "4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a";

  public static void main(String[] args) throws Exception {
    Signature official = new Signature((byte) 1);
    Signature other = new Signature((byte) 2);
    for (int sdk : new int[] {27, 28, 29, 30, 35}) {
      Build.VERSION.SDK_INT = sdk;
      boolean requiresLegacyFlag = sdk == 28 || sdk == 29;
      int expect = sdk < 28 ? PackageManager.GET_SIGNATURES
          : PackageManager.GET_SIGNING_CERTIFICATES | (requiresLegacyFlag ? PackageManager.GET_SIGNATURES : 0);
      if (archiveSigningFlags(sdk) != expect) throw new AssertionError("Flags: " + sdk);
      PackageInfo info = new PackageInfo();
      info.signatures = new Signature[] {official};
      if (hasReleaseSigner(info) != (sdk < 28)) {
        throw new AssertionError("Legacy-only signer: " + sdk);
      }
      if (sdk >= 28) {
        info.signingInfo = new SigningInfo(new Signature[] {other});
        if (hasReleaseSigner(info)) throw new AssertionError("Ignored wrong current signer");
        info.signingInfo = new SigningInfo(new Signature[] {official, other});
        if (hasReleaseSigner(info)) throw new AssertionError("Accepted multiple signers");
        info.signingInfo = new SigningInfo(new Signature[] {official});
      }
      if (!hasReleaseSigner(info)) throw new AssertionError("Rejected official signer: " + sdk);
    }
    System.out.println("APK signer: API flags and exact release certificate verified");
  }
}
''',
    )
    methods = ("updateArchive", "downloadForInstall", "download", "downloadAttempt",
               "transfer", "withProgress", "progressPercent", "hex", "localize")
    failure = source.split("  private static final class UpdateFailure", 1)[1].split("\n  }", 1)[0]
    body = "\n".join(extract_method(source, method) for method in methods)
    run_java_class(
        "ApkDownloadTest",
        "import java.io.*;\nimport java.net.*;\nimport java.nio.file.*;\nimport java.security.*;\n"
        "import java.security.cert.Certificate;\nimport java.util.*;\n"
        "import java.util.concurrent.atomic.AtomicBoolean;\nimport javax.net.ssl.HttpsURLConnection;\n"
        + "public class ApkDownloadTest {\n"
        + "  private static final class UpdateFailure" + failure + "\n  }\n"
        + body + APK_MAIN + "}\n",
    )

    run_community_cancel_test()
    run_seamless_fit_test()
    run_display_mode_test()
    run_picture_in_picture_test()
    run_startup_guard_test()
    run_output_watch_test()
    run_vsync_test()


def extract_block(source: str, header: str) -> str:
    """The member that starts with `header` at class indentation, through its closing brace."""
    start = source.index("\n  " + header) + 1
    depth = 0
    for index in range(source.index("{", start), len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    sys.exit(f"unbalanced braces in {header}")


COMMUNITY_CANCEL_MAIN = r"""
  public static void main(String[] args) throws Exception {
    CommunityCancelTest test = new CommunityCancelTest();
    CountDownLatch release = new CountDownLatch(1);
    CountDownLatch running = new CountDownLatch(2);
    test.perform = task -> {
      running.countDown();
      try {
        release.await();
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
      return "ok-" + test.mVireoPlayCommunityTasks.entrySet().stream()
          .filter(entry -> entry.getValue() == task).map(Map.Entry::getKey).findFirst().orElse("?");
    };
    for (int i = 1; i <= 8; i++) {
      check(test.startCommunityRequest("doc-" + i, "u", "", 1), "admits doc-" + i);
    }
    check(!test.startCommunityRequest("doc-9", "u", "", 1), "refuses a ninth request");
    check(!test.startCommunityRequest("doc-1", "u", "", 1), "refuses a token already admitted");
    check(running.await(5, TimeUnit.SECONDS), "two workers start");
    // doc-1 and doc-2 run on both workers; doc-3 to doc-8 wait in the queue.
    check(test.cancelCommunityRequest("doc-8"), "cancels a queued request");
    check(test.mVireoPlayCommunityInFlight.get() == 7, "a cancelled queued request frees its slot at once");
    check(test.startCommunityRequest("doc-9", "u", "", 1), "admits the next request while both workers are busy");
    check(test.cancelCommunityRequest("doc-1"), "cancels a running request");
    check(test.mVireoPlayCommunityInFlight.get() == 8, "a running request keeps its slot until it ends");
    check(!test.cancelCommunityRequest("other-1"), "ignores an unknown token");
    check(!test.cancelCommunityRequest("doc-8"), "a cancelled request is forgotten");
    // The UI thread is held while every worker ends: results wait in its queue.
    test.holdUi = true;
    release.countDown();
    test.mVireoPlayCommunityExecutor.shutdown();
    check(test.mVireoPlayCommunityExecutor.awaitTermination(5, TimeUnit.SECONDS), "workers end");
    check(test.uiQueue.size() == 7, "queues a result for each request not cancelled: " + test.uiQueue.size());
    check(test.mVireoPlayCommunityInFlight.get() == 7,
        "a result waiting for the UI thread keeps its slot: " + test.mVireoPlayCommunityInFlight.get());
    // The page cancels doc-2 after its worker ended and before the UI thread ran its result.
    check(test.cancelCommunityRequest("doc-2"), "finds a request whose result waits for the UI thread");
    check(test.mVireoPlayCommunityInFlight.get() == 6, "that cancel frees its slot at once");
    check(!test.cancelCommunityRequest("doc-2"), "and forgets it");
    test.holdUi = false;
    new ArrayList<>(test.uiQueue).forEach(Runnable::run);
    check(test.delivered.size() == 6, "delivers only requests not cancelled: " + test.delivered.size());
    check(!test.delivered.contains("ok-doc-2"), "drops the cancelled result");
    check(test.mVireoPlayCommunityInFlight.get() == 0, "frees every slot once: " + test.mVireoPlayCommunityInFlight.get());
    check(test.mVireoPlayCommunityTasks.isEmpty(), "forgets every token");
    check(!test.cancelCommunityRequest("doc-3"), "a delivered request cannot be cancelled");
    check(test.mVireoPlayCommunityInFlight.get() == 0, "and its slot is not freed twice");
    System.out.println("community request cancellation: all checks passed");
  }

  private static void check(boolean ok, String what) {
    if (!ok) {
      throw new AssertionError(what);
    }
  }
"""


def run_community_cancel_test() -> None:
    """Audits 2026-12-16 (H05, F04, A193-03): a cancel must find a request at every stage.

    Only stand-ins for the Android calls (runOnUiThread, deliverCommunityResult) are added; the
    task, start, release and cancel code is the patch's own.
    """
    source = added_source((ROOT / "engine/cobalt/patches/0006-vireoplay-native-services.patch",), TARGET)
    task = extract_block(source, "private static final class CommunityTask")
    start = extract_block(source, "boolean startCommunityRequest(")
    cancel = extract_block(source, "boolean cancelCommunityRequest(")
    release = extract_block(source, "private void releaseCommunityRequest(")
    needle = "performCommunityRequest(token, url, etag, kind, task)"
    if needle not in start:
        sys.exit(f"startCommunityRequest changed shape: {needle} not found")
    start = start.replace(needle, "perform.apply(task)")
    run_java_class(
        "CommunityCancelTest",
        "import java.net.HttpURLConnection;\nimport java.util.*;\nimport java.util.concurrent.*;\n"
        "import java.util.concurrent.atomic.AtomicInteger;\nimport java.util.function.Function;\n"
        "public class CommunityCancelTest {\n"
        "  @interface Nullable {}\n"
        "  static final int VIREOPLAY_MAX_COMMUNITY_REQUESTS = 8;\n"
        "  final AtomicInteger mVireoPlayCommunityInFlight = new AtomicInteger();\n"
        "  // Daemon workers: a failed check ends the test instead of waiting on blocked workers.\n"
        "  final ExecutorService mVireoPlayCommunityExecutor = Executors.newFixedThreadPool(2, r -> {\n"
        "    Thread thread = new Thread(r);\n    thread.setDaemon(true);\n    return thread;\n  });\n"
        "  final ConcurrentHashMap<String, CommunityTask> mVireoPlayCommunityTasks = new ConcurrentHashMap<>();\n"
        "  final List<String> delivered = Collections.synchronizedList(new ArrayList<>());\n"
        "  final List<Runnable> uiQueue = Collections.synchronizedList(new ArrayList<>());\n"
        "  volatile boolean holdUi;\n"
        "  Function<CommunityTask, String> perform;\n"
        "  boolean isFinishing() { return false; }\n"
        "  boolean isDestroyed() { return false; }\n"
        "  void runOnUiThread(Runnable action) { if (holdUi) uiQueue.add(action); else action.run(); }\n"
        "  void deliverCommunityResult(String detail) { delivered.add(detail); }\n"
        + task + "\n" + release + "\n" + start + "\n" + cancel + COMMUNITY_CANCEL_MAIN + "}\n",
    )

SEAMLESS_FIT_MAIN = r"""
  static int failures;
  static void check(boolean ok, String label) {
    if (!ok) { failures++; System.err.println("FAIL " + label); }
  }
  public static void main(String[] args) {
    // Owner audit of 0.1.13 (TV B): 60 Hz mode, no seamless alternatives, 25 fps content kept 60 Hz.
    check(!fitsSeamlessly(60f, new float[0], 25f), "25 fps on 60 Hz without alternatives");
    check(!fitsSeamlessly(60f, new float[0], 23.976f), "23.976 fps on 60 Hz without alternatives");
    check(fitsSeamlessly(60f, new float[0], 60f), "60 fps on 60 Hz");
    check(fitsSeamlessly(60f, new float[0], 30f), "30 fps on 60 Hz");
    check(fitsSeamlessly(59.94f, new float[0], 29.97f), "29.97 fps on 59.94 Hz");
    check(fitsSeamlessly(60f, new float[] {50f}, 25f), "25 fps with a seamless 50 Hz alternative");
    check(fitsSeamlessly(60f, new float[] {24f}, 23.976f), "23.976 fps with a seamless 24 Hz alternative");
    check(!fitsSeamlessly(60f, new float[] {48f, 90f}, 25f), "25 fps with unrelated alternatives");
    check(!fitsSeamlessly(30f, new float[0], 60f), "60 fps on 30 Hz");
    if (failures > 0) System.exit(1);
    System.out.println("seamless fit: all checks passed");
  }
"""


def run_seamless_fit_test() -> None:
    source = added_source((PATCHES[0],), TARGET)
    body = extract_method(source, "fitsSeamlessly") + "\n" + extract_method(source, "refreshFits")
    run_java_class("SeamlessFitTest", "public class SeamlessFitTest {\n" + body + SEAMLESS_FIT_MAIN + "}\n")


MODE_MAIN = r"""
  static void pick(float fps, int expected, float... rates) {
    int[] ids = new int[rates.length];
    for (int i = 0; i < rates.length; i++) ids[i] = rates[i] == 0f ? 0 : i + 1;
    int id = evenModeId(ids, rates, fps);
    if (id != expected) throw new AssertionError(fps + " fps: mode " + id + ", expected " + expected);
  }
  public static void main(String[] args) {
    float[] tv = {60f, 59.94f, 50f, 30f, 25f, 24f, 23.976f};
    pick(24f, 6, tv);
    pick(23.976f, 7, tv);
    pick(25f, 3, tv);
    pick(30f, 1, tv);
    pick(29.97f, 2, tv);
    pick(24f, 1, 120f, 60f, 144f);
    pick(24f, 3, 120f, 60f, 24f);
    // A TV with one rate, or whose film rates belong to another resolution, has nothing to offer.
    pick(24f, 0, 60f);
    pick(24f, 0, 60f, 0f);
    System.out.println("display mode choice: all checks passed");
  }
"""


def run_display_mode_test() -> None:
    fit = extract_method(added_source((PATCHES[0],), TARGET), "refreshFits")
    source = added_source((MODE_PATCH,), TARGET)
    body = "\n".join([fit, extract_method(source, "evenModeId"), extract_method(source, "unevenness")])
    run_java_class("DisplayModeTest", "public class DisplayModeTest {\n" + body + MODE_MAIN + "}\n")


PIP_MAIN = r"""
  static class Build {
    static class VERSION { static int SDK_INT = 34; }
    static class VERSION_CODES { static final int O = 26; }
  }
  static class PackageManager {
    static final String FEATURE_PICTURE_IN_PICTURE = "pip";
    static boolean feature = true;
    boolean hasSystemFeature(String name) { return feature && name.equals("pip"); }
  }
  PackageManager getPackageManager() { return new PackageManager(); }
  static class LayoutParams { static final int MATCH_PARENT = -1; }
  static class Surface { boolean valid = true; boolean isValid() { return valid; } }
  record Holder(Surface getSurface) {}
  static class View {
    final Holder holder = new Holder(new Surface());
    Holder getHolder() { return holder; }
    void setLayoutParams(android.widget.FrameLayout.LayoutParams p) { bounds = "fill"; }
  }
  static String bounds = "";
  final View mVideoSurfaceView = new View();
  final java.util.List<String> hints = new java.util.ArrayList<>();
  boolean mVireoPlayInPip, mVireoPlayStopping, mVireoPlayFrameRateSeamless;
  float mVireoPlayFrameRate;
  android.graphics.Rect mVireoPlayVideoBounds;
  void runOnUiThread(Runnable work) { work.run(); }
  String applySurfaceFrameRate(Surface s, float fps, boolean seamless, long deadline) {
    hints.add(fps + ":" + seamless);
    return "accepted";
  }
  static void check(boolean ok, String name) { if (!ok) throw new AssertionError(name + ": " + bounds); }
  static void ratio(int w, int h, int n, int d) {
    int[] r = pictureInPictureRatio(w, h);
    check(r[0] == n && r[1] == d, w + "x" + h);
  }
  public static void main(String[] args) {
    ratio(1920, 1080, 1920, 1080);
    ratio(1080, 1920, 1080, 1920);
    ratio(0, 0, 16, 9);
    ratio(3840, 1080, 239, 100);
    ratio(1000, 4000, 100, 239);

    PictureInPictureTest app = new PictureInPictureTest();
    check(app.supportsPictureInPicture(), "supported");
    PackageManager.feature = false;
    check(!app.supportsPictureInPicture(), "feature missing");
    PackageManager.feature = true;
    Build.VERSION.SDK_INT = 25;
    check(!app.supportsPictureInPicture(), "before Android 8");

    app.setVideoSurfaceBounds(0, 0, 1920, 1080);
    check(bounds.equals("0,0,1920,1080"), "full screen");
    app.mVireoPlayFrameRate = 24f;
    app.onPictureInPictureModeChanged(true, null);
    check(bounds.equals("fill"), "video fills the small window");
    check(app.hints.equals(java.util.List.of("0.0:true")), "no refresh rate request over another app");
    // The page lays out for the small window: the video keeps filling it.
    app.setVideoSurfaceBounds(0, 0, 480, 270);
    app.setVideoSurfaceBounds(0, 0, 0, 0);
    check(bounds.equals("fill"), "page layout ignored in the small window");
    app.setVideoSurfaceBounds(0, 10, 1920, 1060);
    // Closing the window stops the activity, which asks for the small window's size.
    app.mVireoPlayStopping = true;
    app.setVideoSurfaceBounds(0, 0, 480, 270);
    app.mVireoPlayStopping = false;
    app.onPictureInPictureModeChanged(false, null);
    check(bounds.equals("0,10,1920,1060"), "player bounds restored");
    check(app.hints.equals(java.util.List.of("0.0:true", "24.0:false")), "refresh rate request restored");
    System.out.println("picture-in-picture: all checks passed");
  }
"""
PIP_DOUBLES = {
    "android/widget/FrameLayout.java": "package android.widget; public class FrameLayout {"
    " public static class LayoutParams { public LayoutParams(int w, int h) {} } }",
    "android/content/res/Configuration.java": "package android.content.res; public class Configuration {}",
    "android/graphics/Rect.java": "package android.graphics; public class Rect { public final int left, top; final int r, b;"
    " public Rect(int l, int t, int right, int bottom) { left = l; top = t; r = right; b = bottom; }"
    " public int width() { return r - left; } public int height() { return b - top; } }",
}


def run_picture_in_picture_test() -> None:
    source = added_source((PIP_PATCH,), TARGET)
    names = ("supportsPictureInPicture", "pictureInPictureRatio", "onPictureInPictureModeChanged", "setVideoSurfaceBounds")
    body = extract_constant(source, "VIREOPLAY_MAX_PIP_RATIO") + "\n"
    body += "\n".join(extract_method(source, name) for name in names)
    java = (
        "class BaseActivity {\n"
        "  public void onPictureInPictureModeChanged(boolean on, android.content.res.Configuration c) {}\n"
        "  public void setVideoSurfaceBounds(int x, int y, int w, int h) {\n"
        '    PictureInPictureTest.bounds = x + "," + y + "," + w + "," + h;\n  }\n}\n'
        "public class PictureInPictureTest extends BaseActivity {\n" + body + PIP_MAIN + "}\n"
    )
    run_java_class("PictureInPictureTest", java, PIP_DOUBLES)



OUTPUT_WATCH_DOUBLES = {
    "android/content/BroadcastReceiver.java": "package android.content; public abstract class BroadcastReceiver {"
    " public abstract void onReceive(Context context, Intent intent); }",
    "android/content/Context.java": "package android.content; public class Context {"
    ' public static final String AUDIO_SERVICE = "audio"; public BroadcastReceiver receiver;'
    " public final android.media.AudioManager audio = new android.media.AudioManager();"
    " public Intent registerReceiver(BroadcastReceiver r, IntentFilter f) { receiver = r; return null; }"
    " public void unregisterReceiver(BroadcastReceiver r) {"
    ' if (receiver != r) throw new AssertionError("not registered"); receiver = null; }'
    " public Object getSystemService(String name) { return audio; } }",
    "android/content/Intent.java": "package android.content; public class Intent { final int state;"
    " public Intent(int state) { this.state = state; }"
    " public String getAction() { return android.media.AudioManager.ACTION_HDMI_AUDIO_PLUG; }"
    " public int getIntExtra(String name, int fallback) { return state; } }",
    "android/content/IntentFilter.java": "package android.content; public class IntentFilter {"
    " public IntentFilter(String action) {} }",
    "android/media/AudioDeviceInfo.java": "package android.media; public class AudioDeviceInfo {"
    " public static final int TYPE_HDMI = 9, TYPE_HDMI_ARC = 10, TYPE_HDMI_EARC = 29; final int type;"
    " public AudioDeviceInfo(int type) { this.type = type; } public int getType() { return type; } }",
    "android/media/AudioManager.java": "package android.media; public class AudioManager {"
    ' public static final String ACTION_HDMI_AUDIO_PLUG = "plug", EXTRA_AUDIO_PLUG_STATE = "state";'
    " public static final int GET_DEVICES_OUTPUTS = 2; public int[] types = {9};"
    " public AudioDeviceInfo[] getDevices(int flags) {"
    " return java.util.Arrays.stream(types).mapToObj(AudioDeviceInfo::new).toArray(AudioDeviceInfo[]::new); } }",
    "android/os/Build.java": "package android.os; public class Build { public static class VERSION {"
    " public static int SDK_INT = 34; } public static class VERSION_CODES { public static final int S = 31; } }",
    "android/os/Looper.java": "package android.os; public class Looper {"
    " public static Looper getMainLooper() { return null; } }",
    "android/os/Handler.java": "package android.os; public class Handler { public static Runnable pending; public static long delay;"
    " public Handler(Looper looper) {}"
    " public boolean postDelayed(Runnable task, long ms) {"
    ' if (pending != null) throw new AssertionError("two timers"); pending = task; delay = ms; return true; }'
    " public void removeCallbacks(Runnable task) { pending = null; }"
    " public static void run() { Runnable task = pending; pending = null; if (task != null) task.run(); } }",
}

OUTPUT_WATCH_MAIN = r"""
import android.content.Context;
import android.content.Intent;
import android.os.Handler;

public class OutputWatchTest {
  static final StringBuilder seen = new StringBuilder();
  static void expect(String want) {
    if (!seen.toString().equals(want)) throw new AssertionError(want + " but " + seen);
    seen.setLength(0);
  }
  static void plug(Context context, int state) { context.receiver.onReceive(context, new Intent(state)); }
  public static void main(String[] args) {
    var context = new Context();
    var watch = new VireoPlayOutputWatch(visible -> seen.append(visible ? '+' : '-'));

    // A TV panel reports no HDMI output; that alone is not a loss.
    watch.start(context, true);
    plug(context, 0);
    Handler.run();
    expect("");

    // A box: a mode change cuts HDMI for a moment, and a TV that is off stays away.
    plug(context, 1);
    plug(context, 0);
    if (Handler.pending == null || Handler.delay != 4000) throw new AssertionError("no wait");
    plug(context, 1);
    if (Handler.pending != null) throw new AssertionError("timer left");
    plug(context, 0);
    plug(context, 0);
    Handler.run();
    expect("-");
    watch.onDisplay(true);
    expect("");
    plug(context, 1);
    expect("+");

    // A sound bar on the return channel of a TV can go away while the picture stays.
    context.audio.types = new int[] {2, 10};
    plug(context, 1);
    plug(context, 0);
    Handler.run();
    expect("");

    // The display, on any device.
    watch.onDisplay(false);
    Handler.run();
    expect("-");
    watch.onDisplay(true);
    expect("+");
    watch.onDisplay(false);
    watch.stop();
    Handler.run();
    expect("");
    if (context.receiver != null) throw new AssertionError("receiver left");
    watch.stop();
    watch.start(context, false);
    Handler.run();
    expect("-");
  }
}
"""


def run_output_watch_test() -> None:
    source = added_source((OUTPUT_WATCH_PATCH,), OUTPUT_WATCH_TARGET).replace("package dev.cobalt.coat;", "", 1)
    doubles = OUTPUT_WATCH_DOUBLES | {"VireoPlayOutputWatch.java": source}
    run_java_class("OutputWatchTest", OUTPUT_WATCH_MAIN, doubles)


def run_vsync_test() -> None:
    source = added_source((VSYNC_PATCH,), VSYNC_TARGET, ("+", " "))
    # A listener earlier in the file names the method too.
    source = source[source.index("  private void updateVsyncDuration") :]
    run_java_class("VsyncTest", "public class VsyncTest {\n" + extract_method(source, "updateVsyncDuration") + r"""
  static final long NANOS_PER_SECOND = 1000000000L;
  static double rate = 60;
  static class DisplayUtil { static double getDefaultDisplayRefreshRate() { return rate; } }
  static class Sampler { int samples; void resample() { samples++; } }
  final Sampler mVsyncSampler = new Sampler();
  long mVsyncDurationNs = 16666666;
  boolean mVsyncChanged;
  void expect(long duration, boolean changed, int samples) {
    if (mVsyncDurationNs != duration || mVsyncChanged != changed || mVsyncSampler.samples != samples) {
      throw new AssertionError(mVsyncDurationNs + " " + mVsyncChanged + " " + mVsyncSampler.samples);
    }
  }
  public static void main(String[] args) {
    var helper = new VsyncTest();
    helper.updateVsyncDuration();
    helper.expect(16666666, false, 0);
    rate = -1;
    helper.updateVsyncDuration();
    helper.expect(16666666, false, 0);
    rate = 24;
    helper.updateVsyncDuration();
    helper.updateVsyncDuration();
    helper.expect(41666666, true, 1);
  }
}
""")


if __name__ == "__main__":
    main()
