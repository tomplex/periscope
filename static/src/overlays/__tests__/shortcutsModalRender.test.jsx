import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeShortcutsModal,
  nextShortcutsFocus,
  openShortcutsModal,
  restoreFocusTarget,
  ShortcutsModal,
  shortcutsModalOpen,
} from "../ShortcutsModal.jsx";

afterEach(() => {
  closeShortcutsModal();
});

describe("<ShortcutsModal>", () => {
  it("renders nothing while closed", () => {
    expect(render(<ShortcutsModal />)).toBe("");
  });

  it("renders a dialog with #shortcuts-modal-card, sections, separators, and every keycap when open", () => {
    openShortcutsModal();
    const html = render(<ShortcutsModal />);

    expect(html).toContain('id="shortcuts-modal-card" class="shortcuts-modal-card" role="dialog" aria-modal="true" aria-labelledby="shortcuts-modal-title"');
    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("Attention queue");
    expect(html).toContain("Navigation &amp; panels");
    expect(html).toContain("Terminal &amp; view");

    for (const kbd of [
      "j", "k", "Enter", "a", "r", "⌘J", "Ctrl+Shift+J",
      "⌘K", "⌘P", "⌘/", "⌘B", "⌥⌘B",
      "⌘R", "⌘⇧R", "⌘F", "⌘S", "Shift+Esc", "Shift+Enter", "Esc", "?",
    ]) {
      expect(html).toContain(`<kbd class="ps-kbd">${kbd}</kbd>`);
    }

    // Slash separators appear between alternative chords (⌘J / Ctrl+Shift+J and ⌘K / ⌘P).
    expect(html).toContain('<span class="shortcuts-sep" aria-hidden="true">/</span><kbd class="ps-kbd">Ctrl+Shift+J</kbd>');
    expect(html).toContain('<span class="shortcuts-sep" aria-hidden="true">/</span><kbd class="ps-kbd">⌘P</kbd>');
    // Space-separated rail arrow keys do not emit a .shortcuts-sep span.
    const arrowRow = html.match(/Walk &amp; collapse\/expand rail tree<\/dt><dd class="shortcuts-keys">([\s\S]*?)<\/dd>/);
    expect(arrowRow).not.toBeNull();
    expect(arrowRow[1]).not.toContain("shortcuts-sep");
    expect(arrowRow[1]).toContain('<kbd class="ps-kbd">↑</kbd>');
    expect(arrowRow[1]).toContain('<kbd class="ps-kbd">End</kbd>');
  });

  it("opens and closes cleanly", () => {
    expect(shortcutsModalOpen.value).toBe(false);
    openShortcutsModal();
    expect(shortcutsModalOpen.value).toBe(true);
    expect(render(<ShortcutsModal />)).toContain('id="shortcuts-modal"');
    closeShortcutsModal();
    expect(shortcutsModalOpen.value).toBe(false);
    expect(render(<ShortcutsModal />)).toBe("");
  });
});

describe("ShortcutsModal focus management", () => {
  it("cycles Tab focus strictly between card and close button", () => {
    const card = { id: "card" };
    const closeBtn = { id: "close" };
    expect(nextShortcutsFocus(card, card, closeBtn)).toBe(closeBtn);
    expect(nextShortcutsFocus(closeBtn, card, closeBtn)).toBe(card);
    expect(nextShortcutsFocus(null, card, closeBtn)).toBe(closeBtn);
  });

  it("restores focus to a visible opener, falls back to the ⋯ toggle when hidden inside a menu, and skips detached openers", () => {
    const visible = { isConnected: true, closest: () => null };
    expect(restoreFocusTarget(visible)).toBe(visible);

    const toggle = { id: "more-dd-toggle" };
    const hiddenItem = {
      isConnected: true,
      closest: (sel) => {
        if (sel === "[hidden]") return { hidden: true };
        if (sel === ".tb-dd, .blip-col-more") return { querySelector: (q) => (q === "button[aria-expanded]" ? toggle : null) };
        return null;
      },
    };
    expect(restoreFocusTarget(hiddenItem)).toBe(toggle);

    const detached = { isConnected: false, closest: () => null };
    expect(restoreFocusTarget(detached)).toBeNull();
    expect(restoreFocusTarget(null)).toBeNull();
  });
});
