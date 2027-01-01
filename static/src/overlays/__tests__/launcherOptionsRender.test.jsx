// The launcher's options panel shows the picked launch target's own options
// only: Claude's pickers on an agy or codex tab would do nothing.

import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installedAgents, spawnAgent, spawnAgentEffort, spawnAgentModel } from "../../store.js";
import { cliAgents, LauncherModal, openLauncher, TargetOptions } from "../LauncherModal.jsx";

const CLAUDE = { id: "claude", label: "Claude", mode: "agent", agent: "claude" };
const AGY = { id: "antigravity", label: "Antigravity", mode: "agent", agent: "antigravity" };
const CODEX = { id: "codex", label: "Codex", mode: "agent", agent: "codex" };
const MODELS = [{ id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] }];
const labels = (html) => [...html.matchAll(/class="launcher-section-label">([^<]+)</g)].map((m) => m[1]);

describe("<TargetOptions>", () => {
  it("gives Claude its Profile, Model and Effort rows", () => {
    expect(labels(render(<TargetOptions t={CLAUDE} cliModels={null} />))).toEqual(["Profile", "Model", "Effort"]);
  });

  it("gives Antigravity agy's models and none of Claude's rows", () => {
    const html = render(<TargetOptions t={AGY} cliModels={MODELS} />);
    expect(labels(html)).toEqual(["Model"]);
    expect(html).toContain(">Gemini Neon<");
  });

  it("marks the picked chip for screen readers", () => {
    const html = render(<TargetOptions t={CLAUDE} cliModels={null} />);
    expect(html).toMatch(/aria-pressed="true"[^>]*>default</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>sonnet</);
  });

  it("says so when agy lists no models, instead of a lone default chip", () => {
    const html = render(<TargetOptions t={AGY} cliModels={[]} />);
    expect(labels(html)).toEqual([]);
    expect(html).toContain("agy lists no models");
  });

  it("shows a loading line until the list arrives", () => {
    expect(render(<TargetOptions t={AGY} cliModels={null} />)).toContain("Loading agy models");
  });

  it("gives Codex its own models, with codex's flags in the titles", () => {
    const codexModels = [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol", efforts: ["low", "xhigh"] }];
    const html = render(<TargetOptions t={CODEX} cliModels={codexModels} />);
    expect(labels(html)).toEqual(["Model"]);
    expect(html).toContain('title="codex -m gpt-6.2-sol"');
    expect(render(<TargetOptions t={CODEX} cliModels={[]} />)).toContain("codex lists no models");
  });

  it("gives a command a line, not pickers", () => {
    expect(render(<TargetOptions t={{ id: "cmd:vim", label: "vim", mode: "shell", exec: "vim" }} />)).toContain("<code>vim</code>");
  });
});

describe("<LauncherModal> fallback targets", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    installedAgents.value = null;
    spawnAgent.value = null;
    spawnAgentModel.value = null;
    spawnAgentEffort.value = null;
  });

  it("loads CLI models when Claude is absent and the fallback target is a CLI agent", async () => {
    const urls = [];
    vi.stubGlobal("fetch", async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ models: [{ id: "gpt-6", label: "GPT-6", efforts: [] }] }) };
    });
    installedAgents.value = ["codex"];
    openLauncher("/repo");
    expect(urls).toContain("/api/open/codex-models");
  });

  it("preselects the header's pinned agent with its model and effort", () => {
    const urls = [];
    vi.stubGlobal("fetch", async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ models: MODELS }) };
    });
    installedAgents.value = ["claude", "antigravity"];
    spawnAgent.value = "antigravity";
    spawnAgentModel.value = "gemini-4-neon";
    spawnAgentEffort.value = "high";
    openLauncher("/repo");
    expect(urls).toContain("/api/open/antigravity-models");
    expect([cliAgents.antigravity.model.value, cliAgents.antigravity.effort.value]).toEqual(["gemini-4-neon", "high"]);
    expect([cliAgents.codex.model.value, cliAgents.codex.effort.value]).toEqual(["default", "default"]);
  });

  it("renders cleanly without crashing when no agents or commands are available", () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => ({ repos: [], worktrees: [] }) }));
    installedAgents.value = [];
    openLauncher("/repo");
    expect(render(<LauncherModal />)).toContain("No agents or commands available.");
  });
});
