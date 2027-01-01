// What the page keeps of the transcripts (Transcript.jsx), without signals or DOM.

// A transcript can be several MB, so only the panes opened last keep theirs.
const KEPT_TRANSCRIPTS = 3;
// Building every message of a long transcript stalls the page.
const SHOWN_MESSAGES = 150;

export const NO_TRANSCRIPT = { messages: [], sessionId: null, readTo: 0 };

// The transcript that `held` becomes with a reply of /api/pane/turns. The same
// object when the reply holds nothing new.
export function addTurns(held, reply) {
  if (reply.turns === null) return NO_TRANSCRIPT;
  const { messages, results, session_id: sessionId, read_to: readTo } = reply;
  if (reply.is_whole) return { messages, sessionId, readTo };
  if (readTo === held.readTo) return held;
  // A tool that ran has its result now; its message is held already.
  const withResults = (m) => m.tool_uses?.some((t) => t.id in results)
    ? { ...m, tool_uses: m.tool_uses.map((t) => t.id in results ? { ...t, result: results[t.id] } : t) }
    : m;
  return { messages: [...held.messages.map(withResults), ...messages], sessionId, readTo };
}

// The pids opened last, `pid` at the end.
export function openedLast(pids, pid) {
  return [...pids.filter((p) => p !== pid), pid].slice(-KEPT_TRANSCRIPTS);
}

// The first message to build. At the end of the transcript the window moves
// with it; while you read further up, `first` stays, so nothing moves.
export function firstShown(first, count, isAtEnd) {
  return isAtEnd ? Math.max(0, count - SHOWN_MESSAGES) : first;
}
