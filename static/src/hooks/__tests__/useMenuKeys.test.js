import { describe, expect, it } from "vitest";
import { menuStep } from "../useMenuKeys.js";

describe("menuStep", () => {
  it("moves one item at a time, and round at both ends", () => {
    expect(menuStep("ArrowDown", 0, 3)).toBe(1);
    expect(menuStep("ArrowDown", 2, 3)).toBe(0);
    expect(menuStep("ArrowUp", 1, 3)).toBe(0);
    expect(menuStep("ArrowUp", 0, 3)).toBe(2);
  });

  it("starts at an end when no item has the focus", () => {
    expect(menuStep("ArrowDown", -1, 3)).toBe(0);
    expect(menuStep("ArrowUp", -1, 3)).toBe(2);
  });

  it("jumps with Home and End, and leaves other keys alone", () => {
    expect(menuStep("Home", 2, 3)).toBe(0);
    expect(menuStep("End", 0, 3)).toBe(2);
    expect(menuStep("Enter", 1, 3)).toBeNull();
  });
});
