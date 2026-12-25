// Right-pane of the split view (#detail). Two states, ported from detail.js:
//
//   - pane          — <Terminal> + side metadata (pending input / recap / last line)
//   - empty         — nothing selected
//
// The selection is driven by the `railSelection` signal (string highlight-key:
// "pane:<pid>" | "review:<repo>/<slug>" | "reviews" | null) — the same value <Rail> writes and
// compares rows against. The live window data comes from the `windows` signal,
// so the header + side panel refresh on every poll without remounting the
// terminal (single-xterm reuse: <Terminal> is keyed on pid, so re-selecting the
// same pane preserves the instance — reconnect, not remount; coupling #5 /
// detail.js sameMount). `activeTarget` is set BEFORE any short-circuit so the
// shared paste handler always targets the current selection.
//
// CSS contract preserved verbatim: detail-pane/-header/-body, detail-xterm,
// detail-side, detail-empty,
// hsep, header-pr/-linear/-ci/-git/-api-error, side-section/-label/-pending/
// -prompt/-mono. No class renamed.
import { useEffect, useRef, useState } from "preact/hooks";
import { accountLabel, multiAccount } from "../accounts.js";
import { fmtCpu, fmtMem } from "../chrome/resources.js";
import { ChangesTab } from "../diff/ChangesTab.jsx";
import { ArchivedSessionDetail } from "../history/ArchivedSessionDetail.jsx";
import { HistoryView } from "../history/HistoryView.jsx";
import { Inspector } from "../inspector/Inspector.jsx";
import { unknownReason } from "../notify/copy.js";
import { showToast } from "../overlays/Toast.jsx";
import { poll } from "../poll.js";
import { getDetailMode, setDetailMode, setLastSelected } from "../prefs.js";
import { PreviewTab } from "../preview/PreviewTab.jsx";
import { ReviewsQueue } from "../review/ReviewsQueue.jsx";
import { Walkthrough } from "../review/Walkthrough.jsx";
import {
  accounts, activeTarget, closeFileTab, moveTargets, openFileTab, paneActiveTab,
  paneTabs, paneTranscript, railSelection, reviews, setActiveTab,
  tmuxLastSaveAt, tmuxRunning, windows,
} from "../store.js";
import { Terminal } from "../terminal/Terminal.jsx";
import { TerminalSearch } from "../terminal/TerminalSearch.jsx";
import { isTerminalAtBottom, scrollTerminalToBottom, setTerminalFileCallback, writeTerminalLine } from "../terminal/terminalCore.js";
import { track } from "../track.js";
import { apiCall, memHint, paneLabel, prStateMeta, prUrl, relTime, targetQuery } from "../util.js";
import { isStateUnknown } from "./attention.js";
import { ctxHeaderText, ctxTitle } from "./ctxBand.js";
import { linearTicket } from "./linearTicket.js";
import { LEAN, sideHidden } from "./panels.js";
import { movePaneAccount } from "./Rail.jsx";
import { ResizeHandle } from "./ResizeHandle.jsx";
import { SessionPickers } from "./SessionPickers.jsx";
import { TranscriptView } from "./Transcript.jsx";

// Match the modal's /api/pane cadence so the two views feel identical.
const DETAIL_POLL_MS = 1500;

// Last segment of a path, for the tab label. Strips trailing slash and
// returns the segment after the last "/". Falls back to the full path
// if no "/" is present (rare — REL_PATH_RE requires at least one).
function tabLabel(path) {
  const p = path.replace(/\/+$/, "");
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

// Which way the pane tab shows a Claude pane. It lives at the tab bar's right
// end, beside the tab list, rather than at the end of the pane header: that
// corner is where the header's Clawd hangs down (styles.css, `.tama`).
export function ModeToggle({ mode, onMode }) {
  return (
    <span class="detail-mode-toggle" role="group" aria-label="Output view">
      <button type="button" class={mode === "transcript" ? "is-active" : ""}
              aria-pressed={mode === "transcript"}
              onClick={() => onMode("transcript")}>Transcript</button>
      <button type="button" class={mode === "terminal" ? "is-active" : ""}
              aria-pressed={mode === "terminal"}
              onClick={() => onMode("terminal")}>Terminal</button>
    </span>
  );
}

// Browser-style tab strip at the top of an open pane. The first tab is
// the pane itself (terminal or transcript, per the toggle beside the strip);
// each subsequent tab is an open file preview. Clicking a tab switches the
// body content; the × on a file tab closes it (falls back to the pane tab if
// that tab was active). State is per-pid signal, so tabs persist across
// rail-selection changes and only evaporate on reload. Tabs only: the
// tablist role owns nothing else, so the toggle sits next to it in the bar.
export function TabStrip({ pid, paneLabel }) {
  const tabs = paneTabs.value[pid] || [];
  const active = paneActiveTab.value[pid] || "pane";
  return (
    <div class="detail-tab-strip" role="tablist">
      <button
        type="button"
        role="tab"
        class={`detail-tab${active === "pane" ? " is-active" : ""}`}
        aria-selected={active === "pane"}
        onClick={() => setActiveTab(pid, "pane")}
        title={paneLabel}
      >
        <span class="detail-tab-label">{paneLabel}</span>
      </button>
      {/* Changes is permanent, not openable: it's a standing view of the
          worktree, not a document you opened. Sits next to the pane so it's
          one click from the terminal. */}
      <button
        type="button"
        role="tab"
        class={`detail-tab${active === "changes" ? " is-active" : ""}`}
        aria-selected={active === "changes"}
        onClick={() => setActiveTab(pid, "changes")}
        title="Changes in this worktree"
      >
        <span class="detail-tab-label">Changes</span>
      </button>
      {tabs.map((t) => {
        const key = `file:${t.path}`;
        const isActive = active === key;
        const label = tabLabel(t.path);
        return (
          <span class={`detail-tab-wrap${isActive ? " is-active" : ""}`} key={key}>
            <button
              type="button"
              role="tab"
              class={`detail-tab${isActive ? " is-active" : ""}`}
              aria-selected={isActive}
              onClick={() => setActiveTab(pid, key)}
              title={t.path}
            >
              <span class="detail-tab-label">{label}</span>
            </button>
            <button
              type="button"
              class="detail-tab-close"
              aria-label={`Close ${label}`}
              title={`Close ${label}`}
              onClick={() => closeFileTab(pid, t.path)}
            >×</button>
          </span>
        );
      })}
    </div>
  );
}

function lookupWindow(pid) {
  return (windows.value || []).find((w) => w.pid === pid) || null;
}

export function computeMode(w) {
  if (w?.agent !== "claude") return "terminal";
  // Default to terminal; per-pid explicit choice (the Transcript/Terminal toggle
  // in the tab bar) is persisted in UI prefs (detail_mode_by_pid) so it survives
  // reloads. We deliberately do NOT auto-flip to transcript once data is seen —
  // that surprises users who were happily watching the terminal.
  return getDetailMode(w.pid) || "terminal";
}

// Shared image-paste handler (capture-phase via Terminal's onPaste). Mirrors
// the modal's onPaste exactly: write the pasted image to a temp path on the
// pane via /api/paste-image, keyed by the shared activeTarget signal.
async function handleDetailPaste(e) {
  if (!activeTarget.value) return;
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const blob = item.getAsFile();
    if (!blob) continue;
    e.preventDefault();
    e.stopPropagation();
    try {
      const res = await fetch(`/api/paste-image?${targetQuery(activeTarget.value)}`, {
        method: "POST",
        headers: { "Content-Type": blob.type || "image/png" },
        body: blob,
      });
      const d = await res.json();
      // A failure is FastAPI's {detail}, as apiCall reads it (util.js).
      const err = d.error || d.detail || `HTTP ${res.status}`;
      if (!d.ok) writeTerminalLine(`\r\n\x1b[31m[periscope: image paste failed: ${err}]\x1b[0m`);
    } catch (err) {
      writeTerminalLine(`\r\n\x1b[31m[periscope: image paste error: ${err.message}]\x1b[0m`);
    }
    return;
  }
}

// Header for the pane detail — repo · branch · PR+CI · Linear · git · model ·
// ctx% · ↻ · API error · resources, then the lineage and status lines.
// PR/Linear anchors are real links; they sit inside a non-clickable header so
// no stopPropagation is needed here (unlike the rail rows).
export function PaneHeader({ w }) {
  // Delegation lineage — which pane spawned this one. Lives here (its own
  // line above the status summary), not on the rail card: it's orientation
  // about a relationship, not a live signal. A dead lead still shows,
  // greyed — leads exit, and hiding it then erases exactly the long chain
  // lineage exists to make legible. Click reveals the live lead in the rail.
  const spawnerLive = !!w.spawned_by
    && (windows.value || []).some((x) => x.pid === w.spawned_by);

  const parts = [];
  // The repo, not the session or the path's tail: the session said
  // "periscope" on most panes, and a worktree folder repeats the branch. The
  // tooltip keeps both.
  const folder = w.repo_label || w.cwd?.split("/").filter(Boolean).pop();
  if (folder) {
    parts.push(
      <button
        type="button"
        class="header-cwd-reveal"
        title={`Reveal ${w.cwd} in Finder\ntmux session: ${w.session}`}
        onClick={async () => {
          try {
            await fetch(
              `/api/fs/open?session=${encodeURIComponent(w.session)}&index=${w.index}&path=.&action=reveal`,
              { method: "POST" },
            );
          } catch (_) { /* best-effort */ }
        }}
      >{folder}</button>
    );
  }
  if (w.branch) {
    // Lean truncates the branch (styles.css); the tooltip gives it whole.
    parts.push(<span class="header-branch" title={LEAN ? w.branch : undefined}>{w.branch}</span>);
  }
  if (w.pr) {
    const href = prUrl(w.repo_slug, w.pr);
    const prMeta = prStateMeta(w.pr_state);
    const ciCls = w.ci === "✓" ? "ci-ok" : w.ci === "✗" ? "ci-bad" : w.ci === "⟳" ? "ci-running" : "";
    const ciSpan = w.ci && !prMeta.cls ? <> <span class={`header-ci ${ciCls}`}>{w.ci}</span></> : null;
    const inner = <>#{String(w.pr)}{prMeta.suffix ? <span class="header-pr-state">{prMeta.suffix}</span> : null}{ciSpan}</>;
    const prLink = href
      ? <a class={`header-pr ${prMeta.cls}`} href={href} target="_blank" rel="noopener">{inner}</a>
      : <span class={`header-pr ${prMeta.cls}`}>{inner}</span>;
    parts.push(prLink);
  }
  const lin = linearTicket(w);
  if (lin) {
    parts.push(<a class="header-linear" href={lin.href} target="_blank" rel="noopener" title={lin.tip}>{lin.id}</a>);
  }
  if (w.git && w.git !== "clean") {
    parts.push(<span class="header-git">{w.git}</span>);
  }
  if (w.agent === "claude") {
    // Claude panes get pickers that change the running session; they show the
    // status line's model when it parses (sessionPickers.modelShown).
    parts.push(<SessionPickers w={w} />);
  } else if (w.agent && w.model) {
    parts.push(<span>{w.model.replace(/\s*\(.*\)/, "")}</span>);
  }
  const headerCtx = w.agent ? ctxHeaderText(w) : null;
  if (headerCtx) {
    parts.push(<span class="header-ctx" title={ctxTitle(w)}>{headerCtx}</span>);
  }
  const mh = w.agent === "claude" && memHint(w.mem);
  if (mh) {
    parts.push(<span class={`header-mem ${mh.cls}`} title={mh.title}>↻ {mh.label}</span>);
  }
  if (w.api_error) {
    parts.push(<span class="header-api-error" title="Claude hit an API error and has written nothing since">⚠ API error</span>);
  }
  if (isStateUnknown(w)) {
    parts.push(
      <span class="header-state-unknown" title={unknownReason(w)}>
        state unknown
      </span>
    );
  }
  // After ↻ and API-error: its fixed width (styles.css .header-res) can't
  // shift either chip.
  if (w.res) {
    parts.push(
      <span class="header-res" title="this pane's whole process tree: memory footprint, and its share of the machine's CPU (100% = every core busy)">
        {`${fmtMem(w.res.mem_mb)} mem · ${fmtCpu(w.res.cpu_pct)} cpu`}
      </span>
    );
  }
  // A button only while the lead runs: a gone lead has nothing to reveal.
  const Lineage = spawnerLive ? "button" : "span";
  return (
    <header id="detail-pane-header" class="detail-pane-header" data-agent={w.agent || undefined}>
      {parts.map((p, i) => <>{i > 0 && <span class="hsep">·</span>}{p}</>)}
      {w.spawner_name && (
        <Lineage
          type={spawnerLive ? "button" : undefined}
          class={`header-lineage${spawnerLive ? "" : " lineage-gone"}`}
          title={spawnerLive
            ? `spawned by ${w.spawner_name} — click to reveal`
            : `spawned by ${w.spawner_name}, which is no longer running`}
          onClick={spawnerLive
            ? () => {
                railSelection.value = `pane:${w.spawned_by}`;
                setLastSelected({ kind: "pane", pid: w.spawned_by });
              }
            : undefined}
        >↳ launched by {w.spawner_name}</Lineage>
      )}
      {w.status_line && (
        <span
          class="header-status"
          title={w.status_at ? `as of ${relTime(w.status_at)} ago` : undefined}
        >{w.status_line}</span>
      )}
    </header>
  );
}

// Rich per-pane Inspector — Linked / Notes / Activity, fed by a 1.5s poll of
// /api/pane. The poll restarts on
// `target` change and tears down when the pane is deselected
// (Detail unmounts <PaneDetail>, killing this).
//
// Pitfall: the inner <Inspector> mounts <NotesEditor> uncontrolled + keyed on
// pid, and the activity-stream scrollTop is preserved across renders. Both
// behaviors are coupling-#5 lessons from the modal port; the shared module
// preserves them so we don't have to re-derive here.
function SidePanel({ target }) {
  const [paneData, setPaneData] = useState(null);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    async function tick() {
      try {
        const res = await fetch(`/api/pane?${targetQuery(target)}&lines=80`);
        if (!res.ok) return;
        const d = await res.json();
        if (alive) setPaneData(d);
      } catch (_) {}
    }
    tick();
    const h = setInterval(tick, DETAIL_POLL_MS);
    return () => { alive = false; clearInterval(h); };
  }, [target]);

  // While the first /api/pane response is in flight, render the bare aside so
  // the grid track keeps its 240px column (no width-jump when data lands).
  if (!paneData) return <aside id="detail-side" class="detail-side" />;

  return (
    <Inspector
      data={paneData}
      onRefresh={() => {}}
      containerId="detail-side"
      containerClass="detail-side"
      idPrefix="detail"
    />
  );
}

// Contextual recovery banner when a Claude pane hits an API error or high
// memory/context pressure, replacing passive badges with direct one-click
// recovery actions.
export function PaneRecoveryBar({ w }) {
  const [busy, setBusy] = useState(false);
  const mh = w.agent === "claude" && memHint(w.mem);
  const highCtx = w.agent === "claude" && w.state === "idle" && ((w.context_pct ?? 0) >= 85 || mh?.cls === "mem-bad");
  if (!w.api_error && !highCtx) return null;

  const altIds = multiAccount() && w.agent === "claude" ? (moveTargets.value[w.pid] || []) : [];
  const altAccounts = altIds.map((id) => ({ id, label: accounts.value.find((a) => a.id === id)?.label || accountLabel(id) }));

  async function sendCommand(text) {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await apiCall("send", `/api/send?${targetQuery(w.target)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paste: text }),
      });
      if (ok) {
        await new Promise((r) => setTimeout(r, 200));
        await apiCall("send", `/api/send?${targetQuery(w.target)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keys: ["Enter"] }),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function moveTo(id) {
    if (busy) return;
    setBusy(true);
    try {
      await movePaneAccount(w, id);
    } finally {
      setBusy(false);
    }
  }

  if (w.api_error) {
    return (
      <div class="detail-recovery-bar is-error" role="alert">
        <span class="detail-recovery-msg">
          <strong>API error</strong> — Claude stopped after an upstream API error.
        </span>
        <span class="detail-recovery-actions">
          {altAccounts.map((a) => (
            <button key={a.id} type="button" class="detail-recovery-btn is-primary" disabled={busy} onClick={() => moveTo(a.id)}>
              Move to account {a.label}
            </button>
          ))}
          <button type="button" class="detail-recovery-btn" disabled={busy} onClick={() => sendCommand("continue")}>
            Send “continue”
          </button>
        </span>
      </div>
    );
  }

  return (
    <div class="detail-recovery-bar is-warn" role="status">
      <span class="detail-recovery-msg">
        {mh?.cls === "mem-bad"
          ? <><strong>High memory ({mh.label})</strong> — compacting or cycling frees RSS.</>
          : <><strong>Context at {ctxHeaderText(w)}</strong> — compacting keeps turns fast and cheap.</>}
      </span>
      <span class="detail-recovery-actions">
        <button type="button" class="detail-recovery-btn" disabled={busy} onClick={() => sendCommand("/compact")}>
          Run /compact
        </button>
      </span>
    </div>
  );
}

// Pane state. The <Terminal> is keyed on pid: re-selecting the same pid keeps
// the instance (reconnect-not-remount), a different pid unmounts+remounts.
// activeTarget is set on every render so the shared paste handler tracks the
// live target even when the same pane stays selected.
function PaneDetail({ w }) {
  const mode = computeMode(w);
  // Set the shared paste/active-target before anything else (coupling #5).
  useEffect(() => {
    activeTarget.value = w.target;
  }, [w.target]);

  // "You looked at this pane" clears its unread count. On selection, not in
  // the Inspector: the context column unmounts while hidden (⌥⌘B), and the
  // badge must still clear for a pane the user is plainly looking at.
  useEffect(() => {
    if (w.pane_id && (w.channel_unread || 0) > 0) {
      fetch(`/api/channel/clear-unread?pane_id=${encodeURIComponent(w.pane_id)}`, { method: "POST" });
    }
  }, [w.pane_id, w.channel_unread]);

  // Wire the terminal's file-link callback. Cmd+click on a path → add
  // (or focus) a preview tab for the active pane.
  useEffect(() => {
    setTerminalFileCallback((rawPath) => {
      // Split off optional :NN line suffix for the line jump.
      let path = rawPath;
      let line = null;
      const m = path.match(/^(.*?):(\d+)$/);
      if (m) { path = m[1]; line = m[2]; }
      openFileTab({ path, line });
    });
    return () => setTerminalFileCallback(null);
  }, [w.target]);

  // Publish where the pane body starts as --detail-header-h so the
  // (absolutely positioned, kept-mounted) transcript host can sit exactly below
  // the pane header and the tab bar, stacked (classic) or side by side (lean):
  // the tab bar carries the Transcript/Terminal toggle, so covering it in
  // transcript mode would leave no way back to the terminal. The header
  // flex-wraps (PR/branch/model chips), so its height is dynamic — a
  // ResizeObserver keeps the offset correct instead of a magic constant.
  useEffect(() => {
    const el = document.getElementById("detail-pane-header");
    const bar = document.getElementById("detail-tab-bar");
    const body = document.querySelector("#detail-pane > .detail-pane-body");
    const detail = document.getElementById("detail");
    if (!el || !detail) return;
    const apply = () => detail.style.setProperty("--detail-header-h", `${body.offsetTop}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    if (bar) ro.observe(bar);
    return () => ro.disconnect();
  }, [w.target]);

  // Switching to terminal mode un-hides the xterm; pin it to the live bottom
  // (it otherwise shows wherever it was last scrolled — often the top).
  useEffect(() => {
    if (mode !== "terminal") return;
    const r = requestAnimationFrame(() => requestAnimationFrame(scrollTerminalToBottom));
    return () => cancelAnimationFrame(r);
  }, [mode]);

  // Show the scroll-to-bottom button only when scrolled up. Poll the terminal's
  // position while it's the visible mode (cheap buffer read; ~instant feel).
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    if (mode !== "terminal") return;
    const tick = () => setAtBottom(isTerminalAtBottom());
    tick();
    const h = setInterval(tick, 250);
    return () => clearInterval(h);
  }, [mode, w.pid]);

  // Working → (idle | done) transition pulse for Claude panes. The server
  // refines idle → done when there's an unacknowledged completion stamp
  // (window_view.py:120-121), so the visible-to-client transition is
  // almost always working → done. Watching both is correct.
  const prevPane = useRef({ pid: w.pid, state: w.state });
  useEffect(() => {
    const samePane = prevPane.current.pid === w.pid;
    const wasWorking = prevPane.current.state === "working";
    const isFinished = w.state === "idle" || w.state === "done";
    if (samePane && wasWorking && isFinished && w.agent) {
      const el = document.getElementById("detail-xterm");
      if (el) {
        el.classList.add("bell-pulse");
        setTimeout(() => el.classList.remove("bell-pulse"), 400);
      }
    }
    prevPane.current = { pid: w.pid, state: w.state };
  }, [w.pid, w.state, w.agent]);

  const tabs = paneTabs.value[w.pid] || [];
  const activeTab = paneActiveTab.value[w.pid] || "pane";
  const paneTabActive = activeTab === "pane";
  // Label the pane tab with the window name (auto-rename target). Same
  // fallback the rail rows use (RailRows.jsx).
  // The pane tab says WHERE the pane is (its track: the repo, or the goal),
  // not what the window is called — the rail row already shows the name,
  // and a strip of AI-minted titles reads as noise next to the file tabs.
  const label = w.track_name || paneLabel(w);

  return (
    <div id="detail-pane" class="detail-pane">
      <PaneHeader w={w} />
      <PaneRecoveryBar w={w} />
      <div id="detail-tab-bar" class="detail-tab-bar">
        <TabStrip pid={w.pid} paneLabel={label} />
        {w.agent === "claude" && (
          <ModeToggle mode={mode} onMode={(next) => { track("view.switch", { view: next }); setDetailMode(w.pid, next); }} />
        )}
      </div>
      <div class="detail-pane-body">
        <div class="detail-term-host" style={paneTabActive && mode === "terminal" ? "display:contents" : "display:none"}>
          <Terminal
            key={w.pid}
            id="detail-xterm"
            class="detail-xterm"
            target={w.pane_id}
            agent={w.agent}
            onPaste={handleDetailPaste}
          />
        </div>
        {/* Changes stays mounted alongside the terminal so scroll position and
            scope choice survive tab switches, same as the preview tabs. */}
        <div
          class="detail-changes-host"
          style={activeTab === "changes" ? "display:contents" : "display:none"}
        >
          <ChangesTab
            target={w.target}
            active={activeTab === "changes"}
            gitSig={w.git || ""}
          />
        </div>
        {/* Each opened file preview tab stays mounted; CSS-hidden when
            inactive so switching is instant and per-tab CM state survives.
            Keyed by path so re-opening the same file finds its existing
            mounted instance. */}
        {tabs.map((t) => {
          const tabKey = `file:${t.path}`;
          const shown = activeTab === tabKey;
          return (
            <div
              key={tabKey}
              class="detail-preview-host"
              style={shown ? "display:contents" : "display:none"}
            >
              <PreviewTab entry={t} active={shown} />
            </div>
          );
        })}
        {/* Keyed on pid (not target) so switching panes wipes paneData while
            tmux window renumbering never unmounts the Inspector or drops
            unsaved Notes text. SidePanel takes `target`, NOT `w`. */}
        {/* Unmounted, not CSS-hidden, while the context column is toggled off:
            that also stops its 1.5s /api/pane poll. */}
        {!sideHidden.value && <SidePanel key={w.pid} target={w.target} />}
        {!sideHidden.value && <ResizeHandle which="side" />}
      </div>
      {paneTabActive && mode === "terminal" && !atBottom && (
        <button
          type="button"
          class="term-scroll-bottom"
          aria-label="Scroll to latest"
          title="Scroll to latest"
          onClick={scrollTerminalToBottom}
        >
          ⤓
        </button>
      )}
      {paneTabActive && mode === "terminal" && <TerminalSearch />}
    </div>
  );
}

export async function restoreTmuxSessions() {
  const res = await apiCall("restore sessions", "/api/tmux/restore", { method: "POST" });
  if (!res) return null;
  if (res.status === "started") {
    showToast("tmux started — restoring sessions…", "good", 4000);
  }
  await poll();
  return res;
}

function RestoreTmuxButton({ id, className = "" }) {
  const [busy, setBusy] = useState(false);
  async function onRestore() {
    setBusy(true);
    try {
      await restoreTmuxSessions();
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      id={id}
      class={`detail-recovery-btn is-primary${className ? ` ${className}` : ""}`}
      disabled={busy}
      onClick={onRestore}
    >
      {busy ? "Restoring…" : "Restore sessions"}
    </button>
  );
}

function TmuxStoppedBanner() {
  const savedAt = tmuxLastSaveAt.value;
  return (
    <div class="detail-recovery-bar is-warn detail-tmux-banner">
      <span class="detail-recovery-msg">
        {/* role="alert" sits on the static headline only so the ticking
            relTime(savedAt) and button label don't re-announce every poll. */}
        <strong role="alert">tmux is not running</strong>
        {savedAt ? ` — last save ${relTime(savedAt)} ago` : ""}
      </span>
      <span class="detail-recovery-actions">
        <RestoreTmuxButton />
      </span>
    </div>
  );
}

function EmptyDetail() {
  if (!tmuxRunning.value) {
    const savedAt = tmuxLastSaveAt.value;
    return (
      <div id="detail-empty" class="detail-empty">
        <div class="detail-empty-card detail-tmux-stopped">
          <p class="detail-tmux-title" role="alert">tmux is not running</p>
          <p class="detail-tmux-sub">
            {savedAt
              ? `Last save ${relTime(savedAt)} ago. Start tmux to restore your sessions.`
              : "Start tmux to restore saved sessions or open new ones."}
          </p>
          <RestoreTmuxButton id="tmux-restore-btn" className="detail-tmux-restore-btn" />
        </div>
      </div>
    );
  }
  // Markup matches vanilla detail.js:showEmpty verbatim, incl. the
  // #detail-empty-add button. It opens the unified open omnibox via the same
  // window bridge the +new header button uses (registered by OpenOmnibox when
  // the overlays surface is mounted; a no-op if it isn't).
  return (
    <div id="detail-empty" class="detail-empty">
      <div class="detail-empty-card">
        <p>
          Select a pane on the left, or{" "}
          <button id="detail-empty-add" onClick={() => window.__periscopeOpenOmnibox?.()}>
            + open
          </button>{" "}
          to add one.
        </p>
      </div>
    </div>
  );
}

export function Detail() {
  const sel = railSelection.value;       // string highlight-key, or null
  const ws = windows.value || [];        // read so Detail re-renders each poll

  const isPane = !!sel && sel.startsWith("pane:");
  const isReview = !!sel && sel.startsWith("review:");
  const isQueue = sel === "reviews";
  const isHistory = sel === "history:all" || sel === "history:closed";
  const isArchived = !!sel && sel.startsWith("archived:");
  const archivedTarget = (() => {
    if (!isArchived) return null;
    const rest = sel.slice("archived:".length);
    if (rest.startsWith("closed:")) return { fromTab: "closed", sessionId: rest.slice("closed:".length) };
    if (rest.startsWith("all:")) return { fromTab: "all", sessionId: rest.slice("all:".length) };
    return { fromTab: "all", sessionId: rest };
  })();
  let reviewRow = null;
  if (isReview) {
    const [repo, slug] = (() => { const k = sel.slice("review:".length); const i = k.indexOf("/"); return i < 0 ? [k, ""] : [k.slice(0, i), k.slice(i + 1)]; })();
    reviewRow = (reviews.value || []).find((r) => r.repo === repo && r.slug === slug) || null;
  }
  // A review, queue, history, or archived selection has no live pane: paste/poll
  // targets must not keep pointing at the previously selected one.
  useEffect(() => { if (isReview || isQueue || isHistory || isArchived) activeTarget.value = null; }, [sel]);

  const paneW = isPane ? lookupWindow(sel.slice("pane:".length)) : null;

  // Keep every opened Claude transcript mounted (CSS-hidden when not active) so
  // scroll position + expanded segments survive pane switches. Pruned to pids still live in /api/state.
  const openedTr = useRef(new Set());
  if (isPane && paneW?.agent === "claude") openedTr.current.add(paneW.pid);
  const livePids = new Set(ws.map((x) => x.pid));
  const selMode = computeMode(paneW);
  for (const pid of [...openedTr.current]) {
    const isSelected = isPane && paneW?.pid === pid;
    if (!isSelected && !livePids.has(pid)) {
      openedTr.current.delete(pid);
      // Evict from the shared transcript store to bound memory across
      // long sessions where many panes have been opened.
      if (paneTranscript.value[pid]) {
        const { [pid]: _drop, ...rest } = paneTranscript.value;
        paneTranscript.value = rest;
      }
    }
  }
  const trPids = [...openedTr.current];

  const showingEmpty = !sel || (isPane && !paneW) || (isReview && reviews.value !== null && !reviewRow);

  return (
    <section id="detail">
      {!tmuxRunning.value && !showingEmpty && <TmuxStoppedBanner />}
      {showingEmpty ? (
        <EmptyDetail />
      ) : isPane ? (
        <PaneDetail w={paneW} />
      ) : isQueue ? (
        <ReviewsQueue />
      ) : isHistory ? (
        <HistoryView tab={sel === "history:closed" ? "closed" : "all"} />
      ) : isArchived ? (
        <ArchivedSessionDetail key={sel} sessionId={archivedTarget.sessionId} fromTab={archivedTarget.fromTab} />
      ) : isReview ? (
        reviews.value === null ? (
          <div class="wt-empty">loading…</div>
        ) : (
          <Walkthrough key={`${reviewRow.repo}/${reviewRow.branch}`} repo={reviewRow.repo} branch={reviewRow.branch} pr={reviewRow.pr}
            sig={`${reviewRow.walkthrough?.head}|${reviewRow.walkthrough?.stale_by}|${reviewRow.unresolved}|${reviewRow.comments}`} />
        )
      ) : null}
      {trPids.map((pid) => {
        const tw = lookupWindow(pid);
        const isSelected = isPane && paneW?.pid === pid;
        // Transcript host visibility is gated on the "pane" tab being
        // active too — switching to a file preview tab must hide the
        // transcript along with the terminal.
        const paneTabActive = (paneActiveTab.value[pid] || "pane") === "pane";
        const shown = isSelected && paneTabActive && selMode === "transcript";
        return (
          <div key={`tr:${pid}`} class="detail-transcript-host"
               style={shown ? "display:flex" : "display:none"}>
            <TranscriptView target={tw?.target} pid={pid} selected={isSelected}
                            state={tw?.state} waitingFor={tw?.waiting_for}
                            spinner={tw?.spinner} />
          </div>
        );
      })}
    </section>
  );
}
