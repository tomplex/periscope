// Pure idle-close helpers shared by the dashboard's History/Closed view,
// Settings preview, morning toast, and ⌘K Closed group. No DOM, no signals.
import { fmtMem } from "./chrome/resources.js";
import { plural } from "./util.js";

const VERDICT_WORDS = {
  closes: "closes at 04:00",
  "needs-input": "stays · needs you",
  "background-shell": "stays · background shell",
  "no-transcript": "stays · no transcript",
  "split-window": "stays · split window",
  weekend: "stays · weekend skipped",
};

// Human words for each verdict code from GET /api/idle-close/preview.
export function verdictWords(code) {
  if (!code) return "";
  return VERDICT_WORDS[code] || `stays · ${code}`;
}

// The settings row's second line, from the rows of GET /api/idle-close/preview.
export function idleCloseLine(rows) {
  const names = (rows || []).filter((r) => r.verdict === "closes").map((r) => r.name);
  if (!names.length) return "No pane closes at 04:00 tonight";
  return `${names.length} ${names.length === 1 ? "pane closes" : "panes close"} at 04:00 tonight: ${names.join(", ")}`;
}

// Best display label for a closed pane row.
export function closedTitle(row) {
  return row?.name || row?.branch || row?.repo_label || String(row?.session_id || "").slice(0, 8) || "session";
}

// Local date key "YYYY-MM-DD" for per-morning toast dismissal.
export function sweepDateKey(now = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// Epoch seconds for today's 04:00:00 local time (matching idle_close.SWEEP_AT).
export function todaySweepCutoff(now = new Date()) {
  return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 4, 0, 0, 0).getTime() / 1000);
}

// Closed panes whose `closed_at` is at or after today's 04:00 sweep.
export function morningClosed(rows, now = new Date()) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const cutoff = todaySweepCutoff(now);
  return rows.filter((r) => typeof r?.closed_at === "number" && r.closed_at >= cutoff);
}

// Copy for the morning toast summarizing panes closed after today's 04:00.
export function morningToastText(rows) {
  const n = rows?.length || 0;
  if (!n) return "";
  const totalMb = rows.reduce((sum, r) => sum + (typeof r?.mem_mb === "number" && r.mem_mb > 0 ? r.mem_mb : 0), 0);
  const base = `${plural(n, "idle pane")} closed at 04:00`;
  return totalMb > 0 ? `${base} · ${fmtMem(totalMb)} freed` : base;
}

// Filter closed panes by a free-text query across name, track, branch, repo, PR, ticket, or id.
export function filterClosedRows(rows, query) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return rows || [];
  return (rows || []).filter((r) => {
    const fields = [
      closedTitle(r),
      r.name,
      r.track_name,
      r.branch,
      r.repo_label,
      r.cwd,
      r.linked_pr ? `#${r.linked_pr}` : null,
      r.linked_linear,
      r.linear_ticket,
      r.session_id,
    ];
    return fields.some((f) => f && String(f).toLowerCase().includes(q));
  });
}
