#!/usr/bin/env python3
"""Compiles and checks the video output limits that patch 0008 adds.

The Java performance point check and the C++ display mode fit are copied verbatim from the
patch's hunks. Minimal stand-ins replace the Android and Starboard types they use, so the
test exercises the shipped decision logic, not Android's own PerformancePoint arithmetic.
Requires a JDK (javac and java) and a C++17 compiler (c++) on PATH.
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PATCH = ROOT / "engine/cobalt/patches/0008-video-output-limits.patch"
JAVA_TARGET = "cobalt/android/apk/app/src/main/java/dev/cobalt/media/MediaCodecUtil.java"
CC_TARGET = "starboard/android/shared/media_is_video_supported.cc"


def new_side(target: str) -> str:
    """The patched file as the hunks show it: added and context lines."""
    section = re.search(rf"^diff --git a/{re.escape(target)} .*?(?=^diff --git |\Z)", PATCH.read_text(), re.M | re.S)
    if not section:
        sys.exit(f"{target} not found in {PATCH.name}")
    return "\n".join(
        line[1:]
        for line in section.group(0).splitlines()
        if (line.startswith("+") and not line.startswith("+++")) or line.startswith(" ")
    )


def extract_block(source: str, signature: str) -> str:
    start = source.find(signature)
    if start < 0:
        sys.exit(f"{signature!r} not found")
    depth = 0
    for index in range(source.index("{", start), len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    sys.exit(f"unbalanced braces after {signature!r}")


ANDROID_STUBS = {
    "android/os/Build.java": """package android.os;
public final class Build {
  public static final class VERSION { public static int SDK_INT = 34; }
  public static final class VERSION_CODES { public static final int Q = 29; }
}
""",
    "android/media/MediaCodecInfo.java": """package android.media;
import java.util.List;
public final class MediaCodecInfo {
  public static final class VideoCapabilities {
    public final List<PerformancePoint> points;
    public VideoCapabilities(List<PerformancePoint> points) { this.points = points; }
    public List<PerformancePoint> getSupportedPerformancePoints() { return points; }
    public static final class PerformancePoint {
      final int w, h, fps;
      public PerformancePoint(int w, int h, int fps) { this.w = w; this.h = h; this.fps = fps; }
      public boolean covers(PerformancePoint o) { return o.w <= w && o.h <= h && o.fps <= fps; }
    }
  }
}
""",
}

JAVA_MAIN = r"""
  static int failures = 0;

  static void check(boolean condition, String what) {
    if (!condition) {
      failures++;
      System.err.println("FAIL: " + what);
    }
  }

  static MediaCodecInfo.VideoCapabilities caps(MediaCodecInfo.VideoCapabilities.PerformancePoint... p) {
    return new MediaCodecInfo.VideoCapabilities(p == null ? null : Arrays.asList(p));
  }

  static MediaCodecInfo.VideoCapabilities.PerformancePoint pp(int w, int h, int fps) {
    return new MediaCodecInfo.VideoCapabilities.PerformancePoint(w, h, fps);
  }

  public static void main(String[] args) {
    MediaCodecInfo.VideoCapabilities uhd30 = caps(pp(1920, 1080, 60), pp(3840, 2160, 30));
    check(isCoveredByPerformancePoints(uhd30, 3840, 2160, 30), "4K30 covered");
    check(!isCoveredByPerformancePoints(uhd30, 3840, 2160, 60), "4K60 not covered by 4K30 and 1080p60");
    check(isCoveredByPerformancePoints(uhd30, 1920, 1080, 59.94), "1080p at 59.94 rounds up to 60");
    check(!isCoveredByPerformancePoints(uhd30, 1920, 1080, 60.5), "1080p above 60 not covered");
    check(isCoveredByPerformancePoints(caps((MediaCodecInfo.VideoCapabilities.PerformancePoint[]) null),
        3840, 2160, 60), "no published points keeps the ranges");
    check(isCoveredByPerformancePoints(caps(), 3840, 2160, 60), "empty list keeps the ranges");
    check(isCoveredByPerformancePoints(uhd30, 3840, 2160, 0), "unknown rate keeps the ranges");
    Build.VERSION.SDK_INT = 28;
    check(isCoveredByPerformancePoints(uhd30, 3840, 2160, 60), "before Android 10 keeps the ranges");
    if (failures > 0) {
      System.exit(1);
    }
    System.out.println("video output limits (Java): all checks passed");
  }
"""

CC_PRELUDE = """#include <algorithm>
#include <cstdio>
#include <cstdlib>

struct Size { int width; int height; };
static Size g_mode{1920, 1080};
namespace jni_zero { inline void* AttachCurrentThread() { return nullptr; } }
struct StarboardBridge {
  static StarboardBridge* GetInstance() { static StarboardBridge b; return &b; }
  Size GetDisplayModeSize(void*) const { return g_mode; }
};
"""

CC_MAIN = r"""
static int failures = 0;
static void check(bool ok, const char* what) {
  if (!ok) { ++failures; std::fprintf(stderr, "FAIL: %s\n", what); }
}

int main() {
  g_mode = {1920, 1080};
  check(FitsCurrentDisplayMode(1920, 1080), "1080p on a 1080p mode");
  check(FitsCurrentDisplayMode(1920, 800), "wide 1080p on a 1080p mode");
  check(FitsCurrentDisplayMode(1080, 1920), "vertical 1080p on a 1080p mode");
  check(!FitsCurrentDisplayMode(2560, 1440), "1440p on a 1080p mode");
  check(!FitsCurrentDisplayMode(3840, 2160), "4K on a 1080p mode");
  check(FitsCurrentDisplayMode(0, 0), "unknown frame size");
  check(FitsCurrentDisplayMode(3840, 0), "partly unknown frame size");
  g_mode = {3840, 2160};
  check(FitsCurrentDisplayMode(3840, 2160), "4K on a 4K mode");
  g_mode = {0, 0};
  check(FitsCurrentDisplayMode(7680, 4320), "unknown display mode");
  if (failures) return EXIT_FAILURE;
  std::puts("video output limits (C++): all checks passed");
  return EXIT_SUCCESS;
}
"""


def main() -> None:
    java_src = new_side(JAVA_TARGET)
    method = extract_block(java_src, "static boolean isCoveredByPerformancePoints(")
    cc_src = new_side(CC_TARGET)
    fit = extract_block(cc_src, "bool FitsCurrentDisplayMode(")
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        for name, text in ANDROID_STUBS.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text)
        test = root / "VideoOutputLimitsTest.java"
        test.write_text(
            "import android.media.MediaCodecInfo;\nimport android.os.Build;\nimport java.util.Arrays;\n"
            "import java.util.List;\n\npublic class VideoOutputLimitsTest {\n" + method + "\n" + JAVA_MAIN + "}\n"
        )
        sources = [str(test)] + [str(root / name) for name in ANDROID_STUBS]
        subprocess.run(["javac", "-Xlint:all", "-Werror", "-d", tmp, *sources], check=True)
        subprocess.run(["java", "-cp", tmp, "VideoOutputLimitsTest"], check=True)
        cc = root / "fit.cc"
        cc.write_text(CC_PRELUDE + fit + "\n" + CC_MAIN)
        exe = root / "fit"
        subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-o", str(exe), str(cc)], check=True)
        subprocess.run([str(exe)], check=True)


if __name__ == "__main__":
    main()
