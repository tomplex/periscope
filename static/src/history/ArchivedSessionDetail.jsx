// Past / idle-closed session opened in the detail area's Transcript tab.
// Reads structured turns from GET /api/history/session/{id} (which reads
// the history archive, falling back to Claude's live projects directory) and
// offers Resume via the dashboard's resume route.
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../chrome/Icons.jsx";
import { baseName, closedLabel } from "../../historyList.js";
import { fmtMem } from "../chrome/resources.js";
import { selectHistory } from "../split/alertFeed.js";
import { linearTicket } from "../split/linearTicket.js";
import { TranscriptMessages } from "../split/Transcript.jsx";
import { relTime } from "../util.js";
import { useResumeAction } from "./useResumeAction.js";

export function ArchivedSessionDetail({ sessionId, fromTab = "all", initialData = null }) {
  const [data, setData] = useState(initialData);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  const backTab = fromTab === "closed" ? "closed" : "all";
  const folder = data ? baseName(data.project_path) : "";
  const title = data
    ? (data.pane_name || data.summary || data.branch || folder || sessionId.slice(0, 8))
    : sessionId.slice(0, 8);
  const noTranscript = data?.resume_refusal?.status === 404;
  const { busy: resuming, note: resumeErr, onResume, clearNote } = useResumeAction(sessionId, {
    label: title,
    disabled: noTranscript,
  });

  useEffect(() => {
    if (initialData !== null) return;
    let alive = true;
    setData(null);
    setError("");
    clearNote();
    fetch(`/api/history/session/${encodeURIComponent(sessionId)}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);
        return body;
      })
      .then((body) => { if (alive) setData(body); })
      .catch((err) => { if (alive) setError(err.message || "Could not load session"); });
    return () => { alive = false; };
  }, [sessionId, reloadNonce, initialData]);

  const lin = data ? linearTicket(data) : null;

  const metaParts = [];
  if (folder) metaParts.push(<span class="hist-proj">{folder}</span>);
  if (data?.branch && data.branch !== "HEAD") {
    metaParts.push(<span class="header-branch">{data.branch}</span>);
  }
  if (data?.track_name) {
    metaParts.push(<span class="hist-track">{data.track_name}</span>);
  }
  if (data?.linked_pr) {
    metaParts.push(<span class="header-pr">#{data.linked_pr}</span>);
  }
  if (lin) {
    metaParts.push(
      <a class="header-linear" href={lin.href} target="_blank" rel="noopener" title={lin.tip}>
        {lin.id}
      </a>
    );
  }
  if (data?.closed_at) {
    metaParts.push(
      <span class="hist-mark is-closed">
        {closedLabel(data.closed_at)}
        {data.mem_mb != null ? ` · ${fmtMem(data.mem_mb)}` : ""}
      </span>
    );
  } else if (data?.ended_at) {
    metaParts.push(<span class="wt-sub">ended {relTime(data.ended_at)} ago</span>);
  }

  return (
    <div id="detail-pane" class="detail-pane detail-archived">
      <header id="detail-pane-header" class="detail-pane-header hist-detail-header">
        <button
          type="button"
          class="hist-back-btn"
          title={`Back to History › ${backTab}`}
          onClick={() => selectHistory(backTab)}
        >
          ← <Icon name="history" size={13} /> › {backTab}
        </button>
        <span class="hsep">·</span>
        <strong class="hist-detail-title">{title}</strong>
        {metaParts.map((part, i) => <><span class="hsep" key={`s-${i}`}>·</span>{part}</>)}
        <span class="hist-detail-actions">
          {data && (
            noTranscript ? (
              <span class="hist-archive-note" title={data.resume_refusal.detail}>
                archive only · no transcript to resume
              </span>
            ) : (
              <button
                type="button"
                class="hist-btn is-primary"
                disabled={resuming}
                onClick={onResume}
              >
                {resuming ? "Resuming…" : "Resume"}
              </button>
            )
          )}
        </span>
        {data?.summary && data.pane_name && (
          <span class="header-status">{data.summary}</span>
        )}
        <span class="hist-row-note header-status" role="alert">{resumeErr ? `Resume failed: ${resumeErr}` : ""}</span>
      </header>

      <div id="detail-tab-bar" class="detail-tab-bar">
        <div class="detail-tab-strip" role="tablist">
          <button
            type="button"
            role="tab"
            class="detail-tab is-active"
            aria-selected="true"
          >
            <span class="detail-tab-label">Transcript</span>
          </button>
        </div>
        <span class="hist-source-badge">
          {data?.source === "archive" ? "archive" : "past session"}
        </span>
      </div>

      <div class="detail-archived-body">
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region needs keyboard focus */}
        <div class="transcript" tabIndex={0} role="region" aria-label="Archived transcript">
          {error ? (
            <div class="hist-empty-block">
              <div class="transcript-empty" role="alert">Could not load transcript: {error}</div>
              <button
                type="button"
                class="hist-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Try again
              </button>
            </div>
          ) : !data ? (
            <div class="transcript-empty">Loading transcript…</div>
          ) : data.jsonl_missing ? (
            <div class="transcript-empty">
              The archive copy of this transcript is missing on disk.
            </div>
          ) : (
            <TranscriptMessages
              messages={data.messages}
              emptyText="This transcript has no messages."
              readonly
              highlightLast={false}
            />
          )}
        </div>
      </div>
    </div>
  );
}
