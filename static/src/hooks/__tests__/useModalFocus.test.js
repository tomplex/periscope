import { describe, expect, it } from "vitest";
import { restoreFocusTarget, wrappedStop } from "../useModalFocus.js";

describe("wrappedStop", () => {
  const stops = ["close", "field", "save"];

  it("goes round at both ends", () => {
    expect(wrappedStop(stops, "save", false)).toBe("close");
    expect(wrappedStop(stops, "close", true)).toBe("save");
  });

  it("leaves the steps between them to the browser", () => {
    expect(wrappedStop(stops, "close", false)).toBeNull();
    expect(wrappedStop(stops, "field", true)).toBeNull();
  });

  it("brings the focus in from the card itself, or from a control that went away", () => {
    expect(wrappedStop(stops, "card", false)).toBe("close");
    expect(wrappedStop(stops, "body", true)).toBe("save");
  });
});

describe("restoreFocusTarget", () => {
  it("goes to a visible opener, to the menu's toggle for a hidden one, and nowhere for a removed one", () => {
    const visible = { isConnected: true, closest: () => null };
    expect(restoreFocusTarget(visible)).toBe(visible);

    const toggle = { id: "more-dd-toggle" };
    const hiddenItem = {
      isConnected: true,
      closest: (sel) => (sel === "[hidden]" ? {} : { querySelector: () => toggle }),
    };
    expect(restoreFocusTarget(hiddenItem)).toBe(toggle);

    expect(restoreFocusTarget({ isConnected: false })).toBeNull();
    expect(restoreFocusTarget(null)).toBeNull();
  });
});
