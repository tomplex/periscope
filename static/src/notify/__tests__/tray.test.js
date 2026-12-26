import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { waitingPanes } from "../../split/attention.js";
import {
  accounts,
  alerts,
  dismissedAlertIds,
  dismissedNeedsPids,
  dismissedReadyPids,
  stateSeq,
  usage,
  windows,
} from "../../store.js";
import { notificationsPausedUntil, PAUSE_DURATION_MS, pauseNotificationsFor, resumeNotifications } from "../pause.js";
import { buildTrayState, createTraySync, formatUsageLine, MAX_SECTION_PANES } from "../tray.js";

const win = (over = {}) => ({
  pid: "p1",
  target: "dev:1",
  session: "dev",
  name: "auth",
  branch: "main",
  state: "idle",
  agent: "claude",
  ...over,
});

afterEach(() => {
  windows.value = [];
  alerts.value = null;
  usage.value = null;
  accounts.value = [];
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
  dismissedReadyPids.value = new Set();
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
  resumeNotifications(null);
  vi.clearAllMocks();
});

describe("buildTrayState", () => {
  it("keeps badge equal to dock badge waitingPanes across permissions, soft questions, alerts, and dismissals", () => {
    const now = 1_700_000_000_000;
    const nowSec = now / 1000;
    const ws = [
      win({ pid: "p1", target: "s:1", name: "perm", state: "needs-input", waiting_for: "permission prompt", needs_since: 100 }),
      win({ pid: "p2", target: "s:2", name: "soft", state: "needs-input", asked_question: true, needs_since: 200 }),
      win({ pid: "p3", target: "s:3", name: "idle-ask", state: "idle" }),
      win({ pid: "p4", target: "s:4", name: "working", state: "working" }),
    ];
    // Multiple need_human alerts on p1 (already live) + two on p3 (deduped to 1 pane).
    const alertItems = [
      { id: "a1", kind: "need_human", target: "s:1", ts: 110, message: "still waiting" },
      { id: "a2", kind: "need_human", target: "s:3", ts: 150, message: "first question" },
      { id: "a3", kind: "need_human", target: "s:3", ts: 160, message: "second question" },
      { id: "a4", kind: "need_human", target: "s:9", ts: 170, name: "orphan", session: "gone", message: "closed pane" },
    ];
    const dAlerts = new Set(["a4"]);
    const dNeeds = new Set(["p2"]);

    const expectedWaiting = waitingPanes(ws, alertItems, dAlerts, dNeeds, nowSec);
    const state = buildTrayState({
      windows: ws,
      alerts: alertItems,
      dismissedAlertIds: dAlerts,
      dismissedNeedsPids: dNeeds,
      now,
    });

    expect(state.badge).toBe(expectedWaiting.size);
    expect(state.badge).toBe(2); // p1 + p3 (p2 dismissed, a4 dismissed, duplicate alerts deduped)
    expect(state.needs_you.map((p) => p.pid)).toEqual(["p1", "p3"]);

    // When dock badge pref is disabled, tray badge matches (0) while panes still list.
    const badgeOff = buildTrayState({
      windows: ws,
      alerts: alertItems,
      dismissedAlertIds: dAlerts,
      dismissedNeedsPids: dNeeds,
      prefs: { badge: false },
      now,
    });
    expect(badgeOff.badge).toBe(0);
    expect(badgeOff.needs_you.map((p) => p.pid)).toEqual(["p1", "p3"]);
  });

  it("classifies NEEDS YOU, WORKING, and DONE cleanly without duplicating panes across sections", () => {
    const now = 1_700_000_000_000;
    const ws = [
      win({ pid: "p1", target: "s:1", name: "newer-ask", state: "needs-input", needs_since: 500, branch: "feat/a" }),
      win({ pid: "p2", target: "s:2", name: "older-ask", state: "needs-input", needs_since: 100, branch: "feat/b" }),
      // Working pane that ALSO has a done event stays in WORKING, not DONE.
      win({ pid: "p3", target: "s:3", name: "running", state: "working", branch: "feat/c" }),
      // Working pane with an unacked need_human alert stays in NEEDS YOU, not WORKING.
      win({ pid: "p4", target: "s:4", name: "working-ask", state: "working", branch: "feat/d" }),
      win({ pid: "p5", target: "s:5", name: "finished", state: "done", completed_at: 300, branch: "feat/e" }),
      win({ pid: "p6", target: "s:6", name: "seen-done", state: "done", completed_at: 400, branch: "feat/f" }),
      win({ pid: "p7", target: "s:7", name: "quiet", state: "idle" }),
    ];
    const alertItems = [
      { id: "q1", kind: "need_human", target: "s:4", ts: 250, message: "quick check?" },
      { id: "d1", kind: "done", target: "s:3", ts: 260, message: "finished then restarted" },
      { id: "d2", kind: "done", target: "s:7", ts: 270, message: "event-only done" },
      { id: "q-orphan", kind: "need_human", target: "gone:9", ts: 300, name: "orphan-ask", session: "gone", message: "closed" },
    ];
    const state = buildTrayState({
      windows: ws,
      alerts: alertItems,
      dismissedReadyPids: new Set(["p6"]),
      now,
    });

    // NEEDS YOU ordered longest-waiting first: p2 (100), p4 (250), orphan (300), p1 (500).
    expect(state.needs_you.map((p) => p.pid || p.target)).toEqual(["p2", "p4", "gone:9", "p1"]);
    expect(state.needs_you[2]).toEqual({
      pid: "",
      target: "gone:9",
      label: "orphan-ask",
      subtitle: "gone",
    });
    expect(state.working.map((p) => p.pid)).toEqual(["p3"]);
    // p5 (live done) + p7 (done event); p3 excluded because it's already in WORKING; p6 dismissed.
    expect(state.done.map((p) => p.pid)).toEqual(["p5", "p7"]);
    expect(state.needs_you[0]).toEqual({
      pid: "p2",
      target: "s:2",
      label: "older-ask",
      subtitle: "dev · feat/b",
    });
  });

  it("omits repeated session in subtitle and clips surrogate-pair emoji labels cleanly", () => {
    const emojiName = `${"🚀".repeat(30)}tail`;
    const ws = [
      win({ pid: "p1", target: "s:1", session: "api", name: "api", branch: "main", state: "working" }),
      win({ pid: "p2", target: "s:2", session: "dev", name: emojiName, branch: "dev", state: "working" }),
    ];
    const state = buildTrayState({ windows: ws });
    expect(state.working[0]).toEqual({
      pid: "p1",
      target: "s:1",
      label: "api",
      subtitle: "main",
    });
    // Clipped to 28 code points (27 rockets + ellipsis), never splitting a surrogate pair.
    expect(Array.from(state.working[1].label)).toHaveLength(28);
    expect(state.working[1].label.endsWith("…")).toBe(true);
    expect(state.working[1].label).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("caps each section at MAX_SECTION_PANES", () => {
    const ws = Array.from({ length: MAX_SECTION_PANES + 5 }, (_, i) =>
      win({ pid: `p${i}`, target: `s:${i}`, name: `pane-${i}`, state: "working" }),
    );
    const state = buildTrayState({ windows: ws });
    expect(state.working).toHaveLength(MAX_SECTION_PANES);
  });

  it("includes formatted paused_until only while actively paused", () => {
    const now = 1_700_000_000_000;
    const paused = buildTrayState({ pausedUntil: now + 3_600_000, now });
    expect(paused.paused_until.length).toBeGreaterThan(0);

    const expired = buildTrayState({ pausedUntil: now - 1000, now });
    expect(expired.paused_until).toBe("");

    const unpaused = buildTrayState({ pausedUntil: null, now });
    expect(unpaused.paused_until).toBe("");
  });
});

describe("formatUsageLine", () => {
  const nowSec = 1_700_000_000;

  it("formats single-account session and week meters, projections, and stale markers", () => {
    const fresh = formatUsageLine({
      usage: {
        plan: {
          default: {
            available: true,
            fetched_at: nowSec - 60,
            meters: {
              session: { percent: 42 },
              week_all: { percent: 68 },
            },
          },
        },
      },
      accounts: [{ id: "default", label: "A" }],
      nowSec,
    });
    expect(fresh).toBe("Usage: session 42% · week 68%");

    const projectedAndStale = formatUsageLine({
      usage: {
        plan: {
          default: {
            available: true,
            fetched_at: nowSec - 900,
            meters: {
              session: { percent: 75, projected_percent: 120 },
              week_all: { percent: 30 },
            },
          },
        },
      },
      accounts: [{ id: "default", label: "A" }],
      nowSec,
    });
    expect(projectedAndStale).toBe("Usage: session 75% →120% · week 30% (stale)");
  });

  it("formats multi-account headline meters in registry order and skips unavailable accounts", () => {
    const line = formatUsageLine({
      usage: {
        plan: {
          b: {
            available: true,
            fetched_at: nowSec - 30,
            meters: { session: { percent: 20 }, week_all: { percent: 88 } },
          },
          a: {
            available: true,
            fetched_at: nowSec - 30,
            meters: { session: { percent: 45 }, week_all: { percent: 15 } },
          },
          c: { available: false, meters: {} },
        },
      },
      accounts: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
      ],
      nowSec,
    });
    expect(line).toBe("Usage: A session 45% · B week 88%");
  });

  it("falls back to 5h token estimate or returns empty string when unavailable", () => {
    expect(formatUsageLine({
      usage: {
        plan: { a: { available: false } },
        fallback: { available: true, input_tokens: 8000, cache_creation_tokens: 2000, output_tokens: 2300 },
      },
      nowSec,
    })).toBe("Usage: 5h 12.3K tokens");

    expect(formatUsageLine({ usage: null, nowSec })).toBe("");
    expect(formatUsageLine({ usage: { plan: { a: { available: false } } }, nowSec })).toBe("");
  });
});

describe("createTraySync", () => {
  it("no-ops outside Tauri", () => {
    const updateTray = vi.fn();
    const onTrayAction = vi.fn();
    const sync = createTraySync({ inTauri: () => false, updateTray, onTrayAction });
    stateSeq.value += 1;
    expect(updateTray).not.toHaveBeenCalled();
    expect(onTrayAction).not.toHaveBeenCalled();
    sync.dispose();
  });

  it("skips pre-load empty snapshots until /api/state arrives, dedupes, reacts to dismissals/prefs, and stops after dispose", () => {
    const updateTray = vi.fn();
    const unlisten = vi.fn();
    const now = 1_700_000_000_000;
    alerts.value = null;
    windows.value = [];

    const sync = createTraySync({
      inTauri: () => true,
      updateTray,
      onTrayAction: () => unlisten,
      now: () => now,
    });
    // Pre-load empty snapshot must not wipe an existing tray menu on reload/recycle.
    expect(updateTray).not.toHaveBeenCalled();

    // First real state arrives.
    windows.value = [
      win({ pid: "p1", target: "dev:1", state: "needs-input", asked_question: true, needs_since: 100 }),
      win({ pid: "p2", target: "dev:2", state: "done", completed_at: 200 }),
      win({ pid: "p3", target: "dev:3", state: "idle" }),
    ];
    alerts.value = [{ id: "a1", kind: "need_human", target: "dev:3", ts: 150, message: "?" }];
    stateSeq.value += 1;
    expect(updateTray).toHaveBeenCalledTimes(1);
    expect(updateTray.mock.calls[0][0]).toMatchObject({ badge: 2, paused_until: "" });

    // Bumping stateSeq with identical data must not emit a duplicate update.
    stateSeq.value += 1;
    expect(updateTray).toHaveBeenCalledTimes(1);

    // Dismissing a soft question, an alert, a done pane, and toggling badge pref each push immediately.
    dismissedNeedsPids.value = new Set(["p1"]);
    expect(updateTray.mock.calls.at(-1)[0].badge).toBe(1);

    dismissedAlertIds.value = new Set(["a1"]);
    expect(updateTray.mock.calls.at(-1)[0].badge).toBe(0);

    dismissedReadyPids.value = new Set(["p2"]);
    expect(updateTray.mock.calls.at(-1)[0].done).toEqual([]);

    dismissedNeedsPids.value = new Set();
    expect(updateTray.mock.calls.at(-1)[0].badge).toBe(1);

    prefsSignal.value = { ...prefsSignal.value, ui: { notify: { badge: false } } };
    expect(updateTray.mock.calls.at(-1)[0].badge).toBe(0);

    const callsAtDispose = updateTray.mock.calls.length;
    sync.dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);

    // Mutations after dispose must remain silent.
    pauseNotificationsFor(PAUSE_DURATION_MS, now, null);
    stateSeq.value += 1;
    expect(updateTray).toHaveBeenCalledTimes(callsAtDispose);
  });

  it("uses injected clock for toggle_pause and clears elapsed pause on subsequent stateSeq", () => {
    let handler;
    let now = 1_700_000_000_000;
    const updateTray = vi.fn();
    const toast = vi.fn();
    windows.value = [win({ pid: "p1", target: "dev:1", state: "working" })];
    alerts.value = [];

    const sync = createTraySync({
      inTauri: () => true,
      updateTray,
      onTrayAction: (cb) => {
        handler = cb;
        return () => {};
      },
      now: () => now,
      toast,
    });

    handler({ action: "toggle_pause" });
    expect(notificationsPausedUntil.value).toBe(now + PAUSE_DURATION_MS);
    expect(updateTray.mock.calls.at(-1)[0].paused_until.length).toBeGreaterThan(0);
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining("Notifications paused until"), "info", 3000);

    // Advance the injected clock past the 1-hour deadline without firing real timers.
    now += PAUSE_DURATION_MS;
    stateSeq.value += 1;
    expect(notificationsPausedUntil.value).toBeNull();
    expect(updateTray.mock.calls.at(-1)[0].paused_until).toBe("");

    // Toggle on then immediately off announces resume.
    handler({ action: "toggle_pause" });
    handler({ action: "toggle_pause" });
    expect(notificationsPausedUntil.value).toBeNull();
    expect(toast).toHaveBeenLastCalledWith("Notifications resumed", "info", 3000);

    sync.dispose();
  });

  it("routes reveal through openReadyPane / openNeedsPane / selectPane and handles open_usage", () => {
    let handler;
    const selectPane = vi.fn();
    const openReadyPane = vi.fn();
    const openNeedsPane = vi.fn();
    const revealPane = vi.fn();
    const openUsageDetails = vi.fn();
    const updateTray = vi.fn();

    const pDone = win({ pid: "p1", target: "dev:4", state: "done" });
    const pNeeds = win({ pid: "p2", target: "dev:5", state: "needs-input", asked_question: true });
    const pWork = win({ pid: "p3", target: "dev:6", state: "working" });
    windows.value = [pDone, pNeeds, pWork];
    alerts.value = [];

    const sync = createTraySync({
      inTauri: () => true,
      updateTray,
      onTrayAction: (cb) => {
        handler = cb;
        return () => {};
      },
      selectPane,
      openReadyPane,
      openNeedsPane,
      revealPane,
      openUsageDetails,
    });

    // Done pane resolves by pid (surviving renumber) and uses openReadyPane.
    handler({ action: "reveal", pid: "p1", target: "dev:1" });
    expect(openReadyPane).toHaveBeenCalledWith(pDone);

    // Needs-input pane uses openNeedsPane.
    handler({ action: "reveal", pid: "p2", target: "dev:2" });
    expect(openNeedsPane).toHaveBeenCalledWith(pNeeds);

    // Working/idle pane uses selectPane.
    handler({ action: "reveal", pid: "p3", target: "dev:3" });
    expect(selectPane).toHaveBeenCalledWith(pWork);

    // Missing pid falls back to target.
    handler({ action: "reveal", pid: "gone", target: "dev:9" });
    expect(revealPane).toHaveBeenCalledWith("dev:9");

    // Usage click expands usage pill.
    handler({ action: "open_usage" });
    expect(openUsageDetails).toHaveBeenCalledTimes(1);

    sync.dispose();
  });
});
