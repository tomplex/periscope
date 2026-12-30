// Draws the engine's rectangles, for the live scene, Settings and the banners.
import { playedBy, setWaitsForYou } from "./engine/critter";
import { begin, hear } from "./engine/motion";
import { HEIGHT, HELPER_WIDTH, WIDTH } from "./engine/scenes";
import { NOBODY } from "./engine/wardrobe";
import { CHOSEN, partsOf, playFrame } from "./play";

export const LINE_PX = 18; // the text line, styles.css .tama-line
const SMALL_PX = 100; // a box up to this wide has no text line and no minis
// At 120 px high two minis fit beside the critter from 276 px on, as in a rail of 300 px.
const UNIT = 1.6 / 120;
// What a small box shows, from left to right: the critter and most of its screen.
const SMALL_FROM = 14;

// How the picture lies in a box, in CSS px: `unit` is one of its units, `left` is where it begins.
export function viewOf(w, h) {
  if (w <= SMALL_PX) {
    const unit = h / HEIGHT;
    return { unit, room: 0, left: -SMALL_FROM * unit, top: 0 };
  }
  const unit = h * UNIT;
  const room = Math.max(0, Math.floor((w / unit - WIDTH) / HELPER_WIDTH + 0.01));
  const spare = w - (WIDTH + room * HELPER_WIDTH) * unit;
  return { unit, room, left: spare - Math.min(spare / 2, 2.4 * unit), top: h - LINE_PX - HEIGHT * unit };
}

// Which point of the picture is `x` and `y` CSS px into the box.
export const pointAt = ({ unit, left, top }, x, y) => [(x - left) / unit, (y - top) / unit];

// Edges go to whole pixels of the canvas, so they stay sharp at any size.
export function drawParts(ctx, parts, { unit, left, top }) {
  for (const [x, y, w, h, colour] of parts) {
    const [x0, y0] = [Math.round(left + x * unit), Math.round(top + y * unit)];
    ctx.fillStyle = colour;
    ctx.fillRect(x0, y0, Math.max(1, Math.round(left + (x + w) * unit) - x0), Math.max(1, Math.round(top + (y + h) * unit) - y0));
  }
}

const START = { act: "idle", task: null, computer: 0, helpers: [], born: 0 };
const STILLS = {
  stands: {},
  asks: { act: "ponder" },
  finished: { act: "done" },
  failed: { act: "command", mishaps: 1 },
  spent: { act: "spent", spent: { how: "slump", isAtDesk: true, from: 0 } },
};
const SETTLES = 60; // frames until it is there, and before a smile is over

// The rectangles of one still picture of a critter.
export function stillParts(critter, what) {
  playedBy(critter);
  setWaitsForYou(what === "asks");
  const live = begin(START, NOBODY, undefined, 0, CHOSEN, 0);
  hear(live, { ...START, ...STILLS[what] });
  const view = { room: 0, isStill: true, now: 0 };
  for (let n = 0; n < SETTLES; n++) playFrame(live, n, view);
  return partsOf(live, view);
}
