import { describe, expect, it } from "vitest";
import { addTurns, firstShown, NO_TRANSCRIPT, openedLast } from "../transcriptPolicy.js";

const said = (uuid, ...tools) => ({ role: "assistant", uuid, text: uuid, tool_uses: tools });
const tool = (id, result = null) => ({ id, name: "Bash", input: {}, result });
const held = { messages: [said("a"), said("b", tool("t1"))], sessionId: "s1", readTo: 200 };
const more = (extra) => ({ session_id: "s1", messages: [], results: {}, read_to: 300, is_whole: false, ...extra });

describe("addTurns", () => {
  it("takes a whole transcript in place of what the page holds", () => {
    const reply = more({ session_id: "s2", messages: [said("x")], is_whole: true });
    expect(addTurns(held, reply)).toEqual({ messages: [said("x")], sessionId: "s2", readTo: 300 });
    expect(addTurns(undefined, reply).messages).toEqual([said("x")]);
  });

  it("adds new messages after the held ones", () => {
    const next = addTurns(held, more({ messages: [said("c")] }));
    expect(next.messages.map((m) => m.uuid)).toEqual(["a", "b", "c"]);
    expect(next.readTo).toBe(300);
    expect(next.messages[0]).toBe(held.messages[0]);
  });

  it("puts the result of a tool that ran in its held message", () => {
    const next = addTurns(held, more({ results: { t1: "" } }));
    expect(next.messages[1].tool_uses[0].result).toBe("");
    expect(held.messages[1].tool_uses[0].result).toBe(null);
  });

  it("gives the same object when nothing is new", () => {
    expect(addTurns(held, more({ read_to: 200 }))).toBe(held);
    expect(addTurns(NO_TRANSCRIPT, { turns: null })).toBe(NO_TRANSCRIPT);
  });

  it("is empty when the pane has no transcript any more", () => {
    expect(addTurns(held, { turns: null }).messages).toEqual([]);
  });
});

describe("openedLast", () => {
  it("keeps three, and a pane opened again counts as the last one", () => {
    expect(openedLast(["a", "b", "c"], "d")).toEqual(["b", "c", "d"]);
    expect(openedLast(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
    expect(openedLast([], "a")).toEqual(["a"]);
  });
});

describe("firstShown", () => {
  it("follows the end, and stays while you read further up", () => {
    expect(firstShown(0, 1000, true)).toBe(850);
    expect(firstShown(850, 1010, false)).toBe(850);
    expect(firstShown(0, 1010, false)).toBe(0);
    expect(firstShown(0, 40, true)).toBe(0);
  });
});
