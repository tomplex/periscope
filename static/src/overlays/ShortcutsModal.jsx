// Keyboard shortcuts cheat-sheet overlay, toggled with `?` (or the ⋯ menu).
// Lists every global and rail shortcut in Sonar Screen keycaps (.ps-kbd).
import { signal } from "@preact/signals";
import { useRef } from "preact/hooks";
import { useEscape } from "../hooks/useEscape.js";
import { useModalFocus } from "../hooks/useModalFocus.js";
import { track } from "../track.js";

export const shortcutsModalOpen = signal(false);

export function openShortcutsModal() {
  shortcutsModalOpen.value = true;
  track("overlay.open", { which: "shortcuts" });
}

export function closeShortcutsModal() {
  shortcutsModalOpen.value = false;
}

export const SHORTCUT_SECTIONS = [
  {
    title: "Attention queue",
    items: [
      { keys: ["j"], desc: "Next item needing attention" },
      { keys: ["k"], desc: "Previous item needing attention" },
      { keys: ["Enter"], desc: "Open highlighted item" },
      { keys: ["a"], desc: "Highlight the top permission, then approve it" },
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
  useModalFocus(cardRef, open);

  if (!open) return null;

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
      >
        <header class="shortcuts-modal-head">
          <h2 id="shortcuts-modal-title">Keyboard shortcuts</h2>
          <button
            type="button"
            id="shortcuts-modal-close"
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
