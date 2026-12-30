// The picture of a native macOS notification banner: the picked critter in a still, as a base64
// PNG without the data-URL prefix.
import { drawParts, stillParts } from "../critter/draw.js";
import { getTamaCritter } from "../prefs.js";

const UNIT = 8;
const [WIDTH, HEIGHT] = [68 * UNIT, 48 * UNIT];
// Where the picture begins, in the 96 units of the scene: the critter with most of its screen, or in the middle.
const FROM = { failed: 14, spent: 14 };
const FROM_ALONE = 2;
const DEFAULT_BG = "#282b30";

// Banner kind → still (critter/draw.js). `summary` is what burst.js emits for a grouped burst.
export const STILL_OF = {
  needs_input: "asks",
  question: "asks",
  summary: "asks",
  done: "finished",
  pr_merged: "finished",
  ci_failed: "failed",
  usage: "spent",
};

// Null for a kind without a picture, and where there is no canvas.
export function snapshotForKind(kind) {
  if (!STILL_OF[kind] || typeof document === "undefined") return null;
  const canvas = Object.assign(document.createElement("canvas"), { width: WIDTH, height: HEIGHT });
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-1").trim() || DEFAULT_BG;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const still = STILL_OF[kind];
  drawParts(ctx, stillParts(getTamaCritter(), still), { unit: UNIT, left: -(FROM[still] ?? FROM_ALONE) * UNIT, top: 0 });
  return canvas.toDataURL("image/png").split(",")[1];
}
