// Shared dashboard resume action for closed and past Claude sessions.
// Calls POST /api/window/new (the dashboard's resume route), refreshes state,
// removes the resumed record from closedPanes, and focuses the new pane.
import { showToast } from "../overlays/Toast.jsx";
import { poll, refreshClosedPanes } from "../poll.js";
import { revealPane, selectPane } from "../split/alertFeed.js";
import { closedPanes } from "../store.js";

const RESUME_SESSION = "resumes";

export async function resumeSession(sessionId, { label } = {}) {
  const params = new URLSearchParams({
    session: RESUME_SESSION,
    mode: "resume",
    resume_id: sessionId,
  });
  let status = 0;
  let body = {};
  try {
    const res = await fetch(`/api/window/new?${params}`, { method: "POST" });
    status = res.status;
    body = await res.json().catch(() => ({}));
  } catch {
    return { ok: false, status: 0, detail: "periscope did not answer" };
  }
  if (status < 200 || status >= 300) {
    refreshClosedPanes();
    return { ok: false, status, detail: body.detail || `HTTP ${status}` };
  }
  if (Array.isArray(closedPanes.value)) {
    closedPanes.value = closedPanes.value.filter((r) => r.session_id !== sessionId);
  }
  // Kick off the closed-list refresh concurrently with the state poll so the
  // new window is in `windows` before selecting or revealing it.
  refreshClosedPanes();
  await poll();
  if (body.pid) selectPane({ pid: body.pid });
  else if (body.target) revealPane(body.target);
  showToast(`Resumed ${label || "session"}`, "good", 3000);
  return { ok: true, status, data: body };
}
