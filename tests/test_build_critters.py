"""build_critters.py — the critter SVGs → the art of the critter's engine."""

import json

import pytest

import build_critters


def test_committed_output_is_fresh():
    # Edit an SVG (or the script) without re-running it and the critter shows
    # stale art: the committed file must be exactly what the script writes.
    assert build_critters.OUT.read_text() == build_critters.render(), "re-run: uv run build_critters.py"


@pytest.mark.parametrize("cid", build_critters.CRITTERS)
def test_every_critter_has_what_the_engine_moves(cid):
    art = json.loads(build_critters.OUT.read_text())[cid]
    assert len(art["eyes"]) == 2
    assert all(art["feet"]), "a foot on each side"
    assert [bool(arm["fill"]) for arm in art["arms"]] == [True, True]


SVG = """<svg xmlns="http://www.w3.org/2000/svg" {attrs}><style/><g>
  <g class="hat-hides"><rect x="5" y="2" width="2" height="4" fill="#111111"/></g>
  <rect x="4" y="6" width="12" height="10" fill="#222222"/>
  <rect x="6" y="8" width="2" height="2" fill="#333333"><animate attributeName="{eye}" values="2;0.4"/></rect>
  <rect x="12" y="8" width="2" height="2" fill="#333333"><animate attributeName="{eye}" values="2;0.4"/></rect>
  {lids}
  <g class="mood-calm"><rect x="6" y="8" width="1" height="1" fill="#ffffff"/><rect x="9" y="12" width="2" height="1" fill="#444444"/></g>
  <g class="mood-furious"><rect x="0" y="0" width="1" height="1" fill="#ff0000"/></g>
  <g class="face-happy"><rect x="0" y="0" width="1" height="1" fill="#ff0000"/></g>
  <g class="hold-arms"><rect x="1" y="9" width="2" height="4" fill="#ff0000"/></g>
  <g class="hold-rest"><rect x="16" y="9" width="3" height="1" fill="#555555"/></g>
  <g class="legs"><rect x="5" y="15" width="2" height="3" fill="#666666"/><rect x="13" y="15" width="2" height="3" fill="#666666"/></g>
</g></svg>"""
LID = '<rect x="{x}" y="8" width="2" height="0" fill="#222222"><animate attributeName="height" values="0;2;0"/></rect>'


def _art(tmp_path, monkeypatch, attrs="", eye="height", lids=""):
    (tmp_path / "it.svg").write_text(SVG.format(attrs=attrs, eye=eye, lids=lids))
    monkeypatch.setattr(build_critters, "SRC", tmp_path)
    return build_critters.art_of("it")


def _fills(cells):
    return [c["fill"] for c in cells]


def test_takes_an_svg_apart(tmp_path, monkeypatch):
    art = _art(tmp_path, monkeypatch)
    assert (art["cx"], art["low"]) == (10, 16)
    assert _fills(art["eyes"]) == ["#333333"] * 2
    assert _fills(art["glints"]) == ["#ffffff"]
    assert _fills(art["tail"]) == ["#555555"]
    assert [_fills(side) for side in art["feet"]] == [["#666666"], ["#666666"]]
    # Ears, body, mouth, and the part of the legs over the feet. No other mood, no face, no side arm.
    assert _fills(art["body"]) == ["#111111", "#222222", "#444444"] + ["#666666"] * 2
    assert [c for c in art["body"] if c.get("ears")] == [art["body"][0]]
    assert [c for c in art["body"] if c.get("face")] == [art["body"][2]]
    assert art["arms"] == [{"out": 0, "fill": "#222222"}] * 2
    assert "lid" not in art


def test_shuts_the_eyes_that_have_lids_with_them(tmp_path, monkeypatch):
    lids = LID.format(x=6) + LID.format(x=12)
    art = _art(tmp_path, monkeypatch, attrs='data-ink="#abcdef"', eye="x", lids=lids)
    assert art["lid"] == {"w": 2, "h": 2, "fill": "#222222", "at": [[6, 8], [12, 8]]}
    assert art["ink"] == "#abcdef"
