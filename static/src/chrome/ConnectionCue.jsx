// Quiet inline transport cue shown after a single failed poll ("reconnecting…")
// with a live-ticking "updated Xs ago" tooltip. Kept mounted while empty so
// assistive technologies reliably announce the status text when it populates
// (same live-region rule as Walkthrough.jsx). Sustained failures (≥2) escalate
// to #connection-banner, which poll.js owns end-to-end.
import { useEffect, useState } from "preact/hooks";
import { connectionState, lastStateAt } from "../store.js";
import { formatFreshness } from "../util.js";

export function ConnectionCue() {
  const reconnecting = connectionState.value === "reconnecting";
  const lastAt = lastStateAt.value;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!reconnecting) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [reconnecting]);

  return (
    <span
      class="conn-cue"
      role="status"
      aria-live="polite"
      title={reconnecting ? formatFreshness(lastAt) : undefined}
    >
      {reconnecting ? "reconnecting…" : ""}
    </span>
  );
}
