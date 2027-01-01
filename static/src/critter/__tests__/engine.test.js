import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { playedBy } from "../engine/critter";
import critters from "../engine/critters.json";
import { CLAY, GREEN } from "../engine/pixels";
import clawdFrames from "./clawdFrames.json";
import { checksum, film, S, seeded } from "./stories";

beforeEach(() => {
  vi.spyOn(Math, "random").mockImplementation(seeded());
  vi.spyOn(Date, "now").mockReturnValue(1.8e12);
});
afterEach(() => {
  vi.restoreAllMocks();
  playedBy("clawd");
});

test.each(Object.keys(clawdFrames))("Clawd is busy-clawd's, frame for frame: %s", (id) => {
  expect(checksum(film(id))).toBe(clawdFrames[id]);
});

test("every story has a checksum", () => {
  expect(Object.keys(S)).toEqual(Object.keys(clawdFrames));
});

describe.each(Object.keys(critters))("%s plays every story", (id) => {
  beforeEach(() => playedBy(id));
  test("without Clawd's body in it, and every rectangle in its place", () => {
    for (const story of Object.keys(S)) {
      for (const parts of film(story, 5)) {
        for (const [x, y, w, h, colour] of parts ?? []) {
          // Screens, a mug and a strip of paper are orange too, but none of them is as large as he or a mini.
          const isClawd = colour === CLAY && w >= 6 && h >= 4;
          if (isClawd || !(w > 0 && h > 0 && Number.isFinite(x + y))) throw new Error(`${story}: ${[x, y, w, h, colour]}`);
        }
      }
    }
  });
});

test("only a critter taller than Clawd shows above his space, whole at the top of a jump", () => {
  const highest = (id) => {
    playedBy(id);
    return Math.min(...film("compact").flatMap((parts) => (parts ?? []).map(([, y]) => y)));
  };
  expect(highest("clawd")).toBeGreaterThanOrEqual(0);
  for (const id of ["faradaysie", "scope"]) expect(highest(id), id).toBeLessThan(-4);
});

test.each(["clawd", ...Object.keys(critters)])("the sprout grows on the head of %s in every frame, not in the air", (id) => {
  playedBy(id);
  film("arrive-sprout").slice(24, 51).forEach((parts, i) => {
    const body = parts.find(([, , w, h]) => w === 24 && h > 4);
    const stem = parts.filter(([, , w, , colour]) => colour === GREEN && w === 2);
    if (!body || stem.length === 0) return; // he is still on his way up, or it is gone
    const [, head] = body;
    const [[x]] = stem;
    const column = parts.filter(([px, , w, , colour]) => colour !== "#00000000" && px < x + 2 && px + w > x);
    const top = Math.min(...stem.filter(([px]) => px === x).map(([, y]) => y));
    let empty = 0;
    for (let y = top; y < head; y += 0.5) if (!column.some(([, py, , h]) => py <= y && py + h > y)) empty += 0.5;
    // Half a unit is the rounding of the original.
    expect(empty, `frame ${i + 24}`).toBeLessThanOrEqual(0.5);
  });
});
