#!/usr/bin/env python3
"""Generates the VireoFlux TV brand assets from one emblem definition.

The emblem (a ring around a V that ends in a play arrow) is defined once below, in the units of
the owner's reference artwork (emblem centre at the origin, outer ring radius 245). Every output
is drawn from that definition, so the launcher icon, the TV banner and the settings panel mark
retain the same emblem. The launcher adds the owner-supplied folder silhouette. The wordmark is set in Google Sans Flex (SIL OFL 1.1, the pinned upstream file
checked by SHA-256) at weight 700 and converted to outlines; no font ships in the app.

Outputs:
  assets/brand/vireoflux-emblem.svg          emblem on transparent background, 512 x 512
  assets/brand/vireoflux-icon.svg            legacy launcher preview
  assets/brand/vireoflux-banner.svg          TV banner, 320 x 180
  assets/brand/vireoflux-readme.svg          rounded reference artwork
  assets/brand/android/...                   Android vector resources (copied into patch 0002)
  modules/interface/flux-brand.ts            emblem path for the settings panel mark
  engine/content-filter/src/settings-brand.png.base64   240 px Settings thumbnail (Pillow)

Android sizes follow the official guidance:
  - Adaptive icon: 108 dp layers; the launcher mask shows the inner 72 dp and keeps a 66 dp
    diameter safe zone. The emblem's outer ring fills that safe zone (diameter 65 dp), so it is
    as large as it can be without being cut by any mask shape.
    https://developer.android.com/develop/ui/views/launch/icon_design_adaptive
  - TV banner: 160 x 90 dp (320 x 180 px at xhdpi) with a full-bleed opaque background so launchers
    apply their own rounded corner mask without grey margins.
    https://developer.android.com/design/ui/tv/guides/system/tv-app-icon-guidelines

Usage: python3 tooling/build-brand-assets.py --font GoogleSansFlex[ROND,opsz,slnt,wdth,wght].ttf [--check]
  --font is ofl/googlesansflex from google/fonts at FONT_COMMIT.
With --check nothing is written; the command fails if any output differs from what it would write.
"""

import argparse
import base64
import hashlib
import io
import pathlib
import re
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONT_COMMIT = "1179807583d55291a13604e30b6affd988d08bb4"
FONT_SHA256 = "a9ac770798857d5e8ac593ced42b22e40a7c08cec98319f92b0eccc2783a77ba"
# Text optical size, normal width, no rounding, upright, bold.
FONT_AXES = {"opsz": 24, "wdth": 100, "ROND": 0, "slnt": 0, "wght": 700}

# Emblem, reference units, centre at (0, 0), y down.
RING_OUTER = 245.0
RING_INNER = 200.0
# The V: a long left stroke down to the base, and a right arm ending in a play arrow with a
# triangular notch, clockwise from the top left corner.
V_POINTS = [
    (-117, -128), (-48, -104), (17, 60), (75, -9), (7, -32),
    (39, -68), (149, -29), (-10, 160),
]

# Brand colours, sampled from the reference artwork.
NIGHT = "#000000"
CYAN = "#05F1F5"
WORD = "#FFFFFF"
BADGE = "#008083"
SAFE_RADIUS_DP = 32.5      # inside the 66 dp safe zone


def fmt(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def circle(cx: float, cy: float, r: float, sweep: int = 0) -> str:
    return (f"M{fmt(cx - r)},{fmt(cy)}a{fmt(r)},{fmt(r)} 0 1,{sweep} {fmt(2 * r)},0"
            f"a{fmt(r)},{fmt(r)} 0 1,{sweep} {fmt(-2 * r)},0Z")


def emblem_paths(cx: float, cy: float, outer: float) -> tuple[str, str]:
    """Ring (opposite winding) and V path data for an emblem centred at (cx, cy) with ring radius `outer`."""
    s = outer / RING_OUTER
    ring = circle(cx, cy, outer) + circle(cx, cy, RING_INNER * s, sweep=1)
    pts = [(cx + x * s, cy + y * s) for x, y in V_POINTS]
    v = "M" + "L".join(f"{fmt(x)},{fmt(y)}" for x, y in pts) + "Z"
    return ring, v


def load_font(path: pathlib.Path) -> TTFont:
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != FONT_SHA256:
        sys.exit(f"font sha256 {digest} != pinned {FONT_SHA256}")
    return instancer.instantiateVariableFont(TTFont(io.BytesIO(data)), FONT_AXES)


def text_path(font: TTFont, text: str, x: float, baseline: float, size: float, stretch: float = 1) -> tuple[str, float]:
    """Outline path of `text` at `size` px from (x, baseline), and its advance width."""
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    scale = size / font["head"].unitsPerEm
    parts = []
    pen_x = 0.0
    for char in text:
        name = cmap[ord(char)]
        pen = SVGPathPen(glyphs, ntos=fmt)
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale * stretch, x + pen_x * scale, baseline)))
        parts.append(pen.getCommands())
        pen_x += glyphs[name].width
    return "".join(parts), pen_x * scale


def plate(x: float, y: float, w: float, h: float, r: float) -> str:
    """Absolute endpoints keep opposite corners symmetric after rounding."""
    arc = f"a{fmt(r)},{fmt(r)} 0 0,1 "
    return (f"M{fmt(x+r)},{fmt(y)}H{fmt(x+w-r)}{arc}{fmt(r)},{fmt(r)}"
            f"V{fmt(y+h-r)}{arc}{fmt(-r)},{fmt(r)}H{fmt(x+r)}{arc}{fmt(-r)},{fmt(-r)}"
            f"V{fmt(y+r)}{arc}{fmt(r)},{fmt(-r)}Z")


def svg(view: str, layers: list[tuple[str, str]]) -> str:
    paths = "".join(f'<path fill="{color}" d="{path}"/>' for color, path in layers)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view}">{paths}</svg>\n'


def symbol(cx: float, cy: float, radius: float) -> list[tuple[str, str]]:
    return [(CYAN, path) for path in emblem_paths(cx, cy, radius)]


def artwork(font: TTFont, *, launcher: bool) -> list[tuple[str, str]]:
    # The 1272 x 538 silhouette is centred on (640,360) in the reference.
    # Use one scale for both axes. The TV banner must be full-bleed opaque so launchers
    # apply their own corner mask without showing a grey frame around transparent margins.
    scale = 0.225 if launcher else 1.0
    cx, cy = (160, 90) if launcher else (640, 274)
    if launcher:
        layers = [(NIGHT, "M0,0h320v180h-320Z")]
    else:
        x = cx - 636 * scale
        y = cy - 269 * scale
        layers = [(NIGHT, plate(x, y, 1272 * scale, 538 * scale, 190 * scale))]
    layers += symbol(cx - 372 * scale, cy, 195 * scale)
    _, advance = text_path(font, "ireoFlux", 0, 0, 1)
    word, _ = text_path(font, "ireoFlux", cx - 161 * scale, cy + 30 * scale, 741 * scale / advance, stretch=1.1)
    layers.append((WORD, word))
    # Keep the independent TV identifier in the app. The README shows the supplied caption.
    label, width = ("TV", 244) if launcher else ("android tv", 564)
    center = cx + 187 * scale
    layers.append((BADGE, plate(center - width * scale / 2, cy + 62 * scale,
                                width * scale, 111 * scale, 55.5 * scale)))
    size = 64 * scale * font["head"].unitsPerEm / font["OS/2"].sCapHeight
    _, advance = text_path(font, label, 0, 0, size)
    caption, _ = text_path(font, label, center - advance / 2, cy + 143 * scale, size)
    layers.append((WORD, caption))
    return layers


HEADER = ("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
          "<!-- Generated by tooling/build-brand-assets.py. Do not edit. VireoFlux TV brand asset. -->\n")


def vector(width: int, height: int, layers: list[tuple[str, str]], density: int = 1) -> str:
    paths = "".join(f'    <path android:fillColor="{color}" '
                    f'android:pathData="{path}" />\n' for color, path in layers)
    return (HEADER + '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
            f'    android:width="{width // density}dp" android:height="{height // density}dp"\n'
            f'    android:viewportWidth="{width}" android:viewportHeight="{height}">\n'
            + paths + "</vector>\n")


def folder_icon(cx: float, cy: float, width: float) -> list[tuple[str, str]]:
    """Owner folder reference, uniformly scaled from a 1000 by 880 silhouette."""
    scale = width / 1000
    x, y = cx - width / 2, cy - 440 * scale
    def point(px: float, py: float) -> str:
        return f"{fmt(x + px * scale)},{fmt(y + py * scale)}"
    back = (f"M{point(0, 90)}Q{point(0, 0)} {point(100, 0)}"
            f"H{fmt(x + 330 * scale)}Q{point(370, 0)} {point(400, 40)}"
            f"Q{point(430, 75)} {point(470, 75)}H{fmt(x + 910 * scale)}"
            f"Q{point(1000, 75)} {point(1000, 165)}V{fmt(y + 400 * scale)}"
            f"H{fmt(x)}Z")
    front = plate(x, y + 154 * scale, width, 726 * scale, 110 * scale)
    centre_y = y + 510 * scale
    return [("#0560D8", back), ("#4C9CF7", front),
            (NIGHT, circle(cx, centre_y, 305 * scale)),
            *symbol(cx, centre_y, 305 * scale)]


def android_files(banner: list[tuple[str, str]]) -> dict[str, str]:
    foreground = folder_icon(54, 54, 48)
    adaptive = (HEADER + '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@drawable/ic_app_background" />\n'
                '    <foreground android:drawable="@drawable/ic_app_foreground" />\n'
                '    <monochrome android:drawable="@drawable/ic_app_monochrome" />\n'
                '</adaptive-icon>\n')
    return {
        "mipmap-anydpi-v26/ic_app.xml": adaptive,
        "mipmap/ic_app.xml": vector(48, 48, folder_icon(24, 24, 42)),
        "drawable/ic_app_background.xml": vector(108, 108, [(NIGHT, "M0,0h108v108h-108Z")]),
        "drawable/ic_app_foreground.xml": vector(108, 108, foreground),
        "drawable/ic_app_monochrome.xml": vector(108, 108, [(WORD, path) for _, path in symbol(54, 54, SAFE_RADIUS_DP)]),
        "drawable/app_banner.xml": vector(320, 180, banner, density=2),
    }


def brand_ts() -> str:
    ring, v = emblem_paths(12, 12, 11.5)
    return ("// Generated by tooling/build-brand-assets.py. Do not edit.\n"
            "// VireoFlux TV emblem on a 24 x 24 viewBox: the ring (opposite winding) and the V.\n"
            f"export const FLUX_EMBLEM_RING = '{ring}';\n"
            f"export const FLUX_EMBLEM_V = '{v}';\n")


def settings_thumbnail() -> str:
    # Average 8 x 8 samples per pixel. Only coverage varies along the contour.
    size, centre, radius = 1920, 960, 864
    ring = Image.new("L", (size, size))
    draw = ImageDraw.Draw(ring)
    inner = round(radius * RING_INNER / RING_OUTER)
    draw.ellipse((centre - radius, centre - radius, centre + radius - 1, centre + radius - 1), fill=255)
    draw.ellipse((centre - inner, centre - inner, centre + inner - 1, centre + inner - 1), fill=0)
    scale = radius / RING_OUTER
    draw.polygon(
        [(round(centre + x * scale), round(centre + y * scale)) for x, y in V_POINTS],
        fill=255,
    )
    png = io.BytesIO()
    thumbnail = ring.resize((240, 240), Image.Resampling.BOX)
    thumbnail.putpalette(bytes.fromhex(CYAN[1:]) * 256)
    thumbnail.save(png, format="PNG", transparency=bytes(range(256)), optimize=True)
    return base64.b64encode(png.getvalue()).decode()


def outputs(font_path: pathlib.Path) -> dict[pathlib.Path, str]:
    font = load_font(font_path)
    banner = artwork(font, launcher=True)
    files = {
        ROOT / "assets/brand/vireoflux-emblem.svg": svg("0 0 512 512", symbol(256, 256, 245)),
        ROOT / "assets/brand/vireoflux-icon.svg": svg("0 0 48 48", folder_icon(24, 24, 42)),
        ROOT / "assets/brand/vireoflux-banner.svg": svg("0 0 320 180", banner),
        ROOT / "assets/brand/vireoflux-readme.svg": svg("0 0 1280 548", artwork(font, launcher=False)),
        ROOT / "modules/interface/flux-brand.ts": brand_ts(),
        ROOT / "engine/content-filter/src/settings-brand.png.base64": settings_thumbnail(),
    }
    patch = ROOT / "engine/cobalt/patches/0002-tv-launcher-identity.patch"
    body = patch.read_text(encoding="utf-8")
    for name, text in android_files(banner).items():
        files[ROOT / "assets/brand/android" / name] = text
        # Update only generated new-file hunks. Leave manifest and build edits untouched.
        marker = f"+++ b/cobalt/shell/android/java/res/{name}\n"
        start = body.index(marker) + len(marker)
        end = body.index("diff --git ", start)
        lines = text.splitlines(keepends=True)
        digest = hashlib.sha1(f"blob {len(text.encode())}\0{text}".encode()).hexdigest()
        prefix = re.sub(r"(index 0+\.\.)[a-f0-9]+(?=\n--- /dev/null\n" + re.escape(marker) + r"$)",
                        r"\g<1>" + digest, body[:start])
        body = prefix + f"@@ -0,0 +1,{len(lines)} @@\n" + "".join("+" + line for line in lines) + body[end:]
    files[patch] = body
    return files


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--font", type=pathlib.Path, required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    stale = []
    for path, text in outputs(args.font).items():
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if current == text:
            continue
        if args.check:
            stale.append(str(path.relative_to(ROOT)))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
    if stale:
        print("stale brand assets:", *stale, sep="\n  ")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
