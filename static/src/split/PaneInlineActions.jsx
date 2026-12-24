// Inline Allow / Deny / Reply controls shared by the rail's <NextCard> and
// lean's <Flyout>. Reuses the verified POST plumbing in notify/actions.js so a
// stale or changed dialog sends nothing and opens the pane instead.
import { useState } from "preact/hooks";
import { sendPanePermission, sendPaneReply } from "../notify/actions.js";
import { paneLabel } from "../util.js";
import { markNeedsAnswered } from "./alertFeed.js";
import { isSoftQuestion } from "./attention.js";
import { releaseFreeze } from "./layoutFreeze.js";

// Which inline control an attention entry offers:
// - "permission": Allow / Deny (server named a verifiable permission prompt)
// - "reply": inline reply input (live Claude pane with no blocking dialog:
//   a need_human event or a soft asked_question)
// - null: open-only (closed/non-Claude pane, or a blocking non-permission
//   dialog such as AskUserQuestion where /api/pane/reply always 409s)
export function cardActionKind(e) {
  if (e?.kind !== "asks" || !e.w?.pid || e.w.agent !== "claude") return null;
  if (e.w.pending_permission?.request_id) return "permission";
  if (e.w.state !== "needs-input" || isSoftQuestion(e.w)) return "reply";
  return null;
}

// Keep plain typing inside the reply input from leaking to card or rail
// shortcuts while letting Escape and modifier chords bubble cleanly.
export function handleReplyKeyDown(ev) {
  if (ev.key === "Escape") {
    ev.currentTarget.blur();
    return;
  }
  if (!ev.metaKey && !ev.ctrlKey) ev.stopPropagation();
}

export async function runPermissionChoice({
  e,
  choice,
  disabled,
  onOpen,
  onActed,
  setBusy,
  setAnsweredId,
  fromKeyboard = false,
  blurTarget = null,
  send = sendPanePermission,
  release = releaseFreeze,
}) {
  if (disabled) return null;
  // Blur synchronously before disabling the button so focusout fires cleanly
  // and layoutFreeze's focusInside never stays latched on a disabled control.
  blurTarget?.blur?.();
  setBusy(choice);
  const reqId = e.w.pending_permission.request_id;
  const res = await send(e.w, choice, { onOpen });
  if (res.ok) {
    setAnsweredId(reqId);
    release();
    onActed?.({ fromKeyboard });
  }
  setBusy(null);
  return res;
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
  const [busy, setBusy] = useState(null);
  const [answeredId, setAnsweredId] = useState(null);
  const [text, setText] = useState("");
  if (!kind) return null;

  const w = e.w;

  if (kind === "permission") {
    const reqId = w.pending_permission.request_id;
    const disabled = !!busy || answeredId === reqId;
    const choose = (choice) => (ev) => {
      ev.stopPropagation();
      const target = ev.currentTarget;
      const fromKeyboard = !!target?.matches?.(":focus-visible");
      runPermissionChoice({
        e, choice, disabled, onOpen, onActed, setBusy, setAnsweredId,
        fromKeyboard, blurTarget: target,
      });
    };
    return (
      <div class="next-actions" onClick={(ev) => ev.stopPropagation()}>
        <button
          type="button"
          class="next-act next-act-allow"
          data-action="allow"
          disabled={disabled}
          aria-label={`Allow ${paneLabel(w)}`}
          onClick={choose("allow")}
        >
          {busy === "allow" ? "Allowing…" : "Allow"}
        </button>
        <button
          type="button"
          class="next-act next-act-deny"
          data-action="deny"
          disabled={disabled}
          aria-label={`Deny ${paneLabel(w)}`}
          onClick={choose("deny")}
        >
          {busy === "deny" ? "Denying…" : "Deny"}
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
      e, text, busy, onOpen, onActed, setBusy, setText,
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
        disabled={!!busy}
        onInput={(ev) => setText(ev.currentTarget.value)}
        onKeyDown={handleReplyKeyDown}
      />
      <button
        type="submit"
        class="next-act next-act-send"
        data-action="send"
        disabled={!!busy || !text.trim()}
      >
        {busy ? "…" : "Send"}
      </button>
    </form>
  );
}
