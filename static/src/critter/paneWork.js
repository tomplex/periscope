// A look a second at the open pane: its /api/state row and what its session does (GET /api/pane/work).
import { effect, signal } from "@preact/signals";
import { mergeParties, seeParty } from "../chrome/clawdWatch.js";
import { selectedPid } from "../split/alertFeed.js";
import { brokenCause } from "../split/attention.js";
import { alerts, railSelection, stateSeq, walls, windows } from "../store.js";

const LOOK_MS = 1000;
const GIVE_UP_MS = 5000;
const NO_PANE = {};

export const paneLook = signal(null); // null until the first one

const selectedPane = () => {
  const pid = selectedPid(railSelection.value);
  return (pid && windows.value?.find((w) => String(w.pid) === pid)) || NO_PANE;
};
const keyOf = ({ pid = "", session_id }) => `${pid} ${session_id ?? ""}`;

function restOf(pane) {
  const party = mergeParties.value.findLast((p) => p.pid === pane.pid);
  if (party) return { is: "merged", key: party.key };
  return brokenCause(pane) === "ci" ? { is: "ci", key: `ci ${pane.pr}` } : null;
}

async function workOf(pane) {
  if (pane.agent !== "claude" || !pane.session_id) return null;
  try {
    const res = await fetch(`/api/pane/work?session_id=${pane.session_id}`, { signal: AbortSignal.timeout(GIVE_UP_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).work;
  } catch {
    // The last answer stays, and the next look asks again.
    const last = paneLook.peek();
    return last?.key === keyOf(pane) ? last.work : null;
  }
}

// Looks for as long as a critter is drawn and the page is visible. Returns what ends it.
export function startPaneLooks() {
  let waitsFor = null;
  let isOver = false;
  async function look() {
    const pane = selectedPane();
    const seq = stateSeq.peek(); // the state that `pane` is of, before the wait
    const key = keyOf(pane);
    // `alerts` is null until the first /api/state.
    if (document.hidden || alerts.peek() === null || waitsFor === key) return;
    waitsFor = key;
    const work = await workOf(pane);
    if (waitsFor !== key || isOver) return; // another pane is open by now
    waitsFor = null;
    const rest = restOf(pane);
    if (rest?.is === "merged") seeParty(rest.key);
    paneLook.value = { key, pane, stateSeq: seq, work, walls: walls.peek(), rest, now: Date.now() };
  }
  const timer = setInterval(look, LOOK_MS);
  let shown;
  const stopWatching = effect(() => {
    const key = `${alerts.value !== null} ${keyOf(selectedPane())}`;
    if (key === shown) return;
    shown = key;
    look();
  });
  document.addEventListener("visibilitychange", look);
  return () => {
    isOver = true;
    clearInterval(timer);
    stopWatching();
    document.removeEventListener("visibilitychange", look);
  };
}
