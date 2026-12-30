"""build_critters.py — the critter SVGs → committed sprite data + CSS."""

import json
import re
from pathlib import Path

import pytest

import build_critters


def test_committed_output_is_fresh():
    # Edit an SVG (or the script) without re-running it and the header shows
    # stale art: the committed files must be exactly what the script writes.
    js, css = build_critters.render()
    assert build_critters.OUT_JS.read_text() == js, "re-run: uv run build_critters.py"
    assert build_critters.OUT_CSS.read_text() == css, "re-run: uv run build_critters.py"
    assert build_critters.OUT_ART.read_text() == build_critters.render_art(), "re-run: uv run build_critters.py"


def test_every_sprite_shuts_its_eyes():
    js, _ = build_critters.render()
    for cid in build_critters.CRITTERS:
        line = next(ln for ln in js.splitlines() if ln.startswith(f"  {cid}:"))
        assert '"role":"eye"' in line or '"role":"lid"' in line, cid


def test_drops_the_idle_bob_and_converts_the_rest():
    _, css = build_critters.render()
    assert "data-bob" not in css
    assert "@keyframes crit-octocat-1 " in css
    assert "steps(1, end)" in css  # calcMode="discrete"


def test_scope_eye_blink_keyframe_is_exact():
    # A known conversion, pinned so a refactor of the scaling math can't drift silently.
    _, css = build_critters.render()
    assert "96% { transform: translate(0px, 1px) scaleY(0.2); }" in css


def test_octocat_discrete_leg_sway_holds_its_last_frame():
    _, css = build_critters.render()
    start = css.index("@keyframes crit-octocat-1 ")
    rule = css[start : css.index("\n", start)]
    frames = dict(re.findall(r"(\d+)% \{ ([^}]*)\}", rule))
    assert list(frames) == ["0", "25", "50", "75", "100"]
    assert frames["100"] == frames["75"]


def test_glint_role_is_per_critter():
    js, _ = build_critters.render()
    scope_line = next(ln for ln in js.splitlines() if ln.startswith("  scope:"))
    nox_line = next(ln for ln in js.splitlines() if ln.startswith("  nox:"))
    assert '"role":"glint"' in scope_line
    assert '"role":"glint"' not in nox_line


def _svg(tmp_path: Path, body: str, g_attrs: str = "", svg_attrs: str = "") -> Path:
    p = tmp_path / "bad.svg"
    bob = '<animateTransform attributeName="transform" type="translate" values="0 0;0 -1" dur="1s" repeatCount="indefinite" data-bob="x"/>'
    p.write_text(
        f'<svg viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg"{svg_attrs}><g{g_attrs}>{bob}{body}</g></svg>'
    )
    return p


def _sprite(cid: str) -> dict:
    js, _ = build_critters.render()
    line = next(ln for ln in js.splitlines() if ln.startswith(f"  {cid}:"))
    return json.loads(line.split(":", 1)[1].strip().rstrip(","))


# A blinking eye (height dips) and a lid (height grows from 0), as the real SVGs draw them.
EYE = (
    '<rect x="6" y="9" width="2" height="2" fill="#111111">'
    '<animate attributeName="height" values="2;0.4;2" dur="4s" repeatCount="indefinite"/></rect>'
)
EYE_NO_FILL = (
    '<rect x="6" y="9" width="2" height="2">'
    '<animate attributeName="height" values="2;0.4;2" dur="4s" repeatCount="indefinite"/></rect>'
)
EYE_FILL_NONE = (
    '<rect x="6" y="9" width="2" height="2" fill="none">'
    '<animate attributeName="height" values="2;0.4;2" dur="4s" repeatCount="indefinite"/></rect>'
)
LID = (
    '<rect x="6" y="6" width="3" height="0" fill="#222222">'
    '<animate attributeName="height" values="0;3;0" dur="5s" repeatCount="indefinite"/></rect>'
)
BODY = '<rect x="3" y="5" width="14" height="10" fill="#40b8ee"/>'


def test_anchors_list_each_critters_eyes():
    assert _sprite("scope")["anchors"]["eyes"] == [
        {"x": 6, "y": 9, "w": 2, "h": 2, "role": "eye"},
        {"x": 12, "y": 9, "w": 2, "h": 2, "role": "eye"},
    ]
    assert _sprite("nox")["anchors"]["eyes"] == [
        {"x": 6, "y": 6, "w": 3, "h": 3, "role": "lid"},
        {"x": 11, "y": 6, "w": 3, "h": 3, "role": "lid"},
    ]
    for cid in build_critters.CRITTERS:
        assert _sprite(cid)["anchors"]["eyes"], cid


def test_anchors_head_is_the_top_right_of_the_sprite_box():
    # Octocat's always-drawn box is x 3, y 2, w 14, h 16 (critters.test.js pins the same box).
    assert _sprite("octocat")["anchors"]["head"] == {"top": 2, "right": 17}


def test_anchors_head_is_fractional_for_nox():
    # x1 - x0 (1.8 + 16.4) drifts off 18.2 in raw float; clean() rounds it back.
    assert _sprite("nox")["anchors"]["head"] == {"top": 3, "right": 18.2}


def test_mixed_lid_then_eye_keeps_document_order_and_inks_from_the_eye(tmp_path):
    s = build_critters.convert("t", _svg(tmp_path, BODY + LID + EYE), build_critters.Sheet())
    assert s["anchors"]["eyes"] == [
        {"x": 6, "y": 6, "w": 3, "h": 3, "role": "lid"},
        {"x": 6, "y": 9, "w": 2, "h": 2, "role": "eye"},
    ]
    assert s["ink"] == "#111111"


def test_ink_is_the_eye_fill_or_the_declared_colour():
    assert _sprite("scope")["ink"] == "#0f1215"
    assert _sprite("nox")["ink"] == "#c6e05a"
    assert _sprite("agy")["ink"] == "#141829"


def test_faradaysie_paints_only_faradays_brand_colours():
    # Faraday's guidelines fix the Zap's Ultrarose and Supertrope; a near-miss
    # hex reads as off-brand (docs/specs/faradaysie-critter.md's palette table).
    brand = {"#b641ff", "#6d1ba0", "#e4baff", "#240835", "#f72f96", "#fcb0d7"}

    def fills(ns):
        for n in ns:
            if "fill" in n.get("a", {}):
                yield n["a"]["fill"]
            yield from fills(n.get("g", []))

    s = _sprite("faradaysie")
    assert set(fills(s["root"])) == brand | {"#fdfaff"}  # the eyes' glint, the art's one off-palette white
    assert s["limb"]["color"] == "#6d1ba0"


def test_ink_from_an_eye_and_overridden_by_data_ink(tmp_path):
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE), build_critters.Sheet())
    assert s["ink"] == "#111111"
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=' data-ink="#abcdef"'), build_critters.Sheet())
    assert s["ink"] == "#abcdef"


def test_a_lid_critter_must_declare_its_ink(tmp_path):
    with pytest.raises(ValueError, match="data-ink"):
        build_critters.convert("t", _svg(tmp_path, BODY + LID), build_critters.Sheet())
    s = build_critters.convert("t", _svg(tmp_path, BODY + LID, svg_attrs=' data-ink="#c6e05a"'), build_critters.Sheet())
    assert s["ink"] == "#c6e05a"
    assert s["anchors"]["eyes"] == [{"x": 6, "y": 6, "w": 3, "h": 3, "role": "lid"}]


def test_data_ink_must_be_a_hex_colour(tmp_path):
    with pytest.raises(ValueError, match="#rrggbb, got"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=' data-ink="green"'), build_critters.Sheet())


def test_an_eye_painted_by_a_parent_g_raises(tmp_path):
    # node() only ever records paint on the eye's own rect; a parent <g>'s fill never reaches it.
    body = f'<g fill="#123456">{EYE_NO_FILL}</g>'
    with pytest.raises(ValueError, match="data-ink"):
        build_critters.convert("t", _svg(tmp_path, BODY + body), build_critters.Sheet())


def test_a_derived_eye_fill_that_is_not_hex_raises(tmp_path):
    with pytest.raises(ValueError, match="data-ink"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE_FILL_NONE), build_critters.Sheet())


def test_no_eye_or_lid_raises(tmp_path):
    with pytest.raises(ValueError, match="nothing to sit on"):
        build_critters.convert("t", _svg(tmp_path, BODY), build_critters.Sheet())


def test_raises_on_an_element_it_does_not_know(tmp_path):
    with pytest.raises(ValueError, match="circle"):
        build_critters.convert("bad", _svg(tmp_path, '<circle r="1"/>'), build_critters.Sheet())


def test_raises_on_an_attribute_it_does_not_know(tmp_path):
    with pytest.raises(ValueError, match="rx"):
        build_critters.convert(
            "bad", _svg(tmp_path, '<rect x="0" y="0" width="1" height="1" rx="1"/>'), build_critters.Sheet()
        )


@pytest.mark.parametrize(
    "body,match,g_attrs",
    [
        # <rect> may only contain <animate> — stray SMIL on a rect isn't swallowed.
        (
            '<rect><animateTransform attributeName="transform" type="translate" values="0 0;1 0" '
            'dur="1s" repeatCount="indefinite"/></rect>',
            "animateTransform",
            "",
        ),
        ('<rect><set attributeName="fill" to="red"/></rect>', "set", ""),
        # <g> may only animate via a translate <animateTransform> — not a bare <animate>. Pinned to
        # the exact message, not just "animate" (which also matches unrelated messages).
        (
            '<g><animate attributeName="opacity" values="0;1" dur="1s" repeatCount="indefinite"/></g>',
            "may only animate via a translate",
            "",
        ),
        # Timing validation in Anim.__init__.
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5" calcMode="paced" dur="1s" '
            'repeatCount="indefinite"/></rect>',
            "paced",
            "",
        ),
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5" repeatCount="indefinite"/></rect>',
            "dur",
            "",
        ),
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1" dur="1s" repeatCount="indefinite"/></rect>',
            "values",
            "",
        ),
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5;1" keyTimes="0;1" dur="1s" '
            'repeatCount="indefinite"/></rect>',
            "keyTimes",
            "",
        ),
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5;1" keyTimes="0;0.5;0.9" dur="1s" '
            'repeatCount="indefinite"/></rect>',
            "keyTimes",
            "",
        ),
        # keyTimes must be non-decreasing (discrete, so the linear-ends-at-1 rule doesn't interfere).
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5;1" keyTimes="0;0.6;0.4" calcMode="discrete" '
            'dur="1s" repeatCount="indefinite"/></rect>',
            "non-decreasing",
            "",
        ),
        # A height animation outside a mood layer that neither dips nor grows from 0.
        (
            '<rect x="0" y="0" width="1" height="1">'
            '<animate attributeName="height" values="1;3;1" dur="1s" repeatCount="indefinite"/></rect>',
            "neither",
            "",
        ),
        # Static opacity + an opacity animation on the same rect.
        (
            '<rect x="0" y="0" width="1" height="1" opacity="0.5">'
            '<animate attributeName="opacity" values="1;0" dur="1s" repeatCount="indefinite"/></rect>',
            "opacity",
            "",
        ),
        # A translate <animateTransform> value with the wrong arity (not 2 numbers).
        (
            '<g><animateTransform attributeName="transform" type="translate" values="0 0;1" '
            'dur="1s" repeatCount="indefinite"/></g>',
            "exactly 2 numbers",
            "",
        ),
        # Every top-level layer inside a mood group — nothing is ever always drawn.
        (
            '<g class="mood-calm"><rect x="0" y="0" width="1" height="1"/></g>',
            "always drawn",
            "",
        ),
        # Nothing but the idle bob: an empty root.
        ("", "always drawn", ""),
        # The mood is on a nested <g>, not the direct top-level child — the shallow check missed this.
        (
            '<g><g class="mood-calm"><rect x="0" y="0" width="1" height="1"/></g></g>',
            "always drawn",
            "",
        ),
        # An empty <g> with nothing inside it at all.
        ("<g></g>", "always drawn", ""),
        # The outer <g> (holding the data-bob) must itself carry no attributes.
        ("", "no attributes", ' fill="#fff"'),
    ],
)
def test_raises_on_unsupported_input(tmp_path, body, match, g_attrs):
    with pytest.raises(ValueError, match=match):
        build_critters.convert("bad", _svg(tmp_path, body, g_attrs), build_critters.Sheet())


def test_timing_errors_name_the_svg_file(tmp_path):
    # Structural errors already said which file; Anim's didn't. Now every error does.
    body = (
        '<rect x="0" y="0" width="1" height="1">'
        '<animate attributeName="height" values="1;0.5" calcMode="paced" dur="1s" '
        'repeatCount="indefinite"/></rect>'
    )
    with pytest.raises(ValueError, match="bad.svg"):
        build_critters.convert("bad", _svg(tmp_path, body), build_critters.Sheet())


def test_face_layers_are_parsed_out_of_the_drawn_tree(tmp_path):
    face = '<g class="face-happy" fill="#123456"><rect x="1" y="1" width="2" height="1"/></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + face), build_critters.Sheet())
    assert s["faces"] == {"happy": [{"g": [{"r": [1, 1, 2, 1]}], "a": {"fill": "#123456"}}]}
    assert "[1,1,2,1]" not in json.dumps(s["root"], separators=(",", ":"))


def test_no_faces_key_without_face_layers(tmp_path):
    assert "faces" not in build_critters.convert("t", _svg(tmp_path, BODY + EYE), build_critters.Sheet())


@pytest.mark.parametrize(
    "layer,match",
    [
        ('<g class="face-wink"><rect x="1" y="1" width="1" height="1"/></g>', "unknown class 'face-wink'"),
        # A face layer nested inside another group would be drawn all the time instead.
        ('<g><g class="face-happy"><rect x="1" y="1" width="1" height="1"/></g></g>', "directly under"),
        ('<rect class="face-happy" x="1" y="1" width="1" height="1"/>', "must be a <g>"),
        (
            '<g class="face-x"><rect x="1" y="1" width="1" height="1"/></g>'
            '<g class="face-x"><rect x="2" y="2" width="1" height="1"/></g>',
            "twice",
        ),
        # Face art is static — no SMIL, however it's spelled.
        (
            '<g class="face-happy"><animateTransform attributeName="transform" type="translate" '
            'values="0 0;1 0" dur="1s" repeatCount="indefinite"/><rect x="1" y="1" width="1" height="1"/></g>',
            "may only hold",
        ),
        ('<g class="face-happy"><circle r="1"/></g>', "may only hold"),
        (
            '<g class="face-happy"><rect x="1" y="1" width="1" height="1">'
            '<animate attributeName="height" values="1;0.5" dur="1s" repeatCount="indefinite"/></rect></g>',
            "may only hold",
        ),
        # A face always shows over the calm mood — it can't itself be conditioned on one.
        (
            '<g class="face-happy"><g class="mood-grumpy"><rect x="1" y="1" width="1" height="1"/></g></g>',
            "can't hold a mood",
        ),
        # A holding pose hides a resting tail elsewhere on the critter, never inside a duty face.
        (
            '<g class="face-happy"><g class="hold-rest"><rect x="1" y="1" width="1" height="1"/></g></g>',
            "can't hold a hold-rest",
        ),
        ('<g class="face-happy"></g>', "draws nothing"),
    ],
)
def test_raises_on_a_bad_face_layer(tmp_path, layer, match):
    with pytest.raises(ValueError, match=match):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + layer), build_critters.Sheet())


def test_face_art_outside_the_body_never_grows_the_head_anchor(tmp_path):
    # anchors_of walks `root`, which face layers never join — a face can reach past the sprite box.
    base = build_critters.convert("t", _svg(tmp_path, BODY + EYE), build_critters.Sheet())
    face = '<g class="face-happy"><rect x="18" y="0" width="1" height="1"/></g>'
    with_face = build_critters.convert("t", _svg(tmp_path, BODY + EYE + face), build_critters.Sheet())
    assert with_face["anchors"]["head"] == base["anchors"]["head"]


def test_mood_plus_face_layer_alone_still_raises_always_drawn(tmp_path):
    # The face layer never joins `root`, so it can't rescue an SVG that otherwise draws nothing.
    body = '<g class="mood-calm"><rect x="1" y="1" width="1" height="1"/></g>'
    face = '<g class="face-happy"><rect x="2" y="2" width="1" height="1"/></g>'
    with pytest.raises(ValueError, match="always drawn"):
        build_critters.convert("t", _svg(tmp_path, body + face), build_critters.Sheet())


def test_nox_draws_its_own_worried_brows():
    worried = _sprite("nox")["faces"]["worried"]
    assert worried[0]["a"] == {"fill": "#d5d8dc"}
    assert len(worried[0]["g"]) == 4


def test_raises_on_a_stray_top_level_element(tmp_path):
    # _svg nests everything inside the outer <g>; write this one by hand to put a
    # <rect> as a sibling of the outer <g> instead.
    p = tmp_path / "bad.svg"
    p.write_text(
        '<svg viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">'
        '<g><animateTransform attributeName="transform" type="translate" values="0 0;0 -1" '
        'dur="1s" repeatCount="indefinite" data-bob="x"/></g>'
        '<rect x="0" y="0" width="1" height="1"/>'
        "</svg>"
    )
    with pytest.raises(ValueError, match="rect"):
        build_critters.convert("bad", p, build_critters.Sheet())


def test_declared_hat_and_neck_become_anchors(tmp_path):
    s = build_critters.convert(
        "t", _svg(tmp_path, BODY + EYE, svg_attrs=' data-hat="10 4 8" data-neck="12.5 3 17"'), build_critters.Sheet()
    )
    assert s["anchors"]["hat"] == {"cx": 10, "top": 4, "w": 8}
    assert s["anchors"]["neck"] == {"y": 12.5, "x0": 3, "x1": 17}


def test_convert_leaves_undeclared_anchors_out(tmp_path):
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE), build_critters.Sheet())
    assert "hat" not in s["anchors"] and "neck" not in s["anchors"]


@pytest.mark.parametrize(
    "attrs,match",
    [
        (' data-hat="10 4"', "3 numbers"),
        (' data-hat="10 4 wide"', "3 numbers"),
        (' data-hat="10 4 0"', "width"),
        (' data-neck="12 17 3"', "x0"),
        (' data-neck="12 3"', "3 numbers"),
        (' data-neck="12 nan 3"', "numbers|finite"),
        (' data-hat="10 4 inf"', "numbers|finite"),
        (' data-neck="12 5 5"', "x0"),
        (' data-hat="10 4 -2"', "width"),
    ],
)
def test_raises_on_a_malformed_anchor(tmp_path, attrs, match):
    with pytest.raises(ValueError, match=match):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=attrs), build_critters.Sheet())


def test_every_shipped_critter_declares_its_hat_and_neck():
    for cid in build_critters.CRITTERS:
        anchors = _sprite(cid)["anchors"]
        assert "hat" in anchors and "neck" in anchors, cid


def test_render_raises_for_a_critter_without_a_hat_or_neck(tmp_path, monkeypatch):
    _svg(tmp_path, BODY + EYE)  # writes tmp_path/bad.svg, no data-hat / data-neck
    monkeypatch.setattr(build_critters, "SRC", tmp_path)
    monkeypatch.setattr(build_critters, "CRITTERS", ["bad"])
    with pytest.raises(ValueError, match="data-hat"):
        build_critters.render()


def test_a_declared_limb_becomes_sprite_data(tmp_path):
    arm = ' data-limb="arm 17 10.6 1.2" data-limb-color="#2a86b3"'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=arm), build_critters.Sheet())
    assert s["limb"] == {"style": "arm", "root": [17, 10.6], "width": 1.2, "color": "#2a86b3"}
    tail = ' data-limb="tail 15.2 16" data-limb-color="#1a1c20" data-limb-outline="#4a4f57" data-limb-tip="spade"'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=tail), build_critters.Sheet())
    assert s["limb"] == {
        "style": "tail",
        "root": [15.2, 16],
        "width": 1,
        "color": "#1a1c20",
        "outline": "#4a4f57",
        "spade": True,
    }


def test_convert_leaves_an_undeclared_limb_out(tmp_path):
    assert "limb" not in build_critters.convert("t", _svg(tmp_path, BODY + EYE), build_critters.Sheet())


@pytest.mark.parametrize(
    "attrs,match",
    [
        (' data-limb="wing 17 10" data-limb-color="#2a86b3"', "style"),
        (' data-limb="arm 17" data-limb-color="#2a86b3"', "numbers"),
        (' data-limb="arm 17 nan" data-limb-color="#2a86b3"', "numbers"),
        (' data-limb="arm 17 10 0" data-limb-color="#2a86b3"', "width"),
        (' data-limb="arm 17 10"', "data-limb-color"),
        (' data-limb="arm 17 10" data-limb-color="blue"', "data-limb-color"),
        (' data-limb="tail 17 10" data-limb-color="#2a86b3" data-limb-outline="grey"', "must be #rrggbb"),
        (' data-limb="tail 17 10" data-limb-color="#2a86b3" data-limb-tip="claw"', "must be 'spade'"),
        # The outline copy and spade only draw on a tail (limbGlyphs) — an arm or tentacle would drop them.
        (
            ' data-limb="arm 17 10" data-limb-color="#2a86b3" data-limb-tip="spade"',
            "only draw on a tail",
        ),
        (
            ' data-limb="tentacle 17 10" data-limb-color="#2a86b3" data-limb-outline="#000000"',
            "only draw on a tail",
        ),
        # A misspelt data-limb-* attribute is silently ignored otherwise; name the stray instead.
        (
            ' data-limb="arm 17 10" data-limb-color="#2a86b3" data-limb-outlne="#000000"',
            "data-limb-outlne",
        ),
        # An orphan data-limb-* attribute without data-limb does nothing — raise, don't ignore it.
        (' data-limb-color="#2a86b3"', "without data-limb"),
    ],
)
def test_raises_on_a_malformed_limb(tmp_path, attrs, match):
    with pytest.raises(ValueError, match=match):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE, svg_attrs=attrs), build_critters.Sheet())


def test_a_hold_rest_group_is_marked_rest(tmp_path):
    rest = '<g class="hold-rest"><rect x="1" y="1" width="1" height="1"/></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + rest), build_critters.Sheet())
    assert [n for n in s["root"] if n.get("rest")] == [{"g": [{"r": [1, 1, 1, 1]}], "rest": True}]
    with pytest.raises(ValueError, match="hold-rest"):
        build_critters.convert(
            "t",
            _svg(tmp_path, BODY + EYE + '<rect class="hold-rest" x="1" y="1" width="1" height="1"/>'),
            build_critters.Sheet(),
        )


def test_a_hat_hides_group_is_marked_at_any_depth(tmp_path):
    ears = '<g fill="#111111"><g class="hat-hides"><rect x="1" y="1" width="1" height="1"/></g></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + ears), build_critters.Sheet())
    assert {"g": [{"r": [1, 1, 1, 1]}], "hatHides": True} in s["root"][-1]["g"]
    with pytest.raises(ValueError, match="hat-hides"):
        build_critters.convert(
            "t",
            _svg(tmp_path, BODY + EYE + '<rect class="hat-hides" x="1" y="1" width="1" height="1"/>'),
            build_critters.Sheet(),
        )


def _hat_hides(ns):
    return any(n.get("hatHides") or _hat_hides(n.get("g", [])) for n in ns)


def test_a_hat_hides_the_antennas_ears_and_horns_of_the_shipped_critters():
    hatted = {cid for cid in build_critters.CRITTERS if _hat_hides(_sprite(cid)["root"])}
    assert hatted == {"scope", "faradaysie", "nox", "ember", "volt", "octocat", "agy"}


def test_a_hold_arms_group_is_marked_arms(tmp_path):
    arms = '<g class="hold-arms"><rect x="1" y="1" width="1" height="1"/></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + arms), build_critters.Sheet())
    assert [n for n in s["root"] if n.get("arms")] == [{"g": [{"r": [1, 1, 1, 1]}], "arms": True}]
    with pytest.raises(ValueError, match="hold-arms"):
        build_critters.convert(
            "t",
            _svg(tmp_path, BODY + EYE + '<rect class="hold-arms" x="1" y="1" width="1" height="1"/>'),
            build_critters.Sheet(),
        )


def test_a_hold_arms_group_cant_hide_inside_a_face(tmp_path):
    layer = '<g class="face-happy"><g class="hold-arms"><rect x="1" y="1" width="1" height="1"/></g></g>'
    with pytest.raises(ValueError, match="can't hold a hold-arms"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + layer), build_critters.Sheet())


def test_a_legs_group_is_marked_legs(tmp_path):
    legs = '<g class="legs"><rect x="1" y="1" width="1" height="1"/></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + legs), build_critters.Sheet())
    assert [n for n in s["root"] if n.get("legs")] == [{"g": [{"r": [1, 1, 1, 1]}], "legs": True}]
    with pytest.raises(ValueError, match="legs must be a <g>"):
        build_critters.convert(
            "t",
            _svg(tmp_path, BODY + EYE + '<rect class="legs" x="1" y="1" width="1" height="1"/>'),
            build_critters.Sheet(),
        )


def test_a_legs_kept_group_is_marked_legs_and_kept_seated(tmp_path):
    legs = '<g class="legs-kept"><rect x="1" y="1" width="1" height="1"/></g>'
    s = build_critters.convert("t", _svg(tmp_path, BODY + EYE + legs), build_critters.Sheet())
    assert [n for n in s["root"] if n.get("legs")] == [{"g": [{"r": [1, 1, 1, 1]}], "legs": True, "keepSeated": True}]
    with pytest.raises(ValueError, match="legs-kept must be a <g>"):
        build_critters.convert(
            "t",
            _svg(tmp_path, BODY + EYE + '<rect class="legs-kept" x="1" y="1" width="1" height="1"/>'),
            build_critters.Sheet(),
        )


def test_a_legs_group_cant_hide_inside_a_face(tmp_path):
    layer = '<g class="face-happy"><g class="legs"><rect x="1" y="1" width="1" height="1"/></g></g>'
    with pytest.raises(ValueError, match="can't hold a legs —"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + layer), build_critters.Sheet())


def test_a_legs_kept_group_cant_hide_inside_a_face(tmp_path):
    layer = '<g class="face-happy"><g class="legs-kept"><rect x="1" y="1" width="1" height="1"/></g></g>'
    with pytest.raises(ValueError, match="can't hold a legs-kept"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + layer), build_critters.Sheet())


def test_a_nested_legs_group_raises(tmp_path):
    # strideRoot (critters.js) only steps root-level `legs` nodes: one buried inside
    # another <g> would hide seated but never stride.
    nested = '<g><g class="legs"><rect x="1" y="1" width="1" height="1"/></g></g>'
    with pytest.raises(ValueError, match="legs must sit directly under the outer <g>"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + nested), build_critters.Sheet())


def test_a_nested_legs_kept_group_raises(tmp_path):
    nested = '<g><g class="legs-kept"><rect x="1" y="1" width="1" height="1"/></g></g>'
    with pytest.raises(ValueError, match="legs-kept must sit directly under the outer <g>"):
        build_critters.convert("t", _svg(tmp_path, BODY + EYE + nested), build_critters.Sheet())


def _count(ns, key):
    return sum(bool(n.get(key)) + _count(n.get("g", []), key) for n in ns)


def test_only_ember_volt_faradaysie_agy_and_codex_have_one_hold_arms_group():
    for cid in build_critters.CRITTERS:
        s = _sprite(cid)
        assert _count(s["root"], "arms") == (1 if cid in ("ember", "volt", "faradaysie", "agy", "codex") else 0), cid


def test_every_shipped_critter_has_exactly_one_legs_node():
    for cid in build_critters.CRITTERS:
        s = _sprite(cid)
        assert _count(s["root"], "legs") == 1, cid


def test_legs_kept_is_set_for_nox_only_and_legs_are_root_nodes():
    for cid in build_critters.CRITTERS:
        s = _sprite(cid)
        # next() over root (not a recursive search) also proves the legs node sits at the top level.
        legs_node = next((n for n in s["root"] if n.get("legs")), None)
        assert legs_node is not None, cid
        assert legs_node.get("keepSeated", False) == (cid == "nox"), cid


def _rects(ns):
    """Every rect's [x, y, w, h] under `ns`, depth first, mood layers skipped (spriteBox's own rule:
    critters.js never counts a mood layer toward a critter's box)."""
    for n in ns:
        if n.get("mood"):
            continue
        if "r" in n:
            yield n["r"]
        yield from _rects(n.get("g", []))


def _bottom(rs):
    return max(y + h for _, y, _, h in rs)


def test_every_shipped_critters_legs_reach_its_bottom():
    # Pins which group is the legs geometrically, not just that some group
    # carries the flag: a mismarked group (e.g. Ember's horns tagged `legs`
    # instead of its feet) would still satisfy "exactly one legs node" above.
    for cid in build_critters.CRITTERS:
        root = _sprite(cid)["root"]
        legs = next((n for n in root if n.get("legs")), None)
        assert legs is not None, cid
        assert _bottom(_rects([legs])) == _bottom(_rects(root)), cid
        if not legs.get("keepSeated"):
            # placement() seats the body without these legs, so it must end above them.
            assert _bottom(_rects(n for n in root if not n.get("legs"))) < _bottom(_rects(root)), cid


def _rests(ns):
    return sum(bool(n.get("rest")) + _rests(n.get("g", [])) for n in ns)


def test_every_shipped_critter_declares_a_limb_and_only_tails_rest():
    for cid in build_critters.CRITTERS:
        s = _sprite(cid)
        assert "limb" in s, cid
        assert _rests(s["root"]) == (1 if s["limb"]["style"] == "tail" else 0), cid
    assert _sprite("nox")["limb"]["outline"] == "#4a4f57"
    assert _sprite("ember")["limb"]["spade"] is True


def test_render_raises_for_a_critter_without_a_limb(tmp_path, monkeypatch):
    _svg(tmp_path, BODY + EYE, svg_attrs=' data-hat="10 4 8" data-neck="12 3 17"')
    monkeypatch.setattr(build_critters, "SRC", tmp_path)
    monkeypatch.setattr(build_critters, "CRITTERS", ["bad"])
    with pytest.raises(ValueError, match="data-limb"):
        build_critters.render()
