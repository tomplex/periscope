// The lean layout's navigator (/?layout=lean): every pane as a tile, grouped by
// track, and what wants you on top. Narrow, a tile is its blip. Wide, it shows
// the name, the working directory, then the branch, diff stats and PR; the critter
// fills the column. Hovering or focusing either shows the full card, with the
// narrator line. A tile takes its pane's tab colour, a right-click opens the
// pane menu, and a double-click on a wide tile's name renames the pane. The full rail slides out over the terminal (⌘B or the cursor).
// The ⋯ popover at the foot holds the topbar, + new, reviews, history, cleanup,
// settings and commands; the state filter and the counts are not in lean.
import { effect } from "@preact/signals";
import { useCallback, useEffect, useId, useRef, useState } from "preact/hooks";
import { ConnectionCue } from "../chrome/ConnectionCue.jsx";
import { Icon } from "../chrome/Icons.jsx";
import { NotifyPausedPill } from "../chrome/NotifyPausedPill.jsx";
import { PanelIcon } from "../chrome/PanelToggles.jsx";
import { PeriscopeMark } from "../chrome/PeriscopeMark.jsx";
import { Tamagotchi } from "../chrome/Tamagotchi.jsx";
import { TopbarPills } from "../chrome/TopbarPills.jsx";
import { updatePopoverOpen } from "../chrome/UpdatePill.jsx";
import { usageExpanded } from "../chrome/UsagePill.jsx";
import { useEscape } from "../hooks/useEscape.js";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { nextWords } from "../notify/copy.js";
import { openShortcutsModal } from "../overlays/ShortcutsModal.jsx";
import * as prefs from "../prefs.js";
import { unresolvedTotal } from "../review/walkthrough.js";
import { lastStateAt, projects, railSelection, reviews, tmuxRunning, tracks, windows, workspaces, closedPanes } from "../store.js";
import { formatFreshness, paneLabel, prStateMeta, prUrl, relTime } from "../util.js";
import {
  attnCursorKey,
  clearReplyFocusRequest,
  flyoutAt,
  highlightCount,
  nextEntries,
  openNextEntry,
  replyFocusRequest,
  selectHistory,
  selectPane,
  selectReviewsQueue,
  waitingSince,
} from "./alertFeed.js";
import { NextAge, NextWords } from "./AttentionSections.jsx";
import { cardActionKind, paneBlip } from "./attention.js";
import { freezeLatch, useFrozenRows } from "./layoutFreeze.js";
import { linearTicket } from "./linearTicket.js";
import { PaneInlineActions } from "./PaneInlineActions.jsx";
import { openPaneMenuAtEvent, shownTabColour, tabColourClass } from "./PaneMenu.jsx";
import { closeLeanRail, railHidden, sideHidden, togglePanel } from "./panels.js";
import { closePane, openLauncher, paneMenuActions, renamePane } from "./Rail.jsx";
import { PrChipText, RenameInput } from "./RailRows.jsx";
import { mergeLiveAndPrefs, sonarRows, tildify } from "./railTree.js";
import { blipWords } from "./SonarStrip.jsx";

// The branch, its diff stats against HEAD (git_pr's "+adds -dels ?new", then *
// when ahead) and the PR, each unless the tile's `fields` turn it off (the
// flyout passes none). Nothing without a branch: the pane is not in a repo.
function GitLine({ w, fields }) {
  if (!w.branch) return null;
  const on = (key) => !fields || fields[key];
  const pr = prStateMeta(w.pr_state);
  return (
    <span class="blip-col-git">
      {on("branch") && <span class="blip-col-branch">{w.branch}</span>}
      {on("changes") && w.git && w.git !== "clean" && <span>{w.git}</span>}
      {on("pr") && w.pr && <span class={`pane-pill pane-pill-pr ${pr.cls}`}><PrChipText w={w} /></span>}
    </span>
  );
}

// Hover / focus state machine for the lean column's flyout, extracted so its
// WebKit blur, pointer-hijack, 150ms leave timer, focus restoration, and scoped
// onActed guards unit-test without a browser.
export function createFlyoutController({
  getFlyEl,
  getActiveEl = () => (typeof document !== "undefined" ? document.activeElement : null),
  getFlyAt,
  setFlyAt,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  let hovered = false;
  let timer = 0;
  let triggerEl = null;

  const hasFocus = () => {
    const el = getFlyEl();
    const act = getActiveEl();
    return !!(el && act && el.contains(act));
  };

  const hide = () => {
    if (hasFocus()) return;
    clearTimeoutFn(timer);
    timer = setTimeoutFn(() => {
      if (!hasFocus()) {
        triggerEl = null;
        setFlyAt(null);
      }
    }, 150);
  };

  const close = ({ restoreFocus = false } = {}) => {
    hovered = false;
    clearTimeoutFn(timer);
    if (hasFocus()) getActiveEl()?.blur?.();
    const back = triggerEl;
    triggerEl = null;
    setFlyAt(null);
    if (restoreFocus && back?.isConnected) back.focus?.();
  };

  return {
    hasFocus,
    show: (at, { fromPointer = false } = {}) => {
      if (fromPointer && hasFocus()) return;
      clearTimeoutFn(timer);
      if (at?.trigger) triggerEl = at.trigger;
      setFlyAt({ key: at.key, rect: at.rect });
    },
    keep: () => clearTimeoutFn(timer),
    enter: () => {
      hovered = true;
      clearTimeoutFn(timer);
    },
    leave: () => {
      hovered = false;
      hide();
    },
    blur: (relatedTarget) => {
      if (hovered) return;
      if (relatedTarget && getFlyEl()?.contains(relatedTarget)) return;
      hide();
    },
    hide,
    close,
    acted: (key, { fromKeyboard = false } = {}) => {
      if (getFlyAt()?.key !== key) return;
      close({ restoreFocus: fromKeyboard });
    },
  };
}

// `tile`: { key, w, blip, words, narration, open, entry? }.
function Tile({ tile, isSel, isAttnActive, wide, fly, flyout }) {
  const { w, blip, words, narration } = tile;
  const narrationId = useId();
  const attnKey = tile.key.startsWith("next:") ? tile.entry?.key : undefined;
  // What the wide tile shows besides the name (Settings). In Next, the agent's
  // words replace the directory, the branch and its changes; the flyout has those.
  const fields = { ...prefs.getBlipTileFields(), ...(attnKey && { directory: false, branch: false, changes: false }) };
  const lin = wide && fields.linear && linearTicket(w);
  // A linkable PR leaves the git line for the links line: a click in the button selects the pane.
  const prHref = wide && fields.pr && w.pr && prUrl(w.repo_slug, w.pr);
  const prMeta = prStateMeta(w.pr_state);
  const colour = shownTabColour(w.pid);
  // A double-click on a wide tile's name renames the pane. The field can't sit
  // in a button, so the tile is a plain box while it is open.
  const [renaming, setRenaming] = useState(false);
  const doneRenaming = useCallback(() => setRenaming(false), []);
  const Box = renaming ? "div" : "button";
  const showAt = (fromPointer) => (e) => fly.show(
    { key: tile.key, rect: e.currentTarget.getBoundingClientRect(), trigger: e.currentTarget },
    { fromPointer },
  );
  const openMenu = (e) => {
    if (openPaneMenuAtEvent(w, e, paneMenuActions(w))) fly.close();
  };
  // What the wide tile and the flyout show, since a screen reader gets neither:
  // the facts as the name, the agent's words or the narrator line as the
  // description.
  const asksSince = tile.entry?.kind === "asks" && tile.entry.since;
  const label = [`${paneLabel(w)}: ${words}`, asksSince && `waiting ${relTime(asksSince)}`,
    tildify(w.cwd), w.branch, w.git !== "clean" && w.git, w.pr && `PR #${w.pr}`,
    colour && `color ${prefs.getTabColourName(colour)}`].filter(Boolean).join(", ");
  const button = (
    <Box type={renaming ? undefined : "button"} class={`blip-col-tile${isSel ? " is-selected" : ""}${isAttnActive ? " is-attn-active" : ""}${lin || prHref ? " has-links" : ""}${tabColourClass(colour)}`}
            data-attn-key={attnKey}
            onClick={renaming ? undefined : tile.open} onContextMenu={openMenu}
            aria-label={label} aria-describedby={narration ? narrationId : undefined} aria-current={isSel ? "true" : undefined}
            onPointerEnter={showAt(true)} onFocus={showAt(false)} onPointerLeave={fly.hide}
            onBlur={(e) => fly.blur(e.relatedTarget)}>
      <span class={`blip blip-${blip}`} aria-hidden="true"></span>
      {narration && <span id={narrationId} hidden>{narration}</span>}
      {wide && (
        <>
          {renaming
            ? <RenameInput label={paneLabel(w)} onCommit={(next) => renamePane(w, next)} onDone={doneRenaming} />
            : <span class="blip-col-tile-name" onDblClick={() => setRenaming(true)}>{paneLabel(w)}</span>}
          {attnKey && <NextAge e={tile.entry} />}
          {attnKey && <span class="blip-col-next-words"><NextWords {...nextWords(tile.entry)} /></span>}
          {blip === "unknown" && <span class="blip-col-unknown">state unknown</span>}
          {fields.directory && w.cwd && <span class="blip-col-dir"><bdi>{tildify(w.cwd)}</bdi></span>}
          <GitLine w={w} fields={prHref ? { ...fields, pr: false } : fields} />
        </>
      )}
    </Box>
  );
  // A narrow tile is too small to hold a second button; render the active
  // flyout directly after the button so Tab reaches its inline controls.
  if (!wide) {
    return flyout ? <>{button}{flyout}</> : button;
  }
  return (
    <div class="blip-col-tile-wrap">
      {button}
      {flyout}
      {/* Beside the tile's button, not in it: a link can't sit inside a button. */}
      {lin && <a class="blip-col-linear" href={lin.href} target="_blank" rel="noopener" title={lin.tip}>{lin.id}</a>}
      {prHref && (
        <a class={`blip-col-pr pane-pill-pr ${prMeta.cls}`} href={prHref} target="_blank" rel="noopener"
           title={`PR #${w.pr}${prMeta.suffix}`}><PrChipText w={w} /></a>
      )}
      {/* Not while renaming: it would sit over the end of the field. */}
      {!renaming && <button type="button" class="blip-col-close" title="kill this pane" aria-label={`Close ${paneLabel(w)}`}
                            onClick={() => closePane(w)}>×</button>}
    </div>
  );
}

// The hovered or focused tile's full card, beside the column: below the tile
// in the top half of the window, above it in the bottom half. For `asks` tiles,
// shows the verbatim question / permission summary and inline Allow / Deny /
// Reply controls; stays open while focus is inside it so moving the pointer
// mid-reply doesn't dismiss it.
export function Flyout({ tile, rect, fly, flyRef }) {
  const { w, words, narration, entry } = tile;
  const askWords = entry?.kind === "asks" ? nextWords(entry) : null;
  const interactive = !!cardActionKind(entry);
  const vh = typeof innerHeight === "number" ? innerHeight : 800;
  const place = rect.top < vh / 2 ? { top: `${rect.top - 6}px` } : { bottom: `${vh - rect.bottom - 6}px` };
  return (
    <section
      ref={flyRef}
      class="blip-fly"
      style={place}
      aria-hidden={interactive ? undefined : "true"}
      aria-label={paneLabel(w)}
      onPointerEnter={fly.enter}
      onPointerLeave={fly.leave}
      onFocusIn={fly.keep}
      onFocusOut={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget)) fly.blur(ev.relatedTarget); }}
    >
      <div class="blip-fly-name">{paneLabel(w)}</div>
      <div class="blip-fly-words">{words}</div>
      {w.cwd && <div class="blip-col-dir">{tildify(w.cwd)}</div>}
      <GitLine w={w} />
      {askWords ? (
        <div class="blip-fly-ask" title={askWords.code ? `${askWords.lead} ${askWords.code}` : askWords.lead}>
          <NextWords {...askWords} />
        </div>
      ) : (
        narration && <div class="blip-fly-narration">{narration}</div>
      )}
      {interactive && (
        <PaneInlineActions
          key={entry.key}
          e={entry}
          onOpen={() => { fly.close(); tile.open(); }}
          onActed={(info) => fly.acted(tile.key, info)}
        />
      )}
    </section>
  );
}

// `onToggle`: the label collapses the group (Next's, with the rail's Next).
// `onNew`: a track's + under its last tile, as the rail's track header has.
function Group({ label, isTrack, collapsed, onToggle, onNew, children }) {
  const cls = `blip-col-label${isTrack ? " is-track" : ""}`;
  return (
    <div class="blip-col-group">
      {onToggle
        ? <button type="button" class={cls} aria-expanded={!collapsed} title={collapsed ? `show ${label}` : `hide ${label}`}
                  onClick={onToggle}>{label}</button>
        : <span class={cls} title={label}>{label}</span>}
      <span class="blip-col-blips">
        {children}
        {onNew && <button type="button" class="blip-col-add" title={`new pane in ${label}`}
                          aria-label={`new pane in ${label}`} onClick={onNew}>+</button>}
      </span>
    </div>
  );
}

export function BlipColumn() {
  const live = windows.value;
  const selected = railSelection.value;
  const waiting = waitingSince.value;
  const nowS = Math.floor(Date.now() / 1000);
  const { trackOrder, tabsByTrack } = mergeLiveAndPrefs(live, projects.value, workspaces.value, {
    trackOrder: prefs.getTrackOrder(),
    tabsByTrack: prefs.getTabsByTrack(),
  }, tracks.value);
  // Next and every track's tiles hold still while you aim at the column, as
  // the rail's Next and strip do. The tracks freeze as one list, a row per
  // track and per pane, so a pane that joins an upper track pushes no tile down.
  const { rows: next, stale: nextStale } = useFrozenRows(nextEntries.value.filter((e) => e.w));
  const { rows: sonar } = useFrozenRows(sonarRows(trackOrder, tabsByTrack, live, tracks.value)
    .flatMap((t) => [{ key: t.id, t }, ...t.panes.map((w) => ({ key: `pane:${w.pid}`, w }))]));
  const railOpen = !railHidden.value;
  const sideOpen = !sideHidden.value;
  const wide = prefs.getBlipColumnWide();
  const nextCollapsed = prefs.getRailCollapsed()["sec:next"] === true;
  const narrator = (w) => w.status_rail || w.status_line;

  const nextSummary = (entry) => {
    const { lead, code } = nextWords(entry);
    return code ? `${lead} ${code}` : lead;
  };
  // A done entry's time is its notify(done) event's, as the rail's Next card shows.
  const nextTiles = next.map((e) => ({
    key: `next:${e.key}`, w: e.w, blip: e.kind, words: blipWords(e.w, e.kind, e.since),
    narration: nextSummary(e),
    open: () => openNextEntry(e), entry: e,
  }));
  // Hide panes shown in expanded Next from their track group so each pane
  // appears once. Computed from frozen `next` so a layout freeze never hides a
  // pane from both or duplicates it. Collapsing Next returns them to tracks.
  const hoistedInNext = nextCollapsed ? new Set() : new Set(next.map((e) => e.w.pid));
  const asksByPid = new Map(next.filter((e) => e.kind === "asks" && e.w?.pid).map((e) => [e.w.pid, e]));
  const groups = [];
  for (const { t, w } of sonar) {
    if (t) { groups.push({ ...t, tiles: [] }); continue; }
    if (hoistedInNext.has(w.pid)) continue;
    const blip = paneBlip(w, nowS, waiting.has(w.pid));
    const askEntry = blip === "asks" ? asksByPid.get(w.pid) || null : null;
    groups.at(-1).tiles.push({
      key: `pane:${w.pid}`, w, blip, words: blipWords(w, blip),
      narration: askEntry ? nextSummary(askEntry) : narrator(w),
      open: () => selectPane(w), entry: askEntry,
    });
  }

  // The card shows its tile's current data, and goes when the tile does. It
  // stays while the pointer crosses from the tile onto it or while focus sits
  // inside its inline controls, and Escape closes it (restoring focus to the
  // triggering tile when Escape came from inside the flyout). Not over the
  // open rail, whose rows say the same.
  const flyAt = flyoutAt.value;
  const flyRef = useRef(null);
  const flyCtrlRef = useRef(null);
  if (!flyCtrlRef.current) {
    flyCtrlRef.current = createFlyoutController({
      getFlyEl: () => flyRef.current,
      getFlyAt: () => flyoutAt.peek(),
      setFlyAt: (at) => { flyoutAt.value = at; },
    });
  }
  const fly = flyCtrlRef.current;
  const navRef = useRef(null);
  const cursorKey = attnCursorKey.value;
  const replyReq = replyFocusRequest.value;
  const flyTile = !railOpen && flyAt && [...(nextCollapsed ? [] : nextTiles), ...groups.flatMap((g) => g.tiles)].find((t) => t.key === flyAt.key);
  const flyoutFor = (t) => (flyTile && flyTile.key === t.key
    ? <Flyout key={t.key} tile={flyTile} rect={flyAt.rect} fly={fly} flyRef={flyRef} />
    : null);

  // Sync the keyboard attention cursor (`j`/`k`/`r`/`Esc`) with the lean
  // column: scroll the highlighted Next tile into view, move DOM focus to it
  // (when not handing focus to the reply input), and open its flyout so its
  // prompt and inline Allow/Deny/Reply controls stay reachable without a mouse.
  const prevCursorRef = useRef(null);
  useEffect(() => {
    const prev = prevCursorRef.current;
    prevCursorRef.current = cursorKey;
    if (railOpen) return;
    if (!cursorKey) {
      if (prev && flyoutAt.peek()?.key === `next:${prev}` && !fly.hasFocus()) fly.close();
      return;
    }
    if (nextCollapsed || !navRef.current) return;
    const tile = nextTiles.find((t) => t.entry.key === cursorKey);
    if (!tile) return;
    const el = [...navRef.current.querySelectorAll("[data-attn-key]")].find(
      (node) => node.dataset.attnKey === cursorKey,
    );
    if (!el) return;
    el.scrollIntoView?.({ block: "nearest" });
    fly.show({ key: tile.key, rect: el.getBoundingClientRect(), trigger: el }, { fromPointer: false });
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (!replyFocusRequest.peek() && active !== el && !flyRef.current?.contains(active)) {
      el.focus?.();
    }
  }, [cursorKey, highlightCount.value, replyReq?.seq, nextCollapsed, railOpen, next.length, fly]);

  useEffect(() => {
    if (railOpen || !replyReq || !flyRef.current) return;
    if (flyTile?.key !== `next:${replyReq.key}`) return;
    const input = flyRef.current.querySelector(".next-reply-input");
    if (!input) return;
    input.focus();
    clearReplyFocusRequest(replyReq.seq);
  }, [replyReq, flyTile?.key, railOpen]);
  // Not on the Escape stack: hover alone shows the card, and a stack entry
  // would take Shift+Esc from the terminal (it interrupts Claude). Bubble
  // phase, so the terminal and the stack's overlays see Escape first.
  const flyShown = !!flyTile;
  useEffect(() => {
    if (!flyShown) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        const fromFly = fly.hasFocus() || !!(flyRef.current && e.target && flyRef.current.contains(e.target));
        fly.close({ restoreFocus: fromFly });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flyShown, fly]);

  // The slid-out rail closes on a pick (selectKey, selectPane), a click or
  // focus outside it, or Escape. A click on a pane's name picks it one
  // double-click later, so a double-click still renames the pane (paneRowClick).
  useEscape(closeLeanRail, railOpen);
  // Focus goes into the rail when it opens (its rows take clicks, not focus,
  // so the rail itself takes it), and back when it closes, unless it moved on.
  // Only after an open: a focus at load would hold the empty lists (layoutFreeze).
  const opener = useRef(null);
  useEffect(() => {
    const rail = document.getElementById("rail");
    if (railOpen) {
      opener.current = document.activeElement;
      rail.tabIndex = -1;
      rail.focus({ preventScroll: true });
    } else if (opener.current) {
      const back = opener.current;
      opener.current = null;
      if (document.activeElement === document.body || rail.contains(document.activeElement)) {
        // A Next tile can leave while the rail is open; the rail's own button stands in.
        (back.isConnected ? back : document.querySelector(".blip-col-home"))?.focus();
      }
    }
  }, [railOpen]);
  useEffect(() => {
    if (!railOpen) return;
    // The pane menu sits outside the rail, but a card's menu belongs to it.
    const away = (e) => { if (!e.target.closest("#rail, .blip-col-home, .pane-menu")) closeLeanRail(); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [railOpen]);

  // Always mounted, hidden when closed: Settings, Cleanup and Commands find
  // their buttons by id when they mount (Overlays.jsx).
  const [more, setMore] = useState(false);
  const moreRef = useRef(null);
  // The update menu and expanded usage pill live in this popover, so they close with it.
  const closeMore = useCallback(() => {
    setMore(false);
    updatePopoverOpen.value = false;
    usageExpanded.value = false;
  }, []);
  usePopoverDismiss(moreRef, more, closeMore);
  // The critter opens the update menu; tray/banner usage clicks expand usage.
  useEffect(() => effect(() => { if (updatePopoverOpen.value || usageExpanded.value) setMore(true); }), []);
  const unresolved = unresolvedTotal(reviews.value);
  const moreHint = "Usage, new sessions, settings";
  const buildHomeTitle = () =>
    `${railOpen ? "Hide" : "Show"} every pane (⌘B)${nextStale ? ". Next is paused: move the pointer or focus out of the column to update it" : ""}${lastStateAt.value ? ` · ${formatFreshness(lastStateAt.value)}` : ""}`;
  const refreshHomeTitle = (e) => { e.currentTarget.title = buildHomeTitle(); };

  return (
    <nav class={`blip-col${wide ? " is-wide" : ""}`} aria-label="Panes" ref={navRef}
         {...freezeLatch} onMouseLeave={(e) => { freezeLatch.onMouseLeave(e); fly.hide(); }}>
      {/* The paused sign: its cursor turns into a pause mark. Here, not on
          Next's label, so it shows when Next was empty and moves no tile. */}
      <button type="button" class={`blip-col-home${nextStale ? " is-paused" : ""}`} aria-pressed={railOpen}
              aria-label="periscope: every pane (⌘B)" onClick={() => togglePanel("rail")}
              title={buildHomeTitle()} onPointerEnter={refreshHomeTitle} onFocus={refreshHomeTitle}>
        {wide && <span class="brand"><PeriscopeMark />periscope</span>}
        <i class="brand-cursor"></i>
      </button>
      <div class="blip-col-groups">
        {nextTiles.length > 0 && (
          <Group label="next" collapsed={nextCollapsed} onToggle={() => prefs.setRailCollapsedKey("sec:next", !nextCollapsed)}>
            {!nextCollapsed && nextTiles.map((t) => (
              <Tile key={t.key} tile={t} isSel={selected === `pane:${t.w.pid}`} isAttnActive={cursorKey === t.entry.key} wide={wide} fly={fly} flyout={flyoutFor(t)} />
            ))}
          </Group>
        )}
        {groups.map((g) => (
          <Group key={g.id} label={g.label} isTrack onNew={() => openLauncher(g.id)}>
            {g.tiles.map((t) => <Tile key={t.key} tile={t} isSel={selected === t.key} wide={wide} fly={fly} flyout={flyoutFor(t)} />)}
          </Group>
        ))}
        {wide && !tmuxRunning.value && nextTiles.length === 0 && groups.length === 0 && (
          <div class="blip-col-empty">tmux is not running</div>
        )}
      </div>
      {/* Below .blip-col-groups (above .blip-col-foot) so a transient poll
          failure shrinks the scroll region from the bottom without shifting
          any pane tile under the user's pointer. */}
      <ConnectionCue />
      <div class="blip-col-foot">
        <NotifyPausedPill compact />
        <button type="button" class="blip-col-btn" aria-pressed={wide} aria-label="Wide column"
                title={wide ? "Narrow the column to blips" : "Widen the column: names, paths, branches and a bigger critter"}
                onClick={() => { fly.close(); prefs.setBlipColumnWide(!wide); }}>
          <PanelIcon side="left" shown={wide} />
        </button>
        <div class="blip-col-more" ref={moreRef}>
          <button type="button" class="blip-col-btn" aria-expanded={more} aria-controls="blip-col-pop"
                  aria-label={moreHint} title={moreHint}
                  onClick={() => setMore((v) => {
                    if (v) {
                      updatePopoverOpen.value = false;
                      usageExpanded.value = false;
                    }
                    return !v;
                  })}>⋯</button>
          <div id="blip-col-pop" class="blip-col-pop" hidden={!more}>
            <div class="topbar">
              <TopbarPills />
            </div>
            <div class="blip-col-actions" onClick={closeMore}>
              <button type="button" class="tb-dd-item" title="open a repo, worktree, or PR" onClick={() => window.__periscopeOpenOmnibox?.()}>
                + new <span class="ps-kbd">⌘K</span>
              </button>
              <button type="button" class="tb-dd-item" title="open branches, walkthroughs, review comments" onClick={selectReviewsQueue}>
                reviews{unresolved ? <span class="rail-review-badge">{unresolved}</span> : null}
              </button>
              <button type="button" class="tb-dd-item" title="past sessions and idle-closed panes (⌘/)"
                      onClick={() => selectHistory((closedPanes.value?.length || 0) > 0 ? "closed" : "all")}>
                <Icon name="history" /> history{(closedPanes.value?.length || 0) > 0 ? <span class="rail-closed-badge">{closedPanes.value.length}</span> : null} <span class="ps-kbd">⌘/</span>
              </button>
              <button type="button" id="cleanup-btn" class="tb-dd-item" title="archive worktrees with merged PRs, deleted branches, or idle activity">
                <Icon name="cleanup" /> cleanup
              </button>
              <button type="button" id="settings-btn" class="tb-dd-item">
                <Icon name="settings" /> settings
              </button>
              <button type="button" id="open-commands" class="tb-dd-item" title="edit + claude / + shell / + ... commands">
                <Icon name="commands" /> commands
              </button>
              <button type="button" class="tb-dd-item" title="Keyboard shortcuts (?)" onClick={openShortcutsModal}>
                <Icon name="shortcuts" /> shortcuts <span class="ps-kbd">?</span>
              </button>
            </div>
          </div>
        </div>
        <button type="button" class="blip-col-btn" aria-pressed={sideOpen} aria-label="Context column (⌥⌘B)"
                title={`${sideOpen ? "Hide" : "Show"} the context column (⌥⌘B)`} onClick={() => togglePanel("side")}>
          <PanelIcon side="right" shown={sideOpen} />
        </button>
        <Tamagotchi />
      </div>
    </nav>
  );
}
