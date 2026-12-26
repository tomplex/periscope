// The feed's click routing, toggles and pass rules (runPass). The detection,
// copy and grouping it strings together are covered in their own tests; the
// effect itself only applies runPass's result through the Tauri shell and is
// checked by hand (see the plan's manual checklist).
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../tauri.js", () => ({
  inTauri: () => false, notify: vi.fn(), onNotificationClick: vi.fn(), onNotificationOpened: vi.fn(),
  onNotificationAction: vi.fn(), openExternal: vi.fn(), setBadgeCount: vi.fn(), setNotifyCategories: vi.fn(async () => {}),
}));
const tauri = await import("../../tauri.js");
const { prefsSignal } = await import("../../prefs.js");
const { alerts, dismissedAlertIds, dismissedNeedsPids, railSelection, stateSeq, windows } = await import("../../store.js");
const { usageExpanded } = await import("../../chrome/UsagePill.jsx");
const { createNotifyFeed, enabled, makeDelivery, openFromBanner, REGISTRATION_TIMEOUT_MS, runPass, startNotifyFeed } = await import("../feed.js");
const { notificationsPausedUntil, PAUSE_DURATION_MS, pauseNotificationsFor, resumeNotifications } = await import("../pause.js");
const { payloadFor } = await import("../copy.js");
const { BURST_MS } = await import("../burst.js");

afterEach(() => {
  windows.value = [];
  alerts.value = null;
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
  railSelection.value = null;
  usageExpanded.value = false;
  resumeNotifications(null);
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("openFromBanner", () => {
  it("opens a PR banner's link in the browser", () => {
    openFromBanner({ target: "s:1", data: { open: "url", url: "https://github.com/o/r/pull/7" } });
    expect(tauri.openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/7");
  });

  it("opens the usage pill for a usage banner", () => {
    openFromBanner({ target: "", data: { open: "usage" } });
    expect(usageExpanded.value).toBe(true);
  });

  it("selects the pane by pid, even after tmux renumbered it", () => {
    windows.value = [{ pid: "p1", target: "s:4" }];
    openFromBanner({ target: "s:1", data: { open: "pane", pid: "p1" } });
    expect(railSelection.value).toBe("pane:p1");
  });

  it("falls back to the target when the pid is gone, and to nothing when both are", () => {
    windows.value = [{ pid: "p2", target: "s:1" }];
    openFromBanner({ target: "s:1", data: { open: "pane", pid: "gone" } });
    expect(railSelection.value).toBe("pane:p2");
    railSelection.value = null;
    openFromBanner({ target: "x:9", data: {} });
    expect(railSelection.value).toBeNull();
  });

  it("reveals the target when the shell sends data as null", () => {
    windows.value = [{ pid: "p2", target: "s:1" }];
    railSelection.value = null;
    openFromBanner({ target: "s:1", data: null });
    expect(railSelection.value).toBe("pane:p2");
  });
});

describe("enabled", () => {
  it("follows each kind's toggle; a question follows needs-input's", () => {
    const prefs = { needs_input: false, done: true };
    expect(enabled(prefs, "question")).toBe(false);
    expect(enabled(prefs, "needs_input")).toBe(false);
    expect(enabled(prefs, "done")).toBe(true);
  });
});

describe("startNotifyFeed", () => {
  it("does nothing in a plain browser tab", () => {
    startNotifyFeed();
    expect(tauri.onNotificationOpened).not.toHaveBeenCalled();
    expect(tauri.onNotificationAction).not.toHaveBeenCalled();
    expect(tauri.setBadgeCount).not.toHaveBeenCalled();
  });
});

describe("runPass", () => {
  const PREFS = { needs_input: true, done: true, quiet_when_focused: true, group: true, badge: true };
  const win = (over = {}) => ({ pid: "p1", target: "s:1", session: "s", name: "pane", state: "idle", ...over });
  const asks = (pid, since = 100) => win({ pid, target: `s:${pid}`, name: pid, state: "needs-input", needs_since: since });
  const snapOf = (windows, over = {}) => ({ windows, alerts: [], plan: {}, accounts: [], ...over });
  const fresh = (over = {}) => ({ state: null, recent: [], held: [], heldSince: null, lastBadge: undefined, editing: false, ...over });
  // Seed on `before`; returns the ctx the next pass starts from.
  const seeded = (before, over = {}) => {
    const r = runPass(fresh(), snapOf(before), PREFS, 0);
    return fresh({ state: r.state, lastBadge: r.lastBadge, ...over });
  };

  it("seeds silently, then announces what's new with the focus pref attached", () => {
    const ctx = seeded([win()]);
    expect(ctx.state).not.toBeNull();
    const r = runPass(ctx, snapOf([asks("p1")]), PREFS, 1000);
    expect(r.sends).toHaveLength(1);
    expect(r.sends[0]).toMatchObject({ kind: "needs_input", quiet_when_focused: true, data: { pid: "p1" } });
    expect(r.sends[0]).not.toHaveProperty("image");
  });

  it("drops only the event whose banner throws; the rest still go out and the badge is still counted", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = seeded([win(), win({ pid: "p2" }), win({ pid: "p3" })]);
    const after = [asks("p1"), win({ pid: "p2", state: "done", completed_at: 5 }), win({ pid: "p3", state: "done", completed_at: 5 })];
    const build = (ev, c) => {
      if (ev.w?.pid === "p2") throw new Error("boom");
      return payloadFor(ev, c);
    };
    const r = runPass(ctx, snapOf(after), PREFS, 1000, build);
    expect(r.sends.map((p) => p.data.pid)).toEqual(["p1", "p3"]);
    expect(r.badge).toBe(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("doesn't seed from an empty snapshot, nor mid-rename/drag; a full one later seeds silently", () => {
    const empty = runPass(fresh(), snapOf([]), PREFS, 0);
    expect(empty.state).toBeNull();
    expect(empty.sends).toEqual([]);
    const editing = runPass(fresh({ editing: true }), snapOf([asks("p1")]), PREFS, 0);
    expect(editing.state).toBeNull();
    expect(editing.sends).toEqual([]);
    const full = runPass(fresh(), snapOf([asks("p1")]), PREFS, 0);
    expect(full.state).not.toBeNull();
    expect(full.sends).toEqual([]);
  });

  it("detects nothing mid-rename/drag, but still counts the badge", () => {
    const ctx = seeded([win()], { editing: true });
    const r = runPass(ctx, snapOf([asks("p1")]), PREFS, 1000);
    expect(r.state).toBe(ctx.state);
    expect(r.sends).toEqual([]);
    expect(r.badge).toBe(1);
    // Once the drag ends, the same news still announces.
    expect(runPass({ ...ctx, editing: false }, snapOf([asks("p1")]), PREFS, 2000).sends).toHaveLength(1);
  });

  it("holds a burst's third banner, keeping when the hold began", () => {
    const ctx = seeded([win()]);
    const r = runPass(ctx, snapOf([asks("a"), asks("b"), asks("c")]), PREFS, 1000);
    expect(r.sends).toHaveLength(2);
    expect(r.held).toHaveLength(1);
    expect(r.heldSince).toBe(1000);
    const r2 = runPass({ ...ctx, ...r }, snapOf([asks("a"), asks("b"), asks("c"), asks("d")]), PREFS, 1500);
    expect(r2.held).toHaveLength(2);
    expect(r2.heldSince).toBe(1000);
  });

  it("flushes an overdue summary on the next pass, once", () => {
    const held = [{ kind: "needs_input", w: asks("c") }, { kind: "needs_input", w: asks("d") }];
    const ctx = seeded([win()], { held, heldSince: 1000 });
    expect(runPass(ctx, snapOf([win()]), PREFS, 1000 + BURST_MS - 1).flush).toEqual([]);
    const r = runPass(ctx, snapOf([win()]), PREFS, 1000 + BURST_MS);
    expect(r.flush).toHaveLength(1);
    expect(r.flush[0]).toMatchObject({ kind: "summary", title: "2 more sessions need you", quiet_when_focused: true });
    expect(r.held).toEqual([]);
    expect(r.heldSince).toBeNull();
    expect(runPass({ ...ctx, ...r }, snapOf([win()]), PREFS, 1000 + 2 * BURST_MS).flush).toEqual([]);
  });

  it("flushes a lone held event as its own banner", () => {
    const ctx = seeded([win()], { held: [{ kind: "needs_input", key: "k", w: asks("c") }], heldSince: 1000 });
    const r = runPass(ctx, snapOf([win()]), PREFS, 1000 + BURST_MS);
    expect(r.flush).toHaveLength(1);
    expect(r.flush[0]).toMatchObject({ kind: "needs_input", quiet_when_focused: true });
  });

  it("sends the badge on the first pass and then only when it changes", () => {
    const ctx = seeded([asks("p1")]);
    expect(ctx.lastBadge).toBe(1);
    expect(runPass(ctx, snapOf([asks("p1")]), PREFS, 1000).badge).toBeNull();
    const r = runPass(ctx, snapOf([win()]), PREFS, 1000);
    expect(r.badge).toBe(0);
    expect(r.lastBadge).toBe(0);
    expect(runPass(ctx, snapOf([asks("p1")]), { ...PREFS, badge: false }, 1000).badge).toBe(0);
  });

  it("does nothing before the first /api/state", () => {
    const r = runPass(fresh(), snapOf([asks("p1")], { alerts: null }), PREFS, 0);
    expect(r).toMatchObject({ state: null, sends: [], flush: [], badge: null });
  });

  it("computes the badge before the seeding/editing skip, even when it can't seed yet", () => {
    const r1 = runPass(fresh(), snapOf([]), PREFS, 0);
    expect(r1.state).toBeNull();
    expect(r1.badge).toBe(0);
    const r2 = runPass(fresh({ editing: true }), snapOf([asks("p1")]), PREFS, 0);
    expect(r2.state).toBeNull();
    expect(r2.badge).toBe(1);
  });

  it("reschedules the burst timer for a new batch flushed and held in the same pass", () => {
    const oldHeld = [{ kind: "needs_input", w: asks("x") }, { kind: "needs_input", w: asks("y") }];
    const ctx = seeded([win()], { held: oldHeld, heldSince: 1000 });
    const r = runPass(ctx, snapOf([asks("a"), asks("b"), asks("c"), asks("d")]), PREFS, 1000 + BURST_MS);
    expect(r.flush).toHaveLength(1);
    expect(r.held).toHaveLength(2);
    expect(r.heldSince).toBe(1000 + BURST_MS);
    expect(r.timerAt).toBe(1000 + 2 * BURST_MS);
  });

  it("sends the category set on the first pass, then only when it changes", () => {
    const accounts = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
    const first = runPass(fresh(), snapOf([win()], { accounts, moveTargets: { default: "b" } }), PREFS, 0);
    expect(first.categories.map((c) => c.id)).toContain("usage_to_b");
    const ctx = fresh({ state: first.state, lastBadge: first.lastBadge, lastCategories: first.lastCategories });
    expect(runPass(ctx, snapOf([win()], { accounts, moveTargets: { default: "b" } }), PREFS, 1000).categories).toBeNull();
    const moved = runPass(ctx, snapOf([win()], { accounts, moveTargets: { default: "b", b: "default" } }), PREFS, 1000);
    expect(moved.categories.map((c) => c.id)).toContain("usage_to_default");
  });

  it("a thrown category-set build can't cost the pass", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = seeded([win()], { lastCategories: "prev" });
    // accounts as a non-array reaches accountLabel's registry.find and
    // throws — the category build must not take the badge, the sends, or the
    // last-registered set with it.
    const r = runPass(ctx, snapOf([asks("p1")], { accounts: {}, moveTargets: { default: "b" } }), PREFS, 1000);
    expect(r.sends).toHaveLength(1);
    expect(r.badge).toBe(1);
    expect(r.categories).toBeNull();
    expect(r.lastCategories).toBe("prev");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("sends no categories before the first /api/state, but registers them on the first real pass", () => {
    const r = runPass(fresh(), snapOf([], { alerts: null }), PREFS, 0);
    expect(r.categories).toBeNull();
    expect(r.lastCategories).toBeUndefined();
    expect(runPass(fresh({ lastCategories: r.lastCategories }), snapOf([win()]), PREFS, 0).categories).not.toBeNull();
  });

  it("registers the category set even on a seeding-skipped first pass (empty windows, or mid-edit)", () => {
    expect(runPass(fresh(), snapOf([]), PREFS, 0).categories).not.toBeNull();
    expect(runPass(fresh({ editing: true }), snapOf([asks("p1")]), PREFS, 0).categories).not.toBeNull();
  });

  it("suppresses all 6 notification kinds while paused, advances watermarks so resume never replays, and keeps the dock badge accurate", () => {
    const nowSec = 10_000;
    const resetsAt = nowSec + 3600;
    const allPrefs = {
      ...PREFS,
      ci_failed: true,
      pr_merged: true,
      usage: true,
    };
    const baseWindows = [
      win({ pid: "p1", target: "s:1", name: "one", state: "idle" }),
      win({ pid: "p2", target: "s:2", name: "two", state: "idle" }),
      win({ pid: "p3", target: "s:3", name: "three", state: "idle" }),
      win({ pid: "p4", target: "s:4", name: "four", state: "working", pr: 12, pr_linked: true, pr_state: "open", ci: "✓", repo_slug: "o/r" }),
      win({ pid: "p5", target: "s:5", name: "five", state: "working", pr: 13, pr_linked: true, pr_state: "open", ci: "✓", repo_slug: "o/r" }),
    ];
    const basePlan = {
      default: { available: true, fetched_at: nowSec, meters: { session: { percent: 20, resets_at: resetsAt } } },
    };
    const seed = runPass(fresh(), snapOf(baseWindows, { plan: basePlan }), allPrefs, nowSec * 1000);

    // Every kind triggers while paused: needs_input, question, done, ci_failed, pr_merged, usage.
    const duringPauseWindows = [
      asks("p1", nowSec),
      win({ pid: "p2", target: "s:2", name: "two", state: "idle" }),
      win({ pid: "p3", target: "s:3", name: "three", state: "done", completed_at: nowSec + 5 }),
      win({ pid: "p4", target: "s:4", name: "four", state: "working", pr: 12, pr_linked: true, pr_state: "open", ci: "✗", repo_slug: "o/r" }),
      win({ pid: "p5", target: "s:5", name: "five", state: "working", pr: 13, pr_linked: true, pr_state: "merged", ci: "✓", repo_slug: "o/r" }),
    ];
    const duringPauseAlerts = [
      { id: "q1", kind: "need_human", target: "s:2", pane_id: "%2", ts: nowSec + 5, message: "Ship it?" },
    ];
    const hotPlan = {
      default: { available: true, fetched_at: nowSec + 10, meters: { session: { percent: 80, hot: true, resets_at: resetsAt } } },
    };
    const pausedPass = runPass(
      fresh({
        state: seed.state,
        lastBadge: seed.lastBadge,
        lastCategories: seed.lastCategories,
        held: [{ kind: "needs_input", w: asks("old") }],
        heldSince: nowSec * 1000,
        paused: true,
      }),
      snapOf(duringPauseWindows, { alerts: duringPauseAlerts, plan: hotPlan }),
      allPrefs,
      (nowSec + 10) * 1000,
    );
    expect(pausedPass.sends).toEqual([]);
    expect(pausedPass.flush).toEqual([]);
    expect(pausedPass.held).toEqual([]);
    expect(pausedPass.timerAt).toBeNull();
    // Dock badge still counts p1 (live) + p2 (unacked question) while paused.
    expect(pausedPass.badge).toBe(2);

    // Resuming on the same state must NOT replay the suppressed events.
    const resumedSame = runPass(
      { ...pausedPass, editing: false, paused: false },
      snapOf(duringPauseWindows, { alerts: duringPauseAlerts, plan: hotPlan }),
      allPrefs,
      (nowSec + 20) * 1000,
    );
    expect(resumedSame.sends).toEqual([]);
    expect(resumedSame.flush).toEqual([]);

    // A brand-new event after resuming fires normally.
    const afterResume = runPass(
      { ...resumedSame, editing: false, paused: false },
      snapOf([...duringPauseWindows, asks("p6", nowSec + 30)], { alerts: duringPauseAlerts, plan: hotPlan }),
      allPrefs,
      (nowSec + 30) * 1000,
    );
    expect(afterResume.sends).toHaveLength(1);
    expect(afterResume.sends[0]).toMatchObject({ kind: "needs_input", data: { pid: "p6" } });
    expect(afterResume.badge).toBe(3);
  });
});

describe("makeDelivery", () => {
  const io = () => ({ setNotifyCategories: vi.fn(async () => {}), notify: vi.fn() });

  it("doesn't notify before a queued registration resolves", async () => {
    let resolveReg;
    const d = io();
    d.setNotifyCategories.mockImplementation(() => new Promise((res) => { resolveReg = res; }));
    const deliver = makeDelivery(d);
    deliver([{ id: "done" }], [{ kind: "done" }]);
    await Promise.resolve();
    expect(d.notify).not.toHaveBeenCalled();
    resolveReg();
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "done" });
  });

  it("a second call's posts wait behind the first's registration", async () => {
    let resolveReg;
    const d = io();
    d.setNotifyCategories.mockImplementation(() => new Promise((res) => { resolveReg = res; }));
    const deliver = makeDelivery(d);
    deliver([{ id: "done" }], []);
    deliver(null, [{ kind: "later" }]);
    await Promise.resolve();
    expect(d.notify).not.toHaveBeenCalled();
    resolveReg();
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "later" });
  });

  it("posts go out, in order, when there's no set to register", async () => {
    const d = io();
    const deliver = makeDelivery(d);
    deliver(null, [{ kind: "a" }, { kind: "b" }]);
    await new Promise((r) => setTimeout(r));
    expect(d.notify.mock.calls.map((c) => c[0])).toEqual([{ kind: "a" }, { kind: "b" }]);
  });

  it("a rejecting registration doesn't stop later posts", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = io();
    d.setNotifyCategories.mockRejectedValueOnce(new Error("boom"));
    const deliver = makeDelivery(d);
    deliver([{ id: "done" }], []);
    deliver(null, [{ kind: "after" }]);
    await new Promise((r) => setTimeout(r));
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "after" });
    err.mockRestore();
  });

  it("a rejecting registration still posts that same call's banners", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = io();
    d.setNotifyCategories.mockRejectedValueOnce(new Error("boom"));
    const deliver = makeDelivery(d);
    deliver([{ id: "done" }], [{ kind: "same-call" }]);
    await new Promise((r) => setTimeout(r));
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "same-call" });
    err.mockRestore();
  });

  it("a throwing notify on the first payload still posts the second", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = io();
    d.notify.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const deliver = makeDelivery(d);
    deliver(null, [{ kind: "a" }, { kind: "b" }]);
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "b" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("a never-resolving registration doesn't stall posts forever", async () => {
    vi.useFakeTimers();
    try {
      const d = io();
      d.setNotifyCategories.mockImplementation(() => new Promise(() => {}));
      const deliver = makeDelivery(d);
      deliver([{ id: "done" }], [{ kind: "late" }]);
      await vi.advanceTimersByTimeAsync(REGISTRATION_TIMEOUT_MS);
      expect(d.notify).toHaveBeenCalledWith({ kind: "late" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches the Tamagotchi snapshot image at send time while keeping runPass pure", async () => {
    const d = { ...io(), snapshot: vi.fn(async (kind) => (kind === "done" ? "iVBORw0KGgo=" : null)) };
    const deliver = makeDelivery(d);
    deliver(null, [{ kind: "done", title: "Done" }, { kind: "unknown", title: "Other" }]);
    await new Promise((r) => setTimeout(r));
    expect(d.snapshot).toHaveBeenCalledWith("done");
    expect(d.snapshot).toHaveBeenCalledWith("unknown");
    expect(d.notify.mock.calls.map((c) => c[0])).toEqual([
      { kind: "done", title: "Done", image: "iVBORw0KGgo=" },
      { kind: "unknown", title: "Other" },
    ]);
  });

  it("captures batch snapshots concurrently while preserving delivery order", async () => {
    const resolvers = {};
    const started = [];
    const d = {
      ...io(),
      snapshot: vi.fn((kind) => {
        started.push(kind);
        return new Promise((res) => { resolvers[kind] = res; });
      }),
    };
    const deliver = makeDelivery(d);
    deliver(null, [{ kind: "done", title: "First" }, { kind: "ci_failed", title: "Second" }]);
    await new Promise((r) => setTimeout(r));
    // Both captures started concurrently before either resolved.
    expect(started).toEqual(["done", "ci_failed"]);
    expect(d.notify).not.toHaveBeenCalled();

    // Resolve the second before the first — delivery still preserves [First, Second].
    resolvers.ci_failed("IMG_CI");
    await new Promise((r) => setTimeout(r));
    expect(d.notify).not.toHaveBeenCalled();

    resolvers.done("IMG_DONE");
    await new Promise((r) => setTimeout(r));
    expect(d.notify.mock.calls.map((c) => c[0])).toEqual([
      { kind: "done", title: "First", image: "IMG_DONE" },
      { kind: "ci_failed", title: "Second", image: "IMG_CI" },
    ]);
  });

  it("sends the banner without an image when snapshot throws or rejects", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = { ...io(), snapshot: vi.fn(async () => { throw new Error("canvas failed"); }) };
    const deliver = makeDelivery(d);
    deliver(null, [{ kind: "ci_failed", title: "CI failed" }]);
    await new Promise((r) => setTimeout(r));
    expect(d.notify).toHaveBeenCalledWith({ kind: "ci_failed", title: "CI failed" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("createNotifyFeed", () => {
  const win = (over = {}) => ({ pid: "p1", target: "s:1", session: "s", name: "pane", state: "idle", ...over });
  const asks = (pid, since = 100) => win({ pid, target: `s:${pid}`, name: pid, state: "needs-input", needs_since: since });

  it("suppresses flushHeld when paused mid-burst and never replays it after resuming", async () => {
    vi.useFakeTimers();
    let now = 1_700_000_000_000;
    const notify = vi.fn();
    const setBadgeCount = vi.fn();
    windows.value = [win()];
    alerts.value = [];

    const feed = createNotifyFeed({
      inTauri: () => true,
      notify,
      setBadgeCount,
      setNotifyCategories: vi.fn(async () => {}),
      onNotificationOpened: vi.fn(),
      onNotificationAction: vi.fn(),
      snapshot: null,
      storage: null,
      now: () => now,
    });

    // Trigger a 3-pane burst: first 2 send now, 3rd is held for BURST_MS.
    now += 1000;
    windows.value = [asks("a"), asks("b"), asks("c")];
    stateSeq.value += 1;
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(2);

    // Pause mid-burst before the BURST_MS timer fires.
    pauseNotificationsFor(PAUSE_DURATION_MS, now, null);
    now += BURST_MS;
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(notify).toHaveBeenCalledTimes(2);

    // Resume and tick on the same state: the dropped held burst must NOT replay.
    resumeNotifications(null);
    now += 1000;
    stateSeq.value += 1;
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(2);

    feed.dispose();
  });

  it("clears an elapsed pause on stateSeq even without expiry timers firing and delivers new banners", async () => {
    let now = 1_700_000_000_000;
    const notify = vi.fn();
    windows.value = [win()];
    alerts.value = [];

    const feed = createNotifyFeed({
      inTauri: () => true,
      notify,
      setBadgeCount: vi.fn(),
      setNotifyCategories: vi.fn(async () => {}),
      onNotificationOpened: vi.fn(),
      onNotificationAction: vi.fn(),
      snapshot: null,
      storage: null,
      now: () => now,
    });

    // Set pausedUntil directly without scheduling a timer (simulating a throttled WKWebView timer).
    notificationsPausedUntil.value = now + PAUSE_DURATION_MS;
    now += 1000;
    windows.value = [asks("p1", 10)];
    stateSeq.value += 1;
    await new Promise((r) => setTimeout(r));
    expect(notify).not.toHaveBeenCalled();

    // Advance clock past pausedUntil and bump stateSeq with a brand-new pane.
    now += PAUSE_DURATION_MS;
    windows.value = [asks("p1", 10), asks("p2", 20)];
    stateSeq.value += 1;
    await new Promise((r) => setTimeout(r));
    expect(notificationsPausedUntil.value).toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ kind: "needs_input", data: { pid: "p2" } });

    feed.dispose();
  });

  it("updates the dock badge immediately on dismissals and notify.badge pref changes", () => {
    const setBadgeCount = vi.fn();
    windows.value = [
      win({ pid: "p1", target: "s:1", state: "needs-input", asked_question: true, needs_since: 100 }),
      win({ pid: "p2", target: "s:2", state: "idle" }),
    ];
    alerts.value = [{ id: "a1", kind: "need_human", target: "s:2", ts: 120, message: "?" }];

    const feed = createNotifyFeed({
      inTauri: () => true,
      notify: vi.fn(),
      setBadgeCount,
      setNotifyCategories: vi.fn(async () => {}),
      onNotificationOpened: vi.fn(),
      onNotificationAction: vi.fn(),
      snapshot: null,
      storage: null,
      now: () => 1_700_000_000_000,
    });
    expect(setBadgeCount).toHaveBeenLastCalledWith(2);

    // Dismissing a soft question immediately updates the dock badge without waiting for stateSeq.
    dismissedNeedsPids.value = new Set(["p1"]);
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);

    // Dismissing the remaining alert clears the dock badge immediately.
    dismissedAlertIds.value = new Set(["a1"]);
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);

    // Restoring needs-input then toggling notify.badge off clears the badge immediately.
    dismissedNeedsPids.value = new Set();
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);
    prefsSignal.value = { ...prefsSignal.value, ui: { notify: { badge: false } } };
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);

    feed.dispose();
  });
});
