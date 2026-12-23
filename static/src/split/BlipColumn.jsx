// The lean layout's navigator (/?layout=lean): every pane as a tile, grouped by
// track, and what wants you on top. Narrow, a tile is its blip. Wide, it shows
// the name, the working directory, then the branch, diff stats and PR; Clawd
// fills the column. Hovering or focusing either shows the full card, with the
// narrator line. A tile takes its pane's tab colour, a right-click opens the
// pane menu, and a double-click on a wide tile's name renames the pane. The full rail slides out over the terminal (⌘B or the cursor).
// The ⋯ popover at the foot holds the topbar, + new, reviews, history, cleanup,
// settings and commands; the state filter and the counts are not in lean.
import { effect } from "@preact/signals";
import { useCallback, useEffect, useId, useRef, useState } from "preact/hooks";
import { ConnectionCue } from "../chrome/ConnectionCue.jsx";
import { PanelIcon } from "../chrome/PanelToggles.jsx";
import { Tamagotchi } from "../chrome/Tamagotchi.jsx";
import { TopbarPills } from "../chrome/TopbarPills.jsx";
import { updatePopoverOpen } from "../chrome/UpdatePill.jsx";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss.js";
import { useEscape } from "../hooks/useEscape.js";
import * as prefs from "../prefs.js";
import { unresolvedTotal } from "../review/walkthrough.js";
import { lastStateAt, projects, railSelection, reviews, tmuxRunning, tracks, windows, workspaces } from "../store.js";
import { formatFreshness, paneLabel, prStateMeta, prUrl } from "../util.js";
import { nextEntries, openNextEntry, selectPane, selectReviewsQueue, waitingSince } from "./alertFeed.js";
import { paneBlip } from "./attention.js";
import { freezeLatch, useFrozenRows } from "./layoutFreeze.js";
import { linearTicket } from "./linearTicket.js";
import { closeLeanRail, railHidden, sideHidden, togglePanel } from "./panels.js";
import { openPaneMenuAtEvent, shownTabColour, tabColourClass } from "./PaneMenu.jsx";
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

// `tile`: { key, w, blip, words, narration, open }.
function Tile({ tile, isSel, wide, fly }) {
  const { w, blip, words, narration } = tile;
  const narrationId = useId();
  // What the wide tile shows besides the name (Settings).
  const fields = prefs.getBlipTileFields();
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
  const show = (e) => fly.show({ key: tile.key, rect: e.currentTarget.getBoundingClientRect() });
  const openMenu = (e) => {
    if (openPaneMenuAtEvent(w, e, paneMenuActions(w))) fly.close();
  };
  // What the wide tile and the flyout show, since a screen reader gets neither:
  // the facts as the name, the narrator line as the description.
  const label = [`${paneLabel(w)}: ${words}`, tildify(w.cwd), w.branch, w.git !== "clean" && w.git, w.pr && `PR #${w.pr}`,
    colour && `color ${prefs.getTabColourName(colour)}`].filter(Boolean).join(", ");
  const button = (
    <Box type={renaming ? undefined : "button"} class={`blip-col-tile${isSel ? " is-selected" : ""}${lin || prHref ? " has-links" : ""}${tabColourClass(colour)}`}
            onClick={renaming ? undefined : tile.open} onContextMenu={openMenu}
            aria-label={label} aria-describedby={narration ? narrationId : undefined} aria-current={isSel ? "true" : undefined}
            onPointerEnter={show} onFocus={show} onPointerLeave={fly.hide} onBlur={fly.close}>
      <span class={`blip blip-${blip}`} aria-hidden="true"></span>
      {narration && <span id={narrationId} hidden>{narration}</span>}
      {wide && (
        <>
          {renaming
            ? <RenameInput label={paneLabel(w)} onCommit={(next) => renamePane(w, next)} onDone={doneRenaming} />
            : <span class="blip-col-tile-name" onDblClick={() => setRenaming(true)}>{paneLabel(w)}</span>}
          {blip === "unknown" && <span class="blip-col-unknown">state unknown</span>}
          {fields.directory && w.cwd && <span class="blip-col-dir"><bdi>{tildify(w.cwd)}</bdi></span>}
          <GitLine w={w} fields={prHref ? { ...fields, pr: false } : fields} />
        </>
      )}
    </Box>
  );
  // A narrow tile is too small to hold a second button.
  if (!wide) return button;
  return (
    <div class="blip-col-tile-wrap">
      {button}
      {/* Beside the tile's button, not in it: a link can't sit inside a button. */}
      {lin && <a class="blip-col-linear" href={lin.href} target="_blank" rel="noopener" title={lin.tip}>{lin.id}</a>}
      {prHref && (
        <a class={`blip-col-pr pane-pill-pr ${prMeta.cls}`} href={prHref} target="_blank" rel="noopener"
           title={`PR #${w.pr}${prMeta.suffix}`}><PrChipText w={w} /></a>
      )}
      {/* Not while renaming: it would sit over the end of the field. */}
      {!renaming && <button type="button" class="blip-col-close" title="kill this tab" aria-label={`Close ${paneLabel(w)}`}
                            onClick={() => closePane(w)}>×</button>}
    </div>
  );
}

// The hovered or focused tile's full card, beside the column: below the tile
// in the top half of the window, above it in the bottom half.
function Flyout({ tile, rect, fly }) {
  const { w, words, narration } = tile;
  const place = rect.top < innerHeight / 2 ? { top: `${rect.top - 6}px` } : { bottom: `${innerHeight - rect.bottom - 6}px` };
  return (
    <div class="blip-fly" style={place} aria-hidden="true" onPointerEnter={fly.keep} onPointerLeave={fly.hide}>
      <div class="blip-fly-name">{paneLabel(w)}</div>
      <div class="blip-fly-words">{words}</div>
      {w.cwd && <div class="blip-col-dir">{tildify(w.cwd)}</div>}
      <GitLine w={w} />
      {narration && <div class="blip-fly-narration">{narration}</div>}
    </div>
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
        {onNew && <button type="button" class="blip-col-add" title={`new tab in ${label}`}
                          aria-label={`new tab in ${label}`} onClick={onNew}>+</button>}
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

  // A done entry's time is its notify(done) event's, as the rail's Next card shows.
  const nextTiles = next.map((e) => ({
    key: `next:${e.key}`, w: e.w, blip: e.kind, words: blipWords(e.w, e.kind, e.since),
    narration: e.message || narrator(e.w), open: () => openNextEntry(e),
  }));
  // Hide panes shown in expanded Next from their track group so each pane
  // appears once. Computed from frozen `next` so a layout freeze never hides a
  // pane from both or duplicates it. Collapsing Next returns them to tracks.
  const hoistedInNext = nextCollapsed ? new Set() : new Set(next.map((e) => e.w.pid));
  const groups = [];
  for (const { t, w } of sonar) {
    if (t) { groups.push({ ...t, tiles: [] }); continue; }
    if (hoistedInNext.has(w.pid)) continue;
    const blip = paneBlip(w, nowS, waiting.has(w.pid));
    groups.at(-1).tiles.push({ key: `pane:${w.pid}`, w, blip, words: blipWords(w, blip), narration: narrator(w), open: () => selectPane(w) });
  }

  // The card shows its tile's current data, and goes when the tile does. It
  // stays while the pointer crosses from the tile onto it, and Escape closes
  // it. Not over the open rail, whose rows say the same.
  const [flyAt, setFlyAt] = useState(null);
  const flyTile = !railOpen && flyAt && [...(nextCollapsed ? [] : nextTiles), ...groups.flatMap((g) => g.tiles)].find((t) => t.key === flyAt.key);
  const flyTimer = useRef(0);
  const closeFly = useCallback(() => { clearTimeout(flyTimer.current); setFlyAt(null); }, []);
  const fly = {
    show: (at) => { clearTimeout(flyTimer.current); setFlyAt(at); },
    keep: () => clearTimeout(flyTimer.current),
    hide: () => { clearTimeout(flyTimer.current); flyTimer.current = setTimeout(() => setFlyAt(null), 150); },
    close: closeFly,
  };
  // Not on the Escape stack: hover alone shows the card, and a stack entry
  // would take Shift+Esc from the terminal (it interrupts Claude). Bubble
  // phase, so the terminal and the stack's overlays see Escape first.
  const flyShown = !!flyTile;
  useEffect(() => {
    if (!flyShown) return;
    const onKey = (e) => { if (e.key === "Escape") closeFly(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flyShown, closeFly]);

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
  // The update menu lives in this popover, so it closes with it.
  const closeMore = useCallback(() => { setMore(false); updatePopoverOpen.value = false; }, []);
  usePopoverDismiss(moreRef, more, closeMore);
  // Clawd's parcel opens the update menu.
  useEffect(() => effect(() => { if (updatePopoverOpen.value) setMore(true); }), []);
  const unresolved = unresolvedTotal(reviews.value);
  const moreHint = "Usage, new sessions, settings";
  const buildHomeTitle = () =>
    `${railOpen ? "Hide" : "Show"} every pane (⌘B)${nextStale ? ". Next is paused: move the pointer or focus out of the column to update it" : ""}${lastStateAt.value ? ` · ${formatFreshness(lastStateAt.value)}` : ""}`;
  const refreshHomeTitle = (e) => { e.currentTarget.title = buildHomeTitle(); };

  return (
    <nav class={`blip-col${wide ? " is-wide" : ""}`} aria-label="Panes"
         {...freezeLatch} onMouseLeave={(e) => { freezeLatch.onMouseLeave(e); fly.hide(); }}>
      {/* The paused sign: its cursor turns into a pause mark. Here, not on
          Next's label, so it shows when Next was empty and moves no tile. */}
      <button type="button" class={`blip-col-home${nextStale ? " is-paused" : ""}`} aria-pressed={railOpen}
              aria-label="periscope: every pane (⌘B)" onClick={() => togglePanel("rail")}
              title={buildHomeTitle()} onPointerEnter={refreshHomeTitle} onFocus={refreshHomeTitle}>
        {wide && <span class="brand">periscope</span>}
        <i class="brand-cursor"></i>
      </button>
      <div class="blip-col-groups">
        {nextTiles.length > 0 && (
          <Group label="next" collapsed={nextCollapsed} onToggle={() => prefs.setRailCollapsedKey("sec:next", !nextCollapsed)}>
            {!nextCollapsed && nextTiles.map((t) => (
              <Tile key={t.key} tile={t} isSel={selected === `pane:${t.w.pid}`} wide={wide} fly={fly} />
            ))}
          </Group>
        )}
        {groups.map((g) => (
          <Group key={g.id} label={g.label} isTrack onNew={() => openLauncher(g.id)}>
            {g.tiles.map((t) => <Tile key={t.key} tile={t} isSel={selected === t.key} wide={wide} fly={fly} />)}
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
        <button type="button" class="blip-col-btn" aria-pressed={wide} aria-label="Wide column"
                title={wide ? "Narrow the column to blips" : "Widen the column: names, paths, branches and a bigger Clawd"}
                onClick={() => { fly.close(); prefs.setBlipColumnWide(!wide); }}>
          <PanelIcon side="left" shown={wide} />
        </button>
        <div class="blip-col-more" ref={moreRef}>
          <button type="button" class="blip-col-btn" aria-expanded={more} aria-controls="blip-col-pop"
                  aria-label={moreHint} title={moreHint} onClick={() => setMore((v) => !v)}>⋯</button>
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
              <a class="tb-dd-item" href="/history" title="search conversation history (⌘/)">history <span class="ps-kbd">⌘/</span></a>
              <button type="button" id="cleanup-btn" class="tb-dd-item" title="archive worktrees with merged PRs, deleted branches, or idle activity">cleanup</button>
              <button type="button" id="settings-btn" class="tb-dd-item">settings</button>
              <button type="button" id="open-commands" class="tb-dd-item" title="edit + claude / + shell / + ... commands">commands</button>
            </div>
          </div>
        </div>
        <button type="button" class="blip-col-btn" aria-pressed={sideOpen} aria-label="Context column (⌥⌘B)"
                title={`${sideOpen ? "Hide" : "Show"} the context column (⌥⌘B)`} onClick={() => togglePanel("side")}>
          <PanelIcon side="right" shown={sideOpen} />
        </button>
        <Tamagotchi />
      </div>
      {flyTile && <Flyout tile={flyTile} rect={flyAt.rect} fly={fly} />}
    </nav>
  );
}
