// The launcher's options panel shows the picked launch target's own options
// only: Claude's pickers on an agy or codex tab would do nothing.

import render from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { TargetOptions } from "../LauncherModal.jsx";

const CLAUDE = { id: "claude", label: "Claude", mode: "agent", agent: "claude" };
const AGY = { id: "antigravity", label: "Antigravity", mode: "agent", agent: "antigravity" };
const MODELS = [{ id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] }];
const labels = (html) => [...html.matchAll(/class="launcher-section-label">([^<]+)</g)].map((m) => m[1]);

describe("<TargetOptions>", () => {
  it("gives Claude its Profile, Model and Effort rows", () => {
    expect(labels(render(<TargetOptions t={CLAUDE} agyModels={null} />))).toEqual(["Profile", "Model", "Effort"]);
  });

  it("gives Antigravity agy's models and none of Claude's rows", () => {
    const html = render(<TargetOptions t={AGY} agyModels={MODELS} />);
    expect(labels(html)).toEqual(["Model"]);
    expect(html).toContain(">Gemini Neon<");
  });

  it("marks the picked chip for screen readers", () => {
    const html = render(<TargetOptions t={CLAUDE} agyModels={null} />);
    expect(html).toMatch(/aria-pressed="true"[^>]*>default</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>sonnet</);
  });

  it("says so when agy lists no models, instead of a lone default chip", () => {
    const html = render(<TargetOptions t={AGY} agyModels={[]} />);
    expect(labels(html)).toEqual([]);
    expect(html).toContain("agy lists no models");
  });

  it("shows a loading line until the list arrives", () => {
    expect(render(<TargetOptions t={AGY} agyModels={null} />)).toContain("Loading agy models");
  });

  it("gives codex and commands a line, not pickers", () => {
    expect(labels(render(<TargetOptions t={{ id: "codex", label: "Codex", mode: "agent", agent: "codex" }} />))).toEqual([]);
    expect(render(<TargetOptions t={{ id: "cmd:vim", label: "vim", mode: "shell", exec: "vim" }} />)).toContain("<code>vim</code>");
  });
});
