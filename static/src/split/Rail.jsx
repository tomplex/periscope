// Left rail of the split view (#rail): the sonar strip (every pane as a blip,
// pinned to the top), the Next queue (what wants you), PINNED, then the
// Track → (derived Branch) → Pane tree derived from prefs (curated order)
// joined with /api/state (live status). Membership is TRACK-ANCHORED
// (railTree.js header has the full contract): a window belongs to its
// `w.track_id` (resolved server-side, always present). The mid tier — branch
// sub-clusters — is DERIVED from `w.branch`, not a pref: a branch two or more
// of a track's tabs share clusters, every other tab sits flat.
//
// Read model:
//   - `windows` signal  → live membership + status (rebuilt each poll)
//   - prefs.*           → track order / tab order / collapse / last_selected
//   - `railSelection`   → STRING highlight-key the rows compare against
//
// Two deliberately-different selection shapes (do NOT cross them):
//   - PERSISTED  prefs.last_selected is an OBJECT  ({kind:"pane",pid} |
//                {kind:"review",repo,branch} | {kind:"reviews"})
//   - HIGHLIGHT  the rows compare against a STRING ("pane:<pid>" |
//                "review:<repo>/<slug>" | "reviews")
// railSelection mirrors the string; setLastSelected stores the object.
//
// Drag identity travels on the drag descriptor captured at dragStart (kind +
// key + trackKey) — NEVER a previousElementSibling DOM walk, which breaks under
// a component tree (#6). The reorder splices run against currentMergedOrder()
// (the same merged tree the render uses), not raw prefs. Two drag kinds:
// "track" (top-level reorder) and "pane" (reorder within a track, or move a tab
// to another track by POST /api/tracks/move-tab?track_id=). The id is a QUERY
// param, never a path segment — a repo-default id is a repo PATH (invariant #6).
import { batch } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { Tamagotchi } from "../chrome/Tamagotchi.jsx";
import { passesFilter } from "../filter.js";
import { confirmDialog } from "../overlays/Dialog.jsx";
import { modalRequest } from "../overlays/modalRequest.js";
import { showToast } from "../overlays/Toast.jsx";
import * as prefs from "../prefs.js";
import {
  alerts, currentFilter, dragState, projects, railSelection, reviews, tmuxRunning, tracks, windows, workspaces,
} from "../store.js";
import { track } from "../track.js";
import { apiCall, paneLabel, targetQuery } from "../util.js";
import { ActivitySection, NextQueue, PinnedSection } from "./AttentionSections.jsx";
import { alertItems, selectReview, selectReviewsQueue, waitingSince } from "./alertFeed.js";
import { buildActivity, paneBlip, resolvePinned } from "./attention.js";
import { freezeLatch, releaseFreeze } from "./layoutFreeze.js";
import { closeLeanRail, LEAN } from "./panels.js";
import { BranchRow, PaneRow, ReviewRow, TrackRow } from "./RailRows.jsx";
import { handleRailKeyDown, resolveActiveRowKey } from "./railNav.js";
import { mergeLiveAndPrefs, paneChip, reviewRowsByTrack, sonarRows, trackKind, trackLabel } from "./railTree.js";
import { SectionHeader } from "./SectionHeader.jsx";
import { SonarStrip } from "./SonarStrip.jsx";

// Bridge to the launcher modal. A track's + (rail header, blip column) opens it via
// window.__periscopeOpenLauncher; no-op if nothing is wired yet.
export function openLauncher(key) {
  const fn = window.__periscopeOpenLauncher;
  if (typeof fn === "function") fn(key);
}

// --- syncRailPrefs: reconcile prefs with live state, throttled to 5s. --------
// Prune dead pref entries + persist new live entries at their merged position,
// so ordering is sticky across reloads even when the user hasn't dragged.
let lastSyncAt = 0;
function syncRailPrefs() {
  if (Date.now() - lastSyncAt < 5000) return;
  const live = windows.value || [];
  if (live.length === 0) return;   // /api/state hasn't loaded — don't write empty
  lastSyncAt = Date.now();

  const merged = mergeLiveAndPrefs(live, projects.value, workspaces.value, {
    trackOrder: prefs.getTrackOrder(),
    tabsByTrack: prefs.getTabsByTrack(),
  }, tracks.value);
  const prefTrackOrder = prefs.getTrackOrder();
  const prefTabsByTrack = prefs.getTabsByTrack();

  const nextTrackOrder = merged.trackOrder;
  const nextTabsByTrack = {};
  for (const t of nextTrackOrder) nextTabsByTrack[t] = merged.tabsByTrack[t] || [];

  if (
    JSON.stringify(nextTrackOrder) === JSON.stringify(prefTrackOrder) &&
    JSON.stringify(nextTabsByTrack) === JSON.stringify(prefTabsByTrack)
  ) return;

  const liveIds = [...new Set(live.map(w => w.track_id))];
  const registryIds = (tracks.value || []).map(t => t.id);
  prefs.patchUI({
    track_order: nextTrackOrder,
    tabs_by_track: nextTabsByTrack,
  }, `sync live=${JSON.stringify(liveIds)} registry=${JSON.stringify(registryIds)} cached=${JSON.stringify(prefTrackOrder)}`);
}

// --- Reorder splices (all seeded from the merged tree, not raw prefs). -------
function spliceMove(list, fromIdx, toIdx, insertAfter) {
  if (fromIdx < 0 || toIdx < 0) return list;
  const [val] = list.splice(fromIdx, 1);
  let landing = toIdx - (fromIdx < toIdx ? 1 : 0);
  if (insertAfter) landing += 1;
  list.splice(landing, 0, val);
  return list;
}

function currentMergedOrder() {
  return mergeLiveAndPrefs(windows.value, projects.value, workspaces.value, {
    trackOrder: prefs.getTrackOrder(),
    tabsByTrack: prefs.getTabsByTrack(),
  }, tracks.value);
}

async function reorderTracks(draggedKey, targetKey, insertAfter) {
  const dragged = draggedKey.replace(/^track:/, "");
  const target = targetKey.replace(/^track:/, "");
  const { trackOrder } = currentMergedOrder();
  const order = [...trackOrder];
  const from = order.indexOf(dragged);
  const to = order.indexOf(target);
  if (from < 0 || to < 0) return;
  spliceMove(order, from, to, insertAfter);
  await prefs.setTrackOrder(order, `drag ${dragged} ${insertAfter ? "after" : "before"} ${target}`);
}

// Reorder a tab within its track's flat tab order. Identity from the drag
// descriptor (childKey = pid; trackKey = the owning track id).
async function reorderTabs(dragChildKey, targetChildKey, trackKey, insertAfter) {
  if (!trackKey) return;
  const { tabsByTrack } = currentMergedOrder();
  const list = [...(tabsByTrack[trackKey] || [])];
  const from = list.indexOf(dragChildKey);
  const to = list.indexOf(targetChildKey);
  if (from < 0 || to < 0) return;
  spliceMove(list, from, to, insertAfter);
  const next = { ...prefs.getTabsByTrack(), [trackKey]: list };
  await prefs.setTabsByTrack(next);
}

// Move a tab into another track (cross-track pane drag). Re-tags server-side;
// the next poll re-merges the pane under the destination track.
async function moveTabToTrack(w, trackId) {
  await apiCall("move tab", `/api/tracks/move-tab?track_id=${encodeURIComponent(trackId)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pid: w.pid }),
  });
}

// Same-kind drop rule. Identity from the drag descriptor.
//   - track → track  : reorder top-level.
//   - pane  → pane    : same track → reorder; different track → move (re-tag).
//   - pane  → track   : move into that track (header is a drop zone).
function isValidDropTarget(drag, target) {
  if (drag.kind === "track") return target.kind === "track";
  if (drag.kind === "pane") {
    if (target.kind === "pane") return true;       // reorder (same) or move (cross)
    if (target.kind === "track") return true;      // move onto a track header
    return false;
  }
  return false;   // no other row kind is draggable
}

// The rail's × and the lean layout's tiles close a pane the same way. Drop the
// killed window and release the layout freeze once the delete lands, so a held
// blip column or sonar strip drops the tile at once instead of pinning a dead
// tile while the pointer is in the column (or returns before /ws/state lands).
export async function closePane(w) {
  const ok = await confirmDialog(
    `Close tab "${paneLabel(w)}"?\n\nThis kills its tmux window.`,
    { okLabel: "Close", danger: true }
  );
  if (!ok) return;
  const res = await apiCall("close tab", `/api/window?${targetQuery(w.target)}`, { method: "DELETE" });
  if (!res) return;
  batch(() => {
    windows.value = (windows.value || []).filter((x) => (!w.pid || x.pid !== w.pid) && x.target !== w.target);
    releaseFreeze();
  });
}

// Re-open a pane's Claude session on another subscription. NOT a migration:
// the server spawns a SECOND pane resuming the same transcript under the
// target account and leaves this one running, so nothing is lost if the
// resume doesn't take.
//
// Goes through modalRequest, not apiCall: apiCall toasts every failure and
// returns null, and the one failure this action must READ is the 409 "session
// looks live" — Claude writes the limit-reached message into the transcript,
// so a walled pane (the one most worth moving) always trips the server's
// 60s mtime guard. That 409 becomes a confirm and one forced retry; the
// `force` parameter bounds the recursion to a single level. Not
// `danger: true`: the move is additive (the original pane stays open).
export async function movePaneAccount(w, accountId, force = false) {
  const url =
    `/api/pane/move-account?pid=${encodeURIComponent(w.pid)}&account=${encodeURIComponent(accountId)}` +
    (force ? "&force=1" : "");
  const { data, error, reason, status } = await modalRequest("move account", url, { method: "POST" });
  // apiCall used to emit this on every call; keep the instrumentation event.
  track("api:move account", { path: url, method: "POST", ok: !!data });
  if (data?.pid) {
    // Select the pane we just made — same reason /api/open does it: a spawn
    // the user can't see reads as a no-op. It lands in this pane's own
    // track, so the selection moves one row, not across the rail.
    railSelection.value = `pane:${data.pid}`;
    prefs.setLastSelected({ kind: "pane", pid: data.pid });
    return;
  }
  // Prefix pinned by turns.resume_refusal — change both or neither.
  if (status === 409 && !force && reason?.startsWith("session looks live")) {
    const ok = await confirmDialog(
      `${error}\n\nMove anyway? The original pane stays open; if the session really is mid-turn, the two copies will interleave writes to one transcript.`,
      { okLabel: "Move anyway" }
    );
    if (ok) await movePaneAccount(w, accountId, true);
    return;
  }
  showToast(`move account failed: ${reason || "unknown error"}`, "bad", 6000);
}

// The server resolves pid → pane cwd → git toplevel and launches the
// configured app, so the client sends only the pid. A failure (no editor
// set, pane not in a repo, launch refused) comes back as a 4xx/5xx whose
// detail apiCall already toasts.
async function openInEditor(w) {
  await apiCall("open in editor", "/api/editor/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pid: w.pid }),
  });
}

// Freeze/release the pane's name against the narrator's auto-rename. A
// rename pins on its own (server-side); this is the release, plus a way to
// keep a generated name you happen to like.
async function toggleNamePin(w) {
  await apiCall("pin tab name", "/api/name-pin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pid: w.pid, pinned: !w.name_pinned }),
  });
}

// For a rail card and a lean tile alike.
export async function renamePane(w, next) {
  if (!w.target) return;
  await apiCall("rename tab", `/api/rename?${targetQuery(w.target)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: next }),
  });
}

// The pane menu's actions on `w`, for a rail card and a lean tile alike.
export function paneMenuActions(w) {
  return {
    onTogglePin: () => prefs.togglePin(w.pid),
    onMoveAccount: (acct) => movePaneAccount(w, acct),
    onToggleNamePin: () => toggleNamePin(w),
    onOpenInEditor: () => openInEditor(w),
    onClose: () => closePane(w),
  };
}

export function Rail() {
  // Drag descriptor (kind/key/trackKey/childKey) — captured on dragStart, read
  // on dragOver/drop. A ref, not state: it must not trigger re-renders mid-drag.
  const drag = useRef(null);
  // Drop indicator: { key, pos:"before"|"after" }.
  const [dropTarget, setDropTarget] = useState(null);
  // Track scope (transient — a momentary lens, not a pref): clicking a track's
  // name in the sonar strip shows only that track in the tree.
  const [trackScope, setTrackScope] = useState("all");
  // Roving tabindex owner inside [role="tree"]: updated on focus/click/arrow.
  const [focusedRowKey, setFocusedRowKey] = useState(null);

  // Reading these signals subscribes the component → re-render each poll.
  const live = windows.value;
  const filter = currentFilter.value;
  const selectedKey = railSelection.value;
  // Subscribe to prefs so collapse/order changes re-render.
  const _prefsBlob = prefs.prefsSignal.value;

  // Reconcile prefs ⇄ live (throttled). Side-effecting read; fine here.
  syncRailPrefs();

  const collapsed = prefs.getRailCollapsed();
  const tracksCollapsed = collapsed["sec:projects"] === true;
  // Across-all-windows pid → window map (the flat per-track tab lists).
  const windowsByPid = {};
  for (const w of live) windowsByPid[w.pid] = w;
  const waiting = waitingSince.value;
  const nowS = Math.floor(Date.now() / 1000);
  const blipOf = (w) => paneBlip(w, nowS, waiting.has(w.pid));
  // Registry rows feed EMPTY goal tracks into the tree.
  const allTracks = tracks.value;
  const trackOf = (w) => trackLabel(w.track_id, live, allTracks);
  const { trackOrder, tabsByTrack, rowsByTrack } = mergeLiveAndPrefs(
    live, projects.value, workspaces.value, {
      trackOrder: prefs.getTrackOrder(),
      tabsByTrack: prefs.getTabsByTrack(),
    }, allTracks
  );
  const sonar = sonarRows(trackOrder, tabsByTrack, live, allTracks);
  // A scope whose track has emptied or gone is cleared, not just bypassed: the
  // strip has no line left to show it, so the track's next pane mustn't narrow
  // the tree again without warning.
  const scoped = sonar.some((t) => t.id === trackScope);
  useEffect(() => {
    if (!scoped && trackScope !== "all") setTrackScope("all");
  }, [scoped, trackScope]);
  const treeOrder = scoped ? [trackScope] : trackOrder;

  // Review rows by track → branch (placement rules in railTree).
  const reviewRows = reviewRowsByTrack(trackOrder, tabsByTrack, windowsByPid, reviews.value || []);

  // Build the resolved visible tree ONCE (PINNED → TRACKS → ACTIVITY) so the
  // single roving tabIndex={0} owner and rendered JSX never diverge.
  const pinned = resolvePinned(prefs.getPinnedPids(), live);
  const pinnedCollapsed = collapsed["sec:pinned"] === true;
  const activity = buildActivity(alertItems.value || []);
  const activityCollapsed = collapsed["sec:activity"] !== false;  // absent → collapsed

  const visibleRowKeys = [];
  if (pinned.length > 0) {
    visibleRowKeys.push("sec:pinned");
    if (!pinnedCollapsed) {
      for (const w of pinned) visibleRowKeys.push(`pin:${w.pid}`);
    }
  }
  visibleRowKeys.push("sec:projects");
  const trackNodes = tracksCollapsed ? [] : treeOrder.map((trackId) => {
    const rowKey = `track:${trackId}`;
    const collapseKey = `repo:${trackId}`;
    const trackCollapsed = collapsed[collapseKey] === true;
    visibleRowKeys.push(rowKey);
    const entries = [];
    if (!trackCollapsed) {
      // A branch's review rows sit just above its first tab (or inside its
      // cluster), once.
      const reviewsShown = new Set();
      const takeReviews = (branch) => {
        if (reviewsShown.has(branch)) return [];
        reviewsShown.add(branch);
        return reviewRows[trackId]?.[branch] || [];
      };
      for (const item of rowsByTrack[trackId] || []) {
        if (!item.pids) {
          const revs = takeReviews(item.branch);
          for (const row of revs) visibleRowKeys.push(`review:${row.repo}/${row.slug}`);
          const pane = windowsByPid[item.pid];
          if (pane) visibleRowKeys.push(`pane:${pane.pid}`);
          entries.push({ kind: "flat", key: `pane:${item.pid}`, reviews: revs, pane });
        } else {
          const wtRowKey = `wt:${trackId}::${item.branch}`;
          const branchCollapsed = collapsed[wtRowKey] === true;
          visibleRowKeys.push(wtRowKey);
          const members = item.pids.map((pid) => windowsByPid[pid]).filter(Boolean);
          let revs = [];
          if (!branchCollapsed) {
            revs = takeReviews(item.branch);
            for (const row of revs) visibleRowKeys.push(`review:${row.repo}/${row.slug}`);
            for (const w of members) visibleRowKeys.push(`pane:${w.pid}`);
          }
          entries.push({
            kind: "branch",
            branch: item.branch,
            rowKey: wtRowKey,
            collapsed: branchCollapsed,
            childCount: item.pids.length,
            members,
            reviews: revs,
          });
        }
      }
    }
    return { trackId, rowKey, collapseKey, collapsed: trackCollapsed, entries };
  });
  visibleRowKeys.push("sec:activity");
  if (!activityCollapsed) {
    for (const r of activity) visibleRowKeys.push(`act:${r.id}`);
  }
  const activeRowKey = resolveActiveRowKey(visibleRowKeys, focusedRowKey, selectedKey);

  // --- Selection -----------------------------------------------------------
  function selectKey(key) {
    closeLeanRail();
    if (key === "reviews") { selectReviewsQueue(); return; }
    if (key.startsWith("review:")) {
      const k = key.slice("review:".length); const i = k.indexOf("/");
      const row = (reviews.value || []).find((r) => r.repo === k.slice(0, i) && r.slug === k.slice(i + 1));
      if (row) selectReview(row.repo, row.branch);
      return;
    }
    railSelection.value = key;       // STRING highlight-key (signal)
    track("pane.focus", { key });
    if (key.startsWith("pane:")) {
      prefs.setLastSelected({ kind: "pane", pid: key.slice("pane:".length) });
    }
  }

  function toggleCollapse(key) {
    const cur = prefs.getRailCollapsed()[key] === true;
    prefs.setRailCollapsedKey(key, !cur);
  }

  // --- Track lifecycle -----------------------------------------------------
  async function renameTrack(trackId, next) {
    await apiCall("rename track", `/api/tracks?track_id=${encodeURIComponent(trackId)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: next }),
    });
  }
  // Dissolve is the safe default: archive the track, its tabs survive and fall
  // back to repo-default/loose on the next poll. No confirm — nothing is killed.
  async function dissolveTrack(trackId) {
    await apiCall("dissolve track", `/api/tracks/dissolve?track_id=${encodeURIComponent(trackId)}`, {
      method: "POST",
    });
  }
  // Tear down is destructive: POST /teardown returns the kill list ({killed}),
  // but the server kills as part of the same call — so confirm FIRST against a
  // preview, then call. The route both computes and kills, so we describe the
  // tabs in the confirm by resolving the track's live tabs locally, then POST.
  async function teardownTrack(trackId, label) {
    const tabs = (tabsByTrack[trackId] || [])
      .map((pid) => windowsByPid[pid])
      .filter(Boolean)
      .map((w) => paneLabel(w));
    const list = tabs.length ? `\n\n• ${tabs.join("\n• ")}` : "";
    const ok = await confirmDialog(
      `Tear down track "${label}"?\n\nThis kills ${tabs.length} tab${tabs.length === 1 ? "" : "s"} (their tmux windows):${list}`,
      { okLabel: "Tear down", danger: true }
    );
    if (!ok) return;
    const res = await apiCall("teardown track", `/api/tracks/teardown?track_id=${encodeURIComponent(trackId)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delete_worktrees: false }),
    });
    if (!res) return;
    const killedPanes = new Set((res.killed || []).map(([, paneId]) => paneId));
    batch(() => {
      if (killedPanes.size) windows.value = (windows.value || []).filter((w) => !killedPanes.has(w.pane_id));
      releaseFreeze();
    });
  }

  // --- Drag plumbing -------------------------------------------------------
  function makeDragProps(desc) {
    return {
      onDragStart: (e) => {
        drag.current = desc;
        dragState.value = { kind: desc.kind };   // pause the poll mid-drag
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", desc.key);
      },
      onDragOver: (e) => {
        // A row sits inside its track's card, which is itself a drop zone
        // (makeCardDropProps). Stop here so the innermost row owns the event
        // and the card only sees drags over its own empty space.
        e.stopPropagation();
        const d = drag.current;
        if (!d || d.key === desc.key) { setDropTarget(null); return; }
        if (!isValidDropTarget(d, desc)) { setDropTarget(null); return; }
        const rect = e.currentTarget.getBoundingClientRect();
        const insertAfter = (e.clientY - rect.top) > rect.height / 2;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropTarget({ key: desc.key, pos: insertAfter ? "after" : "before" });
      },
      onDrop: async (e) => {
        e.preventDefault();
        e.stopPropagation();   // see onDragOver — the innermost row wins
        const d = drag.current;
        setDropTarget(null);
        dragState.value = null;
        drag.current = null;
        if (!d || d.key === desc.key) return;
        if (!isValidDropTarget(d, desc)) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const insertAfter = (e.clientY - rect.top) > rect.height / 2;
        if (d.kind === "track") {
          await reorderTracks(d.key, desc.key, insertAfter);
        } else {
          // pane drag. Same track → reorder; cross-track (or onto a track
          // header) → move (re-tag into the destination track).
          const targetTrack = desc.kind === "track" ? desc.key.slice("track:".length) : desc.trackKey;
          if (desc.kind === "pane" && d.trackKey === targetTrack) {
            await reorderTabs(d.childKey, desc.childKey, d.trackKey, insertAfter);
          } else {
            const w = windowsByPid[d.childKey];
            if (w && targetTrack) await moveTabToTrack(w, targetTrack);
          }
        }
      },
      onDragEnd: () => {
        setDropTarget(null);
        dragState.value = null;
        drag.current = null;
      },
    };
  }

  function dropPosFor(key) {
    return dropTarget && dropTarget.key === key ? dropTarget.pos : undefined;
  }

  // The whole track card is a drop zone for a tab: dropping anywhere in it
  // moves the tab into that track. Previously the ONLY target was the track's
  // seclabel — a 27px uppercase strip — and an EMPTY track's card (the obvious
  // "put it here" box, and the only way to give a fresh track its first tab by
  // drag) had no handler at all, so it rejected every drop with no feedback.
  // Rows inside the card stopPropagation, so this only fires over empty space.
  function makeCardDropProps(trackId) {
    const key = `card:${trackId}`;
    return {
      onDragOver: (e) => {
        const d = drag.current;
        if (!d || d.kind !== "pane" || d.trackKey === trackId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropTarget({ key, pos: "into" });
      },
      onDrop: async (e) => {
        e.preventDefault();
        const d = drag.current;
        setDropTarget(null);
        dragState.value = null;
        drag.current = null;
        if (!d || d.kind !== "pane" || d.trackKey === trackId) return;
        const w = windowsByPid[d.childKey];
        if (w) await moveTabToTrack(w, trackId);
      },
    };
  }

  // Build the pane rows for a resolved list of windows (within a track or a
  // branch sub-cluster). trackKey is the drag/reorder parent; parentKey is the
  // tree row parent (track or branch); level is 3 (flat) or 4 (branch cluster);
  // showBranch is false inside a cluster, whose header names the branch.
  function renderPaneRow(w, trackKey, parentKey, level, showBranch) {
    const rowKey = `pane:${w.pid}`;
    return (
      <PaneRow
        key={rowKey}
        rowKey={rowKey}
        parentKey={parentKey}
        level={level}
        tabIndex={rowKey === activeRowKey ? 0 : -1}
        w={w}
        chip={paneChip(w)}
        blip={blipOf(w)}
        showBranch={showBranch}
        selectedKey={selectedKey}
        dim={passesFilter(w, filter)}
        onSelect={selectKey}
        onRename={(next) => renamePane(w, next)}
        {...paneMenuActions(w)}
        dragProps={makeDragProps({ kind: "pane", key: rowKey, childKey: w.pid, trackKey })}
        dropPos={dropPosFor(rowKey)}
        pinned={prefs.getPinnedPids().includes(w.pid)}
        waitingSince={waiting.get(w.pid)}
      />
    );
  }

  function renderReviewRows(revs, parentKey, level) {
    return revs.map((row) => {
      const rowKey = `review:${row.repo}/${row.slug}`;
      return (
        <ReviewRow
          key={rowKey}
          rowKey={rowKey}
          parentKey={parentKey}
          level={level}
          tabIndex={rowKey === activeRowKey ? 0 : -1}
          row={row}
          selectedKey={selectedKey}
          onSelect={selectKey}
        />
      );
    });
  }

  // Track the focused/clicked row for roving tabindex so Tab out and Shift+Tab
  // back return to the last-visited row (including WebKit button clicks where
  // focusin does not fire on click).
  function syncRowFocus(e) {
    const row = e.target?.closest?.(".rail-row[data-row-key]");
    if (row?.dataset.rowKey) setFocusedRowKey(row.dataset.rowKey);
  }

  // WAI-ARIA tree navigation (↑/↓/←/→/Home/End) across visible rail rows.
  function onRailKeyDown(e) {
    handleRailKeyDown(e, {
      onFocusKey: setFocusedRowKey,
      onSetExpanded: (collapseKey, expanded) => {
        if (collapseKey) prefs.setRailCollapsedKey(collapseKey, !expanded);
      },
    });
  }

  // --- Empty state ---------------------------------------------------------
  if (trackOrder.length === 0 || (!tmuxRunning.value && live.length === 0)) {
    const loading = alerts.value === null && live.length === 0;
    return (
      <aside id="rail" aria-label="tracks rail">
        <div class="rail-scroll">
          <div class="rail-head"><span>Tracks</span></div>
          <div class="rail-empty">
            {loading
              ? "Loading sessions…"
              : !tmuxRunning.value
                ? "tmux is not running"
                : <>No tmux windows found. Press <code>⌘K</code> to start one.</>}
          </div>
        </div>
        {!LEAN && (
          <div class="rail-critter-dock">
            <Tamagotchi />
          </div>
        )}
      </aside>
    );
  }

  // --- Tree ----------------------------------------------------------------
  return (
    <aside
      id="rail"
      aria-label="tracks rail"
      // Layout-freeze latch: while the pointer or keyboard focus is in the
      // rail, the strip and Next hold their membership so a row can't move out
      // from under the cursor mid-click. See layoutFreeze.js.
      {...freezeLatch}
    >
      <div class="rail-scroll">
        <SonarStrip
          rows={sonar}
          blipOf={blipOf}
          selectedKey={selectedKey}
          scope={trackScope}
          onScope={setTrackScope}
          onSelect={selectKey}
        />
        <NextQueue blipOf={blipOf} trackOf={trackOf} />
        <div
          class="rail-tree"
          role="tree"
          aria-label="Tracks and panes"
          onKeyDown={onRailKeyDown}
          onFocusIn={syncRowFocus}
          onClick={syncRowFocus}
        >
          <PinnedSection
            pinned={pinned}
            collapsed={pinnedCollapsed}
            blipOf={blipOf}
            trackOf={trackOf}
            activeRowKey={activeRowKey}
          />
          <SectionHeader
            label="TRACKS"
            count={null}
            collapsed={tracksCollapsed}
            rowKey="sec:projects"
            tabIndex={activeRowKey === "sec:projects" ? 0 : -1}
            onToggle={() => toggleCollapse("sec:projects")}
          />
          {trackNodes.map(({ trackId, rowKey: trackKeyStr, collapseKey, collapsed: trackCollapsed, entries }) => {
            const label = trackLabel(trackId, live, allTracks);

            // Filter-dim over ALL the track's tabs.
            const trackWindows = (tabsByTrack[trackId] || []).map((pid) => windowsByPid[pid]).filter(Boolean);
            // `dim` means "matches the filter" (RailRows inverts it). An EMPTY
            // track has no tab to match, and `[].some()` is false — so a freshly
            // created track rendered at .35 opacity under EVERY filter, including
            // `all`, and read as disabled. Emptiness is not a filter miss.
            const trackDim = trackWindows.length === 0
              || trackWindows.some((w) => passesFilter(w, filter));

            return (
              <RailFragment key={trackKeyStr}>
                <TrackRow
                  kind={trackKind(trackId, live, allTracks)}
                  label={label}
                  collapsed={trackCollapsed}
                  dim={trackDim}
                  rowKey={trackKeyStr}
                  parentKey="sec:projects"
                  collapseKey={collapseKey}
                  tabIndex={trackKeyStr === activeRowKey ? 0 : -1}
                  onToggle={() => toggleCollapse(collapseKey)}
                  onRename={(next) => renameTrack(trackId, next)}
                  onNewTab={() => openLauncher(trackId)}
                  onDissolve={() => dissolveTrack(trackId)}
                  onTeardown={() => teardownTrack(trackId, label)}
                  dragProps={makeDragProps({ kind: "track", key: trackKeyStr })}
                  dropPos={dropPosFor(trackKeyStr)}
                />
                {/* ONE card per track (Model B). The track header (TrackRow) is a
                    seclabel sitting ABOVE the card; its tabs, with any shared
                    branch's cluster in place, live inside this bordered container.
                    The launcher's branch picker chooses which branch a new tab
                    lands in, so the header's + covers every branch. */}
                {!trackCollapsed && (
                  <div
                    class={`rail-group rail-track-card${dropPosFor(`card:${trackId}`) ? " drop-into" : ""}`}
                    {...makeCardDropProps(trackId)}
                  >
                    <div class="rail-group-body">
                      {entries.map((entry) => {
                        if (entry.kind === "flat") {
                          return (
                            <RailFragment key={entry.key}>
                              {renderReviewRows(entry.reviews, trackKeyStr, 3)}
                              {entry.pane ? renderPaneRow(entry.pane, trackId, trackKeyStr, 3, true) : null}
                            </RailFragment>
                          );
                        }
                        return (
                          <div class="rail-subgroup" key={entry.rowKey}>
                            <BranchRow
                              label={entry.branch}
                              collapsed={entry.collapsed}
                              childCount={entry.childCount}
                              dim={entry.members.some((w) => passesFilter(w, filter))}
                              rowKey={entry.rowKey}
                              parentKey={trackKeyStr}
                              tabIndex={entry.rowKey === activeRowKey ? 0 : -1}
                              onToggle={() => toggleCollapse(entry.rowKey)}
                            />
                            {!entry.collapsed && (
                              <div class="rail-group-body">
                                {renderReviewRows(entry.reviews, entry.rowKey, 4)}
                                {entry.members.map((w) => renderPaneRow(w, trackId, entry.rowKey, 4, false))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </RailFragment>
            );
          })}
          <ActivitySection
            activity={activity}
            collapsed={activityCollapsed}
            activeRowKey={activeRowKey}
          />
        </div>
      </div>
      {!LEAN && (
        <div class="rail-critter-dock">
          <Tamagotchi />
        </div>
      )}
    </aside>
  );
}

// Plain fragment passthrough (keeps the flat row sequence the CSS sibling
// selectors depend on, since they rely on adjacency, not nesting).
function RailFragment({ children }) {
  return <>{children}</>;
}
