// In-dashboard History view (`▣ › all` and `▣ › closed`).
// The closed list is one view of history, sitting alongside full-text search
// over indexed sessions. Clicking any row opens the past session in the detail
// area's Transcript tab (reading the archive).
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../chrome/Icons.jsx";
import { baseName, closedLabel } from "../../historyList.js";
import { fmtMem } from "../chrome/resources.js";
import { closedTitle, filterClosedRows, idleCloseLine, verdictWords } from "../idleClose.js";
import { refreshClosedPanes } from "../poll.js";
import { selectArchivedSession, selectHistory } from "../split/alertFeed.js";
import { linearTicket } from "../split/linearTicket.js";
import { tildify } from "../split/railTree.js";
import { closedPanes, historyFocusNonce, historyQuery } from "../store.js";
import { plural, relTime } from "../util.js";
import { useResumeAction } from "./useResumeAction.js";

const DEBOUNCE_MS = 200;

function RefsMeta({ row }) {
  const lin = linearTicket(row);
  const proj = row.repo_label || baseName(row.project_path || row.cwd);
  return (
    <span class="hist-refs">
      {proj && proj !== row.branch && (
        <span class="hist-proj" title={row.project_path || row.cwd || ""}>{proj}</span>
      )}
      {row.branch && row.branch !== "HEAD" && (
        <span class="hist-branch">
          <span class="icon-worktree" aria-hidden="true">⎇</span> {row.branch}
        </span>
      )}
      {row.linked_pr && <span class="pane-pill pane-pill-pr">#{row.linked_pr}</span>}
      {lin && (
        <a class="rq-linear" href={lin.href} target="_blank" rel="noopener" title={lin.tip}>
          {lin.id}
        </a>
      )}
    </span>
  );
}

function ClosedPaneRow({ row }) {
  const title = closedTitle(row);
  const noTranscript = row.resume_refusal?.status === 404;
  const { busy, note, onResume } = useResumeAction(row.session_id, { label: title, disabled: noTranscript });

  return (
    <tr class="rq-row hist-closed-row">
      <td class="hist-col-name">
        <button
          type="button"
          class="rq-open"
          title="Open archived transcript"
          onClick={() => selectArchivedSession(row.session_id, "closed")}
        >
          {title}
        </button>
        {row.cwd && <div class="rq-repo">{tildify(row.cwd)}</div>}
      </td>
      <td class="hist-col-track">
        {row.track_name ? <span class="hist-track">{row.track_name}</span> : "—"}
      </td>
      <td class="hist-col-refs">
        <RefsMeta row={row} />
      </td>
      <td class="hist-col-when">
        <div>{closedLabel(row.closed_at)}</div>
        {row.idle_since ? <div class="rq-repo">idle {relTime(row.idle_since)} ago</div> : null}
      </td>
      <td class="hist-col-mem">
        {row.mem_mb != null ? fmtMem(row.mem_mb) : "—"}
      </td>
      <td class="rq-actions hist-col-actions">
        <button
          type="button"
          class="hist-btn"
          onClick={() => selectArchivedSession(row.session_id, "closed")}
        >
          Transcript
        </button>
        <button
          type="button"
          class="hist-btn is-primary"
          disabled={busy || noTranscript}
          title={noTranscript ? row.resume_refusal.detail : `Resume ${title} in tmux`}
          onClick={onResume}
        >
          {busy ? "Resuming…" : noTranscript ? "No transcript" : "Resume"}
        </button>
        <div class="hist-row-note" role="alert">{note}</div>
      </td>
    </tr>
  );
}

export function TonightPreview({ rows }) {
  if (!Array.isArray(rows) || !rows.length) return null;
  return (
    <section class="hist-preview" aria-label="Tonight at 04:00 preview">
      <div class="hist-preview-head">
        <span class="hist-section-label">Tonight at 04:00</span>
        <span class="wt-sub">{idleCloseLine(rows)}</span>
      </div>
      <ul class="hist-preview-list">
        {rows.map((r, i) => (
          <li key={`${r.name}-${i}`} class="hist-preview-row">
            <span class="hist-preview-name">{r.name}</span>
            <span class="hist-preview-meta">
              {Math.round(r.weekday_hours)}h idle
              {r.mem_mb != null ? ` · ${fmtMem(r.mem_mb)}` : ""}
            </span>
            <span class={`hist-verdict${r.verdict === "closes" ? " is-closes" : ""}`}>
              {verdictWords(r.verdict)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HistorySessionRow({ row }) {
  const summary = row.summary || row.first_user_msg || "(no summary)";
  const title = row.pane_name || summary;
  const noTranscript = row.resume_refusal?.status === 404;
  const { busy, note, onResume } = useResumeAction(row.session_id, { label: title, disabled: noTranscript });

  return (
    <li class="hist-session-row">
      <div class="hist-session-main">
        <div class="hist-session-top">
          <button
            type="button"
            class="hist-session-title"
            onClick={() => selectArchivedSession(row.session_id, "all")}
          >
            {title}
          </button>
          <span class="hist-session-age">{row.ended_at ? `${relTime(row.ended_at)} ago` : ""}</span>
        </div>
        {row.pane_name && <div class="hist-session-summary">{summary}</div>}
        <div class="hist-session-meta">
          <RefsMeta row={row} />
          {row.closed_at && <span class="hist-mark is-closed">{closedLabel(row.closed_at)}</span>}
          {noTranscript && <span class="hist-mark">no transcript</span>}
          {row.was_interrupted && <span class="hist-mark">interrupted</span>}
          {row.unsummarized && <span class="hist-mark">unsummarized</span>}
        </div>
        <div class="hist-row-note" role="alert">{note}</div>
      </div>
      <div class="hist-session-actions">
        <button
          type="button"
          class="hist-btn"
          onClick={() => selectArchivedSession(row.session_id, "all")}
        >
          Transcript
        </button>
        {!noTranscript && (
          <button
            type="button"
            class="hist-btn is-primary"
            disabled={busy}
            onClick={onResume}
          >
            {busy ? "Resuming…" : "Resume"}
          </button>
        )}
      </div>
    </li>
  );
}

export function HistoryView({ tab = "all", initialResults = null }) {
  const query = historyQuery.value;
  const focusNonce = historyFocusNonce.value;
  const [previewRows, setPreviewRows] = useState(null);
  const [results, setResults] = useState(initialResults);
  const [loading, setLoading] = useState(initialResults === null);
  const [searchError, setSearchError] = useState("");
  const [includeUnsummarized, setIncludeUnsummarized] = useState(false);
  const searchToken = useRef(0);
  const searchInputRef = useRef(null);

  // Focus the search box when opened via ⌘/ (on mount and on repeated ⌘/ presses)
  // so typing immediately goes into the box instead of triggering single-key shortcuts.
  useEffect(() => {
    if (!focusNonce) return;
    const id = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [focusNonce]);

  // Refresh closed panes + tonight's preview when viewing `▣ › closed`.
  useEffect(() => {
    refreshClosedPanes();
    if (tab !== "closed") return;
    let alive = true;
    fetch("/api/idle-close/preview")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => { if (alive && Array.isArray(rows)) setPreviewRows(rows); })
      .catch(() => {});
    return () => { alive = false; };
  }, [tab]);

  // Search indexed history when viewing `▣ › all`.
  useEffect(() => {
    if (tab !== "all") return;
    let alive = true;
    const token = ++searchToken.current;
    const run = async () => {
      setLoading(true);
      setSearchError("");
      const params = new URLSearchParams({ q: query, limit: "50" });
      if (includeUnsummarized) params.set("include_unsummarized", "true");
      try {
        const res = await fetch(`/api/history/search?${params}`);
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.detail || `HTTP ${res.status}`);
        }
        const data = await res.json();
        if (!alive || token !== searchToken.current) return;
        setResults(data.results || []);
      } catch (err) {
        if (!alive || token !== searchToken.current) return;
        setResults([]);
        setSearchError(err.message || "search failed");
      } finally {
        if (alive && token === searchToken.current) setLoading(false);
      }
    };
    const timer = setTimeout(run, query.trim() ? DEBOUNCE_MS : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [tab, query, includeUnsummarized]);

  const closedList = closedPanes.value;
  const closedCount = Array.isArray(closedList) ? closedList.length : 0;
  const filteredClosed = filterClosedRows(closedList || [], query);
  const searchHint = tab === "closed"
    ? "filter closed panes, tracks, branches, tickets"
    : "search past sessions, prompts, files";
  const trimmedQuery = query.trim();

  const statusText = tab === "closed"
    ? (closedList === null
      ? ""
      : closedList.length === 0
      ? ""
      : trimmedQuery
      ? `${filteredClosed.length} of ${plural(closedList.length, "closed pane")}`
      : plural(closedList.length, "closed pane"))
    : (searchError || (loading && !results) || !results?.length
      ? ""
      : `${plural(results.length, "session")}${trimmedQuery ? ` matching "${trimmedQuery}"` : " · newest first"}`);

  return (
    <div class="history-view">
      <header class="wt-head hist-head">
        <div class="hist-crumb">
          <span class="hist-glyph" aria-hidden="true"><Icon name="history" size={16} /></span>
          <h2>History</h2>
          <span class="hist-sep" aria-hidden="true">›</span>
          <div class="hist-tabs" role="tablist" aria-label="History views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "all"}
              class={`hist-tab${tab === "all" ? " is-active" : ""}`}
              onClick={() => selectHistory("all")}
            >
              all
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "closed"}
              class={`hist-tab${tab === "closed" ? " is-active" : ""}`}
              onClick={() => selectHistory("closed")}
            >
              closed{closedCount > 0 ? <span class="hist-tab-count">{closedCount}</span> : null}
            </button>
          </div>
        </div>
        <input
          ref={searchInputRef}
          type="search"
          class="rq-search hist-search"
          placeholder={searchHint}
          aria-label={searchHint}
          spellcheck={false}
          autocomplete="off"
          value={query}
          onInput={(e) => { historyQuery.value = e.currentTarget.value; }}
        />
        {tab === "all" && (
          <label class="hist-check">
            <input
              type="checkbox"
              checked={includeUnsummarized}
              onChange={(e) => setIncludeUnsummarized(e.currentTarget.checked)}
            />
            unsummarized
          </label>
        )}
        <a class="hist-ext-link" href="/history" title="Open standalone /history search page">
          /history ↗
        </a>
      </header>

      <div class="hist-body">
        <p class="hist-count" aria-live="polite">{statusText}</p>
        {tab === "closed" ? (
          <>
            {closedList === null ? (
              <div class="wt-empty">loading…</div>
            ) : closedList.length === 0 ? (
              <div class="hist-empty-block">
                <div class="wt-empty">No closed panes</div>
                <p class="hist-empty-sub">
                  Idle Claude panes closed at 04:00 appear here until resumed or their transcript expires.
                </p>
              </div>
            ) : filteredClosed.length === 0 ? (
              <div class="wt-empty">No closed panes match &quot;{trimmedQuery}&quot;</div>
            ) : (
              <div class="hist-table-wrap">
                <table class="rq-table hist-table">
                  <thead>
                    <tr>
                      <th>pane</th>
                      <th>track</th>
                      <th>branch / refs</th>
                      <th>closed</th>
                      <th>RAM</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredClosed.map((r) => <ClosedPaneRow key={r.session_id} row={r} />)}
                  </tbody>
                </table>
              </div>
            )}
            <TonightPreview rows={previewRows} />
          </>
        ) : searchError ? (
          <div class="wt-empty" role="alert">Search failed: {searchError}</div>
        ) : loading && !results ? (
          <div class="wt-empty">loading…</div>
        ) : !results?.length ? (
          <div class="wt-empty">
            {trimmedQuery ? `No sessions match "${trimmedQuery}"` : "No past sessions indexed yet"}
          </div>
        ) : (
          <ul class="hist-session-list">
            {results.map((r) => <HistorySessionRow key={r.session_id} row={r} />)}
          </ul>
        )}
      </div>
    </div>
  );
}
