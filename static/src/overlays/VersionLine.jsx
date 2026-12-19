// Settings' title row: the release and commit of the running server, from
// GET /api/settings `version` (updater.version()). A click copies it for a bug
// report. `checkout` is set only when HEAD moved since boot: a restart waits,
// and an inline Restart button triggers POST /api/update/restart.
import { useState } from "preact/hooks";
import { updateInfo } from "../store.js";
import { apiCall, plural } from "../util.js";
import { showToast } from "./Toast.jsx";

// "v0.5.1 + 2 commits", "v0.5.1", or null before the first release.
const releaseOf = (v) => v.release && (v.ahead ? `${v.release} + ${plural(v.ahead, "commit")}` : v.release);
const named = (v) => (releaseOf(v) ? `${releaseOf(v)} (${v.sha})` : v.sha);

export function versionCopy({ running, checkout }) {
  if (!running.sha) return "periscope (version unknown)";
  return `periscope ${named(running)}${checkout ? `, checkout at ${checkout.sha}` : ""}`;
}

// What the line alone can't say; the tooltip and the button's description.
function caveat({ running, checkout }) {
  if (!running.sha) return "periscope cannot read its commit: git is not on the server's PATH, or its folder is not a git checkout.";
  if (checkout) return `The checkout is at ${named(checkout)}. Run bin/periscope restart to load it.`;
  return null;
}

const Sep = () => <span class="settings-version-sep">·</span>;

export function VersionLine({ version, onRestart }) {
  const [restarting, setRestarting] = useState(false);
  if (!version) return null;
  const { running, checkout } = version;
  const why = caveat(version);
  const busy = restarting || Boolean(updateInfo.value?.running);

  async function copy() {
    const text = versionCopy(version);
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${text}`, "info", 2000);
    } catch (_) { /* clipboard denied — the version is on screen either way */ }
  }

  async function restart() {
    setRestarting(true);
    const ok = await apiCall("restart", "/api/update/restart", { method: "POST" });
    if (!ok) {
      setRestarting(false);
      return;
    }
    showToast("Restarting periscope…", "info", 4000);
    onRestart?.();
  }

  return (
    <>
      <button
        type="button"
        class="settings-version"
        title={why ? `${why} Click to copy.` : "Copy the version"}
        aria-describedby={why ? "settings-version-why" : undefined}
        onClick={copy}
      >
        <span>periscope</span>
        {running.sha ? (
          <>
            {running.release && <span class="settings-version-ref">{running.release}</span>}
            {running.release && running.ahead > 0 && <span>+ {plural(running.ahead, "commit")}</span>}
            <Sep />
            <span class="settings-version-ref">{running.sha}</span>
            {checkout && <><Sep /><span class="settings-version-flag">restart pending</span></>}
          </>
        ) : (
          <><Sep /><span>version unknown</span></>
        )}
      </button>
      {why && <span id="settings-version-why" hidden>{why}</span>}
      {checkout && (
        <button
          type="button"
          class="settings-version-restart"
          title={`Restart periscope to load ${named(checkout)}`}
          disabled={busy}
          onClick={restart}
        >
          {busy ? "Restarting…" : "Restart"}
        </button>
      )}
    </>
  );
}
