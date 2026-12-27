"""build_icons.py — isometric periscope icon geometry and committed assets."""

from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

import build_icons

PNG_SIG = b"\x89PNG\r\n\x1a\n"


def _png_ihdr(path: Path) -> tuple[int, int, int, int]:
    data = path.read_bytes()
    assert data[:8] == PNG_SIG, f"{path} is not a PNG"
    length, chunk_type = struct.unpack(">I4s", data[8:16])
    assert chunk_type == b"IHDR" and length == 13
    width, height, bit_depth, color_type = struct.unpack(">IIBB", data[16:26])
    return width, height, bit_depth, color_type


def _png_pixel_rgba(path: Path, x: int, y: int) -> tuple[int, int, int, int]:
    # Minimal stdlib RGBA PNG reader so tests don't require Pillow in the main .venv.
    data = path.read_bytes()
    width, height, bit_depth, color_type = _png_ihdr(path)
    assert bit_depth == 8 and color_type == 6
    idat = bytearray()
    pos = 8
    while pos < len(data):
        length, ctype = struct.unpack(">I4s", data[pos : pos + 8])
        if ctype == b"IDAT":
            idat.extend(data[pos + 8 : pos + 8 + length])
        elif ctype == b"IEND":
            break
        pos += 12 + length
    raw = zlib.decompress(bytes(idat))
    bpp = 4
    stride = width * bpp
    prev = bytearray(stride)
    cur = bytearray(stride)
    for row in range(y + 1):
        off = row * (stride + 1)
        filt = raw[off]
        src = raw[off + 1 : off + 1 + stride]
        for i in range(stride):
            a = cur[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if filt == 0:
                val = src[i]
            elif filt == 1:
                val = (src[i] + a) & 0xFF
            elif filt == 2:
                val = (src[i] + b) & 0xFF
            elif filt == 3:
                val = (src[i] + ((a + b) >> 1)) & 0xFF
            elif filt == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                val = (src[i] + pr) & 0xFF
            else:
                raise AssertionError(f"unsupported PNG filter {filt}")
            cur[i] = val
        prev, cur = cur, prev
    row_bytes = prev
    px = x * bpp
    return (row_bytes[px], row_bytes[px + 1], row_bytes[px + 2], row_bytes[px + 3])


def test_mark_geometry_js_is_fresh():
    # Edit the 3D geometry in build_icons.py without re-running it and the header
    # SVG drifts from the PNG/icns icons: committed JS must match verbatim.
    expected = build_icons.render_mark_geometry_js()
    assert build_icons.OUT_MARK_JS.read_text() == expected, "re-run: uv run build_icons.py"


def test_projected_vertices_stay_in_bounds():
    cases = [
        (build_icons.MASTER, build_icons.ICON_FILL_FRAC, build_icons.ICON_Y_NUDGE, 0.0, 0.0, float(build_icons.MASTER)),
        (
            build_icons.MASTER,
            build_icons.ICON_FILL_FRAC,
            build_icons.ICON_Y_NUDGE,
            build_icons.MACOS_INSET_PCT,
            100.0,
            924.0,
        ),
        (build_icons.TRAY_SIZE, build_icons.TRAY_FILL_FRAC, 0.0, 0.0, 0.0, float(build_icons.TRAY_SIZE)),
        (build_icons.SVG_VIEWBOX, build_icons.SVG_FILL_FRAC, 0.0, 0.0, 0.0, float(build_icons.SVG_VIEWBOX)),
    ]
    for size, fill_frac, y_nudge, inset_pct, lo, hi in cases:
        p = build_icons._projector(size, fill_frac=fill_frac, y_nudge=y_nudge, inset_pct=inset_pct)
        for name, pts in build_icons._polygons(p).items():
            for x, y in pts:
                assert lo <= x <= hi, f"{name} x={x} out of [{lo}, {hi}] for size={size} inset={inset_pct}"
                assert lo <= y <= hi, f"{name} y={y} out of [{lo}, {hi}] for size={size} inset={inset_pct}"


def test_committed_png_dimensions_and_rgba():
    expected: list[tuple[Path, int]] = [
        *((build_icons.STATIC / f"icon-{size}.png", size) for size in build_icons.STATIC_SIZES),
        *((build_icons.TAURI_ICONS / name, size) for name, size in build_icons.TAURI_PNGS),
        (build_icons.TAURI_ICONS / "tray-icon.png", build_icons.TRAY_SIZE),
    ]
    assert len(expected) == 9
    for path, size in expected:
        assert path.is_file(), f"missing {path}"
        w, h, bit_depth, color_type = _png_ihdr(path)
        assert (w, h) == (size, size), f"{path}: expected {size}x{size}, got {w}x{h}"
        assert bit_depth == 8 and color_type == 6, f"{path}: expected 8-bit RGBA"


def test_macos_icons_have_hig_margin_and_static_icons_are_full_bleed():
    # Static web/PWA icons fill the full canvas edge-to-edge (middle of top edge is opaque).
    assert _png_pixel_rgba(build_icons.STATIC / "icon-1024.png", 512, 0)[3] == 255

    # macOS Tauri icons carry Apple's 100/1024 HIG transparent margin around the 824x824 tile.
    tauri_icon = build_icons.TAURI_ICONS / "icon.png"
    assert _png_pixel_rgba(tauri_icon, 256, 0)[3] == 0
    assert _png_pixel_rgba(tauri_icon, 256, 256)[3] == 255


def test_tauri_bundle_icons_exist_and_icns_is_valid():
    conf_path = build_icons.ROOT / "src-tauri" / "tauri.conf.json"
    conf = json.loads(conf_path.read_text())
    for rel in conf["bundle"]["icon"]:
        assert (conf_path.parent / rel).is_file(), f"missing bundle icon {rel}"

    icns_bytes = (build_icons.TAURI_ICONS / "icon.icns").read_bytes()
    assert icns_bytes[:4] == b"icns"
    declared_len = struct.unpack(">I", icns_bytes[4:8])[0]
    assert declared_len == len(icns_bytes)

    chunks = []
    pos = 8
    while pos < len(icns_bytes):
        ctype, clen = struct.unpack(">4sI", icns_bytes[pos : pos + 8])
        assert clen >= 8
        chunks.append((ctype, clen))
        pos += clen
    assert pos == len(icns_bytes)
    assert len(chunks) >= 4
