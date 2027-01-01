import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poll, refreshClosedPanes, resetPollState, startPolling } from "../poll.js";
import { closedPanes, connectionState, dragState, editingTarget, lastStateAt } from "../store.js";
import { formatFreshness } from "../util.js";

function makeDom() {
  const attrs = new Map();
  const banner = {
    hidden: true,
    get title() {
      return attrs.get("title") ?? "";
    },
    set title(v) {
      attrs.set("title", v);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
  };
  const classes = new Set();
  const body = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  };
  vi.stubGlobal("document", {
    getElementById: (id) => (id === "connection-banner" ? banner : null),
    body,
  });
  return { banner, body };
}

describe("formatFreshness", () => {
  it("formats seconds, minutes, hours, days, and clamps future timestamps", () => {
    const t0 = 1_700_000_000_000;
    expect(formatFreshness(null, t0)).toBe("not yet updated");
    expect(formatFreshness(0, t0)).toBe("not yet updated");
    expect(formatFreshness(t0, t0)).toBe("updated 0s ago");
    expect(formatFreshness(t0 + 5_000, t0)).toBe("updated 0s ago");
    expect(formatFreshness(t0 - 4_200, t0)).toBe("updated 4s ago");
    expect(formatFreshness(t0 - 59_000, t0)).toBe("updated 59s ago");
    expect(formatFreshness(t0 - 60_000, t0)).toBe("updated 1m ago");
    expect(formatFreshness(t0 - 3_600_000, t0)).toBe("updated 1h ago");
    expect(formatFreshness(t0 - 86_400_000 * 2, t0)).toBe("updated 2d ago");
  });
});

describe("poll() connection state", () => {
  let warnSpy;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    editingTarget.value = null;
    dragState.value = null;
    resetPollState();
  });

  afterEach(() => {
    resetPollState();
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it("shows reconnecting on 1 failed poll, escalates to disconnected with live-ticking banner on 2, and clears on recovery", async () => {
    const { banner, body } = makeDom();
    const okRes = () => ({ ok: true, status: 200, json: async () => ({ windows: [], alerts: [] }) });

    // Healthy initial poll records lastStateAt.
    vi.stubGlobal("fetch", vi.fn(async () => okRes()));
    await poll();
    expect(connectionState.value).toBe("ok");
    expect(lastStateAt.value).toBe(1_700_000_000_000);
    expect(banner.hidden).toBe(true);
    expect(body.classList.contains("disconnected")).toBe(false);

    // 1st failed poll (3s later): quiet reconnecting cue; full banner stays hidden.
    vi.advanceTimersByTime(3_000);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Failed to fetch"); }));
    await poll();
    expect(connectionState.value).toBe("reconnecting");
    expect(lastStateAt.value).toBe(1_700_000_000_000);
    expect(banner.hidden).toBe(true);
    expect(body.classList.contains("disconnected")).toBe(false);

    // 2nd consecutive failed poll (another 3s later): escalates to #connection-banner with freshness tooltip.
    vi.advanceTimersByTime(3_000);
    await poll();
    expect(connectionState.value).toBe("disconnected");
    expect(banner.hidden).toBe(false);
    expect(banner.title).toBe("updated 6s ago");
    expect(body.classList.contains("disconnected")).toBe(true);

    // Banner tooltip ticks live every second while disconnected.
    vi.advanceTimersByTime(2_000);
    expect(banner.title).toBe("updated 8s ago");

    // Recovery: clears banner, title, body class, stops banner tick, and resets state to ok.
    vi.advanceTimersByTime(1_000);
    vi.stubGlobal("fetch", vi.fn(async () => okRes()));
    await poll();
    expect(connectionState.value).toBe("ok");
    expect(lastStateAt.value).toBe(1_700_000_009_000);
    expect(banner.hidden).toBe(true);
    expect(banner.title).toBe("");
    expect(body.classList.contains("disconnected")).toBe(false);

    // Banner ticker stopped on recovery (advancing time must not re-populate banner.title).
    vi.advanceTimersByTime(3_000);
    expect(banner.title).toBe("");

    // A later single failure starts cleanly at reconnecting again (counter reset).
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    await poll();
    expect(connectionState.value).toBe("reconnecting");
    expect(banner.hidden).toBe(true);
  });

  it("handles failures before any snapshot arrives without bogus freshness timestamps", async () => {
    const { banner } = makeDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    await poll();
    expect(connectionState.value).toBe("reconnecting");
    expect(lastStateAt.value).toBeNull();

    await poll();
    expect(connectionState.value).toBe("disconnected");
    expect(banner.hidden).toBe(false);
    expect(banner.title).toBe("not yet updated");
  });

  it("transitions ok -> reconnecting -> disconnected -> ok across a WebSocket drop and reconnect", async () => {
    const { banner, body } = makeDom();
    const sockets = [];
    class FakeWebSocket {
      constructor(url) {
        this.url = url;
        this.closed = false;
        sockets.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    vi.stubGlobal("location", { protocol: "http:", host: "127.0.0.1:17374" });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const fetchSpy = vi.fn(async (url) => {
      if (url === "/api/reviews") return { ok: true, status: 200, json: async () => ({ rows: [] }) };
      throw new Error("ECONNREFUSED");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const stop = startPolling();
    try {
      expect(sockets).toHaveLength(1);
      // Initial WS push marks transport healthy.
      sockets[0].onmessage({ data: JSON.stringify({ windows: [], alerts: [] }) });
      expect(connectionState.value).toBe("ok");
      expect(lastStateAt.value).toBe(1_700_000_000_000);

      // Server drops WS -> immediate fallback poll fails -> quiet reconnecting state within 1 tick.
      sockets[0].onclose();
      await vi.advanceTimersByTimeAsync(0);
      expect(connectionState.value).toBe("reconnecting");
      expect(banner.hidden).toBe(true);

      // 3s later, second fallback poll fails -> escalates to disconnected banner with freshness tooltip.
      await vi.advanceTimersByTimeAsync(3_000);
      expect(connectionState.value).toBe("disconnected");
      expect(banner.hidden).toBe(false);
      expect(banner.title).toBe("updated 3s ago");
      expect(body.classList.contains("disconnected")).toBe(true);

      // WS retry socket receives a fresh push -> recovers cleanly and stops fallback polls.
      const latestSock = sockets.at(-1);
      const stateFetchesBefore = fetchSpy.mock.calls.filter(([u]) => u === "/api/state").length;
      latestSock.onmessage({ data: JSON.stringify({ windows: [], alerts: [] }) });
      expect(connectionState.value).toBe("ok");
      expect(banner.hidden).toBe(true);
      expect(banner.title).toBe("");
      expect(body.classList.contains("disconnected")).toBe(false);

      await vi.advanceTimersByTimeAsync(6_000);
      const stateFetchesAfter = fetchSpy.mock.calls.filter(([u]) => u === "/api/state").length;
      expect(stateFetchesAfter).toBe(stateFetchesBefore);
    } finally {
      stop();
    }
  });
});

describe("refreshClosedPanes() and closed polling loop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    closedPanes.value = null;
  });

  afterEach(() => {
    closedPanes.value = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("drops out-of-order responses, retains last good rows on 500 or network error, and coerces non-arrays", async () => {
    let resolveFirst;
    const first = new Promise((r) => { resolveFirst = r; });
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ session_id: "newer" }] });
    vi.stubGlobal("fetch", fetchMock);

    const p1 = refreshClosedPanes();
    const p2 = refreshClosedPanes();
    await p2;
    expect(closedPanes.value).toEqual([{ session_id: "newer" }]);

    // Older in-flight response lands late and must not overwrite newer data.
    resolveFirst({ ok: true, status: 200, json: async () => [{ session_id: "stale" }] });
    await p1;
    expect(closedPanes.value).toEqual([{ session_id: "newer" }]);

    // HTTP 500 retains last good value.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500 })));
    await refreshClosedPanes();
    expect(closedPanes.value).toEqual([{ session_id: "newer" }]);

    // Network error retains last good value.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await refreshClosedPanes();
    expect(closedPanes.value).toEqual([{ session_id: "newer" }]);

    // Non-array JSON coerces to [].
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) })));
    await refreshClosedPanes();
    expect(closedPanes.value).toEqual([]);
  });

  it("starts and stops the /api/closed polling loop with startPolling()", async () => {
    class FakeWebSocket { close() {} }
    vi.stubGlobal("location", { protocol: "http:", host: "127.0.0.1:17374" });
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const fetchSpy = vi.fn(async (url) => {
      if (url === "/api/closed") return { ok: true, status: 200, json: async () => [{ session_id: "c1" }] };
      return { ok: true, status: 200, json: async () => ({ rows: [] }) };
    });
    vi.stubGlobal("fetch", fetchSpy);

    const stop = startPolling();
    await vi.advanceTimersByTimeAsync(0);
    const closedCountAfterStart = fetchSpy.mock.calls.filter(([u]) => u === "/api/closed").length;
    expect(closedCountAfterStart).toBe(1);
    expect(closedPanes.value).toEqual([{ session_id: "c1" }]);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchSpy.mock.calls.filter(([u]) => u === "/api/closed").length).toBe(2);

    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy.mock.calls.filter(([u]) => u === "/api/closed").length).toBe(2);
  });
});
