// The words under the critter: what the open session does and since when, and what other panes want.
const WORK = { read: "Reading", code: "Editing", command: "Running", web: "Browsing", mouse: "Clicking", reply: "Writing", think: "Thinking", ponder: "Thinking" };
const REST = { merged: "Merged", ci: "CI failed" };

function lasted(sec) {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const min = Math.floor(s / 60);
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
}

function actAndStart(act, { pane, work, rest }, { isResting, wasCutShort }) {
  // A prompt that came while Claude worked has the time at which it was sent, which can be long before.
  const last = work?.events.findLast(({ is, meanwhile }) => is !== "retry" && !meanwhile)?.at;
  // The pane's own time is 0 until its first end, and of the end before until the next state.
  const over = Math.max(pane.completed_at || 0, work?.events.findLast(({ is }) => is === "ended")?.at ?? last ?? 0);
  if (!pane.agent) return [];
  if (act === "asks") return [pane.pending_permission?.tool ? `Asks: ${pane.pending_permission.tool}` : "Asks you", pane.needs_since];
  if (isResting || (act === "idle" && !wasCutShort)) return rest ? [REST[rest.is]] : ["Idle", over];
  if (act === "compact") return ["Compacting"];
  if (act === "spent") return ["Out of usage"];
  if (act === "stuck" || act === "lost") return [pane.api_error_code ? `API ${pane.api_error_code}` : "API error", last];
  if (act === "done") return ["Finished", over];
  if (act === "pause" || act === "idle") return [wasCutShort ? "Stopped" : "Finished", over];
  if (work === null) return ["Working"];
  if (act === "team") return [`${work.subagents.length} subagent${work.subagents.length === 1 ? "" : "s"}`, last];
  const isOver = (id) => work.events.some((one) => one.is === "tool_over" && one.id === id);
  const tool = work.events.findLast(({ is, id }) => is === "tool" && !isOver(id));
  return [WORK[act], tool?.at ?? last];
}

// `act` is what the critter does, or "asks"; `isResting` once nothing of the last response is left to play.
export function actWords(act, look, how) {
  const [text = "", since] = actAndStart(act, look, how);
  return { text, time: since ? lasted(look.now / 1000 - since) : "" };
}

// The first item of dutyItems (chrome/clawdDuty.js).
export function dutyWords({ kind, count, cost }, isNarrow = false) {
  const one = count === 1;
  if (kind === "bell") return isNarrow ? `${count} wait${one ? "s" : ""}` : `${count} other${one ? " waits" : "s wait"}`;
  return {
    api: "API errors", done: `${count} finished`, merged: `${count} merged`, ci: `${count} CI failed`, update: "update",
    ctx: `${count} ${cost ? "costly" : "nearly full"}`,
  }[kind];
}
