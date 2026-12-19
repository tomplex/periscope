# Agy — Antigravity CLI Tamagotchi Critter

**Date:** 2026-12-19
**Status:** Design approved, ready for spec review

## Overview

Add **Agy** (`id: "agy"`), a new selectable Tamagotchi critter inspired by the Antigravity CLI (`agy`) pixel logo. Agy is a living rainbow "A" prism: the iconic Antigravity pixel "A" arch forms its body and splayed blue legs, paired with detached zero-gravity floating pixel hands and cheerful Periscope expressions.

Agy appears as the 10th option in Settings → Tamagotchi (at the end of the picker, after Octocat). Clawd remains the default.

## Visual Design

- **Canvas:** `viewBox="0 0 20 20"`, `width="200"`, `height="200"`, `shape-rendering="crispEdges"`, `aria-label="Agy"`.
- **Silhouette & Proportions:**
  - Spans `x = 2..18` (centered cleanly at `x = 10`) and `y = 2..17` (`box.h = 15`, scaling cleanly to `CRITTER_HEIGHT = 12` at `scale = 0.8`).
  - **Peak (`y = 2..4`, `<g class="hat-hides">`)**: Pointed orange/coral apex (`#ef8d34` / `#ec6a65`) widening down through gold (`#d1b06b`), chartreuse (`#b7d670`), and warm salmon (`#ef8d68`). Wrapped in `hat-hides` so hats sit flush on row `y = 5` without the apex poking through.
  - **Chest & Face Zone (`y = 5..11`, `x = 4..16`)**: Continuous Antigravity rainbow gradient flowing left-to-right (bright green `#99d56f` → mint `#80d48e` → aqua `#80d4b1` on the left flank; coral `#ec6a65` → rose `#a46385` → violet `#8161d0` → periwinkle `#6886f7` on the right flank), with softly lightened pastel-blended center cells (`#c5e6a6`, `#f7c4ad`, `#f2a2a8`, `#b8ecc4`, `#dce6ff`, `#c9b6f7`, `#a4e4d6`, `#b6ceff`, `#9f9af5`) behind the eyes and mouth so expressions stay sharp at 28px header size.
  - **Splayed Arch Legs (`y = 12..16`, lower legs `y = 14..16` in `<g class="legs">`)**: Open arch cutout under `y = 11` (no pixel between the legs), with upper arch hips (`y = 12..13`) staying on the seated body so Agy keeps its A-arch silhouette on chairs and clears the game controller cleanly (`y = 14` seat line), while the lower legs and splayed feet (`y = 14..16`) are marked `class="legs"` so `strideRoot` steps them 2 units inward on walk/run cycles and seated poses hide them cleanly.
  - **Zero-G Floating Hands (`<g class="hold-arms">`)**: Two detached pixel hands (`x = 2, y = 9.5, w = 1.2, h = 1.5` in `#73adf9` on the left; `x = 16.8, y = 9.5, w = 1.2, h = 1.5` in `#8161d0` on the right) floating 1 unit clear of the body. Because they are in `hold-arms`, two-handed controller poses hide them cleanly and celebration cheers raise each hand in its own color.

### Palette

Every fill is a 6-digit hex (`#rrggbb`) so `hueRotate` tints friend critters completely without leaving untinted patches.

| Role | Hex(es) |
| --- | --- |
| Apex warm gradient | `#ef8d34`, `#ec6a65`, `#ef8d68`, `#d1b06b`, `#b7d670` |
| Left flank (green → sky blue) | `#99d56f`, `#80d48e`, `#80d4b1`, `#73add3`, `#73adf9` |
| Right flank (coral → periwinkle) | `#d96b82`, `#a46385`, `#8161d0`, `#6886d1`, `#6886f7` |
| Softened face-zone & bridge blend | `#c5e6a6`, `#f7c4ad`, `#f2a2a8`, `#b8ecc4`, `#dce6ff`, `#c9b6f7`, `#a4e4d6`, `#b6ceff`, `#9f9af5`, `#7f9df7` |
| Eyes, mouth, brows (`ink`) | `#141829` |
| Calm eye glints | `#ffffff` |
| Calm cheeks (opacity `0.6`) | `#ec6a65` |
| Furious zero-G prism sparks | `#ef8d34`, `#ec6a65`, `#73adf9`, `#8161d0` |

## Moods & Animations

All SMIL animations follow `build_critters.py` conventions so they compile cleanly to CSS keyframes in `static/critters.css` and stop under `prefers-reduced-motion`:

- **Idle bob (`data-bob`)**: `values="0 0;0 -0.6;0 0"`, `dur="1.2s"`, `calcMode="discrete"`, `data-bob="calm 1.2s · grumpy 0.6s · furious 0.2s"` (stripped by `build_critters.py`; driven by scene CSS).
- **Floating hands (`hold-arms`)**: `<animateTransform attributeName="transform" type="translate" values="0 0;0 -0.8;0 0" dur="1.1s" repeatCount="indefinite" calcMode="discrete"/>`.
- **Eye blink**: Two `2×2` rects at `(6.5, 7.5)` and `(11.5, 7.5)` filled `#141829`, blinking every `4.2s` (`height`: `2;2;0.4;2`, `y`: `7.5;7.5;8.5;7.5`, `keyTimes="0;0.91;0.955;1"`).
- **Calm (`mood-calm`)**:
  - Eye glints (`0.7×0.7` in `#ffffff` at `(6.5, 7.5)` and `(11.5, 7.5)` — automatically tagged `role: "glint"` so they hide while sleeping).
  - 3-rect smile (`(8.6, 9.8, 0.7, 0.6)`, `(9.2, 10.3, 1.6, 0.6)`, `(10.7, 9.8, 0.7, 0.6)` in `#141829`).
  - Subtle coral cheeks (`(5.4, 9.8, 1.1, 0.7)` and `(13.5, 9.8, 1.1, 0.7)` in `#ec6a65`, `opacity="0.6"`).
- **Grumpy (`mood-grumpy`)**:
  - Flat heavy brows (`(6, 6.4, 3, 0.7)` and `(11, 6.4, 3, 0.7)`) and flat mouth (`(8.5, 10.2, 3, 0.7)`) in `#141829`.
- **Furious (`mood-furious`)**:
  - Angled V-brows (`(5.9, 6.1, 1.6, 0.7)`, `(7.5, 6.7, 1.6, 0.7)`, `(10.9, 6.7, 1.6, 0.7)`, `(12.5, 6.1, 1.6, 0.7)`) and shouting mouth (`(8.5, 9.6, 3, 1.4)` — meets `w >= 2.4 && h >= 1.2` so `teethGlyph` draws gritted white teeth inside it) in `#141829`.
  - Four flickering 1×1 prism sparks (`(3, 3)` `#ef8d34` and `(18, 12)` `#8161d0` pulsing `1;0;1` over `0.3s`; `(16, 4)` `#ec6a65` and `(1, 13)` `#73adf9` pulsing `0;1;0` over `0.3s`).

## Anchors & Scene Compatibility

Declared on the `<svg>` root:

- `data-hat="10 5 10"`: Centers hats at `x = 10` on the shoulder row `y = 5` at width `10`.
  - Verified against all `HAT_SCENES` (`santa`, `party`, `toque`, `helmet`): lowest `hatTop` is `~6.33 >= 0` (well within the viewport).
  - Verified against `sweatGlyph`: `hat.top = 5 < eye.y = 7.5`, so the worried sweat drop sits cleanly on the face below the hat seat.
- `data-neck="11.2 4 16"`: Wraps the scarf across the full lower arch bridge above the splayed legs.
- `data-limb="arm 16 10 1.2"` and `data-limb-color="#6886f7"`: Extends a periwinkle arm from Agy's right side for held props (`pint`, `mug`, `spoon`, `can`, `leash`) and bass fret reaches.
- Duty faces (`happy`, `x`, `worried`, `down`) use the generated glyphs in `ink = "#141829"` directly over the blinking eye boxes (no custom `face-*` overrides needed).

## Codebase Changes

1. **Source SVG:** Create `docs/specs/assets/critters/agy.svg`.
2. **Sprite compiler:** Append `"agy"` to `CRITTERS` in `build_critters.py` and run `uv run build_critters.py` to regenerate:
   - `static/src/chrome/critterSprites.js`
   - `static/critters.css`
3. **Backend prefs validation:** Append `"agy"` to `TAMA_CRITTERS` in `periscope/routes/prefs.py`.
4. **Frontend bundle:** Run `npm run build` so `static/dist/app.js` includes the updated `critterSprites.js`.
5. **Tests:**
   - `tests/test_build_critters.py`: add `"agy"` to the `hatted` set (`hat-hides`) and `hold_arms` set (`arms`), and add a test confirming Agy's sprite compiles with expected anchors, ink, and 6-digit hex colors.
   - `tests/routes/test_prefs.py`: automatically checks `TAMA_CRITTERS` stays in sync with `build_critters.CRITTERS`; verify `PATCH /api/prefs/ui` accepts `tama_critter: "agy"`.
   - `static/src/chrome/__tests__/critters.test.js`: add `"agy"` to `CRITTERS` order expectation, `LEGGED` list, and side-arm cheer list.
   - `static/src/chrome/__tests__/critterRender.test.jsx`: add `["agy", "eye"]` to the eye-role expectation.
   - `static/src/chrome/__tests__/tamagotchiRender.test.jsx`: add `"agy"` to the `hold-arms` needle map (`<rect x="2" y="9.5"`) and legs-hidden map (`['x="4" y="14"', 'x="15" y="16"']`).
   - `static/src/overlays/__tests__/tamaPickerRender.test.jsx`: update radio/preview count (`9` → `10`), names list, and order assertion to include `"agy"` / `"Agy"`.

## Verification

- `uv run build_critters.py` succeeds without error and `tests/test_build_critters.py` confirms committed outputs are fresh.
- `uv run pytest tests/test_build_critters.py tests/routes/test_prefs.py` passes.
- `npx vitest run static/src/chrome/__tests__/critters.test.js static/src/chrome/__tests__/critterRender.test.jsx static/src/chrome/__tests__/tamagotchiRender.test.jsx static/src/overlays/__tests__/tamaPickerRender.test.jsx` passes.
- `npm run build` succeeds cleanly.
