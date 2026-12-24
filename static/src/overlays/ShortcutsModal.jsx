// Keyboard shortcuts cheat-sheet overlay, toggled with `?` (or the ⋯ menu).
// Lists every global and rail shortcut in Sonar Screen keycaps (.ps-kbd).
import { signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { useEscape } from "../hooks/useEscape.js";
import { track } from "../track.js";

export const shortcutsModalOpen = signal(false);

// Captured synchronously when opening so opening from a ⋯ dropdown captures
// the clicked item before the dropdown closes and hides itself.
let opener = null;

export function openShortcutsModal() {
  if (!shortcutsModalOpen.peek()) {
    opener = typeof document !== "undefined" ? document.activeElement : null;
  }
  shortcutsModalOpen.value = true;
  track("overlay.open", { which: "shortcuts" });
}

export function closeShortcutsModal() {
  shortcutsModalOpen.value = false;
}

// Pure Tab trap: the dialog has two focusable stops (the scrollable card and
// the close button); Tab / Shift+Tab always cycles between them.
export function nextShortcutsFocus(active, card, closeBtn) {
  return active === closeBtn ? card : closeBtn;
}

// Pure focus-restoration target on close: refocuses `prev` when still visible,
// or falls back to the ⋯ menu toggle when `prev` lives inside a now-hidden menu.
export function restoreFocusTarget(prev) {
  if (!prev?.isConnected) return null;
  if (!prev.closest?.("[hidden]")) return prev;
  return prev.closest?.(".tb-dd, .blip-col-more")?.querySelector?.("button[aria-expanded]") || null;
}

export const SHORTCUT_SECTIONS = [
  {
    title: "Attention queue",
    items: [
      { keys: ["j"], desc: "Next item needing attention" },
      { keys: ["k"], desc: "Previous item needing attention" },
      { keys: ["Enter"], desc: "Open highlighted item" },
      { keys: ["a"], desc: "Approve pending permission" },
      { keys: ["r"], desc: "Focus inline reply" },
      { keys: ["⌘J", "Ctrl+Shift+J"], sep: "/", desc: "Open next item directly" },
    ],
  },
  {
    title: "Navigation & panels",
    items: [
      { keys: ["⌘K", "⌘P"], sep: "/", desc: "Open repo, branch, worktree, or PR" },
      { keys: ["⌘/"], desc: "Conversation history" },
      { keys: ["⌘B"], desc: "Toggle rail" },
      { keys: ["⌥⌘B"], desc: "Toggle context panel" },
      { keys: ["↑", "↓", "←", "→", "Home", "End"], sep: " ", desc: "Walk & collapse/expand rail tree" },
    ],
  },
  {
    title: "Terminal & view",
    items: [
      { keys: ["⌘R"], desc: "Refresh terminal or document" },
      { keys: ["⌘⇧R"], desc: "Full page reload" },
      { keys: ["⌘F"], desc: "Find in terminal" },
      { keys: ["⌘S"], desc: "Save file in preview editor" },
      { keys: ["Shift+Esc"], desc: "Send Escape to terminal / interrupt Claude" },
      { keys: ["Shift+Enter"], desc: "Newline in terminal" },
      { keys: ["Esc"], desc: "Leave terminal, clear highlight, or close overlay" },
      { keys: ["?"], desc: "Toggle this shortcuts list" },
    ],
  },
];

export function ShortcutsModal() {
  const open = shortcutsModalOpen.value;
  useEscape(closeShortcutsModal, open);
  const cardRef = useRef(null);
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => cardRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
    const target = restoreFocusTarget(opener);
    opener = null;
    target?.focus?.({ preventScroll: true });
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    nextShortcutsFocus(document.activeElement, cardRef.current, closeBtnRef.current)?.focus();
  };

  return (
    <div
      id="shortcuts-modal"
      class="shortcuts-modal-overlay"
      onClick={(e) => { if (e.target.id === "shortcuts-modal") closeShortcutsModal(); }}
    >
      <div
        id="shortcuts-modal-card"
        class="shortcuts-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
        tabIndex={-1}
        ref={cardRef}
        onKeyDown={onKeyDown}
      >
        <header class="shortcuts-modal-head">
          <h2 id="shortcuts-modal-title">Keyboard shortcuts</h2>
          <button
            type="button"
            id="shortcuts-modal-close"
            ref={closeBtnRef}
            aria-label="Close keyboard shortcuts"
            title="close"
            onClick={closeShortcutsModal}
          >
            ×
          </button>
        </header>
        <p class="shortcuts-modal-sub">
          Single-key shortcuts pause while typing in an input or in the terminal. Press <kbd class="ps-kbd">Esc</kbd> to leave the terminal.
        </p>
        <div class="shortcuts-sections">
          {SHORTCUT_SECTIONS.map((sec) => (
            <section class="shortcuts-section" key={sec.title} aria-label={sec.title}>
              <h3 class="shortcuts-section-title">{sec.title}</h3>
              <dl class="shortcuts-list">
                {sec.items.map((item) => (
                  <div class="shortcuts-row" key={item.desc}>
                    <dt class="shortcuts-desc">{item.desc}</dt>
                    <dd class="shortcuts-keys">
                      {item.keys.map((k, i) => (
                        <span class="shortcuts-key-part" key={k}>
                          {i > 0 && item.sep && item.sep !== " " && (
                            <span class="shortcuts-sep" aria-hidden="true">{item.sep}</span>
                          )}
                          <kbd class="ps-kbd">{k}</kbd>
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <footer class="shortcuts-modal-foot">
          <span><kbd class="ps-kbd">?</kbd> or <kbd class="ps-kbd">Esc</kbd> to close</span>
        </footer>
      </div>
    </div>
  );
}
