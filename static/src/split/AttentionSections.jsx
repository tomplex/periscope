// The rail's attention zone. Three mount points (see <Rail>):
//   <NextQueue>       — what wants you, in the agent's words, under the sonar strip.
//   <PinnedSection>   — the panes you pinned, above the tree.
//   <ActivitySection> — the low-signal ACTIVITY log, rendered BELOW the tree.
// Reads the windows + alertItems signals through the pure transforms in
// attention.js. Out-of-tree rows use `attn-row` classes (NOT child-row) so they
// never enter the tree's connector-adjacency CSS.
import { useEffect, useRef, useState } from "preact/hooks";
import { nextWords } from "../notify/copy.js";
import * as prefs from "../prefs.js";
import { dismissedNeedsPids, dismissedReadyPids, windows } from "../store.js";
import { AGENT_META, paneLabel, relTime, shortestUniqueSuffix } from "../util.js";
import { alertItems, dismissalFor, markDoneCardsSeen, openNextEntry, revealPane, selectPane } from "./alertFeed.js";
import { buildActivity, prunedStateDismissals, waitTier } from "./attention.js";
import { SectionHeader } from "./SectionHeader.jsx";
import { isPaneMenuOpen, shownTabColour, tabColourClass } from "./PaneMenu.jsx";

// Cards shown before the rest fold into "+N".
const NEXT_SHOWN = 3;

// Toggle takes the section's already-computed current state so the inverted
// Activity default lives at exactly one place (the read site), not here.
function toggle(key, currentlyCollapsed) {
  prefs.setRailCollapsedKey(key, !currentlyCollapsed);
}

// A pane that has closed since its event fired has only the event's names.
function entryName(e) {
  return e.w ? paneLabel(e.w) : e.row?.name || e.row?.session || "a closed pane";
}

// The whole card opens its pane on click; the name is the button a keyboard or
// screen reader reaches (a role=button card would hide its × and ⋯ from them),
// and its click bubbles to the card's.
function NextCard({ e, blip, track, nowS, selected, onOpen, onDismiss, onContextMenu, onOpenMenu }) {
  const { lead, code, reason } = nextWords(e);
  const meta = AGENT_META[e.w?.agent] || AGENT_META.claude;
  const label = entryName(e);
  const menuOpen = Boolean(e.w && isPaneMenuOpen(e.w.pid));
  return (
    <div
      class={`next-card pane-blip-${blip}${selected ? " selected" : ""}${tabColourClass(e.w && shownTabColour(e.w.pid))}${menuOpen ? " is-menu-open" : ""}`}
      onClick={onOpen}
      onContextMenu={onContextMenu}
    >
      <span class="pane-stripe" aria-hidden="true"></span>
      <div class="next-head">
        <span class={`rail-icon ${meta.className}`} title={meta.label}>{meta.glyph}</span>
        <button
          class="next-name"
          aria-current={selected ? "true" : undefined}
          aria-label={`${label}, ${reason}: ${lead}${code ? ` ${code}` : ""}`}
        >
          {label}
        </button>
        {e.since ? (
          <span class={`rail-age${e.kind === "asks" ? ` wait-${waitTier(e.since, nowS)}` : ""}`}>{relTime(e.since)}</span>
        ) : null}
        {onOpenMenu && (
          <button
            type="button"
            class="rail-more"
            aria-label={`More actions for ${label}`}
            title="more: color, move account, freeze name, editor"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(ev) => { ev.stopPropagation(); onOpenMenu(ev.currentTarget.getBoundingClientRect()); }}
          >⋯</button>
        )}
        {onDismiss && (
          <button
            class="next-x"
            title={e.kind === "done" ? "mark seen without opening it" : "dismiss"}
            aria-label={e.kind === "done" ? `mark ${label} seen` : `dismiss ${label}`}
            onClick={(ev) => { ev.stopPropagation(); onDismiss(ev); }}
          >×</button>
        )}
      </div>
      <div class="next-words" title={code ? `${lead} ${code}` : lead}>
        {lead}{code && <> <code class="next-code">{code}</code></>}
      </div>
      <div class="next-meta">
        <span class="next-track">{track}</span>
        <span aria-hidden="true">·</span>
        <span class={`next-why why-${e.kind}`}>{reason}</span>
      </div>
    </div>
  );
}

// What wants you, under the sonar strip. `entries` / `stale` come from the
// rail's single useFrozenRows call so Next and the tree below always agree on
// which panes are hoisted during a layout freeze. `blipOf` / `trackOf` are the
// rail's, so a card's stripe matches its blip and its row.
export function NextQueue({ entries, stale, collapsed, onToggle, blipOf, trackOf, selectedKey, onPaneMenu, onPaneMenuAt }) {
  const live = windows.value || [];
  const nowS = Math.floor(Date.now() / 1000);
  const [showAll, setShowAll] = useState(false);
  const section = useRef(null);
  // Where focus goes once a card whose × had keyboard focus is gone: the
  // card that took its place, else the one above, else the title row.
  const refocusAt = useRef(null);
  useEffect(() => {
    if (refocusAt.current == null || !section.current) return;
    const names = section.current.querySelectorAll(".next-name");
    (names[Math.min(refocusAt.current, names.length - 1)] || section.current.querySelector(".next-title-row")).focus();
    refocusAt.current = null;
  });

  // Prune episode-scoped dismissals for panes that have left the relevant
  // state, so the next question/completion re-surfaces. Runs after render
  // (no signal write during it).
  useEffect(() => {
    const nextNeeds = prunedStateDismissals(dismissedNeedsPids.value, live, "needs-input");
    if (nextNeeds.size !== dismissedNeedsPids.value.size) dismissedNeedsPids.value = nextNeeds;
    const nextReady = prunedStateDismissals(dismissedReadyPids.value, live, "done");
    if (nextReady.size !== dismissedReadyPids.value.size) dismissedReadyPids.value = nextReady;
  }, [windows.value]);

  function dismissFor(e, at) {
    const dismiss = dismissalFor(e);
    return dismiss && ((ev) => {
      if (ev.currentTarget.matches(":focus-visible")) refocusAt.current = at;
      dismiss();
    });
  }

  // Collapsed from its title, as Pinned and Activity are; the lean blip column's
  // next group reads the same key. The title row stays: count, ⌘J, mark all seen.
  const shown = collapsed ? [] : showAll ? entries : entries.slice(0, NEXT_SHOWN);
  const folded = collapsed ? [] : entries.slice(NEXT_SHOWN);
  // The cards on screen, folded ones included; a pane that finished while the
  // queue was held hasn't been seen. One card's × already does this.
  const done = entries.filter((e) => e.kind === "done");
  return (
    <section class="next" aria-label="what wants you" ref={section}>
      <div class="next-title-row" tabIndex={-1}>
        <button type="button" class="next-title" aria-expanded={!collapsed}
                title={collapsed ? "show what wants you" : "hide the cards"} onClick={onToggle}>
          <span class="next-chev" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>Next
        </button>
        {entries.length > 0 && <span class={`next-count count-${entries[0].kind}`}>{entries.length}</span>}
        {done.length > 1 && (
          <button
            class="next-all-seen"
            title={`mark all ${done.length} finished cards seen without opening them`}
            onClick={(ev) => {
              if (ev.currentTarget.matches(":focus-visible")) refocusAt.current = 0;
              markDoneCardsSeen(done);
            }}
          >mark all seen</button>
        )}
        {/* Say so when the freeze is actually withholding something: a rail
            that quietly stops updating is worse than one that moves. In the
            title row, so the hint can't push down the cards it holds. */}
        <span class="next-hint">
          {stale ? <span class="attn-frozen" title="Move the pointer out of the rail to apply">updates paused</span>
            : entries.length > 0 ? <>open next <kbd class="ps-kbd">⌘J</kbd></> : "nothing wants you"}
        </span>
      </div>
      {shown.map((e, at) => (
        <NextCard
          key={e.key}
          e={e}
          blip={e.w ? blipOf(e.w) : e.kind}
          track={e.w ? trackOf(e.w) : e.row?.session || ""}
          nowS={nowS}
          selected={Boolean(e.w && selectedKey === `pane:${e.w.pid}`)}
          onOpen={() => openNextEntry(e)}
          onDismiss={dismissFor(e, at)}
          onContextMenu={e.w ? (ev) => onPaneMenu(e.w, ev) : undefined}
          onOpenMenu={e.w ? (rect) => onPaneMenuAt(e.w, rect) : undefined}
        />
      ))}
      {folded.length > 0 && (
        <button class="next-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? "show fewer" : (
            <>
              <span class="next-more-n">+{folded.length}</span>
              <span class="next-more-list">{folded.map((e) => `${entryName(e)} ${nextWords(e).reason}`).join(" · ")}</span>
            </>
          )}
        </button>
      )}
    </section>
  );
}

// The panes you pinned, above the tree. `pinned` is pre-filtered by <Rail> so
// panes already shown in Next aren't duplicated here.
export function PinnedSection({ pinned, collapsed, onToggle, blipOf, trackOf, selectedKey, onPaneMenu, onPaneMenuAt }) {
  if (!pinned.length) return null;
  return (
    <>
      <SectionHeader
        icon="★" label="PINNED" count={pinned.length}
        collapsed={collapsed}
        onToggle={onToggle}
      />
      {!collapsed && pinned.map((w) => {
        const sel = selectedKey === `pane:${w.pid}`;
        const label = paneLabel(w);
        const menuOpen = isPaneMenuOpen(w.pid);
        return (
          <div
            key={`pin:${w.pid}`}
            class={`rail-row attn-row attn-pinned${sel ? " selected" : ""}${tabColourClass(shownTabColour(w.pid))}${menuOpen ? " is-menu-open" : ""}`}
            role="treeitem"
            aria-selected={sel}
            aria-current={sel ? "true" : undefined}
            tabIndex={0}
            onClick={() => selectPane(w)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                selectPane(w);
              }
            }}
            onContextMenu={(e) => onPaneMenu(w, e)}
          >
            <span class={`blip blip-${blipOf(w)}`} aria-hidden="true"></span>
            <span class="attn-label">{label}</span>
            <span class="attn-reason">{trackOf(w)}</span>
            <button
              type="button"
              class="rail-more"
              aria-label={`More actions for ${label}`}
              title="more: color, move account, freeze name, editor"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(e) => { e.stopPropagation(); onPaneMenuAt(w, e.currentTarget.getBoundingClientRect()); }}
            >⋯</button>
          </div>
        );
      })}
    </>
  );
}

// ACTIVITY — bottom of the rail, below the project tree. Default collapsed.
export function ActivitySection() {
  prefs.prefsSignal.value;
  const items = alertItems.value || [];
  const collapsed = prefs.getRailCollapsed();
  // Suffix-shortener over every live session name, so a label only grows a
  // segment when it would actually collide with another open session.
  const sessions = [...new Set((windows.value || []).map((w) => w.session).filter(Boolean))];

  const activity = buildActivity(items);
  const activityCollapsed = collapsed["sec:activity"] !== false;  // absent → collapsed

  return (
    <>
      <SectionHeader
        label="ACTIVITY" count={activity.length || null}
        collapsed={activityCollapsed}
        onToggle={() => toggle("sec:activity", activityCollapsed)}
      />
      {!activityCollapsed && activity.map((r) => (
        <div
          key={`act:${r.id}`}
          class={`rail-row attn-row attn-activity attn-${r.kind}`}
          role="treeitem"
          tabIndex={0}
          onClick={() => revealPane(r.target)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              revealPane(r.target);
            }
          }}
        >
          <span class="attn-ico">{r.kind === "done" ? "✓" : "•"}</span>
          <span class="attn-label">{`${shortestUniqueSuffix(r.session || "", sessions)} · ${r.name || ""}`}</span>
          <span class="attn-reason">{relTime(r.ts)}</span>
        </div>
      ))}
    </>
  );
}
