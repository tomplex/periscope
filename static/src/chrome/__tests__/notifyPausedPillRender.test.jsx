import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatPauseTime,
  notificationsPausedUntil,
  PAUSE_DURATION_MS,
  pauseNotificationsFor,
  resumeNotifications,
} from "../../notify/pause.js";
import { NotifyPausedPill } from "../NotifyPausedPill.jsx";

afterEach(() => {
  resumeNotifications(null);
  vi.unstubAllGlobals();
});

describe("<NotifyPausedPill>", () => {
  it("renders nothing when notifications are not paused or the deadline has expired", () => {
    expect(render(<NotifyPausedPill />)).toBe("");
    notificationsPausedUntil.value = Date.now() - 1000;
    expect(render(<NotifyPausedPill />)).toBe("");
  });

  it("renders an accessible paused indicator in full and compact modes", () => {
    const until = pauseNotificationsFor(PAUSE_DURATION_MS, Date.now(), null);
    const clock = formatPauseTime(until);

    const html = render(<NotifyPausedPill />);
    expect(html).toContain('id="notify-paused-pill"');
    expect(html).toContain(`aria-label="Notifications paused until ${clock} — resume"`);
    expect(html).toContain(`paused until ${clock}`);
    expect(html).toContain('data-icon="bellOff"');

    // Compact lean-column button omits #notify-paused-pill so DOM ids never collide.
    const compact = render(<NotifyPausedPill compact />);
    expect(compact).not.toContain('id="notify-paused-pill"');
    expect(compact).toContain("notify-paused-compact");
    expect(compact).toContain(`aria-label="Notifications paused until ${clock} — resume"`);
  });

  it("resumes notifications on click and moves focus to an adjacent control before unmounting", () => {
    pauseNotificationsFor(PAUSE_DURATION_MS, Date.now(), null);
    const neighborFocus = vi.fn();
    const neighbor = { offsetParent: {}, focus: neighborFocus };
    const pillEl = {
      offsetParent: {},
      closest: () => ({ querySelectorAll: () => [pillEl, neighbor] }),
    };
    vi.stubGlobal("document", { activeElement: pillEl });

    const vnode = NotifyPausedPill();
    expect(notificationsPausedUntil.value).not.toBeNull();
    vnode.props.onClick({ currentTarget: pillEl });

    expect(neighborFocus).toHaveBeenCalledTimes(1);
    expect(notificationsPausedUntil.value).toBeNull();
  });
});
