import { h, options } from "preact";
import render from "preact-render-to-string";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsSignal } from "../../prefs.js";
import { alerts, dismissedAlertIds, dismissedNeedsPids, paneActiveTab } from "../../store.js";
import { markNeedsAnswered, permActionStatus } from "../alertFeed.js";
import { cardActionKind } from "../attention.js";
import { freezeReleases } from "../layoutFreeze.js";
import {
  handleReplyKeyDown,
  PaneInlineActions,
  runReplySubmit,
  submitPermissionChoice,
} from "../PaneInlineActions.jsx";

const w = (over = {}) => ({
  pid: "p1", target: "managed:0", agent: "claude", state: "idle",
  waiting_for: null, asked_question: false, pending_permission: null, ...over,
});

afterEach(() => {
  alerts.value = [];
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
  permActionStatus.value = {};
  vi.unstubAllGlobals();
});

describe("cardActionKind", () => {
  it("returns permission when a live Claude asks card has a verifiable pending_permission", () => {
    const e = {
      kind: "asks",
      w: w({ state: "needs-input", waiting_for: "permission prompt", pending_permission: { request_id: "r1", tool: "Bash", summary: "ls" } }),
    };
    expect(cardActionKind(e)).toBe("permission");
  });

  it("returns reply for a need_human event on a live non-dialog Claude pane, or a soft asked_question", () => {
    expect(cardActionKind({ kind: "asks", w: w({ state: "idle" }), row: { kind: "event" } })).toBe("reply");
    expect(cardActionKind({ kind: "asks", w: w({ state: "done" }), row: { kind: "event" } })).toBe("reply");
    expect(cardActionKind({ kind: "asks", w: w({ state: "working" }), row: { kind: "event" } })).toBe("reply");
    expect(cardActionKind({ kind: "asks", w: w({ state: "needs-input", asked_question: true, waiting_for: null }) })).toBe("reply");
  });

  it("returns null for blocking non-permission dialogs, unverified permissions, closed/non-Claude panes, and non-asks cards", () => {
    expect(cardActionKind({ kind: "asks", w: w({ state: "needs-input", waiting_for: "approve AskUserQuestion" }) })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: w({ state: "needs-input", waiting_for: "permission prompt", pending_permission: null }) })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: w({ state: "needs-input", waiting_for: null, asked_question: false }) })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: null })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: w({ agent: "codex" }) })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: w({ agent: null }) })).toBeNull();
    expect(cardActionKind({ kind: "asks", w: w({ pid: "" }) })).toBeNull();
    expect(cardActionKind({ kind: "done", w: w({ state: "done" }) })).toBeNull();
    expect(cardActionKind({ kind: "broken", w: w({ api_error: true }) })).toBeNull();
  });
});

describe("submitPermissionChoice + permActionStatus rendering", () => {
  const permEntry = {
    kind: "asks",
    w: w({ state: "needs-input", waiting_for: "permission prompt", pending_permission: { request_id: "req1", tool: "Bash", summary: "ls" } }),
  };

  it("blurs synchronously before setting in-flight status, answers Allow/Deny, marks answered, releases freeze, and signals onActed", async () => {
    const order = [];
    const blurTarget = { blur: vi.fn(() => order.push("blur")) };
    const release = vi.fn(() => order.push("release"));
    const onActed = vi.fn((info) => order.push(`acted:${info.fromKeyboard}`));
    const onOpen = vi.fn();
    let resolveSend;
    const send = vi.fn(() => new Promise((r) => {
      order.push(`status:${permActionStatus.value.req1}`);
      resolveSend = r;
    }));

    const pending = submitPermissionChoice({
      e: permEntry, choice: "allow", onOpen, onActed,
      fromKeyboard: true, blurTarget, send, release,
    });

    expect(permActionStatus.value.req1).toBe("allow");
    // While in flight, a second submission for the same request_id is guarded off.
    expect(await submitPermissionChoice({
      e: permEntry, choice: "deny", onOpen, onActed, send, release,
    })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);

    resolveSend({ ok: true, status: 200 });
    await pending;

    expect(send).toHaveBeenCalledWith(permEntry.w, "allow", { onOpen });
    expect(order).toEqual(["blur", "status:allow", "release", "acted:true"]);
    expect(permActionStatus.value.req1).toBe("answered");
    expect(onOpen).not.toHaveBeenCalled();

    // After answered, further submissions for the same request_id remain guarded.
    expect(await submitPermissionChoice({
      e: permEntry, choice: "allow", onOpen, onActed, send, release,
    })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("on 409 fallback, clears permActionStatus without releasing freeze or firing onActed", async () => {
    const onOpen = vi.fn();
    const onActed = vi.fn();
    const release = vi.fn();
    const send = vi.fn(async (_w, _c, opts) => { opts.onOpen(); return { ok: false, status: 409 }; });

    await submitPermissionChoice({
      e: permEntry, choice: "allow", onOpen, onActed, send, release,
    });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(permActionStatus.value.req1).toBeUndefined();
    expect(release).not.toHaveBeenCalled();
    expect(onActed).not.toHaveBeenCalled();
  });

  it("offers Open and Deny, never Allow, when the card shows only part of a command; a clipped path keeps Allow", () => {
    const html = (pending_permission) => render(h(PaneInlineActions, {
      e: { ...permEntry, w: { ...permEntry.w, pending_permission } }, onOpen: () => {},
    }));
    const clipped = html({ request_id: "req2", tool: "Bash", summary: "npm run build && rsync -av dist/ host:/srv/app/rel…/app/releases/new && echo done" });
    expect([...clipped.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["open", "deny"]);
    const path = html({ request_id: "req3", tool: "Edit", summary: "…/worktrees/rail/static/src/split/AttentionSections.jsx" });
    expect([...path.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["allow", "deny"]);
  });

  it("opens the pane's terminal with Open, over a document and the transcript, and approves nothing", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    paneActiveTab.value = { p1: "file:/r/a.md" };
    prefsSignal.value = { ...prefsSignal.value, loaded: true, ui: { detail_mode_by_pid: { p1: "transcript" } } };
    // render-to-string drops handlers; options.vnode sees them.
    const prevVnode = options.vnode;
    let open;
    options.vnode = (v) => { prevVnode?.(v); if (v.props?.["data-action"] === "open") open = v; };
    const onOpen = vi.fn();
    const clipped = { request_id: "req2", tool: "Bash", summary: "npm run build && rsync -av dist/ host:/srv/app/rel…/app/releases/new && echo done" };
    render(h(PaneInlineActions, { e: { ...permEntry, w: { ...permEntry.w, pending_permission: clipped } }, onOpen }));
    options.vnode = prevVnode;

    open.props.onClick();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(permActionStatus.value).toEqual({});
    expect(paneActiveTab.value.p1).toBe("pane");
    expect(prefsSignal.value.ui.detail_mode_by_pid.p1).toBe("terminal");
  });

  it("renders disabled Allowing… / Denying… / answered states directly from permActionStatus", () => {
    const idleHtml = render(h(PaneInlineActions, { e: permEntry, onOpen: () => {} }));
    expect(idleHtml).toContain(">Allow</button>");
    expect(idleHtml).toContain(">Deny</button>");
    expect(idleHtml).not.toContain("disabled");

    permActionStatus.value = { req1: "allow" };
    const allowHtml = render(h(PaneInlineActions, { e: permEntry, onOpen: () => {} }));
    expect(allowHtml).toContain(">Allowing…</button>");
    expect(allowHtml.match(/disabled/g)).toHaveLength(2);

    permActionStatus.value = { req1: "deny" };
    const denyHtml = render(h(PaneInlineActions, { e: permEntry, onOpen: () => {} }));
    expect(denyHtml).toContain(">Denying…</button>");
    expect(denyHtml.match(/disabled/g)).toHaveLength(2);

    permActionStatus.value = { req1: "answered" };
    const answeredHtml = render(h(PaneInlineActions, { e: permEntry, onOpen: () => {} }));
    expect(answeredHtml).toContain(">Allow</button>");
    expect(answeredHtml.match(/disabled/g)).toHaveLength(2);
  });
});

describe("runReplySubmit + markNeedsAnswered", () => {
  it("submits reply for a need_human event, blurs before busy, clears draft, dismisses alert, and releases freeze once", async () => {
    alerts.value = [
      { id: "a1", kind: "need_human", target: "managed:0", ts: 1, message: "Ship?" },
      { id: "a2", kind: "need_human", target: "managed:1", ts: 1, message: "Other?" },
    ];
    const entry = { kind: "asks", w: w({ state: "idle" }), row: { kind: "event", target: "managed:0" }, message: "Ship?" };
    const order = [];
    const blurTarget = { blur: vi.fn(() => order.push("blur")) };
    const setBusy = vi.fn((v) => order.push(`busy:${v}`));
    const setText = vi.fn((v) => order.push(`text:${v}`));
    const onActed = vi.fn((info) => order.push(`acted:${info.fromKeyboard}`));
    const send = vi.fn(async () => ({ ok: true, status: 200 }));
    const releasesBefore = freezeReleases.value;

    await runReplySubmit({
      e: entry, text: "  yes  ", busy: null, onOpen: vi.fn(), onActed,
      setBusy, setText, fromKeyboard: true, blurTarget, send, markAnswered: markNeedsAnswered,
    });

    expect(send).toHaveBeenCalledWith(entry.w, "yes", { onOpen: expect.any(Function) });
    expect(order).toEqual(["blur", "busy:send", "text:", "acted:true", "busy:null"]);
    expect([...dismissedAlertIds.value]).toEqual(["a1"]);
    expect(freezeReleases.value).toBe(releasesBefore + 1);
  });

  it("dismisses a soft asked_question pid on reply success", async () => {
    const entry = { kind: "asks", w: w({ pid: "soft1", state: "needs-input", asked_question: true, waiting_for: null }), row: { kind: "live" } };
    const send = vi.fn(async () => ({ ok: true, status: 200 }));

    await runReplySubmit({
      e: entry, text: "revert", busy: null, onOpen: vi.fn(), onActed: vi.fn(),
      setBusy: vi.fn(), setText: vi.fn(), send, markAnswered: markNeedsAnswered,
    });

    expect([...dismissedNeedsPids.value]).toEqual(["soft1"]);
  });

  it("keeps draft and does not dismiss on 409, and ignores empty or in-flight submits", async () => {
    const entry = { kind: "asks", w: w({ state: "idle" }), row: { kind: "event", target: "managed:0" }, message: "Ship?" };
    const setText = vi.fn();
    const onOpen = vi.fn();
    const markAnswered = vi.fn();
    const send = vi.fn(async (_w, _t, opts) => { opts.onOpen(); return { ok: false, status: 409 }; });

    await runReplySubmit({
      e: entry, text: "yes", busy: null, onOpen, onActed: vi.fn(),
      setBusy: vi.fn(), setText, send, markAnswered,
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(setText).not.toHaveBeenCalled();
    expect(markAnswered).not.toHaveBeenCalled();

    send.mockClear();
    expect(await runReplySubmit({ e: entry, text: "   ", busy: null, onOpen, setBusy: vi.fn(), setText, send })).toBeNull();
    expect(await runReplySubmit({ e: entry, text: "hi", busy: "send", onOpen, setBusy: vi.fn(), setText, send })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("handleReplyKeyDown", () => {
  it("stops propagation on plain keys, lets modifier chords bubble, and blurs on Escape without stopping propagation", () => {
    const mk = (over) => ({
      key: "a", metaKey: false, ctrlKey: false,
      stopPropagation: vi.fn(), currentTarget: { blur: vi.fn() }, ...over,
    });

    const plain = mk({ key: "r" });
    handleReplyKeyDown(plain);
    expect(plain.stopPropagation).toHaveBeenCalledTimes(1);
    expect(plain.currentTarget.blur).not.toHaveBeenCalled();

    const chord = mk({ key: "k", metaKey: true });
    handleReplyKeyDown(chord);
    expect(chord.stopPropagation).not.toHaveBeenCalled();

    const esc = mk({ key: "Escape" });
    handleReplyKeyDown(esc);
    expect(esc.currentTarget.blur).toHaveBeenCalledTimes(1);
    expect(esc.stopPropagation).not.toHaveBeenCalled();
  });
});
