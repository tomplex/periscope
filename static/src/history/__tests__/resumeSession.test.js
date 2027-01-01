import { afterEach, describe, expect, it, vi } from "vitest";

const pollMock = vi.fn(async () => {});
const refreshClosedMock = vi.fn(async () => {});
const selectPaneMock = vi.fn();
const revealPaneMock = vi.fn();
const showToastMock = vi.fn();

vi.mock("../../poll.js", () => ({
  poll: (...a) => pollMock(...a),
  refreshClosedPanes: (...a) => refreshClosedMock(...a),
}));
vi.mock("../../split/alertFeed.js", () => ({
  selectPane: (...a) => selectPaneMock(...a),
  revealPane: (...a) => revealPaneMock(...a),
}));
vi.mock("../../overlays/Toast.jsx", () => ({
  showToast: (...a) => showToastMock(...a),
}));

const { closedPanes } = await import("../../store.js");
const { resumeSession } = await import("../resumeSession.js");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  closedPanes.value = null;
});

describe("resumeSession", () => {
  it("POSTs to /api/window/new mode=resume, drops the closed row, refreshes concurrently, and calls selectPane on pid", async () => {
    closedPanes.value = [
      { session_id: "s1", pid: "dddd4444" },
      { session_id: "s2", pid: "eeee5555" },
    ];
    const order = [];
    refreshClosedMock.mockImplementation(async () => { order.push("refreshClosed"); });
    pollMock.mockImplementation(async () => { order.push("poll"); });
    selectPaneMock.mockImplementation(() => { order.push("selectPane"); });

    const fetchMock = vi.fn(async () => ({
      status: 200,
      json: async () => ({ ok: true, target: "resumes:1", pid: "dddd4444" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await resumeSession("s1", { label: "notify-buttons" });
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/window/new?session=resumes&mode=resume&resume_id=s1",
      { method: "POST" },
    );
    expect(closedPanes.value.map((r) => r.session_id)).toEqual(["s2"]);
    expect(order).toEqual(["refreshClosed", "poll", "selectPane"]);
    expect(selectPaneMock).toHaveBeenCalledWith({ pid: "dddd4444" });
    expect(revealPaneMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith("Resumed notify-buttons", "good", 3000);
  });

  it("falls back to revealPane(body.target) and default toast label when pid is absent (non-closed resume)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      status: 200,
      json: async () => ({ ok: true, target: "resumes:3" }),
    })));

    const res = await resumeSession("hist-9");
    expect(res.ok).toBe(true);
    expect(selectPaneMock).not.toHaveBeenCalled();
    expect(revealPaneMock).toHaveBeenCalledWith("resumes:3");
    expect(showToastMock).toHaveBeenCalledWith("Resumed session", "good", 3000);
  });

  it("returns error details on 409/404 and refreshes closed panes without selecting", async () => {
    closedPanes.value = [{ session_id: "s1", pid: "dddd4444" }];
    vi.stubGlobal("fetch", vi.fn(async () => ({
      status: 409,
      json: async () => ({ detail: "already running in main:2" }),
    })));

    const res = await resumeSession("s1");
    expect(res).toEqual({ ok: false, status: 409, detail: "already running in main:2" });
    expect(refreshClosedMock).toHaveBeenCalledTimes(1);
    expect(selectPaneMock).not.toHaveBeenCalled();
    expect(pollMock).not.toHaveBeenCalled();
  });

  it("handles network rejection (status 0) and non-JSON 502 responses cleanly", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    expect(await resumeSession("s1")).toEqual({ ok: false, status: 0, detail: "periscope did not answer" });

    vi.stubGlobal("fetch", vi.fn(async () => ({
      status: 502,
      json: async () => { throw new SyntaxError("not json"); },
    })));
    expect(await resumeSession("s1")).toEqual({ ok: false, status: 502, detail: "HTTP 502" });
    expect(refreshClosedMock).toHaveBeenCalledTimes(1);
  });
});
