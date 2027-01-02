import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../prefs.js", async (importOriginal) => ({
  ...(await importOriginal()),
  setLastSelected: vi.fn(),
  setRailCollapsedKey: vi.fn(),
  setPanelHidden: vi.fn(),
}));

const sendPanePermissionMock = vi.fn();
vi.mock("../notify/actions.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendPanePermission: (...args) => sendPanePermissionMock(...args),
}));

const {
  hasOpenModal,
  installKeys,
  isInteractiveEnterTarget,
  isNextKey,
  isRefreshKey,
  isTerminalTarget,
  isTypingTarget,
  panelToggleFor,
  refreshTargetFor,
  shouldIgnoreSingleKey,
} = await import("../keys.js");
const { closeShortcutsModal, shortcutsModalOpen } = await import("../overlays/ShortcutsModal.jsx");
const {
  attnCursorKey,
  clearAttentionCursor,
  permActionStatus,
  replyFocusRequest,
} = await import("../split/alertFeed.js");
const { actOnPermissionEntry } = await import("../split/PaneInlineActions.jsx");
const { freezeReleases } = await import("../split/layoutFreeze.js");
const { prefsSignal, setPanelHidden, setRailCollapsedKey } = await import("../prefs.js");
const { alerts, historyFocusNonce, railSelection, windows } = await import("../store.js");

const key = (over = {}) => ({ key: "r", metaKey: false, ctrlKey: false, shiftKey: false, ...over });

// Lightweight DOM-like element supporting real CSS selector matching in closest().
function matchesPart(el, raw) {
  const s = raw.trim();
  if (s === '[contenteditable]:not([contenteditable="false"])') {
    return el.attrs.contenteditable !== undefined && el.attrs.contenteditable.toLowerCase() !== "false";
  }
  const roleM = s.match(/^\[role="([^"]+)"\]$/);
  if (roleM) return (el.attrs.role || "").toLowerCase() === roleM[1].toLowerCase();
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) return el.classes.includes(s.slice(1));
  return el.tagName === s.toUpperCase();
}

function mockEl({ tag = "DIV", id = "", classes = [], attrs = {}, isContentEditable = false, parent = null, blur = vi.fn() } = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    id,
    classes,
    attrs,
    isContentEditable,
    parentElement: parent,
    blur,
    closest(selector) {
      const parts = selector.split(",");
      for (let cur = el; cur; cur = cur.parentElement) {
        if (parts.some((p) => matchesPart(cur, p))) return cur;
      }
      return null;
    },
  };
  return el;
}

afterEach(() => {
  vi.unstubAllGlobals();
  windows.value = [];
  alerts.value = [];
  railSelection.value = null;
  clearAttentionCursor();
  permActionStatus.value = {};
  closeShortcutsModal();
  sendPanePermissionMock.mockReset();
});

describe("isRefreshKey", () => {
  it("matches meta+r and ctrl+r, either case", () => {
    expect(isRefreshKey(key({ metaKey: true }))).toBe(true);
    expect(isRefreshKey(key({ ctrlKey: true }))).toBe(true);
    expect(isRefreshKey(key({ metaKey: true, key: "R" }))).toBe(true);
  });

  it("ignores a bare r so typing in the terminal is unaffected", () => {
    expect(isRefreshKey(key())).toBe(false);
  });

  it("still matches with shift held — ⌘⇧R is the app-reload branch", () => {
    // The handler claims the chord first, THEN splits on shift; if this
    // returned false the browser would reload before we could preventDefault.
    expect(isRefreshKey(key({ metaKey: true, shiftKey: true }))).toBe(true);
  });
});

describe("refreshTargetFor", () => {
  it("targets the document when a file tab is frontmost", () => {
    expect(refreshTargetFor("pane:aa11", { aa11: "file:/tmp/x.html" })).toBe("document");
  });

  it("targets the terminal when the pane tab is frontmost", () => {
    expect(refreshTargetFor("pane:aa11", { aa11: "pane" })).toBe("terminal");
  });

  it("targets the terminal when the pane has no recorded tab", () => {
    expect(refreshTargetFor("pane:aa11", {})).toBe("terminal");
  });

  it("targets the terminal for a review selection or no selection", () => {
    expect(refreshTargetFor("review:/dev/x", { aa11: "file:/tmp/x" })).toBe("terminal");
    expect(refreshTargetFor(null, { aa11: "file:/tmp/x" })).toBe("terminal");
  });

  it("does not throw on a missing tab map", () => {
    expect(refreshTargetFor("pane:aa11", undefined)).toBe("terminal");
  });

  it("reads the tab of the SELECTED pane, not any pane with a file open", () => {
    // A doc open on another pane must not steer ⌘R away from the terminal
    // you are actually looking at.
    const tabs = { other: "file:/tmp/x.html", aa11: "pane" };
    expect(refreshTargetFor("pane:aa11", tabs)).toBe("terminal");
  });
});

describe("panelToggleFor", () => {
  // e.code, not e.key: on a Mac, holding ⌥ turns e.key for B into "∫".
  const b = (over = {}) => ({ code: "KeyB", key: "b", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

  it("⌘B toggles the navigator, ⌥⌘B the context column", () => {
    expect(panelToggleFor(b({ metaKey: true }))).toBe("rail");
    expect(panelToggleFor(b({ metaKey: true, altKey: true, key: "∫" }))).toBe("side");
  });
  it("accepts ctrl for a non-mac keyboard", () => {
    expect(panelToggleFor(b({ ctrlKey: true }))).toBe("rail");
    expect(panelToggleFor(b({ ctrlKey: true, altKey: true }))).toBe("side");
  });
  it("ignores a bare B, shifted chords, and other keys", () => {
    expect(panelToggleFor(b())).toBe(null);
    expect(panelToggleFor(b({ metaKey: true, shiftKey: true }))).toBe(null);
    expect(panelToggleFor(b({ metaKey: true, code: "KeyN", key: "n" }))).toBe(null);
  });
  it("ignores key-repeat, so a held chord toggles once", () => {
    expect(panelToggleFor(b({ metaKey: true, repeat: true }))).toBe(null);
  });
});

describe("isNextKey", () => {
  const j = (over = {}) => ({ code: "KeyJ", key: "j", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...over });

  it("is ⌘J", () => {
    expect(isNextKey(j({ metaKey: true }))).toBe(true);
  });

  it("ignores Ctrl+J, which the terminal sends to the pane as a line feed", () => {
    expect(isNextKey(j({ ctrlKey: true }))).toBe(false);
  });

  it("accepts Ctrl+Shift+J as a non-Mac fallback", () => {
    expect(isNextKey(j({ ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it("opens the next pane that wants you, wherever focus is", () => {
    windows.value = [{ pid: "A", target: "s:0", agent: "claude", state: "idle", api_error: true }];
    const target = new EventTarget();
    installKeys(target);
    const ev = Object.assign(new Event("keydown", { cancelable: true }), j({ metaKey: true }));
    target.dispatchEvent(ev);
    expect(railSelection.value).toBe("pane:A");
    expect(ev.defaultPrevented).toBe(true);
  });

  it("ignores a bare J, other modifiers and auto-repeat", () => {
    expect(isNextKey(j())).toBe(false);
    expect(isNextKey(j({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isNextKey(j({ metaKey: true, altKey: true }))).toBe(false);
    expect(isNextKey(j({ metaKey: true, repeat: true }))).toBe(false);
  });
});

// The lean layout has no header, so installKeys is ⌘/'s only path there.
describe("⌘/", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["metaKey", "ctrlKey"])("opens the in-dashboard history view and bumps focus nonce on %s and /", (mod) => {
    const before = historyFocusNonce.value;
    const target = new EventTarget();
    installKeys(target);
    const ev = Object.assign(new Event("keydown", { cancelable: true }), { key: "/", metaKey: false, ctrlKey: false, [mod]: true });
    target.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(railSelection.value).toBe("history:all");
    expect(historyFocusNonce.value).toBe(before + 1);
  });
});

describe("isTypingTarget / isInteractiveEnterTarget / shouldIgnoreSingleKey / hasOpenModal", () => {
  it("detects inputs, textareas, selects, contenteditable, and xterm/detail-xterm via closest()", () => {
    const xtermHost = mockEl({ tag: "DIV", id: "detail-xterm" });
    const xtermCanvas = mockEl({ tag: "DIV", classes: ["xterm"] });
    const xtermChild = mockEl({ tag: "DIV", parent: xtermHost });

    expect(isTypingTarget(mockEl({ tag: "INPUT" }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "TEXTAREA" }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "SELECT" }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "DIV", isContentEditable: true }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "DIV", attrs: { contenteditable: "true" } }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "DIV", attrs: { contenteditable: "" } }))).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "DIV", attrs: { contenteditable: "false" } }))).toBe(false);
    expect(isTypingTarget(xtermHost)).toBe(true);
    expect(isTypingTarget(xtermCanvas)).toBe(true);
    expect(isTypingTarget(xtermChild)).toBe(true);
    expect(isTerminalTarget(xtermChild)).toBe(true);
    expect(isTerminalTarget(mockEl({ tag: "INPUT" }))).toBe(false);
    expect(isTypingTarget({ nodeType: 3, parentElement: mockEl({ tag: "INPUT" }) })).toBe(true);
    expect(isTypingTarget(mockEl({ tag: "BODY" }))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it("treats buttons, links, treeitems, menuitems, tabs, and typing targets as interactive Enter targets", () => {
    expect(isInteractiveEnterTarget(mockEl({ tag: "BUTTON" }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "A" }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "DIV", attrs: { role: "treeitem" } }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "DIV", attrs: { role: "menuitem" } }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "SPAN", parent: mockEl({ tag: "BUTTON" }) }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "INPUT" }))).toBe(true);
    expect(isInteractiveEnterTarget(mockEl({ tag: "DIV" }))).toBe(false);
    expect(isInteractiveEnterTarget(mockEl({ tag: "BODY" }))).toBe(false);
  });

  it("ignores modifiers, shift (unless allowed), repeat, composition, defaultPrevented, and typing targets", () => {
    const base = { key: "j", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: mockEl({ tag: "BODY" }) };
    expect(shouldIgnoreSingleKey(base)).toBe(false);
    expect(shouldIgnoreSingleKey({ ...base, metaKey: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, ctrlKey: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, altKey: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, shiftKey: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, key: "?", shiftKey: true }, { allowShift: true })).toBe(false);
    expect(shouldIgnoreSingleKey({ ...base, repeat: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, isComposing: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, keyCode: 229 })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, defaultPrevented: true })).toBe(true);
    expect(shouldIgnoreSingleKey({ ...base, target: mockEl({ tag: "TEXTAREA" }) })).toBe(true);
  });

  it("detects open modals and optionally ignores the shortcuts modal itself", () => {
    const docWithModal = { querySelector: vi.fn((sel) => (sel.includes('aria-modal="true"') ? {} : null)) };
    expect(hasOpenModal(docWithModal)).toBe(true);
    const docOnlyShortcuts = {
      querySelector: vi.fn((sel) => (sel.includes(":not(#shortcuts-modal-card)") ? null : {})),
    };
    expect(hasOpenModal(docOnlyShortcuts)).toBe(true);
    expect(hasOpenModal(docOnlyShortcuts, { ignoreShortcuts: true })).toBe(false);
    expect(hasOpenModal(null)).toBe(false);
  });
});

describe("attention queue single-key shortcuts (j, k, Enter, a, r, ?, Esc)", () => {
  const pane = (pid, over = {}) => ({
    pid, target: `s:${pid}`, agent: "claude", state: "idle", focused_at: 0, acted_at: 0, ...over,
  });
  const permissionPane = (pid, requestId, command) => pane(pid, {
    state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
    pending_permission: { request_id: requestId, tool: "Bash", summary: command },
  });
  const dispatch = (target, props = {}, eventTarget = mockEl({ tag: "BODY" })) => {
    const ev = Object.assign(new Event("keydown", { cancelable: true }), {
      metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...props,
    });
    Object.defineProperty(ev, "target", { value: eventTarget });
    target.dispatchEvent(ev);
    return ev;
  };

  it("navigates with j / k, opens with Enter, and clears with Esc", () => {
    windows.value = [
      pane("A", { api_error: true }),
      pane("B", { state: "done", completed_at: 5 }),
    ];
    const target = new EventTarget();
    installKeys(target);

    expect(dispatch(target, { key: "j" }).defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBe("broken:A");

    expect(dispatch(target, { key: "j" }).defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBe("done:pid:B");

    expect(dispatch(target, { key: "k" }).defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBe("broken:A");

    // Enter opens A and clears cursor.
    expect(dispatch(target, { key: "Enter" }).defaultPrevented).toBe(true);
    expect(railSelection.value).toBe("pane:A");
    expect(attnCursorKey.value).toBeNull();

    // Enter with no cursor does not preventDefault.
    expect(dispatch(target, { key: "Enter" }).defaultPrevented).toBe(false);

    // k wraps to last item; Escape clears it.
    dispatch(target, { key: "k" });
    expect(attnCursorKey.value).toBe("done:pid:B");
    expect(dispatch(target, { key: "Escape" }).defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBeNull();
  });

  it("never hijacks Enter when focus is on a button, link, or rail treeitem", () => {
    windows.value = [pane("A", { api_error: true })];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "j" });
    expect(attnCursorKey.value).toBe("broken:A");

    for (const el of [
      mockEl({ tag: "BUTTON" }),
      mockEl({ tag: "A" }),
      mockEl({ tag: "DIV", attrs: { role: "treeitem" } }),
    ]) {
      const ev = dispatch(target, { key: "Enter" }, el);
      expect(ev.defaultPrevented).toBe(false);
      expect(railSelection.value).toBeNull();
    }
  });

  it("approves pending permission with `a`, guards double-trigger, and handles 409 fallback", async () => {
    let resolveSend;
    sendPanePermissionMock.mockImplementation(() => new Promise((r) => { resolveSend = r; }));
    windows.value = [permissionPane("P", "req-1", "npm test")];
    const target = new EventTarget();
    installKeys(target);

    // With no card highlighted, `a` only highlights the one it would approve.
    expect(dispatch(target, { key: "a" }).defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBe("asks:pid:P");
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
    const beforeRelease = freezeReleases.value;

    // The next `a` fires sendPanePermission and marks in-flight.
    expect(dispatch(target, { key: "a" }).defaultPrevented).toBe(true);
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);
    expect(permActionStatus.value["req-1"]).toBe("allow");

    // `a` while in flight is ignored.
    expect(dispatch(target, { key: "a" }).defaultPrevented).toBe(false);
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);

    resolveSend({ ok: true, status: 200 });
    await Promise.resolve();
    await Promise.resolve();
    expect(permActionStatus.value["req-1"]).toBe("answered");
    expect(freezeReleases.value).toBe(beforeRelease + 1);

    // `a` after answered is still ignored.
    expect(dispatch(target, { key: "a" }).defaultPrevented).toBe(false);
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);

    // 409 clears status so it isn't stuck, and triggers onOpen fallback.
    permActionStatus.value = {};
    sendPanePermissionMock.mockImplementationOnce(async (_w, _choice, opts) => {
      opts.onOpen();
      return { ok: false, status: 409 };
    });
    const res = await actOnPermissionEntry();
    expect(res).toEqual({ ok: false, status: 409 });
    expect(railSelection.value).toBe("pane:P");
    expect(permActionStatus.value["req-1"]).toBeUndefined();
  });

  it("opens the pane with `a`, and approves nothing, when the card shows only part of the command", () => {
    windows.value = [permissionPane("P", "req-1", "npm run build && rsync -av dist/ host:/srv/app/rel…/app/releases/new && echo done")];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "a" });
    expect(railSelection.value).toBeNull();
    expect(dispatch(target, { key: "a" }).defaultPrevented).toBe(true);
    expect(railSelection.value).toBe("pane:P");
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
  });

  it("shows a hidden card again before `a` approves it", () => {
    windows.value = [permissionPane("P", "req-1", "npm test")];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "a" });
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_collapsed: { "sec:next": true } } };
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
    expect(setRailCollapsedKey).toHaveBeenLastCalledWith("sec:next", false);
    prefsSignal.value = { ...prefsSignal.value, ui: {} };
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);
  });

  it("shows a card in the hidden rail again before `a` approves it", () => {
    windows.value = [permissionPane("P", "req-1", "npm test")];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "a" });
    prefsSignal.value = { ...prefsSignal.value, ui: { rail_hidden: true } };
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
    expect(setPanelHidden).toHaveBeenLastCalledWith("rail", false);
    prefsSignal.value = { ...prefsSignal.value, ui: {} };
  });

  it("highlights a pane's next request before `a` approves it", async () => {
    sendPanePermissionMock.mockResolvedValue({ ok: true, status: 200 });
    windows.value = [permissionPane("P", "req-1", "npm test")];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "a" });
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);

    // Approved here, or answered in the pane: the highlight goes with the request.
    windows.value = [pane("P", { state: "working" })];
    expect(attnCursorKey.value).toBeNull();

    windows.value = [permissionPane("P", "req-2", "git push --force")];
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);
    expect(attnCursorKey.value).toBe("asks:pid:P");

    // A request that replaces another without a gap needs its own highlight too.
    windows.value = [permissionPane("P", "req-3", "rm -rf build")];
    dispatch(target, { key: "a" });
    expect(sendPanePermissionMock).toHaveBeenCalledTimes(1);
  });

  it("goes to the next waiting pane with `a` once the first one is answered", () => {
    windows.value = [permissionPane("P", "req-1", "npm test"), permissionPane("Q", "req-2", "npm run lint")];
    const target = new EventTarget();
    installKeys(target);

    dispatch(target, { key: "a" });
    expect(attnCursorKey.value).toBe("asks:pid:P");
    windows.value = [pane("P", { state: "working" }), permissionPane("Q", "req-2", "npm run lint")];
    dispatch(target, { key: "a" });
    expect(attnCursorKey.value).toBe("asks:pid:Q");
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
  });

  it("focuses inline reply with `r` and calls preventDefault so `r` is not typed into the input", () => {
    alerts.value = [{ id: "q1", kind: "need_human", target: "s:R", ts: 5, session: "s", name: "R", message: "Ship?" }];
    windows.value = [pane("R", { state: "idle" })];
    const target = new EventTarget();
    installKeys(target);

    const ev = dispatch(target, { key: "r" });
    expect(ev.defaultPrevented).toBe(true);
    expect(attnCursorKey.value).toBe("asks:pid:R");
    expect(replyFocusRequest.value?.key).toBe("asks:pid:R");
  });

  it("toggles the shortcuts overlay on `?` (with shiftKey) and blocks `?` when another modal sits above it", () => {
    windows.value = [pane("A", { api_error: true })];
    const target = new EventTarget();
    installKeys(target);

    expect(shortcutsModalOpen.value).toBe(false);
    expect(dispatch(target, { key: "?", shiftKey: true }).defaultPrevented).toBe(true);
    expect(shortcutsModalOpen.value).toBe(true);

    // While shortcuts modal is open, j / k / a / r / Enter are ignored.
    expect(dispatch(target, { key: "j" }).defaultPrevented).toBe(false);
    expect(attnCursorKey.value).toBeNull();

    // If another modal sits above the shortcuts modal, `?` does not close shortcuts.
    vi.stubGlobal("document", {
      querySelector: (sel) => (sel.includes(":not(#shortcuts-modal-card)") ? { id: "confirm" } : {}),
    });
    expect(dispatch(target, { key: "?", shiftKey: true }).defaultPrevented).toBe(false);
    expect(shortcutsModalOpen.value).toBe(true);

    // Once the upper modal is gone, `?` closes the shortcuts overlay.
    vi.unstubAllGlobals();
    expect(dispatch(target, { key: "?", shiftKey: true }).defaultPrevented).toBe(true);
    expect(shortcutsModalOpen.value).toBe(false);
  });

  it("blurs the terminal on plain Escape (when no modal is open) so keyboard users can reach attention shortcuts, while leaving Shift+Esc alone", () => {
    const xtermHost = mockEl({ tag: "DIV", id: "detail-xterm" });
    const xtermHelper = mockEl({ tag: "TEXTAREA", classes: ["xterm-helper-textarea"], parent: xtermHost });
    vi.stubGlobal("document", { activeElement: xtermHelper, querySelector: () => null });

    const target = new EventTarget();
    installKeys(target);

    // Shift+Esc is terminal passthrough (interrupt Claude / vim Esc) — never blurs.
    expect(dispatch(target, { key: "Escape", shiftKey: true }, xtermHelper).defaultPrevented).toBe(false);
    expect(xtermHelper.blur).not.toHaveBeenCalled();

    // Plain Escape blurs the terminal when no modal is open.
    expect(dispatch(target, { key: "Escape" }, xtermHelper).defaultPrevented).toBe(true);
    expect(xtermHelper.blur).toHaveBeenCalledTimes(1);

    // When a modal is open, plain Escape does not blur the terminal from keys.js.
    xtermHelper.blur.mockClear();
    vi.stubGlobal("document", { activeElement: xtermHelper, querySelector: () => ({ id: "open-omnibox" }) });
    expect(dispatch(target, { key: "Escape" }, xtermHelper).defaultPrevented).toBe(false);
    expect(xtermHelper.blur).not.toHaveBeenCalled();
  });

  it("blocks every single-key shortcut (including Enter and Escape with active cursor) while typing in inputs, contenteditable, or the terminal", () => {
    alerts.value = [{ id: "q1", kind: "need_human", target: "s:R", ts: 5, session: "s", name: "R", message: "Ship?" }];
    windows.value = [
      pane("P", {
        state: "needs-input", waiting_for: "permission prompt", needs_since: 1,
        pending_permission: { request_id: "req-t", tool: "Bash", summary: "ls" },
      }),
      pane("R", { state: "idle" }),
    ];
    const target = new EventTarget();
    installKeys(target);

    const xtermHost = mockEl({ tag: "DIV", id: "detail-xterm" });
    const nonTermTyping = [
      mockEl({ tag: "INPUT" }),
      mockEl({ tag: "TEXTAREA" }),
      mockEl({ tag: "SELECT" }),
      mockEl({ tag: "DIV", isContentEditable: true }),
    ];
    const termTyping = [
      xtermHost,
      mockEl({ tag: "DIV", classes: ["xterm"] }),
      mockEl({ tag: "DIV", parent: xtermHost }),
    ];

    // With an active cursor, none of j/k/a/r/Enter/? fire on any typing or terminal target;
    // Escape also never clears the cursor from non-terminal inputs (handled by the input).
    attnCursorKey.value = "asks:pid:P";
    for (const el of [...nonTermTyping, ...termTyping]) {
      for (const props of [
        { key: "j" },
        { key: "k" },
        { key: "a" },
        { key: "r" },
        { key: "Enter" },
        { key: "?", shiftKey: true },
      ]) {
        const ev = dispatch(target, props, el);
        expect(ev.defaultPrevented).toBe(false);
      }
    }
    for (const el of nonTermTyping) {
      expect(dispatch(target, { key: "Escape" }, el).defaultPrevented).toBe(false);
    }
    expect(attnCursorKey.value).toBe("asks:pid:P");
    expect(railSelection.value).toBeNull();
    expect(replyFocusRequest.value).toBeNull();
    expect(sendPanePermissionMock).not.toHaveBeenCalled();
    expect(shortcutsModalOpen.value).toBe(false);
  });

  it("blocks all single-key shortcuts including `?` when another modal overlay is open", () => {
    vi.stubGlobal("document", { querySelector: () => ({ id: "open-omnibox" }) });
    windows.value = [pane("A", { api_error: true })];
    const target = new EventTarget();
    installKeys(target);

    expect(dispatch(target, { key: "j" }).defaultPrevented).toBe(false);
    expect(dispatch(target, { key: "?", shiftKey: true }).defaultPrevented).toBe(false);
    expect(attnCursorKey.value).toBeNull();
    expect(shortcutsModalOpen.value).toBe(false);
  });
});
