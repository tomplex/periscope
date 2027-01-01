// Mocked at the network boundary: fetch for the boot load, apiCall for the PATCH.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../util.js", () => ({ apiCall: vi.fn() }));
const { apiCall } = await import("../util.js");
const prefs = await import("../prefs.js");

let server;
beforeEach(() => {
  prefs.prefsSignal.value = { loaded: false, ui: {}, windows: {}, commands: [] };
  server = {};
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ ui: { ...server } }) }));
  // The server's top-level merge (store.update_ui), echoed back.
  apiCall.mockImplementation(async (_label, _path, opts) => {
    Object.assign(server, JSON.parse(opts.body));
    return { ok: true, ui: { ...server } };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("notify prefs", () => {
  it("defaults every toggle on", () => {
    expect(prefs.getNotifyPrefs()).toEqual(prefs.NOTIFY_DEFAULTS);
    expect(Object.values(prefs.NOTIFY_DEFAULTS).every(Boolean)).toBe(true);
  });

  it("writes the whole set, so the server's top-level merge keeps the others", async () => {
    await prefs.setNotifyPref("done", false);
    const sent = JSON.parse(apiCall.mock.calls.at(-1)[2].body);
    expect(sent.notify).toEqual({ ...prefs.NOTIFY_DEFAULTS, done: false });
    await prefs.setNotifyPref("usage", false);
    expect(prefs.getNotifyPrefs()).toMatchObject({ done: false, usage: false, ci_failed: true });
  });
});

describe("tab colours", () => {
  const echoColour = async (_label, _path, opts) => ({ ok: true, annotation: { colour: JSON.parse(opts.body).colour || null } });

  it("shows a picked colour at once, saves it on the pane's annotation, and sends \"\" to remove it", async () => {
    await prefs.loadPrefs();
    apiCall.mockImplementation(echoColour);
    const saving = prefs.setTabColour("p1", "sky");
    // The card repaints before the PUT answers.
    expect(prefs.getTabColour("p1")).toBe("sky");
    await saving;
    const [, path, opts] = apiCall.mock.calls[0];
    expect([path, opts.method, JSON.parse(opts.body)]).toEqual(["/api/prefs/windows/p1", "PUT", { colour: "sky" }]);
    await prefs.setTabColour("p1", null);
    expect(JSON.parse(apiCall.mock.calls[1][2].body)).toEqual({ colour: "" });
    expect(prefs.getTabColour("p1")).toBeNull();
  });

  it("puts the colour back when the save fails", async () => {
    await prefs.loadPrefs();
    prefs.prefsSignal.value = { ...prefs.prefsSignal.value, windows: { p1: { colour: "rose" } } };
    apiCall.mockResolvedValue(null);
    expect(await prefs.setTabColour("p1", "moss")).toBe(false);
    expect(prefs.getTabColour("p1")).toBe("rose");
  });

  it("names a colour by the user's name, else by its hue", async () => {
    server = { tab_colour_names: { iris: "ci" } };
    await prefs.loadPrefs();
    expect(prefs.getTabColourName("iris")).toBe("ci");
    expect(prefs.getTabColourName("sky")).toBe("Sky");
  });

  it("sends the names as typed and keeps the server's cleaned reply", async () => {
    await prefs.loadPrefs();
    apiCall.mockResolvedValue({ ok: true, ui: { tab_colour_names: { iris: "ci" } } });
    await prefs.setTabColourNames({ iris: "  ci ", sky: "", moss: "Moss" });
    expect(JSON.parse(apiCall.mock.calls[0][2].body)).toEqual({ tab_colour_names: { iris: "  ci ", sky: "", moss: "Moss" } });
    expect(prefs.getTabColourNames()).toEqual({ iris: "ci" });
  });

  it("reads the tint as Default until one is picked", async () => {
    await prefs.loadPrefs();
    expect(prefs.getTabTint().id).toBe("default");
    await prefs.setTabTint("quiet");
    expect(prefs.getTabTint()).toEqual({ id: "quiet", name: "Quiet", wash: 6 });
  });
});

describe("patchUI concurrency", () => {
  it("ignores a stale response from an earlier write that resolves out of order", async () => {
    await prefs.loadPrefs();
    let resolveFirst;
    apiCall
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ ok: true, ui: { rail_hidden: true, side_hidden: true } });

    const p1 = prefs.patchUI({ rail_hidden: true });
    const p2 = prefs.patchUI({ side_hidden: true });
    await p2;
    expect(prefs.getPanelHidden("rail")).toBe(true);
    expect(prefs.getPanelHidden("side")).toBe(true);

    // First write resolves late with a pre-p2 server snapshot lacking side_hidden.
    resolveFirst({ ok: true, ui: { rail_hidden: true } });
    await p1;
    expect(prefs.getPanelHidden("side")).toBe(true);
  });
});

describe("morning toast dismissal pref", () => {
  it("reads and persists morning_toast_dismissed_date via PATCH /api/prefs/ui", async () => {
    await prefs.loadPrefs();
    expect(prefs.getMorningToastDismissedDate()).toBeNull();
    await prefs.setMorningToastDismissedDate("2026-11-20");
    expect(prefs.getMorningToastDismissedDate()).toBe("2026-11-20");
    const sent = JSON.parse(apiCall.mock.calls.at(-1)[2].body);
    expect(sent).toEqual({ morning_toast_dismissed_date: "2026-11-20" });
  });
});
