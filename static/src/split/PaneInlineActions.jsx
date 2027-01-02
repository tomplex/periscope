// Inline Allow (Open, for a clipped command) / Deny / Reply controls shared by
// the rail's <NextCard> and lean's <Flyout>. Reuses the verified POST plumbing
// in notify/actions.js so a stale or changed dialog sends nothing and opens the
// pane instead.
import { useState } from "preact/hooks";
import { sendPanePermission, sendPaneReply } from "../notify/actions.js";
import { paneLabel } from "../util.js";
import {
  highlightAttentionEntry,
  isAttentionEntryHighlighted,
  markNeedsAnswered,
  openNextEntry,
  permActionStatus,
  setPermActionStatus,
  showTerminal,
  targetPermissionEntry,
} from "./alertFeed.js";
import { cardActionKind, isCommandClipped } from "./attention.js";
import { releaseFreeze } from "./layoutFreeze.js";

// Keep plain typing inside the reply input from leaking to card or rail
// shortcuts while letting Escape and modifier chords bubble cleanly.
export function handleReplyKeyDown(ev) {
  if (ev.key === "Escape") {
    ev.currentTarget.blur();
    return;
  }
  if (!ev.metaKey && !ev.ctrlKey) ev.stopPropagation();
}

// Canonical permission submission shared by inline Allow/Deny buttons and
// keyboard `a`. Owns `permActionStatus` transitions, double-trigger guarding,
// and layout-freeze release. `send` (runPaneAction) never rejects.
export async function submitPermissionChoice({
  e,
  choice,
  onOpen,
  onActed,
  fromKeyboard = false,
  blurTarget = null,
  send = sendPanePermission,
  release = releaseFreeze,
}) {
  const reqId = e?.w?.pending_permission?.request_id;
  if (!reqId || permActionStatus.peek()[reqId]) return null;
  // Blur synchronously before disabling the button so focusout fires cleanly
  // and layoutFreeze's focusInside never stays latched on a disabled control.
  blurTarget?.blur?.();
  setPermActionStatus(reqId, choice);
  const res = await send(e.w, choice, { onOpen });
  if (res?.ok) {
    setPermActionStatus(reqId, "answered");
    release();
    onActed?.({ fromKeyboard });
  } else {
    setPermActionStatus(reqId, null);
  }
  return res;
}

// `a` on the active (or top) verifiable permission entry: highlights its card,
// then approves it, or opens the pane of a clipped command. Returns null
// synchronously when nothing eligible is pending (or already in flight /
// answered), so the keydown handler only calls preventDefault when `a` did
// something.
export function actOnPermissionEntry({ send = sendPanePermission, release = releaseFreeze } = {}) {
  const entry = targetPermissionEntry();
  const reqId = entry?.w?.pending_permission?.request_id;
  if (!entry || !reqId || permActionStatus.peek()[reqId]) return null;
  if (!isAttentionEntryHighlighted(entry.key)) {
    highlightAttentionEntry(entry.key);
    return entry;
  }
  if (isCommandClipped(entry.w.pending_permission)) {
    openNextEntry(entry);
    showTerminal(entry.w);
    return entry;
  }
  return submitPermissionChoice({
    e: entry,
    choice: "allow",
    onOpen: () => openNextEntry(entry),
    fromKeyboard: true,
    send,
    release,
  });
}

export async function runReplySubmit({
  e,
  text,
  busy,
  onOpen,
  onActed,
  setBusy,
  setText,
  fromKeyboard = false,
  blurTarget = null,
  send = sendPaneReply,
  markAnswered = markNeedsAnswered,
}) {
  const trimmed = String(text || "").trim();
  if (!trimmed || busy) return null;
  // Blur synchronously before disabling the input so layoutFreeze releases.
  blurTarget?.blur?.();
  setBusy("send");
  const res = await send(e.w, trimmed, { onOpen });
  if (res.ok) {
    setText("");
    markAnswered(e);
    onActed?.({ fromKeyboard });
  }
  setBusy(null);
  return res;
}

export function PaneInlineActions({ e, onOpen, onActed }) {
  const kind = cardActionKind(e);
  const [replyBusy, setReplyBusy] = useState(null);
  const [text, setText] = useState("");
  if (!kind) return null;

  const w = e.w;

  if (kind === "permission") {
    const reqId = w.pending_permission.request_id;
    const status = permActionStatus.value[reqId];
    const disabled = !!status;
    const choose = (choice) => (ev) => {
      ev.stopPropagation();
      const target = ev.currentTarget;
      const fromKeyboard = !!target?.matches?.(":focus-visible");
      submitPermissionChoice({ e, choice, onOpen, onActed, fromKeyboard, blurTarget: target });
    };
    return (
      <div class="next-actions" onClick={(ev) => ev.stopPropagation()}>
        {isCommandClipped(w.pending_permission) ? (
          <button
            type="button"
            class="next-act next-act-open"
            data-action="open"
            disabled={disabled}
            title="The command is longer than this card shows. Read all of it in the pane"
            aria-label={`Open ${paneLabel(w)} to read the whole command`}
            onClick={() => { onOpen(); showTerminal(w); }}
          >
            Open
          </button>
        ) : (
          <button
            type="button"
            class="next-act next-act-allow"
            data-action="allow"
            disabled={disabled}
            aria-label={`Allow ${paneLabel(w)}`}
            onClick={choose("allow")}
          >
            {status === "allow" ? "Allowing…" : "Allow"}
          </button>
        )}
        <button
          type="button"
          class="next-act next-act-deny"
          data-action="deny"
          disabled={disabled}
          aria-label={`Deny ${paneLabel(w)}`}
          onClick={choose("deny")}
        >
          {status === "deny" ? "Denying…" : "Deny"}
        </button>
      </div>
    );
  }

  function submit(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focused = active && ev.currentTarget?.contains?.(active) ? active : null;
    const fromKeyboard = !!focused?.matches?.(":focus-visible");
    runReplySubmit({
      e, text, busy: replyBusy, onOpen, onActed, setBusy: setReplyBusy, setText,
      fromKeyboard, blurTarget: focused,
    });
  }

  return (
    <form
      class="next-actions next-reply-form"
      onClick={(ev) => ev.stopPropagation()}
      onSubmit={submit}
    >
      <input
        type="text"
        class="next-reply-input"
        data-action="reply"
        placeholder="Reply…"
        aria-label={`Reply to ${paneLabel(w)}`}
        value={text}
        disabled={!!replyBusy}
        onInput={(ev) => setText(ev.currentTarget.value)}
        onKeyDown={handleReplyKeyDown}
      />
      <button
        type="submit"
        class="next-act next-act-send"
        data-action="send"
        disabled={!!replyBusy || !text.trim()}
      >
        {replyBusy ? "…" : "Send"}
      </button>
    </form>
  );
}
