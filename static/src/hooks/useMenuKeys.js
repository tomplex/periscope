// The keyboard of a role="menu" popover and its toggle, both inside `ref`: the
// first item takes the focus when the menu opens, the arrows, Home and End move
// it, Tab closes the menu, and the toggle gets the focus back.
import { useLayoutEffect } from "preact/hooks";

// The index of the item that `key` moves to, or null for a key that moves nothing.
export function menuStep(key, index, count) {
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return index > 0 ? index - 1 : count - 1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export function useMenuKeys(ref, open, close) {
  useLayoutEffect(() => {
    if (!open) return;
    const root = ref.current;
    const items = [...root.querySelectorAll('[role="menuitem"]')];
    items[0].focus();
    function onKeyDown(e) {
      if (e.key === "Tab") { close(); return; } // the browser then moves on from the toggle
      const step = menuStep(e.key, items.indexOf(document.activeElement), items.length);
      if (step === null) return;
      e.preventDefault();
      e.stopPropagation();
      items[step].focus();
    }
    root.addEventListener("keydown", onKeyDown);
    return () => {
      root.removeEventListener("keydown", onKeyDown);
      const active = document.activeElement;
      if (active === document.body || root.contains(active)) root.querySelector("[aria-haspopup]")?.focus();
    };
  }, [open]);
}
