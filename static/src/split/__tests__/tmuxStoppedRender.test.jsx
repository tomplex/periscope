// Render + action tests for the "tmux is not running" state across both
// classic (<Rail>, <Detail>) and lean (<BlipColumn>, <Detail>) layouts, plus
// poll.js applyState hydration.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyState } from "../../poll.js";
import { prefsSignal } from "../../prefs.js";
import {
  alerts, projects, railSelection, reviews, tmuxLastSaveAt, tmuxRunning, tracks, windows,
} from "../../store.js";
import { BlipColumn } from "../BlipColumn.jsx";
import { Detail, restoreTmuxSessions } from "../Detail.jsx";
import { Rail } from "../Rail.jsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  alerts.value = [];
  windows.value = [];
  projects.value = [];
  tracks.value = [];
  reviews.value = null;
  railSelection.value = null;
  tmuxRunning.value = true;
  tmuxLastSaveAt.value = null;
  prefsSignal.value = { ...prefsSignal.value, windows: {}, ui: {} };
});

describe("applyState tmux_running hydration", () => {
  it("flips tmuxRunning false and records tmuxLastSaveAt within one poll", () => {
    applyState({ windows: [], alerts: [], tmux_running: false, tmux_last_save_at: 1717240000 });
    expect(tmuxRunning.value).toBe(false);
    expect(tmuxLastSaveAt.value).toBe(1717240000);

    applyState({ windows: [], alerts: [], tmux_running: true, tmux_last_save_at: null });
    expect(tmuxRunning.value).toBe(true);
    expect(tmuxLastSaveAt.value).toBe(null);
  });

  it("defaults tmuxRunning to true when the field is absent", () => {
    tmuxRunning.value = false;
    applyState({ windows: [], alerts: [] });
    expect(tmuxRunning.value).toBe(true);
    expect(tmuxLastSaveAt.value).toBe(null);
  });
});

describe("tmux stopped UI (classic and lean)", () => {
  it("renders 'tmux is not running' and Restore sessions in <Detail> empty state", () => {
    tmuxRunning.value = false;
    const html = render(<Detail />);
    expect(html).toContain("tmux is not running");
    expect(html).toContain("Restore sessions");
    expect(html).not.toContain("Select a pane on the left");
  });

  it("renders 'tmux is not running' when a stale pane selection disappeared", () => {
    tmuxRunning.value = false;
    railSelection.value = "pane:dead-pid";
    windows.value = [];
    const html = render(<Detail />);
    expect(html).toContain("tmux is not running");
    expect(html).toContain("Restore sessions");
  });

  it("shows the last-save age when tmuxLastSaveAt is set, outside role=alert", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1717240600 * 1000);
    tmuxRunning.value = false;
    tmuxLastSaveAt.value = 1717240000;
    const html = render(<Detail />);
    expect(html).toContain("Last save 10m ago");
    // Only the static headline carries role="alert" so ticking relTime and
    // button state changes do not trigger assertive screen-reader interrupts.
    expect(html).toContain('<p class="detail-tmux-title" role="alert">tmux is not running</p>');
    expect(html).not.toContain('class="detail-empty-card detail-tmux-stopped" role="alert"');
  });

  it("renders the top banner (not duplicate card) when viewing Reviews while tmux is stopped", () => {
    tmuxRunning.value = false;
    railSelection.value = "reviews";
    reviews.value = [];
    const html = render(<Detail />);
    expect(html).toContain("detail-tmux-banner");
    expect(html).toContain('<strong role="alert">tmux is not running</strong>');
    expect(html).not.toContain('detail-tmux-banner" role="alert"');
    expect(html).toContain("Restore sessions");
    expect(html).not.toContain("detail-tmux-stopped");
  });

  it("does not show tmux-stopped copy when tmux is running", () => {
    tmuxRunning.value = true;
    const html = render(<Detail />);
    expect(html).not.toContain("tmux is not running");
    expect(html).toContain("Select a pane on the left");
  });

  it("shows 'tmux is not running' in empty <Rail> instead of 'No panes found'", () => {
    alerts.value = [];
    windows.value = [];
    tmuxRunning.value = false;
    const html = render(<Rail />);
    expect(html).toContain("tmux is not running");
    expect(html).not.toContain("No panes found");
  });

  it("shows 'No panes found' in empty <Rail> when tmux is running", () => {
    alerts.value = [];
    windows.value = [];
    tmuxRunning.value = true;
    const html = render(<Rail />);
    expect(html).toContain("No panes found. Press <code>⌘K</code> to start one.");
  });

  it("shows 'tmux is not running' in <Rail> even when non-archived goal tracks exist", () => {
    alerts.value = [];
    windows.value = [];
    tracks.value = [{ id: "tk_goal", name: "My goal", repo: "/dev/myproj" }];
    tmuxRunning.value = false;
    const html = render(<Rail />);
    expect(html).toContain("tmux is not running");
    expect(html).not.toContain("No panes found");
  });

  it("shows 'tmux is not running' in wide lean <BlipColumn> when stopped and empty", () => {
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    tmuxRunning.value = false;
    expect(render(<BlipColumn />)).toContain("tmux is not running");

    tmuxRunning.value = true;
    expect(render(<BlipColumn />)).not.toContain("tmux is not running");
  });
});

describe("restoreTmuxSessions", () => {
  it("POSTs /api/tmux/restore and refreshes state on success", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, status: "started" }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ windows: [], alerts: [], tmux_running: true }) });
    vi.stubGlobal("fetch", fetchSpy);
    tmuxRunning.value = false;

    const res = await restoreTmuxSessions();

    expect(res).toEqual({ ok: true, status: "started" });
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "/api/tmux/restore", { method: "POST" });
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/api/state");
    expect(tmuxRunning.value).toBe(true);
  });

  it("handles already_running cleanly and still refreshes state", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, status: "already_running" }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ windows: [], alerts: [], tmux_running: true }) });
    vi.stubGlobal("fetch", fetchSpy);
    tmuxRunning.value = false;

    const res = await restoreTmuxSessions();

    expect(res).toEqual({ ok: true, status: "already_running" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/api/state");
    expect(tmuxRunning.value).toBe(true);
  });

  it("returns null and keeps tmuxRunning false when the restore POST fails", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500, json: async () => ({ detail: "tmux missing" }) }));
    tmuxRunning.value = false;

    const res = await restoreTmuxSessions();

    expect(res).toBeNull();
    expect(tmuxRunning.value).toBe(false);
  });
});
