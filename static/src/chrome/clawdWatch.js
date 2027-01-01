// The critter's one side effect (Tamagotchi.jsx): spotting a linked PR that just
// merged, which /api/state can't say on its own — it carries each PR's state,
// not the moment it changed. Non-component, like split/alertFeed.js, so it
// keeps watching whether or not the widget is drawn.
// Started once from the widget.
import { effect, signal } from "@preact/signals";
import { windows } from "../store.js";
import { nextMergeWatch } from "./clawdDuty.js";

export const mergeParties = signal([]);  // [{ key, pid, pr, at, isSeen }]

let started = false;
let mergeStates = {};

// The critter still plays a merge that you have seen; other panes no longer hear of it.
export function seeParty(key) {
  if (!mergeParties.peek().some((p) => p.key === key && !p.isSeen)) return;
  mergeParties.value = mergeParties.peek().map((p) => (p.key === key ? { ...p, isSeen: true } : p));
}

export function startClawdWatch() {
  if (started) return;
  started = true;
  effect(() => {
    const prev = mergeParties.peek();
    const m = nextMergeWatch({ states: mergeStates, parties: prev }, windows.value, Date.now() / 1000);
    mergeStates = m.states;
    if (m.parties.length !== prev.length || m.parties.some((p, i) => p.key !== prev[i].key)) mergeParties.value = m.parties;
  });
}
