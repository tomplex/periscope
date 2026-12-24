// Render smoke test for the lean layout's <BlipColumn>. A pane that wants you
// shows twice, in Next and in its track; both tiles must say the same words.
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { alerts, connectionState, dismissedAlertIds, lastStateAt, projects, railSelection, tracks, windows } from "../../store.js";
import { attnCursorKey, clearAttentionCursor } from "../alertFeed.js";
import { BlipColumn, createFlyoutController, Flyout } from "../BlipColumn.jsx";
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
  railSelection.value = null;
  clearAttentionCursor();
  prefsSignal.value = { ...prefsSignal.value, windows: {}, ui: {} };
});

describe("<BlipColumn> tiles", () => {
  it("names a pane that asks the same in Next and in its track, and describes it from nextWords", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "may I run the tests?" }];
    windows.value = [paneWin({ state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "uv run pytest -x" } })];
    const html = render(<BlipColumn />);
    const [next, track] = labels(html);
    expect(next).toBe("weighting: needs approval, /dev/myproj, master");
    expect(track).toBe(next);
    // Both Next and track tiles describe the active permission via nextWords.
    for (const tag of tileTags(html)) {
      const described = attr(tag, "aria-describedby");
      expect(html).toContain(`<span id="${described}" hidden>Allow Bash: uv run pytest -x</span>`);
    }
  });

  it("describes an AskUserQuestion tile with its verbatim question and never leaks w.question onto non-asks tiles", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "asker", state: "needs-input",
        waiting_for: "approve AskUserQuestion", needs_since: 1, question: "Which database should I use?" }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "quiet", state: "idle",
        question: "Stale question?", status_line: "Quiet narration" }),
    ];
    const html = render(<BlipColumn />);
    const tags = tileTags(html);
    // p1 appears in Next and in its track; both carry its verbatim question.
    expect(html).toContain(`<span id="${attr(tags[0], "aria-describedby")}" hidden>Which database should I use?</span>`);
    expect(html).toContain(`<span id="${attr(tags[1], "aria-describedby")}" hidden>Which database should I use?</span>`);
    // p2 is idle (not asks): uses its narrator line, never stale w.question.
    expect(html).toContain(`<span id="${attr(tags[2], "aria-describedby")}" hidden>Quiet narration</span>`);
    expect(html).not.toContain("Stale question?");
  });

  it("names a broken pane the same in Next and in its track", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ name: "gcp", api_error: true })];
    const [next, track] = labels(render(<BlipColumn />));
    expect(next).toMatch(/^gcp: API error/);
    expect(track).toBe(next);
  });

  it("dates a notify(done) Next tile by the event, as the rail's Next card does", () => {
    projects.value = [];
    tracks.value = [];
    const now = Math.floor(Date.now() / 1000);
    alerts.value = [{ id: "d1", kind: "done", target: "managed:0", ts: now - 120, session: "managed", name: "weighting", message: "tests pass" }];
    windows.value = [paneWin({ state: "working", completed_at: now - 3600 })];
    const [next] = labels(render(<BlipColumn />));
    expect(next).toMatch(/^weighting: done 2m ago,/);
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
    expect(adds).toEqual(["new pane in myproj", "new pane in other"]);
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
    const [next, track, plain] = tileTags(html);
    expect(attr(next, "class")).toContain("tab-colour tab-colour-iris");
    expect(attr(track, "class")).toContain("tab-colour tab-colour-iris");
    expect(attr(plain, "class")).not.toContain("tab-colour");
    expect(attr(track, "aria-label")).toMatch(/, color ci$/);
    expect(html).not.toMatch(/class="blip [^"]*tab-colour/);
  });

  it("collapses Next to its label with the rail's Next, and keeps the track tiles", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed", name: "weighting", message: "?" }];
    windows.value = [paneWin({ state: "needs-input", needs_since: 1 })];
    expect(render(<BlipColumn />)).toContain('aria-expanded="true" title="hide next">next</button>');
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
    // A CI-broken pane also shows in Next; only its track tile is the selected one.
    windows.value = [paneWin({ cwd: "/dev/myproj/api", git: "+3 -1", pr: 42, pr_state: "open", ci: "✗" })];
    const html = render(<BlipColumn />);
    const tiles = tileTags(html);
    expect(tiles).toHaveLength(2);
    const current = tiles.filter((t) => attr(t, "aria-current") === "true");
    expect(current).toHaveLength(1);
    expect(attr(current[0], "class")).toContain("is-selected");
    expect(html).toContain('<span class="blip-col-dir"><bdi>/dev/myproj/api</bdi></span>');
    expect(html).toContain("<span>+3 -1</span>");
    expect(html).toContain('class="pane-ci pane-ci-bad"');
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

  it("marks only the active Next tile with is-attn-active and data-attn-key, never the duplicate track tile", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", name: "alpha", state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
        pending_permission: { request_id: "r1", tool: "Bash", summary: "ls" } }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", pane_id: "%2", name: "beta", api_error: true }),
    ];
    attnCursorKey.value = "asks:pid:p1";
    const html = render(<BlipColumn />);
    const tags = tileTags(html);
    // 2 Next tiles + 2 track tiles = 4 tiles; only Next tile for p1 is active.
    expect(tags).toHaveLength(4);
    expect(attr(tags[0], "class")).toContain("is-attn-active");
    expect(attr(tags[0], "data-attn-key")).toBe("asks:pid:p1");
    expect(attr(tags[1], "class")).not.toContain("is-attn-active");
    expect(attr(tags[1], "data-attn-key")).toBe("broken:p2");
    expect(attr(tags[2], "class")).not.toContain("is-attn-active");
    expect(attr(tags[2], "data-attn-key")).toBeUndefined();
    expect(html).toContain('title="Keyboard shortcuts (?)"');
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

    expect(confirmDialog).toHaveBeenCalledWith(
      'Close pane "alpha"?\n\nThis kills its tmux window.',
      { okLabel: "Close", danger: true }
    );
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

describe("<Flyout> inline actions and verbatim questions", () => {
  const noopFly = { keep: () => {}, enter: () => {}, leave: () => {}, blur: () => {}, hide: () => {}, close: () => {}, acted: () => {} };
  const rect = { top: 80, bottom: 100 };

  it("renders Allow / Deny and permission command on an interactive permission flyout without aria-hidden", () => {
    const w = paneWin({
      state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "uv run pytest -x" },
    });
    const entry = { key: "asks:pid:p1", kind: "asks", w, row: { kind: "live", w }, since: 1, message: null };
    const html = render(<Flyout tile={{ key: "next:asks:pid:p1", w, words: "needs approval", narration: null, entry, open: () => {} }} rect={rect} fly={noopFly} />);
    expect(html).not.toContain('aria-hidden="true"');
    expect(html).toContain("Allow Bash:");
    expect(html).toContain("uv run pytest -x");
    expect(html).toContain('data-action="allow"');
    expect(html).toContain('data-action="deny"');
  });

  it("renders inline Reply input and question text on a need_human flyout without aria-hidden", () => {
    const w = paneWin({ state: "idle" });
    const entry = { key: "asks:pid:p1", kind: "asks", w, row: { kind: "event", target: w.target }, since: 1, message: "Deploy staging?" };
    const html = render(<Flyout tile={{ key: "next:asks:pid:p1", w, words: "asked you something", narration: "Deploy staging?", entry, open: () => {} }} rect={rect} fly={noopFly} />);
    expect(html).not.toContain('aria-hidden="true"');
    expect(html).toContain("Deploy staging?");
    expect(html).toContain('class="next-reply-input" data-action="reply"');
    expect(html).toContain('data-action="send"');
  });

  it("shows verbatim question on an AskUserQuestion flyout and stays passive (aria-hidden) when open-only", () => {
    const w = paneWin({ state: "needs-input", waiting_for: "approve AskUserQuestion", question: "Which database should I use?" });
    const entry = { key: "asks:pid:p1", kind: "asks", w, row: { kind: "live", w }, since: 1, message: null };
    const html = render(<Flyout tile={{ key: "next:asks:pid:p1", w, words: "needs answer", narration: w.question, entry, open: () => {} }} rect={rect} fly={noopFly} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("Which database should I use?");
    expect(html).not.toContain("next-actions");
  });
});

describe("createFlyoutController", () => {
  function setup() {
    let flyAt = null;
    const setFlyAt = vi.fn((v) => { flyAt = v; });
    let activeEl = null;
    const insideEl = { blur: vi.fn() };
    const outsideEl = { blur: vi.fn() };
    const flyEl = { contains: (el) => el === insideEl };
    const triggerA = { isConnected: true, focus: vi.fn() };
    const triggerB = { isConnected: true, focus: vi.fn() };
    const ctrl = createFlyoutController({
      getFlyEl: () => flyEl,
      getActiveEl: () => activeEl,
      getFlyAt: () => flyAt,
      setFlyAt,
    });
    return {
      ctrl, setFlyAt, getFlyAt: () => flyAt,
      focusInside: () => { activeEl = insideEl; },
      focusOutside: () => { activeEl = outsideEl; },
      insideEl, outsideEl, triggerA, triggerB,
    };
  }

  it("blocks pointer-driven show when focus is inside the flyout, but allows keyboard focus show", () => {
    const s = setup();
    s.ctrl.show({ key: "a", rect: { top: 10 }, trigger: s.triggerA }, { fromPointer: true });
    expect(s.getFlyAt()?.key).toBe("a");

    s.focusInside();
    s.ctrl.show({ key: "b", rect: { top: 50 }, trigger: s.triggerB }, { fromPointer: true });
    expect(s.getFlyAt()?.key).toBe("a");

    // Keyboard focus explicitly moving to tile B still switches.
    s.ctrl.show({ key: "b", rect: { top: 50 }, trigger: s.triggerB }, { fromPointer: false });
    expect(s.getFlyAt()?.key).toBe("b");
  });

  it("survives WebKit blur(null) while hovered over the flyout, and hides 150ms after leaving", () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      s.ctrl.show({ key: "a", rect: { top: 10 }, trigger: s.triggerA });
      s.ctrl.enter();
      // WebKit fires blur with relatedTarget === null on mousedown inside flyout.
      s.ctrl.blur(null);
      vi.advanceTimersByTime(300);
      expect(s.getFlyAt()?.key).toBe("a");

      // Tabbing from tile into flyout (relatedTarget inside flyout) also stays open.
      s.ctrl.leave();
      vi.advanceTimersByTime(50);
      s.ctrl.blur(s.insideEl);
      s.focusInside();
      vi.advanceTimersByTime(200);
      expect(s.getFlyAt()?.key).toBe("a");

      // Once focus leaves and pointer is outside, 150ms timer closes it.
      s.focusOutside();
      s.ctrl.blur(s.outsideEl);
      vi.advanceTimersByTime(149);
      expect(s.getFlyAt()?.key).toBe("a");
      vi.advanceTimersByTime(1);
      expect(s.getFlyAt()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("blurs active flyout control before unmounting, restores focus on Escape/keyboard act, and scopes acted() by tile key", () => {
    const s = setup();
    const order = [];
    s.insideEl.blur.mockImplementation(() => order.push("blur"));
    s.setFlyAt.mockImplementation((v) => {
      if (v === null) order.push("unmount");
    });
    s.triggerA.focus.mockImplementation(() => order.push("focus-trigger"));

    s.ctrl.show({ key: "a", rect: { top: 10 }, trigger: s.triggerA });
    s.focusInside();
    s.ctrl.close({ restoreFocus: true });
    expect(order).toEqual(["blur", "unmount", "focus-trigger"]);

    // Scoped acted(): a late-resolving action from tile A must not close tile B's flyout.
    const s2 = setup();
    s2.ctrl.show({ key: "b", rect: { top: 50 }, trigger: s2.triggerB });
    s2.ctrl.acted("a", { fromKeyboard: true });
    expect(s2.getFlyAt()?.key).toBe("b");
    expect(s2.triggerB.focus).not.toHaveBeenCalled();

    s2.ctrl.acted("b", { fromKeyboard: true });
    expect(s2.getFlyAt()).toBeNull();
    expect(s2.triggerB.focus).toHaveBeenCalledTimes(1);
  });
});
