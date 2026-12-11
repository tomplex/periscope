import { describe, expect, it } from "vitest";
import { prKey } from "../../split/attention.js";
import { detect, GRACE_PASSES, PR_PASSES, questionKey } from "../detect.js";

const NOW = 1_000_000;
const win = (over = {}) => ({
  pid: "p1", target: "s:1", session: "s", name: "pane", branch: "b", state: "idle",
  focused_at: 0, acted_at: 0, ...over,
});
const ask = (over = {}) => ({ id: "a1", kind: "need_human", pane_id: "%1", target: "s:1", ts: NOW - 5, message: "which db?", ...over });

// Seed with `before`, then return the events `after` announces.
function step(before, after) {
  const seeded = detect(null, before, NOW).state;
  return detect(seeded, after, NOW);
}
const kinds = (r) => r.events.map((e) => e.kind);
// `n` more passes of `snap`, 3 s apart; returns the last state.
function passes(state, snap, n, t0 = NOW) {
  for (let i = 1; i <= n; i++) state = detect(state, snap, t0 + 3 * i).state;
  return state;
}

describe("detect", () => {
  it("announces nothing on the first snapshot, whatever is already there", () => {
    const r = detect(null, { windows: [win({ state: "needs-input" }), win({ pid: "p2", state: "done" })], alerts: [ask()] }, NOW);
    expect(r.events).toEqual([]);
  });

  it("announces each needs-input episode once", () => {
    const waiting = { windows: [win({ state: "needs-input", needs_since: 100 })] };
    const r = step({ windows: [win()] }, waiting);
    expect(kinds(r)).toEqual(["needs_input"]);
    expect(detect(r.state, waiting, NOW).events).toEqual([]);
    // A new episode of the same pane is new news.
    expect(kinds(detect(r.state, { windows: [win({ state: "needs-input", needs_since: 200 })] }, NOW))).toEqual(["needs_input"]);
  });

  it("announces an agent's question, but not alongside the same pane's dialog", () => {
    expect(kinds(step({ windows: [win()], alerts: [] }, { windows: [win()], alerts: [ask()] }))).toEqual(["question"]);
    const both = { windows: [win({ state: "needs-input" })], alerts: [ask()] };
    expect(kinds(step({ windows: [win()], alerts: [] }, both))).toEqual(["needs_input"]);
  });

  it("skips dismissed and acked questions", () => {
    const before = { windows: [win()], alerts: [] };
    expect(step(before, { windows: [win()], alerts: [ask()], dismissedAlertIds: new Set(["a1"]) }).events).toEqual([]);
    expect(step(before, { windows: [win({ focused_at: NOW })], alerts: [ask()] }).events).toEqual([]);
  });

  it("announces each finished turn once, unless its READY row was dismissed", () => {
    const done = { windows: [win({ state: "done", completed_at: 500 })] };
    expect(kinds(step({ windows: [win()] }, done))).toEqual(["done"]);
    expect(step({ windows: [win()] }, { ...done, dismissedReadyPids: new Set(["p1"]) }).events).toEqual([]);
  });

  it("announces CI turning red on an open PR, once per transition", () => {
    const pr = (ci, over = {}) => ({ windows: [win({ pr: 7, repo_slug: "o/r", ci, ...over })] });
    const r = step(pr("⟳"), pr("✗"));
    expect(kinds(r)).toEqual(["ci_failed"]);
    expect(detect(r.state, pr("✗"), NOW).events).toEqual([]);
    // Re-run, red again: a new failure.
    const green = detect(r.state, pr("⟳"), NOW).state;
    expect(kinds(detect(green, pr("✗"), NOW))).toEqual(["ci_failed"]);
    // A PR first seen red, or a closed one, says nothing.
    expect(step({ windows: [] }, pr("✗")).events).toEqual([]);
    expect(step(pr("⟳", { pr_state: "closed" }), pr("✗", { pr_state: "closed" })).events).toEqual([]);
  });

  it("doesn't let a cold linked PR reset its CI state", () => {
    const red = { windows: [win({ pr: 7, repo_slug: "o/r", pr_linked: true, pr_state: "open", ci: "✗" })] };
    const cold = { windows: [win({ pr: 7, repo_slug: "o/r", pr_linked: true })] };
    const between = step(red, cold);
    expect(between.events).toEqual([]);
    expect(detect(between.state, red, NOW).events).toEqual([]);
    // A PR first linked while red, its cache still cold at first: only recorded.
    const linked = detect(detect(null, { windows: [win()] }, NOW).state, cold, NOW).state;
    expect(detect(linked, red, NOW).events).toEqual([]);
  });

  it("counts a PR once however many panes show it", () => {
    const panes = (ci) => ({ windows: [win({ pr: 7, repo_slug: "o/r", ci }), win({ pid: "p2", target: "s:2", pr: 7, repo_slug: "o/r", ci })] });
    expect(kinds(step(panes("⟳"), panes("✗")))).toEqual(["ci_failed"]);
  });

  it("announces a linked PR merging, and keeps a PR missing from a poll", () => {
    const linked = (pr_state) => ({ windows: [win({ pr: 7, repo_slug: "o/r", pr_state })] });
    expect(kinds(step(linked("open"), linked("merged")))).toEqual(["pr_merged"]);
    const gone = detect(detect(null, linked("open"), NOW).state, { windows: [] }, NOW).state;
    expect(kinds(detect(gone, linked("merged"), NOW))).toEqual(["pr_merged"]);
    expect(step({ windows: [] }, linked("merged")).events).toEqual([]);
  });

  it("forgets a PR no pane has shown for PR_PASSES passes", () => {
    const open = { windows: [win({ pr: 7, repo_slug: "o/r", pr_state: "open", ci: "⟳" })] };
    const kept = passes(detect(null, open, NOW).state, { windows: [win()] }, PR_PASSES);
    expect(Object.keys(kept.prs)).toEqual(["o/r#7"]);
    const gone = passes(kept, { windows: [win()] }, 1);
    expect(gone.prs).toEqual({});
    expect(gone.ci).toEqual({});
    expect(gone.prAt).toEqual({});
    // Seen again after that: recorded, not announced.
    expect(detect(gone, { windows: [win({ pr: 7, repo_slug: "o/r", pr_state: "merged" })] }, NOW).events).toEqual([]);
  });

  it("resumes from a saved state: news that arrived meanwhile is announced once", () => {
    const saved = detect(null, { windows: [win()] }, NOW).state;
    const after = { windows: [win({ state: "needs-input", needs_since: 9 })] };
    const r = detect(JSON.parse(JSON.stringify(saved)), after, NOW);
    expect(kinds(r)).toEqual(["needs_input"]);
    expect(detect(r.state, after, NOW).events).toEqual([]);
  });

  it("keeps a missing key for GRACE_PASSES passes, then prunes it", () => {
    const r = step({ windows: [win()] }, { windows: [win({ state: "needs-input", needs_since: 1 })] });
    const missing = passes(r.state, { windows: [win()] }, GRACE_PASSES);
    expect(Object.keys(missing.seen)).toEqual(["needs:p1@1"]);
    expect(Object.keys(passes(missing, { windows: [win()] }, 1).seen)).toEqual([]);
  });

  it("doesn't re-announce after empty polls within the grace, does after it", () => {
    const waiting = { windows: [win({ state: "needs-input", needs_since: 9 }), win({ pid: "p2", target: "s:2", state: "done", completed_at: 5 })] };
    const r = step({ windows: [] }, waiting);
    expect(kinds(r)).toEqual(["needs_input", "done"]);
    for (const n of [1, GRACE_PASSES]) {
      expect(detect(passes(r.state, { windows: [] }, n), waiting, NOW + 999).events).toEqual([]);
    }
    // Absent for longer than the grace: it's news again.
    expect(kinds(detect(passes(r.state, { windows: [] }, GRACE_PASSES + 1), waiting, NOW + 999))).toEqual(["needs_input", "done"]);
  });

  it("counts a long sleep or a relaunch as no passes: nothing replays", () => {
    const all = { windows: [win({ state: "needs-input", needs_since: 9 }), win({ pid: "p2", target: "s:2", state: "done", completed_at: 5 }), win({ pid: "p3", target: "s:3" })], alerts: [ask({ target: "s:3" })] };
    const r = step({ windows: [] }, all);
    expect(kinds(r)).toEqual(["needs_input", "question", "done"]);
    expect(detect(r.state, all, NOW + 3600).events).toEqual([]);
    expect(detect(JSON.parse(JSON.stringify(r.state)), all, NOW + 600).events).toEqual([]);
  });

  it("treats an old-format saved state (seen: { key: true }) as expired", () => {
    const waiting = { windows: [win({ state: "needs-input", needs_since: 9 })] };
    const r = detect({ seen: { "needs:p1@9": true }, ci: {}, prs: {} }, waiting, NOW);
    expect(kinds(r)).toEqual(["needs_input"]);
    expect(r.state.seen["needs:p1@9"]).toBe(r.state.pass);
    // So is one that held seconds, which would otherwise never age out.
    const secs = detect({ seen: { "needs:p1@9": NOW }, ci: {}, prs: {} }, waiting, NOW);
    expect(kinds(secs)).toEqual(["needs_input"]);
  });

  it("keeps dismissed items seen, so a resume with empty dismissals doesn't replay them", () => {
    const roundTrip = (st) => JSON.parse(JSON.stringify(st));
    // A done row dismissed, then the webview recycles.
    const done = { windows: [win({ state: "done", completed_at: 500 })] };
    const d = step({ windows: [win()] }, { ...done, dismissedReadyPids: new Set(["p1"]) });
    expect(d.events).toEqual([]);
    expect(detect(roundTrip(d.state), { ...done, dismissedReadyPids: new Set() }, NOW + 5).events).toEqual([]);
    // However long the app was gone (persist resumes up to 15 min).
    expect(detect(roundTrip(d.state), { ...done, dismissedReadyPids: new Set() }, NOW + 600).events).toEqual([]);
    // A dismissed question, the same.
    const q = step({ windows: [win()], alerts: [] }, { windows: [win()], alerts: [ask()], dismissedAlertIds: new Set(["a1"]) });
    expect(q.events).toEqual([]);
    expect(detect(roundTrip(q.state), { windows: [win()], alerts: [ask()] }, NOW + 5).events).toEqual([]);
    // A dismissed soft needs-input row, the same.
    const soft = { windows: [win({ state: "needs-input", needs_since: 9, asked_question: true })] };
    const n = step({ windows: [win()] }, { ...soft, dismissedNeedsPids: new Set(["p1"]) });
    expect(n.events).toEqual([]);
    expect(detect(roundTrip(n.state), soft, NOW + 5).events).toEqual([]);
  });

  it("announces a question its pane's dialog hid, once the dialog closes", () => {
    const hidden = { windows: [win({ state: "needs-input", needs_since: 9 })], alerts: [ask()] };
    const r = step({ windows: [win()], alerts: [] }, hidden);
    expect(kinds(r)).toEqual(["needs_input"]);
    const closed = detect(r.state, { windows: [win()], alerts: [ask()] }, NOW + 3);
    expect(kinds(closed)).toEqual(["question"]);
    expect(detect(closed.state, { windows: [win()], alerts: [ask()] }, NOW + 6).events).toEqual([]);
    // Engaged through periscope after the question: acked, so it stays quiet.
    expect(detect(r.state, { windows: [win({ acted_at: NOW })], alerts: [ask()] }, NOW + 3).events).toEqual([]);
    // Announced before a dialog opened, then hidden past the grace: still seen.
    const asked = step({ windows: [win()], alerts: [] }, { windows: [win()], alerts: [ask()] });
    expect(kinds(asked)).toEqual(["question"]);
    let st = asked.state;
    st = passes(st, hidden, GRACE_PASSES + 5);
    expect(detect(st, { windows: [win()], alerts: [ask()] }, NOW + 999).events).toEqual([]);
  });

  it("doesn't replay a question when a server restart regenerates its id", () => {
    const asked = step({ windows: [win()], alerts: [] }, { windows: [win()], alerts: [ask()] });
    expect(kinds(asked)).toEqual(["question"]);
    expect(detect(asked.state, { windows: [win()], alerts: [ask({ id: "rehydrated" })] }, NOW + 3).events).toEqual([]);
    // A rename moves the target, not the pane id.
    expect(detect(asked.state, { windows: [win({ target: "t:1" })], alerts: [ask({ target: "t:1" })] }, NOW + 3).events).toEqual([]);
    // Dismissed, then restarted: still seen.
    const q = step({ windows: [win()], alerts: [] }, { windows: [win()], alerts: [ask()], dismissedAlertIds: new Set(["a1"]) });
    expect(detect(q.state, { windows: [win()], alerts: [ask({ id: "rehydrated" })] }, NOW + 3).events).toEqual([]);
  });

  it("keys a question by pane, time and message", () => {
    expect(questionKey(ask())).toBe(questionKey(ask({ id: "other", target: "x:9" })));
    expect(questionKey(ask())).not.toBe(questionKey(ask({ message: "which table?" })));
    expect(questionKey(ask())).not.toBe(questionKey(ask({ pane_id: "%2" })));
    expect(questionKey(ask())).not.toBe(questionKey(ask({ ts: NOW })));
  });

  it("keys a PR by repo and number", () => {
    expect(prKey({ repo_slug: "o/r", pr: 7 })).toBe("o/r#7");
    expect(prKey({ repo_key: "/x", pr: 7 })).toBe("/x#7");
  });
});
