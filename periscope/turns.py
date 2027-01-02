"""Pane -> Claude transcript resolver. Maps a tmux pane to the SPECIFIC Claude
session running in it, then parses that session's JSONL into turn messages.

cwd alone can't identify the session: many panes share one cwd (several Claude
sessions in the same repo), so newest-mtime-in-cwd returns the same transcript
for all of them. Resolution is live-first (session_status reads the running
claude's own ~/.claude/sessions/<pid>.json — see session_id_for_pane for why),
then the pane_sessions row published by pane_session_hook.py into periscope.db —
the hook reads session_id from Claude's hook payload (current + authoritative,
unlike inherited env which cross-contaminates from tool/subagent subprocesses).
Falls back to newest-mtime-in-cwd when neither knows the pane's session (hook
not yet installed, or the pane predates the first SessionStart firing).

Imports only periscope.* / history.* — never `from server import`."""

import json
import re
import threading
import time
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import NamedTuple, TypeVar

from history.jsonl import parse_rows
from history.search import messages_from_events

import periscope.activity as activity
import periscope.session_status as session_status
from periscope.tmux import tmux


def session_id_for_pane(pane_id: str) -> str | None:
    """The pane's Claude session id, or None when nothing knows it.

    The LIVE session file (~/.claude/sessions/<pid>.json, read via
    session_status) wins over the recorded pane_sessions row, because the row
    goes stale by design: Claude mints a NEW session id when a conversation is
    resumed or compacted, carrying the history into a fresh transcript, and the
    hook that records it does not always fire for the successor. A pane left
    pointing at its superseded id cost a real conversation — `move-account`
    resumed the pre-rotation transcript and landed ~18h back, 35 user turns
    behind the live one (2026-07-30/31). Don't "simplify" this back to a single
    DB read: the running process is the only source that can't lag a rotation.

    The row remains the fallback for panes with no live claude (exited, no
    session file, pid not a live claude) — that is the only reason it is still
    consulted."""
    return session_status.live_session_id_for_pane(pane_id) or activity.get_pane_session(pane_id)


def jsonl_for_session(session_id: str):
    """The <session_id>.jsonl anywhere under ~/.claude/projects, or None. Search
    by glob, NOT by encoding the pane's current cwd: Claude keys the JSONL dir on
    the cwd the session STARTED in, so a pane that has since `cd`'d (e.g. into a
    worktree) has its transcript under a different encoded dir. session ids are
    globally unique, so a glob finds the one true file regardless."""
    matches = list(activity._PROJECTS_DIR.glob(f"*/{session_id}.jsonl"))
    return matches[0] if matches else None


def jsonl_by_session() -> dict:
    """Every session id's transcript, as jsonl_for_session finds it, from one
    pass over the project folders: cheaper than one glob for each of many ids."""
    return {p.stem: p for p in activity._PROJECTS_DIR.glob("*/*.jsonl")}


# A transcript written this recently probably has a live appender: a second
# `--resume` would put two processes on one JSONL and interleave their turns.
_LIVE_MTIME_S = 60

# Active resume operations, keyed by session_id. Each entry tracks where a
# `claude --resume <id>` is currently running (or pending spawn) so concurrent
# resume requests cannot interleave appends into the same JSONL. Guarded by
# `_resuming_lock` so check-and-reserve is atomic across worker threads and
# `/api/state` GC.
_resuming: dict[str, dict] = {}
_resuming_lock = threading.Lock()
# Forget a resume 30 min after it starts, even if its window still runs:
# session_status sees its Claude by then.
RESUME_EXPIRY_S = 30 * 60


def _already_resumed(entry: dict) -> tuple[int, str]:
    # static/resume.js matches the "already " prefix to link the dashboard:
    # change both or neither.
    return 409, f"already resumed in {entry['target']}"


def reserve_resume(session_id: str, session: str) -> tuple[dict | None, tuple[int, str] | None]:
    """Atomically reserve `session_id` before spawning into `session`.
    Returns `(reservation, None)` on success or `(None, refusal)` when another
    resume already holds the session."""
    reservation = {"target": session, "started_at": time.time(), "pending": True}
    with _resuming_lock:
        if (entry := _resuming.get(session_id)) is not None:
            return None, _already_resumed(entry)
        _resuming[session_id] = reservation
    return reservation, None


def finalize_resume(session_id: str, reservation: dict, target: str) -> None:
    """Promote `reservation` to the concrete tmux `target` once spawned.
    Still records `target` if GC evicted `reservation` mid-spawn (`None`),
    but never overwrites a newer caller's entry."""
    with _resuming_lock:
        current = _resuming.get(session_id)
        if current is reservation or current is None:
            _resuming[session_id] = {"target": target, "started_at": time.time()}


def release_resume(session_id: str, reservation: dict) -> None:
    """Drop `reservation` on spawn failure, identity-checked so a failed or
    evicted caller never removes a newer entry."""
    with _resuming_lock:
        if _resuming.get(session_id) is reservation:
            del _resuming[session_id]


def gc_resuming(live_targets: set[str], poll_started_at: float) -> None:
    """Garbage-collect stale resumes: targets no longer in tmux's list-windows
    output, or older than RESUME_EXPIRY_S. A pre-spawn reservation (`pending`)
    has no live window yet, and a resume finalized after `poll_started_at` is
    absent from `live_targets` only because the snapshot predates it — spare
    both from the target-missing check while still expiring anything past
    RESUME_EXPIRY_S."""
    now = time.time()
    with _resuming_lock:
        for sid in list(_resuming):
            entry = _resuming[sid]
            expired = now - entry["started_at"] > RESUME_EXPIRY_S
            in_flight = bool(entry.get("pending")) or entry["started_at"] > poll_started_at
            if expired or (not in_flight and entry["target"] not in live_targets):
                del _resuming[sid]


def resume_refusal(
    session_id: str, transcript: Path | None, *, force: bool = False, moving: bool = False
) -> tuple[int, str] | None:
    """The status and detail periscope refuses to resume `session_id` with, or
    None when it can. `transcript` is Claude's own (`jsonl_for_session`), never
    history's archive copy: `--resume` reads Claude's file, which Claude deletes
    after `cleanupPeriodDays` while the archive keeps its copy. `force` skips
    only the recent-write check, and `moving` only the running one
    (resume.resume_claude says why)."""
    try:
        age = time.time() - transcript.stat().st_mtime if transcript else None
    except OSError:  # Claude's cleanup deleted it after the glob
        age = None
    if age is None:
        return 404, f"Claude has no transcript for session {session_id}"
    # static/resume.js matches the "already " prefix, here and in
    # `_already_resumed`, to link the dashboard: change both or neither.
    if not moving and (proc := session_status.claude_proc_for(session_id)):
        target = session_status.claude_target(proc["pid"])
        return 409, f"already running in {target}" if target else "already running outside tmux"
    # Rail.movePaneAccount matches the "session looks live" prefix to offer
    # "move anyway": change both or neither.
    if not force and age < _LIVE_MTIME_S:
        return 409, f"session looks live (written {int(age)}s ago); wait a minute or pick another"
    # Two windows on one session interleave just the same, so `force` never skips
    # this. It covers both the pre-spawn reservation and the seconds before a
    # resumed Claude writes its session file.
    with _resuming_lock:
        entry = _resuming.get(session_id)
    if entry is not None:
        return _already_resumed(entry)
    return None


def jsonl_for_session_prefix(prefix: str):
    """Like jsonl_for_session but matches by id PREFIX. bg commander job ids are
    claude's SHORT session id (the 8-hex `backgrounded · <id>` stdout token),
    while the JSONL is named with the full uuid — the short id is its prefix."""
    matches = list(activity._PROJECTS_DIR.glob(f"*/{prefix}*.jsonl"))
    return matches[0] if matches else None


# ── last_reply: what Claude last said, for a done banner (THI-416) ───────
# The screen can't say it: the footer's statusline, the turn's `✻ Brewed for
# 42s` line and tool results all passed for the reply. The transcript holds it
# as the newest assistant text, a few KB from the end under Claude's
# bookkeeping rows (turn_duration, artifact-autoreact-ledger, mode, …).
_TAIL_CHUNK = 64 * 1024
# Bounds the read for a turn that ended in a long run of tool calls.
_TAIL_REACH = 1024 * 1024
# The banner shows the first sentence, clipped at 140; this rides every poll.
_REPLY_CHARS = 400
# sid -> (path, size, mtime_ns, reply). A transcript never moves, so the glob
# runs once per session; a done pane's file sits still between polls, so the
# read runs once per turn. Cleared past _REPLY_SESSIONS (one row per session
# the server has seen finish).
_reply_cache: dict[str, tuple[Path, int, int, str | None]] = {}
_question_cache: dict[str, tuple[Path, int, int, str | None]] = {}
_reply_lock = threading.Lock()
_REPLY_SESSIONS = 256

_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,}).*?^\s*\1[^\n]*$", re.MULTILINE | re.DOTALL)
_HEADING_RE = re.compile(r"^\s*#{1,6}\s.*$", re.MULTILINE)
_LINE_MARK_RE = re.compile(r"^\s*(?:>\s?|[-*+]\s+|\d+[.)]\s+)", re.MULTILINE)
_LINK_RE = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
# `**` and backticks only: `__`/`_`/`*` also sit inside identifiers.
_EMPHASIS_RE = re.compile(r"\*\*|`+")


def _message_text(msg) -> str:
    """An event's text, "" for a tool call or result, thinking, or no message."""
    if not isinstance(msg, dict):
        return ""
    content = msg.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "\n".join(b["text"] for b in content if isinstance(b, dict) and b.get("type") == "text" and b.get("text"))


def _plain(md: str) -> str:
    """A reply's markdown as one line of prose: a banner shows it raw, where a
    link's URL would eat the 140 characters. Headings and code blocks go; they
    are never the sentence."""
    text = _FENCE_RE.sub("", md)
    text = _HEADING_RE.sub("", text)
    text = _LINE_MARK_RE.sub("", text)
    text = _LINK_RE.sub(r"\1", text)
    text = _EMPHASIS_RE.sub("", text)
    return " ".join(text.split())[:_REPLY_CHARS]


def _events_from_end(path) -> Iterator[dict]:
    """The events in transcript `path`, newest first, from its last _TAIL_REACH
    bytes. A row that is torn or not an object is skipped. Raises OSError."""
    with open(path, "rb") as f:
        end = f.seek(0, 2)
        floor = max(0, end - _TAIL_REACH)
        head = b""  # the end of a row that starts in an earlier chunk
        while end > floor:
            start = max(floor, end - _TAIL_CHUNK)
            f.seek(start)
            rows = (f.read(end - start) + head).split(b"\n")
            end = start
            head = rows.pop(0) if start else b""
            for row in reversed(rows):
                try:
                    ev = json.loads(row)
                except ValueError:
                    continue
                if isinstance(ev, dict):
                    yield ev


def _is_turn_event(ev: dict) -> bool:
    """A prompt, a reply or a tool call, not a channel push (meta) or a
    subagent's words (sidechain)."""
    return ev.get("type") in ("user", "assistant") and not ev.get("isMeta") and not ev.get("isSidechain")


def _row_time(ev: dict) -> float | None:
    try:
        return datetime.fromisoformat(ev["timestamp"]).timestamp()
    except (KeyError, TypeError, ValueError):
        return None


def last_reply(path) -> str | None:
    """The newest assistant text in transcript `path`, as plain prose; None when
    a prompt came after it (the new turn has said nothing yet), none sits in the
    last _TAIL_REACH bytes, or the file can't be read."""
    try:
        for ev in filter(_is_turn_event, _events_from_end(path)):
            text = _message_text(ev.get("message"))
            if text.strip():
                return (_plain(text) or None) if ev["type"] == "assistant" else None
    except OSError:
        pass
    return None


def last_turn_at(path) -> float | None:
    """When the newest prompt, reply or tool call in transcript `path` was
    written; None when none sits in its last _TAIL_REACH bytes. The file's mtime
    does not say: an idle Claude keeps writing bookkeeping rows."""
    try:
        for ev in filter(_is_turn_event, _events_from_end(path)):
            at = _row_time(ev)
            if at is not None:
                return at
    except OSError:
        pass
    return None


T = TypeVar("T")


def _cached_session_read(
    cache: dict[str, tuple[Path, int, int, T]],
    session_id: str | None,
    reader: Callable[[Path], T],
) -> T | None:
    if not session_id:
        return None
    with _reply_lock:
        hit = cache.get(session_id)
    path = hit[0] if hit else jsonl_for_session(session_id)
    if path is None:
        return None
    try:
        st = path.stat()
    except OSError:
        with _reply_lock:
            cache.pop(session_id, None)
        return None
    if hit and hit[1:3] == (st.st_size, st.st_mtime_ns):
        return hit[3]
    value = reader(path)
    with _reply_lock:
        if len(cache) >= _REPLY_SESSIONS:
            cache.clear()
        cache[session_id] = (path, st.st_size, st.st_mtime_ns, value)
    return value


def last_reply_for_session(session_id: str | None) -> str | None:
    """last_reply of the session's transcript, re-read only when it changes."""
    return _cached_session_read(_reply_cache, session_id, last_reply)


def _ask_question_from_blocks(msg) -> tuple[str | None, bool]:
    """Extract an AskUserQuestion tool_use's question from a message's content
    blocks. Returns (question, saw_tool_use): a non-AskUserQuestion tool_use
    returns (None, True) so the caller stops and never falls back to an earlier
    assistant text block from before a Bash/Edit permission prompt."""
    if not isinstance(msg, dict):
        return None, False
    content = msg.get("content")
    if not isinstance(content, list):
        return None, False
    saw_tool = False
    for block in content:
        if not isinstance(block, dict) or block.get("type") != "tool_use":
            continue
        saw_tool = True
        if block.get("name") != "AskUserQuestion":
            continue
        inp = block.get("input")
        qs = inp.get("questions") if isinstance(inp, dict) else None
        if not isinstance(qs, list):
            continue
        for q in qs:
            if isinstance(q, dict) and isinstance(q.get("question"), str):
                text = " ".join(q["question"].split())[:_REPLY_CHARS]
                if text:
                    return text, True
    return None, saw_tool


def _question_from_text(md: str) -> str | None:
    """The verbatim question from an assistant text reply that ends with `?`.
    Strips fenced code blocks before splitting paragraphs so blank lines inside
    fences never fabricate or hide trailing question paragraphs. For long
    multi-paragraph replies, returns the final question paragraph so cards
    don't truncate before reaching the question."""
    body = _FENCE_RE.sub("", md)
    whole = _plain(body)
    if not whole:
        return None
    if len(whole) <= 140 and whole.endswith("?"):
        return whole
    paras = [p for p in re.split(r"\n\s*\n", body.strip()) if p.strip()]
    for p in reversed(paras):
        cleaned = _plain(p)
        if cleaned:
            return cleaned if cleaned.endswith("?") else None
    return None


def pending_question(path) -> str | None:
    """The verbatim question a waiting Claude pane is asking, from its
    transcript: a pending AskUserQuestion tool_use's question, or the newest
    assistant prose ending with `?` when no tool call or user turn followed it.
    None once a user turn/tool_result or a non-AskUserQuestion tool call
    follows."""
    try:
        for ev in filter(_is_turn_event, _events_from_end(path)):
            if ev["type"] == "user":
                return None
            msg = ev.get("message")
            q, saw_tool = _ask_question_from_blocks(msg)
            if q:
                return q
            if saw_tool:
                return None
            text = _message_text(msg)
            if text.strip():
                return _question_from_text(text)
    except OSError:
        pass
    return None


def pending_question_for_session(session_id: str | None) -> str | None:
    """pending_question of the session's transcript, re-read only when it changes."""
    return _cached_session_read(_question_cache, session_id, pending_question)


# ── session_work: what the open session does, for the critter ──
# Names, ids and times only: a command, a path or a text never leaves here.
_work_cache: dict[str, tuple[Path, int, int, "_Work"]] = {}
# A crashed subagent never gets `finished` (2 of 1050), and some are silent for
# more than ten minutes (50 of 1050).
_SUBAGENT_SILENCE_S = 60 * 60

# What Claude Code writes when something in the background ends or, without a
# status, has news. Its id and status come before anything that a person wrote.
_NOTE_RE = re.compile(
    r"<task-id>([\w-]+)</task-id>(?:\s*<(?!status\b|summary\b)([\w-]+)>[^<]*</\2>)*\s*(?:<status>(\w+)</status>|<summary>)"
)
_LETTER_RE = re.compile(r"[^<]*<cross-session-message\b")
_LOCAL_COMMAND_RE = re.compile(r"<(?:command-name|local-command|bash-)")
_COMMAND_FAILED_RE = re.compile(r"Exit code \d+(?!\d|\s*\[Request interrupted)")
_ASKED_BY = {"task-notification": "note", "peer": "agent", "channel": "session"}


class _Work(NamedTuple):
    transcript: Path
    read_to: int  # the byte after the last whole row
    events: list[dict]
    # id -> kind and, for a monitor's time limit or a reminder, when that is over.
    background: dict[str, tuple[str, float | None]]
    resumed_at: float
    calls: dict[str, dict]  # the tool calls without a result yet
    is_responding: bool


def _asked(origin, text: str, **extra) -> Iterator[dict]:
    """Who asked, then what a note says about the background."""
    by = _ASKED_BY.get(origin.get("kind"), "person") if isinstance(origin, dict) else "person"
    if by == "agent" and _LETTER_RE.match(text):
        by = "session"
    yield {"is": "asked", "by": by, **extra}
    if by == "note":
        for task_id, _, status in _NOTE_RE.findall(text):
            how = status if status in ("completed", "failed") else "stopped"
            yield {"is": "over", "id": task_id, "how": how} if status else {"is": "news", "id": task_id}


def _tool_over(ev: dict, at: float, block: dict, call: dict, subagents: set[str]) -> Iterator[dict]:
    """A tool's end, then what it sent, left running or stopped."""
    tool_id, name, is_error = block.get("tool_use_id"), call.get("name"), block.get("is_error")
    over = {"is": "tool_over", "id": tool_id}
    if ev.get("toolDenialKind") == "user-rejected":
        over["denied"] = True
    elif is_error and _COMMAND_FAILED_RE.match(_message_text(block)):
        over["failed"] = True
    yield over

    result = ev.get("toolUseResult")
    result = result if isinstance(result, dict) else {}
    if name == "SendMessage" and result.get("success"):
        to = (call.get("input") or {}).get("to")
        yield {"is": "sent", "to": to if to in subagents else None}
    elif name == "mcp__periscope__send_to" and not is_error:
        yield {"is": "sent", "to": None}
    elif name == "TaskStop" and result.get("task_id"):
        yield {"is": "over", "id": result["task_id"], "how": "stopped"}
    elif name == "CronDelete" and not is_error:
        yield {"is": "over", "id": (call.get("input") or {}).get("id"), "how": "stopped"}
    elif name == "Monitor" and result.get("taskId"):
        ends = None if result.get("persistent") else at + (result.get("timeoutMs") or 0) / 1000
        yield {"is": "background", "id": result["taskId"], "kind": "watch", "until": ends}
    elif name == "CronCreate" and result.get("id"):
        fires = None if result.get("recurring") else (result.get("nextFireAt") or 0) / 1000
        yield {"is": "background", "id": result["id"], "kind": "loop" if fires is None else "reminder", "until": fires}
    elif result.get("backgroundTaskId"):
        yield {"is": "background", "id": result["backgroundTaskId"], "kind": "command", "until": None}


def _row_events(ev: dict, at: float, calls: dict[str, dict], subagents: set[str]) -> Iterator[dict]:
    """What the transcript row of time `at` says, oldest first. `calls` keeps the
    tool calls until their results, which name them by id only."""
    kind = ev.get("type")
    if kind == "attachment":
        attachment = ev.get("attachment") or {}
        if attachment.get("type") == "queued_command":
            yield from _asked(attachment.get("origin"), str(attachment.get("prompt")), meanwhile=True)
        elif attachment.get("hookName") == "SessionStart:resume":
            yield {"is": "resumed"}
    elif kind == "system":
        subtype = ev.get("subtype")
        if subtype == "api_error":
            yield {"is": "retry"}
        elif subtype == "turn_duration":
            yield {"is": "ended", "how": "answer"}
        elif subtype == "compact_boundary":
            yield {"is": "compacted"}
        elif subtype == "scheduled_task_fire":
            yield {"is": "asked", "by": "schedule"}
    elif kind in ("assistant", "user"):
        message = ev.get("message") or {}
        content = message.get("content")
        blocks = [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []
        text = _message_text(message)
        if kind == "assistant":
            if ev.get("isApiErrorMessage"):
                yield {"is": "error", "why": ev.get("error")}
                return
            for block in blocks:
                if block.get("type") == "tool_use":
                    calls[block["id"]] = block
                    yield {"is": "tool", "id": block["id"], "name": block["name"]}
            if text.strip():
                yield {"is": "text"}
            return
        results = [b for b in blocks if b.get("type") == "tool_result"]
        if results:
            for block in results:
                yield from _tool_over(ev, at, block, calls.pop(block.get("tool_use_id"), {}), subagents)
        elif text.startswith("[Request interrupted"):
            yield {"is": "ended", "how": "aborted"}
        elif ev.get("origin") or not (ev.get("isMeta") or ev.get("isCompactSummary") or _LOCAL_COMMAND_RE.match(text)):
            yield from _asked(ev.get("origin"), text)


def _tail_start(path: Path) -> int:
    """Where the row begins that is _TAIL_REACH bytes before the end of `path`."""
    with open(path, "rb") as f:
        end = f.seek(0, 2) - _TAIL_REACH
        while end > 0:
            start = max(0, end - _TAIL_CHUNK)
            f.seek(start)
            newline = f.read(end - start).rfind(b"\n")
            if newline >= 0:
                return start + newline + 1
            end = start
    return 0


def _work_from(transcript: Path, last: _Work | None) -> _Work:
    """The last response in `transcript` and what followed it, and what is left
    running. It goes on from `last`, so that a long response does not hide what
    started before it. Raises OSError."""
    subagents = {p.name[len("agent-") : -len(".meta.json")] for p in _subagent_metas(transcript)}
    # Claude Code can take its last rows back, and then the file is shorter than before.
    if last is None or transcript.stat().st_size < last.read_to:
        last = _Work(transcript, _tail_start(transcript), [], {}, 0.0, {}, False)
    _, read_to, _, _, resumed_at, _, is_responding = last
    # Copies: another request can go on from the same `last`.
    events, background, calls = [*last.events], {**last.background}, {**last.calls}
    with open(transcript, "rb") as f:
        f.seek(read_to)
        for row in f:
            if not row.endswith(b"\n"):
                break  # the rest of it is still to come
            read_to += len(row)
            try:
                ev = json.loads(row)
            except ValueError:
                continue
            at = _row_time(ev)
            if at is None or ev.get("isSidechain"):
                continue
            for event in _row_events(ev, at, calls, subagents):
                what = event["is"]
                if what == "resumed":
                    background.clear()
                    resumed_at = at
                    continue
                if what == "background":
                    background[event["id"]] = (event["kind"], event.pop("until"))
                elif what == "over":
                    background.pop(event["id"], None)

                if what == "asked" and not (is_responding and event.get("meanwhile")):
                    event.pop("meanwhile", None)
                    # Two notes can come before Claude answers: what the first one said is over stays.
                    is_answered = not is_responding or any(e["is"] in ("tool", "text", "error") for e in events)
                    events = [] if is_answered else [e for e in events if e["is"] == "over"]
                    is_responding = True
                elif what in ("tool", "tool_over", "text") and not is_responding:
                    # Claude answers a `!` command, which is no prompt, or the prompt is too far back.
                    events[:] = [{"at": at, "is": "asked", "by": "person"}]
                    is_responding = True
                elif what == "ended":
                    is_responding = False
                    if events and events[-1]["is"] == "error":
                        event["how"] = "error"  # an API error that Claude gave up on
                events.append({"at": at, **event})
    return _Work(transcript, read_to, events, background, resumed_at, calls, is_responding)


def _subagent_metas(transcript: Path) -> list[Path]:
    return sorted(transcript.with_suffix("").glob("subagents/agent-*.meta.json"))


def _wrote_after(transcript: Path, since: float) -> bool:
    try:
        return transcript.stat().st_mtime > since
    except OSError:
        return False


def _subagents_at_work(transcript: Path, since: float) -> list[dict]:
    """The session's subagents that have not finished and wrote after `since`,
    then those of its workflow runs, which only the run's journal says are done."""
    out = []
    for meta in _subagent_metas(transcript):
        stem = meta.name[: -len(".meta.json")]
        # The time first: a session can have more than a hundred old ones.
        if not _wrote_after(meta.with_name(f"{stem}.jsonl"), since):
            continue
        try:
            said = json.loads(meta.read_text())
        except (OSError, ValueError):
            continue
        if said.get("finished") is not True:
            out.append({"id": stem[len("agent-") :], "parent": said.get("parentAgentId")})

    session = transcript.with_suffix("")
    for run in sorted(session.glob("subagents/workflows/*")):
        if (session / "workflows" / f"{run.name}.json").exists():  # written when the run is over
            continue
        at_work, done = {}, set()
        journal = run / "journal.jsonl"
        for row in _events_from_end(journal) if journal.exists() else ():  # a run that starts has none yet
            subagent_id = row.get("agentId")
            if row.get("type") == "result":
                done.add(subagent_id)
            elif row.get("type") == "started" and subagent_id not in done:
                at_work[subagent_id] = True
        out += [
            {"id": subagent_id, "parent": None, "run": run.name}
            for subagent_id in reversed(at_work)
            if _wrote_after(run / f"agent-{subagent_id}.jsonl", since)
        ]
    return out


def session_work(session_id: str) -> dict | None:
    """What the session does: the events of its last response, its subagents at
    work, and its commands, monitors and reminders that still run or wait. None
    without a transcript. Reads files only, since the page asks every second."""
    with _reply_lock:
        last = _work_cache.get(session_id)
    work = _cached_session_read(_work_cache, session_id, lambda path: _work_from(path, last and last[3]))
    if work is None:
        return None
    now = time.time()
    return {
        "events": work.events,
        "subagents": _subagents_at_work(work.transcript, max(now - _SUBAGENT_SILENCE_S, work.resumed_at)),
        "background": [
            {"id": task_id, "kind": kind}
            for task_id, (kind, until) in work.background.items()
            if until is None or until > now
        ],
    }


# Delivered channel pushes render into the recipient's context as a meta user
# turn opening with this marker (see channels.emit_channel_event).
CHANNEL_MARKER = '<channel source="periscope"'


def channel_messages_from_jsonl(path: str) -> list[dict]:
    """The periscope channel pushes that ACTUALLY landed in this transcript.

    `messages_from_jsonl` drops every `isMeta` event, and a delivered channel
    push is exactly that — so the one thing a sender peeks to verify is
    invisible to peek by construction. A sender saw no channel block, concluded
    `send_to` was silently dropping, spent 40 minutes on it, filed a wrong bug,
    and re-sent the same directive four times. This surfaces them instead.

    Presence here is the delivery RECEIPT: the block is written by the
    recipient's own Claude when it processes the notification, so it cannot
    appear unless the message was received.
    """
    from history.jsonl import parse_jsonl

    out: list[dict] = []
    try:
        events = list(parse_jsonl(path))
    except OSError:
        # Rotated or removed between resolution and read. The transcript is the
        # caller's real payload — degrade to "no receipts" rather than failing
        # the whole peek over the receipt annotation.
        return out
    for ev in events:
        if ev.raw.get("isMeta") is not True or ev.type != "user":
            continue
        text = ev.user_text or ""
        if not text.startswith(CHANNEL_MARKER):
            continue
        out.append(
            {
                "role": "channel",
                "uuid": ev.uuid,
                "ts_ms": ev.ts_ms,
                "text": text,
            }
        )
    return out


def _rows_after(transcript: Path, read_to: int) -> tuple[list[str], int, int]:
    """The whole rows of `transcript` after byte `read_to`, where they start and
    where they end. They start at 0 when no row starts at `read_to`: Claude Code
    can take its last rows back."""
    with open(transcript, "rb") as f:
        if read_to:
            f.seek(read_to - 1)
            if f.read(1) != b"\n":
                read_to = 0
        f.seek(read_to)
        new = f.read()
    new = new[: new.rfind(b"\n") + 1]  # the rest of the last row is still to come
    return new.decode("utf-8", errors="replace").split("\n"), read_to, read_to + len(new)


def get_turns_for_pane(session: str, index: int, held_session: str = "", read_to: int = 0) -> dict | None:
    """Resolve a pane (session:index) to its transcript messages.

    Uses the pane's recorded session id to read exactly that session's JSONL —
    correct even when several panes share a cwd. Falls back to the newest
    matching JSONL in the pane's cwd when no session id is recorded.

    A caller that holds the messages of `held_session` up to byte `read_to` gets
    only what follows: the new `messages`, and `results` by tool_use id for the
    tools that it holds without one. `is_whole` says that the messages are the
    whole transcript instead. Returns None without a transcript."""
    target = f"{session}:{index}"
    try:
        meta = tmux("display-message", "-t", target, "-p", "#{pane_id}\t#{pane_current_path}").strip()
    except Exception:
        return None
    pane_id, _, cwd = meta.partition("\t")
    if not cwd:
        return None

    sid = session_id_for_pane(pane_id)
    jsonl = jsonl_for_session(sid) if sid else None
    if jsonl is None:
        jsonl = activity.live_transcript_for(cwd)
    if jsonl is None:
        return None
    rows, start, end = _rows_after(jsonl, read_to if held_session == jsonl.stem else 0)
    messages, results = messages_from_events(list(parse_rows(rows, jsonl)))
    paired = {t["id"] for m in messages for t in m.get("tool_uses", [])}
    return {
        "session_id": jsonl.stem,
        "jsonl_path": str(jsonl),
        "messages": messages,
        "results": {i: result for i, result in results.items() if start and i not in paired},
        "read_to": end,
        "is_whole": start == 0,
    }
