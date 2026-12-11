// Render smoke test for the lean layout's <BlipColumn>. A pane that wants you
// shows twice, in Next and in its track; both tiles must say the same words.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { alerts, dismissedAlertIds, projects, tracks, windows } from "../../store.js";
import { BlipColumn } from "../BlipColumn.jsx";

const paneWin = (over = {}) => ({
  pid: "p1", session: "managed", index: 0, target: "managed:0", name: "weighting", agent: "claude",
  state: "idle", track_id: "/dev/myproj", track_name: "myproj", repo_key: "/dev/myproj", repo_label: "myproj",
  branch: "master", cwd: "/dev/myproj", worktree_affiliation: { kind: "at-pin", label: null }, pane_id: "%1",
  focused_at: 0, acted_at: 0, ...over,
});
const labels = (html) => [...html.matchAll(/class="blip-col-tile[^"]*"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);

afterEach(() => {
  alerts.value = [];
  windows.value = [];
  dismissedAlertIds.value = new Set();
});

describe("<BlipColumn> tiles", () => {
  it("names a pane that asks the same in Next and in its track, and describes it with the ask", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "may I run the tests?" }];
    windows.value = [paneWin({ state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "uv run pytest -x" } })];
    const html = render(<BlipColumn />);
    const [next, track] = labels(html);
    expect(next).toBe("weighting: needs approval, /dev/myproj, master");
    expect(track).toBe(next);
    expect(html).toMatch(/<span id="[^"]+" hidden>may I run the tests\?<\/span>/);
  });

  it("names a broken pane the same in Next and in its track", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ name: "gcp", api_error: true })];
    const [next, track] = labels(render(<BlipColumn />));
    expect(next).toMatch(/^gcp: API error/);
    expect(track).toBe(next);
  });
});
