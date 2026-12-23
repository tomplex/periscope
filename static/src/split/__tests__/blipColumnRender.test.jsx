// Render smoke test for the lean layout's <BlipColumn>. Each pane renders once:
// in Next while Next is expanded, or in its track group when Next is collapsed;
// both views must say the same words.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { alerts, connectionState, dismissedAlertIds, dismissedReadyPids, lastStateAt, projects, railSelection, tracks, windows } from "../../store.js";
import { markReadySeen, nextEntries, openNextEntry } from "../alertFeed.js";
import { BlipColumn } from "../BlipColumn.jsx";
import { freezeReleases } from "../layoutFreeze.js";
import { closePane } from "../Rail.jsx";

vi.mock("../../overlays/Dialog.jsx", () => ({ confirmDialog: vi.fn() }));
const { confirmDialog } = await import("../../overlays/Dialog.jsx");

const paneWin = (over = {}) => ({
  pid: "p1", session: "managed", index: 0, target: "managed:0", name: "weighting", agent: "claude",
  state: "idle", track_id: "/dev/myproj", track_name: "myproj", repo_key: "/dev/myproj", repo_label: "myproj",
  branch: "master", cwd: "/dev/myproj", worktree_affiliation: { kind: "at-pin", label: null }, pane_id: "%1",
  focused_at: 0, acted_at: 0, ...over,
});
const tileTags = (html) => [...html.matchAll(/<button[^>]*class="blip-col-tile[^"]*"[^>]*>/g)].map((m) => m[0]);
const attr = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
const labels = (html) => tileTags(html).map((t) => attr(t, "aria-label"));

afterEach(() => {
  vi.unstubAllGlobals();
  confirmDialog.mockReset();
  alerts.value = [];
  windows.value = [];
  connectionState.value = "ok";
  lastStateAt.value = null;
  dismissedAlertIds.value = new Set();
  dismissedReadyPids.value = new Set();
  railSelection.value = null;
  prefsSignal.value = { ...prefsSignal.value, windows: {}, ui: {} };
});

describe("<BlipColumn> tiles", () => {
  it("names a pane that asks the same in Next and in its track, and describes it with the ask", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "may I run the tests?" }];
    windows.value = [paneWin({ state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "uv run pytest -x" } })];
    const expanded = render(<BlipColumn />);
    const expandedLabels = labels(expanded);
    expect(expandedLabels).toEqual(["weighting: needs approval, /dev/myproj, master"]);
    const described = attr(tileTags(expanded)[0], "aria-describedby");
    expect(expanded).toContain(`<span id="${described}" hidden>may I run the tests?</span>`);

    // Collapsing Next returns the pane to its track with the same words.
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    expect(labels(render(<BlipColumn />))).toEqual(expandedLabels);
  });

  it("names a broken pane the same in Next and in its track", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ name: "gcp", api_error: true })];
    const expandedLabels = labels(render(<BlipColumn />));
    expect(expandedLabels).toHaveLength(1);
    expect(expandedLabels[0]).toMatch(/^gcp: API error/);

    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    expect(labels(render(<BlipColumn />))).toEqual(expandedLabels);
  });

  it("dates a notify(done) Next tile by the event, as the rail's Next card does", () => {
    projects.value = [];
    tracks.value = [];
    const now = Math.floor(Date.now() / 1000);
    alerts.value = [{ id: "d1", kind: "done", target: "managed:0", ts: now - 120, session: "managed", name: "weighting", message: "tests pass" }];
    windows.value = [paneWin({ state: "working", completed_at: now - 3600 })];
    const tileLabels = labels(render(<BlipColumn />));
    expect(tileLabels).toHaveLength(1);
    expect(tileLabels[0]).toMatch(/^weighting: done 2m ago,/);
  });

  it("puts a + under each track's tiles and none under Next", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "?" }];
    windows.value = [
      paneWin({ state: "needs-input", needs_since: 1 }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "api", track_id: "/dev/other",
        track_name: "other", repo_key: "/dev/other", repo_label: "other", cwd: "/dev/other" }),
    ];
    const adds = [...render(<BlipColumn />).matchAll(/<button[^>]*class="blip-col-add"[^>]*>/g)].map((m) => attr(m[0], "aria-label"));
    expect(adds).toEqual(["new tab in myproj", "new tab in other"]);
  });

  it("shows a wide tile's fields as Settings choose, with the Linear ticket off by default", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ git: "+3 -1", pr: 42, pr_state: "open", linked_linear: "THI-1" })];
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    let html = render(<BlipColumn />);
    expect(html).toContain('<span class="blip-col-dir">');
    expect(html).toContain('<span class="blip-col-branch">master</span>');
    expect(html).toContain("pane-pill-pr");
    expect(html).not.toContain("blip-col-linear");

    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true,
      blip_tile_fields: { directory: false, branch: false, changes: true, pr: false, linear: true } } };
    html = render(<BlipColumn />);
    expect(html).not.toContain('<span class="blip-col-dir">');
    expect(html).not.toContain("blip-col-branch");
    expect(html).not.toContain("pane-pill-pr");
    expect(html).toContain('<span class="blip-col-git"><span>+3 -1</span></span>');
    expect(html).toContain('<a class="blip-col-linear" href="https://linear.app/issue/THI-1" target="_blank"');
    expect(attr(tileTags(html)[0], "class")).toContain("has-links");
    // A screen reader still gets every fact: the name is the tile's label.
    expect(labels(html)[0]).toBe("weighting: idle, /dev/myproj, master, +3 -1, PR #42");
  });

  it("links a wide tile's PR beside its button, as the Linear ticket is: a click in the button selects the pane", () => {
    projects.value = [];
    tracks.value = [];
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    windows.value = [paneWin({ pr: 42, pr_state: "open", repo_slug: "tomplex/periscope" })];
    const html = render(<BlipColumn />);
    expect(html.match(/<button[^>]*class="blip-col-tile[\s\S]*?<\/button>/)[0]).not.toContain("pane-pill-pr");
    expect(html).toMatch(/<a class="blip-col-pr pane-pill-pr[^"]*" href="https:\/\/github.com\/tomplex\/periscope\/pull\/42" target="_blank"/);
    expect(attr(tileTags(html)[0], "class")).toContain("has-links");
  });

  it("tints a coloured pane's tiles, in Next and in its track, and names the colour; never the blip", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "?" }];
    windows.value = [
      paneWin({ state: "needs-input", needs_since: 1 }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "api" }),
    ];
    prefsSignal.value = { ...prefsSignal.value, windows: { p1: { colour: "iris" } }, ui: { tab_colour_names: { iris: "ci" } } };
    const html = render(<BlipColumn />);
    const [next, plain] = tileTags(html);
    expect(tileTags(html)).toHaveLength(2);
    expect(attr(next, "class")).toContain("tab-colour tab-colour-iris");
    expect(attr(plain, "class")).not.toContain("tab-colour");
    expect(attr(next, "aria-label")).toMatch(/, color ci$/);
    expect(html).not.toMatch(/class="blip [^"]*tab-colour/);

    // Collapsing Next shows the same tint on its track tile.
    prefsSignal.value = {
      ...prefsSignal.value,
      windows: { p1: { colour: "iris" } },
      ui: { tab_colour_names: { iris: "ci" }, rail_collapsed: { "sec:next": true } },
    };
    const [track] = tileTags(render(<BlipColumn />));
    expect(attr(track, "class")).toContain("tab-colour tab-colour-iris");
    expect(attr(track, "aria-label")).toMatch(/, color ci$/);
  });

  it("collapses Next to its label with the rail's Next, and keeps the track tiles", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "?" }];
    windows.value = [paneWin({ state: "needs-input", needs_since: 1 })];
    const expanded = render(<BlipColumn />);
    expect(expanded).toContain('aria-expanded="true" title="hide next">next</button>');
    expect(tileTags(expanded)).toHaveLength(1);  // in Next only, not duplicated in its track
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    const html = render(<BlipColumn />);
    expect(html).toContain('aria-expanded="false" title="show next">next</button>');
    expect(tileTags(html)).toHaveLength(1);  // the track's tile only
  });

  it("shows the selected pane's directory, git line and PR chip in the wide column", () => {
    projects.value = [];
    tracks.value = [];
    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    railSelection.value = "pane:p1";
    // A CI-broken pane shows once (in Next), carrying selection there.
    windows.value = [paneWin({ cwd: "/dev/myproj/api", git: "+3 -1", pr: 42, pr_state: "open", ci: "✗" })];
    const html = render(<BlipColumn />);
    const tiles = tileTags(html);
    expect(tiles).toHaveLength(1);
    const current = tiles.filter((t) => attr(t, "aria-current") === "true");
    expect(current).toHaveLength(1);
    expect(attr(current[0], "class")).toContain("is-selected");
    expect(html).toContain('<span class="blip-col-dir"><bdi>/dev/myproj/api</bdi></span>');
    expect(html).toContain("<span>+3 -1</span>");
    expect(html).toContain('class="pane-ci pane-ci-bad"');
  });

  it("lists each pane once when a track has both Next and idle panes", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", pane_id: "%1", name: "broken", api_error: true }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "quiet" }),
    ];
    expect(labels(render(<BlipColumn />))).toEqual([
      "broken: API error, /dev/myproj, master",
      "quiet: idle, /dev/myproj, master",
    ]);
  });

  it("returns an acked or opened Next tile once to its track group with selection intact", () => {
    projects.value = [];
    tracks.value = [];
    const now = Math.floor(Date.now() / 1000);
    const done1 = paneWin({ pid: "p1", index: 0, target: "managed:0", pane_id: "%1", name: "first",
      state: "done", completed_at: now - 60 });
    const done2 = paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "second",
      state: "done", completed_at: now - 30 });
    windows.value = [done1, done2];

    // Both start in Next (two tiles total, not four).
    expect(tileTags(render(<BlipColumn />))).toHaveLength(2);

    // Acking done1 with markReadySeen returns it once to its track without selecting it.
    markReadySeen(done1);
    const afterSeen = render(<BlipColumn />);
    expect(tileTags(afterSeen)).toHaveLength(2);
    expect(tileTags(afterSeen).filter((t) => attr(t, "aria-current") === "true")).toHaveLength(0);

    // Opening done2 with openNextEntry acks and selects it; Next disappears and both render once in their track.
    openNextEntry(nextEntries.value[0]);
    const afterOpen = render(<BlipColumn />);
    expect(afterOpen).not.toContain('title="hide next"');
    const tiles = tileTags(afterOpen);
    expect(tiles).toHaveLength(2);
    const current = tiles.filter((t) => attr(t, "aria-current") === "true");
    expect(current).toHaveLength(1);
    expect(attr(current[0], "class")).toContain("is-selected");
    expect(attr(current[0], "aria-label")).toMatch(/^second: done/);
  });

  it("shows the quiet reconnecting cue below the tiles (no tile shift) with freshness tooltip in lean layout and clears on recovery", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_700_000_010_000);
      projects.value = [];
      tracks.value = [];
      windows.value = [paneWin()];
      lastStateAt.value = 1_700_000_007_000;

      const okHtml = render(<BlipColumn />);
      expect(okHtml).not.toContain("reconnecting…");
      expect(okHtml).toContain("updated 3s ago");

      connectionState.value = "reconnecting";
      const reconnHtml = render(<BlipColumn />);
      expect(reconnHtml).toContain('<span class="conn-cue" role="status" aria-live="polite" title="updated 3s ago">reconnecting…</span>');
      // Mounted after .blip-col-groups (above .blip-col-foot) so tiles never shift downward.
      expect(reconnHtml.indexOf('class="blip-col-groups"')).toBeLessThan(reconnHtml.indexOf('class="conn-cue"'));
      expect(reconnHtml.indexOf('class="conn-cue"')).toBeLessThan(reconnHtml.indexOf('class="blip-col-foot"'));

      connectionState.value = "ok";
      expect(render(<BlipColumn />)).not.toContain("reconnecting…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("labels an unobservable pane as state unknown in both narrow and wide lean modes", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ name: "agy-pane", agent: "antigravity", state: "unknown" })];

    const narrow = render(<BlipColumn />);
    expect(narrow).toContain("blip blip-unknown");
    expect(narrow).not.toContain("blip blip-idle");
    expect(labels(narrow)).toEqual(["agy-pane: state unknown, /dev/myproj, master"]);

    prefsSignal.value = { ...prefsSignal.value, ui: { blip_column_wide: true } };
    const wide = render(<BlipColumn />);
    expect(wide).toContain('<span class="blip-col-unknown">state unknown</span>');
    expect(labels(wide)).toEqual(["agy-pane: state unknown, /dev/myproj, master"]);
  });
});

describe("closing a tile with × (closePane)", () => {
  it("drops the closed window and releases the layout freeze so the tile disappears at once", async () => {
    projects.value = [];
    tracks.value = [];
    const a = paneWin({ pid: "p1", index: 0, target: "managed:0", name: "alpha" });
    const b = paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "beta" });
    windows.value = [a, b];
    confirmDialog.mockResolvedValueOnce(true);
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, target: "managed:0" }) }));
    vi.stubGlobal("fetch", fetchSpy);
    const releasesBefore = freezeReleases.value;

    await closePane(a);

    expect(fetchSpy).toHaveBeenCalledWith("/api/window?session=managed&index=0", { method: "DELETE" });
    expect(windows.value.map((w) => w.pid)).toEqual(["p2"]);
    expect(freezeReleases.value).toBe(releasesBefore + 1);
    expect(labels(render(<BlipColumn />))).toEqual(["beta: idle, /dev/myproj, master"]);
  });

  it("does nothing when the confirmation dialog is cancelled", async () => {
    const a = paneWin({ pid: "p1", target: "managed:0", name: "alpha" });
    windows.value = [a];
    confirmDialog.mockResolvedValueOnce(false);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const releasesBefore = freezeReleases.value;

    await closePane(a);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(windows.value.map((w) => w.pid)).toEqual(["p1"]);
    expect(freezeReleases.value).toBe(releasesBefore);
  });

  it("keeps the tile when the delete request fails", async () => {
    const a = paneWin({ pid: "p1", target: "managed:0", name: "alpha" });
    windows.value = [a];
    confirmDialog.mockResolvedValueOnce(true);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500, json: async () => ({ detail: "tmux failed" }) }));
    const releasesBefore = freezeReleases.value;

    await closePane(a);

    expect(windows.value.map((w) => w.pid)).toEqual(["p1"]);
    expect(freezeReleases.value).toBe(releasesBefore);
  });
});
