// Render-path test for <ResourcePill>. Same rationale/technique as
// updatePillRender.test.jsx: catches wiring errors a build alone can't.

import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { buildStats, resources, windows } from "../../store.js";
import { ResourcePill } from "../ResourcePill.jsx";

const g = (mem_mb, cpu_pct) => ({ mem_mb, cpu_pct });
const R = {
  server: g(176, 7),
  webview: g(2900, 40),
  panes: g(12800, 112),
  elsewhere: g(30000, 300),
  machine: { load1: 52.3, ram_mb: 16384, swap_used_mb: 16896, swap_total_mb: 17818, mem_free_pct: 27 },
};

afterEach(() => {
  resources.value = null;
  windows.value = [];
  buildStats.value = null;
});

describe("<ResourcePill>", () => {
  it("renders nothing without a measurement", () => {
    expect(render(<ResourcePill />)).toBe("");
  });

  it("shows what periscope and its panes hold", () => {
    resources.value = R;
    const html = render(<ResourcePill />);
    expect(html).toContain("▣ 15.5G");  // 176 + 2900 + 12800 MB: elsewhere is not periscope's
  });

  it("lists the owners, panes heaviest first, then elsewhere and the machine", () => {
    resources.value = R;
    windows.value = [
      { pid: "a", name: "light", res: g(300, 1) },
      { pid: "b", name: "heavy", res: g(6963, 58) },
    ];
    const html = render(<ResourcePill />);
    const order = [">periscope server<", ">webview<", ">all panes<", ">heavy<", ">light<", ">elsewhere<", "16.0G RAM"];
    const at = order.map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(html).toContain("6.8G");
    expect(html).toContain("58%");
  });

  it("shows the panes' combined memory and CPU, above the per-pane lines", () => {
    resources.value = R;
    const html = render(<ResourcePill />);
    expect(html).toContain(">all panes<");
    expect(html).toContain("12.5G");  // 12800 MB: r.panes
    expect(html).toContain("112%");
  });

  it("leaves the webview line out when there is no app", () => {
    resources.value = { ...R, webview: null };
    expect(render(<ResourcePill />)).not.toContain(">webview<");
  });

  it("closes with what a poll costs, its slowest build and top commands as their own rows", () => {
    resources.value = R;
    buildStats.value = { build_s: 0.4, build_max_s: 2.3, gap_s: 1.1, forks_per_min: 140, top_forks: [["git status", 40]] };
    const html = render(<ResourcePill />);
    expect(html).toContain("poll 0.4 s · every 1.1 s · server 140 forks/min");
    expect(html).toContain("slowest 2.3 s");
    expect(html).toContain("git status 40");
  });

  it("has no poll block before the server reports one", () => {
    resources.value = R;
    expect(render(<ResourcePill />)).not.toContain("forks/min");
  });
});
