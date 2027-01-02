// What opening a pane that asks or finished does — shared by the rail's Next
// cards and the header's Clawd (split/alertFeed.js), so the two can't drift on
// dismissals.

import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";

const railCollapsedState = signal({});
const panelHiddenState = signal({ rail: false, side: false });

vi.mock("../../prefs.js", () => ({
  setLastSelected: vi.fn(),
  getRailCollapsed: vi.fn(() => railCollapsedState.value),
  setRailCollapsedKey: vi.fn((k, v) => { railCollapsedState.value = { ...railCollapsedState.value, [k]: v }; }),
  getPanelHidden: vi.fn((which) => !!panelHiddenState.value[which]),
  setPanelHidden: vi.fn((which, v) => { panelHiddenState.value = { ...panelHiddenState.value, [which]: v }; }),
}));

const { alerts, dismissedAlertIds, dismissedNeedsPids, dismissedReadyPids, railSelection, windows } = await import("../../store.js");
const {
  attnCursorKey, clearAttentionCursor, clearReplyFocusRequest, dismissalFor, dismissEvents,
  focusAttentionReply, markDoneCardsSeen, markReadySeen, openAttentionCursor, openNeedsPane, openNext, openNextEntry,
  openReadyPane, replyFocusRequest, selectArchivedSession, selectedPid, selectHistory, selectReview, stepAttentionCursor, targetPermissionEntry,
} = await import("../alertFeed.js");
const { freezeReleases } = await import("../layoutFreeze.js");
const prefs = await import("../../prefs.js");

afterEach(() => {
  vi.unstubAllGlobals();
  alerts.value = [];
  windows.value = [];
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
  dismissedReadyPids.value = new Set();
  railSelection.value = null;
  railCollapsedState.value = {};
  panelHiddenState.value = { rail: false, side: false };
  clearAttentionCursor();
  prefs.setLastSelected.mockClear();
  prefs.setRailCollapsedKey.mockClear();
  prefs.setPanelHidden.mockClear();
});

describe("selectedPid", () => {
  it("extracts a pid from a pane highlight-key", () => {
    expect(selectedPid("pane:aa11")).toBe("aa11");
  });

  it("returns null for the review form and for no selection", () => {
    // railSelection is a union of key shapes; only the pane form has a pid.
    expect(selectedPid("review:/dev/x")).toBeNull();
    expect(selectedPid(null)).toBeNull();
    expect(selectedPid(undefined)).toBeNull();
  });
});

describe("opening a Next entry", () => {
  const pane = (pid, over = {}) => ({ pid, target: `s:${pid}`, agent: "claude", state: "idle", focused_at: 0, acted_at: 0, ...over });

  it("selects a broken pane, which has no row behind it", () => {
    openNextEntry({ kind: "broken", w: pane("b", { api_error: true }), row: null });
    expect(railSelection.value).toBe("pane:b");
  });

  it("marks a live done pane seen as it opens it", () => {
    const w = pane("d", { state: "done" });
    openNextEntry({ kind: "done", w, row: { kind: "live", pid: "d", w } });
    expect([...dismissedReadyPids.value]).toEqual(["d"]);
    expect(railSelection.value).toBe("pane:d");
  });

  it("reveals an event's pane, and does nothing once that pane has closed", () => {
    windows.value = [pane("e")];
    openNextEntry({ kind: "asks", w: windows.value[0], row: { kind: "event", target: "s:e" } });
    expect(railSelection.value).toBe("pane:e");
    railSelection.value = null;
    openNextEntry({ kind: "done", w: null, row: { kind: "event", target: "gone:0" } });
    expect(railSelection.value).toBe(null);
  });

  it("lets a held Next queue through, as opening or dismissing a card does", () => {
    const before = freezeReleases.value;
    openNextEntry({ kind: "broken", w: pane("b"), row: null });
    dismissEvents("done", "s:b");
    markReadySeen(pane("c"));
    expect(freezeReleases.value).toBe(before + 3);
  });
});

describe("a Next card's ×", () => {
  const w = { pid: "p", target: "s:p" };

  it("marks a live done pane seen, and its done events with it", () => {
    alerts.value = [{ id: "d1", kind: "done", target: "s:p" }];
    dismissalFor({ kind: "done", w, row: { kind: "live", pid: "p", w } })();
    expect([...dismissedReadyPids.value]).toEqual(["p"]);
    expect([...dismissedAlertIds.value]).toEqual(["d1"]);
  });

  it("dismisses an event card's kind of event, every one the pane raised", () => {
    alerts.value = [
      { id: "q1", kind: "need_human", target: "s:p" }, { id: "q2", kind: "need_human", target: "s:p" },
      { id: "d1", kind: "done", target: "s:p" },
    ];
    dismissalFor({ kind: "asks", w, row: { kind: "event", target: "s:p" } })();
    expect([...dismissedAlertIds.value].sort()).toEqual(["q1", "q2"]);
    dismissalFor({ kind: "done", w: null, row: { kind: "event", target: "s:p" } })();
    expect([...dismissedAlertIds.value].sort()).toEqual(["d1", "q1", "q2"]);
    expect(dismissedReadyPids.value.size).toBe(0);
  });

  it("is absent on a live question and a broken pane, which leave on their own", () => {
    expect(dismissalFor({ kind: "asks", w, row: { kind: "live", pid: "p", w } })).toBe(null);
    expect(dismissalFor({ kind: "broken", w, row: null })).toBe(null);
  });
});

describe("Next's mark all seen", () => {
  it("marks every done card seen, live or event, and leaves the questions", () => {
    const a = { pid: "a", target: "s:a" };
    const q = { pid: "q", target: "s:q" };
    alerts.value = [
      { id: "d1", kind: "done", target: "s:a" }, { id: "d2", kind: "done", target: "s:gone" },
      { id: "q1", kind: "need_human", target: "s:q" },
    ];
    markDoneCardsSeen([
      { kind: "asks", w: q, row: { kind: "event", target: "s:q" } },
      { kind: "done", w: a, row: { kind: "live", pid: "a", w: a } },
      { kind: "done", w: null, row: { kind: "event", target: "s:gone" } },
    ]);
    expect([...dismissedReadyPids.value]).toEqual(["a"]);
    expect([...dismissedAlertIds.value].sort()).toEqual(["d1", "d2"]);
  });
});

describe("⌘J's walk (openNext)", () => {
  const pane = (pid, over = {}) => ({ pid, target: `s:${pid}`, agent: "claude", state: "idle", focused_at: 0, acted_at: 0, ...over });

  it("walks every entry that stays in the queue before starting over", () => {
    // A permission dialog and two API errors stay in Next when opened, so a
    // walk that lost its place would revisit one before reaching the third.
    windows.value = [
      pane("A", { state: "needs-input", waiting_for: "permission prompt", needs_since: 1 }),
      pane("B", { api_error: true }),
      pane("D", { api_error: true }),
    ];
    const seen = [];
    for (let i = 0; i < 6; i++) {
      openNext();
      seen.push(railSelection.value);
    }
    expect(seen).toEqual(["pane:A", "pane:B", "pane:D", "pane:A", "pane:B", "pane:D"]);
  });

  it("skips the pane on screen, and does nothing when it's all that wants you", () => {
    windows.value = [pane("A", { api_error: true })];
    railSelection.value = "pane:A";
    openNext();
    expect(railSelection.value).toBe("pane:A");
    expect(prefs.setLastSelected).not.toHaveBeenCalled();
  });
});

describe("row clicks shared by the rail and Clawd", () => {
  it("dismisses a soft question for this episode and selects its pane", () => {
    openNeedsPane({ pid: "a", asked_question: true, waiting_for: null });
    expect([...dismissedNeedsPids.value]).toEqual(["a"]);
    expect(railSelection.value).toBe("pane:a");
  });

  it("keeps a real dialog sticky", () => {
    openNeedsPane({ pid: "b", asked_question: false, waiting_for: "permission" });
    expect(dismissedNeedsPids.value.size).toBe(0);
    expect(railSelection.value).toBe("pane:b");
  });

  it("always dismisses a done row", () => {
    openReadyPane({ pid: "c" });
    expect([...dismissedReadyPids.value]).toEqual(["c"]);
    expect(railSelection.value).toBe("pane:c");
  });

  it("does nothing for a pane that has gone", () => {
    openNeedsPane(null);
    openReadyPane(null);
    expect(dismissedReadyPids.value.size).toBe(0);
    expect(railSelection.value).toBe(null);
  });
});

describe("what a done banner's buttons do", () => {
  it("Mark seen dismisses the READY row without opening the pane", () => {
    markReadySeen({ pid: "c" });
    expect([...dismissedReadyPids.value]).toEqual(["c"]);
    expect(railSelection.value).toBe(null);
    expect(prefs.setLastSelected).not.toHaveBeenCalled();
    markReadySeen(null);
    expect(dismissedReadyPids.value.size).toBe(1);
  });

  it("Mark seen also dismisses the pane's done events, which would take the row's place", () => {
    alerts.value = [
      { id: "d1", kind: "done", target: "s:1" },
      { id: "q1", kind: "need_human", target: "s:1" },
      { id: "d2", kind: "done", target: "s:2" },
    ];
    markReadySeen({ pid: "c", target: "s:1" });
    expect([...dismissedAlertIds.value]).toEqual(["d1"]);
  });

  it("dismissEvents dismisses every event of one kind a pane raised", () => {
    alerts.value = [
      { id: "q1", kind: "need_human", target: "s:1" },
      { id: "q2", kind: "need_human", target: "s:1" },
      { id: "d1", kind: "done", target: "s:1" },
    ];
    dismissEvents("need_human", "s:1");
    expect([...dismissedAlertIds.value].sort()).toEqual(["q1", "q2"]);
  });

  it("selectReview keys by repo + slug and persists repo + branch", () => {
    selectReview("fdy", "feat/x");
    expect(railSelection.value).toBe("review:fdy/feat--x");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({ kind: "review", repo: "fdy", branch: "feat/x" });
  });
});

describe("attention queue keyboard cursor (j / k / Enter / r / Esc)", () => {
  const pane = (pid, over = {}) => ({
    pid, target: `s:${pid}`, agent: "claude", state: "idle", focused_at: 0, acted_at: 0, ...over,
  });

  it("steps forward and backward with wrapping, releases freeze, uncollapses Next, and opens hidden classic rail", () => {
    railCollapsedState.value = { "sec:next": true };
    panelHiddenState.value = { rail: true, side: false };
    windows.value = [
      pane("A", { state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
        pending_permission: { request_id: "r1", tool: "Bash", summary: "ls" } }),
      pane("B", { api_error: true }),
      pane("C", { state: "done", completed_at: 10 }),
    ];

    const releasesBefore = freezeReleases.value;
    expect(stepAttentionCursor(1)?.w.pid).toBe("A");
    expect(attnCursorKey.value).toBe("asks:pid:A");
    expect(freezeReleases.value).toBe(releasesBefore + 1);
    expect(prefs.setRailCollapsedKey).toHaveBeenCalledWith("sec:next", false);
    expect(prefs.setPanelHidden).toHaveBeenCalledWith("rail", false);

    // Once rail is open, further stepping must not toggle it closed.
    prefs.setPanelHidden.mockClear();
    expect(stepAttentionCursor(1)?.w.pid).toBe("B");
    expect(prefs.setPanelHidden).not.toHaveBeenCalled();

    expect(stepAttentionCursor(1)?.w.pid).toBe("C");
    expect(stepAttentionCursor(1)?.w.pid).toBe("A"); // wraps forward
    expect(stepAttentionCursor(-1)?.w.pid).toBe("C"); // wraps backward
    expect(attnCursorKey.value).toBe("done:pid:C");
  });

  it("returns null when the queue is empty", () => {
    windows.value = [];
    expect(stepAttentionCursor(1)).toBeNull();
    expect(stepAttentionCursor(-1)).toBeNull();
    expect(attnCursorKey.value).toBeNull();
  });

  it("opens the highlighted entry and clears the cursor", () => {
    windows.value = [pane("A", { api_error: true }), pane("B", { state: "done", completed_at: 10 })];
    stepAttentionCursor(-1); // highlights B
    expect(openAttentionCursor()?.w.pid).toBe("B");
    expect(railSelection.value).toBe("pane:B");
    expect(attnCursorKey.value).toBeNull();
    expect(openAttentionCursor()).toBeNull();
  });

  it("focuses the inline reply target, releases freeze, uncollapses Next, and clears only matching focus seq", () => {
    railCollapsedState.value = { "sec:next": true };
    alerts.value = [{ id: "q1", kind: "need_human", target: "s:B", ts: 2, session: "s", name: "B", message: "Ship?" }];
    windows.value = [
      pane("A", { state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
        pending_permission: { request_id: "r1", tool: "Bash", summary: "ls" } }),
      pane("B", { state: "idle" }),
    ];

    const releasesBefore = freezeReleases.value;
    // Unset cursor picks the first replyable entry (B, skipping permission A).
    const focused = focusAttentionReply();
    expect(focused?.w.pid).toBe("B");
    expect(attnCursorKey.value).toBe("asks:pid:B");
    expect(replyFocusRequest.value).toMatchObject({ key: "asks:pid:B" });
    expect(freezeReleases.value).toBe(releasesBefore + 1);
    expect(prefs.setRailCollapsedKey).toHaveBeenCalledWith("sec:next", false);
    expect(prefs.setPanelHidden).not.toHaveBeenCalled();

    const seq = replyFocusRequest.value.seq;
    clearReplyFocusRequest(seq + 99);
    expect(replyFocusRequest.value?.seq).toBe(seq);
    clearReplyFocusRequest(seq);
    expect(replyFocusRequest.value).toBeNull();

    // Cursor explicitly on non-replyable permission A refuses to jump to B.
    stepAttentionCursor(1); // wraps to A
    expect(focusAttentionReply()).toBeNull();
    expect(targetPermissionEntry()?.w.pid).toBe("A");
  });

  it("blurs focused attention card/tile controls on clearAttentionCursor so layoutFreeze unlatches", () => {
    const blur = vi.fn();
    vi.stubGlobal("document", {
      activeElement: { matches: (sel) => sel.includes(".next-name"), blur },
    });
    attnCursorKey.value = "broken:A";
    clearAttentionCursor();
    expect(attnCursorKey.value).toBeNull();
    expect(blur).toHaveBeenCalledTimes(1);
  });

  it("in lean mode with rail hidden, uncollapses Next without opening the lean rail and skips closed-pane events", async () => {
    vi.stubGlobal("location", { search: "?layout=lean" });
    vi.resetModules();
    const leanStore = await import("../../store.js");
    const leanFeed = await import("../alertFeed.js");
    const leanPanels = await import("../panels.js");

    railCollapsedState.value = { "sec:next": true };
    leanStore.alerts.value = [
      { id: "gone1", kind: "need_human", target: "closed:0", ts: 1, session: "closed", name: "gone", message: "hello?" },
    ];
    leanStore.windows.value = [
      pane("live1", { api_error: true }),
    ];

    expect(leanPanels.LEAN).toBe(true);
    expect(leanPanels.railHidden.value).toBe(true);

    const stepped = leanFeed.stepAttentionCursor(1);
    // Closed-pane event (e.w == null) is filtered out because BlipColumn doesn't render it.
    expect(stepped?.w?.pid).toBe("live1");
    expect(leanFeed.attnCursorKey.value).toBe("broken:live1");
    expect(prefs.setRailCollapsedKey).toHaveBeenCalledWith("sec:next", false);
    // Lean rail stays hidden: BlipColumn handles the highlight and flyout directly.
    expect(leanPanels.railHidden.value).toBe(true);
    expect(prefs.setPanelHidden).not.toHaveBeenCalled();

    leanFeed.clearAttentionCursor();
    leanStore.alerts.value = [];
    leanStore.windows.value = [];
  });

  it("in lean with the rail closed, a pane counts as highlighted only while its flyout shows", async () => {
    vi.stubGlobal("location", { search: "?layout=lean" });
    vi.resetModules();
    const leanStore = await import("../../store.js");
    const leanFeed = await import("../alertFeed.js");
    leanStore.windows.value = [pane("P", { api_error: true }), pane("Q", { api_error: true })];
    const isShown = () => leanFeed.isAttentionEntryHighlighted("broken:P");

    leanFeed.highlightAttentionEntry("broken:P");
    expect(isShown()).toBe(false);
    leanFeed.flyoutAt.value = { key: "next:broken:P" };
    expect(isShown()).toBe(true);
    // The pointer crosses another tile, then leaves the column.
    leanFeed.flyoutAt.value = { key: "next:broken:Q" };
    expect(isShown()).toBe(false);
    leanFeed.flyoutAt.value = null;
    expect(isShown()).toBe(false);

    // Highlighting it again asks the column for its flyout again.
    const before = leanFeed.highlightCount.value;
    leanFeed.highlightAttentionEntry("broken:P");
    expect(leanFeed.highlightCount.value).toBe(before + 1);
  });
});

describe("selectHistory and selectArchivedSession", () => {
  it("normalizes tab for selectHistory and persists last_selected", () => {
    selectHistory("closed");
    expect(railSelection.value).toBe("history:closed");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({ kind: "history", tab: "closed" });

    selectHistory("all");
    expect(railSelection.value).toBe("history:all");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({ kind: "history", tab: "all" });

    selectHistory("bogus");
    expect(railSelection.value).toBe("history:all");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({ kind: "history", tab: "all" });
  });

  it("encodes fromTab into archived:<tab>:<id> and ignores empty sessionId", () => {
    selectArchivedSession("sess-1", "closed");
    expect(railSelection.value).toBe("archived:closed:sess-1");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({
      kind: "archived",
      session_id: "sess-1",
      fromTab: "closed",
    });

    selectArchivedSession("sess-2", "weird");
    expect(railSelection.value).toBe("archived:all:sess-2");
    expect(prefs.setLastSelected).toHaveBeenLastCalledWith({
      kind: "archived",
      session_id: "sess-2",
      fromTab: "all",
    });

    prefs.setLastSelected.mockClear();
    selectArchivedSession("");
    expect(prefs.setLastSelected).not.toHaveBeenCalled();
  });
});
