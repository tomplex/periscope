// The lean layout's panels are transient: lean never writes the classic
// layout's rail_hidden / side_hidden prefs, which another tab may hold.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { setPanelHidden } = vi.hoisted(() => ({ setPanelHidden: vi.fn() }));
vi.mock("../../prefs.js", () => ({ getPanelHidden: () => false, setPanelHidden, setLastSelected: vi.fn() }));

// LEAN is read once, from the URL, when the module loads.
const load = async (search) => {
  vi.stubGlobal("location", { search });
  vi.resetModules();
  return import("../panels.js");
};

beforeEach(() => setPanelHidden.mockClear());
afterEach(() => vi.unstubAllGlobals());

describe("panels", () => {
  it("opens and closes both panels in lean without writing the prefs", async () => {
    const { LEAN, railHidden, sideHidden, togglePanel, closeLeanRail } = await load("?layout=lean");
    expect(LEAN).toBe(true);
    expect(railHidden.value).toBe(true);
    togglePanel("rail");
    expect(railHidden.value).toBe(false);
    closeLeanRail();
    expect(railHidden.value).toBe(true);
    expect(sideHidden.value).toBe(true);
    togglePanel("side");
    expect(sideHidden.value).toBe(false);
    expect(setPanelHidden).not.toHaveBeenCalled();
  });

  it("closes the lean rail on a pick, the selected pane's too", async () => {
    const { railHidden, togglePanel } = await load("?layout=lean");
    const { selectPane } = await import("../alertFeed.js");
    const w = { pid: "p1" };
    togglePanel("rail");
    selectPane(w);
    expect(railHidden.value).toBe(true);
    togglePanel("rail");
    selectPane(w);
    expect(railHidden.value).toBe(true);
  });

  it("applies the saved layout, unless the URL names one", async () => {
    const plain = await load("");
    plain.applySavedLayout("lean");
    expect(plain.LEAN).toBe(true);
    plain.applySavedLayout("classic");
    expect(plain.LEAN).toBe(false);
    const classic = await load("?layout=classic");
    classic.applySavedLayout("lean");
    expect(classic.LEAN).toBe(false);
    const lean = await load("?layout=lean");
    lean.applySavedLayout(undefined);
    expect(lean.LEAN).toBe(true);
  });

  it("writes the pref in the classic layout", async () => {
    const { LEAN, togglePanel } = await load("");
    expect(LEAN).toBe(false);
    togglePanel("rail");
    expect(setPanelHidden).toHaveBeenCalledWith("rail", true);
  });
});
