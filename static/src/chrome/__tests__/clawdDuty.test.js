import { describe, expect, it } from "vitest";
import { DUTY_ORDER, dutyItems, nextMergeWatch, PARTY_S } from "../clawdDuty.js";

const NOW = 1_800_000_000;
const pane = (pid, extra = {}) => ({ pid, target: `s:${pid}`, name: `pane-${pid}`, agent: "claude", state: "idle", ...extra });
const kinds = (items) => items.map((i) => i.kind);

describe("dutyItems", () => {
  it("is empty when nothing needs anyone", () => {
    expect(dutyItems({ windows: [pane("a"), pane("b", { state: "working" })], nowSec: NOW })).toEqual([]);
  });

  it("orders every kind by DUTY_ORDER", () => {
    const items = dutyItems({
      windows: [
        pane("a", { state: "needs-input", waiting_for: "permission" }),
        pane("b", { api_error: true }),
        pane("c", { ci: "✗", pr: 7, repo_slug: "o/r" }),
        pane("d", { state: "done" }),
        pane("e", { context_pct: 91 }),
      ],
      parties: [{ key: "f#9", pid: "f", pr: 9, at: NOW - 5 }],
      update: { behind: 3, running: false }, nowSec: NOW,
    });
    expect(kinds(items)).toEqual(DUTY_ORDER);
    expect(DUTY_ORDER).toEqual(["bell", "api", "done", "merged", "ctx", "ci", "update"]);
  });

  it("skips the pane you're looking at, which the critter itself plays", () => {
    const windows = [
      pane("a", { state: "needs-input", waiting_for: "permission" }), pane("b", { api_error: true }),
      pane("c", { state: "done" }), pane("d", { context_pct: 95 }),
    ];
    for (const [pid, kind] of [["a", "bell"], ["b", "api"], ["c", "done"], ["d", "ctx"]]) {
      expect(kinds(dutyItems({ windows, selectedPid: pid, nowSec: NOW })), pid).not.toContain(kind);
    }
    const parties = [{ key: "a#9", pid: "a", pr: 9, at: NOW }];
    expect(dutyItems({ windows: [pane("a")], parties, selectedPid: "a", nowSec: NOW })).toEqual([]);
    expect(kinds(dutyItems({ windows: [pane("a")], parties, selectedPid: "b", nowSec: NOW }))).toEqual(["merged"]);
    // One you have seen in its pane stays silent once another pane is open.
    expect(dutyItems({ windows: [pane("a")], parties: [{ ...parties[0], isSeen: true }], selectedPid: "b", nowSec: NOW })).toEqual([]);
  });

  it("rings for need_human alerts, with the wait in minutes", () => {
    const windows = [pane("a")];
    const alerts = [{ id: 1, kind: "need_human", target: "s:a", ts: NOW - 700 }];
    const [bell] = dutyItems({ windows, alerts, nowSec: NOW });
    // An event row reveals its pane, as the rail's event row does.
    expect(bell).toMatchObject({ kind: "bell", count: 1, target: { action: "reveal", target: "s:a" } });
    expect(bell.phrase).toBe("pane-a needs you (11 min)");
  });

  it("ages a live question from the server's needs-input stamp, oldest first", () => {
    const windows = [pane("a", { state: "needs-input", waiting_for: "permission", needs_since: NOW - 30 }),
      pane("b", { state: "needs-input", asked_question: true, needs_since: NOW - 900 })];
    expect(dutyItems({ windows, nowSec: NOW })[0]).toMatchObject({ count: 2, target: { action: "needs", pid: "b" } });
  });

  it("counts a pane once when it has both a live row and a need_human event", () => {
    // Claude notifies while its pane already sits in needs-input: one pane, one ring.
    const windows = [pane("a", { state: "needs-input", waiting_for: "permission", needs_since: NOW - 30 })];
    const alerts = [{ id: 1, kind: "need_human", target: "s:a", ts: NOW - 20 }];
    const [bell] = dutyItems({ windows, alerts, nowSec: NOW });
    expect(bell).toMatchObject({ count: 1, target: { action: "needs", pid: "a" } });
    expect(bell.phrase).toBe("pane-a needs you");
  });

  it("ages a pane from its oldest unanswered event, as the rail's urgency tier does", () => {
    // After a reload needs_since can be fresh while the pane has been asking for
    // an hour; the rail marks it wait-urgent from the event, and so does Clawd.
    const windows = [pane("a", { state: "needs-input", waiting_for: "permission", needs_since: NOW - 30 })];
    const alerts = [{ id: 1, kind: "need_human", target: "s:a", ts: NOW - 700 }];
    expect(dutyItems({ windows, alerts, nowSec: NOW })[0]).toMatchObject({ phrase: "pane-a needs you (11 min)" });
  });

  it("opens live rows the rail's way and event rows by revealing them", () => {
    // The dismissal itself lives in alertFeed's openNeedsPane / openReadyPane,
    // shared with the rail (alertFeed.test.js); here, which path a click takes.
    expect(dutyItems({ windows: [pane("d", { state: "done" })], nowSec: NOW })[0].target)
      .toEqual({ action: "ready", pid: "d", says: "open pane-d" });
    const event = dutyItems({ windows: [pane("d")], alerts: [{ id: 2, kind: "done", target: "s:d", ts: NOW - 5 }], nowSec: NOW });
    expect(event[0].target).toMatchObject({ action: "reveal", target: "s:d" });
  });

  it("counts finished panes, not their done events", () => {
    const alerts = [{ id: 1, kind: "done", target: "s:a", ts: NOW - 50 }, { id: 2, kind: "done", target: "s:a", ts: NOW - 20 }];
    expect(dutyItems({ windows: [pane("a", { state: "working" })], alerts, nowSec: NOW })[0])
      .toMatchObject({ kind: "done", count: 1, phrase: "pane-a finished" });
  });

  it("respects the rail's dismissals", () => {
    const windows = [pane("a", { state: "needs-input", asked_question: true }), pane("b", { state: "done" })];
    expect(dutyItems({ windows, dismissedNeedsPids: new Set(["a"]), dismissedReadyPids: new Set(["b"]), nowSec: NOW })).toEqual([]);
  });

  it("counts a failing PR once however many panes share it, and only while open", () => {
    const windows = [pane("a", { ci: "✗", pr: 9000, repo_slug: "o/r" }), pane("b", { ci: "✗", pr: 9000, repo_slug: "o/r" }),
      pane("c", { ci: "✗", pr: 12, repo_slug: "o/r", pr_state: "merged" }), pane("d", { ci: "✓", pr: 13 })];
    expect(dutyItems({ windows, nowSec: NOW })[0])
      .toMatchObject({ kind: "ci", count: 1, phrase: "PR #9000 is failing CI", target: { action: "select", pid: "a" } });
    expect(kinds(dutyItems({ windows, selectedPid: "b", nowSec: NOW }))).not.toContain("ci");
  });

  it("aims a failing PR at the pane its Next card opens, not the first in window order", () => {
    const windows = [pane("a", { ci: "✗", pr: 9000, repo_slug: "o/r" }),
      pane("b", { ci: "✗", pr: 9000, repo_slug: "o/r", pr_linked: true })];
    expect(dutyItems({ windows, nowSec: NOW })[0].target).toMatchObject({ action: "select", pid: "b" });
  });

  it("is on duty for exactly what the rail's Next lists, so the two never disagree", () => {
    const counts = (windows, alerts = []) =>
      Object.fromEntries(dutyItems({ windows, alerts, nowSec: NOW }).map((i) => [i.kind, i.count]));
    const red = { pr: 12, repo_slug: "o/r", ci: "✗", pr_state: "open" };
    // An agent already working on its API error or its red CI doesn't need you
    // yet, and a shell window showing a red PR is nobody to ask.
    expect(counts([pane("a", { state: "working", api_error: true })])).toEqual({});
    expect(counts([pane("b", { state: "working", ...red })])).toEqual({});
    expect(counts([pane("c", { agent: null, state: "shell", ...red })])).toEqual({});
    // One pane, one duty: broken outranks done, and asking outranks both.
    expect(counts([pane("d", { state: "done", completed_at: NOW - 60, ...red })])).toEqual({ ci: 1 });
    expect(counts([pane("e", { state: "done", completed_at: NOW - 60, api_error: true })])).toEqual({ api: 1 });
    expect(counts([pane("f", { state: "done", completed_at: NOW - 60 })],
      [{ id: 1, kind: "need_human", target: "s:f", ts: NOW - 120 }])).toEqual({ bell: 1 });
  });

  it("names a nearly-full window by its percent", () => {
    const windows = [pane("a", { context_pct: 70 }), pane("b", { context_pct: 84 })];
    expect(dutyItems({ windows, nowSec: NOW })[0])
      .toMatchObject({ kind: "ctx", count: 1, cost: false, phrase: "pane-b is running out of context (84%)" });
  });

  it("names the API status code when there is one", () => {
    expect(dutyItems({ windows: [pane("a", { api_error: true, api_error_code: 500 })], nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 1,
        phrase: "the Anthropic API is erroring (HTTP 500) in 1 pane, not your code",
        target: { action: "select", pid: "a" },
      });
    expect(dutyItems({ windows: [pane("a", { api_error: true, api_error_code: null })], nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 1,
        phrase: "the Anthropic API is erroring in 1 pane, not your code",
      });
    expect(dutyItems({ windows: [pane("a", { api_error: true })], nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 1,
        phrase: "the Anthropic API is erroring in 1 pane, not your code",
      });
  });

  it("picks one lead pane for both the code and the target across multiple API-error panes", () => {
    const bothCoded = [pane("a", { api_error: true, api_error_code: 503 }), pane("b", { api_error: true, api_error_code: 529 })];
    expect(dutyItems({ windows: bothCoded, nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 2,
        phrase: "the Anthropic API is erroring (HTTP 503) in 2 panes, not your code",
        target: { pid: "a" },
      });
    const firstUncoded = [pane("a", { api_error: true, api_error_code: null }), pane("b", { api_error: true, api_error_code: 429 })];
    expect(dutyItems({ windows: firstUncoded, nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 2,
        phrase: "the Anthropic API is erroring (HTTP 429) in 2 panes, not your code",
        target: { pid: "b" },
      });
    // Excluding the selected pane drops its code too.
    expect(dutyItems({ windows: bothCoded, selectedPid: "a", nowSec: NOW })[0])
      .toMatchObject({
        kind: "api", count: 1,
        phrase: "the Anthropic API is erroring (HTTP 529) in 1 pane, not your code",
        target: { pid: "b" },
      });
  });

  it("names a cost-hot pane by its cost, not as running out of context", () => {
    const hint = "each call re-reads 480k of context; clearing pays for itself in ~12 min at this pace";
    expect(dutyItems({ windows: [pane("c", { ctx_class: "hot", context_pct: 40, ctx_hint: hint })], nowSec: NOW })[0])
      .toMatchObject({ count: 1, cost: true, phrase: `pane-c is costly to keep carrying: ${hint}` });
    expect(dutyItems({ windows: [pane("c", { ctx_class: "hot", context_pct: 40 }), pane("d", { context_pct: 90 })], nowSec: NOW })[0])
      .toMatchObject({ count: 2, phrase: "2 panes worth compacting", target: { pid: "d" } });
  });

  it("ends a merge party after ten minutes", () => {
    const parties = [{ key: "a#9", pid: "a", pr: 9, at: NOW - PARTY_S }];
    expect(dutyItems({ parties, nowSec: NOW })).toEqual([]);
    expect(dutyItems({ windows: [pane("a")], parties, nowSec: NOW - 1 })[0]).toMatchObject({ kind: "merged", phrase: "PR #9 merged 🎉" });
  });

  it("aims a party's click at its pane by pid, or just ends it once the pane is gone", () => {
    const parties = [{ key: "a#9", pid: "a", pr: 9, at: NOW }];
    expect(dutyItems({ windows: [pane("a")], parties, nowSec: NOW })[0].target)
      .toEqual({ action: "party", key: "a#9", pid: "a", says: "open pane-a" });
    expect(dutyItems({ windows: [], parties, nowSec: NOW })[0].target)
      .toEqual({ action: "party", key: "a#9", pid: null, says: "end the party" });
  });

  it("offers the update only when behind and not already running", () => {
    expect(kinds(dutyItems({ update: { behind: 2, running: false }, nowSec: NOW }))).toEqual(["update"]);
    expect(dutyItems({ update: { behind: 2, running: true }, nowSec: NOW })).toEqual([]);
    expect(dutyItems({ update: { behind: 0 }, nowSec: NOW })).toEqual([]);
  });

  it("offers the update when a restart is pending and not already running", () => {
    const rp = { release: "v0.11.0", ahead: 0, sha: "6a4af21e" };
    const items = dutyItems({ update: { behind: 0, running: false, restart_pending: rp }, nowSec: NOW });
    expect(items).toEqual([
      {
        kind: "update",
        count: 1,
        phrase: "periscope v0.11.0 is ready — restart to load it",
        target: { action: "update", says: "restart periscope" },
      },
    ]);
    expect(dutyItems({ update: { behind: 0, running: true, restart_pending: rp }, nowSec: NOW })).toEqual([]);
    // Remote release takes precedence over a local restart pending.
    const both = dutyItems({ update: { behind: 2, target: "v0.12.0", running: false, restart_pending: rp }, nowSec: NOW });
    expect(both).toHaveLength(1);
    expect(both[0].phrase).toBe("periscope v0.12.0 is out");
  });
});

describe("merge watch", () => {
  it("throws a party only on open → merged for the same PR", () => {
    const open = [pane("a", { pr: 9, pr_state: "open" })];
    const done = [pane("a", { pr: 9, pr_state: "merged" })];
    let m = nextMergeWatch({ states: {}, parties: [] }, open, NOW);
    expect(m.parties).toEqual([]);
    m = nextMergeWatch(m, [pane("a", { pr: 9 })], NOW + 3); // a cold cache drops pr_state for a poll
    m = nextMergeWatch(m, done, NOW + 6);
    expect(m.parties).toEqual([{ key: "a#9", pid: "a", pr: 9, at: NOW + 6 }]);
    expect(nextMergeWatch(m, done, NOW + 9).parties).toHaveLength(1);
  });

  it("never parties on a first sighting, a close, or a different PR", () => {
    expect(nextMergeWatch({ states: {}, parties: [] }, [pane("a", { pr: 9, pr_state: "merged" })], NOW).parties).toEqual([]);
    const states = { a: { pr: 9, state: "open" } };
    expect(nextMergeWatch({ states, parties: [] }, [pane("a", { pr: 9, pr_state: "closed" })], NOW).parties).toEqual([]);
    expect(nextMergeWatch({ states, parties: [] }, [pane("a", { pr: 10, pr_state: "merged" })], NOW).parties).toEqual([]);
  });
});
