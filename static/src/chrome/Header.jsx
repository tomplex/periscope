// The unified 44px single-bar dashboard header (Version A).
// Collapses the old 2-row header + 3-row spawn-pin matrix into one balanced
// strip; the critter is at the bottom of #rail. Preserves every modal-trigger DOM
// id (#history-link, #cleanup-btn, #settings-btn, #open-commands, #counts).
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { useMenuKeys } from "../hooks/useMenuKeys.js";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { openShortcutsModal } from "../overlays/ShortcutsModal.jsx";
import { unresolvedTotal } from "../review/walkthrough.js";
import { selectHistory, selectReviewsQueue } from "../split/alertFeed.js";
import { isStateUnknown } from "../split/attention.js";
import { railHidden } from "../split/panels.js";
import { alerts, closedPanes, lastStateAt, railSelection, reviews, windows } from "../store.js";
import { formatFreshness } from "../util.js";
import { ConnectionCue } from "./ConnectionCue.jsx";
import { FilterBar } from "./FilterBar.jsx";
import { Icon } from "./Icons.jsx";
import { PanelToggles } from "./PanelToggles.jsx";
import { PeriscopeMark } from "./PeriscopeMark.jsx";
import { Tamagotchi } from "./Tamagotchi.jsx";
import { TopbarPills } from "./TopbarPills.jsx";

function Dropdown({ id, toggleClass, toggleLabel, ariaLabel, title, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  usePopoverDismiss(ref, open, close);
  useMenuKeys(ref, open, close);
  return (
    <div class="tb-dd" ref={ref}>
      <button
        type="button"
        class={toggleClass}
        id={id}
        aria-haspopup="menu"
        aria-expanded={open ? "true" : "false"}
        aria-label={ariaLabel}
        title={title}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {toggleLabel}
      </button>
      <div class="tb-dd-menu" role="menu" hidden={!open} onClick={() => setOpen(false)}>
        {children}
      </div>
    </div>
  );
}

export function countsTitle(total, needsInput, working, done, unknown, lastAtMs, nowMs = Date.now()) {
  const fresh = lastAtMs ? ` · ${formatFreshness(lastAtMs, nowMs)}` : "";
  return `${total} panes (${needsInput} needs input, ${working} working, ${done} done${unknown > 0 ? `, ${unknown} unknown` : ""})${fresh}`;
}

function Counts() {
  // Don't flash "0 windows" before the first /api/state arrives.
  if (alerts.value === null && windows.value.length === 0) return <span id="counts" />;
  const ws = windows.value;
  const total = ws.length;
  const needsInput = ws.filter((w) => w.state === "needs-input").length;
  const working = ws.filter((w) => w.state === "working").length;
  const done = ws.filter((w) => w.state === "done").length;
  const unknown = ws.filter(isStateUnknown).length;
  const buildTitle = () => countsTitle(total, needsInput, working, done, unknown, lastStateAt.value);
  const refreshTitle = (e) => { e.currentTarget.title = buildTitle(); };
  const Sep = () => <span class="count-sep">·</span>;
  return (
    <span
      id="counts"
      title={buildTitle()}
      onPointerEnter={refreshTitle}
      onFocus={refreshTitle}
    >
      <span>
        <b>{total}</b>
      </span>
      {needsInput > 0 && (
        <>
          {" "}
          <Sep /> <span class="count-needs">{needsInput} needs</span>
        </>
      )}
      {working > 0 && (
        <>
          {" "}
          <Sep /> <span class="count-working">{working} working</span>
        </>
      )}
      {done > 0 && (
        <>
          {" "}
          <Sep /> <span class="count-done">{done} done</span>
        </>
      )}
      {unknown > 0 && (
        <>
          {" "}
          <Sep /> <span class="count-unknown">{unknown} unknown</span>
        </>
      )}
    </span>
  );
}

export function Header() {
  const headerRef = useRef(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () =>
      document.documentElement.style.setProperty("--header-h", `${el.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <header class="periscope-header is-unified" ref={headerRef}>
      <nav class="topbar unified-topbar" id="filters" aria-label="Dashboard controls">
        <div class="unified-group unified-left">
          <span class="brand">
            <PeriscopeMark />periscope<i class="brand-cursor"></i>
          </span>
          <PanelToggles />
          <button
            type="button"
            class="filter-btn is-action unified-omni-btn"
            id="new-open-btn"
            title="Jump to an open pane or open a repo, worktree, or PR (⌘K)"
            onClick={() => window.__periscopeOpenOmnibox?.()}
          >
            <span>Jump or open…</span>
            <span class="ps-kbd">⌘K</span>
          </button>
          <FilterBar />
          <div class="meta">
            <Counts />
            <ConnectionCue />
          </div>
        </div>

        <div class="unified-group unified-right">
          <TopbarPills />
          <button
            type="button"
            class={`filter-btn is-action${railSelection.value?.startsWith("history:") || railSelection.value?.startsWith("archived:") ? " is-active" : ""}`}
            id="history-btn"
            title="Past sessions and idle-closed panes (⌘/)"
            onClick={() => selectHistory((closedPanes.value?.length || 0) > 0 ? "closed" : "all")}
          >
            <Icon name="history" /> history{(closedPanes.value?.length || 0) > 0 ? <span class="rail-closed-badge">{closedPanes.value.length}</span> : null}
          </button>
          <button
            type="button"
            class="filter-btn is-action"
            id="reviews-btn"
            title="Open branches, walkthroughs, and review comments"
            onClick={selectReviewsQueue}
          >
            ◉ reviews{unresolvedTotal(reviews.value) ? <span class="rail-review-badge">{unresolvedTotal(reviews.value)}</span> : null}
          </button>
          <Dropdown
            id="more-dd-toggle"
            toggleClass="filter-btn is-action tb-dd-toggle"
            toggleLabel="⋯"
            ariaLabel="More actions"
            title="History, cleanup, settings, and commands"
          >
            <button
              type="button"
              class="tb-dd-item"
              role="menuitem"
              id="history-link"
              title="Search conversation history (⌘/)"
              onClick={() => selectHistory("all")}
            >
              <Icon name="history" /> history <span class="ps-kbd" style="margin-left:auto">⌘/</span>
            </button>
            <button
              type="button"
              id="cleanup-btn"
              class="tb-dd-item"
              role="menuitem"
              title="Archive worktrees with merged PRs, deleted branches, or idle activity"
            >
              <Icon name="cleanup" /> cleanup
            </button>
            <button type="button" id="settings-btn" class="tb-dd-item" role="menuitem" title="Preferences and configuration">
              <Icon name="settings" /> settings
            </button>
            <button
              type="button"
              id="open-commands"
              class="tb-dd-item"
              role="menuitem"
              title="Edit custom shell and agent commands offered in New tab"
            >
              <Icon name="commands" /> commands
            </button>
            <button
              type="button"
              class="tb-dd-item"
              role="menuitem"
              title="Show keyboard shortcuts (?)"
              onClick={openShortcutsModal}
            >
              <Icon name="shortcuts" /> shortcuts <span class="ps-kbd" style="margin-left:auto">?</span>
            </button>
          </Dropdown>
          {/* Fallback compact critter only when the rail is hidden via ⌘B, so
              what other panes want stays one click away. */}
          {railHidden.value && (
            <div class="header-critter-fallback">
              <Tamagotchi />
            </div>
          )}
        </div>
      </nav>
    </header>
  );
}
