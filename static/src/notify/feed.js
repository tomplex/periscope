// Native macOS notifications, in the Tauri shell only. The feed watches the
// pushed state, decides what's news (detect.js), words it (copy.js), groups a
// burst (burst.js) and sends it through tauri.js. It also owns the dock badge.
// Non-component, like split/alertFeed.js: it runs whatever is rendered.
// Started once from Split.jsx.
//
// Runs once per applied /api/state, not once per signal change: poll.js's
// applyState writes ~20 signals one at a time (alerts first, untouched when
// a rename/drag defers the rest), so an effect tracking all of them would
// fire mid-write and pair new alerts with stale windows. detect.js also
// counts its dedupe grace in passes (GRACE_PASSES), so extra passes shrink
// it. stateSeq (store.js) is bumped once per applyState call, after every
// signal it writes, so it's the only signal this effect tracks; everything
// else is peeked inside `untracked` so prefs/other signal changes don't
// trigger their own pass (toggles still apply at send time, just a poll late).
//
// The rules live in runPass, pure, so they unit-test without Tauri; the
// effect only applies its result. A pass must never throw: the effect runs
// inside applyState's `stateSeq.value += 1`, so a throw would land in
// poll.js as a bad frame and could raise the "disconnected" banner.
import { effect, untracked } from "@preact/signals";
import { getNotifyPrefs, prefsSignal } from "../prefs.js";
import { revealPane, selectPane } from "../split/alertFeed.js";
import { waitingPanes } from "../split/attention.js";
import {
  alerts,
  dismissedAlertIds,
  dismissedNeedsPids,
  dismissedReadyPids,
  dragState,
  editingTarget,
  stateSeq,
  windows,
} from "../store.js";
import {
  inTauri,
  notify,
  onNotificationAction,
  onNotificationOpened,
  openExternal,
  setBadgeCount,
  setNotifyCategories,
} from "../tauri.js";
import { categories, runAction } from "./actions.js";
import { BURST_MS, flushPayload, planBurst } from "./burst.js";
import { payloadFor } from "./copy.js";
import { detect } from "./detect.js";
import { clearExpiredPause, isNotificationsPaused, notificationsPausedUntil } from "./pause.js";
import { resumeState, saveState } from "./persist.js";
import { snapshotForKind } from "./tamaSnapshot.js";

// A kind's toggle in Settings → Notifications; a question rides on needs-input's.
const TOGGLE = { question: "needs_input" };
export const enabled = (prefs, kind) => prefs[TOGGLE[kind] || kind] !== false;

// Shared dock-badge / menu-bar count rule: panes waiting on you when the badge
// setting is on, else 0.
export const waitingBadgeCount = (waiting, prefs) => (prefs?.badge === false ? 0 : waiting.size);

// A click on a banner that carries a kind (notifications.rs emits
// periscope:notification-opened). An older shell sends only the pane target,
// to alertFeed's onNotificationClick listener, which reveals it.
export function openFromBanner({ target, data } = {}) {
  // A default covers only a missing data; the shell's Info defaults it to null.
  data ||= {};
  if (data.open === "url" && data.url) {
    openExternal(data.url);
    return;
  }
  // By pid first: tmux renumbers windows, so a target can name a neighbour by now.
  const w = data.pid != null && (windows.value || []).find((x) => String(x.pid) === String(data.pid));
  if (w) selectPane(w);
  else revealPane(target);
}

const NO_NEWS = { sends: [], flush: [], badge: null };

// One pass -> what to do: { state, recent, held, heldSince, lastBadge,
// categoriesSent } to carry to the next pass, `sends` and `flush` (a
// summary) to notify, `badge` to set (null: unchanged), `categories` the set
// to register (null: unchanged). ctx: { state, recent, held, heldSince,
// lastBadge, categoriesSent, editing }, where `editing` is a rename or drag
// in flight. `build` is injectable so a test can make one banner throw.
export function runPass(ctx, snap, prefs, nowMs, build = payloadFor) {
  let { state, recent, held, heldSince, lastBadge, categoriesSent } = ctx;
  const paused = !!ctx.paused;
  const quiet = { quiet_when_focused: prefs.quiet_when_focused };
  // WKWebView throttles setTimeout in a hidden window, so the burst timer can
  // fire long late; the next pass flushes an overdue summary instead. Clearing
  // `held` here is what keeps the timer from sending it again. While paused,
  // drop any pending burst so it neither fires mid-pause nor replays on resume.
  const flush = [];
  const bctx = { windows: snap.windows };
  if (paused) {
    held = [];
    heldSince = null;
  } else if (held.length && nowMs - heldSince >= BURST_MS) {
    flush.push({ ...flushPayload(held, build, bctx), ...quiet });
    held = [];
    heldSince = null;
  }
  // Stays null unless the set below actually changes; `out` always carries
  // it (default, not opt-in) so a future early return can't silently drop a
  // pending registration the way this one used to.
  let cats = null;
  const out = (extra) => ({
    state, recent, held, heldSince, lastBadge, categoriesSent, ...NO_NEWS, flush, categories: cats,
    timerAt: held.length ? heldSince + BURST_MS : null,
    ...extra,
  });
  // null until the first /api/state: unknown, not empty. Seeding from it would
  // announce every waiting pane as new on the first real poll.
  if (snap.alerts === null) return out();
  // The buttons each banner category carries, a fixed set: registered on a
  // JS context's first pass, which covers a reload, a recycle and a new bundle.
  // Ordering (makeDelivery) narrows, not closes, the window: macOS registers
  // categories asynchronously too (tauri.js), so a banner needing a
  // brand-new category can still show no buttons once.
  if (!categoriesSent) {
    cats = categories();
    categoriesSent = true;
  }
  // Panes waiting on you, as the rail counts them, not alert rows. Computed
  // before the seeding/editing skip below, so a fresh context that can't seed
  // yet still sets the dock badge.
  const waiting = waitingPanes(snap.windows, snap.alerts, snap.dismissedAlertIds, snap.dismissedNeedsPids, nowMs / 1000);
  const count = waitingBadgeCount(waiting, prefs);
  // Only on change: it's a native call every pass otherwise (one a second on
  // the WS push). lastBadge starts undefined, so a new JS context always sends.
  const badge = count === lastBadge ? null : count;
  lastBadge = count;
  // Seeding from a partial snapshot would announce the rest as new once it
  // lands: the first state can be empty (tmux answering nothing — with zero
  // windows the feed doesn't seed, so window-less question banners
  // stay silent until a window exists; an accepted edge) or have its windows
  // held back by a rename/drag. Waiting only delays the seed.
  if (!state && (!snap.windows.length || ctx.editing)) return out({ badge });
  const sends = [];
  // Mid-rename/drag applyState freezes `windows` but still moves `alerts`;
  // detecting on that mix would pair new alerts with stale panes. The badge
  // still follows.
  if (!ctx.editing) {
    const r = detect(state, snap);
    state = r.state;
    // While paused, watermarks still advance so suppressed events never replay
    // as a burst once the hour expires or the user resumes.
    if (!paused) {
      // Toggles apply at send time: an event skipped while its kind was off is
      // still recorded, so turning the kind back on doesn't replay it.
      const plan = planBurst(r.events.filter((e) => enabled(prefs, e.kind)), recent, nowMs, prefs.group);
      recent = plan.recent;
      for (const ev of plan.now) {
        // One bad event mustn't cost the others their banner, or the badge.
        let p = null;
        try {
          p = build(ev, bctx);
        } catch (e) {
          console.error("[notify] banner failed", ev.key, e);
        }
        if (p) sends.push({ ...p, ...quiet });
      }
      if (plan.held.length) {
        held = [...held, ...plan.held];
        heldSince ??= nowMs;
      }
    }
  }
  return out({ sends, badge });
}

// A hung registration (dead IPC, say) must not stall every later banner
// forever — race it so the chain always drains. WKWebView throttles timers
// in a hidden window, so this is a backstop for a dead call, not a promise
// that `invoke` resolves within it — in practice it doesn't hang.
export const REGISTRATION_TIMEOUT_MS = 2000;

// Serialises registration ahead of delivery through one promise chain: two
// IPC emits aren't ordered (each an async call on a multi-threaded runtime),
// so a later pass's banners (or flushHeld's timer, running off the same
// chain) could otherwise overtake a pending registration, and two
// registrations could land out of order. Ordering narrows, not closes, the
// window: macOS itself registers categories asynchronously (tauri.js), so a
// banner needing a brand-new category can still show no buttons once. Each
// step catches its own failure, so a failed (or merely slow) registration
// still posts that same call's banners, and one bad payload doesn't cost the
// rest of its batch. `io` is injectable for testing.
export function makeDelivery(io = { setNotifyCategories, notify, snapshot: snapshotForKind }) {
  let ready = Promise.resolve();
  return (cats, payloads) => {
    if (cats) {
      ready = ready
        .then(() => Promise.race([io.setNotifyCategories(cats), new Promise((r) => setTimeout(r, REGISTRATION_TIMEOUT_MS))]))
        .catch((e) => console.error("[notify] registration failed", e));
    }
    if (payloads.length) {
      ready = ready.then(() => {
        for (const p of payloads) {
          let image = null;
          try {
            image = p?.kind ? io.snapshot?.(p.kind) : null;
          } catch (e) {
            console.error("[notify] snapshot failed", e);
          }
          try {
            io.notify(image ? { ...p, image } : p);
          } catch (e) {
            console.error("[notify] post failed", e);
          }
        }
      });
    }
  };
}

// Testable reactive feed factory (matching notify/tray.js's createTraySync).
export function createNotifyFeed(deps = {}) {
  const {
    inTauri: checkTauri = inTauri,
    notify: postNotify = notify,
    setBadgeCount: pushBadge = setBadgeCount,
    setNotifyCategories: pushCategories = setNotifyCategories,
    onNotificationOpened: subOpened = onNotificationOpened,
    onNotificationAction: subAction = onNotificationAction,
    snapshot = snapshotForKind,
    storage = typeof localStorage === "undefined" ? null : localStorage,
    now: getNow = () => Date.now(),
  } = deps;

  if (!checkTauri()) return { dispose: () => {} };

  const resumed = resumeState(storage, getNow());
  let ctx = { state: null, held: [], heldSince: null, ...resumed, recent: [], lastBadge: undefined, categoriesSent: false };
  const save = (nowMs) => saveState(storage, ctx.state, nowMs, ctx.held, ctx.heldSince);
  // Shared by the effect and flushHeld, so a registration queued by either
  // one stays ahead of every banner from both.
  const deliver = makeDelivery({ setNotifyCategories: pushCategories, notify: postNotify, snapshot });
  let timer = null;
  // The heldSince + BURST_MS the live `timer` targets, so a pass that flushes
  // the old batch and holds a new one in the same tick reschedules instead of
  // firing on the stale deadline (which would fire ~3s early and split the
  // new burst into two summaries).
  let timerFor = null;

  const syncBadge = (count) => {
    if (count === ctx.lastBadge) return;
    ctx = { ...ctx, lastBadge: count };
    pushBadge(count);
  };

  // The backstop for a burst that ends with no further pass; runPass flushes
  // it first when a pass comes due, and either path empties `held`.
  const flushHeld = () => {
    timer = null;
    timerFor = null;
    const batch = ctx.held;
    ctx = { ...ctx, held: [], heldSince: null };
    const nowMs = getNow();
    if (!batch.length || isNotificationsPaused(notificationsPausedUntil.peek(), nowMs)) return;
    if (ctx.state) save(nowMs);
    const bctx = { windows: windows.peek() || [] };
    deliver(null, [{ ...flushPayload(batch, payloadFor, bctx), quiet_when_focused: getNotifyPrefs().quiet_when_focused }]);
  };

  subOpened(openFromBanner);
  subAction((p) => runAction(p));

  const disposePass = effect(() => {
    // The only tracked read: one pass per applied /api/state (see the header
    // comment). Everything else is peeked below so it can't trigger its own pass.
    stateSeq.value;
    untracked(() => {
      try {
        const snap = {
          windows: windows.peek() || [], alerts: alerts.peek(), dismissedAlertIds: dismissedAlertIds.peek(),
          dismissedNeedsPids: dismissedNeedsPids.peek(), dismissedReadyPids: dismissedReadyPids.peek(),
        };
        const editing = !!(editingTarget.peek() || dragState.peek());
        const nowMs = getNow();
        clearExpiredPause(nowMs, storage);
        const paused = isNotificationsPaused(notificationsPausedUntil.peek(), nowMs);
        const prev = ctx;
        const { sends, flush, badge, categories: cats, timerAt, ...next } = runPass(
          { ...ctx, editing, paused },
          snap,
          getNotifyPrefs(),
          nowMs,
        );
        ctx = next;
        if (ctx.state && (ctx.state !== prev.state || ctx.held !== prev.held)) save(nowMs);
        // deliver() queues this pass's registration (if any) ahead of its
        // banners on the shared chain (see makeDelivery).
        deliver(cats, [...flush, ...sends]);
        // Reschedule whenever the target deadline moves, not just when a
        // timer is/isn't running — a pass that flushes the old batch and
        // holds a new one in the same tick must drop the stale timer, or it
        // fires on the old `heldSince` and sends the new batch ~3s early.
        if (timerAt == null) {
          if (timer) clearTimeout(timer);
          timer = null;
          timerFor = null;
        } else if (timerAt !== timerFor) {
          if (timer) clearTimeout(timer);
          timerFor = timerAt;
          timer = setTimeout(flushHeld, Math.max(0, timerAt - nowMs));
        }
        if (badge !== null) pushBadge(badge);
      } catch (e) {
        console.error("[notify] pass failed", e);
      }
    });
  });

  // Keep the dock badge in immediate lockstep with tray.js on dismissals and
  // Settings → Notifications badge toggles without running an extra detect pass.
  const disposeBadge = effect(() => {
    stateSeq.value;
    const dAlerts = dismissedAlertIds.value;
    const dNeeds = dismissedNeedsPids.value;
    prefsSignal.value;
    untracked(() => {
      const alertList = alerts.peek();
      if (alertList === null) return;
      const waiting = waitingPanes(windows.peek() || [], alertList, dAlerts, dNeeds, getNow() / 1000);
      syncBadge(waitingBadgeCount(waiting, getNotifyPrefs()));
    });
  });

  return {
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      timerFor = null;
      disposePass();
      disposeBadge();
    },
  };
}

let started = false;

export function startNotifyFeed() {
  if (started || !inTauri()) return;
  started = true;
  createNotifyFeed();
}
