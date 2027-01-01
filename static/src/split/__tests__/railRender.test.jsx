// Render-path smoke test for <Rail> — the vitest equivalent of "does the
// rail actually paint" for the track-anchored tree. Pure-tree logic is covered
// in railTree.test.js; this catches wiring errors in Rail.jsx / RailRows.jsx
// (bad prop names, unscoped vars) that a build alone can't, since this repo
// browser-verifies instead of mounting components elsewhere. prefs stays at its
// unloaded default, so the syncRailPrefs side effect is guarded off
// (loaded:false write guard).

import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accounts, alerts, currentFilter, dismissedAlertIds, dismissedNeedsPids, dismissedReadyPids, moveTargets, projects, railSelection, reviews, tracks, windows,
} from "../../store.js";
import { prefsSignal } from "../../prefs.js";
import { attnCursorKey, clearAttentionCursor, markReadySeen, nextEntries, openNextEntry, permActionStatus } from "../alertFeed.js";
import { PaneHeader, PaneRecoveryBar } from "../Detail.jsx";
import { closePaneMenu, openPaneMenu, PaneMenu } from "../PaneMenu.jsx";
import { Rail } from "../Rail.jsx";
import { paneRowClick } from "../RailRows.jsx";
import { doubleClickWait } from "../../doubleClick.js";

const aff = (kind, label = null) => ({ kind, label });

afterEach(() => {
  vi.useRealTimers();
  alerts.value = [];
  reviews.value = null;
  currentFilter.value = "all";
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
  dismissedReadyPids.value = new Set();
  accounts.value = [];
  moveTargets.value = {};
  clearAttentionCursor();
  permActionStatus.value = {};
  railSelection.value = null;
  prefsSignal.value = { ...prefsSignal.value, ui: {} };
});

const TWO_ACCOUNTS = [{ id: "default", label: "A" }, { id: "b", label: "B" }];

describe("<Rail> render smoke", () => {
  it("has the critter only while it shows: the header has it then, and two would hear everything twice", () => {
    windows.value = [];
    expect(render(<Rail />)).toContain("rail-critter-dock");
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_hidden: true } };
    expect(render(<Rail />)).not.toContain("rail-critter-dock");
  });

  it("renders track groups, chips, and tabs without branch rows when no branch is shared", () => {
    projects.value = [];
    windows.value = [
      // single-branch track: two tabs on the same branch render flat
      { pid: "aa11", session: "managed", index: 0, target: "managed:0", name: "claude",
        agent: "claude", state: "working", track_id: "/dev/myproj", track_name: "myproj",
        repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
        cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"), pane_id: "%1" },
      { pid: "bb22", session: "managed", index: 1, target: "managed:1", name: "shell",
        agent: null, state: "shell", track_id: "/dev/myproj", track_name: "myproj",
        repo_key: "/dev/other", repo_label: "other", branch: "master",
        cwd: "/dev/other", worktree_affiliation: aff("off-repo", "other"), pane_id: "%2" },
      // a second track with two branches, one tab each → still flat
      { pid: "cc33", session: "managed", index: 2, target: "managed:2", name: "feat-work",
        agent: "claude", state: "idle", track_id: "tk_feature", track_name: "Feature",
        repo_key: "/dev/fdy", repo_label: "fdy", branch: "master",
        cwd: "/dev/fdy", worktree_affiliation: aff("no-repo"), pane_id: "%3" },
      { pid: "dd44", session: "managed", index: 3, target: "managed:3", name: "feat-x",
        agent: "claude", state: "idle", track_id: "tk_feature", track_name: "Feature",
        repo_key: "/dev/fdy", repo_label: "fdy", branch: "feat-x",
        cwd: "/dev/fdy", worktree_affiliation: aff("no-repo"), pane_id: "%4" },
    ];

    const html = render(<Rail />);

    expect(html).toContain("myproj");        // single-branch track row label
    expect(html).toContain("Feature");       // multi-branch track row label
    expect(html).toContain("⌂ other/master"); // off-repo chip on a track pane (distinct from goal track ⧉)
    expect(html).not.toContain("⧉ other/master");
    expect(html).not.toContain("wt-row");    // no branch rows: no branch is shared
    expect(html.split("rail-track-add").length - 1).toBe(2);  // + on each track header
    expect(html).toContain('aria-label="new pane in myproj"');
    expect(html).toContain('title="kill this pane"');
    expect(html).toContain('<span class="rail-icon icon-claude" title="Claude">✻</span>');
  });

  it("clusters a branch two tabs share, and names a lone tab's branch on its selected card", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      session: "managed", agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
      repo_key: "/dev/fdy", repo_label: "fdy", cwd: "/dev/fdy",
      worktree_affiliation: aff("at-pin"), ...over,
    });
    windows.value = [
      pane({ pid: "a", index: 0, target: "managed:0", name: "blocklist", branch: "td/blocklist", pane_id: "%1" }),
      pane({ pid: "b", index: 1, target: "managed:1", name: "deck", branch: "td/deck", pane_id: "%2" }),
      pane({ pid: "c", index: 2, target: "managed:2", name: "cohabitants", branch: "td/blocklist", pane_id: "%3" }),
    ];
    railSelection.value = "pane:b";
    const html = render(<Rail />);
    railSelection.value = null;

    expect(html.split("wt-row").length - 1).toBe(1);
    expect(html).toContain('<span class="rail-label">td/blocklist</span>');
    expect(html).toContain('<span class="pane-branch" title="branch td/deck">');
  });

  it("shows distinct provider symbols on Claude and Codex panes", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      pid: "agent", session: "managed", index: 0, target: "managed:0",
      state: "idle", track_id: "/dev/myproj", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"),
      pane_id: "%1", ...over,
    });
    windows.value = [
      pane({ pid: "claude", name: "claude", agent: "claude" }),
      pane({ pid: "codex", index: 1, target: "managed:1", name: "codex",
        agent: "codex", pane_id: "%2" }),
    ];

    const html = render(<Rail />);
    expect(html).toContain('<span class="rail-icon icon-claude" title="Claude">✻</span>');
    expect(html).toContain('<span class="rail-icon icon-codex" title="Codex">⬡</span>');
  });

  it("chips the account only on panes off the default subscription", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      pid: "p", session: "managed", index: 0, target: "managed:0", name: "claude",
      agent: "claude", state: "idle", track_id: "/dev/myproj", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"),
      pane_id: "%1", ...over,
    });
    windows.value = [
      pane({ pid: "onb", account: "b" }),
      pane({ pid: "ondefault", index: 1, target: "managed:1", account: "default", pane_id: "%2" }),
    ];

    accounts.value = TWO_ACCOUNTS;
    const html = render(<Rail />);
    expect(html).toContain('class="pane-pill pane-pill-acct"');
    expect(html.split('class="pane-pill pane-pill-acct"').length - 1).toBe(1);
    expect(html).toContain("@B");

    // One registered account: nothing to tell apart, so no chip at all.
    accounts.value = TWO_ACCOUNTS.slice(0, 1);
    expect(render(<Rail />)).not.toContain("pane-pill-acct");
  });

  it("chips the wrapper profile only on panes off the default profile", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      pid: "p", session: "managed", index: 0, target: "managed:0", name: "claude",
      agent: "claude", state: "idle", track_id: "/dev/myproj", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"),
      pane_id: "%1", ...over,
    });
    windows.value = [
      pane({ pid: "full", profile: "full" }),
      pane({ pid: "normal", index: 1, target: "managed:1", profile: "default", pane_id: "%2" }),
      // A pre-profiles server stamps no field at all — must read as normal,
      // not as an unlabeled chip.
      pane({ pid: "legacy", index: 2, target: "managed:2", pane_id: "%3" }),
    ];

    const html = render(<Rail />);
    expect(html.split('class="rail-profile"').length - 1).toBe(1);
    expect(html).toContain(">full</span>");
  });

  it("offers the move-account action in the pane menu, on Claude panes only, labeled with its destination", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      pid: "p", session: "managed", index: 0, target: "managed:0", name: "claude",
      agent: "claude", state: "idle", track_id: "/dev/myproj", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"),
      pane_id: "%1", ...over,
    });
    windows.value = [
      pane({ pid: "onA", account: "default" }),
      pane({ pid: "onB", index: 1, target: "managed:1", account: "b", pane_id: "%2" }),
      pane({ pid: "sh", index: 2, target: "managed:2", agent: null, pane_id: "%3" }),
    ];

    accounts.value = TWO_ACCOUNTS;
    moveTargets.value = { default: "b", b: "default" };
    const menuFor = (pid) => {
      vi.stubGlobal("document", { activeElement: null });
      openPaneMenu(windows.value.find((w) => w.pid === pid), { left: 0, right: 0, top: 0, bottom: 0 }, {});
      const html = render(<><Rail /><PaneMenu /></>);
      closePaneMenu({ refocus: false });
      vi.unstubAllGlobals();
      return html;
    };

    expect(render(<Rail />)).not.toContain("Move to account");   // never on the card itself
    expect(menuFor("onA")).toContain("Move to account B");       // the A pane's destination
    expect(menuFor("onB")).toContain("Move to account A");       // the B pane's destination
    expect(menuFor("sh")).not.toContain("Move to account");      // not on the shell pane
  });

  it("renders an EMPTY goal track from the registry with its +", () => {
    projects.value = [];
    tracks.value = [{ id: "tk_fresh", name: "Fresh goal", repo: "/dev/fdy" }];
    windows.value = [
      { pid: "aa11", session: "managed", index: 0, target: "managed:0", name: "claude",
        agent: "claude", state: "working", track_id: "/dev/myproj", track_name: "myproj",
        repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
        cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"), pane_id: "%1" },
    ];

    const html = render(<Rail />);
    tracks.value = [];   // don't leak into other cases

    expect(html).toContain("Fresh goal");    // empty track card renders
    const newTabs = html.split("rail-track-add").length - 1;
    expect(newTabs).toBe(2);                 // one per track, incl. the empty one
  });

  it("a repo-default and a same-named goal track differ by icon and menu", () => {
    // Reproduces the reported rail: two rows both labeled "sts2-seed-finder",
    // one the repo's catchall and one a goal track. Only the goal track gets
    // the ⋯ menu — the catchall's dissolve/teardown both fail server-side.
    projects.value = [];
    tracks.value = [];
    const w = (over) => ({
      pid: "x", session: "managed", index: 0, target: "managed:0", name: "claude",
      agent: "claude", state: "idle", track_name: "sts2-seed-finder",
      repo_key: "/dev/sts2", repo_label: "sts2", branch: "master",
      cwd: "/dev/sts2", worktree_affiliation: aff("at-pin"), pane_id: "%1", ...over,
    });
    windows.value = [
      w({ pid: "aa", track_id: "/dev/sts2", track_kind: "repo", pane_id: "%1" }),
      w({ pid: "bb", track_id: "tk_sts2", track_kind: "goal", pane_id: "%2", index: 1 }),
    ];

    const html = render(<Rail />);

    expect(html.split("sts2-seed-finder").length - 1).toBeGreaterThanOrEqual(2);  // labels collide
    expect(html).toContain('title="project"');   // repo-default icon
    expect(html).toContain('title="track">⧉</span>');     // goal-track icon keeps ⧉
    expect(html.split("rail-track-menu-btn").length - 1).toBe(1);  // goal track only
  });

  it("dims non-matching panes under a state filter while keeping a selected dimmed pane expanded", () => {
    projects.value = [];
    tracks.value = [];
    const pane = (over) => ({
      session: "managed", agent: "claude", state: "idle", track_id: "/dev/myproj", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master", cwd: "/dev/myproj",
      worktree_affiliation: aff("at-pin"), status_rail: "waiting quietly", ...over,
    });
    windows.value = [
      pane({ pid: "w1", index: 0, target: "managed:0", name: "active-work", state: "working", pane_id: "%1" }),
      pane({ pid: "i1", index: 1, target: "managed:1", name: "idle-unselected", state: "idle", pane_id: "%2" }),
      pane({ pid: "i2", index: 2, target: "managed:2", name: "idle-selected", state: "idle", pane_id: "%3" }),
    ];
    currentFilter.value = "working";
    railSelection.value = "pane:i2";

    const html = render(<Rail />);
    const paneRows = [...html.matchAll(/<div class="(rail-row child-row pane-row [^"]*)"/g)].map((m) => m[1]);
    expect(paneRows).toHaveLength(3);
    // Matching working pane: neither dimmed nor expanded.
    expect(paneRows[0]).not.toContain("rail-dim");
    expect(paneRows[0]).not.toContain("pane-expanded");
    // Unselected idle pane: dimmed and NOT expanded (so CSS compacts it).
    expect(paneRows[1]).toContain("rail-dim");
    expect(paneRows[1]).not.toContain("pane-expanded");
    // Selected idle pane: dimmed AND expanded (keeps metadata/footer visible).
    expect(paneRows[2]).toContain("rail-dim");
    expect(paneRows[2]).toContain("pane-expanded");
  });
});

describe("<Rail> awaiting-reply marker", () => {
  // The pane row must carry the unanswered-question signal on its own, not
  // only on its Next card. Drives the real wiring: store.alerts -> alertFeed's
  // nextEntries -> alertFeed.waitingSince -> paneBlip -> PaneRow stripe and age.
  const paneWin = (over = {}) => ({
    pid: "aa11", session: "managed", index: 0, target: "managed:0",
    name: "claude", agent: "claude", state: "idle", track_id: "/dev/myproj",
    track_name: "myproj", repo_key: "/dev/myproj", repo_label: "myproj",
    branch: "master", cwd: "/dev/myproj",
    worktree_affiliation: aff("at-pin"), pane_id: "%1",
    focused_at: 0, acted_at: 0, ...over,
  });
  const ask = (over = {}) => ({
    id: "al1", kind: "need_human", target: "managed:0", ts: 1000,
    session: "managed", name: "claude", message: "which branch?", ...over,
  });

  it("marks a pane with an unanswered need_human, escalating with age", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin()];
    dismissedAlertIds.value = new Set();

    // Just asked -> quiet tier, shown once (in Next, not duplicated in TRACKS).
    vi.setSystemTime(1000 * 1000);
    alerts.value = [ask()];
    const html = render(<Rail />);
    expect(html).toContain("next-card pane-blip-asks");
    expect(html).not.toContain("pane-row");
    expect(html).toContain('<span class="rail-age wait-fresh" title="how long it has waited for you">');
    expect(html).toContain("which branch?");   // the agent's words, on its Next card
    expect(html).toContain('<button class="blip blip-asks" aria-label="claude: asked you something"');
    expect(html).toContain('<button class="next-x" title="dismiss" aria-label="dismiss claude">');

    // Over an hour later, same unanswered ask -> urgent.
    vi.setSystemTime((1000 + 3700) * 1000);
    expect(render(<Rail />)).toContain('<span class="rail-age wait-urgent" title="how long it has waited for you">');

    // When Next is collapsed, the tree row carries the same marker and age.
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    const collapsedHtml = render(<Rail />);
    expect(collapsedHtml).toContain("pane-row pane-blip-asks");
    expect(collapsedHtml).toContain('<span class="rail-age wait-urgent" title="how long it has waited for you">');
  });

  it("drops the marker once the user has engaged the pane", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin({ acted_at: 2000 })];
    dismissedAlertIds.value = new Set();
    alerts.value = [ask({ ts: 1000 })];
    vi.setSystemTime(3000 * 1000);
    const html = render(<Rail />);
    expect(html).not.toContain("pane-blip-asks");
    expect(html).not.toContain("wait-");
  });

  it("collapses Next to its title row: the count stays, the cards go", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin()];
    alerts.value = [ask()];
    expect(render(<Rail />)).toContain("next-card");
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    const html = render(<Rail />);
    expect(html).toContain('<button type="button" class="next-title" aria-expanded="false"');
    expect(html).toContain('<span class="next-count count-asks">1</span>');
    expect(html).not.toContain("next-card");
  });

  it("renders inline Allow/Deny on verifiable permissions, Reply on need_human/soft questions, and verbatim questions on AskUserQuestion", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [ask({ target: "managed:1", name: "event-pane", ts: 120, message: "Ship staging first?" })];
    windows.value = [
      paneWin({
        pid: "perm", index: 0, target: "managed:0", name: "perm-pane", state: "needs-input",
        waiting_for: "permission prompt", needs_since: 100,
        pending_permission: { request_id: "req1", tool: "Bash", summary: "uv run pytest" },
      }),
      paneWin({ pid: "ev", index: 1, target: "managed:1", pane_id: "%2", name: "event-pane", state: "idle" }),
      paneWin({
        pid: "soft", index: 2, target: "managed:2", pane_id: "%3", name: "soft-pane", state: "needs-input",
        asked_question: true, waiting_for: null, needs_since: 150, question: "Revert timeout to 5s?",
      }),
      paneWin({
        pid: "ask", index: 3, target: "managed:3", pane_id: "%4", name: "ask-pane", state: "needs-input",
        waiting_for: "approve AskUserQuestion", needs_since: 200, question: "Which database should I use?",
      }),
    ];
    // Fold limit is 3: test perm + ev + soft visible (reply on both ev and soft), then ask alone.
    const html = render(<Rail />);
    expect(html).toContain('data-action="allow"');
    expect(html).toContain('data-action="deny"');
    expect(html).toContain("Revert timeout to 5s?");
    expect(html.split('data-action="allow"').length - 1).toBe(1);
    expect(html.split('class="next-reply-input"').length - 1).toBe(2);

    // AskUserQuestion shows its verbatim question and offers no inline controls (open-only).
    alerts.value = [];
    windows.value = [windows.value[3]];
    const askHtml = render(<Rail />);
    expect(askHtml).toContain("Which database should I use?");
    expect(askHtml).not.toContain("next-actions");
  });

  it("stops asking on the row and in the strip once its soft question is opened, as Next does", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [paneWin({ state: "needs-input", asked_question: true, waiting_for: null, needs_since: 1 })];
    const askingHtml = render(<Rail />);
    expect(askingHtml).toContain("next-card pane-blip-asks");
    expect(askingHtml).not.toContain("pane-row");
    dismissedNeedsPids.value = new Set(["aa11"]);
    const html = render(<Rail />);
    expect(html).toContain("pane-row pane-blip-idle");
    expect(html).toContain('<button class="blip blip-idle" aria-label="claude: idle"');
    expect(html).not.toContain("next-card");
  });

  it("shows no marker when nothing has been asked", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [paneWin()];
    dismissedAlertIds.value = new Set();
    alerts.value = [];
    expect(render(<Rail />)).not.toContain("wait-");
  });
});

describe("<Rail> Next queue", () => {
  const paneWin = (over = {}) => ({
    session: "managed", agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
    repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
    worktree_affiliation: aff("at-pin"), focused_at: 0, acted_at: 0, ...over,
  });

  it("names the track and shows a permission request's command", () => {
    projects.value = [];
    tracks.value = [];
    // The pane's own need_human, so a card that leaked the event kind would print it.
    alerts.value = [{ id: "q1", kind: "need_human", target: "managed:0", ts: 1, session: "managed",
      name: "weighting", message: "may I run the tests?" }];
    windows.value = [paneWin({
      pid: "p1", index: 0, target: "managed:0", name: "weighting", pane_id: "%1",
      state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "uv run pytest -x" },
    })];
    const html = render(<Rail />);
    expect(html).toContain('<code class="next-code">uv run pytest -x</code>');
    expect(html).toContain('<span class="next-track">fdy</span>');
    expect(html).toContain("needs approval");
    expect(html).not.toContain("need_human");
    // The name is the card's button; a role=button card would hide its × from
    // a screen reader.
    expect(html).toMatch(/<button class="next-name" aria-label="weighting, needs approval: Allow Bash: uv run pytest -x, waiting [^"]+">/);
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain("next-x");   // a live question leaves on its own
  });

  it("lists a pane with an API error as broken, in the strip and the queue", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [paneWin({ pid: "p2", index: 0, target: "managed:0", name: "gcp", pane_id: "%1", api_error: true })];
    const html = render(<Rail />);
    // The strip's button, not its legend, which always shows every blip.
    expect(html).toContain('<button class="blip blip-broken" aria-label="gcp: API error"');
    expect(html).toContain('<span class="next-why why-broken">API error</span>');
    expect(html).not.toContain("pane-row");
    expect(html).not.toContain("next-x");   // a broken pane leaves once fixed

    // When Next is collapsed, the tree row carries the same broken reason.
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    expect(render(<Rail />)).toContain('<span class="rail-why why-broken">API error</span>');
  });

  it("folds everything past the third card into +N", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    windows.value = [1, 2, 3, 4, 5].map((i) => paneWin({
      pid: `d${i}`, index: i, target: `managed:${i}`, name: `done-${i}`, pane_id: `%${i}`,
      state: "done", completed_at: now - 120 * i,
    }));
    const html = render(<Rail />);
    expect(html.split('class="next-card').length - 1).toBe(3);
    expect(html).toContain('<span class="next-more-n">+2</span>');
    expect(html).toContain('<button class="blip blip-done" aria-label="done-1: done 2m ago"');
    // A done card can be marked seen without opening its pane.
    expect(html).toContain('<button class="next-x" title="mark seen without opening it" aria-label="mark done-1 seen">');
    // Every done card at once, folded ones included.
    expect(html).toContain('<button class="next-all-seen" title="mark all 5 finished cards seen without opening them">mark all seen</button>');
  });

  it("explains the NextCard age chip on hover and in aria-label for asks and done cards (THI-427)", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    windows.value = [
      paneWin({
        pid: "a1", index: 0, target: "managed:0", name: "asking", pane_id: "%1",
        state: "needs-input", waiting_for: "permission prompt", needs_since: now - 180,
      }),
      paneWin({
        pid: "d1", index: 1, target: "managed:1", name: "finished", pane_id: "%2",
        state: "done", completed_at: now - 300,
      }),
    ];
    const html = render(<Rail />);
    const cards = html.split('<div class="next-card ').slice(1).map((c) => c.split('<div class="next-words"')[0]);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain('<span class="rail-age wait-fresh" title="how long it has waited for you">3m</span>');
    expect(cards[0]).toContain('aria-label="asking, needs approval: Waiting for your approval., waiting 3m"');
    expect(cards[1]).toContain('<span class="rail-age" title="since its last turn finished">5m</span>');
    expect(cards[1]).toContain('aria-label="finished, done: Finished., finished 5m ago"');
  });

  it("offers mark all seen only with two or more done cards: one card's × already does it", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    windows.value = [paneWin({ pid: "d1", index: 0, target: "managed:0", name: "done-1", pane_id: "%1", state: "done", completed_at: now - 60 })];
    expect(render(<Rail />)).not.toContain("next-all-seen");
  });

  it("highlights the active keyboard attention card and expands folded cards when cursor lands past NEXT_SHOWN", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    windows.value = [1, 2, 3, 4, 5].map((i) => paneWin({
      pid: `d${i}`, index: i, target: `managed:${i}`, name: `done-${i}`, pane_id: `%${i}`,
      state: "done", completed_at: now - 120 * i,
    }));

    // Highlight first visible card.
    attnCursorKey.value = "done:pid:d1";
    const firstHtml = render(<Rail />);
    expect(firstHtml).toContain('class="next-card pane-blip-done is-attn-active" data-attn-key="done:pid:d1"');
    expect(firstHtml.split('class="next-card').length - 1).toBe(3);

    // Highlight 5th card (folded past NEXT_SHOWN = 3): NextQueue expands automatically.
    attnCursorKey.value = "done:pid:d5";
    const expandedHtml = render(<Rail />);
    expect(expandedHtml.split('class="next-card').length - 1).toBe(5);
    expect(expandedHtml).toContain('class="next-card pane-blip-done is-attn-active" data-attn-key="done:pid:d5"');
    expect(expandedHtml).toContain("show fewer");
  });

  it("reflects shared permActionStatus (Allowing… / disabled) on a Next permission card", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [paneWin({
      pid: "p1", index: 0, target: "managed:0", name: "perm", pane_id: "%1",
      state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
      pending_permission: { request_id: "r-sync", tool: "Bash", summary: "npm test" },
    })];
    permActionStatus.value = { "r-sync": "allow" };
    const html = render(<Rail />);
    expect(html).toContain(">Allowing…</button>");
    expect(html).toContain('data-action="allow" disabled');
    expect(html).toContain('data-action="deny" disabled');
  });
});

describe("<Rail> compact row", () => {
  const one = (over) => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [{
      pid: "p1", session: "managed", index: 0, target: "managed:0", name: "worker",
      agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
      repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
      worktree_affiliation: aff("at-pin"), pane_id: "%1", focused_at: 0, acted_at: 0, ...over,
    }];
    return render(<Rail />);
  };

  it("shows ↻ when memory tripped it, not age", () => {
    expect(one({ mem: { tier: "warn", trigger: "age", gb: 0.5, age_s: 3 * 86400 } })).not.toContain("rail-mem");
    expect(one({ mem: { tier: "bad", trigger: "mem", gb: 4.2, age_s: 86400 } }))
      .toContain('<span class="rail-mem mem-bad"');
  });

  it("shows context only once it's in a warning band", () => {
    expect(one({ context_pct: 20 })).not.toContain("pane-mini-ctx");
    expect(one({ context_pct: 65 })).toContain('<span class="pane-mini-ctx ctx-warn"');
  });

  it("ages a waiting pane from its needs-input stamp, a working one as now, an idle one from its last turn", () => {
    const now = Math.floor(Date.now() / 1000);
    // Collapse Next so the waiting pane renders as a tree PaneRow.
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    expect(one({ state: "needs-input", waiting_for: "permission prompt", needs_since: now - 900 }))
      .toContain('<span class="rail-age wait-stale" title="how long it has waited for you">15m</span>');
    prefsSignal.value = { ...prefsSignal.value, ui: {} };
    expect(one({ state: "working" })).toContain('<span class="rail-age" title="working now">now</span>');
    expect(one({ completed_at: now - 7200 }))
      .toContain('<span class="rail-age" title="since its last turn finished">2h</span>');
    expect(one({ agent: null, state: "shell" })).not.toContain("rail-age");
  });
});

describe("delegation lineage placement", () => {
  const paneWin = (over = {}) => ({
    session: "managed", agent: "claude", state: "idle",
    track_id: "/dev/myproj", track_name: "myproj", repo_key: "/dev/myproj",
    repo_label: "myproj", branch: "master", cwd: "/dev/myproj",
    worktree_affiliation: aff("at-pin"), ...over,
  });

  it("the rail card carries no lineage chip — it lives in the detail header", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [
      paneWin({ pid: "lead1", index: 0, target: "managed:0", name: "world-model-driver", pane_id: "%1" }),
      paneWin({ pid: "work1", index: 1, target: "managed:1", name: "porter", pane_id: "%2",
                spawned_by: "lead1", spawner_name: "world-model-driver" }),
    ];
    const html = render(<Rail />);
    expect(html).not.toContain("lineage");
  });

  it("names the spawner in the delegated pane's header, above the status line", () => {
    windows.value = [
      paneWin({ pid: "lead1", index: 0, target: "managed:0", name: "world-model-driver", pane_id: "%1" }),
    ];
    const w = paneWin({ pid: "work1", index: 1, target: "managed:1", name: "porter", pane_id: "%2",
                        spawned_by: "lead1", spawner_name: "world-model-driver",
                        status_line: "porting the mover" });
    const html = render(<PaneHeader w={w} />);
    expect(html).toContain("header-lineage");
    expect(html).toContain("↳ launched by world-model-driver");
    expect(html).not.toContain("lineage-gone");   // live lead stays clickable
    expect(html).toContain('<button type="button" class="header-lineage"');
    // lineage precedes the status summary in flow (both are full-width lines)
    expect(html.indexOf("header-lineage")).toBeLessThan(html.indexOf("header-status"));
  });

  it("gives the whole status in the header's tooltip, because the lean layout cuts it", () => {
    const w = paneWin({ pid: "p1", index: 0, target: "managed:0", name: "porter", pane_id: "%1",
                        status_line: "porting the mover", status_at: Math.floor(Date.now() / 1000) - 120 });
    expect(render(<PaneHeader w={w} />)).toMatch(/title="porting the mover \(as of .+ ago\)"/);
  });

  it("still names a spawner that has exited, marked inert", () => {
    // Leads exit: the only real lineage on the dev box was a 3-link chain
    // whose MIDDLE pane was already dead. Hiding it then erases exactly
    // the long chain this feature exists to show.
    windows.value = [];
    const w = paneWin({ pid: "work1", index: 1, target: "managed:1", name: "porter", pane_id: "%2",
                        spawned_by: "gone", spawner_name: "model-migration" });
    const html = render(<PaneHeader w={w} />);
    expect(html).toContain("↳ launched by model-migration");
    expect(html).toContain("lineage-gone");
  });

  it("shows no lineage line on a hand-created pane's header", () => {
    windows.value = [];
    const w = paneWin({ pid: "solo1", index: 0, target: "managed:0", name: "claude", pane_id: "%1" });
    expect(render(<PaneHeader w={w} />)).not.toContain("lineage");
  });

  it("names the repo, with the folder and the session in its tooltip", () => {
    windows.value = [];
    const w = paneWin({ pid: "p1", index: 0, target: "managed:0", pane_id: "%1", cwd: "/dev/myproj/.worktrees/fix" });
    const html = render(<PaneHeader w={w} />);
    expect(html).toContain('<button type="button" class="header-cwd-reveal"');
    expect(html).toContain(">myproj</button>");
    expect(html).toContain("Reveal /dev/myproj/.worktrees/fix in Finder");
    expect(html).toContain("tmux session: managed");
    expect(html).not.toContain("<b>");
  });

  it("names the folder when the pane is not in a repo", () => {
    const w = paneWin({ pid: "p1", index: 0, target: "managed:0", pane_id: "%1",
                        repo_key: null, repo_label: "", branch: null, cwd: "/Users/me/Downloads" });
    expect(render(<PaneHeader w={w} />)).toContain(">Downloads</button>");
  });

  it("shows ↻ only when memory tripped it", () => {
    const pane = (mem) => paneWin({ pid: "p1", index: 0, target: "managed:0", pane_id: "%1", mem });
    expect(render(<PaneHeader w={pane({ tier: "warn", trigger: "age", gb: 0.5, age_s: 3 * 86400 })} />))
      .not.toContain("header-mem");
    expect(render(<PaneHeader w={pane({ tier: "bad", trigger: "mem", gb: 4.2, age_s: 3600 })} />))
      .toContain("↻ 4.2G");
  });

  it("labels an unobservable pane in the detail header, not an idle one", () => {
    const base = { pid: "p1", index: 0, target: "managed:0", pane_id: "%1" };
    expect(render(<PaneHeader w={paneWin({ ...base, state: "idle" })} />)).not.toContain("header-state-unknown");

    const unknownHtml = render(<PaneHeader w={paneWin({ ...base, agent: "codex", state: "unknown" })} />);
    expect(unknownHtml).toContain('class="header-state-unknown"');
    expect(unknownHtml).toContain("state unknown");
    expect(unknownHtml).toContain("dashboard can't observe this agent right now");

    const errHtml = render(<PaneHeader w={paneWin({ ...base, agent: null, state: "error", error: "capture failed" })} />);
    expect(errHtml).toContain('class="header-state-unknown"');
    expect(errHtml).toContain("dashboard can't observe this pane (capture failed)");
  });

  it("spells out the context window denominator and hover tooltip in the detail header (THI-427)", () => {
    const base = { pid: "p1", index: 0, target: "managed:0", pane_id: "%1" };

    const with200k = render(<PaneHeader w={paneWin({ ...base, context_pct: 42, ctx_window: 200000 })} />);
    expect(with200k).toContain('<span class="header-ctx" title="42% of 200k context window used">42% of 200k</span>');

    const with1M = render(<PaneHeader w={paneWin({
      ...base, context_pct: 66, ctx_window: 1000000,
      ctx_hint: "carrying 664k of a 1M context; clearing pays back in ~2 calls",
    })} />);
    expect(with1M).toContain(
      '<span class="header-ctx" title="carrying 664k of a 1M context; clearing pays back in ~2 calls">66% of 1M</span>',
    );

    const noWindow = render(<PaneHeader w={paneWin({ ...base, context_pct: 42 })} />);
    expect(noWindow).toContain('<span class="header-ctx" title="42% of context window used">42%</span>');
  });

  it("spells out the context window denominator in PaneRecoveryBar when known (THI-427)", () => {
    const base = { pid: "p1", index: 0, target: "managed:0", pane_id: "%1", agent: "claude", state: "idle", context_pct: 90 };

    const with200k = render(<PaneRecoveryBar w={paneWin({ ...base, ctx_window: 200000 })} />);
    expect(with200k).toContain("Context at 90% of 200k");

    const withoutWindow = render(<PaneRecoveryBar w={paneWin({ ...base, ctx_window: null })} />);
    expect(withoutWindow).toContain("Context at 90%</strong>");
    expect(withoutWindow).not.toContain("90% of ");
  });
});

describe("<Rail> unobservable (unknown) panes", () => {
  it("labels an agent whose state cannot be observed as state unknown, not idle", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [{
      pid: "u1", session: "managed", index: 0, target: "managed:0", name: "codex-box",
      agent: "codex", state: "unknown", completed_at: 900, track_id: "t1", track_name: "fdy",
      repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
      worktree_affiliation: aff("at-pin"), pane_id: "%9", focused_at: 0, acted_at: 0,
    }];
    const html = render(<Rail />);
    expect(html).toContain("pane-row pane-blip-unknown");
    expect(html).not.toContain("pane-row pane-blip-idle");
    expect(html).toContain('<button class="blip blip-unknown" aria-label="codex-box: state unknown"');
    expect(html).toContain('<span class="rail-why why-unknown">state unknown</span>');
    expect(html).toContain("dashboard can't observe this agent right now");
    expect(html).not.toContain("rail-age");
    expect(html).toContain('<span class="blip blip-unknown"></span>unknown</span>');
  });
});

describe("<Rail> Linear chip", () => {
  it("shows the ticket the branch names when none is linked (THI-441)", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [{
      pid: "p1", session: "managed", index: 0, target: "managed:0", name: "worker",
      agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
      repo_key: "/dev/fdy", repo_label: "fdy", branch: "tdody/fdy-8562-restack",
      cwd: "/dev/fdy", worktree_affiliation: aff("at-pin"), pane_id: "%1",
      pr: 8818, linked_linear: null, linear_ticket: "FDY-8562", linear_ticket_source: "branch",
    }];
    const html = render(<Rail />);
    expect(html).toContain("#8818");
    expect(html).toContain(">FDY-8562</a>");
    expect(html).toContain("Linear FDY-8562 (from the branch name)");
  });
});

describe("<Rail> context chip", () => {
  it("paints the context chip from tokens when the status line did not parse", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [{
      pid: "p1", session: "managed", index: 0, target: "managed:0", name: "worker",
      agent: "claude", state: "idle", track_id: "t1", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"), pane_id: "%1",
      context_pct: null, ctx_tokens: 600000, ctx_class: "hot", ctx_hint: "clearing pays for itself",
    }];
    const html = render(<Rail />);
    expect(html).toContain("600k");
    expect(html).toContain("ctx-hot");
    expect(html).toContain("clearing pays for itself");
  });

  it("shows the window denominator and tooltip on compact and expanded rail context chips (THI-427)", () => {
    projects.value = [];
    tracks.value = [];
    windows.value = [{
      pid: "p1", session: "managed", index: 0, target: "managed:0", name: "worker",
      agent: "claude", state: "idle", track_id: "t1", track_name: "myproj",
      repo_key: "/dev/myproj", repo_label: "myproj", branch: "master",
      cwd: "/dev/myproj", worktree_affiliation: aff("at-pin"), pane_id: "%1",
      context_pct: 65, ctx_window: 200000,
    }];
    const compact = render(<Rail />);
    expect(compact).toContain('<span class="pane-mini-ctx ctx-warn" title="65% of 200k context window used">65%/200k</span>');

    railSelection.value = "pane:p1";
    const expanded = render(<Rail />);
    railSelection.value = null;
    expect(expanded).toContain('<span class="pane-pill pane-pill-ctx ctx-warn" title="65% of 200k context window used">65%/200k</span>');
  });
});

import { ctxClass, ctxTitle, ctxWindowLabel } from "../ctxBand.js";
import { ctxChipText } from "../RailRows.jsx";

describe("ctxClass", () => {
  it("uses the server band when present", () => {
    expect(ctxClass({ ctx_class: "hot" })).toBe(" ctx-hot");
    expect(ctxClass({ ctx_class: "warn" })).toBe(" ctx-warn");
  });

  it("falls through to the percent band when cost pressure has nothing to say", () => {
    // "none" means cost pressure is silent, not that the pane should paint
    // plain — the auto-compact warning still applies at 95%.
    expect(ctxClass({ ctx_class: "none", context_pct: 95 })).toBe(" ctx-hot");
  });

  it("lets cost pressure win when it has something to say", () => {
    expect(ctxClass({ ctx_class: "warn", context_pct: 95 })).toBe(" ctx-warn");
  });

  it("falls back to the percent bands when the server said nothing", () => {
    expect(ctxClass({ context_pct: 95 })).toBe(" ctx-hot");
    expect(ctxClass({ context_pct: 65 })).toBe(" ctx-warn");
    expect(ctxClass({ context_pct: 10 })).toBe("");
    expect(ctxClass({})).toBe("");
  });
});

describe("ctxChipText", () => {
  it("prefers the percentage when the status line parsed", () => {
    expect(ctxChipText({ context_pct: 72, ctx_tokens: 600000 })).toBe("72%");
  });

  it("appends the context window denominator when ctx_window is provided", () => {
    expect(ctxChipText({ context_pct: 42, ctx_window: 200000 })).toBe("42%/200k");
    expect(ctxChipText({ context_pct: 42, ctx_window: 1000000 })).toBe("42%/1M");
    expect(ctxChipText({ context_pct: 42, model: "Opus 4.8 (1M context)", ctx_window: 1000000 })).toBe("42%/1M");
    expect(ctxChipText({ context_pct: null, ctx_tokens: 664000, ctx_window: 1000000 })).toBe("664k/1M");
  });

  it("falls back to tokens when the status line did not parse", () => {
    expect(ctxChipText({ context_pct: null, ctx_tokens: 600000 })).toBe("600k ctx");
  });

  it("returns null when there is nothing to show", () => {
    expect(ctxChipText({})).toBe(null);
  });
});

describe("ctxWindowLabel and ctxTitle", () => {
  it("formats ctx_window directly and ignores unparsed model strings", () => {
    expect(ctxWindowLabel({ ctx_window: 200000 })).toBe("200k");
    expect(ctxWindowLabel({ ctx_window: 1000000 })).toBe("1M");
    expect(ctxWindowLabel({ ctx_window: 2000000 })).toBe("2M");
    expect(ctxWindowLabel({ ctx_window: 1500000 })).toBe("1500k");
    expect(ctxWindowLabel({ ctx_window: 0 })).toBe(null);
    expect(ctxWindowLabel({ ctx_window: -100 })).toBe(null);
    expect(ctxWindowLabel({ model: "Opus 4.7 (1M context)" })).toBe(null);
    expect(ctxWindowLabel({ model: "Sonnet 4.6" })).toBe(null);
  });

  it("prefers ctx_hint and falls back to a human sentence with the denominator", () => {
    expect(ctxTitle({ context_pct: 42, ctx_window: 200000, ctx_hint: "custom hint" })).toBe("custom hint");
    expect(ctxTitle({ context_pct: 42, ctx_window: 200000 })).toBe("42% of 200k context window used");
    expect(ctxTitle({ context_pct: 42 })).toBe("42% of context window used");
    expect(ctxTitle({})).toBe("context window used");
  });
});

describe("<Rail> tab colours", () => {
  const paneWin = (over) => ({
    session: "managed", agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
    repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
    worktree_affiliation: aff("at-pin"), focused_at: 0, acted_at: 0, ...over,
  });
  const twoPanes = (over = {}) => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "worker", pane_id: "%1", ...over }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "other", pane_id: "%2" }),
    ];
  };
  const withPrefs = (windowPrefs, ui = {}) => { prefsSignal.value = { ...prefsSignal.value, windows: windowPrefs, ui }; };
  const tinted = (html, cls) => html.match(new RegExp(`class="${cls}[^"]* tab-colour tab-colour-(\\w+)`, "g")) || [];
  afterEach(() => {
    closePaneMenu({ refocus: false });
    vi.unstubAllGlobals();
    withPrefs({});
    railSelection.value = null;
  });

  it("tints a coloured pane's card and leaves the others plain", () => {
    twoPanes();
    withPrefs({ p1: { colour: "sky" } });
    const html = render(<Rail />);
    expect(tinted(html, "rail-row child-row pane-row")).toHaveLength(1);
  });

  it("offers pin, more and kill on a card's hover, and the rest only in the pane menu", () => {
    twoPanes();
    const html = render(<Rail />);
    const buttons = [...html.matchAll(/<div class="pane-actions">(.*?)<\/div>/g)]
      .map((m) => [...m[1].matchAll(/<button class="([\w-]+)/g)].map((b) => b[1]));
    expect(buttons).toEqual([["rail-pin", "rail-more", "rail-close"], ["rail-pin", "rail-more", "rail-close"]]);
    expect(html).not.toContain("tab-colour-swatch");
    expect(html).toContain('aria-haspopup="menu" aria-expanded="false"');
  });

  it("names the colour on the selected card, by the name the user gave it", () => {
    twoPanes();
    railSelection.value = "pane:p1";
    withPrefs({ p1: { colour: "iris" } }, { tab_colour_names: { iris: "ci" } });
    let html = render(<Rail />);
    expect(html).toContain('<span class="pane-pill pane-pill-colour" title="this pane\'s color">ci</span>');
    withPrefs({ p1: { colour: "iris" } });
    html = render(<Rail />);
    expect(html).toContain('title="this pane\'s color">Iris</span>');
  });

  it("names no colour on a plain selected card", () => {
    twoPanes();
    railSelection.value = "pane:p1";
    expect(render(<Rail />)).not.toContain("pane-pill-colour");
  });

  it("tints the pane's Next card and its PINNED row, never its blip", () => {
    twoPanes({ state: "needs-input", waiting_for: "question", needs_since: 1 });
    withPrefs({ p1: { colour: "rose" }, p2: { colour: "sky" } }, { pinned_pids: ["p2"] });
    const html = render(<Rail />);
    expect(tinted(html, "next-card pane-blip-asks")).toHaveLength(1);
    expect(tinted(html, "rail-row attn-row attn-pinned")).toHaveLength(1);
    expect(html).not.toMatch(/class="blip[^"]*tab-colour/);
  });

  it("opens the pane menu on the pane's colour, naming it with its count", () => {
    twoPanes();
    withPrefs({ p1: { colour: "iris" }, p2: { colour: "iris" } }, { tab_colour_names: { iris: "ci" } });
    vi.stubGlobal("document", { activeElement: null });
    openPaneMenu(windows.value[0], { left: 10, right: 10, top: 10, bottom: 10 }, {});
    const html = render(<><Rail /><PaneMenu /></>);
    expect(html).toContain("Actions for <b>worker</b>");
    expect(html).toMatch(/aria-checked="true" aria-label="ci"[^>]*class="pane-menu-swatch active"/);
    expect(html).toContain("<b>ci</b><span>Iris</span><span>· 2 panes</span>");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("rail-row child-row pane-row pane-blip-idle tab-colour tab-colour-iris is-menu-open");
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(7);   // six colours + No colour
    expect(html).toMatch(/role="menuitemcheckbox" aria-checked="false"><span class="pane-menu-label">Freeze name/);
  });
});

// A pick closes the lean rail, so a click on a pane's name waits out the
// double-click that renames it.
describe("paneRowClick", () => {
  const onName = (detail = 1) => ({ detail, target: { closest: (sel) => (sel === ".rail-label" ? {} : null) } });
  const offName = { detail: 1, target: { closest: () => null } };
  // LEAN is read once, from the URL, when panels.js loads.
  const lean = async () => {
    vi.stubGlobal("location", { search: "?layout=lean" });
    vi.resetModules();
    const { paneRowClick: click } = await import("../RailRows.jsx");
    const { DBLCLICK_MS, doubleClickWait: newWait } = await import("../../doubleClick.js");
    return { click, DBLCLICK_MS, wait: newWait() };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("in lean, picks one double-click after a click on the name", async () => {
    vi.useFakeTimers();
    const { click, DBLCLICK_MS, wait } = await lean();
    const pick = vi.fn();
    click(onName(), pick, wait);
    vi.advanceTimersByTime(DBLCLICK_MS - 1);
    expect(pick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("in lean, never picks on a double-click on the name", async () => {
    vi.useFakeTimers();
    const { click, DBLCLICK_MS, wait } = await lean();
    const pick = vi.fn();
    click(onName(1), pick, wait);
    click(onName(2), pick, wait);
    wait.cancel(); // the row's onDblClickCapture
    vi.advanceTimersByTime(DBLCLICK_MS);
    expect(pick).not.toHaveBeenCalled();
  });

  it("in lean, picks at once off the name", async () => {
    const { click, wait } = await lean();
    const pick = vi.fn();
    click(offName, pick, wait);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("in the classic layout, picks at once on the name", () => {
    const pick = vi.fn();
    paneRowClick(onName(), pick, doubleClickWait());
    expect(pick).toHaveBeenCalledTimes(1);
  });
});

describe("<Rail> shows each session once (THI-423)", () => {
  const paneWin = (over = {}) => ({
    session: "managed", agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
    repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
    worktree_affiliation: aff("at-pin"), focused_at: 0, acted_at: 0, ...over,
  });
  const countMatches = (html, re) => (html.match(re) || []).length;

  it("hides a Next pane from both PINNED and TRACKS while keeping its sonar blip", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "asking", pane_id: "%1",
        state: "needs-input", waiting_for: "permission prompt", needs_since: 1 }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "pinned-idle", pane_id: "%2" }),
      paneWin({ pid: "p3", index: 2, target: "managed:2", name: "regular", pane_id: "%3" }),
    ];
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1", "p2"] } };

    const html = render(<Rail />);

    // Next has p1 only; PINNED has p2 only; TRACKS has p3 only.
    expect(countMatches(html, /class="next-card /g)).toBe(1);
    expect(countMatches(html, /class="rail-row attn-row attn-pinned/g)).toBe(1);
    expect(countMatches(html, /class="rail-row child-row pane-row /g)).toBe(1);
    // SonarStrip still shows every pane as an overview blip.
    expect(countMatches(html, /<button class="blip blip-/g)).toBe(3);
    expect(html).toContain(">asking</button>");
    expect(html).toContain('<span class="attn-label">pinned-idle</span>');
    expect(html).toContain('<span class="rail-label">regular</span>');
  });

  it("returns hoisted panes to PINNED or TRACKS when Next or PINNED is collapsed", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "asking-pinned", pane_id: "%1",
        state: "needs-input", waiting_for: "permission prompt", needs_since: 1 }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "asking-plain", pane_id: "%2",
        state: "needs-input", waiting_for: "permission prompt", needs_since: 2 }),
    ];
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1"], rail_collapsed: { "sec:next": true } } };

    // Next collapsed -> p1 drops into PINNED, p2 drops into TRACKS. Still one row each.
    const nextCollapsedHtml = render(<Rail />);
    expect(countMatches(nextCollapsedHtml, /class="next-card /g)).toBe(0);
    expect(countMatches(nextCollapsedHtml, /class="rail-row attn-row attn-pinned/g)).toBe(1);
    expect(countMatches(nextCollapsedHtml, /class="rail-row child-row pane-row /g)).toBe(1);

    // Both Next and PINNED collapsed -> both drop into TRACKS.
    prefsSignal.value = {
      ...prefsSignal.value,
      ui: { pinned_pids: ["p1"], rail_collapsed: { "sec:next": true, "sec:pinned": true } },
    };
    const bothCollapsedHtml = render(<Rail />);
    expect(countMatches(bothCollapsedHtml, /class="next-card /g)).toBe(0);
    expect(countMatches(bothCollapsedHtml, /class="rail-row attn-row attn-pinned/g)).toBe(0);
    expect(countMatches(bothCollapsedHtml, /class="rail-row child-row pane-row /g)).toBe(2);
  });

  it("marks a selected pane on its Next card button or PINNED row, and offers a keyboard-focusable ⋯ menu trigger on both", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "broken", pane_id: "%1", api_error: true }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "pinned", pane_id: "%2" }),
    ];
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p2"] } };

    railSelection.value = "pane:p1";
    const nextSelHtml = render(<Rail />);
    expect(nextSelHtml).toContain('class="next-card pane-blip-broken selected"');
    expect(nextSelHtml).not.toContain('class="next-card pane-blip-broken selected" aria-current="true"');
    expect(nextSelHtml).toContain('<button class="next-name" aria-current="true"');
    expect(nextSelHtml).toContain('class="rail-more" aria-label="More actions for broken"');
    expect(nextSelHtml).toContain('class="rail-more" tabindex="-1" aria-label="More actions for pinned"');

    railSelection.value = "pane:p2";
    const pinSelHtml = render(<Rail />);
    expect(pinSelHtml).toMatch(/class="rail-row attn-row attn-pinned selected"[^>]*aria-selected="true" aria-current="true" tabindex="0"/);
    expect(pinSelHtml).toContain('class="rail-more" aria-label="More actions for pinned"');
  });

  it("keeps a hoisted track's header without an empty drop-zone card, while keeping empty goal tracks and review rows", () => {
    projects.value = [];
    tracks.value = [{ id: "tk_empty", name: "Empty goal", repo: "/dev/fdy" }];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "hoisted", pane_id: "%1",
        track_id: "/dev/solo", track_name: "solo", repo_key: "/dev/solo", repo_label: "solo", api_error: true }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "reviewed", pane_id: "%2",
        track_id: "/dev/rev", track_name: "rev", repo_key: "/dev/rev", repo_label: "rev",
        branch: "feat/x", api_error: true }),
    ];
    reviews.value = [{ repo: "rev", branch: "feat/x", slug: "feat--x", walkthrough: { stops: 2 } }];

    const html = render(<Rail />);
    // /dev/solo keeps its TrackRow (+/rename/drop) but renders no empty track card.
    expect(html).toContain('aria-label="new pane in solo"');
    // Empty goal track still renders with its + and drop-zone card.
    expect(html).toContain('aria-label="new pane in Empty goal"');
    // /dev/rev still renders its review row even though its pane is hoisted to Next.
    expect(html).toContain('aria-label="new pane in rev"');
    expect(html).toContain("review · 2 stops");
    // Only 2 rail-track-card boxes: Empty goal + rev (NOT solo).
    expect(countMatches(html, /rail-track-card/g)).toBe(2);
    expect(countMatches(html, /class="rail-row child-row pane-row /g)).toBe(0);
  });

  it("hides folded +N Next panes from TRACKS too so none are duplicated", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    windows.value = [1, 2, 3, 4, 5].map((i) => paneWin({
      pid: `d${i}`, index: i, target: `managed:${i}`, name: `done-${i}`, pane_id: `%${i}`,
      state: "done", completed_at: now - 120 * i,
    }));

    const html = render(<Rail />);
    expect(countMatches(html, /class="next-card /g)).toBe(3);
    expect(html).toContain('<span class="next-more-n">+2</span>');
    expect(countMatches(html, /class="rail-row child-row pane-row /g)).toBe(0);
    expect(countMatches(html, /rail-track-card/g)).toBe(0);
    // TRACKS header and the track's header row stay reachable for +.
    expect(html).toContain(">TRACKS<");
    expect(html).toContain('aria-label="new pane in fdy"');
  });

  it("flattens a derived branch cluster when hoisting leaves only one pane on that branch", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "a", index: 0, target: "managed:0", name: "a", branch: "td/shared", pane_id: "%1" }),
      paneWin({ pid: "b", index: 1, target: "managed:1", name: "b", branch: "td/other", pane_id: "%2" }),
      paneWin({ pid: "c", index: 2, target: "managed:2", name: "c", branch: "td/shared", pane_id: "%3", api_error: true }),
    ];

    const html = render(<Rail />);
    expect(countMatches(html, /class="next-card /g)).toBe(1);
    expect(countMatches(html, /class="rail-row child-row pane-row /g)).toBe(2);
    expect(html).not.toContain("wt-row");
  });

  it("keeps a collapsed branch cluster's review row hidden and renders it once inside the subgroup when expanded", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "a", index: 0, target: "managed:0", name: "a", branch: "feat/x", pane_id: "%1" }),
      paneWin({ pid: "b", index: 1, target: "managed:1", name: "b", branch: "feat/x", pane_id: "%2" }),
      paneWin({ pid: "c", index: 2, target: "managed:2", name: "c", branch: "master", pane_id: "%3" }),
    ];
    reviews.value = [{ repo: "fdy", branch: "feat/x", slug: "feat--x", walkthrough: { stops: 3 } }];

    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "wt:t1::feat/x": true } } };
    const collapsedHtml = render(<Rail />);
    expect(collapsedHtml).toContain("wt-row");
    expect(collapsedHtml).not.toContain("review · 3 stops");

    prefsSignal.value = { ...prefsSignal.value, ui: {} };
    const expandedHtml = render(<Rail />);
    expect(countMatches(expandedHtml, /review · 3 stops/g)).toBe(1);
    expect(expandedHtml.indexOf('class="rail-subgroup"')).toBeLessThan(expandedHtml.indexOf("review · 3 stops"));
  });

  it("returns an acked Next pane once to PINNED (if pinned) or TRACKS with selection intact (if opened)", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    const now = Math.floor(Date.now() / 1000);
    const pinnedDone = paneWin({ pid: "p1", index: 0, target: "managed:0", name: "pinned-done", pane_id: "%1",
      state: "done", completed_at: now - 60 });
    const plainDone = paneWin({ pid: "p2", index: 1, target: "managed:1", name: "plain-done", pane_id: "%2",
      state: "done", completed_at: now - 30 });
    windows.value = [pinnedDone, plainDone];
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1"] } };

    // Both start once in Next.
    const before = render(<Rail />);
    expect(countMatches(before, /class="next-card /g)).toBe(2);
    expect(countMatches(before, /class="rail-row attn-row attn-pinned/g)).toBe(0);
    expect(countMatches(before, /class="rail-row child-row pane-row /g)).toBe(0);

    // Ack pinnedDone via markReadySeen -> moves once to PINNED (still 0 pane-rows).
    markReadySeen(pinnedDone);
    const afterPinAck = render(<Rail />);
    expect(countMatches(afterPinAck, /class="next-card /g)).toBe(1);
    expect(countMatches(afterPinAck, /class="rail-row attn-row attn-pinned/g)).toBe(1);
    expect(countMatches(afterPinAck, /class="rail-row child-row pane-row /g)).toBe(0);

    // Open plainDone via openNextEntry -> acks + selects it, moving once to TRACKS as selected.
    const entry = nextEntries.value.find((e) => e.w?.pid === "p2");
    openNextEntry(entry);
    const afterOpen = render(<Rail />);
    expect(countMatches(afterOpen, /class="next-card /g)).toBe(0);
    expect(countMatches(afterOpen, /class="rail-row attn-row attn-pinned/g)).toBe(1);
    expect(countMatches(afterOpen, /class="rail-row child-row pane-row /g)).toBe(1);
    expect(afterOpen).toContain('class="rail-row child-row pane-row pane-blip-done pane-expanded selected"');
    expect(afterOpen).toContain('aria-current="true"');
  });

  it("dims a track row when its only filter-matching pane is hoisted to PINNED and undims when PINNED is collapsed", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [
      paneWin({ pid: "p1", index: 0, target: "managed:0", name: "busy", pane_id: "%1", state: "working" }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "quiet", pane_id: "%2", state: "idle" }),
    ];
    currentFilter.value = "working";
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1"] } };

    // Only p2 (idle) remains under TRACKS, so the track row dims under the "working" filter.
    expect(render(<Rail />)).toContain('class="rail-row repo-row rail-dim"');

    // Collapsing PINNED returns p1 (working) to TRACKS, so the track row undims.
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1"], rail_collapsed: { "sec:pinned": true } } };
    const collapsedHtml = render(<Rail />);
    expect(collapsedHtml).toContain('class="rail-row repo-row"');
    expect(collapsedHtml).not.toContain('class="rail-row repo-row rail-dim"');
  });
});

describe("<Rail> tree semantics, roving tabindex, and state labels (THI-458)", () => {
  const paneWin = (over = {}) => ({
    session: "managed", agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
    repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
    worktree_affiliation: aff("at-pin"), focused_at: 0, acted_at: 0, ...over,
  });

  afterEach(() => {
    railSelection.value = null;
    reviews.value = [];
    tracks.value = [];
  });

  it("places role=tree on .rail-tree (outside SonarStrip and NextQueue) and renders SectionHeader buttons at level 1", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    windows.value = [paneWin({ pid: "p1", index: 0, target: "managed:0", name: "worker", pane_id: "%1" })];
    prefsSignal.value = { ...prefsSignal.value, ui: { pinned_pids: ["p1"] } };

    const html = render(<Rail />);
    const treePos = html.indexOf('<div class="rail-tree" role="tree" aria-label="Tracks and panes">');
    expect(treePos).toBeGreaterThan(-1);
    expect(html.indexOf('<div class="sonar"')).toBeLessThan(treePos);
    expect(html.indexOf('<section class="next"')).toBeLessThan(treePos);
    expect(html).not.toMatch(/<div class="rail-scroll"[^>]*role="tree"/);

    expect(html).not.toMatch(/<div[^>]*class="rail-row section-header"/);
    const headers = [...html.matchAll(/<button type="button" class="rail-row section-header" role="treeitem"[^>]*>/g)];
    expect(headers).toHaveLength(3); // PINNED, TRACKS, ACTIVITY
    expect(headers[0][0]).toContain('aria-level="1"');
    expect(headers[0][0]).toContain('aria-expanded="true"');
    expect(headers[0][0]).toContain('data-row-key="sec:pinned"');
    expect(headers[0][0]).toContain('data-collapse-key="sec:pinned"');
    expect(headers[1][0]).toContain('aria-level="1"');
    expect(headers[1][0]).toContain('aria-expanded="true"');
    expect(headers[1][0]).toContain('data-row-key="sec:projects"');
    expect(headers[1][0]).toContain('data-collapse-key="sec:projects"');
    expect(headers[2][0]).toContain('aria-level="1"');
    expect(headers[2][0]).toContain('aria-expanded="false"');
    expect(headers[2][0]).toContain('data-row-key="sec:activity"');
    expect(headers[2][0]).toContain('data-collapse-key="sec:activity"');
  });

  it("enforces roving tabindex, aria-level depths 1-4, ReviewRow & goal-track inner-action tabIndex, and TrackRow/pinned labels", () => {
    projects.value = [];
    tracks.value = [{ id: "tk_goal", name: "Goal Track", repo: "/dev/fdy" }];
    alerts.value = [{ id: "a1", kind: "done", target: "managed:99", ts: 1000, session: "managed", name: "alpha" }];
    windows.value = [
      paneWin({
        pid: "p0", index: 0, target: "managed:0", name: "pinned-alpha", state: "working",
        track_id: "tk_goal", track_name: "Goal Track", track_kind: "goal",
        branch: "pin-br", pane_id: "%0",
      }),
      paneWin({
        pid: "p1", index: 1, target: "managed:1", name: "alpha", state: "working",
        track_id: "tk_goal", track_name: "Goal Track", track_kind: "goal",
        branch: "feat", pane_id: "%1",
        repo_slug: "org/fdy", pr: 42, linked_linear: "THI-458",
      }),
      paneWin({
        pid: "p2", index: 2, target: "managed:2", name: "beta", state: "idle",
        track_id: "tk_goal", track_name: "Goal Track", track_kind: "goal",
        branch: "feat", pane_id: "%2",
        repo_slug: "org/fdy", pr: 43, linked_linear: "THI-459",
      }),
      paneWin({
        pid: "p3", index: 3, target: "managed:3", name: "gamma", state: "idle",
        track_id: "tk_goal", track_name: "Goal Track", track_kind: "goal",
        branch: "other", pane_id: "%3",
      }),
    ];
    reviews.value = [
      { repo: "fdy", branch: "feat", slug: "feat", walkthrough: { stops: 3, stale_by: 0 }, unresolved: 1 },
      { repo: "fdy", branch: "other", slug: "other", walkthrough: { stops: 2, stale_by: 0 }, unresolved: 0 },
    ];
    prefsSignal.value = {
      ...prefsSignal.value,
      ui: { pinned_pids: ["p0"], rail_collapsed: { "sec:activity": false } },
    };

    const rowTags = (html) => [...html.matchAll(/<(?:div|button)[^>]*class="rail-row[^"]*"[^>]*>/g)].map((m) => m[0]);
    const rowByKey = (rows, key) => rows.find((t) => t.includes(`data-row-key="${key}"`));

    // Nothing selected: first visible row (sec:pinned) gets tabIndex=0.
    const defaultHtml = render(<Rail />);
    const defaultRows = rowTags(defaultHtml);
    expect(defaultRows.filter((t) => t.includes('tabindex="0"'))).toHaveLength(1);
    expect(defaultRows.filter((t) => t.includes('tabindex="-1"'))).toHaveLength(defaultRows.length - 1);
    expect(defaultRows.find((t) => t.includes('tabindex="0"'))).toContain('data-row-key="sec:pinned"');

    // Verify aria-level across all 4 depths, data-parent-key, data-collapse-key, and labels.
    const pinRow = rowByKey(defaultRows, "pin:p0");
    expect(pinRow).toContain('aria-level="2"');
    expect(pinRow).toContain('data-parent-key="sec:pinned"');
    expect(pinRow).toContain('aria-label="pinned-alpha, working, Goal Track"');

    const trackRow = rowByKey(defaultRows, "track:tk_goal");
    expect(trackRow).toContain('aria-level="2"');
    expect(trackRow).toContain('aria-label="Goal Track"');
    expect(trackRow).toContain('data-parent-key="sec:projects"');
    expect(trackRow).toContain('data-collapse-key="repo:tk_goal"');

    const branchRow = rowByKey(defaultRows, "wt:tk_goal::feat");
    expect(branchRow).toContain('aria-level="3"');
    expect(branchRow).toContain('data-parent-key="track:tk_goal"');
    expect(branchRow).toContain('data-collapse-key="wt:tk_goal::feat"');

    const flatReviewRow = rowByKey(defaultRows, "review:fdy/other");
    expect(flatReviewRow).toContain('aria-level="3"');
    expect(flatReviewRow).toContain('data-parent-key="track:tk_goal"');

    const clusteredReviewRow = rowByKey(defaultRows, "review:fdy/feat");
    expect(clusteredReviewRow).toContain('aria-level="4"');
    expect(clusteredReviewRow).toContain('data-parent-key="wt:tk_goal::feat"');

    const flatPaneRow = rowByKey(defaultRows, "pane:p3");
    expect(flatPaneRow).toContain('aria-level="3"');
    expect(flatPaneRow).toContain('data-parent-key="track:tk_goal"');

    const clusteredPaneRow = rowByKey(defaultRows, "pane:p2");
    expect(clusteredPaneRow).toContain('aria-level="4"');
    expect(clusteredPaneRow).toContain('data-parent-key="wt:tk_goal::feat"');

    const actRow = rowByKey(defaultRows, "act:a1");
    expect(actRow).toContain('aria-level="2"');
    expect(actRow).toContain('data-parent-key="sec:activity"');

    // Decorative chevrons & icons carry aria-hidden="true".
    expect(defaultHtml).toContain('<span class="rail-chev" aria-hidden="true">▾</span>');
    expect(defaultHtml).toContain('<span class="rail-icon icon-worktree" aria-hidden="true">⎇</span>');
    expect(defaultHtml).toContain('<span class="rail-icon icon-review" aria-hidden="true">◉</span>');
    expect(defaultHtml).toContain('<span class="attn-ico" aria-hidden="true">✓</span>');

    // Inactive goal track's + and ⋯ buttons carry tabindex="-1"; when active, they stay tabbable.
    expect(defaultHtml).toMatch(/<button type="button" class="rail-track-add" tabindex="-1"/);
    expect(defaultHtml).toMatch(/<button type="button" class="rail-track-menu-btn" tabindex="-1"/);

    railSelection.value = "track:tk_goal";
    const activeTrackHtml = render(<Rail />);
    expect(activeTrackHtml).toMatch(/<button type="button" class="rail-track-add" title="new pane in Goal Track"/);
    expect(activeTrackHtml).toMatch(/<button type="button" class="rail-track-menu-btn" aria-label="Actions for track Goal Track"/);

    // Selected visible pane: that PaneRow gets tabIndex=0, its inner links/actions stay
    // tabbable (no tabindex="-1"), while inactive PaneRows' links/actions have tabindex="-1".
    railSelection.value = "pane:p2";
    const selHtml = render(<Rail />);
    const selRows = rowTags(selHtml);
    expect(selRows.filter((t) => t.includes('tabindex="0"'))).toHaveLength(1);
    expect(selRows.find((t) => t.includes('tabindex="0"'))).toContain('data-row-key="pane:p2"');

    expect(selHtml).toMatch(/<button class="rail-pin" type="button" aria-label="Pin beta"/);
    expect(selHtml).toMatch(/<button class="rail-more" type="button" aria-label="More actions for beta"/);
    expect(selHtml).toMatch(/<button class="rail-close" type="button" aria-label="Close beta"/);
    expect(selHtml).toMatch(/<a class="pane-pill pane-pill-pr[^"]*" href="https:\/\/github\.com\/org\/fdy\/pull\/43"[^>]*title="PR #43"/);
    expect(selHtml).not.toMatch(/<a class="pane-pill pane-pill-pr[^"]*" href="https:\/\/github\.com\/org\/fdy\/pull\/43"[^>]*tabindex="-1"/);
    expect(selHtml).toMatch(/<a class="pane-pill pane-pill-linear"[^>]*>THI-459<\/a>/);
    expect(selHtml).not.toMatch(/<a class="pane-pill pane-pill-linear"[^>]*tabindex="-1"[^>]*>THI-459<\/a>/);

    expect(selHtml).toMatch(/<button class="rail-pin" type="button" tabindex="-1" aria-label="Pin alpha"/);
    expect(selHtml).toMatch(/<button class="rail-more" type="button" tabindex="-1" aria-label="More actions for alpha"/);
    expect(selHtml).toMatch(/<button class="rail-close" type="button" tabindex="-1" aria-label="Close alpha"/);
    expect(selHtml).toMatch(/<a class="pane-pill pane-pill-pr[^"]*" href="https:\/\/github\.com\/org\/fdy\/pull\/42"[^>]*tabindex="-1"/);
    expect(selHtml).toMatch(/<a class="pane-pill pane-pill-linear"[^>]*tabindex="-1"[^>]*>THI-458<\/a>/);

    // Selected ReviewRow gets tabindex="0".
    railSelection.value = "review:fdy/feat";
    const reviewSelRows = rowTags(render(<Rail />));
    expect(reviewSelRows.filter((t) => t.includes('tabindex="0"'))).toHaveLength(1);
    expect(reviewSelRows.find((t) => t.includes('tabindex="0"'))).toContain('data-row-key="review:fdy/feat"');

    // If the selected row's track collapses, tabIndex=0 falls back to the first visible row.
    prefsSignal.value = {
      ...prefsSignal.value,
      ui: { pinned_pids: ["p0"], rail_collapsed: { "repo:tk_goal": true } },
    };
    const collapsedRows = rowTags(render(<Rail />));
    expect(collapsedRows.filter((t) => t.includes('tabindex="0"'))).toHaveLength(1);
    expect(collapsedRows.find((t) => t.includes('tabindex="0"'))).toContain('data-row-key="sec:pinned"');
  });

  it("includes each PaneRow's state in its accessible name", () => {
    projects.value = [];
    tracks.value = [];
    alerts.value = [];
    // Collapse Next so asking/done/broken panes render as tree PaneRows.
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    windows.value = [
      paneWin({
        pid: "p1", index: 0, target: "managed:0", name: "persona-naming", pane_id: "%1",
        state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
        pending_permission: { request_id: "r1", tool: "Bash", summary: "pytest" },
      }),
      paneWin({ pid: "p2", index: 1, target: "managed:1", name: "runner", pane_id: "%2", state: "working" }),
      paneWin({ pid: "p3", index: 2, target: "managed:2", name: "finisher", pane_id: "%3", state: "done", completed_at: 100 }),
      paneWin({ pid: "p4", index: 3, target: "managed:3", name: "quiet", pane_id: "%4", state: "idle" }),
      paneWin({ pid: "p5", index: 4, target: "managed:4", name: "sh", agent: null, state: "shell", pane_id: "%5" }),
      paneWin({ pid: "p6", index: 5, target: "managed:5", name: "mystery", agent: "codex", state: "unknown", pane_id: "%6" }),
      paneWin({ pid: "p7", index: 6, target: "managed:6", name: "gcp", state: "idle", api_error: true, pane_id: "%7" }),
    ];

    const html = render(<Rail />);
    expect(html).toContain('aria-label="persona-naming, needs approval"');
    expect(html).toContain('aria-label="runner, working"');
    expect(html).toContain('aria-label="finisher, done"');
    expect(html).toContain('aria-label="quiet, idle"');
    expect(html).toContain('aria-label="sh, shell"');
    expect(html).toContain('aria-label="mystery, state unknown"');
    expect(html).toContain('aria-label="gcp, API error"');
  });
});

describe("<Rail> non-color state shapes on PaneRow", () => {
  const paneWin = (over = {}) => ({
    pid: "p1", session: "managed", index: 0, target: "managed:0", name: "worker",
    agent: "claude", state: "idle", track_id: "t1", track_name: "fdy",
    repo_key: "/dev/fdy", repo_label: "fdy", branch: "master", cwd: "/dev/fdy",
    worktree_affiliation: aff("at-pin"), pane_id: "%1", focused_at: 0, acted_at: 0, ...over,
  });

  const cases = [
    ["asks", { state: "needs-input", waiting_for: "permission prompt", needs_since: 1000,
      pending_permission: { request_id: "r1", tool: "Bash", summary: "ls" } }, "needs approval", false],
    ["working", { state: "working" }, "working", false],
    ["broken", { state: "idle", api_error: true }, "API error", true],
    ["done", { state: "done", completed_at: 9900 }, "done", true],
    ["done-old", { state: "done", completed_at: 1000 }, "done", true],
    ["unknown", { state: "unknown" }, "state unknown", true],
    ["idle", { state: "idle" }, "idle", false],
    ["shell", { agent: null, state: "shell" }, "shell", false],
  ];

  it.each(cases)(
    "renders geometric .blip.blip-%s inside .pane-row-main without duplicating visible state text",
    (blip, over, label, hasVisibleWhy) => {
      vi.setSystemTime(10000 * 1000);
      projects.value = [];
      tracks.value = [];
      alerts.value = [];
      prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
      windows.value = [paneWin(over)];

      const html = render(<Rail />);
      const mainMatch = html.match(/<div class="pane-row-main">([\s\S]*?)<\/div>/);
      expect(mainMatch).not.toBeNull();
      const expected = hasVisibleWhy
        ? `<span class="blip blip-${blip}" title="${label}" aria-hidden="true"></span>`
        : `<span class="blip blip-${blip}" title="${label}" role="img" aria-label="${label}"></span>`;
      expect(mainMatch[1]).toContain(expected);
    }
  );
});
