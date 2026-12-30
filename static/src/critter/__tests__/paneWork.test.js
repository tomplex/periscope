import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { alerts, railSelection, windows } from "../../store.js";
import { paneLook, startPaneLooks } from "../paneWork";

let stop;
let answers;
const claude = (pid, session_id) => ({ pid, agent: "claude", state: "working", session_id });
const passes = (ms) => vi.advanceTimersByTimeAsync(ms);
const seen = () => paneLook.value && [paneLook.value.key, paneLook.value.work];

beforeEach(() => {
  vi.useFakeTimers();
  answers = {};
  vi.stubGlobal("document", { hidden: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    const work = await answers[url.split("=")[1]];
    if (work === undefined) throw new Error("no answer");
    return { ok: true, json: async () => ({ work }) };
  }));
  alerts.value = [];
  windows.value = [claude(1, "s1"), claude(2, "s2"), { pid: 3, agent: "codex", state: "idle" }];
  railSelection.value = "pane:1";
  paneLook.value = null;
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  alerts.value = null;
  railSelection.value = null;
  windows.value = null;
});

test("looks at the open pane at once and then every second", async () => {
  answers.s1 = { events: [] };
  stop = startPaneLooks();
  await passes(0);
  expect(seen()).toEqual(["1 s1", { events: [] }]);
  await passes(3000);
  expect(fetch).toHaveBeenCalledTimes(4);
});

test("an answer for a pane that is no longer open is not used", async () => {
  let late;
  answers.s1 = new Promise((resolve) => { late = resolve; });
  answers.s2 = { events: ["two"] };
  stop = startPaneLooks();
  await passes(0);
  railSelection.value = "pane:2";
  await passes(0);
  late({ events: ["one"] });
  await passes(0);
  expect(seen()).toEqual(["2 s2", { events: ["two"] }]);
});

test("a failed look keeps the last answer, but not the one of another pane", async () => {
  answers.s1 = { events: ["one"] };
  stop = startPaneLooks();
  await passes(0);
  answers.s1 = undefined;
  await passes(1000);
  expect(seen()).toEqual(["1 s1", { events: ["one"] }]);
  railSelection.value = "pane:2";
  await passes(0);
  expect(seen()).toEqual(["2 s2", null]);
});

test("asks the server only for a Claude pane on a visible page", async () => {
  railSelection.value = "pane:3";
  stop = startPaneLooks();
  await passes(1000);
  expect(seen()).toEqual(["3 ", null]);
  railSelection.value = null;
  await passes(1000);
  expect(paneLook.value.pane).toEqual({});
  document.hidden = true;
  railSelection.value = "pane:1";
  await passes(3000);
  expect(fetch).not.toHaveBeenCalled();
});
