import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearExpiredPause,
  formatPauseTime,
  isNotificationsPaused,
  notificationsPausedUntil,
  PAUSE_DURATION_MS,
  PAUSE_STORAGE_KEY,
  pauseNotificationsFor,
  readPausedUntil,
  resumeNotifications,
  toggleNotificationPause,
  writePausedUntil,
} from "../pause.js";

function memStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map),
  };
}

afterEach(() => {
  resumeNotifications(null);
  vi.useRealTimers();
});

describe("pause pure helpers", () => {
  it("reads only finite future timestamps from storage", () => {
    const now = 1_700_000_000_000;
    expect(readPausedUntil(memStorage({ [PAUSE_STORAGE_KEY]: String(now + 60_000) }), now)).toBe(now + 60_000);
    expect(readPausedUntil(memStorage({ [PAUSE_STORAGE_KEY]: String(now) }), now)).toBeNull();
    expect(readPausedUntil(memStorage({ [PAUSE_STORAGE_KEY]: String(now - 1) }), now)).toBeNull();
    expect(readPausedUntil(memStorage({ [PAUSE_STORAGE_KEY]: "not-a-number" }), now)).toBeNull();
    expect(readPausedUntil(memStorage({ [PAUSE_STORAGE_KEY]: "Infinity" }), now)).toBeNull();
    expect(readPausedUntil(memStorage(), now)).toBeNull();
    expect(readPausedUntil(null, now)).toBeNull();
  });

  it("writes and removes storage safely, tolerating storage exceptions", () => {
    const s = memStorage();
    writePausedUntil(s, 12345);
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBe("12345");
    writePausedUntil(s, null);
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBeNull();

    const broken = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("quota"); },
    };
    expect(readPausedUntil(broken, 1000)).toBeNull();
    expect(() => writePausedUntil(broken, 2000)).not.toThrow();
    expect(() => writePausedUntil(broken, null)).not.toThrow();
  });

  it("checks pause state and formats local clock time", () => {
    expect(isNotificationsPaused(5000, 4999)).toBe(true);
    expect(isNotificationsPaused(5000, 5000)).toBe(false);
    expect(isNotificationsPaused(null, 4999)).toBe(false);
    expect(isNotificationsPaused(Number.NaN, 4999)).toBe(false);

    expect(formatPauseTime(null)).toBe("");
    expect(formatPauseTime(0)).toBe("");
    expect(formatPauseTime(Number.NaN)).toBe("");
    expect(formatPauseTime(1_700_000_000_000).length).toBeGreaterThan(0);
  });
});

describe("pause signal & expiry timer", () => {
  it("pauses for 1 hour, persists, and auto-expires when the hour elapses", () => {
    vi.useFakeTimers();
    const s = memStorage();
    const start = 1_700_000_000_000;
    const until = pauseNotificationsFor(PAUSE_DURATION_MS, start, s);
    expect(until).toBe(start + PAUSE_DURATION_MS);
    expect(notificationsPausedUntil.value).toBe(until);
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBe(String(until));

    vi.advanceTimersByTime(PAUSE_DURATION_MS - 1);
    expect(notificationsPausedUntil.value).toBe(until);

    vi.advanceTimersByTime(1);
    expect(notificationsPausedUntil.value).toBeNull();
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBeNull();
  });

  it("toggles pause on for 1 hour and resumes immediately on second toggle", () => {
    vi.useFakeTimers();
    const s = memStorage();
    const now = 1_700_000_000_000;
    const until = toggleNotificationPause(now, s);
    expect(until).toBe(now + PAUSE_DURATION_MS);
    expect(notificationsPausedUntil.value).toBe(until);

    const resumed = toggleNotificationPause(now + 10_000, s);
    expect(resumed).toBeNull();
    expect(notificationsPausedUntil.value).toBeNull();
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBeNull();
  });

  it("clears an elapsed deadline even if the timer was throttled", () => {
    const s = memStorage();
    const start = 1_700_000_000_000;
    pauseNotificationsFor(60_000, start, s);
    clearExpiredPause(start + 59_000, s);
    expect(notificationsPausedUntil.value).toBe(start + 60_000);
    clearExpiredPause(start + 60_000, s);
    expect(notificationsPausedUntil.value).toBeNull();
    expect(s.getItem(PAUSE_STORAGE_KEY)).toBeNull();
  });
});
