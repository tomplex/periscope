import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { playedBy } from "../engine/critter";
import { FRAME_MS } from "../engine/motion";
import { HELPER_WIDTH } from "../engine/scenes";
import { SILLIES } from "../engine/thoughts";
import { openSession } from "../session";
import { dutyWords } from "../words";
import { seeded } from "./stories";

const FRAMES = Math.round(1000 / FRAME_MS);
const T = 1_800_000_000;

beforeEach(() => {
  playedBy("clawd"); // as the page does before each picture
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockImplementation(seeded(3));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// An open pane and its critter, a second at a time.
class Pane {
  pane = { agent: "claude", state: "idle" };
  work = { events: [], subagents: [], background: [] };
  rest = null;
  walls = null;
  stateSeq = 0;
  room = 0;
  now = T * 1000;
  n = 0;
  scenes = [];
  look = () => ({ key: "k", pane: this.pane, work: this.work, walls: this.walls, rest: this.rest, stateSeq: this.stateSeq, now: this.now });
  open(arrives) {
    this.critter = openSession(this.look(), arrives);
    return this;
  }
  says(pane, ...events) {
    this.pane = { agent: "claude", ...pane };
    this.work = { ...this.work, events: [...this.work.events, ...events.map((one) => ({ at: this.now / 1000, ...one }))] };
    return this;
  }
  lasts(seconds, { hasNewStates = true } = {}) {
    for (let s = 0; s < seconds; s++) {
      if (hasNewStates) this.stateSeq += 1;
      this.critter.hears(this.look());
      for (let i = 0; i < FRAMES; i++) {
        this.n += 1;
        this.critter.plays(this.n, { room: this.room, isStill: false, now: this.now });
        this.now += FRAME_MS;
        vi.advanceTimersByTime(FRAME_MS);
        const { scene } = this.critter.live();
        if (this.scenes.at(-1) !== scene) this.scenes.push(scene);
      }
      this.now += 1000 - FRAMES * FRAME_MS;
    }
    return this;
  }
  text() {
    const { text, time } = this.critter.words();
    return `${text} ${time}`.trim();
  }
}
const works = { state: "working" };
const asked = { is: "asked", by: "person" };

test("a response from its prompt to its end", () => {
  const p = new Pane().open();
  p.says(works, asked).lasts(3);
  expect(p.text()).toBe("Thinking 2s");
  p.says(works, { is: "tool", id: "a", name: "Read" }).lasts(4);
  expect(p.text()).toBe("Reading 3s");
  p.says(works, { is: "tool_over", id: "a" }, { is: "tool", id: "b", name: "Bash" }).lasts(4);
  expect(p.text()).toBe("Running 3s");
  p.says({ ...works, writing: true }, { is: "tool_over", id: "b" }).lasts(3);
  expect(p.text()).toBe("Writing 2s");
  p.says({ state: "idle" }, { is: "text" }, { is: "ended", how: "answer" }).lasts(1);
  expect(p.text()).toBe("Finished 0s");
  p.lasts(8);
  expect(p.text()).toBe("Idle 8s");
  expect(p.scenes).toEqual(["idle", "ponder", "read", "command", "reply", "done", "idle"]);
});

test("Claude's working word chooses the silly thought", () => {
  const sillyFor = (spinner) => {
    Math.random.mockReturnValue(0); // each thought is a silly one
    const p = new Pane().open();
    p.says({ ...works, spinner }, asked, { is: "tool", id: "a", name: "Read" }, { is: "tool_over", id: "a" }).lasts(3);
    return SILLIES[p.critter.live().doing.silly].id;
  };
  expect([sillyFor("Juggling"), sillyFor("Noodling")]).toEqual(["juggle", "tangle"]);
});

test("the time of a thought does not count from a prompt that waited", () => {
  const p = new Pane().open();
  p.says(works, asked, { is: "tool", id: "a", name: "Bash" }).lasts(30);
  p.says(works, { is: "tool_over", id: "a" }, { ...asked, meanwhile: true, at: T + 2 }).lasts(3);
  expect(p.text()).toBe("Thinking 2s");
});

test("a question of Claude comes before all but the arrival", () => {
  const p = new Pane().says({ state: "needs-input", needs_since: T, pending_permission: { tool: "Bash" } }, asked, { is: "tool", id: "a", name: "Bash" }).open(0);
  expect(p.critter.live().arriving).toBeDefined();
  p.lasts(6);
  expect(p.text()).toBe("Asks: Bash 5s");
  expect(p.scenes.at(-1)).toBe("ponder");
  p.says({ state: "needs-input", spinner: "Compacting" }).lasts(3);
  expect(p.text()).toMatch(/^Asks you/);
  expect(p.scenes.at(-1)).toBe("ponder");
  p.says(works).lasts(3);
  expect(p.scenes.at(-1)).toBe("command");
});

test("a question of Claude does not look like a thought", () => {
  const drawnIn = (state) => {
    Math.random.mockImplementation(seeded(3));
    const p = new Pane().open();
    p.says({ state }, asked).lasts(4);
    return JSON.stringify(p.critter.parts({ room: 0, isStill: true }));
  };
  expect(drawnIn("working")).toBe(drawnIn("working"));
  expect(drawnIn("needs-input")).not.toBe(drawnIn("working"));
});

test("a try that gets no answer for eight seconds is an API error", () => {
  const p = new Pane().open();
  p.says(works, asked).lasts(2);
  p.says(works, { is: "retry" }).lasts(6);
  expect(p.text()).toMatch(/^Thinking/);
  p.lasts(4);
  expect(p.text()).toMatch(/^API error/);
  expect(p.scenes.at(-1)).toBe("stuck");
});

test("after an interruption it sits there for half a minute", () => {
  const p = new Pane().open();
  p.says(works, asked, { is: "tool", id: "a", name: "Edit" }).lasts(4);
  p.says({ state: "idle" }, { is: "tool_over", id: "a" }, { is: "ended", how: "aborted" }).lasts(20);
  expect(p.text()).toBe("Stopped 19s");
  expect(p.scenes.at(-1)).toBe("pause");
  p.lasts(15);
  expect(p.text()).toBe("Idle 34s");
});

test("a response that an API error ended says so, and is not celebrated", () => {
  const p = new Pane().open();
  p.says(works, asked).lasts(3);
  p.says({ state: "idle", api_error_code: 529 }, { is: "error", why: "server_error" }, { is: "ended", how: "error" }).lasts(3);
  expect(p.text()).toBe("API 529 2s");
  expect(p.scenes).not.toContain("done");
});

test("the end counts from this response, also while the pane still has the time of the one before", () => {
  const p = new Pane().open();
  p.says(works, asked).lasts(3);
  p.says({ state: "idle", completed_at: T - 7920 }, { is: "text" }, { is: "ended", how: "answer" }).lasts(1);
  expect(p.text()).toBe("Finished 0s");
});

test("a new response goes on while the server's state is late", () => {
  const p = new Pane().open();
  p.says({ state: "idle" }, asked).lasts(12, { hasNewStates: false });
  expect(p.text()).toBe("Thinking 11s");
});

test("out of usage comes back after a prompt that was refused", () => {
  const p = new Pane().open();
  p.walls = { until: T + 9000 };
  p.lasts(8);
  expect(p.text()).toBe("Out of usage");
  p.says({ state: "idle" }, asked).lasts(2);
  expect(p.text()).toBe("Thinking 1s");
  p.says({ state: "idle" }, { is: "error", why: "rate_limit" }, { is: "ended", how: "error" }).lasts(8);
  expect(p.text()).toBe("Out of usage");
});

test("a page that opens on a shell plays nothing old when its session goes on", () => {
  const p = new Pane();
  p.work = null;
  p.pane = { state: "shell" };
  p.open().lasts(5);
  p.work = { events: [], subagents: [], background: [] };
  p.says({ state: "idle" }, asked, { is: "tool", id: "a", name: "Read" }, { is: "tool_over", id: "a" }, { is: "text" }, { is: "ended", how: "answer" }).lasts(5);
  expect(p.scenes).toEqual(["idle"]);
});

test("a merge and a failed CI play once, and only at rest", () => {
  const p = new Pane().open();
  p.rest = { is: "merged", key: "1#2" };
  p.says(works, asked, { is: "tool", id: "a", name: "Read" }).lasts(8);
  expect(p.scenes).not.toContain("done");
  p.says({ state: "idle" }, { is: "tool_over", id: "a" }, { is: "ended", how: "answer" }).lasts(25);
  expect(p.text()).toBe("Merged");
  expect(p.scenes.filter((one) => one === "done")).toHaveLength(2); // the answer, then the merge
  p.rest = { is: "ci", key: "ci 2" };
  p.lasts(20);
  expect(p.text()).toBe("CI failed");
  expect(p.scenes.slice(-2)).toEqual(["command", "idle"]);
  expect(p.scenes.filter((one) => one === "command")).toHaveLength(1);
});

test("a command in the background runs for as long as the server lists it, and shows how it ended", () => {
  const p = new Pane().open();
  p.says(works, asked, { is: "tool", id: "a", name: "Bash" }, { is: "tool_over", id: "a" }, { is: "background", id: "b1", kind: "command" });
  p.work = { ...p.work, background: [{ id: "b1", kind: "command" }] };
  p.says({ state: "idle" }, { is: "ended", how: "answer" }).lasts(20);
  expect(p.critter.live().doing.shell).toBe("running");
  for (let min = 0; min < 150; min++) {
    vi.advanceTimersByTime(59_000);
    p.lasts(1);
  }
  expect(p.critter.live().doing.shell).toBe("running");
  p.work = { ...p.work, background: [] };
  p.says(works, { is: "asked", by: "note" }, { is: "over", id: "b1", how: "failed" }).lasts(1);
  expect(p.critter.live().doing.shell).toBe("failed");
});

test("the critter stays at rest when a look comes before it left its desk", () => {
  const p = new Pane().open();
  p.says(works, asked).lasts(3);
  p.says({ state: "idle" }, { is: "text" }, { is: "ended", how: "answer" }).lasts(20);
  p.rest = { is: "ci", key: "ci 2" };
  p.lasts(6);
  expect(p.text()).toBe("CI failed");
  p.now += 1000;
  p.critter.hears(p.look());
  p.now += 300;
  p.critter.hears(p.look());
  expect(p.critter.live().doing.act).toBe("idle");
  p.lasts(3);
  expect(p.text()).toBe("CI failed");
  expect(p.scenes.slice(-2)).toEqual(["command", "idle"]);
});

test("a pane that rests when you open it says so at once", () => {
  const p = new Pane();
  p.says({ state: "idle" }, asked, { is: "text" }, { is: "ended", how: "answer" });
  p.now += 60_000;
  expect(p.open().text()).toBe("Idle 1m");
  expect(new Pane().open().text()).toMatch(/^Idle/);
});

test("subagents have minis, and are waited for once the response is over", () => {
  const p = new Pane().open();
  p.says(works, asked, { is: "tool", id: "a", name: "Agent" });
  p.work = { ...p.work, subagents: [{ id: "s1", parent: null }, { id: "s2", parent: null }] };
  p.lasts(3);
  expect(p.critter.hasMinis()).toBe(true);
  p.says({ state: "idle" }, { is: "tool_over", id: "a" }, { is: "ended", how: "answer" }).lasts(3);
  expect(p.text()).toBe("2 subagents 2s");
  p.work = { ...p.work, subagents: [] };
  p.lasts(15);
  expect(p.critter.hasMinis()).toBe(false);
});

test("a pane without a transcript says no more than its state", () => {
  const p = new Pane();
  p.work = null;
  p.pane = { agent: "codex", state: "working" };
  p.open().lasts(3);
  expect(p.text()).toBe("Working");
  p.pane = { agent: "codex", state: "done", completed_at: p.now / 1000 - 3720 };
  p.lasts(2);
  expect(p.text()).toBe("Finished 1h 2m");
  p.pane = { state: "shell" };
  p.lasts(10);
  expect(p.text()).toBe("");
});

test("the critter rests in a shell, without the subagents of the Claude that was there", () => {
  const p = new Pane().open();
  p.says(works, asked, { is: "tool", id: "a", name: "Agent" });
  p.work = { ...p.work, subagents: [{ id: "s1", parent: null }] };
  p.lasts(5);
  p.pane = { state: "shell" };
  p.work = null;
  p.lasts(15);
  expect(p.critter.hasMinis()).toBe(false);
  expect(p.scenes.at(-1)).toBe("idle");
});

test("a pet on a mini is for the mini, and everywhere else for the critter", () => {
  const his = 2 * HELPER_WIDTH; // with room for two minis, of which one is there
  const after = (point) => {
    Math.random.mockImplementation(seeded(3));
    const p = new Pane();
    p.room = 2;
    p.says(works, asked, { is: "tool", id: "a", name: "Read" });
    p.work = { ...p.work, subagents: [{ id: "s1", parent: null }] };
    p.open().lasts(6);
    const view = { room: 2, isStill: false };
    const mini = p.critter.parts(view).findLast(([x, y, w, h]) => x < his && w >= 6 && h >= 6 && y > 20);
    if (point !== undefined) p.critter.pet(view, point === "mini" ? [mini[0] + mini[2] / 2, mini[1] + 1] : point);
    const seen = ["", ""];
    for (let i = 0; i < FRAMES; i++) {
      p.critter.plays(++p.n, { ...view, now: p.now });
      for (const [x, ...rest] of p.critter.parts(view)) seen[x < his ? 0 : 1] += [x, rest];
    }
    return seen;
  };
  const [mini, critter] = after();
  const isFor = (point) => after(point).map((one, i) => one !== [mini, critter][i]);
  expect(isFor("mini")).toEqual([true, false]);
  expect(isFor([2, 2])).toEqual([false, true]); // the empty place
  expect(isFor([his + 60, 2])).toEqual([false, true]);
  expect(isFor(null)).toEqual([false, true]); // from the keyboard
});

test("one subagent, and a compaction", () => {
  const p = new Pane().open();
  p.work = { ...p.work, subagents: [{ id: "s1", parent: null }] };
  p.says({ state: "idle" }, asked, { is: "ended", how: "answer" }).lasts(3);
  expect(p.text()).toMatch(/^1 subagent /);
  p.says({ state: "working", spinner: "Compacting" }).lasts(3);
  expect(p.text()).toBe("Compacting");
});

test("what other panes want, in few words", () => {
  const says = (kind, count = 1, more) => dutyWords({ kind, count, ...more });
  expect([says("bell"), says("bell", 2), dutyWords({ kind: "bell", count: 2 }, true)]).toEqual(["1 other waits", "2 others wait", "2 wait"]);
  expect(["api", "done", "merged", "ctx", "ci", "update"].map((kind) => says(kind, 2))).toEqual([
    "API errors", "2 finished", "2 merged", "2 nearly full", "2 CI failed", "update",
  ]);
  expect(says("ctx", 1, { cost: true })).toBe("1 costly");
});
