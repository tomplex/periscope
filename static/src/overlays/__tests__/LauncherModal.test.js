import { describe, expect, it } from "vitest";
import { agyEfforts, sendsAccount } from "../LauncherModal.jsx";

describe("agyEfforts", () => {
  const models = [
    { id: "gemini-4-carbon", label: "Gemini Carbon", efforts: ["low", "medium", "high"] },
    { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] },
  ];
  it("offers only the levels agy lists for the model", () => {
    // agy refuses `--effort xhigh` for gemini-4-carbon.
    expect(agyEfforts(models, "gemini-4-carbon")).toEqual(["low", "medium", "high"]);
  });
  it("offers none for a model without levels, for default, or before the list loads", () => {
    expect(agyEfforts(models, "gemini-pro-orchestrator")).toEqual([]);
    expect(agyEfforts(models, "default")).toEqual([]);
    expect(agyEfforts(null, "gemini-4-carbon")).toEqual([]);
  });
});

describe("sendsAccount", () => {
  it("binds the account only for a Claude agent launch", () => {
    expect(sendsAccount({ mode: "agent", agent: "claude" })).toBe(true);
  });
  it("never binds it for a shell", () => {
    // A shell window carrying the account ran a hand-typed `claude` on the
    // wrong subscription, invisibly — no account chip renders without a live
    // claude process to read the env off.
    expect(sendsAccount({ mode: "shell", exec: "" })).toBe(false);
    expect(sendsAccount({ mode: "shell", exec: "vim" })).toBe(false);
  });
  it("never binds it for codex, which has no Claude subscription", () => {
    expect(sendsAccount({ mode: "agent", agent: "codex" })).toBe(false);
    expect(sendsAccount({ mode: "agent", agent: "antigravity" })).toBe(false);
  });
  it("is defensive about a missing target", () => {
    expect(sendsAccount(null)).toBe(false);
  });
});
