import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { cliAgents } from "../../overlays/LauncherModal.jsx";
import {
  accounts, installedAgents, launchDefault, spawnAccount, spawnAgent, spawnAgentEffort, spawnAgentModel, spawnEffort, spawnModel,
} from "../../store.js";
import { SpawnAgentModelPickers } from "../SpawnAgentPicker.jsx";
import { SpawnDefaultsPill, spawnDefaultsSummary } from "../SpawnDefaultsPill.jsx";

afterEach(() => {
  accounts.value = [];
  launchDefault.value = null;
  spawnAccount.value = null;
  spawnModel.value = null;
  spawnEffort.value = null;
  installedAgents.value = null;
  spawnAgent.value = null;
  spawnAgentModel.value = null;
  spawnAgentEffort.value = null;
  cliAgents.antigravity.models.value = null;
});

describe("<SpawnDefaultsPill>", () => {
  it("summarizes auto account and model when multi-account is active", () => {
    accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
    launchDefault.value = { account: "default", model: "opus 1m", reason: "soonest reset" };
    expect(spawnDefaultsSummary()).toBe("auto (A) · opus 1m");
    const html = render(<SpawnDefaultsPill />);
    expect(html).toContain("auto (A) · opus 1m");
    expect(html).toContain('aria-label="New pane defaults: auto (A) · opus 1m"');
    expect(html).toContain('aria-label="New pane defaults"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("is-pinned");
  });

  it("highlights as pinned when account, model, or effort is explicitly pinned", () => {
    accounts.value = [{ id: "default", label: "A" }, { id: "b", label: "B" }];
    spawnAccount.value = "b";
    spawnModel.value = "sonnet";
    spawnEffort.value = "high";
    expect(spawnDefaultsSummary()).toBe("B · sonnet · high");
    const html = render(<SpawnDefaultsPill />);
    expect(html).toContain("is-pinned");
    expect(html).toContain("B · sonnet · high");
  });

  it("shows the pinned agent and keeps Claude's rows under a Claude heading", () => {
    installedAgents.value = ["claude", "antigravity"];
    spawnAgent.value = "antigravity";
    spawnAgentModel.value = "gemini-4-neon";
    spawnAgentEffort.value = "high";
    expect(spawnDefaultsSummary()).toBe("Antigravity · gemini-4-neon · high");
    const html = render(<SpawnDefaultsPill />);
    expect(html).toContain("is-pinned");
    expect(html).toMatch(/spawn-acct-btn is-active"[^>]*>antigravity</);
    // MCP spawn_claude, review prepare and resume still start Claude on these pins.
    expect(html).toMatch(/spawn-defaults-head"[^>]*>Claude</);
    expect(html).toContain("spawn-model");
  });

  it("reads a pin whose agent no pane can run as Claude, as the server does", () => {
    installedAgents.value = ["claude"];
    spawnAgent.value = "antigravity";
    spawnModel.value = "sonnet";
    expect(spawnDefaultsSummary()).toBe("sonnet");
    const html = render(<SpawnDefaultsPill />);
    expect(html).not.toMatch(/spawn-defaults-head"[^>]*>Claude</);
  });
});

describe("<SpawnAgentModelPickers>", () => {
  it("lists the CLI's models and the efforts of the pinned model", () => {
    cliAgents.antigravity.models.value = [
      { id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] },
      { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", efforts: [] },
    ];
    spawnAgentModel.value = "gemini-4-neon";
    const html = render(<SpawnAgentModelPickers agent="antigravity" />);
    expect(html).toMatch(/is-active"[^>]*>Gemini Neon</);
    expect(html).toContain("Orchestrator (Carbon)");
    expect(html).toMatch(/spawn-agent-effort[\s\S]*>low<[\s\S]*>high</);
  });

  it("has no effort row for a model listed without levels", () => {
    cliAgents.antigravity.models.value = [{ id: "gemini-pro-orchestrator", label: "Orchestrator", efforts: [] }];
    spawnAgentModel.value = "gemini-pro-orchestrator";
    expect(render(<SpawnAgentModelPickers agent="antigravity" />)).not.toContain("spawn-agent-effort");
  });
});
