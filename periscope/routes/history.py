"""History endpoints: /api/history/* search/session/stats + /history page.

The history index lives in a sibling top-level `history` package; we
import inside handlers to keep server startup independent of its
optional sqlite/embeddings dependencies.
"""

import asyncio
import time
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from periscope import activity, idle_close, store
from periscope.config import STATIC
from periscope.turns import jsonl_by_session, jsonl_for_session

router = APIRouter()


def _panes_by_session(all_windows: dict | None = None) -> dict[str, dict]:
    """Each session id's state.json `windows` entry: the pane that last ran it.
    An entry outlives its pane for 30 days, and longer when it holds a link.
    Two entries can carry one sid (31 in prod on 2026-11-19); the newest
    sighting wins."""
    windows = store.all_windows() if all_windows is None else all_windows
    newest: dict[str, tuple[int, dict]] = {}
    for ann in windows.values():
        seen = ann.get("last_seen") or {}
        sid, ts = seen.get("sid"), seen.get("ts") or 0
        if sid and ts >= newest.get(sid, (-1, {}))[0]:
            newest[sid] = (ts, dict(ann))
    return {sid: ann for sid, (_ts, ann) in newest.items()}


def _annotate(rows: list[dict]) -> None:
    """Add what periscope knows and the history index does not via the shared
    `idle_close.session_metadata` helper so `/api/closed`, `/api/history/search`,
    and `/api/history/session/{id}` never drift."""
    all_windows = store.all_windows()
    panes = _panes_by_session(all_windows)
    closed_by_sid = {r["session_id"]: r for r in activity.closed_panes()}
    team_keys = store.linear_team_keys()
    transcripts = jsonl_by_session()
    track_map = activity.pane_track_map()
    tracks_by_id = {t["id"]: t for t in activity.all_tracks()}
    for r in rows:
        sid = r["session_id"]
        closed = closed_by_sid.get(sid)
        pane = all_windows.get(closed["pid"]) if closed else panes.get(sid)
        raw_track = track_map.get(closed["pid"]) if closed else None
        track_row = tracks_by_id.get(raw_track) if raw_track else None
        r.update(
            idle_close.session_metadata(
                sid,
                win=pane,
                closed=closed,
                transcript=transcripts.get(sid),
                team_keys=team_keys,
                track_row=track_row,
                branch=r.get("branch"),
                cwd=r.get("project_path"),
            )
        )


@router.get("/api/history/search")
def history_search(
    q: str,
    project: str | None = None,
    branch: str | None = None,
    since: int | None = None,
    until: int | None = None,
    include_unsummarized: bool = False,
    rerank: bool = False,
    limit: int = 50,
):
    """FTS5-ranked search across the history index. Empty q falls back to
    `recent()` (newest last turn first) so the UI can populate before the
    user types. `limit` in the answer is the cap that applied: a rerank
    returns fewer rows than asked for."""
    import history
    from history.search import row_limit

    started = time.time()
    searching = bool(q and q.strip())
    if searching:
        results = history.search(
            q,
            project=project,
            branch=branch,
            since=since,
            until=until,
            include_unsummarized=include_unsummarized,
            rerank=rerank,
            limit=limit,
        )
    else:
        # branch / until aren't part of recent's filter set (the UI doesn't
        # surface them either); plumb through what the route accepts.
        results = history.recent(
            project=project,
            since=since,
            include_unsummarized=include_unsummarized,
            limit=limit,
        )
    _annotate(results)
    # A query that nothing summarized matches: how many unsummarized sessions
    # match it, so the empty state offers to include them only when one does.
    unsummarized_hidden = None
    if searching and not results and not include_unsummarized:
        unsummarized_hidden = history.count_unsummarized(q, project=project, branch=branch, since=since, until=until)
    return {
        "query": q,
        # A failed Haiku call keeps the FTS order and scores nothing.
        "rerank_used": any(r.get("rerank_score") is not None for r in results),
        "limit": row_limit(limit, rerank=rerank and searching),
        "results": results,
        "unsummarized_hidden": unsummarized_hidden,
        "took_ms": int((time.time() - started) * 1000),
    }


def _load_history_session(session_id: str) -> dict:
    """Full session record + parsed conversation messages, reading from the
    history archive and falling back to Claude's live projects dir when the
    session is unindexed or its archive copy is missing. Enriched via the
    shared `idle_close.session_metadata` helper."""
    from history.search import get_session, messages_from_jsonl

    data = get_session(session_id)
    live_jsonl = jsonl_for_session(session_id)

    base: dict[str, Any]
    if data is not None and not data.get("jsonl_missing"):
        base = dict(data)
        base.setdefault("jsonl_missing", False)
        source = "archive"
    elif live_jsonl is not None:
        base = {
            **(data or {}),
            "session_id": session_id,
            "messages": messages_from_jsonl(str(live_jsonl)),
            "jsonl_missing": False,
        }
        source = "transcript"
    elif data is not None:
        base = {**data, "messages": [], "jsonl_missing": True}
        source = "missing"
    else:
        raise HTTPException(404, f"unknown session_id: {session_id}")

    all_windows = store.all_windows()
    closed = activity.get_closed_pane(session_id)
    pane = all_windows.get(closed["pid"]) if closed else _panes_by_session(all_windows).get(session_id)
    track_row = None
    if closed and (tid := activity.get_pane_track(closed["pid"])):
        track_row = activity.get_track(tid)

    meta = idle_close.session_metadata(
        session_id,
        win=pane,
        closed=closed,
        transcript=live_jsonl,
        team_keys=store.linear_team_keys(),
        track_row=track_row,
        branch=base.get("branch"),
        cwd=base.get("project_path"),
    )
    return {
        **base,
        **meta,
        "project_path": base.get("project_path") or meta["cwd"],
        "source": source,
    }


@router.get("/api/history/session/{session_id}")
async def history_session(session_id: str):
    """Full session record + parsed conversation messages (reads the archive,
    falls back to Claude's live transcript dir, and merges periscope metadata).

    Returns 404 when neither the index nor Claude's projects dir knows the
    session. `jsonl_missing` is true when indexed but no JSONL remains."""
    if not session_id or any(c in session_id for c in ("/", "\\", "*", "?", "[")) or ".." in session_id:
        raise HTTPException(400, "invalid session_id")
    return await asyncio.to_thread(_load_history_session, session_id)


@router.get("/api/history/stats")
def history_stats():
    """Index summary for the /history route header and project filter."""
    import history

    return history.stats()


@router.get("/history")
def history_page():
    """Serve the /history single-page route. The StaticFiles mount below
    can't resolve /history without a trailing slash + an index.html in a
    subdir; this explicit route keeps the URL clean."""
    return FileResponse(STATIC / "history.html")
