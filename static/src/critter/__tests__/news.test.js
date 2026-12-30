import { expect, test } from "vitest";
import { newsTeller } from "../news";

const working = { state: "working" };
const idle = { state: "idle" };
const asked = (at = 1, more = {}) => ({ at, is: "asked", by: "person", ...more });
const tool = (at, id, name = "Bash") => ({ at, is: "tool", id, name });
const over = (at, id, more = {}) => ({ at, is: "tool_over", id, ...more });
const work = (events = [], more = {}) => ({ events, subagents: [], background: [], ...more });
const look = (events, pane = working, more = {}) => ({ pane, work: work(events, more), walls: null, now: 0 });

// Tells each look in turn, and answers the news of the last one.
const lastOf = (...looks) => {
  const tell = newsTeller();
  return looks.map((one, stateSeq) => tell({ stateSeq, ...one })).at(-1);
};
const kinds = (news) => news.map((one) => one.is);
const BEGINS = ["asked", "comesUp", "begins", "asks"];

test("a prompt starts a response", () => {
  expect(lastOf(look([], idle), look([asked(2)]))).toEqual([
    { is: "asked", by: "person", over: [], isOngoing: false, isMeanwhile: false },
    { is: "comesUp" }, { is: "begins", at: 2000 }, { is: "asks" },
  ]);
});

test("a tool that runs goes on until its end", () => {
  const starts = [asked(), tool(2, "a")];
  expect(lastOf(look([asked()]), look(starts))).toEqual([{ is: "through" }, { is: "answered" }, { is: "tool", id: "a", act: "command" }]);
  expect(lastOf(look([asked()]), look(starts), look(starts))).toEqual([]);
  expect(lastOf(look([asked()]), look(starts), look([...starts, over(9, "a")]))).toEqual([{ is: "toolOver", id: "a" }, { is: "asks" }]);
});

test("a tool that starts and ends between two looks is over one look later, so that it shows", () => {
  const read = [asked(), tool(2, "a", "Read"), over(2, "a")];
  expect(kinds(lastOf(look([asked()]), look(read)))).toEqual(["through", "answered", "tool"]);
  expect(lastOf(look([asked()]), look(read), look(read))).toEqual([{ is: "toolOver", id: "a" }, { is: "asks" }]);
  // Unless there is something newer to show.
  const news = lastOf(look([asked()]), look([...read, tool(3, "b", "Edit")]));
  expect(news.filter(({ is }) => is === "tool" || is === "toolOver")).toEqual([
    { is: "tool", id: "a", act: "read" }, { is: "toolOver", id: "a" }, { is: "tool", id: "b", act: "code" },
  ]);
});

test("a request goes out only when the last of the tools is over", () => {
  const both = [asked(), tool(2, "a"), tool(2, "b")];
  expect(kinds(lastOf(look(both), look([...both, over(3, "a")])))).toEqual(["toolOver"]);
});

test("housekeeping shows nothing", () => {
  expect(lastOf(look([asked()]), look([asked(), tool(2, "a", "TodoWrite"), over(2, "a")]))).toEqual([]);
});

test("a failed command is a mishap, and your no ends the response", () => {
  const starts = [asked(), tool(2, "a")];
  expect(kinds(lastOf(look(starts), look([...starts, over(3, "a", { failed: true })])))).toEqual(["mishap", "toolOver", "asks"]);
  expect(lastOf(look(starts), look([...starts, over(3, "a", { denied: true }), { at: 3, is: "ended", how: "aborted" }]))).toEqual([
    { is: "toldNo" }, { is: "toolOver", id: "a" }, { is: "ends", how: "aborted" }, { is: "endedAt", at: 3000 },
  ]);
});

test("an answer is written while it streams, and after it Claude thinks", () => {
  const writes = { state: "working", writing: true };
  const said = [asked(), { at: 3, is: "text" }];
  expect(lastOf(look([asked()]), look([asked()], writes))).toEqual([{ is: "through" }, { is: "writes", act: "reply" }]);
  expect(lastOf(look([asked()]), look([asked()], writes), look(said, writes))).toEqual([]);
  expect(kinds(lastOf(look([asked()]), look(said)))).toEqual(["through", "writes"]);
  expect(lastOf(look([asked()]), look(said), look(said))).toEqual([{ is: "thinks" }]);
});

test("a message goes to a subagent or to another session, and a letter comes in", () => {
  const more = { subagents: [{ id: "s1", parent: null }] };
  const start = [asked()];
  expect(lastOf(look(start, working, more), look([...start, { at: 2, is: "sent", to: "s1" }], working, more))).toEqual([
    { is: "sends" }, { is: "sent", to: "s1", all: [{ id: "s1", is: "working" }] },
  ]);
  expect(lastOf(look(start), look([...start, { at: 2, is: "sent", to: null }]))).toEqual([{ is: "letter", way: "out" }]);
  expect(kinds(lastOf(look(start), look([...start, asked(2, { by: "session", meanwhile: true })])))).toEqual(["asked", "letter"]);
  expect(kinds(lastOf(look(start), look([...start, asked(2, { meanwhile: true })])))).toEqual(["asked", "page"]);
});

test("a subagent comes, works for another one, and goes the way it ended", () => {
  const s1 = { id: "s1", parent: null };
  const s2 = { id: "s2", parent: "s1" };
  const all = [{ id: "s1", is: "working" }, { id: "s2", is: "working", parent: "s1" }];
  expect(lastOf(look([asked()]), look([asked()], working, { subagents: [s1, s2] }))).toEqual([
    { is: "agentBegan", id: "s1" }, { is: "placed", id: "s1", all },
    { is: "startsAgents" }, { is: "agentBegan", id: "s2" }, { is: "placed", id: "s2", all },
  ]);
  expect(lastOf(look([asked()], working, { subagents: [s1] }), look([asked()]))).toEqual([{ is: "agentEnded", id: "s1", how: undefined }]);
  const failed = [asked(2, { by: "note" }), { at: 2, is: "over", id: "s1", how: "failed" }];
  expect(lastOf(look([], idle, { subagents: [s1] }), look(failed)).at(-1)).toEqual({ is: "agentEnded", id: "s1", how: "failed" });
  expect(lastOf(look([asked()]), look([asked()], working, { subagents: [{ ...s1, run: "w1" }] })).slice(0, 2)).toEqual([
    { is: "inSwarm", id: "s1", run: "w1" }, { is: "agentBegan", id: "s1" },
  ]);
});

test("what runs in the background is left running, has news, and is over", () => {
  const start = [asked()];
  const runs = { background: [{ id: "b1", kind: "watch" }] };
  const left = [...start, { at: 2, is: "background", id: "b1", kind: "watch" }];
  expect(lastOf(look(start), look(left, working, runs))).toEqual([
    { is: "started", ids: ["b1"] }, { is: "listed", all: runs.background },
  ]);
  // A monitor whose time was over before this look.
  expect(lastOf(look(start), look(left))).toEqual([{ is: "started", ids: ["b1"] }]);
  const news = [asked(5, { by: "note" }), { at: 5, is: "news", id: "b1" }];
  expect(lastOf(look([], idle, runs), look(news, working, runs))[0]).toEqual({ is: "asked", by: "note", over: [], isOngoing: true, isMeanwhile: false });
  const done = [asked(5, { by: "note" }), { at: 5, is: "over", id: "b1", how: "completed" }];
  const told = lastOf(look([], idle, runs), look(done));
  expect(told[0]).toMatchObject({ is: "asked", over: ["b1"], isOngoing: false });
  expect(told).toContainEqual({ is: "over", id: "b1", how: "completed" });
});

test("a reminder waits, and goes off before the count changes", () => {
  const waits = { background: [{ id: "r", kind: "reminder" }, { id: "l", kind: "loop" }] };
  expect(lastOf(look([], idle), look([], idle, waits))).toEqual([{ is: "planned", once: 1, often: 1 }]);
  expect(kinds(lastOf(look([], idle, waits), look([asked(3, { by: "schedule" })])))).toEqual([...BEGINS, "planned"]);
});

test("a compaction lasts as long as the screen says so", () => {
  const compacts = { state: "working", spinner: "Compacting" };
  const done = [{ at: 9, is: "compacted" }];
  expect(lastOf(look([], idle), look([], compacts))).toEqual([{ is: "compacts", id: 1 }]);
  expect(lastOf(look([], idle), look([], compacts), look(done, compacts))).toEqual([{ is: "compacted", id: 1, isDone: true }]);
  expect(lastOf(look([], idle), look([], compacts), look(done, compacts), look(done, idle))).toEqual([]);
  expect(lastOf(look([], idle), look([], compacts), look([], idle))).toEqual([{ is: "compacted", id: 1, isDone: false }]);
});

test("a request that fails is tried again, and one that failed for good ends once the pane rests", () => {
  const failed = [asked(), { at: 2, is: "error", why: "overloaded" }];
  expect(lastOf(look([asked()]), look([asked(), { at: 2, is: "retry" }]))).toEqual([{ is: "triesAgain" }]);
  expect(lastOf(look([asked()]), look(failed))).toEqual([{ is: "failed", why: "noAnswer" }]);
  const rests = look(failed, idle);
  const quiet = Array(3).fill(rests);
  expect(lastOf(look([asked()]), rests, ...quiet.slice(1))).toEqual([]);
  // The same state again says nothing new about the pane.
  expect(lastOf(look([asked()]), ...Array(20).fill({ ...rests, stateSeq: 1 }))).toEqual([]);
  expect(lastOf(look([asked()]), rests, ...quiet)).toEqual([{ is: "ends", how: "error" }, { is: "endedAt", at: 0 }]);
});

test.each([
  ["overloaded", "noAnswer"], ["server_error", "noAnswer"], ["rate_limit", "noUsage"], ["billing_error", "noUsage"],
  ["authentication_failed", "noEntry"], ["something_new", "other"],
])("the API error %s means %s", (why, means) => {
  expect(lastOf(look([asked()]), look([asked(), { at: 2, is: "error", why }]))).toEqual([{ is: "failed", why: means }]);
});

test("the end of a response that a queued prompt hid is told first", () => {
  expect(kinds(lastOf(look([asked()]), look([asked(9)])))).toEqual(["ends", "endedAt", ...BEGINS]);
});

test("a prompt that waited until a tool was over is older than that tool, and still news", () => {
  const start = [asked(), tool(7, "a")];
  const news = lastOf(look(start), look([...start, over(60, "a"), asked(5, { meanwhile: true })]));
  expect(kinds(news)).toEqual(["toolOver", "asks", "asked", "page"]);
});

test("without its transcript a session has nobody at work and nothing in the background", () => {
  const busy = look([asked()], working, { subagents: [{ id: "s1", parent: null }], background: [{ id: "b1", kind: "command" }] });
  const news = lastOf(busy, { pane: { state: "shell" }, work: null, walls: null, now: 0 });
  expect(news).toContainEqual({ is: "agentEnded", id: "s1", how: undefined });
  expect(news).toContainEqual({ is: "listed", all: [] });
});

test("Claude's working word, when it changes", () => {
  const says = (spinner) => look([asked()], { state: "working", spinner });
  expect(lastOf(says(null), says("Juggling"))).toEqual([{ is: "word", word: "Juggling" }]);
  expect(lastOf(says("Juggling"), says("Juggling"))).toEqual([]);
  expect(lastOf(says("Juggling"), says(null))).toEqual([]);
});

test("plan mode and the context, when they change", () => {
  const plans = { state: "idle", plan_mode: true, context_pct: 83 };
  expect(lastOf(look([], idle), look([], plans))).toEqual([{ is: "planMode", isPlanning: true }, { is: "fills", full: 0.83 }]);
  expect(lastOf(look([], idle), look([], plans), look([], plans))).toEqual([]);
});

test("out of usage counts only while the pane does not work", () => {
  const out = (pane) => ({ ...look([], { agent: "claude", ...pane }), walls: { until: 60 }, now: 5 });
  const [news] = lastOf(look([], idle), out(idle));
  expect(news).toMatchObject({ is: "usage", spent: { from: 5, until: 60_000 } });
  expect(lastOf(look([], idle), out(working))).toEqual([]);
  expect(lastOf(out(idle), look([], idle))).toEqual([{ is: "usage", spent: undefined }]);
  // The walls are of Claude's accounts.
  expect(lastOf(look([], idle), out({ state: "idle", agent: "codex" }))).toEqual([]);
});

test("the first look tells what is true now, and nothing old", () => {
  const old = [asked(), tool(2, "a"), over(3, "a", { failed: true }), { at: 4, is: "sent", to: null }];
  expect(lastOf(look([...old, { at: 5, is: "ended", how: "answer" }], idle))).toEqual([]);
  expect(kinds(lastOf(look([...old, tool(5, "b", "Edit")])))).toEqual([...BEGINS, "through", "answered", "tool"]);
  // A response that nobody ended, in a pane that rests: Claude crashed or was closed.
  expect(lastOf(look(old, idle))).toEqual([]);
  expect(lastOf(look(old, idle), look(old, idle))).toEqual([]);
});

test("a response that the state shows late is caught up with", () => {
  const start = [asked(), tool(2, "a")];
  expect(kinds(lastOf(look(start, idle), look(start)))).toEqual([...BEGINS, "through", "answered", "tool"]);
  const done = { at: 9, is: "ended", how: "answer" };
  expect(kinds(lastOf(look([asked()], idle), look(start, idle), look([...start, done], idle)))).toEqual(["ends", "endedAt"]);
  expect(lastOf(look(start), look([...start, done]), look([...start, done]))).toEqual([]);
});

test("a pane without a transcript gives only its state", () => {
  const only = (state) => ({ pane: { state }, work: null, walls: null, now: 7 });
  expect(kinds(lastOf(only("idle"), only("working")))).toEqual([...BEGINS, "writes"]);
  expect(lastOf(only("working"), only("needs-input"))).toEqual([]);
  expect(lastOf(only("working"), only("done"))).toEqual([{ is: "ends", how: "answer" }, { is: "endedAt", at: 7 }]);
});
