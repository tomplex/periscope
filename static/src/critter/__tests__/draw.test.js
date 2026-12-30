import { describe, expect, it, test } from "vitest";
import { CRITTERS } from "../../chrome/critters.js";
import { drawParts, LINE_PX, pointAt, stillParts, viewOf } from "../draw.js";

describe("viewOf", () => {
  // The boxes of styles.css. A rail of 300 px leaves 277 px for the wide one.
  const [RAIL, RAIL_WIDE, NARROW, NARROW_WIDE, HEADER, LEAN] = [[170, 120], [277, 120], [136, 96], [232, 96], [51, 36], [40, 28]];

  it("has room for two minis once the box is wide, and for none before", () => {
    expect([RAIL, NARROW, HEADER, LEAN].map(([w, h]) => viewOf(w, h).room)).toEqual([0, 0, 0, 0]);
    expect([RAIL_WIDE, NARROW_WIDE].map(([w, h]) => viewOf(w, h).room)).toEqual([2, 2]);
  });

  it("keeps the critter's size when the box widens", () => {
    expect(viewOf(...RAIL_WIDE).unit).toBe(viewOf(...RAIL).unit);
    expect(viewOf(...NARROW_WIDE).unit).toBe(viewOf(...NARROW).unit);
  });

  it.each([RAIL, RAIL_WIDE, NARROW, NARROW_WIDE])("fits the whole picture above the text line: %i × %i", (w, h) => {
    const { unit, room, left, top } = viewOf(w, h);
    expect(left).toBeGreaterThanOrEqual(-0.01);
    expect(left + (96 + room * 38) * unit).toBeLessThanOrEqual(w);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + 48 * unit).toBeCloseTo(h - LINE_PX);
  });

  it.each([HEADER, LEAN])("shows the whole critter in a small box: %i × %i", (w, h) => {
    const { unit, left, top } = viewOf(w, h);
    expect(left + 18 * unit).toBeGreaterThanOrEqual(0);
    expect(left + 54 * unit).toBeLessThanOrEqual(w);
    expect(top + 48 * unit).toBeCloseTo(h);
  });
});

test("a click on a drawn rectangle is a point in it", () => {
  const view = viewOf(277, 120);
  const filled = [];
  drawParts({ fillRect: (...at) => filled.push(at) }, [[20, 10, 30, 8, "#000"]], view);
  const [[x, y, w, h]] = filled;
  const [across, down] = pointAt(view, x + w / 2, y + h / 2);
  expect(across).toBeCloseTo(35, 0);
  expect(down).toBeCloseTo(14, 0);
});

test("neighbours share an edge at any size", () => {
  const filled = [];
  const ctx = { fillRect: (...at) => filled.push(at) };
  drawParts(ctx, [[0, 0, 1, 1, "#000"], [1, 0, 1, 1, "#000"], [2, 0, 0.1, 1, "#000"]], { unit: 1.37, left: 0.4, top: 0 });
  const [[x0, , w0], [x1, , w1], [x2, , w2]] = filled;
  expect([x0 + w0, x1 + w1]).toEqual([x1, x2]);
  expect(w2).toBe(1); // too thin for a pixel, and still there
});

test("every critter has its own still pictures", () => {
  for (const what of ["stands", "asks", "finished", "failed", "spent"]) {
    const all = CRITTERS.map(({ id }) => JSON.stringify(stillParts(id, what)));
    expect(new Set(all).size, what).toBe(CRITTERS.length);
  }
  const ofScope = ["stands", "asks", "finished", "failed", "spent"].map((what) => JSON.stringify(stillParts("scope", what)));
  expect(new Set(ofScope).size).toBe(5);
});
