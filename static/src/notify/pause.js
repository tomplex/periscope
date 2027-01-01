// 1-hour notification pause: reactive deadline signal persisted to localStorage
// so a webview reload or recycle keeps notifications silenced until expiry.
// Pure helpers stay testable without DOM or timers.
import { signal } from "@preact/signals";

export const PAUSE_STORAGE_KEY = "periscope.notifyPausedUntil";
export const PAUSE_DURATION_MS = 60 * 60 * 1000;

function defaultStorage() {
  return typeof localStorage === "undefined" ? null : localStorage;
}

export function readPausedUntil(storage, nowMs = Date.now()) {
  try {
    const raw = storage?.getItem(PAUSE_STORAGE_KEY);
    if (!raw) return null;
    const until = Number(raw);
    return Number.isFinite(until) && until > nowMs ? until : null;
  } catch {
    return null;
  }
}

export function writePausedUntil(storage, untilMs) {
  try {
    if (untilMs == null) storage?.removeItem(PAUSE_STORAGE_KEY);
    else storage?.setItem(PAUSE_STORAGE_KEY, String(untilMs));
  } catch {
    // Private mode or full quota: in-memory signal still governs this session.
  }
}

export function isNotificationsPaused(pausedUntil, nowMs = Date.now()) {
  return typeof pausedUntil === "number" && Number.isFinite(pausedUntil) && pausedUntil > nowMs;
}

export function formatPauseTime(untilMs) {
  if (typeof untilMs !== "number" || !Number.isFinite(untilMs) || untilMs <= 0) return "";
  return new Date(untilMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

let expiryTimer = null;

function clearExpiryTimer() {
  if (expiryTimer != null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
}

function scheduleExpiry(untilMs, nowMs, storage) {
  clearExpiryTimer();
  if (!isNotificationsPaused(untilMs, nowMs)) return;
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    if (notificationsPausedUntil.peek() === untilMs) {
      writePausedUntil(storage, null);
      notificationsPausedUntil.value = null;
    }
  }, Math.max(0, untilMs - nowMs));
}

const initialUntil = readPausedUntil(defaultStorage(), Date.now());
export const notificationsPausedUntil = signal(initialUntil);
if (initialUntil != null) scheduleExpiry(initialUntil, Date.now(), defaultStorage());

export function pauseNotificationsFor(durationMs = PAUSE_DURATION_MS, nowMs = Date.now(), storage = defaultStorage()) {
  const untilMs = nowMs + durationMs;
  writePausedUntil(storage, untilMs);
  notificationsPausedUntil.value = untilMs;
  scheduleExpiry(untilMs, nowMs, storage);
  return untilMs;
}

export function resumeNotifications(storage = defaultStorage()) {
  clearExpiryTimer();
  writePausedUntil(storage, null);
  notificationsPausedUntil.value = null;
}

export function toggleNotificationPause(nowMs = Date.now(), storage = defaultStorage()) {
  if (isNotificationsPaused(notificationsPausedUntil.peek(), nowMs)) {
    resumeNotifications(storage);
    return null;
  }
  return pauseNotificationsFor(PAUSE_DURATION_MS, nowMs, storage);
}

// WKWebView throttles timers in hidden windows, so passes also clear any
// deadline that has already elapsed.
export function clearExpiredPause(nowMs = Date.now(), storage = defaultStorage()) {
  const cur = notificationsPausedUntil.peek();
  if (cur != null && !isNotificationsPaused(cur, nowMs)) {
    resumeNotifications(storage);
  }
}
