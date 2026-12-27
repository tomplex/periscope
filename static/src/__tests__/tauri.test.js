import { afterEach, describe, expect, it, vi } from "vitest";
import { onTrayAction, updateTray } from "../tauri.js";

function stubTauri(invokeImpl = vi.fn(async () => {})) {
  const callbacks = new Map();
  let nextCbId = 1;
  const transformCallback = vi.fn((fn) => {
    const id = nextCbId++;
    callbacks.set(id, fn);
    return id;
  });
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: {
      invoke: invokeImpl,
      transformCallback,
    },
  });
  return { invoke: invokeImpl, transformCallback, callbacks };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("updateTray", () => {
  it("no-ops outside Tauri", async () => {
    await expect(updateTray({ badge: 1 })).resolves.toBeUndefined();
  });

  it("emits periscope:tray-state in Tauri", async () => {
    const { invoke } = stubTauri();
    const state = { badge: 2, needs_you: [], working: [], done: [], usage: "", paused_until: "" };
    await updateTray(state);
    expect(invoke).toHaveBeenCalledWith("plugin:event|emit", {
      event: "periscope:tray-state",
      payload: state,
    });
  });

  it("warns without throwing when invoke rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubTauri(vi.fn(async () => { throw new Error("ipc down"); }));
    await expect(updateTray({ badge: 1 })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("onTrayAction", () => {
  it("returns a no-op unsubscribe outside Tauri", () => {
    const unsub = onTrayAction(vi.fn());
    expect(typeof unsub).toBe("function");
    expect(() => unsub()).not.toThrow();
  });

  it("listens on periscope:tray-action, forwards payloads, and unlistens after resolution", async () => {
    const { invoke, callbacks } = stubTauri(vi.fn(async (cmd) => (cmd === "plugin:event|listen" ? 42 : undefined)));
    const received = [];
    const unsub = onTrayAction((p) => received.push(p));

    await new Promise((r) => setTimeout(r));
    expect(invoke).toHaveBeenCalledWith("plugin:event|listen", {
      event: "periscope:tray-action",
      target: { kind: "Any" },
      handler: 1,
    });

    callbacks.get(1)({ payload: { action: "toggle_pause" } });
    callbacks.get(1)({}); // missing payload ignored
    expect(received).toEqual([{ action: "toggle_pause" }]);

    unsub();
    expect(invoke).toHaveBeenCalledWith("plugin:event|unlisten", {
      event: "periscope:tray-action",
      eventId: 42,
    });
  });

  it("unlistens immediately if unsubscribed synchronously before listen resolves", async () => {
    let resolveListen;
    const invoke = vi.fn((cmd) => {
      if (cmd === "plugin:event|listen") {
        return new Promise((res) => { resolveListen = res; });
      }
      return Promise.resolve();
    });
    stubTauri(invoke);

    const unsub = onTrayAction(vi.fn());
    // Dispose synchronously before plugin:event|listen resolves.
    unsub();
    expect(invoke).toHaveBeenCalledTimes(1);

    resolveListen(99);
    await Promise.resolve();
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith("plugin:event|unlisten", {
      event: "periscope:tray-action",
      eventId: 99,
    });
  });
});
