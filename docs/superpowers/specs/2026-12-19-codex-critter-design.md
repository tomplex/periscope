# Codex — OpenAI Codex Tamagotchi Critter

**Date:** 2026-12-19
**Status:** Design approved

## Overview

Add **Codex** (`id: "codex"`), a new selectable Tamagotchi critter inspired by the OpenAI Codex terminal orb/badge icon. Codex features an electric cobalt-to-periwinkle ring surrounding a dark terminal visor with luminous ice-white eyes and a gently blinking prompt cursor mouth.

Settings → Tamagotchi sorts critters alphabetically by name, placing **Codex** right between **Clawd** and **Ember**.

## Visual Design

- **Canvas:** `viewBox="0 0 20 20"`, `width="200"`, `height="200"`, `shape-rendering="crispEdges"`, `aria-label="Codex"`.
- **Silhouette & Proportions:**
  - Spans `x = 2..18` (centered at `x = 10`) and `y = 3..17` (`box.h = 14`, scaling to `CRITTER_HEIGHT = 12` at `scale = 0.8571`).
  - **Outer Ring (`y = 3..15`, `x = 3..17`)**: Electric cobalt-to-periwinkle gradient (`#7a9dff` → `#6382ff` → `#4f64ff` → `#3f4ce6` → `#333ec7`) with a soft ice-blue top sheen (`#b4c8ff`, `#9ab5ff`). Smooth round crown (no `hat-hides` needed).
  - **Terminal Visor (`y = 6..13`, `x = 5..15`)**: Deep midnight navy (`#121629`) inset screen framing the eyes and expressions.
  - **Side Arms (`<g class="hold-arms">`)**: Cobalt nubs (`(2, 8.5, 1, 2)` and `(17, 8.5, 1, 2)` in `#3f4ce6`) that tuck away on two-handed controller holds and raise up when celebrating.
  - **Legs (`<g class="legs">`)**: Two deep-cobalt feet (`(6, 15, 2, 2)` and `(12, 15, 2, 2)` in `#333ec7`) that stride inward on walks/runs and hide cleanly on chairs/armchairs (`y = 15` seat line, leaving 1.0 full scene unit of clearance above the game controller).

### Palette

Every fill is a 6-digit hex (`#rrggbb`) for full `hueRotate` friend-tinting compatibility.

| Role | Hex(es) |
| --- | --- |
| Cobalt-to-periwinkle orb ring | `#7a9dff`, `#6382ff`, `#4f64ff`, `#3f4ce6`, `#333ec7` |
| Top arc sheen | `#b4c8ff`, `#9ab5ff` |
| Dark terminal visor | `#121629` |
| Side arms & held limb (`#3f4ce6`), feet (`#333ec7`) | `#3f4ce6`, `#333ec7` |
| Luminous eyes, brows, duty-face `ink` | `#d9e6ff` |
| Calm eye glints | `#ffffff` |
| Calm blinking prompt cursor & cheeks | `#7a9dff` |
| Furious shouting mouth (dark contrast for white gritted teeth) | `#240c14` |
| Furious flickering sparks | `#7a9dff`, `#b4c8ff` |

## Moods & Animations

- **Idle bob (`data-bob`)**: `values="0 0;0 -0.6;0 0"`, `dur="1.2s"`, `calcMode="discrete"`, `data-bob="calm 1.2s · grumpy 0.6s · furious 0.2s"`.
- **Eye blink**: Two `2×2` rects at `(6.5, 7.5)` and `(11.5, 7.5)` filled `#d9e6ff`, blinking every `4.4s` (`height`: `2;2;0.4;2`, `y`: `7.5;7.5;8.5;7.5`, `keyTimes="0;0.91;0.955;1"`).
- **Calm (`mood-calm`)**:
  - Eye glints (`0.7×0.7` in `#ffffff` at `(6.5, 7.5)` and `(11.5, 7.5)` — auto-tagged `role: "glint"`).
  - Blinking prompt cursor mouth (`(8.8, 10.8, 2.4, 0.7)` in `#7a9dff`, animated `opacity` `1;0.25;1`, `dur="1.2s"`, `calcMode="discrete"`).
  - Subtle periwinkle cheeks (`(5.4, 10.2, 1.1, 0.7)` and `(13.5, 10.2, 1.1, 0.7)` in `#7a9dff`, `opacity="0.65"`).
- **Grumpy (`mood-grumpy`)**: Flat brows (`(6, 6.4, 3, 0.7)` and `(11, 6.4, 3, 0.7)`) and flat mouth (`(8.5, 10.6, 3, 0.7)`) in `#d9e6ff`.
- **Furious (`mood-furious`)**:
  - Angled V-brows (`(5.9, 6.2, 1.6, 0.7)`, `(7.5, 6.8, 1.6, 0.7)`, `(10.9, 6.8, 1.6, 0.7)`, `(12.5, 6.2, 1.6, 0.7)`) in `#d9e6ff`.
  - Shouting mouth (`(8.5, 10.1, 3, 1.4)` in `#240c14`, triggering `teethGlyph` gritted white teeth).
  - Four flickering 1×1 sparks (`(1, 4)` and `(18, 12)` in `#7a9dff` pulsing `1;0;1`; `(18, 5)` and `(1, 13)` in `#b4c8ff` pulsing `0;1;0`, `dur="0.3s"`).

## Anchors & Scene Compatibility

- `data-hat="10 3.2 10"` (all hats stay well inside the viewport, including tall party hats and lifted bike helmets; `hat.top = 3.2 < eye.y = 7.5` keeps `sweatGlyph` cleanly below the hat seat).
- `data-neck="13.2 4 16"` (wraps scarf across the lower cobalt rim below the visor).
- `data-limb="arm 17 9 1.2"` and `data-limb-color="#3f4ce6"`.
- Duty faces (`happy`, `x`, `worried`, `down`) use generated glyphs in `ink = "#d9e6ff"`, glowing clearly inside the `#121629` visor.

## Codebase Changes

1. Create `docs/specs/assets/critters/codex.svg`.
2. Append `"codex"` to `CRITTERS` in `build_critters.py` and `TAMA_CRITTERS` in `periscope/routes/prefs.py`, then run `uv run build_critters.py`.
3. Update test assertions in `tests/test_build_critters.py`, `static/src/chrome/__tests__/critters.test.js`, `static/src/chrome/__tests__/critterRender.test.jsx`, `static/src/chrome/__tests__/tamagotchiRender.test.jsx`, and `static/src/overlays/__tests__/tamaPickerRender.test.jsx`.
4. Run `pytest`, `vitest`, `ruff check`, `biome check`, `npm run build`, commit, and run `bin/periscope restart`.
