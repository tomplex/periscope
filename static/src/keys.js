// Global keybindings that can't live in one component because they dispatch on
// what is FOCUSED rather than what is mounted, or that must work in every
// layout (⌘/ for history: the lean layout has no header). Component-local
// bindings (⌘K in OpenOmnibox, ⌘F in TerminalSearch) stay where they are.
//
// ⌘R is taken from the browser deliberately. Reloading the whole dashboard is
// the rare intent; refreshing the thing you are looking at is the common one,
// and the browser's default served the rare case. Full reload moves to ⌘⇧R.

import { closeShortcutsModal, openShortcutsModal, shortcutsModalOpen } from "./overlays/ShortcutsModal.jsx";
import {
  attnCursorKey,
  clearAttentionCursor,
  focusAttentionReply,
  openAttentionCursor,
  openNext,
  selectHistory,
  selectedPid,
  stepAttentionCursor,
} from "./split/alertFeed.js";
import { approveAttentionEntry } from "./split/PaneInlineActions.jsx";
import { togglePanel } from "./split/panels.js";
import { docRefreshNonce, historyFocusNonce, paneActiveTab, railSelection } from "./store.js";
import { requestTerminalReconcile } from "./terminal/terminalCore.js";
import { track } from "./track.js";

const TERMINAL_SELECTOR = ".xterm, #detail-xterm";

const TYPING_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm, #detail-xterm';

const INTERACTIVE_ENTER_SELECTOR =
  'button, a, [role="button"], [role="link"], [role="treeitem"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="option"], summary';

function elementOf(target) {
  if (!target || typeof target !== "object") return null;
  return target.nodeType === 3 ? target.parentElement : target;
}

// True when a keydown target sits inside the live xterm terminal.
export function isTerminalTarget(target) {
  return !!elementOf(target)?.closest?.(TERMINAL_SELECTOR);
}

// True when a keydown target is a text-entry control or inside the live xterm
// terminal. Single-key shortcuts never fire when this returns true.
export function isTypingTarget(target) {
  const el = elementOf(target);
  if (!el) return false;
  return !!el.isContentEditable || !!el.closest?.(TYPING_SELECTOR);
}

// True when bare Enter belongs to the focused control (button, link, rail tree
// row, menu item, input, or terminal) rather than opening the attention cursor.
export function isInteractiveEnterTarget(target) {
  const el = elementOf(target);
  if (!el) return false;
  return isTypingTarget(el) || !!el.closest?.(INTERACTIVE_ENTER_SELECTOR);
}

// Canonical guard for single-key shortcuts (`j`, `k`, `Enter`, `a`, `r`, `?`,
// `Esc`). Rejects modified chords (Shift allowed only when `allowShift` is
// true, e.g. `?`), IME composition, auto-repeat, already-claimed events, and
// typing / terminal targets.
export function shouldIgnoreSingleKey(e, { allowShift = false } = {}) {
  if (!e || e.defaultPrevented) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  if (!allowShift && e.shiftKey) return true;
  if (e.repeat) return true;
  if (isTypingTarget(e.target)) return true;
  return false;
}

// True while any modal dialog or floating pane menu is open. When
// `ignoreShortcuts` is set, ignores the shortcuts overlay itself so `?` can
// toggle it closed unless another modal sits above it.
export function hasOpenModal(doc = typeof document !== "undefined" ? document : null, { ignoreShortcuts = false } = {}) {
  if (!doc || typeof doc.querySelector !== "function") return false;
  const sel = ignoreShortcuts
    ? '[aria-modal="true"]:not(#shortcuts-modal-card), dialog[open], dialog.confirm-dialog, .pane-menu'
    : '[aria-modal="true"], dialog[open], dialog.confirm-dialog, .pane-menu';
  return !!doc.querySelector(sel);
}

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
      selectHistory("all");
      historyFocusNonce.value += 1;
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
    if (isRefreshKey(e)) {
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
      return;
    }

    if (e.key === "?") {
      if (shouldIgnoreSingleKey(e, { allowShift: true })) return;
      if (shortcutsModalOpen.value) {
        if (hasOpenModal(undefined, { ignoreShortcuts: true })) return;
        e.preventDefault();
        closeShortcutsModal();
        return;
      }
      if (hasOpenModal()) return;
      e.preventDefault();
      track("key.shortcut", { key: "?" });
      openShortcutsModal();
      return;
    }

    // Plain Escape inside the terminal (terminalCore.js already blocks bare
    // Esc from reaching the pane; Shift+Esc / Ctrl+[ send real \x1b) blurs the
    // terminal so keyboard-only users can reach j/k/a/r/? without the mouse.
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.repeat &&
      !shortcutsModalOpen.value &&
      !hasOpenModal() &&
      isTerminalTarget(e.target)
    ) {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      (typeof active?.blur === "function" ? active : e.target)?.blur?.();
      e.preventDefault();
      return;
    }

    if (shortcutsModalOpen.value || hasOpenModal()) return;
    if (shouldIgnoreSingleKey(e)) return;

    if (e.key === "j") {
      if (stepAttentionCursor(1)) {
        e.preventDefault();
        track("key.shortcut", { key: "j" });
      }
      return;
    }
    if (e.key === "k") {
      if (stepAttentionCursor(-1)) {
        e.preventDefault();
        track("key.shortcut", { key: "k" });
      }
      return;
    }
    if (e.key === "Enter") {
      if (!isInteractiveEnterTarget(e.target) && openAttentionCursor()) {
        e.preventDefault();
        track("key.shortcut", { key: "Enter" });
      }
      return;
    }
    if (e.key === "a") {
      if (approveAttentionEntry()) {
        e.preventDefault();
        track("key.shortcut", { key: "a" });
      }
      return;
    }
    if (e.key === "r") {
      if (focusAttentionReply()) {
        e.preventDefault();
        track("key.shortcut", { key: "r" });
      }
      return;
    }
    if (e.key === "Escape" && attnCursorKey.value) {
      e.preventDefault();
      clearAttentionCursor();
    }
  });
}
