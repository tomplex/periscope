// Structured Claude-turn transcript for the split-view detail pane. Polls
// /api/pane/turns for the selected pane and renders it like a richer version of
// Claude Code's own terminal output: markdown-rendered prose, tool calls as
// `⏺ Name(arg)` rows with collapsible `⎿` output, Edit diffs. No
// xterm/emulation — JSONL is already structured. See the segmented-transcript
// design spec.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { openFileTab, paneTranscript } from "../store.js";
import { apiCall, targetQuery } from "../util.js";
import { renderMarkdown } from "./markdown.jsx";
import { addTurns, firstShown, openedLast } from "./transcriptPolicy.js";

const TURNS_POLL_MS = 2000;
let recentPids = [];

// Polls the transcript of the selected Claude pane into `paneTranscript`, which
// the transcript view and the Inspector's Files section read. The first reply is
// whole, and each later one brings only what is new.
export function useTranscriptPoll(target, pid) {
  useEffect(() => {
    if (!target) return;
    recentPids = openedLast(recentPids, pid);
    let alive = true;
    let timer = null;
    async function tick() {
      try {
        const held = paneTranscript.value[pid];
        const since = held?.sessionId ? `&held_session=${held.sessionId}&read_to=${held.readTo}` : "";
        const res = await fetch(`/api/pane/turns?${targetQuery(target)}${since}`);
        if (!res.ok) throw new Error(`turns: ${res.status}`);
        const next = addTurns(held, await res.json());
        if (!alive) return;
        if (next !== held) {
          const all = { ...paneTranscript.value, [pid]: next };
          paneTranscript.value = Object.fromEntries(recentPids.filter((p) => all[p]).map((p) => [p, all[p]]));
        }
      } catch (_) {
        /* transient; the next tick retries */
      }
      if (alive) timer = setTimeout(tick, TURNS_POLL_MS);
    }
    tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [target, pid]);
}

// A short human-readable arg for a tool call, by tool name — the bit Claude's
// terminal shows in parens. Falls back to a compact JSON of the input.
function toolArg(t) {
  const inp = t.input || {};
  switch (t.name) {
    case "Bash": return inp.command || "";
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit": return inp.file_path || inp.notebook_path || "";
    case "Grep": return inp.pattern || "";
    case "Glob": return inp.pattern || "";
    case "Task":
    case "Agent": return inp.description || "";   // subagent_type rendered as a chip
    case "TaskCreate": return inp.subject || "";
    case "TaskUpdate": return inp.taskId ? `#${inp.taskId}` : "";
    case "WebFetch": return inp.url || "";
    case "WebSearch": return inp.query || "";
    case "Skill": return inp.skill || inp.command || "";
    case "AskUserQuestion": {
      const qs = inp.questions || [];
      if (qs.length === 1) return qs[0].question || qs[0].header || "";
      return qs.length ? `${qs.length} questions` : "";
    }
    default: {
      const s = JSON.stringify(inp);
      if (s === "{}" || s === "null") return "";
      return s.length > 120 ? `${s.slice(0, 120)}…` : s;
    }
  }
}

function EditDiff({ input }) {
  const oldL = String(input.old_string || "").split("\n");
  const newL = String(input.new_string || "").split("\n");
  return (
    <div class="tc-diff">
      {oldL.map((l, i) => <div class="tc-diff-del" key={`d${i}`}>{l || " "}</div>)}
      {newL.map((l, i) => <div class="tc-diff-add" key={`a${i}`}>{l || " "}</div>)}
    </div>
  );
}

// The full input worth showing verbatim on expand (preserving newlines/&&),
// distinct from the one-line header preview. Mostly the Bash command; for a
// Write it's the file content. Other tools' inputs are fully shown in the header.
function fullInput(t) {
  const inp = t.input || {};
  switch (t.name) {
    case "Bash": return inp.command || "";
    case "Write": return inp.content || "";
    default: return "";
  }
}

// AskUserQuestion's input is structured (questions → options), not a flat
// string — render each question with its header chip, prompt, and the offered
// options. The chosen answer arrives in the tool_result string (rendered as the
// normal tc-out below this block).
function AskQuestions({ input }) {
  const qs = input.questions || [];
  return (
    <div class="tc-ask">
      {qs.map((q, i) => (
        <div class="tc-ask-q" key={i}>
          <div class="tc-ask-qhead">
            {q.header && <span class="tc-ask-chip">{q.header}</span>}
            {q.multiSelect && <span class="tc-ask-multi">multi-select</span>}
          </div>
          <div class="tc-ask-question">{q.question}</div>
          <div class="tc-ask-options">
            {(q.options || []).map((o, j) => (
              <div class="tc-ask-opt" key={j}>
                <span class="tc-ask-opt-label">{o.label}</span>
                {o.description && <span class="tc-ask-opt-desc">{o.description}</span>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ToolCall({ t, readonly = false }) {
  const [open, setOpen] = useState(false);
  const running = !readonly && t.result == null;
  const isEdit = t.name === "Edit";
  const isAsk = t.name === "AskUserQuestion";
  const isAgent = t.name === "Agent" || t.name === "Task";
  const detail = fullInput(t);
  const hasResult = !running && t.result != null && t.result !== "";
  // Expandable if there's a full command/content, an Edit diff, questions, or output.
  const expandable = isEdit || isAsk || !!detail || hasResult;
  const arg = toolArg(t);
  const subtype = isAgent ? (t.input?.subagent_type || "") : "";
  return (
    <div class={`tc${isAgent ? " tc-agent" : ""}`}>
      <button
        type="button"
        class={`tc-head${expandable ? " expandable" : ""}`}
        onClick={expandable ? () => setOpen(!open) : undefined}
      >
        <span class="tc-dot">{isAgent ? "⚇" : "⏺"}</span>
        <span class="tc-name">{t.name}</span>
        {subtype && <span class="tc-agent-type">{subtype}</span>}
        {arg && (() => {
          const isFileTool =
            !readonly && (
              t.name === "Read" || t.name === "Edit" || t.name === "Write" ||
              t.name === "MultiEdit" || t.name === "NotebookEdit"
            );
          if (!isFileTool) {
            return <span class="tc-arg">{arg}</span>;
          }
          return (
            <span
              class="tc-arg tc-arg-clickable"
              title="Cmd+click to preview"
              onClick={(e) => {
                // Match the terminal Cmd+click contract — plain click on
                // the chip toggles the parent ToolCall (the user often
                // wants to expand the row), Cmd/Ctrl+click opens preview.
                if (!e.metaKey && !e.ctrlKey) return;
                e.stopPropagation();
                openFileTab({ path: arg, line: null });
              }}
            >{arg}</span>
          );
        })()}
        {running && <span class="tc-running">running…</span>}
        {expandable && <span class="tc-caret">{open ? "▾" : "▸"}</span>}
      </button>
      {open && (
        <div class="tc-detail">
          {isEdit
            ? <EditDiff input={t.input || {}} />
            : isAsk
            ? <AskQuestions input={t.input || {}} />
            : detail && <pre class="tc-cmd">{detail}</pre>}
          {hasResult && <pre class="tc-out">{t.result}</pre>}
        </div>
      )}
    </div>
  );
}

function Turn({ m, current, readonly = false }) {
  if (m.role === "user") {
    return (
      <div class={`turn turn-user${current ? " turn-current" : ""}`}>
        <span class="turn-user-mark">›</span>
        <div class="turn-user-body">{renderMarkdown(m.text)}</div>
      </div>
    );
  }
  const tools = m.tool_uses || [];
  return (
    <div class={`turn turn-assistant${current ? " turn-current" : ""}`}>
      {m.text && <div class="turn-prose">{renderMarkdown(m.text)}</div>}
      {tools.length > 0 && (
        <div class="turn-tools">
          {tools.map((t, i) => <ToolCall key={t.id || i} t={t} readonly={readonly} />)}
        </div>
      )}
    </div>
  );
}

// Reusable structured turn list — shared between live Claude panes
// (TranscriptView) and past/archived sessions (ArchivedSessionDetail).
export function TranscriptMessages({
  messages,
  emptyText = "No transcript yet.",
  readonly = false,
  highlightLast = true,
}) {
  const list = messages || [];
  if (list.length === 0) {
    return <div class="transcript-empty">{emptyText}</div>;
  }
  let lastUuid = "";
  if (highlightLast) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role !== "system") { lastUuid = list[i].uuid; break; }
    }
  }
  return list.map((m, i) =>
    m.role === "system" && m.kind === "compact"
      ? <div key={m.uuid || `c-${i}`} class="transcript-compact"><span>context compacted</span></div>
      : <Turn key={m.uuid || `m-${i}`} m={m} current={highlightLast && m.uuid === lastUuid} readonly={readonly} />
  );
}

// Bottom composer — the only way to type to Claude in transcript mode (the live
// terminal is hidden). Sends multi-line text via /api/send's paste-buffer path
// then Enter; the new turn shows up on the next poll. Enter submits,
// Shift+Enter inserts a newline (chat convention, matches Claude's own input).
function Composer({ target, composerRef }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const inputRef = useRef(null);

  async function send() {
    const body = text;
    if (!body.trim() || sending) return;
    setSending(true);
    // Paste first, THEN submit as a separate Enter after a beat — a long paste
    // can still be rendering when a same-call Enter lands, leaving the message
    // staged-but-unsent in Claude's input. The delay lets the paste settle.
    const pasted = await apiCall("send", `/api/send?${targetQuery(target)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paste: body }),
    });
    if (pasted) {
      await new Promise((r) => setTimeout(r, 250));
      await apiCall("send", `/api/send?${targetQuery(target)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: ["Enter"] }),
      });
      setText("");
      if (inputRef.current) inputRef.current.style.height = "";  // back to CSS min-height
    }
    setSending(false);
  }

  function onKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function onInput(e) {
    const el = e.currentTarget;
    setText(el.value);
    // Collapse to 0 before measuring so the box tracks content both ways
    // (grows and shrinks); cap matches CSS max-height.
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  // Paste a screenshot: upload it (deliver=false so it lands in THIS message,
  // not the live pane) and splice the resulting @path into the box. Claude
  // resolves @-paths on submit, same as the terminal's paste path.
  async function onPaste(e) {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const blob = item.getAsFile();
      if (!blob) continue;
      e.preventDefault();
      const res = await fetch(`/api/paste-image?${targetQuery(target)}&deliver=false`, {
        method: "POST",
        headers: { "Content-Type": blob.type || "image/png" },
        body: blob,
      });
      const d = await res.json().catch(() => ({}));
      if (d.ok) setText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${d.path} `);
      return;
    }
  }

  return (
    <div class="transcript-composer" ref={composerRef}>
      <textarea
        ref={inputRef}
        class="transcript-composer-input"
        aria-label="Message Claude"
        placeholder="Message Claude…  (Enter to send · Shift+Enter for newline · paste screenshots)"
        value={text}
        rows={1}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
    </div>
  );
}

export function TranscriptView({ target, pid, state, waitingFor, spinner }) {
  const transcript = paneTranscript.value[pid];
  const messages = transcript?.messages || [];
  const scrollRef = useRef(null);
  const composerRef = useRef(null);
  // Follow the conversation: open at the bottom and stay pinned as new turns
  // arrive — UNLESS the user has scrolled up to read, then leave them be.
  const stick = useRef(true);
  const lastKey = useRef("");
  const shownSession = useRef(null);
  if (shownSession.current !== transcript?.sessionId) {
    shownSession.current = transcript?.sessionId;
    stick.current = true;
  }
  const first = useRef(0);
  first.current = firstShown(first.current, messages.length, stick.current);

  // The earlier messages go in above what you read, which keeps its place.
  const fromEnd = useRef(null);
  const [, redraw] = useState(0);
  function showEarlier() {
    const el = scrollRef.current;
    fromEnd.current = el.scrollHeight - el.scrollTop;
    stick.current = false;
    first.current = 0;
    redraw((n) => n + 1);
    el.focus({ preventScroll: true }); // the button goes away
  }
  useLayoutEffect(() => {
    if (fromEnd.current == null) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight - fromEnd.current;
    fromEnd.current = null;
  });

  const pin = () => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };

  // Pin ONLY when a message or a tool call came: re-pinning on every change is
  // what yanked the view to the bottom while you were typing.
  useEffect(() => {
    const last = messages[messages.length - 1];
    const key = `${messages.length}:${last ? last.uuid : ""}:${last ? (last.tool_uses || []).length : 0}`;
    if (key !== lastKey.current) {
      lastKey.current = key;
      pin();
    }
  }, [messages]);

  // The composer overlays the bottom of the (full-height) transcript. Keep the
  // transcript's bottom padding equal to the composer's height so the last
  // message always clears the box, and re-pin if we're stuck — so growing the
  // composer just reflows padding instead of resizing the scroll viewport (no
  // bounce). rAF: measure after layout settles.
  useEffect(() => {
    const box = composerRef.current;
    const scroll = scrollRef.current;
    if (!box || !scroll) return;
    const sync = () => {
      scroll.style.paddingBottom = `${box.offsetHeight + 14}px`;
      requestAnimationFrame(pin);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // Bring the status banner into view when Claude transitions to working or
  // needs-input (no new message may arrive to trigger the content-change pin).
  useEffect(() => {
    if (state === "needs-input" || state === "working") pin();
  }, [state]);

  function onScroll(e) {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  return (
    <>
      <div class="transcript" ref={scrollRef} onScroll={onScroll} tabIndex={-1}>
        {first.current > 0 && (
          <button type="button" class="hist-btn transcript-earlier" onClick={showEarlier}>
            Show {first.current.toLocaleString("en-US")} earlier message{first.current === 1 ? "" : "s"}
          </button>
        )}
        <TranscriptMessages messages={messages.slice(first.current)} emptyText={transcript ? "No transcript yet." : "Loading…"} />
        {/* Live status banner at the transcript tail, sourced from the
            session-status file via /api/state — NOT the JSONL. It's the only
            in-transcript signal during the in-flight window: a pending turn
            (working/thinking) and a pending question (needs-input) are both
            absent from the JSONL until they resolve. */}
        {state === "needs-input" && (
          <div class="transcript-status transcript-status-waiting">
            <span class="transcript-status-dot" />
            <span class="transcript-status-text">
              Waiting for your input{waitingFor ? ` — ${waitingFor}` : ""}
            </span>
          </div>
        )}
        {state === "working" && (
          <div class="transcript-working">
            <span class="transcript-working-dot" />
            <span class="transcript-working-verb">
              {spinner ? `${spinner.toLowerCase()}…` : "working…"}
            </span>
          </div>
        )}
      </div>
      <Composer target={target} composerRef={composerRef} />
    </>
  );
}
