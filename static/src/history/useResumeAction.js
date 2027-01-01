// Shared resume button state for HistoryView rows and ArchivedSessionDetail.
import { useState } from "preact/hooks";
import { resumeSession } from "./resumeSession.js";

export function useResumeAction(sessionId, { label, disabled = false } = {}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function onResume() {
    if (busy || disabled) return;
    setBusy(true);
    setNote("");
    const res = await resumeSession(sessionId, { label });
    setBusy(false);
    if (!res.ok) setNote(res.detail);
  }

  return { busy, note, onResume, clearNote: () => setNote("") };
}
