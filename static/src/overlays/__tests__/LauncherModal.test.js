import { describe, expect, it } from "vitest";
import { launchQuery, modelEfforts, nextEffort, sendsAccount } from "../LauncherModal.jsx";

const PICKS = {
  session: "/repo",
  account: "b",
  profile: "full",
  model: "opus",
  effort: "high",
  cliModel: "gemini-4-neon",
  cliEffort: "xhigh",
};
const params = (t, picks = PICKS) => Object.fromEntries(launchQuery(t, picks));

describe("launchQuery", () => {
  it("sends Claude its account, profile, model and effort", () => {
    expect(params({ id: "claude", mode: "agent", agent: "claude" })).toEqual({
      session: "/repo", agent: "claude", mode: "agent", account: "b", profile: "full", model: "opus", effort: "high",
    });
  });
  it("sends Claude's model and effort as 'default' too, the per-launch opt-out of the header pins", () => {
    const p = params({ mode: "agent", agent: "claude" }, { ...PICKS, profile: "default", model: "default", effort: "default" });
    expect(p).toMatchObject({ model: "default", effort: "default" });
    expect(p).not.toHaveProperty("profile");
  });
  it("sends agy its own model and effort, and none of Claude's picks", () => {
    expect(params({ mode: "agent", agent: "antigravity" })).toEqual({
      session: "/repo", agent: "antigravity", mode: "agent", model: "gemini-4-neon", effort: "xhigh",
    });
  });
  it("sends codex its own model and effort, and no account or profile", () => {
    const picks = { ...PICKS, cliModel: "gpt-6.2-sol", cliEffort: "default" };
    expect(params({ mode: "agent", agent: "codex" }, picks)).toEqual({
      session: "/repo", agent: "codex", mode: "agent", model: "gpt-6.2-sol", effort: "default",
    });
  });
  it("sends a command its exec, and a shell nothing else", () => {
    expect(params({ mode: "shell", exec: "vim" })).toEqual({ session: "/repo", agent: "claude", mode: "shell", exec: "vim" });
    expect(params({ mode: "shell", exec: "" })).toEqual({ session: "/repo", agent: "claude", mode: "shell" });
  });
});

describe("nextEffort", () => {
  const models = [
    { id: "gemini-4-neon", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-4-carbon", efforts: ["low", "medium", "high"] },
  ];
  it("drops a level the new model lacks", () => {
    // agy refuses `--model gemini-4-carbon --effort xhigh`.
    expect(nextEffort(models, "gemini-4-carbon", "xhigh")).toBe("default");
  });
  it("keeps a level the new model has", () => {
    expect(nextEffort(models, "gemini-4-carbon", "high")).toBe("high");
  });
  it("keeps default", () => {
    expect(nextEffort(models, "gemini-4-carbon", "default")).toBe("default");
  });
});

describe("modelEfforts", () => {
  const models = [
    { id: "gemini-4-carbon", label: "Gemini Carbon", efforts: ["low", "medium", "high"] },
    { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] },
  ];
  it("offers only the levels agy lists for the model", () => {
    // agy refuses `--effort xhigh` for gemini-4-carbon.
    expect(modelEfforts(models, "gemini-4-carbon")).toEqual(["low", "medium", "high"]);
  });
  it("offers none for a model without levels, for default, or before the list loads", () => {
    expect(modelEfforts(models, "gemini-pro-orchestrator")).toEqual([]);
    expect(modelEfforts(models, "default")).toEqual([]);
    expect(modelEfforts(null, "gemini-4-carbon")).toEqual([]);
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
