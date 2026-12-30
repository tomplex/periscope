# /// script
# requires-python = ">=3.11"
# ///
"""Turn the critter SVGs into the art that the critter's engine draws.

The engine (static/src/critter/engine/critter.ts) moves a critter by itself: its arms, its steps, where it
looks and when it blinks. This takes what is a critter's own out of its SVG (docs/specs/assets/critters/*.svg)
as flat cells: body, feet, eyes, and where its arms begin. The output is committed; re-run after editing
or adding an SVG:

    uv run build_critters.py

What an SVG needs for that, as rects and groups inside one outer <g>:
  - an eye is a rect whose height is animated;
  - <g class="mood-calm"> is on the face, and turns with it. The other mood layers and the faces are left out;
  - <g class="hat-hides"> are ears, horns or an antenna;
  - <g class="legs"> are the legs;
  - <g class="hold-arms"> are side arms, which are left out: the engine draws both arms;
  - data-limb-color on the <svg> is the colour of the arms of a critter with an outline.
"""

from __future__ import annotations

import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / "docs" / "specs" / "assets" / "critters"
OUT = ROOT / "static" / "src" / "critter" / "engine" / "critters.json"

# Clawd is not here: the engine draws him itself. A new critter is an SVG plus a line here, in chrome/critters.js
# and in periscope/routes/prefs.py's TAMA_CRITTERS (tests keep the three in step).
CRITTERS = ["scope", "faradaysie", "octocat", "agy", "codex"]

PAINT = ("fill", "stroke", "stroke-width", "opacity")
LEFT_OUT = {"mood-grumpy", "mood-furious", "face-happy", "face-x", "face-worried", "face-down", "hold-arms"}
# What is on a face and turns with it, by its colour; the calm mood layer is always on it.
FACE_COLORS = {
    "codex": {"#121629"},
    "faradaysie": {"#fcb0d7"},
    "octocat": {"#f4c7ad"},
}
INK = "#1f1e1d"  # the engine's own, for the eyes of someone small
OUTLINED_HAND = "#7d8590"  # a dark critter's hand needs to show on dark screens


def tag(el: ET.Element) -> str:
    return el.tag.rsplit("}", 1)[-1]


def num(s: str) -> float:
    v = float(s)
    return int(v) if v.is_integer() else v  # "11" not "11.0" in the generated JS


def paint(el: ET.Element) -> dict:
    return {k: el.get(k) for k in PAINT if el.get(k) is not None}


def rect_geom(el: ET.Element) -> list[float]:
    return [num(el.get(k, "0")) for k in ("x", "y", "width", "height")]


def inside(r: list[float], box: list[float]) -> bool:
    return r[0] >= box[0] and r[1] >= box[1] and r[0] + r[2] <= box[0] + box[2] and r[1] + r[3] <= box[1] + box[3]


def clean(v: float) -> float:
    """Round off the drift x1 - x0 picks up (1.8 + 16.4 lands a hair short of 18.2); "16" not "16.0"."""
    v = round(v, 4)
    return int(v) if float(v).is_integer() else v


def shade(color: str) -> str:
    # half up: Python's round() goes to even
    return "#" + "".join(f"{math.floor(int(color[i : i + 2], 16) * 0.78 + 0.5):02x}" for i in (1, 3, 5))


def art_of(cid: str) -> dict:
    """A critter as flat cells in sprite units: its body, feet and eyes, and where its arms begin."""
    doc = ET.fromstring(re.sub(r"<metadata>.*?</metadata>", "", (SRC / f"{cid}.svg").read_text(), flags=re.S))
    outer = next(c for c in doc if tag(c) == "g")
    cells, eyes, glints = [], [], []

    def walk(el: ET.Element, inherited: dict, classes: frozenset) -> None:
        style = {**inherited, **paint(el)}
        cls = el.get("class")
        if cls:
            classes = classes | {cls}
        if classes & LEFT_OUT:
            return
        if tag(el) == "g":
            for c in el:
                walk(c, style, classes)
            return
        if tag(el) != "rect":
            return
        x, y, w, h = rect_geom(el)
        fill = style["fill"]
        cell = {"x": x, "y": y, "w": w, "h": h, "fill": fill}
        if any(a.get("attributeName") == "height" for a in el):
            eyes.append(cell)
        elif "mood-calm" in classes and any(inside([x, y, w, h], [e["x"], e["y"], e["w"], e["h"]]) for e in eyes):
            glints.append(cell)
        else:
            if "opacity" in style:
                cell["fill"] += f"{math.floor(float(style['opacity']) * 255 + 0.5):02x}"
            if "stroke" in style:
                cell["line"] = style["stroke"]
            if "hat-hides" in classes:
                cell["ears"] = 1
            elif "mood-calm" in classes or fill in FACE_COLORS.get(cid, ()):
                cell["face"] = 1
            cells.append((cell, classes))

    for c in outer:
        walk(c, {}, frozenset())
    legs = [c for c, classes in cells if "legs" in classes]
    # Clawd's feet are two of these units high, and what is over them belongs to the body.
    low = max(c["y"] + c["h"] for c, _ in cells) - 2
    body = [c for c, _ in cells if not (c in legs and c["y"] >= low)]
    solid = [c for c in body if not c.get("face") and not c.get("ears") and c not in legs]
    cx = (min(c["x"] for c in solid) + max(c["x"] + c["w"] for c in solid)) / 2
    outline = next((c["line"] for c in body if "line" in c), None)

    def arm(side: int) -> dict:
        """Where the body is widest at the height of the arms, and its colour there."""
        out, fill = 0.0, ""
        for c in solid:
            is_there = c["y"] < low - 2 and c["y"] + c["h"] > low - 4 and len(c["fill"]) == 7
            if not is_there or (outline and c["fill"] != doc.get("data-limb-color")):
                continue
            reach = c["x"] + c["w"] - cx if side > 0 else cx - c["x"]
            if reach >= out:
                out, fill = reach, c["fill"]
        return {"out": clean((out - 6) * 2), "fill": fill}

    arms = [arm(-1), arm(1)]
    eye_ink = eyes[0]["fill"]
    feet = [c for c in legs if c["y"] + c["h"] > low]
    art = {
        "cx": clean(cx),
        "low": clean(low),
        "body": [{**c, "h": clean(min(c["h"], low - c["y"]))} if c in legs else c for c in body],
        "feet": [[c for c in feet if c["x"] + c["w"] / 2 < cx], [c for c in feet if c["x"] + c["w"] / 2 >= cx]],
        "eyes": eyes,
        "glints": glints,
        "ink": eye_ink,
        "small": eye_ink if cid == "codex" else INK,  # its visor is darker than the engine's ink
        "arms": arms,
        "hand": OUTLINED_HAND if outline else shade(arms[1]["fill"]),
    }
    if outline:
        art["line"] = outline
    return art


def render() -> str:
    """critters.json as it should be committed."""
    return json.dumps({cid: art_of(cid) for cid in sorted(CRITTERS)}, separators=(",", ":")) + "\n"


def main() -> int:
    OUT.write_text(render())
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
