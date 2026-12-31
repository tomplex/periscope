"""FTS5 search over the indexed history."""

from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path

from .db import connect
from .jsonl import Event, parse_jsonl

log = logging.getLogger(__name__)


def _build_fts_query(query: str) -> str:
    """Convert a user query into an FTS5 MATCH expression.

    Each whitespace-separated token becomes a `prefix*` term so partial typing
    matches the full token — "meet" finds "meetingstech", "lookup" finds
    "lookup-api" (porter unicode61 splits on the hyphen). All FTS5 special
    chars (`"`, `:`, `(`, `)`, `-`, etc.) are scrubbed to spaces before
    tokenizing — they'd otherwise either break syntax or be parsed as NEAR /
    NOT / column operators.
    """
    # Replace anything that isn't a word char or whitespace with a space.
    # Hyphens get split too — "lookup-api" → "lookup api" → ("lookup*" AND "api*").
    cleaned = re.sub(r"[^\w\s]", " ", query, flags=re.UNICODE).strip()
    if not cleaned:
        return ""
    # Lowercase tokens to defang FTS5's keyword parser — uppercase AND / OR /
    # NOT / NEAR are operators; lowercased equivalents are content. FTS5's
    # default unicode61 tokenizer lowercases the index too, so this is
    # equivalence-preserving for actual matches.
    terms = [f"{t.lower()}*" for t in re.split(r"\s+", cleaned) if t]
    return " AND ".join(terms) if terms else ""


# Haiku reranks at most this many FTS candidates.
RERANK_CANDIDATES = 20
MAX_ROWS = 200


def row_limit(limit: int, *, rerank: bool = False) -> int:
    """The most rows `search()` or `recent()` returns when asked for `limit`."""
    return min(max(limit, 1), RERANK_CANDIDATES if rerank else MAX_ROWS)


def _match_sql(
    query: str,
    *,
    project: str | None,
    branch: str | None,
    since: int | None,
    until: int | None,
) -> tuple[str, dict] | None:
    """FROM and WHERE for the sessions that match `query` and the filters, or
    None when the query has no word to match."""
    fts_q = _build_fts_query(query)
    if not fts_q:
        return None
    sql = """
        FROM sessions_fts
        JOIN sessions s ON s.session_id = sessions_fts.session_id
        WHERE sessions_fts MATCH :q
    """
    params: dict = {"q": fts_q}
    if project:
        sql += " AND s.project_path = :project"
        params["project"] = project
    if branch:
        sql += " AND s.branch = :branch"
        params["branch"] = branch
    if since is not None:
        sql += " AND s.ended_at >= :since"
        params["since"] = since
    if until is not None:
        sql += " AND s.started_at <= :until"
        params["until"] = until
    return sql, params


def search(
    query: str,
    *,
    db_path: Path | str | None = None,
    project: str | None = None,
    branch: str | None = None,
    since: int | None = None,
    until: int | None = None,
    include_unsummarized: bool = False,
    rerank: bool = False,
    limit: int = 50,
) -> list[dict]:
    """FTS5-ranked search across indexed sessions.

    Returns a list of result dicts ordered by relevance, optionally re-ranked
    via Haiku when `rerank=True` and the API key is available.
    """
    match = _match_sql(query, project=project, branch=branch, since=since, until=until)
    if match is None:
        return []
    where, params = match
    if not include_unsummarized:
        # Sessions with no Haiku summary have summary_model IS NULL.
        where += " AND s.summary_model IS NOT NULL"
    params["limit"] = row_limit(limit, rerank=rerank)

    conn = connect(db_path)
    try:
        sql = f"SELECT s.*, bm25(sessions_fts) AS fts_rank {where} ORDER BY fts_rank ASC LIMIT :limit"
        rows = [dict(r) for r in conn.execute(sql, params)]
    finally:
        conn.close()

    if rerank and len(rows) > 1:
        rows = _rerank(rows, query)

    return _normalize_rows(rows[:limit])


def count_unsummarized(
    query: str,
    *,
    db_path: Path | str | None = None,
    project: str | None = None,
    branch: str | None = None,
    since: int | None = None,
    until: int | None = None,
) -> int:
    """How many sessions with no Haiku summary match `query` and the filters:
    the matches that `search()` hides without `include_unsummarized`."""
    match = _match_sql(query, project=project, branch=branch, since=since, until=until)
    if match is None:
        return 0
    where, params = match
    conn = connect(db_path)
    try:
        return conn.execute(f"SELECT COUNT(*) {where} AND s.summary_model IS NULL", params).fetchone()[0]
    finally:
        conn.close()


def _normalize_rows(rows: list[dict]) -> list[dict]:
    """Shape DB rows into the API surface: parse JSON columns, drop verbose
    blobs. Whether periscope can resume a session is periscope's question
    (routes/history.py asks it), so this function stays pure."""
    out = []
    for i, r in enumerate(rows):
        out.append(
            {
                "session_id": r["session_id"],
                "jsonl_path": r["jsonl_path"] or "",
                "project_path": r["project_path"],
                "branch": r["branch"],
                "started_at": r["started_at"],
                "ended_at": r["ended_at"],
                "duration_s": r["duration_s"],
                "user_msg_count": r["user_msg_count"],
                "asst_msg_count": r["asst_msg_count"],
                "tool_use_count": r["tool_use_count"],
                "was_interrupted": bool(r["was_interrupted"]),
                "ended_cleanly": bool(r["ended_cleanly"]),
                "summary": r["summary"],
                "summary_model": r["summary_model"],
                "tags": (r["tags"] or "").split(",") if r["tags"] else [],
                "first_user_msg": r["first_user_msg"],
                "last_user_msg": r["last_user_msg"],
                "files_touched": json.loads(r["files_touched"]) if r["files_touched"] else [],
                "notable_cmds": json.loads(r["notable_cmds"]) if r["notable_cmds"] else [],
                "tool_use_counts": json.loads(r["tool_use_counts"]) if r["tool_use_counts"] else {},
                "unsummarized": r["summary_model"] is None,
                "rank": i + 1,
                "rerank_reason": r.get("rerank_reason"),
                "rerank_score": r.get("rerank_score"),
            }
        )
    return out


def stats(*, db_path: Path | str | None = None) -> dict:
    """Index summary for the /history page: session counts, when the index
    last wrote a session (None when empty), and every project path, newest
    last turn first, for its project filter. Not cached (each call ~1-3ms on
    a populated index)."""
    conn = connect(db_path)
    try:
        total, summarized, last_indexed_at = conn.execute(
            "SELECT COUNT(*), COUNT(summary_model), MAX(indexed_at) FROM sessions"
        ).fetchone()
        project_paths = [
            row[0]
            for row in conn.execute(
                "SELECT project_path FROM sessions GROUP BY project_path ORDER BY MAX(ended_at) DESC"
            )
        ]
    finally:
        conn.close()
    return {
        "total": total,
        "summarized": summarized,
        "unsummarized": total - summarized,
        "last_indexed_at": last_indexed_at,
        "project_paths": project_paths,
    }


def recent(
    *,
    db_path: Path | str | None = None,
    project: str | None = None,
    since: int | None = None,
    include_unsummarized: bool = False,
    limit: int = 50,
) -> list[dict]:
    """List sessions by their last turn, newest first — what the UI shows on
    an empty query. Same filters as `search()`, no FTS rank."""
    conn = connect(db_path)
    try:
        sql = "SELECT * FROM sessions WHERE 1=1"
        params: dict = {}
        if project:
            sql += " AND project_path = :project"
            params["project"] = project
        if since is not None:
            sql += " AND ended_at >= :since"
            params["since"] = since
        if not include_unsummarized:
            sql += " AND summary_model IS NOT NULL"
        sql += " ORDER BY ended_at DESC LIMIT :limit"
        params["limit"] = row_limit(limit)
        rows = [dict(r) for r in conn.execute(sql, params)]
    finally:
        conn.close()
    return _normalize_rows(rows)


def messages_from_jsonl(jsonl_path: str) -> list[dict]:
    """Parse a Claude JSONL into structured turn messages (full file, two-pass).

    User/assistant turns in JSONL order. Assistant tool_use blocks are
    back-patched with their paired tool_result content (tool_use.id ==
    tool_result.tool_use_id from later user-role events); unpaired (in-flight)
    tool_uses get result=None. Each message carries `uuid` (the client's stable
    reconciliation key). compact_boundary system events become divider markers.

    Filters read `ev.raw` — isMeta/isSidechain/subtype are NOT lifted onto the
    Event by `_classify` (history/jsonl.py); reaching for ev.is_meta would be an
    AttributeError. Skip the event if any of:
      - ev.raw.get("isMeta") is True
      - ev.raw.get("isSidechain") is True
      - ev.type == "system" and ev.raw.get("subtype") != "compact_boundary"
      - the event carries no user_text, assistant_text, tool_uses, or tool_results
    """
    return messages_from_events(list(parse_jsonl(jsonl_path)))[0]


def messages_from_events(events: list[Event]) -> tuple[list[dict], dict[str, str]]:
    """The messages of `events` (see messages_from_jsonl), and the tool results
    by tool_use id: some can belong to a tool_use before `events`."""
    # Pass 1: tool_use_id -> result content (a result can pair with a tool_use
    # emitted in an earlier event).
    results: dict[str, str] = {}
    for ev in events:
        for tr in ev.tool_results:
            tuid = tr.get("tool_use_id")
            if tuid is not None:
                results[tuid] = tr.get("content", "")

    # Pass 2: emit messages.
    messages: list[dict] = []
    for ev in events:
        raw = ev.raw
        if raw.get("isMeta") is True or raw.get("isSidechain") is True:
            continue
        if ev.type == "system":
            if raw.get("subtype") == "compact_boundary":
                messages.append(
                    {
                        "role": "system",
                        "kind": "compact",
                        "uuid": ev.uuid,
                        "ts_ms": ev.ts_ms,
                    }
                )
            continue
        if not (ev.user_text or ev.assistant_text or ev.tool_uses or ev.tool_results):
            continue
        if ev.type == "user" and ev.user_text:
            messages.append(
                {
                    "role": "user",
                    "uuid": ev.uuid,
                    "ts_ms": ev.ts_ms,
                    "text": ev.user_text,
                }
            )
        elif ev.type == "assistant":
            tool_uses = [
                {
                    "id": tu.get("id"),
                    "name": tu.get("name"),
                    "input": tu.get("input") or {},
                    "result": results.get(tu.get("id")),
                }
                for tu in ev.tool_uses
            ]
            messages.append(
                {
                    "role": "assistant",
                    "uuid": ev.uuid,
                    "ts_ms": ev.ts_ms,
                    "text": ev.assistant_text or "",
                    "tool_uses": tool_uses,
                }
            )
    return messages, results


# Housekeeping tools with zero retrieval value in a past-session transcript.
_COMPACT_SKIP_TOOLS = frozenset(
    {
        "Skill",
        "ToolSearch",
        "TaskCreate",
        "TaskUpdate",
        "TaskGet",
        "TaskList",
        "TodoWrite",
    }
)

# The one input key that summarizes a call for known tools; unknown tools
# fall back to their first string input value.
_COMPACT_SUMMARY_KEYS = {
    "Bash": "command",
    "Read": "file_path",
    "Edit": "file_path",
    "Write": "file_path",
    "NotebookEdit": "notebook_path",
    "Agent": "description",
    "Task": "description",
    "Grep": "pattern",
    "Glob": "pattern",
    "WebFetch": "url",
    "WebSearch": "query",
}

_COMPACT_TEXT_CAP = 2000
_COMPACT_TOOL_CAP = 200


def _cap(s: str, cap: int) -> str:
    return s if len(s) <= cap else s[:cap] + "…[truncated]"


def compact_messages(messages: list[dict]) -> list[dict]:
    """Reshape `messages_from_jsonl` output for LLM consumption (the MCP
    history tools). The UI shape inlines full tool results — measured at
    ~250k chars for one real session, dominated by Agent/Read results — so
    an MCP caller gets text plus one-line tool summaries instead. Bash
    results keep a 200-char head ("3 passed" style evidence); all other
    results are dropped. Messages left with no text and no tools vanish."""
    out: list[dict] = []
    for m in messages:
        role = m.get("role")
        if role == "system":
            out.append({"role": "system", "kind": m.get("kind"), "ts_ms": m.get("ts_ms")})
            continue
        if role == "user":
            out.append({"role": "user", "ts_ms": m.get("ts_ms"), "text": _cap(m.get("text") or "", _COMPACT_TEXT_CAP)})
            continue
        tools: list[dict] = []
        for tu in m.get("tool_uses") or []:
            name = tu.get("name") or "?"
            if name in _COMPACT_SKIP_TOOLS:
                continue
            inp = tu.get("input") or {}
            summary = inp.get(_COMPACT_SUMMARY_KEYS.get(name, ""))
            if not isinstance(summary, str):
                summary = next((v for v in inp.values() if isinstance(v, str)), "")
            entry = {"name": name, "summary": _cap(summary, _COMPACT_TOOL_CAP)}
            if name == "Bash" and isinstance(tu.get("result"), str):
                entry["result"] = _cap(tu["result"], _COMPACT_TOOL_CAP)
            tools.append(entry)
        text = m.get("text") or ""
        if not text and not tools:
            continue
        msg: dict = {"role": "assistant", "ts_ms": m.get("ts_ms"), "text": _cap(text, _COMPACT_TEXT_CAP)}
        if tools:
            msg["tools"] = tools
        out.append(msg)
    return out


def get_session(session_id: str, *, db_path: Path | str | None = None) -> dict | None:
    """Return the full session row + parsed conversation messages.

    Reads the JSONL on demand and shapes it for a UI detail view. Returns
    None if no row matches session_id, or if the JSONL file is missing on
    disk (the row exists but is orphaned; `clean` would remove it)."""
    conn = connect(db_path)
    try:
        row = conn.execute("SELECT * FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
        if row is None:
            return None
        record = dict(row)
    finally:
        conn.close()

    jsonl_path = record.get("jsonl_path") or ""
    jsonl_missing = not os.path.isfile(jsonl_path)
    messages = [] if jsonl_missing else messages_from_jsonl(jsonl_path)

    # Normalize JSON columns + decode tags
    return {
        "session_id": record["session_id"],
        "jsonl_path": record["jsonl_path"],
        "project_path": record["project_path"],
        "branch": record["branch"],
        "started_at": record["started_at"],
        "ended_at": record["ended_at"],
        "duration_s": record["duration_s"],
        "user_msg_count": record["user_msg_count"],
        "asst_msg_count": record["asst_msg_count"],
        "tool_use_count": record["tool_use_count"],
        "was_interrupted": bool(record["was_interrupted"]),
        "ended_cleanly": bool(record["ended_cleanly"]),
        "summary": record["summary"],
        "tags": (record["tags"] or "").split(",") if record["tags"] else [],
        "first_user_msg": record["first_user_msg"],
        "last_user_msg": record["last_user_msg"],
        "final_assistant_msg": record["final_assistant_msg"],
        "files_touched": json.loads(record["files_touched"]) if record["files_touched"] else [],
        "notable_cmds": json.loads(record["notable_cmds"]) if record["notable_cmds"] else [],
        "tool_use_counts": json.loads(record["tool_use_counts"]) if record["tool_use_counts"] else {},
        "messages": messages,
        "jsonl_missing": jsonl_missing,
    }


def _rerank(rows: list[dict], query: str) -> list[dict]:
    """Send candidate rows + the query to Haiku for semantic re-ranking.
    Returns rows reordered, each annotated with `rerank_reason`. If the
    Haiku call fails for any reason, the original FTS order is preserved
    (and a one-line log warning is emitted)."""
    try:
        from .indexer import get_anthropic_client

        client = get_anthropic_client()
    except Exception as e:
        log.warning("rerank: skipping (no client): %s", e)
        return rows
    candidates = [
        {
            "session_id": r["session_id"],
            "summary": r.get("summary") or r.get("first_user_msg") or "",
            "tags": r.get("tags") or "",
            "project": r.get("project_path") or "",
            "first_user_msg": r.get("first_user_msg") or "",
        }
        for r in rows
    ]
    try:
        msg = client.messages.create(
            model="claude-haiku-5-5",
            max_tokens=1024,
            system=[
                {
                    "type": "text",
                    "text": (
                        "You re-rank candidate Claude Code session summaries by their relevance "
                        "to the user's query. For each candidate, assign a score from 0.0 "
                        "(irrelevant) to 1.0 (perfect match). Always call rank_search_results."
                    ),
                    "cache_control": {"type": "ephemeral"},
                }
            ],
            tools=[RERANK_TOOL],
            tool_choice={"type": "tool", "name": RERANK_TOOL["name"]},
            messages=[
                {
                    "role": "user",
                    "content": (
                        f"QUERY: {query}\n\n"
                        f"CANDIDATES:\n{json.dumps(candidates, indent=2)}\n\n"
                        "Call rank_search_results."
                    ),
                }
            ],
        )
        for block in getattr(msg, "content", []):
            if getattr(block, "type", None) == "tool_use" and getattr(block, "name", None) == RERANK_TOOL["name"]:
                data = getattr(block, "input", None) or {}
                ranked = list(data.get("results") or [])
                # Haiku tends to preserve input order in the array; sort by
                # score descending so the per-item scores actually drive the
                # final ordering. Missing scores fall through to bottom.
                ranked.sort(key=lambda e: float(e.get("score") or 0.0), reverse=True)
                by_id = {r["session_id"]: r for r in rows}
                reordered = []
                for entry in ranked:
                    sid = entry.get("session_id")
                    if sid in by_id:
                        row = dict(by_id[sid])
                        row["rerank_reason"] = entry.get("reason")
                        row["rerank_score"] = entry.get("score")
                        reordered.append(row)
                # Append any candidates the model omitted at the end
                seen = {r["session_id"] for r in reordered}
                reordered.extend(r for r in rows if r["session_id"] not in seen)
                return reordered
    except Exception as e:
        log.warning("rerank: model call failed (%s) — preserving FTS order", e)
    return rows


RERANK_TOOL = {
    "name": "rank_search_results",
    "description": "Re-rank candidate Claude Code session summaries by relevance to a query.",
    "input_schema": {
        "type": "object",
        "properties": {
            "results": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "session_id": {"type": "string"},
                        "reason": {"type": "string", "description": "One sentence explaining the match."},
                        "score": {"type": "number", "description": "0.0 (irrelevant) to 1.0 (perfect match)."},
                    },
                    "required": ["session_id", "reason", "score"],
                },
            },
        },
        "required": ["results"],
    },
}
