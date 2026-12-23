import render from "preact-render-to-string";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alerts, connectionState, lastStateAt, windows } from "../../store.js";
import { ConnectionCue } from "../ConnectionCue.jsx";
import { countsTitle, Header } from "../Header.jsx";

describe("<ConnectionCue> and <Header> freshness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_010_000);
    connectionState.value = "ok";
    lastStateAt.value = null;
    alerts.value = [];
    windows.value = [];
  });

  afterEach(() => {
    connectionState.value = "ok";
    lastStateAt.value = null;
    alerts.value = [];
    windows.value = [];
    vi.useRealTimers();
  });

  it("keeps an empty live region mounted when healthy, populates reconnecting cue with freshness tooltip on 1 fail, and clears when disconnected or recovered", () => {
    lastStateAt.value = 1_700_000_006_000;
    const empty = '<span class="conn-cue" role="status" aria-live="polite"></span>';
    expect(render(<ConnectionCue />)).toBe(empty);

    connectionState.value = "reconnecting";
    const html = render(<ConnectionCue />);
    expect(html).toContain('class="conn-cue"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('title="updated 4s ago"');
    expect(html).toContain(">reconnecting…</span>");

    connectionState.value = "disconnected";
    expect(render(<ConnectionCue />)).toBe(empty);

    connectionState.value = "ok";
    expect(render(<ConnectionCue />)).toBe(empty);
  });

  it("renders the reconnecting cue, unknown count, and live freshness title in classic <Header>", () => {
    lastStateAt.value = 1_700_000_005_000;
    windows.value = [
      { pid: "p1", state: "working", agent: "claude" },
      { pid: "p2", state: "unknown", agent: "codex" },
    ];

    const healthy = render(<Header />);
    expect(healthy).not.toContain("reconnecting…");
    expect(healthy).toContain('class="count-unknown">1 unknown</span>');
    expect(healthy).toContain("1 unknown) · updated 5s ago");

    connectionState.value = "reconnecting";
    const reconnecting = render(<Header />);
    expect(reconnecting).toContain('<span class="conn-cue" role="status" aria-live="polite" title="updated 5s ago">reconnecting…</span>');
  });

  it("computes fresh elapsed time as clock advances for #counts hover/focus refresh", () => {
    const t0 = 1_700_000_000_000;
    expect(countsTitle(2, 0, 1, 0, 1, t0, t0)).toBe("2 panes (0 needs input, 1 working, 0 done, 1 unknown) · updated 0s ago");
    expect(countsTitle(2, 0, 1, 0, 1, t0, t0 + 17_000)).toBe("2 panes (0 needs input, 1 working, 0 done, 1 unknown) · updated 17s ago");
    expect(countsTitle(2, 0, 1, 0, 0, null, t0)).toBe("2 panes (0 needs input, 1 working, 0 done)");
  });

  it("shows not yet updated when reconnecting before any snapshot landed", () => {
    connectionState.value = "reconnecting";
    expect(render(<ConnectionCue />)).toContain('title="not yet updated"');
  });
});
