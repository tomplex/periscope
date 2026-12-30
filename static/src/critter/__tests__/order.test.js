// The rules of https://samyin999.github.io/busy-clawd/#order, written out again and held against the engine.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ARRIVALS } from "../engine/arrivals";
import { AT_FIRST, actOf, doingOf, hear as learns } from "../engine/mind";
import { begin, FRAME_MS, hear } from "../engine/motion";
import { playFrame } from "../play";
import { seeded } from "./stories";

beforeEach(() => vi.spyOn(Math, "random").mockImplementation(seeded(11)));
afterEach(() => vi.restoreAllMocks());

const HOUR = 3_600_000;
const isOwnWork = ({ act }) => act !== "team";

class Session {
  mind = AT_FIRST;
  ids = 0;
  tell(...news) {
    for (const one of news) this.mind = learns(this.mind, one, { chosen: {}, random: Math.random });
  }
  turn() {
    if (this.mind.isInTurn) return;
    this.tell({ is: "asked", by: "person", over: [], isOngoing: false, isMeanwhile: false }, { is: "comesUp" }, { is: "begins", at: 0 });
  }
  end(how) {
    this.turn();
    this.tell({ is: "ends", how }, { is: "endedAt", at: 0 });
  }
}

// [what is true, what he may do then], the first that is true wins.
const RULES = [
  [(m) => m.compactions.length > 0, ["compact"]],
  [(m) => m.line.spent !== undefined && m.team.working.length === 0, ["spent"]],
  [(m) => m.line.shield === "down", ["shielded"]],
  [(m) => m.line.isStuck, ["stuck"]],
  [(m) => m.isInTurn && (m.writes !== undefined || m.tools.some(isOwnWork)), ["command", "read", "code", "reply", "think", "ponder"]],
  [(m) => m.team.working.length > 0 && (!m.isInTurn || !m.tools.every(isOwnWork)), ["team"]],
  [(m) => m.isInTurn, ["think", "ponder"]],
  [(m) => ["done", "pause", "lost"].includes(m.main), ["done", "pause", "lost"]],
  [() => true, ["idle"]],
];
const tool = (act) => ({
  is: (s) => s.mind.tools.some((one) => one.id === act),
  on: (s) => { s.turn(); s.tell({ is: "tool", id: act, act }); },
  off: (s) => s.tell({ is: "toolOver", id: act }),
});
const SWITCHES = {
  response: { is: (s) => s.mind.isInTurn, on: (s) => s.turn(), off: (s) => s.end("answer") },
  compact: { is: (s) => s.mind.compactions.length > 0, on: (s) => s.tell({ is: "compacts", id: ++s.ids }), off: (s) => s.tell({ is: "compacted", id: s.mind.compactions[0], isDone: true }) },
  spent: { is: (s) => s.mind.line.spent !== undefined, on: (s) => s.tell({ is: "usage", spent: { how: "nightcap", isAtDesk: s.mind.isAtDesk, from: 0, until: 3 * HOUR } }), off: (s) => s.tell({ is: "usage", spent: undefined }) },
  shield: { is: (s) => s.mind.line.shield === "down", on: (s) => { s.turn(); s.tell({ is: "asks" }, { is: "flagged" }, { is: "waitsForYou" }); }, off: (s) => s.tell({ is: "through" }) },
  stuck: { is: (s) => s.mind.line.isStuck, on: (s) => { s.turn(); s.tell({ is: "asks" }, { is: "stuck" }); }, off: (s) => s.tell({ is: "through" }) },
  command: tool("command"),
  read: tool("read"),
  code: tool("code"),
  reply: { is: (s) => s.mind.writes === "reply", on: (s) => { s.turn(); s.tell({ is: "writes", act: "reply" }); }, off: (s) => s.tell({ is: "answered" }, ...(s.mind.tools.length > 0 ? [] : [{ is: "asks" }])) },
  agents: {
    is: (s) => s.mind.team.working.length > 0,
    on: (s) => { s.turn(); s.tell({ is: "tool", id: "team", act: "team" }, { is: "agentBegan", id: `a${++s.ids}` }, { is: "agentBegan", id: `a${++s.ids}` }); },
    off: (s) => s.tell({ is: "toolOver", id: "team" }, ...s.mind.team.working.map(({ id }) => ({ is: "agentEnded", id }))),
  },
};

test("whatever happens, the first rule of the page that is true wins", () => {
  const kinds = Object.keys(SWITCHES);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const wrong = [];
  const seen = new Set();
  let s;
  for (let i = 0; i < 40_000; i++) {
    if (i % 40 === 0) s = new Session();
    const kind = pick(kinds);
    const chance = Math.random();
    let what;
    if (chance < 0.08) { what = pick(["refusal", "error", "aborted"]); s.end(what); }
    else if (chance < 0.16) { what = "thinks"; s.turn(); s.tell({ is: "thinks" }); }
    else if (SWITCHES[kind].is(s)) { what = `-${kind}`; SWITCHES[kind].off(s); }
    else { what = `+${kind}`; SWITCHES[kind].on(s); }
    const rule = RULES.findIndex(([isTrue]) => isTrue(s.mind));
    const act = actOf(s.mind);
    seen.add(rule);
    if (!RULES[rule][1].includes(act)) wrong.push(`${what}: ${act}, but rule ${rule} holds`);
    if (rule !== 4) continue;
    // Among his own work, what began last wins, and after it a tool that still runs.
    if (["+command", "+read", "+code", "+reply"].includes(what) && act !== what.slice(1)) wrong.push(`${what}: began last, but ${act}`);
    const runs = s.mind.tools.filter(isOwnWork).at(-1);
    if (["-command", "-read", "-code"].includes(what) && runs && act !== runs.act) wrong.push(`${what}: ${runs.act} still runs, but ${act}`);
  }
  expect(wrong).toEqual([]);
  expect(seen.size).toBe(RULES.length);
});

const START = { act: "idle", task: null, computer: 0, helpers: [], born: 0 };
const seconds = (frames) => (frames * FRAME_MS) / 1000;
/** Plays for so many seconds. Answers how long each scene stayed, in order. */
const plays = (live, forSeconds) => {
  const scenes = [];
  for (let n = 1; seconds(n) <= forSeconds; n++) {
    playFrame(live, n, { room: 2, isStill: false, now: live.now + FRAME_MS });
    const scene = live.shown && live.scene === "desk" ? live.shown.act : live.scene;
    if (scenes.at(-1)?.[0] !== scene) scenes.push([scene, 0]);
    scenes.at(-1)[1] += seconds(1);
  }
  return scenes;
};

test.each(ARRIVALS.map(({ id }, i) => [id, i]))("he turns up to the end before anything else: %s", (_, which) => {
  const live = begin(START, undefined, which);
  const s = new Session();
  s.tell({ is: "compacts", id: 1 });
  hear(live, doingOf(s.mind));
  let ended;
  for (let n = 1; n < 400 && ended === undefined; n++) {
    playFrame(live, n, { room: 2, isStill: false, now: live.now + FRAME_MS });
    if (live.arriving === undefined) ended = n;
    else expect(live.scene).not.toBe("compact");
  }
  expect(seconds(ended)).toBeGreaterThan(0.9);
  expect(plays(live, 4).at(-1)[0]).toBe("compact");
});

test("he skips what flashed past, and goes to the latest", () => {
  const live = begin(START);
  const s = new Session();
  const uses = (act) => { s.tell({ is: "tool", id: act, act }); hear(live, doingOf(s.mind)); };
  s.turn();
  uses("command");
  plays(live, 4);
  uses("read");
  plays(live, 0.15);
  uses("web");
  plays(live, 0.15);
  uses("code");
  const after = plays(live, 6).map(([scene]) => scene);
  expect(after).not.toContain("web");
  expect(live.scene).toBe("code");
});

test("he dozes off after five minutes, and sits on for half a minute after an interruption", () => {
  const idle = begin(START);
  const scenes = plays(idle, 330);
  const asleep = scenes.slice(0, scenes.findIndex(([scene]) => scene === "sleep")).reduce((sum, [, t]) => sum + t, 0);
  expect(asleep).toBeGreaterThan(280);
  expect(asleep).toBeLessThan(320);

  const cut = begin(START);
  const s = new Session();
  s.turn();
  s.tell({ is: "tool", id: "x", act: "command" });
  hear(cut, doingOf(s.mind));
  plays(cut, 6);
  s.end("aborted");
  hear(cut, doingOf(s.mind));
  const sat = plays(cut, 60).find(([scene]) => scene === "pause")[1];
  expect(sat).toBeGreaterThan(27);
  expect(sat).toBeLessThan(33);
});
