// Shared data and widgets for the lean-ui prototypes. Synthetic panes: the
// names, PRs and tickets are invented, in periscope's real shapes.

export const TRACKS = [
  { id: "fdy", label: "fdy", panes: [
    { id: "attr-mig", name: "attribute-config-migration", kind: "claude", state: "needs", branch: "tc/attribute-config-refactor", pr: 7408, ticket: "FDY-2878", ctx: 50, age: "2m", acct: "A",
      say: "regenerating the 0042 migration", ask: "Edit migrations/0042_attr_config.py?" },
    { id: "anth", name: "anthology-type-coercion", kind: "claude", state: "working", branch: "tc/attribute-config-refactor", pr: 7481, ctx: 95, age: "12s", acct: "A",
      say: "fixing the API type mapping" },
    { id: "census", name: "census-config", kind: "claude", state: "broken", branch: "tc/census-config", pr: 7490, ci: "fail", ctx: 18, age: "6m", acct: "B",
      say: "CI failed: test_census_schema", ask: "CI failed on #7490: test_census_schema" },
    { id: "cipy", name: "ci-python-rewrite", kind: "claude", state: "done", branch: "tc/ci-python-rewrite", pr: 7224, ctx: 8, age: "4m", acct: "A",
      say: "measured the branch: 3 jobs, 41% less wall time", ask: "Measured the branch: 3 jobs, 41% less wall time." },
    { id: "ciaud", name: "ci-run-audit", kind: "claude", state: "idle", branch: "tc/ci-python-rewrite", pr: 7224, ctx: 28, age: "1h", acct: "A",
      say: "drafted the execution plan" },
    { id: "wsh", name: "shell", kind: "shell", state: "shell", branch: "master", cwd: "workers/model_scoring", age: "3h" },
  ]},
  { id: "periscope", label: "periscope", panes: [
    { id: "rmc", name: "rail-member-cards", kind: "claude", state: "working", branch: "rail-member-cards", ticket: "THI-412", ctx: 9, age: "now", acct: "B",
      say: "designing card layouts" },
    { id: "ola", name: "omnibox-local-agent", kind: "codex", state: "done", branch: "omnibox-local-agent", pr: 88, age: "18m",
      say: "added the local code instance option", ask: "Added the local code instance option; tests pass." },
    { id: "opc", name: "omnibox-pin-create", kind: "claude", state: "idle", branch: "omnibox-pin-create", ctx: 46, age: "2h", acct: "A",
      say: "fixed tab drag persistence" },
  ]},
  { id: "todo-hub", label: "todo-hub", panes: [
    { id: "app", name: "app-naming", kind: "claude", state: "idle", branch: "main", ctx: 31, age: "1d", acct: "B", say: "shortlisted five names" },
    { id: "lw", name: "linear-workspaces", kind: "claude", state: "idle", branch: "main", ctx: 12, age: "1d", acct: "B", say: "mapped workspaces to teams" },
    { id: "psql", name: "psql", kind: "shell", state: "shell", branch: "main", cwd: "fdy", age: "5h" },
  ]},
];

for (const t of TRACKS) for (const p of t.panes) p.track = t;
export const PANES = TRACKS.flatMap((t) => t.panes);
export const byId = (id) => PANES.find((p) => p.id === id);
const URGENCY = { needs: 0, broken: 1, done: 2 };
export const nextQueue = () => PANES.filter((p) => p.state in URGENCY).sort((a, b) => URGENCY[a.state] - URGENCY[b.state]);
export const STATE_WORD = { needs: "asks", broken: "broken", done: "done", working: "working", idle: "idle", shell: "shell" };

// ---- selection bus ----
const subs = new Set();
export const ui = { sel: "attr-mig", drawer: false };
export function select(id) { ui.sel = id; for (const f of subs) f(); }
export function setDrawer(v) { ui.drawer = v; for (const f of subs) f(); }
export function onChange(f) { subs.add(f); }

// ---- atoms ----
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const blip = (p) => `<span class="blip ${p.state}" aria-label="${STATE_WORD[p.state]}"></span>`;
export const glyph = (p) => p.kind === "shell" ? `<span class="glyph shell">$</span>`
  : p.kind === "codex" ? `<span class="glyph codex">⬡</span>` : `<span class="glyph claude">✻</span>`;
export function chips(p, { ctx = true } = {}) {
  const out = [];
  if (p.pr) out.push(`<span class="chip pr${p.ci === "fail" ? " ci-fail" : ""}">#${p.pr}${p.ci === "fail" ? " ✗" : ""}</span>`);
  if (p.ticket) out.push(`<span class="chip tk">${p.ticket}</span>`);
  if (ctx && p.ctx != null) out.push(`<span class="chip ${p.ctx > 80 ? "ctx-hot" : p.ctx > 60 ? "ctx-warn" : ""}">${p.ctx}%</span>`);
  return out.join("");
}

export function paneBar(p) {
  const files = p.kind === "shell" ? "" : `<button class="tab" role="tab" aria-selected="false">Changes <span class="n">3</span></button>`;
  return `<div class="panebar">
    <div class="who">${blip(p)}${glyph(p)}<span class="name">${esc(p.name)}</span>
      <span class="branch"><span class="br">⎇</span> ${esc(p.branch)}</span>
      <span class="chips">${chips(p)}</span></div>
    <div class="spacer"></div>
    <div class="tabs" role="tablist">
      <button class="tab" role="tab" aria-selected="true">Terminal</button>
      ${p.kind === "claude" ? `<button class="tab" role="tab" aria-selected="false">Transcript</button>` : ""}
      ${files}
    </div>
    ${p.acct ? `<span class="chip acct" title="bills account ${p.acct}">${p.acct}</span>` : ""}
    <button class="tbtn" data-act="drawer" aria-pressed="${ui.drawer}" title="Details (I)">Details <span class="kbd">I</span></button>
  </div>`;
}

const RULE = "─".repeat(92);
function composer(p) {
  return `<span class="rule">${RULE}</span>
<span class="hi">❯</span>
<span class="rule">${RULE}</span>
<span class="dim">  ⏵⏵ accept edits off · Opus 4.8 · ctx ${p.ctx ?? 0}% · ${esc(p.branch)}</span>`;
}
// A Claude permission box: [text, class] pairs padded to one width, so the
// right edge lines up in any mono face.
const PROMPT = [
  [[" Edit file", "hi"]], [[" migrations/0042_attr_config.py", "dim"]],
  [["   12    op.create_table("]],
  [["   13 -      \"attribute_config\",", "del", true]], [["   13 +      \"attribute_config_v2\",", "add", true]],
  [["   14        sa.Column(\"id\", sa.BigInteger, primary_key=True),"]], [[""]],
  [[" Do you want to make this edit to 0042_attr_config.py?", "ask"]],
  [[" ❯ 1. Yes", "sel"]],
  [["   2. Yes, allow all edits during this session "], ["(shift+tab)", "dim"]],
  [["   3. No, and tell Claude what to do differently "], ["(esc)", "dim"]],
];
function box(lines, w = 76) {
  const bar = (l, r) => `<span class="rule">${l}${"─".repeat(w)}${r}</span>`;
  const body = lines.map((parts) => {
    const len = parts.reduce((n, [t]) => n + [...t].length, 0);
    const fill = w - len;
    const last = parts.at(-1);
    const html = parts.map(([t, c, full], i) => {
      const text = esc(t) + (full && i === parts.length - 1 ? " ".repeat(fill) : "");
      return c ? `<span class="${c}">${text}</span>` : text;
    }).join("");
    return `<span class="rule">│</span>${html}${last[2] ? "" : " ".repeat(fill)}<span class="rule">│</span>`;
  });
  return [bar("╭", "╮"), ...body, bar("╰", "╯")].join("\n");
}

export function terminal(p) {
  if (p.kind === "shell") {
    return `<span class="ok">~/dev/fdy/${esc(p.cwd)}</span> <span class="sel">(${esc(p.branch)})</span> $ uv run pytest -q tests/scoring
<span class="dim">........................................................ [ 61%]
....................................                     [100%]</span>
<span class="ok">92 passed</span> in 14.2s
<span class="ok">~/dev/fdy/${esc(p.cwd)}</span> <span class="sel">(${esc(p.branch)})</span> $ <span class="hi">▌</span>`;
  }
  const head = `<span class="hi">⏺</span> Read(src/fdy/attributes/config.py)
  <span class="dim">⎿  Read 214 lines</span>

<span class="hi">⏺</span> The migration conflicts with 0042_attr_config.py, which already defines
  the attribute_config table. I will regenerate it from the new model, so the
  column types match the API layer.

<span class="hi">⏺</span> Bash(uv run alembic revision --autogenerate -m "attr config v2")
  <span class="dim">⎿  Generating migrations/0042_attr_config.py … done</span>
`;
  if (p.state === "needs") {
    return `${head}
<span class="hi">⏺</span> Update(migrations/0042_attr_config.py)

${box(PROMPT)}`;
  }
  if (p.state === "working") {
    return `${head}
<span class="hi">⏺</span> ${esc(p.say[0].toUpperCase() + p.say.slice(1))}.

<span style="color:var(--s-working)">✻ Coalescing… (34s · ↓ 1.2k tokens · esc to interrupt)</span>

${composer(p)}`;
  }
  if (p.state === "broken") {
    return `<span class="hi">⏺</span> Bash(gh pr checks ${p.pr})
  <span class="dim">⎿</span>  lint        <span class="ok">pass</span>   41s
     <span class="del">pytest      fail</span>   6m12s   tests/test_census.py::test_census_schema
     build       <span class="ok">pass</span>   2m03s

<span class="hi">⏺</span> CI failed on #${p.pr}. The schema test expects 14 columns and the config now
  writes 15. I stopped here: should the new column ship in this PR?

${composer(p)}`;
  }
  return `${head}
<span class="hi">⏺</span> Done. ${esc(p.ask || p.say)}

${composer(p)}`;
}

export function drawer(p) {
  return `<section><h3 class="label">Linked</h3>
    <dl class="kv">
      <dt>PR</dt><dd>${p.pr ? `<span class="chip pr">#${p.pr}</span> ${p.ci === "fail" ? '<span style="color:var(--s-danger)">CI failing</span>' : "open · CI passing"}` : '<span style="color:var(--fg-4)">none</span>'}</dd>
      <dt>Ticket</dt><dd>${p.ticket ? `<span class="chip tk">${p.ticket}</span> from the branch name` : '<span style="color:var(--fg-4)">none</span>'}</dd>
      <dt>Branch</dt><dd class="mono" style="font-size:11px;color:var(--fg-2)">${esc(p.branch)}</dd>
    </dl></section>
  <section><h3 class="label">Notes</h3><div style="color:var(--fg-4);font-size:12px">No notes. Click to add.</div></section>
  <section><h3 class="label">Files</h3>
    <div class="file"><b>M</b> migrations/0042_attr_config.py<br><b>M</b> src/fdy/attributes/config.py<br><b>A</b> tests/test_attr_config_v2.py</div></section>
  <section><h3 class="label">Activity</h3>
    <div class="ev"><span>2m</span><span>asked to edit 0042_attr_config.py</span><span>9m</span><span>ran alembic autogenerate</span><span>1h</span><span>opened #${p.pr ?? "—"}</span><span>3h</span><span>opened in periscope</span></div></section>`;
}

// Clawd, the pixel critter, in his device. `holding` raises the orange sign.
export function clawd(scale = 3, holding = false) {
  const w = 20 * scale, h = 13 * scale;
  return `${holding ? '<span class="sign"></span>' : ""}<svg class="clawd-bob" width="${w}" height="${h}" viewBox="0 0 20 13" shape-rendering="crispEdges" aria-hidden="true">
    <g fill="#d97757"><rect x="4" y="1" width="12" height="7"/><rect x="2" y="4" width="2" height="2"/><rect x="16" y="4" width="2" height="2"/>
    <rect x="5" y="8" width="1" height="3"/><rect x="7" y="8" width="1" height="3"/><rect x="12" y="8" width="1" height="3"/><rect x="14" y="8" width="1" height="3"/></g>
    <g fill="#1a1c20"><rect x="7" y="3" width="1" height="2"/><rect x="12" y="3" width="1" height="2"/></g></svg>`;
}

// The rail tree: track label, then a branch line only where two panes share one.
export function tree(tracks, { twoLine = false } = {}) {
  return tracks.map((t) => {
    const byBranch = {};
    for (const p of t.panes) (byBranch[p.branch] ||= []).push(p);
    const seen = new Set();
    const rows = t.panes.map((p) => {
      const shared = byBranch[p.branch].length > 1 && p.kind !== "shell";
      let pre = "";
      if (shared && !seen.has(p.branch)) { seen.add(p.branch); pre = `<div class="brow"><span class="br">⎇</span>${esc(p.branch)}</div>`; }
      return pre + row(p, { inBranch: shared, twoLine });
    }).join("");
    return `<section class="trk" data-track="${t.id}">
      <div class="trk-head"><span class="label track">${t.label}</span><span class="n">${t.panes.length}</span>
        <button class="add" title="New tab in ${t.label}" aria-label="New tab in ${t.label}">+</button></div>${rows}</section>`;
  }).join("");
}

export function row(p, { inBranch = false, twoLine = false, where = false } = {}) {
  const cur = p.id === ui.sel;
  const wants = p.state in URGENCY;
  const l2 = cur || twoLine || (wants && p.state !== "done")
    ? `<div class="l2${wants && p.state !== "done" ? " ask" : ""}">${esc(wants ? (p.ask || p.say) : (p.say || p.cwd || ""))}</div>` : "";
  const l3 = cur ? `<div class="l3">${p.kind !== "shell" && !inBranch ? `<span class="chip"><span class="br">⎇</span>&nbsp;${esc(p.branch)}</span>` : ""}${chips(p)}</div>` : "";
  return `<div class="row${inBranch ? " in-branch" : ""}" data-pane="${p.id}" role="treeitem" tabindex="0" aria-current="${cur}">
    <span class="stripe ${p.state}"></span>
    <div class="body"><div class="l1">${glyph(p)}<span class="nm">${esc(p.name)}</span>${!cur && p.pr ? `<span class="chip pr${p.ci === "fail" ? " ci-fail" : ""}">#${p.pr}</span>` : ""}<span class="age">${p.age}</span></div>${l2}${l3}${where ? `<div class="nwhere"><span class="label track">${p.track.label}</span> · ${STATE_WORD[p.state]}</div>` : ""}</div></div>`;
}

// Delegated clicks: any [data-pane] selects, [data-act=drawer] toggles details.
export function wireClicks(root = document) {
  root.addEventListener("click", (e) => {
    const pane = e.target.closest("[data-pane]");
    if (pane) return select(pane.dataset.pane);
    if (e.target.closest('[data-act="drawer"]')) setDrawer(!ui.drawer);
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches?.("[data-pane]")) select(e.target.dataset.pane);
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.matches?.("input")) return;
    if (e.key.toLowerCase() === "i" && !e.metaKey && !e.ctrlKey) setDrawer(!ui.drawer);
  });
}

// Hover flyout for blips: name, what the agent said, refs.
export function mountFlyout() {
  const el = document.createElement("div");
  el.className = "fly"; el.hidden = true; document.body.append(el);
  document.addEventListener("pointerover", (e) => {
    const t = e.target.closest("[data-fly]");
    if (!t) return void (el.hidden = true);
    const p = byId(t.dataset.fly);
    el.innerHTML = `<div class="t">${glyph(p)}${esc(p.name)}<span class="age">${p.age}</span></div>
      <div class="s">${esc(p.ask || p.say || p.cwd || "")}</div><div class="c">${chips(p)}</div>`;
    const r = t.getBoundingClientRect();
    el.hidden = false;
    const side = t.dataset.flySide || "right";
    if (side === "right") { el.style.left = `${r.right + 10}px`; el.style.top = `${r.top - 8}px`; }
    else { el.style.left = `${Math.max(8, r.left - 20)}px`; el.style.top = `${r.bottom + 8}px`; }
  });
}

// Usage & spawn popover: where the header's spawn pins and resource pill went.
export function mountUsage() {
  const pop = document.createElement("div");
  pop.className = "pop"; pop.hidden = true;
  pop.innerHTML = `<div class="label" style="margin-bottom:8px">Accounts</div>
    <div class="row" style="margin-bottom:6px"><span class="chip acct">A</span><span>week 16% <span style="color:var(--fg-4)">→ 21% by reset · resets Fri</span></span></div>
    <div class="row" style="margin-bottom:12px"><span class="chip acct">B</span><span>week 64% <span style="color:var(--fg-4)">· resets Mon</span></span></div>
    <div class="label" style="margin-bottom:8px">New sessions</div>
    <div class="row" style="margin-bottom:5px"><span>account</span><span class="seg"><button aria-pressed="true">auto → A</button><button>A</button><button>B</button></span></div>
    <div class="row" style="margin-bottom:5px"><span>model</span><span class="seg"><button aria-pressed="true">auto → fable</button><button>opus 1m</button><button>sonnet</button></span></div>
    <div class="row" style="margin-bottom:12px"><span>effort</span><span class="seg"><button aria-pressed="true">default</button><button>high</button><button>xhigh</button><button>max</button></span></div>
    <div style="font-size:11px;color:var(--fg-3);border-top:1px solid var(--line-soft);padding-top:8px">periscope 8.5 GB · 4% CPU</div>`;
  document.body.append(pop);
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act=usage]");
    if (b) {
      const r = b.getBoundingClientRect();
      pop.hidden = !pop.hidden;
      pop.style.top = `${b.dataset.popUp ? r.top - pop.offsetHeight - 8 : r.bottom + 6}px`;
      pop.style.left = `${Math.min(innerWidth - pop.offsetWidth - 8, b.dataset.popUp ? r.right + 8 : r.left)}px`;
      if (b.dataset.popUp) pop.style.top = `${Math.max(8, r.bottom - pop.offsetHeight)}px`;
      return;
    }
    if (!pop.contains(e.target)) pop.hidden = true;
  });
}

export const usageBtn = (attrs = "") =>
  `<button class="usage" data-act="usage" ${attrs} title="Usage and new-session defaults"><span class="chip acct">A</span><span class="bar"><i style="width:16%"></i><b style="left:21%"></b></span><span class="num">16%</span></button>`;

// ⌘K palette: panes, then what the header's buttons used to do.
export function mountPalette() {
  const scrim = document.createElement("div");
  scrim.className = "scrim"; scrim.hidden = true;
  scrim.innerHTML = `<div class="palette" role="dialog" aria-label="Open">
    <div class="head"><input placeholder="Open a pane, a repo, a branch or a PR…" aria-label="Search"></div>
    <div class="list" role="listbox"></div>
    <div class="foot"><span><span class="kbd">↑</span> <span class="kbd">↓</span> move</span><span><span class="kbd">↵</span> open</span><span><span class="kbd">esc</span> close</span></div></div>`;
  document.body.append(scrim);
  const input = scrim.querySelector("input"), list = scrim.querySelector(".list");
  const ACTIONS = [
    { t: "New Claude in this track", sub: "auto → A · fable · default effort", k: "N" },
    { t: "New shell in this track", sub: "", k: "" },
    { t: "Reviews", sub: "2 waiting · 1 unresolved comment", k: "R" },
    { t: "Search history", sub: "every conversation", k: "⌘/" },
    { t: "Clean up merged worktrees", sub: "3 ready", k: "" },
    { t: "Settings", sub: "fonts, tab colours, notifications", k: "⌘," },
  ];
  let opts = [], at = 0;
  function draw() {
    const q = input.value.trim().toLowerCase();
    const m = (s) => !q || s.toLowerCase().includes(q);
    const wants = nextQueue().filter((p) => m(p.name));
    const rest = PANES.filter((p) => !(p.state in URGENCY) && m(p.name + " " + p.track.label));
    const acts = ACTIONS.filter((a) => m(a.t));
    opts = [...wants.map((p) => ({ p })), ...rest.map((p) => ({ p })), ...acts.map((a) => ({ a }))];
    at = Math.min(at, Math.max(0, opts.length - 1));
    let i = 0;
    const o = (x) => {
      const sel = i++ === at;
      return x.p
        ? `<div class="opt" role="option" aria-selected="${sel}" data-i="${i - 1}">${blip(x.p)}${glyph(x.p)}<span>${esc(x.p.name)}</span><span class="sub">${esc(x.p.state in URGENCY ? (x.p.ask || x.p.say) : x.p.track.label)}</span></div>`
        : `<div class="opt" role="option" aria-selected="${sel}" data-i="${i - 1}"><span class="glyph" style="color:var(--fg-3)">›</span><span>${x.a.t}</span><span class="sub">${x.a.sub} ${x.a.k ? `<span class="kbd">${x.a.k}</span>` : ""}</span></div>`;
    };
    list.innerHTML =
      (wants.length ? `<div class="pgrp label">Wants you</div>${wants.map((p) => o({ p })).join("")}` : "") +
      (rest.length ? `<div class="pgrp label">Panes</div>${rest.map((p) => o({ p })).join("")}` : "") +
      (acts.length ? `<div class="pgrp label">Do</div>${acts.map((a) => o({ a })).join("")}` : "") ||
      `<div style="padding:16px;color:var(--fg-3)">Nothing matches. Press <span class="kbd">↵</span> to open “${esc(input.value)}” as a path.</div>`;
  }
  function open() { scrim.hidden = false; input.value = ""; at = 0; draw(); input.focus(); }
  function close() { scrim.hidden = true; }
  function pick(i) { const x = opts[i]; close(); if (x?.p) select(x.p.id); }
  input.addEventListener("input", () => { at = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { at = Math.min(opts.length - 1, at + 1); draw(); e.preventDefault(); }
    if (e.key === "ArrowUp") { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
    if (e.key === "Enter") pick(at);
  });
  list.addEventListener("click", (e) => { const o = e.target.closest(".opt"); if (o) pick(+o.dataset.i); });
  scrim.addEventListener("click", (e) => { if (e.target === scrim) close(); });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); scrim.hidden ? open() : close(); }
    if (e.key === "Escape") close();
  });
  document.addEventListener("click", (e) => { if (e.target.closest("[data-act=palette]")) open(); });
  return { open };
}
