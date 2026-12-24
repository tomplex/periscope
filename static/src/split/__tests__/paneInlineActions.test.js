import { afterEach, describe, expect, it, vi } from "vitest";
import { alerts, dismissedAlertIds, dismissedNeedsPids } from "../../store.js";
import { markNeedsAnswered } from "../alertFeed.js";
import { freezeReleases } from "../layoutFreeze.js";
import {
  cardActionKind,
  handleReplyKeyDown,
  runPermissionChoice,
  runReplySubmit,
} from "../PaneInlineActions.jsx";

const w = (over = {}) => ({
  pid: "p1", target: "managed:0", agent: "claude", state: "idle",
  waiting_for: null, asked_question: false, pending_permission: null, ...over,
});

afterEach(() => {
  alerts.value = [];
  dismissedAlertIds.value = new Set();
  dismissedNeedsPids.value = new Set();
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

describe("runPermissionChoice", () => {
  const permEntry = {
    kind: "asks",
    w: w({ state: "needs-input", waiting_for: "permission prompt", pending_permission: { request_id: "req1", tool: "Bash", summary: "ls" } }),
  };

  it("blurs synchronously before setting busy, answers Allow/Deny, records answeredId, releases freeze, and signals onActed", async () => {
    const order = [];
    const blurTarget = { blur: vi.fn(() => order.push("blur")) };
    const setBusy = vi.fn((v) => order.push(`busy:${v}`));
    const setAnsweredId = vi.fn((id) => order.push(`answered:${id}`));
    const release = vi.fn(() => order.push("release"));
    const onActed = vi.fn((info) => order.push(`acted:${info.fromKeyboard}`));
    const onOpen = vi.fn();
    const send = vi.fn(async () => ({ ok: true, status: 200 }));

    await runPermissionChoice({
      e: permEntry, choice: "allow", disabled: false, onOpen, onActed,
      setBusy, setAnsweredId, fromKeyboard: true, blurTarget, send, release,
    });

    expect(send).toHaveBeenCalledWith(permEntry.w, "allow", { onOpen });
    expect(order).toEqual(["blur", "busy:allow", "answered:req1", "release", "acted:true", "busy:null"]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("guards against double-click when disabled", async () => {
    const send = vi.fn();
    const setBusy = vi.fn();
    expect(await runPermissionChoice({
      e: permEntry, choice: "deny", disabled: true, onOpen: vi.fn(), onActed: vi.fn(),
      setBusy, setAnsweredId: vi.fn(), send, release: vi.fn(),
    })).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(setBusy).not.toHaveBeenCalled();
  });

  it("on 409 fallback, does not lock answeredId or release freeze, and resets busy", async () => {
    const onOpen = vi.fn();
    const setBusy = vi.fn();
    const setAnsweredId = vi.fn();
    const onActed = vi.fn();
    const release = vi.fn();
    const send = vi.fn(async (_w, _c, opts) => { opts.onOpen(); return { ok: false, status: 409 }; });

    await runPermissionChoice({
      e: permEntry, choice: "allow", disabled: false, onOpen, onActed,
      setBusy, setAnsweredId, send, release,
    });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(setAnsweredId).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(onActed).not.toHaveBeenCalled();
    expect(setBusy).toHaveBeenLastCalledWith(null);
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
