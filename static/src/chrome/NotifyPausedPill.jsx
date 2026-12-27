// Compact indicator shown only while native notifications are paused (via the
// menu bar extra). Clicking resumes notifications immediately. Supports a
// `compact` icon-only variant for the lean layout's BlipColumn footer.
import {
  formatPauseTime,
  isNotificationsPaused,
  notificationsPausedUntil,
  resumeNotifications,
} from "../notify/pause.js";
import { showToast } from "../overlays/Toast.jsx";
import { Icon } from "./Icons.jsx";

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

// Move keyboard focus to a neighbouring control before this button unmounts so
// focus never falls back to document.body.
function moveFocusFrom(el) {
  if (typeof document === "undefined" || !el || document.activeElement !== el) return;
  const scope = el.closest?.("header, nav") || el.parentElement;
  if (!scope?.querySelectorAll) return;
  const nodes = [...scope.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === el);
  const idx = nodes.indexOf(el);
  const next = (idx >= 0 && (nodes[idx + 1] || nodes[idx - 1])) || null;
  next?.focus?.();
}

export function NotifyPausedPill({ compact = false } = {}) {
  const until = notificationsPausedUntil.value;
  if (!isNotificationsPaused(until)) return null;
  const clock = formatPauseTime(until);
  const label = `Notifications paused until ${clock} — resume`;
  const onClick = (e) => {
    moveFocusFrom(e?.currentTarget);
    resumeNotifications();
    if (typeof requestAnimationFrame === "function") {
      showToast("Notifications resumed", "info", 3000);
    }
  };

  if (compact) {
    return (
      <button
        type="button"
        class="blip-col-btn notify-paused-compact"
        aria-label={label}
        title={`Notifications paused until ${clock} — click to resume`}
        onClick={onClick}
      >
        <Icon name="bellOff" size={14} />
      </button>
    );
  }

  return (
    <button
      type="button"
      class="notify-paused-pill"
      id="notify-paused-pill"
      aria-label={label}
      title={`Notifications paused until ${clock} — click to resume`}
      onClick={onClick}
    >
      <Icon name="bellOff" size={12} />
      <span>paused until {clock}</span>
    </button>
  );
}
