// Morning toast for idle-closed panes: reads `closedPanes` where `closed_at`
// is at or after today's 04:00 (idle_close.SWEEP_AT), dismissible once per
// morning sweep date via UI prefs. Clicking "View closed" jumps to `▣ › closed`.
import { morningClosed, morningToastText, sweepDateKey } from "../idleClose.js";
import { getMorningToastDismissedDate, setMorningToastDismissedDate } from "../prefs.js";
import { selectHistory } from "../split/alertFeed.js";
import { closedPanes } from "../store.js";

export function MorningClosedToast({ now = new Date() } = {}) {
  // Read closedPanes unconditionally so Preact keeps this component subscribed
  // across midnight and next-day sweeps even while today's toast is dismissed.
  const closed = closedPanes.value;
  const todayKey = sweepDateKey(now);
  if (getMorningToastDismissedDate() === todayKey) return null;
  const rows = morningClosed(closed, now);
  if (!rows.length) return null;

  function dismiss() {
    setMorningToastDismissedDate(todayKey);
  }

  function viewClosed() {
    dismiss();
    selectHistory("closed");
  }

  return (
    <div
      class="toast toast-info toast-show toast-morning"
      role="region"
      aria-label="Overnight idle close summary"
    >
      <div class="toast-morning-body">
        <span class="toast-morning-text" role="status">{morningToastText(rows)}</span>
        <div class="toast-morning-actions">
          <button
            type="button"
            class="toast-morning-btn is-primary"
            onClick={viewClosed}
          >
            View closed
          </button>
          <button
            type="button"
            class="toast-morning-close"
            aria-label="Dismiss morning closed summary"
            title="Dismiss"
            onClick={dismiss}
          >
            ×
          </button>
        </div>
      </div>
    </div>
  );
}
