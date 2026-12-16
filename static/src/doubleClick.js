// The double-click rule: a click whose action a double-click must not also
// trigger waits out the interval first. 500ms is macOS's default interval, so
// a slow double-click still counts as one.
export const DBLCLICK_MS = 500;

// `later(fn)` runs fn one interval from now, unless `cancel()` (the
// double-click) comes first.
export function doubleClickWait({ schedule = setTimeout, cancel = clearTimeout } = {}) {
  let pending = null;
  return {
    later(fn) {
      cancel(pending);
      pending = schedule(fn, DBLCLICK_MS);
    },
    cancel() {
      cancel(pending);
      pending = null;
    },
  };
}
