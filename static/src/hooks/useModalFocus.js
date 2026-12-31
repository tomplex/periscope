// The keyboard focus of a modal dialog, which aria-modal promises stays in it:
// `first` takes it when the dialog opens, Tab goes round inside `card`, and it
// goes back to where it was when the dialog closes.
import { useLayoutEffect } from "preact/hooks";

const TAB_STOPS =
  'a[href], button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled, [type="radio"]:not(:checked)), [tabindex="0"]';

// Where Tab must go from `active`, or null where the browser's own next stop is
// still in the dialog.
export function wrappedStop(stops, active, back) {
  const [from, to] = back ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
  return active === from || !stops.includes(active) ? to : null;
}

// A menu item that opened the dialog is hidden by now: its toggle stands in.
export function restoreFocusTarget(prev) {
  if (!prev?.isConnected) return null;
  if (!prev.closest?.("[hidden]")) return prev;
  return prev.closest?.(".tb-dd, .blip-col-more")?.querySelector?.("button[aria-expanded]") || null;
}

export function useModalFocus(card, open, first = card) {
  // A layout effect: a menu that opened the dialog still holds the focus.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    const frame = requestAnimationFrame(() => {
      if (!card.current?.contains(document.activeElement)) first.current?.focus();
    });
    function onTab(e) {
      if (e.key !== "Tab" || e.defaultPrevented) return;
      // On the body, a control that had the focus went away. Anywhere else out
      // of the card is a dialog in front of this one.
      const active = document.activeElement;
      if (active !== document.body && !card.current.contains(active)) return;
      const stops = [...card.current.querySelectorAll(TAB_STOPS)].filter((el) => el.checkVisibility());
      const stop = wrappedStop(stops, active, e.shiftKey);
      if (!stop) return;
      e.preventDefault();
      stop.focus();
    }
    document.addEventListener("keydown", onTab);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onTab);
      // Not when the dialog opened a pane, whose terminal has it by now.
      if (document.activeElement === document.body) restoreFocusTarget(opener)?.focus({ preventScroll: true });
    };
  }, [open]);
}
