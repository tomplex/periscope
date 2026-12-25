// Dashboard state transport. Steady-state updates arrive pushed over
// /ws/state (the server's state hub computes /api/state once and fans it out
// to every tab). The REST /api/state endpoint stays as the fallback when the
// socket is down and as the one-shot forced refresh `poll()`.
//
// Writes the transient signals (`windows`, `projects`, `usage`) and selects the
// pane another app asks for (POST /api/select); never commits while a rename or
// drag is in flight (`editingTarget` / `dragState`) — that preserves the user's
// in-flight input. First poll failure enters the quiet "reconnecting" state
// (ConnectionCue); ≥2 consecutive failures escalate to #connection-banner
// (≈6s). A WS drop alone doesn't trip either while the REST fallback succeeds.

import { selectToApply } from "./select.js";
import { selectPane } from "./split/alertFeed.js";
import { formatFreshness } from "./util.js";
import {
  accounts,
  alerts,
  buildStats,
  closedPanes,
  connectionState,
  dragState,
  editingTarget,
  editor as editorSignal,
  installedAgents,
  lastStateAt,
  launchDefault,
  linearTeamKeys,
  moveTargets,
  projects,
  resources,
  reviews,
  spawnAccount,
  spawnAgent,
  spawnAgentEffort,
  spawnAgentModel,
  spawnEffort,
  spawnModel,
  stateSeq,
  syncTabsFromWindows,
  tmuxLastSaveAt,
  tmuxRunning,
  tracks,
  updateInfo,
  usage,
  wallSpans,
  walls,
  windows,
  workspaces,
} from "./store.js";

const POLL_MS = 3000;
const WS_RETRY_MS = 2000;

// Consecutive failed polls: 1 → quiet "reconnecting…" cue (ConnectionCue);
// ≥2 → #connection-banner ("disconnected").
let consecutivePollFails = 0;

// 1s ticker keeping #connection-banner's freshness tooltip live while
// disconnected. Owned here alongside every other mutation of #connection-banner.
let bannerTimer = null;

// The `at` of the last select request this tab applied (select.js).
let lastSelectAt = null;

function bannerEl() {
  return typeof document === "undefined" ? null : document.getElementById("connection-banner");
}

function syncBannerTitle() {
  const b = bannerEl();
  if (b) b.title = formatFreshness(lastStateAt.value);
}

function startBannerTick() {
  if (bannerTimer) return;
  bannerTimer = setInterval(syncBannerTitle, 1000);
}

function stopBannerTick() {
  if (bannerTimer) {
    clearInterval(bannerTimer);
    bannerTimer = null;
  }
}

export function applyState(data) {
  // finally bumps stateSeq after every applied state, including the early
  // returns below (mid-rename / mid-drag): a consumer that must see one
  // consistent snapshot per pass (the notify feed) watches only stateSeq and
  // peeks at the rest, so it never pairs new alerts with stale windows.
  try {
    // Alerts commit ahead of the rename/drag guard below: they share none of
    // that state, and stalling them would stall the dock badge and native
    // notifications for as long as a drag is held.
    alerts.value = data.alerts || [];
    // user is mid-rename / mid-drag; a commit would blow away their input or
    // destroy the drag source.
    if (editingTarget.value) return;
    if (dragState.value) return;
    windows.value = data.windows || [];
    tmuxRunning.value = data.tmux_running !== false;
    tmuxLastSaveAt.value = data.tmux_last_save_at ?? null;
    projects.value = data.projects || [];
    workspaces.value = data.workspaces || [];
    tracks.value = data.tracks || [];
    syncTabsFromWindows(windows.value);
    // UsagePill reads { plan, fallback, poke, antigravity }. Everything else
    // that reads `usage` (alerts, the mascot) reads `plan`, Claude's accounts.
    usage.value = {
      plan: data.usage_plan,
      fallback: data.usage,
      poke: data.poke || {},
      antigravity: data.usage_antigravity || null,
    };
    updateInfo.value = data.update || null;
    resources.value = data.resources || null;
    buildStats.value = data.build_stats || null;
    accounts.value = data.accounts || [];
    moveTargets.value = data.move_targets || {};
    spawnAccount.value = data.spawn_account || null;
    spawnModel.value = data.spawn_model || null;
    spawnEffort.value = data.spawn_effort || null;
    spawnAgent.value = data.spawn_agent || null;
    spawnAgentModel.value = data.spawn_agent_model || null;
    spawnAgentEffort.value = data.spawn_agent_effort || null;
    launchDefault.value = data.launch_default || null;
    installedAgents.value = data.installed_agents || null;
    walls.value = data.walls || null;
    wallSpans.value = data.wall_spans || [];
    editorSignal.value = data.editor || "";
    linearTeamKeys.value = data.linear_team_keys || [];
    // Another app asked for a pane (POST /api/select): select it as a rail click does.
    const pick = selectToApply(data.select, lastSelectAt, Date.now(), windows.value);
    lastSelectAt = pick.lastAt;
    if (pick.window) selectPane(pick.window);
  } finally {
    stateSeq.value += 1;
  }
}

function markOk() {
  lastStateAt.value = Date.now();
  if (consecutivePollFails > 0 || connectionState.value !== "ok") {
    consecutivePollFails = 0;
    connectionState.value = "ok";
    stopBannerTick();
    const b = bannerEl();
    if (b) {
      b.hidden = true;
      b.removeAttribute("title");
    }
    if (typeof document !== "undefined") document.body?.classList.remove("disconnected");
  }
}

function markFail(msg) {
  consecutivePollFails += 1;
  if (consecutivePollFails >= 2) {
    connectionState.value = "disconnected";
    const b = bannerEl();
    if (b) {
      b.hidden = false;
      b.title = formatFreshness(lastStateAt.value);
    }
    startBannerTick();
    if (typeof document !== "undefined") document.body?.classList.add("disconnected");
  } else {
    connectionState.value = "reconnecting";
  }
  if (msg) console.warn("[periscope]", msg);
}

// Test helper: clear module-local failure counters and transport signals.
export function resetPollState() {
  consecutivePollFails = 0;
  lastSelectAt = null;
  stopBannerTick();
  connectionState.value = "ok";
  lastStateAt.value = null;
  const b = bannerEl();
  if (b) {
    b.hidden = true;
    b.removeAttribute("title");
  }
  if (typeof document !== "undefined") document.body?.classList.remove("disconnected");
}

// One-shot REST refresh. Kept for the forced-refresh path and used as the
// fallback poll while the websocket is down.
export async function poll() {
  if (editingTarget.value) return;
  if (dragState.value) return;
  try {
    const res = await fetch("/api/state");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    applyState(await res.json());
    markOk();
  } catch (e) {
    markFail(`poll failed: ${e.message}`);
  }
}

let started = false;
let stopped = false;
let ws = null;
let fallbackTimer = null;
let retryTimer = null;

// REST fallback while the socket is down. Chained setTimeout, NOT setInterval:
// the next poll is scheduled only after the current one resolves, so a slow
// response can't overlap and commit its (older) snapshot over a newer one —
// the T0.8 guarantee, preserved here on the fallback path.
function startFallbackPoll() {
  if (fallbackTimer) return;
  const tick = async () => {
    await poll(); // poll() has its own try/catch — never rejects
    if (fallbackTimer !== null) fallbackTimer = setTimeout(tick, POLL_MS);
  };
  fallbackTimer = setTimeout(tick, 0); // poll now, then self-chain
}
function stopFallbackPoll() {
  if (fallbackTimer) {
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

// Chained low-frequency JSON poller for convenience feeds (/api/reviews,
// /api/closed). Out-of-order responses drop via a monotonic request id, and a
// failure keeps the last good value — never worth a connection banner.
function makePoller({ url, intervalMs, write }) {
  let timer = null;
  let req = 0;

  async function refresh() {
    const id = ++req;
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      if (id === req) write(data);
    } catch {}
  }

  function start() {
    if (timer) return;
    const tick = async () => {
      await refresh();
      if (timer !== null) timer = setTimeout(tick, intervalMs);
    };
    timer = setTimeout(tick, 0);
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  return { refresh, start, stop };
}

const reviewsPoller = makePoller({
  url: "/api/reviews",
  intervalMs: 10000,
  write: (data) => { reviews.value = data.rows || []; },
});

const closedPoller = makePoller({
  url: "/api/closed",
  intervalMs: 30000,
  write: (data) => { closedPanes.value = Array.isArray(data) ? data : []; },
});

export const refreshReviews = reviewsPoller.refresh;
export const refreshClosedPanes = closedPoller.refresh;

function connectWs() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const sock = new WebSocket(`${proto}//${location.host}/ws/state`);
  ws = sock;
  sock.onmessage = (e) => {
    stopFallbackPoll(); // socket healthy — drop the REST fallback interval
    try {
      applyState(JSON.parse(e.data));
      markOk();
    } catch (err) {
      markFail(`bad frame: ${err.message}`);
    }
  };
  sock.onclose = () => {
    if (stopped) return;
    ws = null;
    // Keep data flowing via REST while the socket is down, and retry the WS.
    startFallbackPoll();
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connectWs();
      }, WS_RETRY_MS);
    }
  };
  sock.onerror = () => {
    try {
      sock.close();
    } catch {}
  };
}

// Start the state stream. Returns a teardown. Guarded so a double-mount
// (StrictMode-style) never spins up two connections.
export function startPolling() {
  if (started) return () => {};
  started = true;
  stopped = false;
  connectWs();
  reviewsPoller.start();
  closedPoller.start();
  return () => {
    stopped = true;
    reviewsPoller.stop();
    closedPoller.stop();
    started = false;
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
    stopFallbackPoll();
    stopBannerTick();
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };
}
