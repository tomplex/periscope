// The context chip's band, shared by the rail rows and Clawd (chrome/clawdDuty.js),
// so the header mascot sweats over exactly the panes the rail paints red.

// Today's context-window ramp: auto-compact proximity, a different hazard
// from cost pressure ("this is about to lose history" vs "this is expensive
// to keep carrying"). The two compose — this band still paints when cost
// pressure has nothing to say (band "none" or no session), so a pane sitting
// at 90% of its window keeps its red warning even though clearing it
// wouldn't pay off yet.
function pctBand(p) {
  if (p == null) return "";
  if (p >= 80) return " ctx-hot";
  if (p >= 60) return " ctx-warn";
  return "";
}

// The server sends "none" | "warn" | "hot", and omits the key entirely when it
// has nothing to say. Cost pressure wins only when it actually has something
// to say (warn/hot); "none" and absent both fall through to the percent
// bands, so the auto-compact warning isn't silenced for the common case of a
// classified pane that just isn't cost-pressured.
export function ctxClass(w) {
  if (w.ctx_class && w.ctx_class !== "none") return ` ctx-${w.ctx_class}`;
  return pctBand(w.context_pct);
}

// 200_000 -> "200k", 1_000_000 -> "1M".
function fmtCtxWindow(n) {
  if (!n || n <= 0) return null;
  if (n >= 1_000_000 && n % 1_000_000 === 0) return `${n / 1_000_000}M`;
  return `${Math.round(n / 1000)}k`;
}

function fmtK(n) {
  return `${Math.round(n / 1000)}k`;
}

// The context window denominator ("200k" or "1M"), owned by the server's
// `ctx_window` field.
export function ctxWindowLabel(w) {
  return fmtCtxWindow(w?.ctx_window);
}

// Compact rail context chip: percentage when available, token count fallback
// otherwise, paired with the window denominator when known.
export function ctxChipText(w) {
  const win = ctxWindowLabel(w);
  if (w?.context_pct != null) return win ? `${w.context_pct}%/${win}` : `${w.context_pct}%`;
  if (w?.ctx_tokens != null) return win ? `${fmtK(w.ctx_tokens)}/${win}` : `${fmtK(w.ctx_tokens)} ctx`;
  return null;
}

// Detail header & recovery bar context text: "42% of 200k" or "42%".
export function ctxHeaderText(w) {
  if (w?.context_pct == null) return null;
  const win = ctxWindowLabel(w);
  return win ? `${w.context_pct}% of ${win}` : `${w.context_pct}%`;
}

// Tooltip for both the rail context chip and the detail header's context %:
// prefers the server's cost-pressure hint (which already names the denominator)
// and otherwise spells out the usage against the window size.
export function ctxTitle(w) {
  if (w?.ctx_hint) return w.ctx_hint;
  if (w?.context_pct != null) {
    const win = ctxWindowLabel(w);
    return win
      ? `${w.context_pct}% of ${win} context window used`
      : `${w.context_pct}% of context window used`;
  }
  return "context window used";
}
