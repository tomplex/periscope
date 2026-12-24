// Row components for the split-view rail, ported from rail.js's row-builder
// functions (paneRow / worktreeRow / repoRow). One component per row kind
// (rail-row, child-row, wt-row, repo-row, rail-chev, rail-icon, rail-label,
// rail-count, rail-close, rail-dim, drop-target).
//
// Two cross-cutting conventions:
//   - PR/Linear anchors call e.stopPropagation() in a real onClick (#4) so
//     clicking the link opens the PR, not the detail pane.
//   - Drag identity travels on the dragstart payload + handler args — NEVER a
//     previousElementSibling DOM walk (#6); the reorder math lives in Rail.jsx
//     against the merged tree, not the DOM.
//
// Rename is inline (double-click the label): the label becomes an uncontrolled
// <input>; Enter/blur commit, Escape cancels. A `settled` guard reproduces the
// vanilla Enter-then-blur double-submit protection.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { accountLabel, multiAccount } from "../accounts.js";
import { doubleClickWait } from "../doubleClick.js";
import { useEscape } from "../hooks/useEscape.js";
import { blipReason, unknownReason } from "../notify/copy.js";
import { getTabColourName } from "../prefs.js";
import { profileLabel } from "../profiles.js";
import { AGENT_META, memHint, paneLabel, prStateMeta, prUrl, relTime } from "../util.js";
import { waitTier } from "./attention.js";
import { ctxClass } from "./ctxBand.js";
import { linearTicket } from "./linearTicket.js";
import { LEAN } from "./panels.js";
import { isPaneMenuOpen, openPaneMenu, shownTabColour, tabColourClass } from "./PaneMenu.jsx";
import { onRowActivateKey } from "./railNav.js";

// Narrator status dims after 15 min: the work moved on (or the pane went
// quiet) and the one-liner no longer reflects "now".
const STATUS_STALE_S = 900;

function ciClass(ci) {
  if (ci === "✓") return "ok";
  if (ci === "✗") return "bad";
  if (ci === "⟳") return "running";
  return "neutral";
}

// A PR chip's text: the number and, on an open PR, the CI glyph in its colour
// (moot on a merged or closed PR, so a stale ✓/✗ can't ride a landed one).
export function PrChipText({ w }) {
  const ci = w.ci && !prStateMeta(w.pr_state).cls;
  return <>#{w.pr}{ci ? <span class={`pane-ci pane-ci-${ciClass(w.ci)}`}> {w.ci}</span> : null}</>;
}

// Status-line model field carries a parenthetical context window ("Opus 4.8
// (1M context)"); the rail badge only wants the model name.
function shortModel(m) {
  if (!m) return null;
  return m.replace(/\s*\(.*$/, "").trim();
}

function fmtCtxTokens(n) {
  return `${Math.round(n / 1000)}k ctx`;
}

// The chip shows the percentage when Claude's status line parsed, and the
// context's size otherwise — so a pane whose status line is unreadable still
// paints.
export function ctxChipText(w) {
  if (w.context_pct != null) return `${w.context_pct}%`;
  if (w.ctx_tokens != null) return fmtCtxTokens(w.ctx_tokens);
  return null;
}
// The inline rename field, for a rail row and a lean tile. Enter or a blur
// saves a changed name with `onCommit(next)`; Escape cancels. `onDone` ends
// the edit either way.
export function RenameInput({ label, onCommit, onDone }) {
  const inputRef = useRef(null);
  const settled = useRef(false);
  useEffect(() => {
    inputRef.current.focus();
    inputRef.current.select();
  }, []);

  function commit(value) {
    if (settled.current) return;
    settled.current = true;
    onDone();
    const next = (value || "").trim();
    if (next && next !== label) onCommit(next);
  }
  const cancel = useCallback(() => {
    if (settled.current) return;
    settled.current = true;
    onDone();
  }, [onDone]);
  // On the Escape stack, so Escape cancels even while an overlay under the
  // input (the lean layout's slid-out rail) also closes on Escape.
  useEscape(cancel);

  return (
    <input
      ref={inputRef}
      type="text"
      class="rail-rename-input"
      // Uncontrolled (defaultValue): the rail re-renders every poll
      // (~3s) and a `value=` binding would overwrite the user's
      // in-flight keystrokes each tick.
      defaultValue={label}
      spellcheck={false}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); commit(e.currentTarget.value); }
      }}
      onBlur={(e) => commit(e.currentTarget.value)}
    />
  );
}

// Inline-rename label. `kind` is "pane" or "track" (pane renders plain, track
// renders bold; both rename on a double-click when `renameable`).
function RailLabel({ label, kind, renameable, onCommit }) {
  const [editing, setEditing] = useState(false);
  const done = useCallback(() => setEditing(false), []);

  function begin(e) {
    e.preventDefault();
    e.stopPropagation();
    setEditing(true);
  }

  if (editing) {
    return (
      <span class="rail-label">
        <RenameInput label={label} onCommit={onCommit} onDone={done} />
      </span>
    );
  }
  // worktree/repo labels render bold; pane labels plain.
  return (
    <span class="rail-label" onDblClick={renameable ? begin : undefined}>
      {kind === "pane" ? label : <b>{label}</b>}
    </span>
  );
}

// When a row's age counts from: how long it has waited on you (Next's
// `since` for the pane), or since its last turn finished. A working pane is
// "now"; a shell or unobservable pane has none.
function rowAge(w, blip, waitingSince) {
  if (blip === "shell" || blip === "unknown") return null;
  if (blip === "working") return { text: "now", cls: "", title: "working now" };
  if (blip === "asks") {
    return {
      text: relTime(waitingSince), cls: ` wait-${waitTier(waitingSince, Math.floor(Date.now() / 1000))}`,
      title: "how long it has waited for you",
    };
  }
  return w.completed_at ? { text: relTime(w.completed_at), cls: "", title: "since its last turn finished" } : null;
}

// Adaptive pane row. Default state is a COMPACT row: state blip, icon, name,
// PR and age on line 1, then the narrator summary, with Linear/account/profile
// chips on the bottom line. The selected pane LIFTS into an expanded card —
// gaining a model badge and a branch/PR/Linear/account/ctx footer. `blip`
// (attention.paneBlip) rides both the left stripe and an inline geometric
// `.blip` shape so state is readable without colour; only an asking pane's
// stripe pulses. Lineage (↳ spawned-by) and git-dirty are deliberately NOT
// here — both live in the detail header. `showBranch` is false inside a
// branch cluster, whose header already names it. The user's tab colour tints
// the whole card. Hover shows pin, ⋯ and kill; ⋯ and a right-click open the
// pane menu (PaneMenu.jsx) with the rest.
// A click on a pane row picks it. In lean a pick closes the rail, so a click
// on the pane's name picks one double-click later, and the double-click
// cancels that pick (`wait`) to rename the pane instead (RailLabel).
export function paneRowClick(e, pick, wait) {
  if (!LEAN || !e.target.closest(".rail-label")) pick();
  else if (e.detail === 1) wait.later(pick);
}

export function PaneRow({
  w, chip, blip, selectedKey, onSelect, onClose, onRename, dim, dragProps, dropPos,
  pinned, onTogglePin, waitingSince, showBranch,
  onMoveAccount, onToggleNamePin, onOpenInEditor,
  rowKey, parentKey, tabIndex = -1, level = 3,
}) {
  const k = rowKey || `pane:${w.pid}`;
  const sel = k === selectedKey;
  const expanded = sel;
  const dimCls = dim ? "" : " rail-dim";
  const drop = dropPos ? " drop-target" : "";
  const label = paneLabel(w);
  const reason = blipReason(w, blip);
  const ariaLabel = `${label}, ${reason}`;
  const innerTabIndex = tabIndex === 0 ? undefined : -1;
  const agentMeta = AGENT_META[w.agent];
  const statusText = w.status_rail || w.status_line;
  const statusStale =
    w.status_at && Math.floor(Date.now() / 1000) - w.status_at > STATUS_STALE_S;
  const model = shortModel(w.model);
  const prHref = w.pr ? prUrl(w.repo_slug, w.pr) : null;
  const mh = memHint(w.mem);
  const age = rowAge(w, blip, waitingSince);
  const why = blip === "broken" || blip === "done" || blip === "done-old" || blip === "unknown" ? reason : null;
  // A compact row shows context only once it's in a warning band.
  const ctxCls = ctxClass(w);
  const menuActions = { onTogglePin, onMoveAccount, onToggleNamePin, onOpenInEditor, onClose };
  const menuOpen = isPaneMenuOpen(w.pid);
  const [nameWait] = useState(doubleClickWait);
  useEffect(() => nameWait.cancel, [nameWait]);

  // PR + Linear as clickable chips: PR on line 1 (compact) or the footer
  // (expanded), Linear on the bottom line or the footer. stop-prop so
  // clicking the chip opens the link without also selecting the pane (#4).
  const prMeta = prStateMeta(w.pr_state);
  const prTitle = `PR #${w.pr}${prMeta.suffix}`;
  const prInner = <PrChipText w={w} />;
  const prChip = w.pr && (
    prHref
      ? <a class={`pane-pill pane-pill-pr ${prMeta.cls}`} href={prHref} target="_blank" rel="noopener" tabIndex={innerTabIndex} onClick={(e) => e.stopPropagation()} title={prTitle}>{prInner}</a>
      : <span class={`pane-pill pane-pill-pr ${prMeta.cls}`} title={prTitle}>{prInner}</span>
  );
  const lin = linearTicket(w);
  const linChip = lin && (
    <a class="pane-pill pane-pill-linear" href={lin.href} target="_blank" rel="noopener" tabIndex={innerTabIndex} onClick={(e) => e.stopPropagation()} title={lin.tip}>{lin.id}</a>
  );
  // Account + wrapper-profile chips ride the bottom line (compact meta strip /
  // expanded footer), not the name line — they're orientation, not attention.
  // Only for non-default values: a chip on every pane would say nothing.
  // Hidden with a single registered account — there is nothing to tell apart —
  // EXCEPT "unknown": a CLAUDE_CONFIG_DIR no registered account claims is a
  // pane demonstrably not on the one account, which is worth saying either way.
  const acctChip = w.account && w.account !== "default" &&
    (multiAccount() || w.account === "unknown") && (
    <span
      class="pane-pill pane-pill-acct"
      title={`running on Claude account ${accountLabel(w.account)} — its usage bills that subscription`}
    >@{accountLabel(w.account)}</span>
  );
  const profChip = w.profile && w.profile !== "default" && (
    <span
      class="rail-profile"
      title={`running the ${profileLabel(w.profile)} profile — a different plugin set and system prompt than a normal pane`}
    >{profileLabel(w.profile)}</span>
  );
  const branchRef = showBranch && w.branch && (
    <span class="pane-branch" title={`branch ${w.branch}`}><span class="icon-worktree">⎇</span> {w.branch}</span>
  );
  const colour = shownTabColour(w.pid);
  const colourChip = colour && (
    <span class="pane-pill pane-pill-colour" title="this pane's color">{getTabColourName(colour)}</span>
  );

  return (
    <div
      class={`rail-row child-row pane-row pane-blip-${blip}${expanded ? " pane-expanded" : ""}${sel ? " selected" : ""}${tabColourClass(colour)}${menuOpen ? " is-menu-open" : ""}${dimCls}${drop}`}
      role="treeitem"
      aria-level={level}
      aria-label={ariaLabel}
      aria-selected={sel}
      tabIndex={tabIndex}
      aria-current={sel ? "true" : undefined}
      data-row-key={k}
      data-parent-key={parentKey}
      data-drop-pos={dropPos || undefined}
      draggable
      onClick={(e) => paneRowClick(e, () => onSelect(k), nameWait)}
      onKeyDown={onRowActivateKey(() => onSelect(k))}
      onDblClickCapture={nameWait.cancel}
      onContextMenu={(e) => {
        // A link and a text field keep the browser's own menu: Copy Link, Paste.
        if (e.target.closest("a, input, textarea")) return;
        e.preventDefault();
        openPaneMenu(w, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }, menuActions);
      }}
      {...dragProps}
    >
      <span class="pane-stripe" aria-hidden="true"></span>
      <div class="pane-row-main">
        <span
          class={`blip blip-${blip}`}
          title={reason}
          {...(why ? { "aria-hidden": "true" } : { role: "img", "aria-label": reason })}
        ></span>
        {agentMeta
          ? <span class={`rail-icon ${agentMeta.className}`} title={agentMeta.label}>{agentMeta.glyph}</span>
          : <span class="rail-icon icon-shell">$</span>}
        <RailLabel label={label} kind="pane" renameable onCommit={onRename} />
        {/* At-rest pinned flag: the hover actions take no width at rest, so
            this keeps the "this tab is pinned" signal visible. Hidden on hover,
            where the ★ toggle shows instead. */}
        {pinned && <span class="pane-pin-flag" title="pinned">★</span>}
        {expanded && model && <span class="pane-model" title={w.model}>{model}</span>}
        {mh && <span class={`rail-mem ${mh.cls}`} title={mh.title}>↻{mh.label}</span>}
        {!expanded && ctxCls && ctxChipText(w) != null && (
          <span
            class={`pane-mini-ctx${ctxCls}`}
            title={w.ctx_hint || "context window used"}
          >{ctxChipText(w)}</span>
        )}
        <div class="pane-row-end">
          {/* Hover actions: pin, ⋯ (the pane menu) and kill. They take room
              on the line on hover, so they never sit on the name. */}
          <div class="pane-actions">
            <button
              class={`rail-pin${pinned ? " pinned" : ""}`}
              type="button"
              tabIndex={innerTabIndex}
              aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`}
              aria-pressed={pinned}
              title={pinned ? "unpin" : "pin"}
              onClick={(e) => { e.stopPropagation(); onTogglePin?.(); }}
            >{pinned ? "★" : "☆"}</button>
            <button
              class="rail-more"
              type="button"
              tabIndex={innerTabIndex}
              aria-label={`More actions for ${label}`}
              title="more: color, move account, freeze name, editor"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(e) => { e.stopPropagation(); openPaneMenu(w, e.currentTarget.getBoundingClientRect(), menuActions); }}
            >⋯</button>
            <button
              class="rail-close"
              type="button"
              tabIndex={innerTabIndex}
              aria-label={`Close ${label}`}
              title="kill this pane"
              onClick={(e) => { e.stopPropagation(); onClose(); }}
            >×</button>
          </div>
          {!expanded && prChip}
          {age && (
            <span class={`rail-age${age.cls}`} title={age.title}>{age.text}</span>
          )}
        </div>
      </div>
      {(chip || statusText || why || (!expanded && (linChip || acctChip || profChip))) && (
        <div class={`rail-meta${statusStale && !why ? " stale" : ""}`}>
          {chip && <span class="rail-chip" title={w.cwd}>⌂ {chip}</span>}
          {(why || statusText) && (
            <span
              class="rail-status"
              title={blip === "unknown"
                ? [unknownReason(w), w.status_line].filter(Boolean).join(" — ")
                : w.status_line}
            >
              {why && <span class={`rail-why why-${blip}`}>{why}</span>}
              {why && statusText ? " · " : null}
              {statusText}
            </span>
          )}
          {!expanded && (linChip || acctChip || profChip) && (
            <span class="rail-chips">{linChip}{acctChip}{profChip}</span>
          )}
        </div>
      )}
      {expanded && (colourChip || branchRef || w.pr || lin || ctxChipText(w) != null || acctChip || profChip) && (
        <div class="pane-foot">
          {colourChip}
          {branchRef}
          {prChip}
          {linChip}
          <span class="pane-foot-spacer"></span>
          {acctChip}
          {profChip}
          {ctxChipText(w) != null && (
            <span
              class={`pane-pill pane-pill-ctx${ctxCls}`}
              title={w.ctx_hint || "context window used"}
            >{ctxChipText(w)}</span>
          )}
        </div>
      )}
    </div>
  );
}

// Branch sub-cluster header (the DERIVED mid-tier): one per branch that two
// or more of a track's tabs share; the label IS the branch name, in mono like
// anything you'd paste. There is NO close button — a branch sub-cluster is
// derived from live `w.branch`, not an entity you can kill. Tear down the
// whole TRACK, or move/close individual tabs. `collapsed` hides the children
// (rendered by the caller). No rename (the branch name is the git branch),
// and no drag: there is nowhere to drop a branch.
export function BranchRow({
  label, collapsed, childCount, dim, onToggle, rowKey, parentKey, collapseKey = rowKey, tabIndex = -1, level = 3,
}) {
  const chev = collapsed ? "▸" : "▾";
  const dimCls = dim ? "" : " rail-dim";
  return (
    <div
      class={`rail-row wt-row${dimCls}`}
      role="treeitem"
      aria-level={level}
      tabIndex={tabIndex}
      aria-expanded={!collapsed}
      data-row-key={rowKey}
      data-parent-key={parentKey}
      data-collapse-key={collapseKey}
      onClick={onToggle}
      onKeyDown={onRowActivateKey(onToggle)}
    >
      <span class="rail-chev" aria-hidden="true">{chev}</span>
      <span class="rail-icon icon-worktree" aria-hidden="true">⎇</span>
      <span class="rail-label">{label}</span>
      {collapsed && childCount > 0 ? <span class="rail-count">{childCount}</span> : null}
    </div>
  );
}

export function ReviewRow({ row, selectedKey, onSelect, rowKey, parentKey, tabIndex = -1, level = 3 }) {
  const k = rowKey || `review:${row.repo}/${row.slug}`;
  const sel = k === selectedKey ? " selected" : "";
  const stale = row.walkthrough?.stale_by > 0;
  return (
    <div
      class={`rail-row child-row rail-review${sel}`}
      role="treeitem"
      aria-level={level}
      aria-selected={Boolean(sel)}
      tabIndex={tabIndex}
      aria-current={sel ? "true" : undefined}
      data-row-key={k}
      data-parent-key={parentKey}
      onClick={() => onSelect(k)}
      onKeyDown={onRowActivateKey(() => onSelect(k))}
    >
      <span class="rail-icon icon-review" aria-hidden="true">◉</span>
      <span class="rail-label">review · {row.walkthrough.stops} stop{row.walkthrough.stops === 1 ? "" : "s"}{stale ? " · stale" : ""}</span>
      {row.unresolved ? <span class="rail-review-badge">{row.unresolved}</span> : null}
    </div>
  );
}

// Top-level track row (the SOLE grouping primitive — replaces RepoRow). `kind`
// is "loose" | "repo" | "goal" (server-derived, see tracks.track_kind): a goal
// track renders ⧉ and carries an action menu (⋯ toggles a small popover) —
// dissolve [safe default — POSTs /dissolve, tabs survive] and tear down
// [destructive — the caller confirms against the kill list from /teardown].
// The catchalls render 🗀 and carry no menu. Rename POSTs PATCH /api/tracks?track_id=.
// + opens the launcher for a new tab in this track. The sonar strip carries
// the track's state, so the row has no roll-up dot.
export function TrackRow({
  kind, label, collapsed, dim, onToggle, onRename, onNewTab, onDissolve, onTeardown, dragProps, dropPos,
  rowKey, parentKey, collapseKey, tabIndex = -1, level = 2,
}) {
  const chev = collapsed ? "▸" : "▾";
  const dimCls = dim ? "" : " rail-dim";
  const drop = dropPos ? " drop-target" : "";
  const innerTabIndex = tabIndex === 0 ? undefined : -1;
  const [menuOpen, setMenuOpen] = useState(false);
  // BOTH catchalls (loose + repo-default) refuse dissolve AND teardown
  // server-side, so neither gets an action menu. A repo-default row used to
  // offer both: Tear down 409'd, Dissolve archived a row that
  // repo_default_track resolves into anyway — a silent no-op.
  const isCatchall = kind === "loose" || kind === "repo";
  // A repo-default's label is basename(repo), which is exactly what a goal
  // track for that repo tends to be named — the icon is the only distinction.
  const icon = kind === "goal" ? "⧉" : "🗀";

  // Close the menu on any outside click or Escape while it's open.
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useEscape(closeMenu, menuOpen);
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e) => { if (!e.target.closest(".track-menu")) setMenuOpen(false); };
    document.addEventListener("click", onDoc, true);
    return () => document.removeEventListener("click", onDoc, true);
  }, [menuOpen]);

  return (
    <div
      class={`rail-row repo-row${dimCls}${drop}`}
      role="treeitem"
      aria-level={level}
      aria-label={label}
      tabIndex={tabIndex}
      aria-expanded={!collapsed}
      data-row-key={rowKey}
      data-parent-key={parentKey}
      data-collapse-key={collapseKey}
      data-drop-pos={dropPos || undefined}
      draggable
      onClick={(e) => { if (e.target.closest("button") || e.target.closest("input")) return; onToggle(); }}
      onKeyDown={onRowActivateKey(onToggle)}
      {...dragProps}
    >
      <span class="rail-chev" aria-hidden="true">{chev}</span>
      <span class="rail-icon icon-effort" aria-hidden="true" title={kind === "goal" ? "track" : "project"}>{icon}</span>
      <RailLabel label={label} kind="track" renameable={kind !== "loose"} onCommit={onRename} />
      <span class="repo-rule" aria-hidden="true"></span>
      <button
        type="button"
        class="rail-track-add"
        tabIndex={innerTabIndex}
        title={`new pane in ${label}`}
        aria-label={`new pane in ${label}`}
        onClick={(e) => { e.stopPropagation(); onNewTab(); }}
      >+</button>
      {!isCatchall && (
        <span class="track-menu">
          <button
            type="button"
            class="rail-track-menu-btn"
            tabIndex={innerTabIndex}
            aria-label={`Actions for track ${label}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="track actions"
            onClick={(e) => { e.stopPropagation(); setMenuOpen((o) => !o); }}
          >⋯</button>
          {menuOpen && (
            <div class="track-menu-pop" role="menu" onClick={(e) => e.stopPropagation()}>
              <button type="button" role="menuitem" class="track-menu-item" onClick={() => { setMenuOpen(false); onDissolve(); }}>
                Dissolve <span class="track-menu-hint">panes survive</span>
              </button>
              <button type="button" role="menuitem" class="track-menu-item track-menu-danger" onClick={() => { setMenuOpen(false); onTeardown(); }}>
                Tear down <span class="track-menu-hint">kills panes</span>
              </button>
            </div>
          )}
        </span>
      )}
    </div>
  );
}
