// Pure: query string (+ catalog) → ranked candidate cards. No DOM, no signals.
// Each card: { kind: 'open'|'worktree'|'track'|'pr'|'reviews'|'history'|'closed'|'command', label,
// descriptor }, plus `group` where the section header isn't the kind's own.
import { closedLabel } from "../../historyList.js";
import { closedTitle, filterClosedRows } from "../idleClose.js";

const PR_URL = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/;
const PR_HASH = /^#?(\d+)$/;

export function parsePrRef(q) {
  const u = q.match(PR_URL);
  if (u) return { repo: u[1], pr: Number(u[2]) };
  const h = q.trim().match(PR_HASH);
  if (h) return { repo: null, pr: Number(h[1]) };
  return null;
}

// A typed filesystem path. Kept pure + exported so it unit-tests on its own,
// like parsePrRef. Existence and git-ness are NOT checked here — classify has
// no filesystem; the card is optimistic and POST /api/open 400s with the real
// reason ("no such directory" / "not inside a git repo"), which apiCall
// already surfaces as a toast.
const PATH_LIKE = /^(~|\.{0,2}\/)/;

export function parsePathRef(q) {
  const s = (q || "").trim();
  if (!s || !PATH_LIKE.test(s)) return null;
  return s.replace(/\/+$/, "") || "/";   // "/repo/" → "/repo"; bare "/" survives
}

function match(hay, needle) {
  return hay.toLowerCase().includes(needle.toLowerCase());
}

// A repo named exactly the query leads, then one that starts with it:
// "periscope" puts periscope above periscope-hardening.
function rank(label, q) {
  const l = label.toLowerCase(), n = q.toLowerCase();
  return l === n ? 0 : l.startsWith(n) ? 1 : 2;
}

// Tab on a typed path: the one completion plus "/" (step into it), else the
// longest prefix all completions share. Null when Tab would add nothing.
export function completePath(query, dirs) {
  if (!dirs?.length) return null;
  if (dirs.length === 1) return `${dirs[0]}/`;
  let common = dirs[0];
  for (const d of dirs) while (!d.startsWith(common)) common = common.slice(0, -1);
  return common.length > query.trim().length ? common : null;
}

// `dirs` is GET /api/fs/dirs for the typed path: shown as open cards so Tab's
// candidates are visible.
export function classify(query, catalog, dirs = []) {
  const q = (query || "").trim();
  const cards = [];
  if (!q) return cards;

  if ("reviews".startsWith(q.toLowerCase()) && q.length >= 2) {
    cards.push({ kind: "reviews", label: "Reviews · open branches and walkthroughs", sub: "the review queue", descriptor: null });
  }
  if (("history".startsWith(q.toLowerCase()) || "closed".startsWith(q.toLowerCase())) && q.length >= 2) {
    const tab = "closed".startsWith(q.toLowerCase()) ? "closed" : "all";
    cards.push({
      kind: "history",
      tab,
      label: tab === "closed" ? "History · closed panes" : "History · past sessions and closed panes",
      sub: `History › ${tab}`,
      descriptor: null,
    });
  }

  // An explicit path leads the repo/worktree cards (it never collides with the
  // reviews card: path queries start with ~ . or /) — it's the most specific intent a query
  // can carry. Reuses kind "open" so pick() routes it through the existing
  // POST /api/open, which registers the project (ensure_project, never 409)
  // when it isn't one yet. Skipped when the catalog already knows this exact
  // path: that card carries the better label (repo · branch).
  const typed = parsePathRef(q);
  if (typed && !(catalog.worktrees || []).some(w => w.path === typed)) {
    cards.push({ kind: "open", label: `open path: ${typed}`,
                 sub: "register + open", descriptor: { path: typed } });
  }

  // One section per matching repo, holding everything you can start there:
  // its main checkout, a new worktree, a new track. The main checkout leads —
  // it is the usual target (an agent there makes its own worktrees), and
  // grouped by kind it sat below every repo's create rows.
  const worktrees = catalog.worktrees || [];
  const shown = new Set();   // paths that already have an open card
  const repos = (catalog.repos || []).filter(r => match(r.label, q) || match(r.repo, q));
  repos.sort((a, b) => rank(a.label, q) - rank(b.label, q));
  for (const r of repos) {
    const main = worktrees.find(w => w.repo === r.repo && w.is_main);
    if (main) {
      shown.add(main.path);
      cards.push({ kind: "open", group: r.label, label: `open · ${main.branch || "detached"}`,
                   sub: main.path, descriptor: { path: main.path } });
    }
    cards.push({ kind: "worktree", group: r.label, label: "new worktree…",
                 sub: `off origin/${r.default_branch || "HEAD"}`,
                 repo: r.repo, branches: r.branches, descriptor: null });
    cards.push({ kind: "track", group: r.label, label: "new track…",
                 sub: "goal-scoped group", repo: r.repo, descriptor: null });
  }
  // Every other worktree matching by path or branch. Once per path: the
  // catalog repeats a repo's worktrees under each of its checkouts that a root
  // scan found as a repo.
  for (const w of worktrees) {
    if (shown.has(w.path) || !(match(w.path, q) || match(w.branch || "", q))) continue;
    shown.add(w.path);
    const repoLabel = catalog.repos.find(r => r.repo === w.repo)?.label || w.repo;
    cards.push({ kind: "open", group: "Open worktree", label: `${repoLabel} · ${w.branch || "detached"}`,
                 sub: w.path, descriptor: { path: w.path } });
  }
  for (const d of dirs.slice(0, 12)) {
    if (d === typed || shown.has(d)) continue;
    cards.push({ kind: "open", group: "Directories", label: d, descriptor: { path: d } });
  }
  const pr = parsePrRef(q);
  if (pr) {
    cards.push({ kind: "pr",
                 label: pr.repo ? `review PR #${pr.pr} in ${pr.repo}` : `review PR #${pr.pr}`,
                 sub: pr.repo || "choose a repo",
                 needsRepo: !pr.repo, pr });
  }
  // Free-text fallthrough: any non-empty query can be handed to the commander.
  // Pinned last so structured cards (open/worktree/pr) always rank above it.
  cards.push({ kind: "command", label: `run: ${q}`, text: q });
  return cards;
}

const PANE_STATE_RANK = { "needs-input": 0, done: 2, working: 3, idle: 4, shell: 5 };

function panePriority(w) {
  if (w.state === "needs-input") return 0;
  if (w.api_error || w.ci === "✗") return 1;
  return PANE_STATE_RANK[w.state] ?? 4;
}

function paneTitle(w) {
  return w.display_name || w.name || w.session || w.pid || "pane";
}

// Fuzzy-rank open panes for the ⌘K switcher, plus a populated default landing
// when the query is empty (open panes + top repos + Reviews) so ⌘K never opens
// blank. Kept separate from classify() so classify()'s empty-query contract
// stays unchanged.
export function classifyPanes(query, windows = [], catalog = {}) {
  const q = (query || "").trim();
  const live = (windows || []).filter((w) => w?.pid);
  const scored = live
    .filter((w) => {
      if (!q) return true;
      return [paneTitle(w), w.name, w.track_name, w.branch, w.repo_label, w.status_line]
        .some((s) => s && match(String(s), q));
    })
    .sort((a, b) => {
      if (q) {
        const ra = rank(paneTitle(a), q);
        const rb = rank(paneTitle(b), q);
        if (ra !== rb) return ra - rb;
      }
      const pa = panePriority(a);
      const pb = panePriority(b);
      if (pa !== pb) return pa - pb;
      return paneTitle(a).localeCompare(paneTitle(b));
    });

  const limit = q ? 8 : 6;
  const cards = scored.slice(0, limit).map((w) => {
    const subParts = [w.track_name || w.repo_label, w.branch].filter(Boolean);
    return {
      kind: "pane",
      group: q ? "Open panes" : "Jump to pane",
      pid: w.pid,
      label: paneTitle(w),
      sub: subParts.join(" · ") || w.state || "",
      w,
    };
  });

  if (!q) {
    cards.push({
      kind: "reviews",
      group: "Quick open",
      label: "Reviews · open branches and walkthroughs",
      sub: "review queue",
      descriptor: null,
    });
    const worktrees = catalog.worktrees || [];
    for (const r of (catalog.repos || []).slice(0, 4)) {
      const main = worktrees.find((w) => w.repo === r.repo && w.is_main);
      if (!main) continue;
      cards.push({
        kind: "open",
        group: "Quick open",
        label: `${r.label} · ${main.branch || "detached"}`,
        sub: main.path,
        descriptor: { path: main.path },
      });
    }
  }
  return cards;
}

// Idle-closed panes for the ⌘K "Closed" group. Resumable records only (a 404
// means Claude deleted its transcript, so resuming would fail; those remain
// readable in ▣ › closed). Sorted by query match rank, then newest close first.
export function classifyClosed(query, closed = []) {
  const q = (query || "").trim();
  const resumable = (closed || []).filter((r) => r?.session_id && r.resume_refusal?.status !== 404);
  if (!resumable.length) return [];
  const matched = q ? filterClosedRows(resumable, q) : resumable;
  const sorted = [...matched].sort((a, b) => {
    if (q) {
      const ra = rank(closedTitle(a), q);
      const rb = rank(closedTitle(b), q);
      if (ra !== rb) return ra - rb;
    }
    return (b.closed_at || 0) - (a.closed_at || 0);
  });
  const limit = q ? 6 : 4;
  return sorted.slice(0, limit).map((r) => {
    const subParts = [
      r.track_name || r.repo_label,
      r.branch,
      r.closed_at ? closedLabel(r.closed_at) : null,
    ].filter(Boolean);
    return {
      kind: "closed",
      group: "Closed",
      session_id: r.session_id,
      label: closedTitle(r),
      sub: subParts.join(" · ") || "resume",
      closed: r,
    };
  });
}

// Full ⌘K palette assembly in display order: live open panes first, then
// idle-closed panes ("Closed"), then quick-open/catalog/command cards.
export function classifyPalette(query, { windows = [], closed = [], catalog = {}, dirs = [] } = {}) {
  const paneCards = classifyPanes(query, windows, catalog);
  const livePaneCards = paneCards.filter((c) => c.kind === "pane");
  const quickOpenCards = paneCards.filter((c) => c.kind !== "pane");
  const closedCards = classifyClosed(query, closed);
  return [...livePaneCards, ...closedCards, ...quickOpenCards, ...classify(query, catalog, dirs)];
}
