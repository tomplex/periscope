// Menu bar extra (Tauri tray icon) snapshot builder and reactive bridge.
// Pure helpers build the exact JSON payload `src-tauri/src/tray.rs` renders:
// waiting badge count (identical to feed.js's dock badge), NEEDS YOU / WORKING /
// DONE pane lists, a concise usage line, and notification pause status.
// No-op outside the Tauri shell.
import { effect, untracked } from "@preact/signals";
import { openUsageDetails } from "../chrome/UsagePill.jsx";
import { fmtTokens, projectsPastLimit } from "../chrome/usageRules.js";
import { summarizeAccounts } from "../chrome/usageSummary.js";
import { showToast } from "../overlays/Toast.jsx";
import { getNotifyPrefs, prefsSignal } from "../prefs.js";
import { openNeedsPane, openReadyPane, revealPane, selectPane } from "../split/alertFeed.js";
import { buildReady, buildRunning, waitingPanes } from "../split/attention.js";
import {
  accounts,
  alerts,
  dismissedAlertIds,
  dismissedNeedsPids,
  dismissedReadyPids,
  stateSeq,
  usage,
  windows,
} from "../store.js";
import { inTauri, onTrayAction, updateTray } from "../tauri.js";
import { paneLabel } from "../util.js";
import { clip } from "./copy.js";
import { waitingBadgeCount } from "./feed.js";
import {
  clearExpiredPause,
  formatPauseTime,
  isNotificationsPaused,
  notificationsPausedUntil,
  toggleNotificationPause,
} from "./pause.js";

export const MAX_SECTION_PANES = 15;

function fmtMeter(item) {
  const pct = Math.round(item.m.percent ?? 0);
  if (projectsPastLimit(item.m)) {
    const cands = [item.m.projected_percent, item.m.projected_recent].filter((v) => v != null);
    const hi = Math.round(Math.max(...cands));
    return `${item.label} ${pct}% →${hi}%`;
  }
  return `${item.label} ${pct}%`;
}

// Concise single-line usage summary built on summarizeAccounts / usageRules.js.
// Empty string when no usage data is available so the tray omits the row.
export function formatUsageLine({ usage: u, accounts: registry = [], nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const available = summarizeAccounts(u?.plan, nowSec, registry || []).filter((a) => a.available);
  if (available.length) {
    const multi = (registry || []).length > 1 || available.length > 1;
    if (!multi) {
      const a = available[0];
      const session = a.meters.find((x) => x.key === "session");
      const nonSession = a.meters.filter((x) => x.key !== "session");
      const topWeek = nonSession.length
        ? nonSession.reduce((best, x) => ((x.m.percent || 0) > (best.m.percent || 0) ? x : best))
        : null;
      const picks = session && topWeek ? [session, topWeek] : [a.headline];
      return `Usage: ${picks.map(fmtMeter).join(" · ")}${a.stale ? " (stale)" : ""}`;
    }
    const parts = available.map((a) => `${a.label} ${fmtMeter(a.headline)}${a.stale ? " (stale)" : ""}`);
    return `Usage: ${parts.join(" · ")}`;
  }

  const fb = u?.fallback;
  if (fb?.available) {
    const active = (fb.input_tokens || 0) + (fb.cache_creation_tokens || 0) + (fb.output_tokens || 0);
    return `Usage: 5h ${fmtTokens(active)} tokens`;
  }
  return "";
}

function trayPane(w, row = null) {
  const pid = w?.pid != null ? String(w.pid) : "";
  const target = w?.target || row?.target || "";
  const rawLabel = w ? paneLabel(w) : row?.name || row?.session || target || "Session";
  const label = clip(rawLabel, 28);
  const parts = [];
  const session = w?.session || row?.session || "";
  const branch = w?.branch || "";
  if (session && session !== rawLabel) parts.push(session);
  if (branch && branch !== rawLabel) parts.push(branch);
  const subtitle = clip(parts.join(" · "), 36);
  return { pid, target, label, subtitle };
}

function paneKey(item) {
  return item.pid ? `pid:${item.pid}` : `target:${item.target}`;
}

// Pure tray snapshot builder. `badge` shares waitingBadgeCount with feed.js so
// the menu bar count and dock badge never disagree.
export function buildTrayState({
  windows: ws = [],
  alerts: alertItems = [],
  dismissedAlertIds: dAlerts = new Set(),
  dismissedNeedsPids: dNeeds = new Set(),
  dismissedReadyPids: dReady = new Set(),
  usage: u = null,
  accounts: registry = [],
  prefs = { badge: true },
  pausedUntil = null,
  now = Date.now(),
} = {}) {
  const nowSec = now / 1000;
  const waiting = waitingPanes(ws, alertItems, dAlerts, dNeeds, nowSec);
  const badge = waitingBadgeCount(waiting, prefs);

  const taken = new Set();
  const needs_you = [];
  for (const entry of [...waiting.values()].sort((a, b) => a.since - b.since)) {
    const item = trayPane(entry.row.w, entry.row);
    const k = paneKey(item);
    if (taken.has(k)) continue;
    taken.add(k);
    if (needs_you.length < MAX_SECTION_PANES) needs_you.push(item);
  }

  const working = [];
  for (const r of buildRunning(ws)) {
    const item = trayPane(r.w, r);
    const k = paneKey(item);
    if (taken.has(k)) continue;
    taken.add(k);
    if (working.length < MAX_SECTION_PANES) working.push(item);
  }

  const done = [];
  for (const r of buildReady(ws, alertItems, dAlerts, dReady)) {
    const item = trayPane(r.w, r);
    const k = paneKey(item);
    if (taken.has(k)) continue;
    taken.add(k);
    if (done.length < MAX_SECTION_PANES) done.push(item);
  }

  const paused_until = isNotificationsPaused(pausedUntil, now) ? formatPauseTime(pausedUntil) : "";

  return {
    badge,
    needs_you,
    working,
    done,
    usage: formatUsageLine({ usage: u, accounts: registry, nowSec }),
    paused_until,
  };
}

function safeToast(toastFn, msg) {
  if (!toastFn) return;
  // Toast.jsx schedules its enter frame via requestAnimationFrame; skip in
  // headless environments unless a custom toast callback was injected.
  if (toastFn === showToast && typeof requestAnimationFrame !== "function") return;
  toastFn(msg, "info", 3000);
}

// Testable reactive sync factory. Dedupes identical serialized payloads and
// routes Rust tray actions (`reveal`, `toggle_pause`, `open_usage`).
export function createTraySync(deps = {}) {
  const {
    inTauri: checkTauri = inTauri,
    updateTray: pushTray = updateTray,
    onTrayAction: subscribeAction = onTrayAction,
    selectPane: doSelectPane = selectPane,
    openReadyPane: doOpenReadyPane = openReadyPane,
    openNeedsPane: doOpenNeedsPane = openNeedsPane,
    revealPane: doRevealPane = revealPane,
    openUsageDetails: doOpenUsage = openUsageDetails,
    now: getNow = () => Date.now(),
    togglePause: doTogglePause = () => toggleNotificationPause(getNow()),
    toast: doToast = showToast,
  } = deps;

  if (!checkTauri()) return { dispose: () => {} };

  const unlisten = subscribeAction((payload = {}) => {
    const action = payload?.action;
    if (action === "reveal") {
      // Match openFromBanner & rail openers: resolve by pid first (survives
      // tmux renumber), then dismiss done / soft-question rows cleanly.
      const pid = payload.pid;
      const w = pid ? (windows.peek() || []).find((x) => String(x.pid) === String(pid)) : null;
      if (w) {
        if (w.state === "done") doOpenReadyPane(w);
        else if (w.state === "needs-input") doOpenNeedsPane(w);
        else doSelectPane(w);
      } else if (payload.target) {
        doRevealPane(payload.target);
      }
    } else if (action === "toggle_pause") {
      const until = doTogglePause();
      safeToast(
        doToast,
        until ? `Notifications paused until ${formatPauseTime(until)}` : "Notifications resumed",
      );
    } else if (action === "open_usage") {
      doOpenUsage();
    }
  });

  let lastJson = null;
  const disposeEffect = effect(() => {
    // Track state updates, pause deadline, dismissals, and notify prefs so
    // any change pushes immediately to the menu bar.
    stateSeq.value;
    notificationsPausedUntil.value;
    const dAlerts = dismissedAlertIds.value;
    const dNeeds = dismissedNeedsPids.value;
    const dReady = dismissedReadyPids.value;
    prefsSignal.value;

    untracked(() => {
      try {
        const ws = windows.peek() || [];
        const alertList = alerts.peek();
        // Skip the pre-load empty state on reload/recycle so the live tray
        // badge and menu aren't wiped before the first /api/state lands.
        if (alertList === null && ws.length === 0) return;

        const nowMs = getNow();
        clearExpiredPause(nowMs);
        const snap = buildTrayState({
          windows: ws,
          alerts: alertList || [],
          dismissedAlertIds: dAlerts,
          dismissedNeedsPids: dNeeds,
          dismissedReadyPids: dReady,
          usage: usage.peek(),
          accounts: accounts.peek() || [],
          prefs: getNotifyPrefs(),
          pausedUntil: notificationsPausedUntil.peek(),
          now: nowMs,
        });
        const json = JSON.stringify(snap);
        if (json === lastJson) return;
        lastJson = json;
        pushTray(snap);
      } catch (e) {
        console.error("[tray] sync failed", e);
      }
    });
  });

  return {
    dispose: () => {
      disposeEffect();
      unlisten?.();
    },
  };
}

let started = false;

export function startTraySync() {
  if (started || !inTauri()) return;
  started = true;
  createTraySync();
}
