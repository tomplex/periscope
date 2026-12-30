import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { STILL_OF, snapshotForKind } from "../tamaSnapshot.js";

// A document whose canvas keeps what is painted on it.
function stubCanvas(ctx = {}) {
  const painted = [];
  const canvas = {
    getContext: () => ctx && Object.assign(ctx, { fillRect: (...at) => painted.push([...at, ctx.fillStyle]) }),
    toDataURL: () => "data:image/png;base64,cGljdHVyZQ==",
  };
  vi.stubGlobal("document", { createElement: () => canvas, documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => " #101112" }));
  return { canvas, painted };
}

afterEach(() => {
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
  vi.unstubAllGlobals();
});

describe("snapshotForKind", () => {
  it.each(Object.keys(STILL_OF))("is a picture for %s", (kind) => {
    const { canvas, painted } = stubCanvas();
    expect(snapshotForKind(kind)).toBe("cGljdHVyZQ==");
    expect(painted[0]).toEqual([0, 0, canvas.width, canvas.height, "#101112"]);
    expect(painted.length).toBeGreaterThan(5);
  });

  it("tells a question, an end, a failure and no usage apart", () => {
    const of = (kind) => {
      const { painted } = stubCanvas();
      snapshotForKind(kind);
      return JSON.stringify(painted);
    };
    expect(new Set(["question", "done", "ci_failed", "usage"].map(of)).size).toBe(4);
  });

  it("shows the picked critter", () => {
    const of = (tama_critter) => {
      prefsSignal.value = { ...prefsSignal.value, ui: { tama_critter } };
      const { painted } = stubCanvas();
      snapshotForKind("done");
      return JSON.stringify(painted);
    };
    expect(of("codex")).not.toBe(of("scope"));
    expect(of("codex")).toBe(of("codex"));
  });

  it("is null for a kind without a picture, and without a canvas", () => {
    expect(snapshotForKind("done")).toBeNull(); // no document here
    stubCanvas();
    expect(snapshotForKind("notice")).toBeNull();
    stubCanvas(null);
    expect(snapshotForKind("done")).toBeNull();
  });
});
