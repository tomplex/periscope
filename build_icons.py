# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=10.0"]
# ///
"""Render periscope's isometric surfacing app icons and inline SVG geometry.

Draws the canonical 3D isometric periscope rising out of an isometric water
surface ring at 4x supersampling, then emits:
- static/icon-{1024,512,192,32}.png (full-bleed PWA manifest + browser favicon)
- src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png + icon.icns (HIG-padded macOS bundle)
- src-tauri/icons/tray-icon.png (44x44 @2x monochrome template for menu bar)
- static/src/chrome/periscopeMarkGeometry.js (projected 24x24 SVG coordinates)

Re-run whenever the mark changes — outputs are committed under static/ and
src-tauri/icons/. Requires macOS `iconutil` for the .icns bundle.

    uv run build_icons.py
"""

from __future__ import annotations

import math
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from PIL import Image

ROOT = Path(__file__).parent
STATIC = ROOT / "static"
TAURI_ICONS = ROOT / "src-tauri" / "icons"
OUT_MARK_JS = STATIC / "src" / "chrome" / "periscopeMarkGeometry.js"

MASTER = 1024
SUPERSAMPLE = 4
RADIUS_PCT = 0.2237  # macOS Big Sur+ app-icon corner ratio.
MACOS_INSET_PCT = 100 / 1024  # Apple HIG: 824x824 rounded tile centered in a 1024x1024 canvas.
SVG_VIEWBOX = 24
SVG_FILL_FRAC = 0.90
ICON_FILL_FRAC = 0.77
ICON_Y_NUDGE = -0.008
TRAY_SIZE = 44
TRAY_FILL_FRAC = 0.84

# Palette grounded in DESIGN.md tokens (--bg-1 slate, --fg-0/--fg-1 planes, --accent Periscope Glass).
BG = "#262a32"
TOP_FACE = "#f5f7fa"
LEFT_FACE = "#c8d0db"
RIGHT_FACE = "#667385"
LENS_FACE = "#40b8ee"
RING_TOP = "#397a9e"
RING_LEFT_RIM = "#27536c"
RING_RIGHT_RIM = "#1d3e52"

# Canonical 3D isometric periscope geometry (shared with PeriscopeMark.jsx via periscopeMarkGeometry.js).
COS30 = math.cos(math.radians(30))
SIN30 = 0.5
OW, IW, RT = 2.45, 1.48, -0.30
X0, X1, X2 = -1.00, 0.22, 1.98
Y0, Y1 = -0.61, 0.61
Z0, Z1, Z2 = -0.10, 2.05, 3.27

# Downstream PNG outputs:
STATIC_SIZES = (MASTER, 512, 192, 32)
TAURI_PNGS: tuple[tuple[str, int], ...] = (
    ("icon.png", 512),
    ("128x128@2x.png", 256),
    ("128x128.png", 128),
    ("32x32.png", 32),
)
ICONSET_SPECS: tuple[tuple[str, int], ...] = (
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
)

Point2D = tuple[float, float]
Point3D = tuple[float, float, float]

_POLYGONS_3D: dict[str, tuple[Point3D, ...]] = {
    "ring_left_rim": ((-OW, OW, 0.0), (OW, OW, 0.0), (OW, OW, RT), (-OW, OW, RT)),
    "ring_right_rim": ((OW, -OW, 0.0), (OW, OW, 0.0), (OW, OW, RT), (OW, -OW, RT)),
    "ring_back_l": ((-OW, -OW, 0.0), (-OW, OW, 0.0), (-IW, IW, 0.0), (-IW, -IW, 0.0)),
    "ring_back_r": ((-OW, -OW, 0.0), (OW, -OW, 0.0), (IW, -IW, 0.0), (-IW, -IW, 0.0)),
    "shaft_right": ((X1, Y0, Z0), (X1, Y1, Z0), (X1, Y1, Z1), (X1, Y0, Z1)),
    "left_gamma": ((X0, Y1, Z0), (X1, Y1, Z0), (X1, Y1, Z1), (X2, Y1, Z1), (X2, Y1, Z2), (X0, Y1, Z2)),
    "top_face": ((X0, Y0, Z2), (X2, Y0, Z2), (X2, Y1, Z2), (X0, Y1, Z2)),
    "lens_face": ((X2, Y0, Z1), (X2, Y1, Z1), (X2, Y1, Z2), (X2, Y0, Z2)),
    "ring_front_l": ((-OW, OW, 0.0), (OW, OW, 0.0), (IW, IW, 0.0), (-IW, IW, 0.0)),
    "ring_front_r": ((OW, -OW, 0.0), (OW, OW, 0.0), (IW, IW, 0.0), (IW, -IW, 0.0)),
}
_RING_OUTER_3D: tuple[Point3D, ...] = ((-OW, -OW, 0.0), (OW, -OW, 0.0), (OW, OW, 0.0), (-OW, OW, 0.0))
_RING_INNER_3D: tuple[Point3D, ...] = ((-IW, -IW, 0.0), (-IW, IW, 0.0), (IW, IW, 0.0), (IW, -IW, 0.0))


def _raw_iso(x: float, y: float, z: float) -> Point2D:
    return ((x - y) * COS30, (x + y) * SIN30 - z)


_RAW_PTS = [_raw_iso(*pt) for pts in _POLYGONS_3D.values() for pt in pts]
_RAW_XS = [pt[0] for pt in _RAW_PTS]
_RAW_YS = [pt[1] for pt in _RAW_PTS]
_SPAN = max(max(_RAW_XS) - min(_RAW_XS), max(_RAW_YS) - min(_RAW_YS))
_CENTER_X = (min(_RAW_XS) + max(_RAW_XS)) / 2
_CENTER_Y = (min(_RAW_YS) + max(_RAW_YS)) / 2


def _projector(
    canvas_size: float,
    *,
    fill_frac: float,
    y_nudge: float = 0.0,
    inset_pct: float = 0.0,
) -> Callable[[float, float, float], Point2D]:
    tile = canvas_size * (1 - 2 * inset_pct)
    scale = (tile * fill_frac) / _SPAN
    ox = canvas_size / 2 - _CENTER_X * scale
    oy = canvas_size / 2 - _CENTER_Y * scale + tile * y_nudge

    def project(x: float, y: float, z: float) -> Point2D:
        rx, ry = _raw_iso(x, y, z)
        return (ox + rx * scale, oy + ry * scale)

    return project


def _polygons(p: Callable[[float, float, float], Point2D]) -> dict[str, list[Point2D]]:
    return {name: [p(*pt) for pt in pts] for name, pts in _POLYGONS_3D.items()}


def _fmt_num(v: float) -> str:
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def _fmt_points(pts: list[Point2D]) -> str:
    return " ".join(f"{_fmt_num(x)},{_fmt_num(y)}" for x, y in pts)


def _fmt_subpath(pts: list[Point2D]) -> str:
    head = f"M{_fmt_num(pts[0][0])} {_fmt_num(pts[0][1])}"
    rest = "".join(f"L{_fmt_num(x)} {_fmt_num(y)}" for x, y in pts[1:])
    return f"{head}{rest}Z"


def render_mark_geometry_js() -> str:
    p = _projector(SVG_VIEWBOX, fill_frac=SVG_FILL_FRAC)
    polys = _polygons(p)
    ring_path = _fmt_subpath([p(*pt) for pt in _RING_OUTER_3D]) + _fmt_subpath([p(*pt) for pt in _RING_INNER_3D])
    lines = [
        "// Generated by build_icons.py — do not edit.",
        "",
        f'export const MARK_VIEWBOX = "0 0 {SVG_VIEWBOX} {SVG_VIEWBOX}";',
        "export const MARK_GEOMETRY = {",
        f'  ringLeftRim: "{_fmt_points(polys["ring_left_rim"])}",',
        f'  ringRightRim: "{_fmt_points(polys["ring_right_rim"])}",',
        f'  ringTopPath: "{ring_path}",',
        f'  shaftRight: "{_fmt_points(polys["shaft_right"])}",',
        f'  leftGamma: "{_fmt_points(polys["left_gamma"])}",',
        f'  topFace: "{_fmt_points(polys["top_face"])}",',
        f'  lensFace: "{_fmt_points(polys["lens_face"])}",',
        "};",
        "",
    ]
    return "\n".join(lines)


def write_mark_geometry_js() -> None:
    OUT_MARK_JS.write_text(render_mark_geometry_js())
    print(f"wrote {OUT_MARK_JS.relative_to(ROOT)}")


def _resized(master: Image.Image, size: int) -> Image.Image:
    from PIL import Image

    return master if size == MASTER else master.resize((size, size), Image.Resampling.LANCZOS)


def render_master(*, inset_pct: float = 0.0) -> Image.Image:
    from PIL import Image, ImageDraw

    size = MASTER * SUPERSAMPLE
    inset = round(size * inset_pct)
    tile = size - 2 * inset
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(
        [(inset, inset), (size - 1 - inset, size - 1 - inset)],
        radius=int(tile * RADIUS_PCT),
        fill=BG,
    )

    polys = _polygons(_projector(size, fill_frac=ICON_FILL_FRAC, y_nudge=ICON_Y_NUDGE, inset_pct=inset_pct))
    draw.polygon(polys["ring_left_rim"], fill=RING_LEFT_RIM)
    draw.polygon(polys["ring_right_rim"], fill=RING_RIGHT_RIM)
    draw.polygon(polys["ring_back_l"], fill=RING_TOP)
    draw.polygon(polys["ring_back_r"], fill=RING_TOP)
    draw.polygon(polys["shaft_right"], fill=RIGHT_FACE)
    draw.polygon(polys["left_gamma"], fill=LEFT_FACE)
    draw.polygon(polys["top_face"], fill=TOP_FACE)
    draw.polygon(polys["lens_face"], fill=LENS_FACE)
    draw.polygon(polys["ring_front_l"], fill=RING_TOP)
    draw.polygon(polys["ring_front_r"], fill=RING_TOP)

    return img.resize((MASTER, MASTER), Image.Resampling.LANCZOS)


def render_tray_icon() -> None:
    from PIL import Image, ImageDraw

    # macOS template images ignore RGB and tint foreground by alpha, so stepped
    # black alpha preserves the 3D facets in both light and dark menu bars.
    size = TRAY_SIZE * SUPERSAMPLE
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    polys = _polygons(_projector(size, fill_frac=TRAY_FILL_FRAC))

    draw.polygon(polys["ring_back_l"], fill=(0, 0, 0, 200))
    draw.polygon(polys["ring_back_r"], fill=(0, 0, 0, 200))
    draw.polygon(polys["shaft_right"], fill=(0, 0, 0, 120))
    draw.polygon(polys["left_gamma"], fill=(0, 0, 0, 185))
    draw.polygon(polys["top_face"], fill=(0, 0, 0, 255))
    draw.polygon(polys["lens_face"], fill=(0, 0, 0, 255))
    draw.polygon(polys["ring_front_l"], fill=(0, 0, 0, 200))
    draw.polygon(polys["ring_front_r"], fill=(0, 0, 0, 200))

    tray = img.resize((TRAY_SIZE, TRAY_SIZE), Image.Resampling.LANCZOS)
    out = TAURI_ICONS / "tray-icon.png"
    tray.save(out)
    print(f"wrote {out.relative_to(ROOT)}")


def save_resized(master: Image.Image, size: int, out: Path) -> None:
    _resized(master, size).save(out)
    print(f"wrote {out.relative_to(ROOT)}")


def build_icns(master: Image.Image) -> None:
    out = TAURI_ICONS / "icon.icns"
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "Periscope.iconset"
        iconset.mkdir()
        for name, size in ICONSET_SPECS:
            _resized(master, size).save(iconset / name)
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(out)], check=True)
    print(f"wrote {out.relative_to(ROOT)}")


def main() -> None:
    web_master = render_master()
    for size in STATIC_SIZES:
        save_resized(web_master, size, STATIC / f"icon-{size}.png")
    macos_master = render_master(inset_pct=MACOS_INSET_PCT)
    for name, size in TAURI_PNGS:
        save_resized(macos_master, size, TAURI_ICONS / name)
    build_icns(macos_master)
    render_tray_icon()
    write_mark_geometry_js()


if __name__ == "__main__":
    main()
