// The cross-pane alert feed: exposes `alertItems` as the read model and the
// row behaviours the rail and the critter share. The list itself arrives on the
// pushed /api/state blob (store.alerts) rather than a poll of its own, so it
// shares the state hub's transport and its notify()-driven kick — an alert
// lands as soon as the tool call that raised it returns. Native banners and
// the dock badge are notify/feed.js's. Started once from Split.jsx.
import { batch, computed, effect, signal } from "@preact/signals";
import * as prefs from "../prefs.js";
import {
  alerts, dismissedAlertIds, dismissedNeedsPids, dismissedReadyPids, paneActiveTab, railSelection, setActiveTab, windows,
} from "../store.js";
import { onNotificationClick } from "../tauri.js";
import {
  buildNext, isSoftQuestion, nextToOpen, permissionTargetFor, replyTargetFor, resolveAttentionEntry, stepNextCursor,
} from "./attention.js";
import { releaseFreeze } from "./layoutFreeze.js";
import { closeLeanRail, LEAN, railHidden, togglePanel } from "./panels.js";

// The pushed feed IS the read model — re-exported so consumers keep importing
// alerts from the module that owns their semantics.
export const alertItems = alerts;

// The rail's Next queue (attention.buildNext) with the rail's dismissals,
// built once per state for its cards, the blips and ⌘J. Its clock moves with
// the poll: the time only stands in for a question's missing needs_since.
export const nextEntries = computed(() => buildNext(windows.value, alerts.value, dismissedAlertIds.value,
  dismissedNeedsPids.value, dismissedReadyPids.value, Math.floor(Date.now() / 1000)));

// The panes Next lists as asking, and since when. Every blip takes its asks
// from here (attention.paneBlip), so the strip, the blip column, Next's
// stripes, PINNED and the tree rows can't disagree about a pane's state.
export const waitingSince = computed(() =>
  new Map(nextEntries.value.filter((e) => e.kind === "asks" && e.w).map((e) => [e.w.pid, e.since])));

// Which pane the rail has selected, or null. railSelection is a string
// highlight-key ("pane:<pid>" | "review:<repo>/<slug>" | "reviews" | null) —
// only the pane form carries a pid.
export function selectedPid(selection) {
  if (typeof selection !== "string") return null;
  return selection.startsWith("pane:") ? selection.slice("pane:".length) : null;
}

let started = false;

// Reveal a pane from an alert/native-notification click via inline rail
// selection. No-op when the pane isn't in the live window list (closed
// since the alert fired).
export function revealPane(target) {
  if (!target) return;
  selectPane((windows.value || []).find((x) => x.target === target));
}

// Select a live window inline in the rail, as clicking its row does.
export function selectPane(w) {
  if (!w?.pid) return;
  closeLeanRail();
  railSelection.value = `pane:${w.pid}`;
  prefs.setLastSelected({ kind: "pane", pid: w.pid });
}

// Put a pane's terminal in front of its documents and its transcript: only the
// dialog there has the whole of a clipped command.
export function showTerminal(w) {
  if ((paneActiveTab.peek()[w.pid] || "pane") !== "pane") setActiveTab(w.pid, "pane");
  if (prefs.getDetailMode(w.pid) === "transcript") prefs.setDetailMode(w.pid, "terminal");
}

// What opening a pane that asks or finished does, shared by the rail's Next
// cards and the critter so the two can't drift. A soft
// question (no real dialog) is dismissed for this episode; a real dialog stays
// sticky. A done row is always dismissed: selecting normally acks it through
// the terminal's WS connect, but an already-selected pane won't reconnect.
export function openNeedsPane(w) {
  if (isSoftQuestion(w)) dismissedNeedsPids.value = new Set([...dismissedNeedsPids.value, w.pid]);
  selectPane(w);
}

// Mark a finished pane seen without opening it: a done banner's Mark seen, or
// a done card's ×. Its notify(done) events are the same news: buildReady
// hides them only while the live row shows, so they'd take its place.
export function markReadySeen(w) {
  if (!w?.pid) return;
  dismissedReadyPids.value = new Set([...dismissedReadyPids.value, w.pid]);
  dismissEvents("done", w.target);
}

// Dismiss every unacked `kind` event a pane has raised: an asking card's ×
// covers all its questions, not just the one on the card.
export function dismissEvents(kind, target) {
  releaseFreeze();
  const ids = (alerts.value || []).filter((r) => r.kind === kind && r.target === target).map((r) => r.id);
  if (ids.length) dismissedAlertIds.value = new Set([...dismissedAlertIds.value, ...ids]);
}

// Dismiss an inline-replied ask (need_human event and/or soft question) and
// release the layout freeze once so the card clears even while hovered.
export function markNeedsAnswered(e) {
  batch(() => {
    if (e.row?.kind === "event" || e.message) {
      const target = e.w?.target || e.row?.target;
      const ids = (alerts.value || []).filter((r) => r.kind === "need_human" && r.target === target).map((r) => r.id);
      if (ids.length) dismissedAlertIds.value = new Set([...dismissedAlertIds.value, ...ids]);
    }
    if (isSoftQuestion(e.w)) {
      dismissedNeedsPids.value = new Set([...dismissedNeedsPids.value, e.w.pid]);
    }
    releaseFreeze();
  });
}

export function openReadyPane(w) {
  markReadySeen(w);
  selectPane(w);
}

// What opening a Next entry (attention.buildNext) does: a live question or
// finished pane opens as above, an event reveals its pane, and a broken pane
// is selected.
export function openNextEntry(e) {
  attnCursorKey.value = null;
  replyFocusRequest.value = null;
  releaseFreeze();
  if (e.kind === "broken") selectPane(e.w);
  else if (e.row.kind === "event") revealPane(e.row.target);
  else if (e.kind === "asks") openNeedsPane(e.w);
  else openReadyPane(e.w);
}

// Keyboard cursor over `nextEntries` (`j` / `k` / `Enter` / `a` / `r`).
// Holds the highlighted entry's `key`, or null when no card is highlighted.
export const attnCursorKey = signal(null);

// Pending focus request for inline reply (`r`), `{ key, seq }` or null.
// Consumed by <NextQueue> (classic / open lean rail) or <BlipColumn> (lean).
export const replyFocusRequest = signal(null);
let replyFocusSeq = 0;

// Shared per-request_id permission action state ("allow" | "deny" | "answered")
// so keyboard `a` and inline Allow/Deny buttons stay in sync and guard against
// double-trigger while a request is in flight or already answered.
export const permActionStatus = signal({});

export function setPermActionStatus(reqId, status) {
  if (!reqId) return;
  const cur = permActionStatus.peek();
  if (status == null) {
    if (!(reqId in cur)) return;
    const next = { ...cur };
    delete next[reqId];
    permActionStatus.value = next;
    return;
  }
  permActionStatus.value = { ...cur, [reqId]: status };
}

// The entries visible on the active attention surface: in lean mode with the
// rail hidden, BlipColumn only renders entries with a live window (e.w != null).
export function visibleAttentionEntries() {
  const entries = nextEntries.value;
  return LEAN && railHidden.value ? entries.filter((e) => e.w != null) : entries;
}

// The tile whose flyout the lean column shows, `{ key, rect }`, or null.
export const flyoutAt = signal(null);

// Goes up with each highlight, so that highlighting an entry again makes the
// lean column show its flyout again.
export const highlightCount = signal(0);

const isNextCollapsed = () => prefs.getRailCollapsed()["sec:next"] === true;

// Put the attention cursor on an entry and show its card: releases any layout
// freeze so the rendered queue matches the cursor, and uncollapses Next.
export function highlightAttentionEntry(key) {
  releaseFreeze();
  attnCursorKey.value = key;
  highlightCount.value += 1;
  if (isNextCollapsed()) prefs.setRailCollapsedKey("sec:next", false);
  if (!LEAN && railHidden.value) togglePanel("rail");
}

// Whether an entry's card is on screen with the attention cursor on it. With
// lean's rail closed, its card is the flyout, which the pointer can close or
// move to another pane.
export function isAttentionEntryHighlighted(key) {
  if (attnCursorKey.value !== key || isNextCollapsed()) return false;
  return !railHidden.value || (LEAN && flyoutAt.value?.key === `next:${key}`);
}

// The cursor goes with the permission request that its card showed: a pane's
// next request needs its own highlight before `a` approves it.
let highlighted = {};
effect(() => {
  const key = attnCursorKey.value;
  const request = resolveAttentionEntry(nextEntries.value, key)?.w?.pending_permission?.request_id;
  const isOtherRequest = key !== null && key === highlighted.key && request !== highlighted.request;
  highlighted = { key, request };
  if (isOtherRequest) clearAttentionCursor();
});

// Move the attention cursor forward (+1) or backward (-1). Returns the newly
// highlighted entry (or null when empty).
export function stepAttentionCursor(delta) {
  const entries = visibleAttentionEntries();
  const nextKey = stepNextCursor(entries, attnCursorKey.value, delta);
  if (!nextKey) return null;
  highlightAttentionEntry(nextKey);
  return resolveAttentionEntry(entries, nextKey);
}

export function clearAttentionCursor() {
  attnCursorKey.value = null;
  replyFocusRequest.value = null;
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active?.matches?.(".next-name, .blip-col-tile[data-attn-key]")) active.blur?.();
}

// Open the currently highlighted attention entry (`Enter`). Returns the opened
// entry, or null if no cursor is active.
export function openAttentionCursor() {
  const entry = resolveAttentionEntry(visibleAttentionEntries(), attnCursorKey.value);
  if (!entry) return null;
  openNextEntry(entry);
  return entry;
}

// The verifiable permission entry `a` should act on right now, or null.
export function targetPermissionEntry() {
  return permissionTargetFor(visibleAttentionEntries(), attnCursorKey.value);
}

// Focus the inline reply input of the active (or first) replyable entry (`r`).
// Highlights the entry so <NextQueue> / lean <BlipColumn> mounts and focuses
// its `.next-reply-input`.
export function focusAttentionReply() {
  const target = replyTargetFor(visibleAttentionEntries(), attnCursorKey.value);
  if (!target) return null;
  highlightAttentionEntry(target.key);
  replyFocusRequest.value = { key: target.key, seq: ++replyFocusSeq };
  return target;
}

export function clearReplyFocusRequest(seq) {
  if (replyFocusRequest.peek()?.seq === seq) replyFocusRequest.value = null;
}

// What × on a Next card does, or null when the card has none: a done card
// marks its pane seen; an event's card dismisses every unanswered event of
// that kind the pane raised. A live question and a broken pane leave on their
// own.
export function dismissalFor(e) {
  if (e.row?.kind === "event") return () => dismissEvents(e.kind === "asks" ? "need_human" : "done", e.row.target);
  if (e.kind === "done") return () => markReadySeen(e.w);
  return null;
}

// Next's "mark all seen": every done card's ×, as one write.
export function markDoneCardsSeen(entries) {
  batch(() => {
    for (const e of entries) if (e.kind === "done") dismissalFor(e)();
  });
}

// The Next entries ⌘J has opened in this walk (attention.nextToOpen).
let opened = new Set();

// ⌘J: open the first entry this walk hasn't, skipping the pane on screen;
// once every entry has been opened, the walk starts over.
export function openNext() {
  const entries = nextEntries.value;
  const live = new Set(entries.map((x) => x.key));
  opened = new Set([...opened].filter((k) => live.has(k)));
  const e = nextToOpen(entries, selectedPid(railSelection.value), opened);
  if (!e) return;
  if (opened.has(e.key)) opened = new Set();
  opened.add(e.key);
  openNextEntry(e);
}

export function startAlertFeed() {
  if (started) return;
  started = true;
  // An older shell's banner click carries only the pane target (a newer one
  // sends kinds to notify/feed.js instead).
  onNotificationClick((target) => revealPane(target));
}

// Select a branch's review row / the Reviews queue, as clicking them does.
// The persisted pref carries repo + branch (the rail key's slug can't be
// inverted: `--` is ambiguous).
export function selectReview(repo, branch) {
  if (!repo || !branch) return;
  railSelection.value = `review:${repo}/${branch.replace(/\//g, "--")}`;
  prefs.setLastSelected({ kind: "review", repo, branch });
}

export function selectReviewsQueue() {
  railSelection.value = "reviews";
  prefs.setLastSelected({ kind: "reviews" });
}

// Open the in-dashboard History view (`▣ › all` or `▣ › closed`).
export function selectHistory(tab = "all") {
  const norm = tab === "closed" ? "closed" : "all";
  closeLeanRail();
  railSelection.value = `history:${norm}`;
  prefs.setLastSelected({ kind: "history", tab: norm });
}

// Open a past or idle-closed session in the detail area's Transcript tab.
export function selectArchivedSession(sessionId, fromTab = "all") {
  if (!sessionId) return;
  const norm = fromTab === "closed" ? "closed" : "all";
  closeLeanRail();
  railSelection.value = `archived:${norm}:${sessionId}`;
  prefs.setLastSelected({ kind: "archived", session_id: sessionId, fromTab: norm });
}
