// Navigator (rail) and context column (inspector) visibility. In the classic
// layout they are UI prefs, so a hidden panel stays hidden across reloads; in
// lean they are transient (below). Computed so readers re-render only when the
// boolean flips, not on every prefs write.
//
// The navigator hides by CSS and stays mounted (its scroll position and
// attention-freeze state survive). The context column unmounts, which also
// stops its 1.5s /api/pane poll (Detail.jsx).
import { computed, signal } from "@preact/signals";
import { getPanelHidden, setPanelHidden } from "../prefs.js";

// The lean layout: no header, a blip column for navigation. Settings → Layout
// saves the choice, and a ?layout= in the URL wins over it. Fixed for the
// page's life: boot() applies the saved choice before the first render.
const urlLayout = new URLSearchParams(globalThis.location?.search).get("layout");
export let LEAN = urlLayout === "lean";

export function applySavedLayout(saved) {
  if (urlLayout === null) LEAN = saved === "lean";
}

// Lean closes both panels at each load and never saves them: the prefs belong
// to the classic layout, which may be open in another tab. Only the rail opens
// over the terminal.
const leanOpen = { rail: signal(false), side: signal(false) };

export const railHidden = computed(() => (LEAN ? !leanOpen.rail.value : getPanelHidden("rail")));
export const sideHidden = computed(() => (LEAN ? !leanOpen.side.value : getPanelHidden("side")));

export function togglePanel(which) {
  if (!LEAN) return setPanelHidden(which, !getPanelHidden(which));
  leanOpen[which].value = !leanOpen[which].value;
}

export function closeLeanRail() {
  leanOpen.rail.value = false;
}
