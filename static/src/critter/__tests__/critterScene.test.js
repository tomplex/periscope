// Which session the critter plays. What the canvas shows is checked in the browser.
import { beforeEach, expect, test, vi } from "vitest";
import { critterWords, hearsLook } from "../CritterScene.jsx";
import { openSession } from "../session.js";

vi.mock("../session.js", () => ({
  openSession: vi.fn((look, arrival) => ({ key: look.key, arrival, hears: vi.fn(), close: vi.fn(), words: () => ({ text: look.key, time: "" }) })),
}));

beforeEach(() => {
  openSession.mockClear();
});

test("a pane keeps its session, and another pane gets its own with another arrival", () => {
  hearsLook({ key: "a" });
  hearsLook({ key: "a", now: 1 });
  expect(openSession).toHaveBeenCalledTimes(1);
  const [{ value: first }] = openSession.mock.results;
  expect(first.hears).toHaveBeenCalledWith({ key: "a", now: 1 });
  expect(first.close).not.toHaveBeenCalled();

  hearsLook({ key: "b" });
  expect(first.close).toHaveBeenCalled();
  expect(openSession.mock.results[1].value.arrival).not.toBe(first.arrival);
  expect(critterWords.value.text).toBe("b");
});
