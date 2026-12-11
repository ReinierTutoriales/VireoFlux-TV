#!/usr/bin/env python3
"""Generates the VireoFlux TV brand assets from one emblem definition.

The emblem (a ring around a V that ends in a play arrow) is defined once below, in the units of
the owner's reference artwork (emblem centre at the origin, outer ring radius 245). Every output
is drawn from that definition, so the launcher icon, the TV banner and the settings panel mark
stay identical. The wordmark is set in Google Sans Flex (SIL OFL 1.1, the pinned upstream file
checked by SHA-256) at weight 700 and converted to outlines; no font ships in the app.

Outputs:
  assets/brand/vireoflux-emblem.svg          emblem on transparent background, 512 x 512
  assets/brand/vireoflux-icon.svg            launcher icon preview (adaptive layers composed)
  assets/brand/vireoflux-banner.svg          TV banner, 320 x 180
  assets/brand/android/...                   Android vector resources (copied into patch 0002)
  modules/interface/flux-brand.ts            emblem path for the settings panel mark
  engine/content-filter/src/settings-brand.png.base64   240 px Settings thumbnail (Pillow)

Android sizes follow the official guidance:
  - Adaptive icon: 108 dp layers; the launcher mask shows the inner 72 dp and keeps a 66 dp
    diameter safe zone. The emblem's outer ring fills that safe zone (diameter 65 dp), so it is
    as large as it can be without being cut by any mask shape.
    https://developer.android.com/develop/ui/views/launch/icon_design_adaptive
  - TV banner: 160 x 90 dp (320 x 180 px at xhdpi) with an opaque background and app name.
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
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from PIL import Image, ImageDraw, ImageOps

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
RING_LIGHT = "#05F1F5"
RING_DEEP = "#006672"
V_LIGHT = "#04EFF4"
V_DEEP = "#006370"
WORD = "#FFFFFF"
BADGE = "#006B73"          # TV badge
BADGE_TEXT = "#FFFFFF"

ICON_DP = 108.0
SAFE_RADIUS_DP = 32.5      # inside the 66 dp safe zone


def fmt(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def circle(cx: float, cy: float, r: float) -> str:
    return (f"M{fmt(cx - r)},{fmt(cy)}a{fmt(r)},{fmt(r)} 0 1,0 {fmt(2 * r)},0"
            f"a{fmt(r)},{fmt(r)} 0 1,0 {fmt(-2 * r)},0Z")


def emblem_paths(cx: float, cy: float, outer: float) -> tuple[str, str]:
    """Ring (even-odd) and V path data for an emblem centred at (cx, cy) with ring radius `outer`."""
    s = outer / RING_OUTER
    ring = circle(cx, cy, outer) + circle(cx, cy, RING_INNER * s)
    pts = [(cx + x * s, cy + y * s) for x, y in V_POINTS]
    v = "M" + "L".join(f"{fmt(x)},{fmt(y)}" for x, y in pts) + "Z"
    return ring, v


def load_font(path: pathlib.Path) -> TTFont:
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != FONT_SHA256:
        sys.exit(f"font sha256 {digest} != pinned {FONT_SHA256}")
    return instancer.instantiateVariableFont(TTFont(io.BytesIO(data)), FONT_AXES)


def text_path(font: TTFont, text: str, x: float, baseline: float, size: float) -> tuple[str, float]:
    """Outline path of `text` at `size` px from (x, baseline), and its advance width."""
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    scale = size / font["head"].unitsPerEm
    parts = []
    pen_x = 0.0
    for char in text:
        name = cmap[ord(char)]
        pen = SVGPathPen(glyphs, ntos=fmt)
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x + pen_x * scale, baseline)))
        parts.append(pen.getCommands())
        pen_x += glyphs[name].width
    return "".join(parts), pen_x * scale


def cap_height(font: TTFont, size: float) -> float:
    return font["OS/2"].sCapHeight * size / font["head"].unitsPerEm


# --- SVG -------------------------------------------------------------------------------------

def svg_gradients(prefix: str, x0: float, y0: float, x1: float, y1: float) -> str:
    return (
        f'<linearGradient id="{prefix}ring" gradientUnits="userSpaceOnUse" x1="{fmt(x0)}" y1="{fmt(y0)}" '
        f'x2="{fmt(x1)}" y2="{fmt(y1)}"><stop offset="0" stop-color="{RING_LIGHT}"/>'
        f'<stop offset="1" stop-color="{RING_DEEP}"/></linearGradient>'
        f'<linearGradient id="{prefix}v" gradientUnits="userSpaceOnUse" x1="{fmt(x0)}" y1="{fmt(y0)}" '
        f'x2="{fmt(x1)}" y2="{fmt(y1)}"><stop offset="0" stop-color="{V_LIGHT}"/>'
        f'<stop offset="1" stop-color="{V_DEEP}"/></linearGradient>'
    )


def svg_emblem(prefix: str, cx: float, cy: float, outer: float) -> str:
    ring, v = emblem_paths(cx, cy, outer)
    return (f'<path fill="url(#{prefix}ring)" fill-rule="evenodd" d="{ring}"/>'
            f'<path fill="url(#{prefix}v)" d="{v}"/>')


def emblem_svg() -> str:
    c, r = 256.0, 250.0
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
            f'<defs>{svg_gradients("e", c - r, c - r, c + r, c + r)}</defs>'
            f'{svg_emblem("e", c, c, r)}</svg>\n')


def icon_svg() -> str:
    c, r = ICON_DP / 2, SAFE_RADIUS_DP
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72">'
            f'<defs>{svg_gradients("i", c - r, c - r, c + r, c + r)}</defs>'
            f'<rect x="0" y="0" width="108" height="108" fill="{NIGHT}"/>'
            f'{svg_emblem("i", c, c, r)}</svg>\n')


class Banner:
    """Banner viewport (320 x 180): emblem on the left, wordmark and TV badge on the right."""

    def __init__(self, font: TTFont) -> None:
        self.cx, self.cy, self.r = 59.0, 90.0, 43.0
        x = self.cx + self.r + 5
        # The wordmark fills the space to the right margin (16 dp), at most 56 dp tall.
        _, unit_width = text_path(font, "ireoFlux", 0, 0, 1.0)
        size = min(56.0, (320 - 16 - x) / unit_width)
        cap = cap_height(font, size)
        badge_size = 20.0
        badge_cap = cap_height(font, badge_size)
        badge_h = badge_cap + 12
        gap = 10.0
        top = self.cy - (cap + gap + badge_h) / 2
        baseline = top + cap
        self.word, width = text_path(font, "ireoFlux", x, baseline, size)
        _, tv_width = text_path(font, "TV", 0, 0, badge_size)
        badge_w = tv_width + 22
        self.badge = (x + (width - badge_w) / 2, baseline + gap, badge_w, badge_h)
        self.tv, _ = text_path(font, "TV", self.badge[0] + 11, self.badge[1] + 6 + badge_cap, badge_size)
        if x + width > 304:
            sys.exit(f"banner wordmark too wide: ends at {x + width:.1f} dp")


def banner_svg(b: Banner) -> str:
    bx, by, bw, bh = b.badge
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">'
            f'<defs>{svg_gradients("b", b.cx - b.r, b.cy - b.r, b.cx + b.r, b.cy + b.r)}</defs>'
            f'<rect width="320" height="180" fill="{NIGHT}"/>'
            f'{svg_emblem("b", b.cx, b.cy, b.r)}'
            f'<path fill="{WORD}" d="{b.word}"/>'
            f'<rect x="{fmt(bx)}" y="{fmt(by)}" width="{fmt(bw)}" height="{fmt(bh)}" rx="{fmt(bh / 2)}" fill="{BADGE}"/>'
            f'<path fill="{BADGE_TEXT}" d="{b.tv}"/></svg>\n')


# --- Android vector drawables ----------------------------------------------------------------

AAPT = 'xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"'
HEADER = ("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
          "<!-- Generated by tooling/build-brand-assets.py. Do not edit. VireoFlux TV brand asset. -->\n")


def vd_linear(x0: float, y0: float, x1: float, y1: float, light: str, deep: str) -> str:
    return (f'        <aapt:attr name="android:fillColor">\n'
            f'            <gradient android:type="linear" android:startX="{fmt(x0)}" android:startY="{fmt(y0)}"\n'
            f'                android:endX="{fmt(x1)}" android:endY="{fmt(y1)}"\n'
            f'                android:startColor="{light}" android:endColor="{deep}" />\n'
            f'        </aapt:attr>\n')


def vd_emblem(cx: float, cy: float, r: float) -> str:
    ring, v = emblem_paths(cx, cy, r)
    x0, y0, x1, y1 = cx - r, cy - r, cx + r, cy + r
    return (f'    <path android:fillType="evenOdd" android:pathData="{ring}">\n'
            f'{vd_linear(x0, y0, x1, y1, RING_LIGHT, RING_DEEP)}    </path>\n'
            f'    <path android:pathData="{v}">\n'
            f'{vd_linear(x0, y0, x1, y1, V_LIGHT, V_DEEP)}    </path>\n')


def vd_open(width: float, height: float, density_scale: float = 1) -> str:
    return (f'<vector {AAPT}\n    android:width="{fmt(width / density_scale)}dp" android:height="{fmt(height / density_scale)}dp"\n'
            f'    android:viewportWidth="{fmt(width)}" android:viewportHeight="{fmt(height)}">\n')


def android_files(b: Banner) -> dict[str, str]:
    c, r = ICON_DP / 2, SAFE_RADIUS_DP
    full = f"M0,0h{fmt(ICON_DP)}v{fmt(ICON_DP)}h{fmt(-ICON_DP)}Z"
    background = (HEADER + vd_open(ICON_DP, ICON_DP)
                  + f'    <path android:fillColor="{NIGHT}" android:pathData="{full}" />\n</vector>\n')
    foreground = HEADER + vd_open(ICON_DP, ICON_DP) + vd_emblem(c, c, r) + "</vector>\n"
    ring, v = emblem_paths(c, c, r)
    monochrome = (HEADER + vd_open(ICON_DP, ICON_DP)
                  + f'    <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="{ring}" />\n'
                  + f'    <path android:fillColor="#FFFFFFFF" android:pathData="{v}" />\n</vector>\n')
    adaptive = (HEADER + '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@drawable/ic_app_background" />\n'
                '    <foreground android:drawable="@drawable/ic_app_foreground" />\n'
                '    <monochrome android:drawable="@drawable/ic_app_monochrome" />\n'
                '</adaptive-icon>\n')
    # Launchers before Android 8.0 show the layers as drawn, full bleed.
    legacy = (HEADER + '<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n'
              '    <item android:drawable="@drawable/ic_app_background" />\n'
              '    <item android:drawable="@drawable/ic_app_foreground" />\n'
              '</layer-list>\n')
    bx, by, bw, bh = b.badge
    pill = (f"M{fmt(bx + bh / 2)},{fmt(by)}h{fmt(bw - bh)}a{fmt(bh / 2)},{fmt(bh / 2)} 0 0,1 0,{fmt(bh)}"
            f"h{fmt(bh - bw)}a{fmt(bh / 2)},{fmt(bh / 2)} 0 0,1 0,{fmt(-bh)}Z")
    banner = (HEADER + vd_open(320, 180, density_scale=2)
              + f'    <path android:fillColor="{NIGHT}" android:pathData="M0,0h320v180h-320Z" />\n'
              + vd_emblem(b.cx, b.cy, b.r)
              + f'    <path android:fillColor="{WORD}" android:pathData="{b.word}" />\n'
              + f'    <path android:fillColor="{BADGE}" android:pathData="{pill}" />\n'
              + f'    <path android:fillColor="{BADGE_TEXT}" android:pathData="{b.tv}" />\n</vector>\n')
    return {
        "mipmap-anydpi-v26/ic_app.xml": adaptive,
        "mipmap/ic_app.xml": legacy,
        "drawable/ic_app_background.xml": background,
        "drawable/ic_app_foreground.xml": foreground,
        "drawable/ic_app_monochrome.xml": monochrome,
        "drawable/app_banner.xml": banner,
    }


def brand_ts() -> str:
    ring, v = emblem_paths(12, 12, 11.5)
    return ("// Generated by tooling/build-brand-assets.py. Do not edit.\n"
            "// VireoFlux TV emblem on a 24 x 24 viewBox: the ring (even-odd) and the V.\n"
            f"export const FLUX_EMBLEM_RING = '{ring}';\n"
            f"export const FLUX_EMBLEM_V = '{v}';\n")


def settings_thumbnail() -> str:
    size, centre, radius = 480, 240, 216
    image = Image.new("RGBA", (size, size))
    ring = Image.new("L", image.size)
    draw = ImageDraw.Draw(ring)
    inner = round(radius * RING_INNER / RING_OUTER)
    draw.ellipse((centre - radius, centre - radius, centre + radius, centre + radius), fill=255)
    draw.ellipse((centre - inner, centre - inner, centre + inner, centre + inner), fill=0)
    play = Image.new("L", image.size)
    scale = radius / RING_OUTER
    ImageDraw.Draw(play).polygon(
        [(round(centre + x * scale), round(centre + y * scale)) for x, y in V_POINTS],
        fill=255,
    )
    gradient = Image.frombytes(
        "L", image.size, bytes((x + y) * 255 // (2 * (size - 1)) for y in range(size) for x in range(size)),
    )
    for mask, light, deep in ((ring, RING_LIGHT, RING_DEEP), (play, V_LIGHT, V_DEEP)):
        layer = ImageOps.colorize(gradient, light, deep).convert("RGBA")
        layer.putalpha(mask)
        image.alpha_composite(layer)
    png = io.BytesIO()
    thumbnail = image.resize((240, 240), Image.Resampling.LANCZOS)
    thumbnail.quantize(colors=64, method=Image.Quantize.FASTOCTREE).save(png, format="PNG", optimize=True)
    return base64.b64encode(png.getvalue()).decode()


def outputs(font_path: pathlib.Path) -> dict[pathlib.Path, str]:
    font = load_font(font_path)
    banner = Banner(font)
    files = {
        ROOT / "assets/brand/vireoflux-emblem.svg": emblem_svg(),
        ROOT / "assets/brand/vireoflux-icon.svg": icon_svg(),
        ROOT / "assets/brand/vireoflux-banner.svg": banner_svg(banner),
        ROOT / "modules/interface/flux-brand.ts": brand_ts(),
        ROOT / "engine/content-filter/src/settings-brand.png.base64": settings_thumbnail(),
    }
    for name, text in android_files(banner).items():
        files[ROOT / "assets/brand/android" / name] = text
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
