// Pure transforms for the left-rail attention zone — no signals, no DOM.
// Mirrors railTree.js's posture (consumed by render, testable in isolation).
// This is the one unit-tested frontend module; keep it pure.

// A live needs-input row is "soft" when it's only there because Claude's reply
// ended in a question (asked_question) with no actual blocking dialog open
// (waiting_for unset). These are the rows the user can click to dismiss; real
// dialogs (waiting_for set: permission / AskUserQuestion) stay sticky.
export function isSoftQuestion(w) {
  return !!w?.asked_question && !w?.waiting_for;
}

// Drop dismissed-pids whose pane is no longer in `state`, so a pane that
// re-enters the state later re-appears (dismissal is scoped to one episode).
// Used for both needs-input soft questions and Ready done-rows.
export function prunedStateDismissals(dismissedPids, windows, state) {
  const active = new Set(
    (windows || []).filter((w) => w.state === state).map((w) => w.pid)
  );
  const next = new Set();
  for (const pid of dismissedPids) if (active.has(pid)) next.add(pid);
  return next;
}

// Union of live needs-input panes + unacked need_human events, ordered
// live-first then events newest-first. `dismissedNeedsPids` hides live rows the
// user has clicked away (only soft-question rows are ever added — see the
// component); they reappear once the pane leaves needs-input (prune above).
export function buildNeedsYou(windows, alertItems, dismissedIds, dismissedNeedsPids = new Set()) {
  const byTarget = indexByTarget(windows);
  const live = (windows || [])
    .filter((w) => w.state === "needs-input")
    .filter((w) => !dismissedNeedsPids.has(w.pid))
    .map((w) => ({ kind: "live", pid: w.pid, w }));
  // No reason field here: the human label is rendered in the component via
  // waitLabel(w.waiting_for). window_view.py forces asked_question=False for
  // mapped live sessions, so a flag-derived label would be dead in prod;
  // waiting_for carries the real distinction (incl. AskUserQuestion).
  const events = (alertItems || [])
    .filter((r) => r.kind === "need_human")
    .filter((r) => !dismissedIds.has(r.id))
    .filter((r) => !isAcked(r, byTarget))
    .sort((a, b) => b.ts - a.ts)
    .map((r) => ({
      kind: "event",
      id: r.id,
      pane_id: r.pane_id,
      target: r.target,
      w: byTarget[r.target] || null,
      message: r.message,
      ts: r.ts,
      session: r.session,
      name: r.name,
    }));
  return [...live, ...events];
}

// The green counterpart to buildNeedsYou: live "done" panes (Claude finished,
// unacked) + unacked done events, live-first then events newest-first, one row
// per pane. A done event whose target is already a live row is dropped —
// notify(done) fires at the same moment the pane's state flips, so the
// duplicate is the common case — and a pane's older events fold into its
// newest, which carries the message.
export function buildReady(windows, alertItems, dismissedIds, dismissedReadyPids = new Set()) {
  const byTarget = indexByTarget(windows);
  const live = (windows || [])
    .filter((w) => w.state === "done")
    .filter((w) => !dismissedReadyPids.has(w.pid))
    .map((w) => ({ kind: "live", pid: w.pid, w }));
  const listed = new Set(live.map((r) => r.w.target));
  const events = (alertItems || [])
    .filter((r) => r.kind === "done")
    .filter((r) => !dismissedIds.has(r.id))
    .filter((r) => !isAcked(r, byTarget))
    .sort((a, b) => b.ts - a.ts)
    .filter((r) => {
      if (listed.has(r.target)) return false;
      listed.add(r.target);
      return true;
    })
    .map((r) => ({
      kind: "event",
      id: r.id,
      pane_id: r.pane_id,
      target: r.target,
      w: byTarget[r.target] || null,
      message: r.message,
      ts: r.ts,
      session: r.session,
      name: r.name,
    }));
  return [...live, ...events];
}

// An event is acked once the user has engaged the pane after it fired:
// max(focused_at, acted_at) > event.ts. Missing window → not acked.
// Note: the payload's `acted_at` already folds in the persisted modal-open
// "acked_at" stamp (window_view.py), so opening the modal also acks — this is
// intentionally more generous than the spec's literal rule, matching the
// "however you got there" goal.
export function isAcked(event, windowByTarget) {
  const w = windowByTarget[event.target];
  if (!w) return false;
  return Math.max(w.focused_at || 0, w.acted_at || 0) > event.ts;
}

// How long an unanswered question has been waiting, as a severity tier. A
// question that has sat for an hour is a different event from one raised a
// minute ago, and rendering them identically is how a blocked pane stays
// blocked: over a 3-day run a spawned session's request for a scheduling
// decision was answered twice WITHOUT being read, because nothing about the
// display changed as it aged. Thresholds are deliberate constants, matching
// the memHint tiering idiom.
const WAIT_STALE_S = 600;    // 10 min — past a plausible "just stepped away"
const WAIT_URGENT_S = 3600;  // 1 hour — this pane has been parked, not paused

export function waitTier(sinceTs, nowS) {
  const age = (nowS || 0) - (sinceTs || 0);
  if (age >= WAIT_URGENT_S) return "urgent";
  if (age >= WAIT_STALE_S) return "stale";
  return "fresh";
}

// pid -> ts of the OLDEST unanswered need_human for that pane. Oldest, not
// newest: a pane that asked three times has been waiting since the first ask,
// and taking the newest would reset its age on every repeat — exactly the
// case that most needs escalating.
//
// The same predicate as buildNeedsYou (isAcked + dismissals), so waitingPanes
// ages a pane only by questions it still lists.
export function awaitingReplyByPid(windows, alertItems, dismissedIds = new Set()) {
  const byTarget = indexByTarget(windows);
  const out = new Map();
  for (const r of alertItems || []) {
    if (r.kind !== "need_human") continue;
    if (dismissedIds.has(r.id)) continue;
    if (isAcked(r, byTarget)) continue;
    const pid = byTarget[r.target]?.pid;
    if (!pid) continue;
    const prev = out.get(pid);
    if (prev === undefined || r.ts < prev) out.set(pid, r.ts);
  }
  return out;
}

// Panes waiting on you, one entry each: a pane can have both a live
// needs-input row and an unacked need_human event (Claude notifies while its
// pane sits waiting), and the rail lists both. A pane waits since the earlier
// of the server's needs-input stamp (needs_since, which survives a reload) and
// its oldest unanswered event, the rail's own urgency tier
// (awaitingReplyByPid). Next's asks (and through them the critter's line) and the
// dock badge all count these, so none can disagree with the rail. Map of
// key -> { row, since, message }; a live row wins over an event row for the
// same pane, and `message` is the newest unanswered need_human's: the agent's
// own words, when it gave any.
export function waitingPanes(windows, alertItems, dismissedIds = new Set(), dismissedNeedsPids = new Set(), nowSec = 0) {
  const asked = awaitingReplyByPid(windows, alertItems, dismissedIds);
  const waiting = new Map();
  for (const r of buildNeedsYou(windows, alertItems, dismissedIds, dismissedNeedsPids)) {
    const key = r.w?.pid != null ? `pid:${r.w.pid}` : `target:${r.target}`;
    const since = Math.min(
      r.kind === "event" ? r.ts : (r.w.needs_since || nowSec),
      ...(r.w?.pid != null && asked.has(r.w.pid) ? [asked.get(r.w.pid)] : []),
    );
    const prev = waiting.get(key);   // events arrive newest-first
    waiting.set(key, {
      row: prev?.row.kind === "live" ? prev.row : r,
      since: prev ? Math.min(prev.since, since) : since,
      message: prev?.message || (r.kind === "event" ? r.message : null) || null,
    });
  }
  return waiting;
}

// One PR, however many panes show it.
export const prKey = (w) => `${w.repo_slug || w.repo_key || ""}#${w.pr}`;

// An open PR whose checks are red. A merged or closed PR keeps its last ✗, but
// nothing is left to fix.
export function isCiFailing(w) {
  return w?.ci === "✗" && !!w.pr && (!w.pr_state || w.pr_state === "open");
}

// Why a pane is broken, or null: "api" (an API error) or "ci" (its open PR's
// checks are red). The blip, its words (notify/copy.js blipReason), Next's one
// card per PR and the critter all ask this.
export function brokenCause(w) {
  if (w.api_error) return "api";
  if (isCiFailing(w)) return "ci";
  return null;
}

// A finished pane is news for an hour. After that its blip dims, though it
// stays in Next until it's seen.
const DONE_FRESH_S = 3600;

// Whether the dashboard cannot currently observe this pane's state — either an
// agent whose screen/session cannot be read ("unknown") or a capture/build
// failure ("error"). Shared by paneBlip, Header counts, and Detail header.
export function isStateUnknown(w) {
  return w?.state === "unknown" || w?.state === "error";
}

// What a pane's blip says (DESIGN.md's blips), one word per pane: "asks",
// "working", "broken", "done", "done-old", "unknown", "idle" or "shell".
// `asks` is whether Next lists the pane as asking (waitingPanes): a live
// question, less a soft one you've opened, or an unanswered need_human, which
// asks even once the pane has gone idle. A spinner beats broken: an agent
// retrying after an API error, or fixing its red CI, doesn't need you yet.
// An unobservable pane (`state === "unknown"` or `"error"`) never falls
// through to "idle" or "shell" — "dashboard can't see the agent" is distinct
// from quiet, while explicit asks / broken signals still keep priority so the
// rail and Next never disagree.
export function paneBlip(w, nowS, asks = false) {
  if (!w.agent && w.state !== "error") return "shell";
  if (asks) return "asks";
  if (w.state === "working") return "working";
  if (brokenCause(w)) return "broken";
  if (w.state === "done") return nowS - (w.completed_at || 0) < DONE_FRESH_S ? "done" : "done-old";
  if (isStateUnknown(w)) return "unknown";
  return "idle";
}

// What wants you, one entry per pane, in the order ⌘J walks it: panes that
// ask (longest wait first), then broken ones, then buildReady's finished ones.
// Entry: { key, kind: "asks" | "broken" | "done", w, row, since, message }.
// `row` is the buildNeedsYou or buildReady row behind an asks or done entry
// (null for broken), which says how opening it behaves
// (alertFeed.openNextEntry). `w` is null for an event whose pane has closed.
// `message` is an asking pane's newest need_human (waitingPanes), or a done
// event's. A PR failing CI is one entry however many panes show it, as the critter
// counts it, opening the pane that speaks for it (prSpeaker); its other panes
// still show broken in the strip and the tree, and keep their own done news.
// A pane that sent notify(done) and went back to work keeps its done entry
// until you've seen it: its stripe says working, its reason done.
export function buildNext(windows, alertItems, dismissedIds = new Set(), dismissedNeedsPids = new Set(),
  dismissedReadyPids = new Set(), nowS = 0) {
  const asks = [...waitingPanes(windows, alertItems, dismissedIds, dismissedNeedsPids, nowS)]
    .sort((a, b) => a[1].since - b[1].since)
    .map(([key, { row, since, message }]) => ({ key: `asks:${key}`, kind: "asks", w: row.w, row, since, message }));
  const asking = new Set(asks.map((e) => e.w?.pid).filter(Boolean));
  const broken = [];
  const prAt = new Map();   // prKey -> its entry's index in `broken`
  for (const w of windows || []) {
    if (paneBlip(w, nowS, asking.has(w.pid)) !== "broken") continue;
    const entry = { key: `broken:${w.pid}`, kind: "broken", w, row: null, since: null, message: null };
    const at = brokenCause(w) === "ci" ? prAt.get(prKey(w)) : undefined;
    if (at === undefined) {
      if (brokenCause(w) === "ci") prAt.set(prKey(w), broken.length);
      broken.push(entry);
    } else if (prSpeaker(w) < prSpeaker(broken[at].w)) {
      broken[at] = entry;
    }
  }
  const taken = new Set([...asking, ...broken.map((e) => e.w.pid)]);
  const done = buildReady(windows, alertItems, dismissedIds, dismissedReadyPids)
    .filter((r) => !taken.has(r.w?.pid))
    .map((r) => ({
      key: r.w ? `done:pid:${r.w.pid}` : `done:target:${r.target}`, kind: "done", w: r.w, row: r,
      since: r.kind === "live" ? r.w.completed_at : r.ts,
      message: r.kind === "event" ? r.message : null,
    }));
  return [...asks, ...broken, ...done];
}

// Which of a failing PR's panes its one Next card opens, lowest first: one
// that finished (it has news, and most likely pushed), then the one that
// linked the PR, as notify/detect.js lets the linked pane speak for it.
function prSpeaker(w) {
  if (w.state === "done") return 0;
  return w.pr_linked ? 1 : 2;
}

// The entry ⌘J opens: the first one this walk hasn't opened (`opened`, a set
// of entry keys), skipping the pane already on screen. Opening a done card or
// a soft question removes it, so walking by position would fall back to the
// top on every press. Once every entry has been opened, the walk starts over.
export function nextToOpen(entries, selectedPid, opened) {
  const elsewhere = entries.filter((e) => !e.w || String(e.w.pid) !== String(selectedPid));
  return elsewhere.find((e) => !opened.has(e.key)) || elsewhere[0] || null;
}

// Which inline control an attention entry offers:
// - "permission": Allow (Open, for a clipped command) / Deny (server named a
//   verifiable permission prompt)
// - "reply": inline reply input (live Claude pane with no blocking dialog:
//   a need_human event or a soft asked_question)
// - null: open-only (closed/non-Claude pane, or a blocking non-permission
//   dialog such as AskUserQuestion where /api/pane/reply always 409s)
export function cardActionKind(e) {
  if (e?.kind !== "asks" || !e.w?.pid || e.w.agent !== "claude") return null;
  if (e.w.pending_permission?.request_id) return "permission";
  if (e.w.state !== "needs-input" || isSoftQuestion(e.w)) return "reply";
  return null;
}

// Whether a permission's card or banner shows only part of the Bash command
// that Allow would run: the hook keeps its start and its end around an "…"
// (pane_permission_hook._clip). A command with an "…" of its own counts too.
export function isCommandClipped(perm) {
  return perm.tool === "Bash" && perm.summary.includes("…");
}

// Step the keyboard attention cursor forward (+1) or backward (-1) across
// `entries`, wrapping cleanly at both ends. When unset or pointing at an entry
// that has since left the queue, forward lands on the first entry and backward
// lands on the last.
export function stepNextCursor(entries, currentKey, delta) {
  if (!entries?.length) return null;
  const idx = currentKey ? entries.findIndex((e) => e.key === currentKey) : -1;
  if (idx < 0) return delta < 0 ? entries[entries.length - 1].key : entries[0].key;
  const nextIdx = (idx + delta + entries.length) % entries.length;
  return entries[nextIdx].key;
}

export function resolveAttentionEntry(entries, cursorKey) {
  if (!cursorKey || !entries?.length) return null;
  return entries.find((e) => e.key === cursorKey) || null;
}

// Drop "answered" permission entries whose request_id is no longer live on any
// window (keeping in-flight "allow"/"deny" entries intact) so the status map
// never grows unbounded across long sessions.
export function prunedPermActionStatus(statusMap, windows) {
  const liveIds = new Set(
    (windows || []).map((w) => w.pending_permission?.request_id).filter(Boolean),
  );
  let changed = false;
  const next = {};
  for (const [id, state] of Object.entries(statusMap || {})) {
    if (state === "answered" && !liveIds.has(id)) {
      changed = true;
      continue;
    }
    next[id] = state;
  }
  return changed ? next : statusMap;
}

// Which entry keyboard `a` acts on: when the cursor is set, ONLY that entry
// (never silently falling through to another pane if it vanished); when no
// cursor is set, the top entry only if it is a verifiable permission.
export function permissionTargetFor(entries, cursorKey) {
  if (!entries?.length) return null;
  if (cursorKey) {
    const active = resolveAttentionEntry(entries, cursorKey);
    return active && cardActionKind(active) === "permission" ? active : null;
  }
  return cardActionKind(entries[0]) === "permission" ? entries[0] : null;
}

// Which entry keyboard `r` focuses for reply: when the cursor is set, ONLY
// that entry if replyable (never silently jumping to another pane if it
// vanished); when no cursor is set, the first replyable entry.
export function replyTargetFor(entries, cursorKey) {
  if (!entries?.length) return null;
  if (cursorKey) {
    const active = resolveAttentionEntry(entries, cursorKey);
    return active && cardActionKind(active) === "reply" ? active : null;
  }
  return entries.find((e) => cardActionKind(e) === "reply") || null;
}

// Live "working" panes, in /api/state order. A pure mirror of pane state —
// no events, no dismissals: rows appear and disappear with the spinner.
export function buildRunning(windows) {
  return (windows || [])
    .filter((w) => w.state === "working")
    .map((w) => ({ kind: "live", pid: w.pid, w }));
}

// Resolve the pinned-pid list against live windows, in pin order; dead ids
// dropped silently (render-time pruning — never persist-prune, or a
// transiently-absent pane loses its pin).
export function resolvePinned(pinnedPids, windows) {
  const byPid = {};
  for (const w of windows || []) byPid[w.pid] = w;
  return (pinnedPids || []).map((pid) => byPid[pid]).filter(Boolean);
}

// The low-signal Activity feed: everything that isn't need_human.
export function buildActivity(alertItems) {
  return (alertItems || []).filter(
    (r) => r.kind === "done" || r.kind === "info"
  );
}

function indexByTarget(windows) {
  const m = {};
  for (const w of windows || []) m[w.target] = w;
  return m;
}
