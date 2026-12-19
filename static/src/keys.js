// Global keybindings that can't live in one component because they dispatch on
// what is FOCUSED rather than what is mounted, or that must work in every
// layout (⌘/ for history: the lean layout has no header). Component-local
// bindings (⌘K in OpenOmnibox, ⌘F in TerminalSearch) stay where they are.
//
// ⌘R is taken from the browser deliberately. Reloading the whole dashboard is
// the rare intent; refreshing the thing you are looking at is the common one,
// and the browser's default served the rare case. Full reload moves to ⌘⇧R.

import { openNext, selectedPid } from "./split/alertFeed.js";
import { togglePanel } from "./split/panels.js";
import { docRefreshNonce, paneActiveTab, railSelection } from "./store.js";
import { track } from "./track.js";
import { requestTerminalReconcile } from "./terminal/terminalCore.js";

// What ⌘R should act on, given the selection and the per-pane active-tab map.
// Pure so the dispatch table is testable without a DOM: returns "document"
// when a file tab is frontmost, else "terminal".
export function refreshTargetFor(selection, activeTabByPid) {
  const pid = selectedPid(selection);
  const tab = pid ? activeTabByPid?.[pid] : null;
  return typeof tab === "string" && tab.startsWith("file:") ? "document" : "terminal";
}

// True for the keydown that means "refresh what I'm looking at".
// Accepts ctrl as well as meta so a non-mac keyboard behaves the same.
export function isRefreshKey(e) {
  return (e.metaKey || e.ctrlKey) && (e.key === "r" || e.key === "R");
}

// ⌘B → "rail" (navigator), ⌥⌘B → "side" (context column), else null — VS
// Code's primary / secondary side bar chords. e.code, not e.key: holding ⌥ on a
// Mac turns e.key for B into "∫". Ctrl too, for a non-mac keyboard. A held
// chord auto-repeats; each repeat would be another PATCH /api/prefs/ui, and
// their responses land out of order.
export function panelToggleFor(e) {
  if (e.repeat || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.code !== "KeyB") return null;
  return e.altKey ? "side" : "rail";
}

// ⌘J (or Ctrl+Shift+J on non-Mac keyboards) → open the next pane that wants
// you, in the rail's Next order. e.code, as for ⌘B; a held chord would race
// through the whole queue, so repeats don't count. Bare Ctrl+J stays ignored:
// xterm sends Ctrl+J to the pane as a line feed before this listener sees it.
export function isNextKey(e) {
  if (e.repeat || e.code !== "KeyJ" || e.altKey) return false;
  if (e.metaKey && !e.ctrlKey && !e.shiftKey) return true;
  if (e.ctrlKey && e.shiftKey && !e.metaKey) return true;
  return false;
}

export function installKeys(target = window) {
  target.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "/") {
      track("key.shortcut", { key: "cmd+/" });
      e.preventDefault();
      window.location.href = "/history";
      return;
    }
    if (isNextKey(e)) {
      e.preventDefault();
      openNext();
      return;
    }
    const panel = panelToggleFor(e);
    if (panel) {
      e.preventDefault();
      togglePanel(panel);
      return;
    }
    if (!isRefreshKey(e)) return;
    // Always preventDefault once we've claimed the chord — otherwise the
    // browser reloads out from under whichever branch we take.
    e.preventDefault();

    if (e.shiftKey) {
      location.reload();
      return;
    }

    if (refreshTargetFor(railSelection.value, paneActiveTab.value) === "document") {
      // One global bump rather than per-tab keying: only the visible tab
      // fetches (inactive PreviewTabs early-return), and an inactive tab
      // re-reads on its next activation anyway.
      docRefreshNonce.value = docRefreshNonce.value + 1;
      return;
    }
    requestTerminalReconcile();
  });
}
