"""Tests for /api/history/* and /history page."""

import pytest


@pytest.fixture
def no_transcripts(mocker):
    """Claude keeps no transcript for any session, and no pane ran one."""
    mocker.patch("periscope.routes.history.jsonl_by_session", return_value={})
    mocker.patch("periscope.store.all_windows", return_value={})


def test_history_search_with_query(client, mocker, no_transcripts):
    mocker.patch(
        "history.search",
        autospec=True,
        return_value=[{"session_id": "abc", "title": "x"}],
    )
    r = client.get("/api/history/search?q=hello")
    assert r.status_code == 200
    body = r.json()
    assert body["query"] == "hello"
    assert body["results"][0]["session_id"] == "abc"
    # The same answer the resume route gives, so the page offers no dead resume.
    assert body["results"][0]["resume_refusal"] == {"status": 404, "detail": "Claude has no transcript for session abc"}


def test_history_search_rows_resume_when_claude_has_a_quiet_transcript(client, mocker, tmp_path):
    import os
    import time

    jsonl = tmp_path / "abc.jsonl"
    jsonl.write_text("{}\n")
    os.utime(jsonl, (time.time() - 600, time.time() - 600))
    mocker.patch("periscope.routes.history.jsonl_by_session", return_value={"abc": jsonl})
    mocker.patch("periscope.store.all_windows", return_value={})
    mocker.patch("history.recent", autospec=True, return_value=[{"session_id": "abc", "branch": "main"}])
    r = client.get("/api/history/search?q=")
    assert r.json()["results"][0]["resume_refusal"] is None


def test_history_search_rows_carry_the_pane_that_last_ran_the_session(client, mocker, no_transcripts):
    """Name, PR and ticket come from the state.json entry whose last sighting
    carried the session id; of two entries, the newer sighting wins."""
    mocker.patch(
        "periscope.store.all_windows",
        return_value={
            # The newer sighting comes first, so a last-entry-wins lookup fails.
            "p-new": {
                "last_seen": {"sid": "abc", "ts": 200, "name": "history-p1-fixes"},
                "linked_pr": 66,
                "linked_linear": "THI-470",
            },
            "p-old": {"last_seen": {"sid": "abc", "ts": 100, "name": "old-name"}, "linked_pr": 7},
            "p-other": {"last_seen": {"sid": "zzz", "ts": 300, "name": "other"}},
        },
    )
    mocker.patch(
        "history.recent",
        autospec=True,
        return_value=[{"session_id": "abc", "branch": "main"}, {"session_id": "def", "branch": "thi-402-rank"}],
    )
    mocker.patch("periscope.store.linear_team_keys", return_value=frozenset({"THI"}))
    rows = client.get("/api/history/search?q=").json()["results"]
    assert rows[0]["pane_name"] == "history-p1-fixes"
    assert rows[0]["linked_pr"] == 66
    assert rows[0]["linked_linear"] == "THI-470"
    # No pane ran it: the ticket comes from the branch, as on the dashboard.
    assert rows[1]["pane_name"] is None
    assert rows[1]["linked_pr"] is None
    assert rows[1]["linear_ticket"] == "THI-402"


def test_history_search_lists_the_transcripts_once_for_all_rows(client, mocker):
    listing = mocker.patch("periscope.routes.history.jsonl_by_session", return_value={})
    mocker.patch("periscope.store.all_windows", return_value={})
    mocker.patch("history.recent", autospec=True, return_value=[{"session_id": "abc"}, {"session_id": "def"}])
    client.get("/api/history/search?q=")
    assert listing.call_count == 1


@pytest.mark.parametrize("name", ["claude.exe", "claude", "2.1.220"])
def test_history_search_drops_a_placeholder_pane_name(client, mocker, no_transcripts, name):
    """tmux's automatic name says nothing about the session; the page titles the row with the summary."""
    mocker.patch(
        "periscope.store.all_windows", return_value={"p": {"last_seen": {"sid": "abc", "ts": 1, "name": name}}}
    )
    mocker.patch("history.recent", autospec=True, return_value=[{"session_id": "abc", "branch": "main"}])
    assert client.get("/api/history/search?q=").json()["results"][0]["pane_name"] is None


def test_history_search_rows_say_when_idle_close_closed_the_session(client, mocker, no_transcripts):
    from periscope import activity

    activity.record_closed_pane(
        {
            "session_id": "abc",
            "pid": "dddd4444",
            "mem_mb": 812,
            "profile": None,
            "idle_since": 1,
            "closed_at": 1795078800,
        }
    )
    mocker.patch("history.recent", autospec=True, return_value=[{"session_id": "abc"}, {"session_id": "def"}])
    rows = client.get("/api/history/search?q=").json()["results"]
    assert [r["closed_at"] for r in rows] == [1795078800, None]


def test_history_search_says_rerank_was_used_only_when_a_row_was_scored(client, mocker, no_transcripts):
    """A failed Haiku call (no key, 401) keeps the FTS order; the page must not
    head that order "Reranked by relevance"."""
    search = mocker.patch("history.search", autospec=True, return_value=[{"session_id": "a"}, {"session_id": "b"}])
    assert client.get("/api/history/search?q=x&rerank=true").json()["rerank_used"] is False
    search.return_value = [{"session_id": "a", "rerank_score": 0.9}, {"session_id": "b", "rerank_score": 0.1}]
    assert client.get("/api/history/search?q=x&rerank=true").json()["rerank_used"] is True


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("q=x&limit=50", 50),
        # Haiku reranks 20 candidates, so 20 rows is a full page.
        ("q=x&limit=50&rerank=true", 20),
        # An empty query lists recent sessions, which nothing reranks.
        ("q=&limit=50&rerank=true", 50),
        ("q=x&limit=500", 200),
    ],
)
def test_history_search_answers_with_the_limit_that_applied(client, mocker, no_transcripts, query, expected):
    """The page writes "first N" only when the list is full at this limit."""
    mocker.patch("history.search", autospec=True, return_value=[])
    mocker.patch("history.recent", autospec=True, return_value=[])
    assert client.get(f"/api/history/search?{query}").json()["limit"] == expected


def test_history_search_with_no_rows_counts_the_unsummarized_matches(client, mocker, no_transcripts):
    """The empty state names the unsummarized sessions that match the query,
    not every unsummarized session in the index."""
    mocker.patch("history.search", autospec=True, return_value=[])
    count = mocker.patch("history.count_unsummarized", autospec=True, return_value=3)
    body = client.get("/api/history/search?q=cohort&project=/p").json()
    assert body["unsummarized_hidden"] == 3
    count.assert_called_once_with("cohort", project="/p", branch=None, since=None, until=None)


@pytest.mark.parametrize(
    "query, rows",
    [
        ("q=cohort", [{"session_id": "abc"}]),  # rows: nothing to explain
        ("q=cohort&include_unsummarized=true", []),  # nothing hidden
        ("q=", []),  # the empty query: the page reads stats
    ],
)
def test_history_search_counts_unsummarized_only_for_a_query_with_no_rows(client, mocker, no_transcripts, query, rows):
    mocker.patch("history.search", autospec=True, return_value=rows)
    mocker.patch("history.recent", autospec=True, return_value=rows)
    count = mocker.patch("history.count_unsummarized", autospec=True)
    assert client.get(f"/api/history/search?{query}").json()["unsummarized_hidden"] is None
    count.assert_not_called()


def test_history_search_forwards_include_unsummarized(client, mocker, no_transcripts):
    search = mocker.patch("history.search", autospec=True, return_value=[])
    recent = mocker.patch("history.recent", autospec=True, return_value=[])
    client.get("/api/history/search?q=cohort&include_unsummarized=true")
    assert search.call_args.kwargs["include_unsummarized"] is True
    client.get("/api/history/search?q=&include_unsummarized=true")
    assert recent.call_args.kwargs["include_unsummarized"] is True


def test_history_search_empty_query_uses_recent(client, mocker):
    recent = mocker.patch("history.recent", autospec=True, return_value=[])
    r = client.get("/api/history/search?q=")
    assert r.status_code == 200
    assert r.json()["results"] == []
    assert recent.called


def test_history_session_found(client, mocker):
    mocker.patch(
        "history.search.get_session",
        return_value={"session_id": "abc", "messages": []},
    )
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=None)
    mocker.patch("periscope.store.all_windows", return_value={})
    r = client.get("/api/history/session/abc")
    assert r.status_code == 200
    assert r.json()["session_id"] == "abc"


def test_history_session_missing_returns_404(client, mocker):
    mocker.patch("history.search.get_session", return_value=None)
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=None)
    r = client.get("/api/history/session/nope")
    assert r.status_code == 404
    assert "unknown session_id" in r.json()["detail"]


def test_history_stats(client, mocker):
    mocker.patch("history.stats", autospec=True, return_value={"sessions": 42})
    r = client.get("/api/history/stats")
    assert r.status_code == 200
    assert r.json() == {"sessions": 42}


def test_history_page_serves_html(client):
    r = client.get("/history")
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]


# --- GET /api/history/session/{session_id} (upgraded in place) ----------------


def test_history_session_reads_archive_and_enriches_metadata(client, clean_state, mocker, tmp_path):
    import os
    import time

    from periscope import activity

    clean_state["windows"]["dddd4444"] = {
        "last_seen": {"name": "idle-pane", "branch": "feat/x", "cwd": "/dev/worktrees/periscope/feat-x", "ts": 100},
        "linked_pr": 42,
        "linked_linear": "THI-473",
    }
    activity.insert_track({"id": "tk_1", "name": "IdleClose", "repo": "/dev/periscope", "created_at": 1})
    activity.set_pane_track("dddd4444", "tk_1")
    activity.record_closed_pane(
        {
            "session_id": "arch-1",
            "pid": "dddd4444",
            "mem_mb": 640,
            "profile": None,
            "idle_since": 1000,
            "closed_at": 2000,
        }
    )

    mocker.patch(
        "history.search.get_session",
        return_value={
            "session_id": "arch-1",
            "summary": "Implemented closed panes",
            "project_path": "/dev/worktrees/periscope/feat-x",
            "branch": "feat/x",
            "started_at": 900,
            "ended_at": 1000,
            "duration_s": 100,
            "user_msg_count": 2,
            "tool_use_count": 3,
            "was_interrupted": False,
            "jsonl_missing": False,
            "messages": [
                {"role": "user", "uuid": "u1", "ts_ms": 900000, "text": "hello"},
                {"role": "assistant", "uuid": "a1", "ts_ms": 901000, "text": "hi", "tool_uses": []},
            ],
        },
    )
    live_jsonl = tmp_path / "arch-1.jsonl"
    live_jsonl.write_text("{}\n")
    os.utime(live_jsonl, (time.time() - 600, time.time() - 600))
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=live_jsonl)

    r = client.get("/api/history/session/arch-1")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "archive"
    assert body["jsonl_missing"] is False
    assert len(body["messages"]) == 2
    assert body["pane_name"] == "idle-pane"
    assert body["track_name"] == "IdleClose"
    assert body["repo_label"] == "periscope"
    assert body["closed_at"] == 2000
    assert body["mem_mb"] == 640
    assert body["linked_pr"] == 42
    assert body["linked_linear"] == "THI-473"
    assert body["resume_refusal"] is None


def test_history_session_falls_back_to_live_transcript_when_unindexed(client, mocker, tmp_path):
    import json

    jsonl = tmp_path / "unindexed.jsonl"
    jsonl.write_text(
        json.dumps(
            {
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-11-20T03:00:00Z",
                "message": {"role": "user", "content": "ping"},
            }
        )
        + "\n"
    )
    mocker.patch("history.search.get_session", return_value=None)
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=jsonl)
    mocker.patch("periscope.store.all_windows", return_value={})

    r = client.get("/api/history/session/unindexed")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "transcript"
    assert body["jsonl_missing"] is False
    assert body["messages"][0]["text"] == "ping"


def test_history_session_falls_back_when_archive_jsonl_missing_preserving_summary_and_enrichment(
    client, clean_state, mocker, tmp_path
):
    import json

    from periscope import activity

    clean_state["windows"]["p-live"] = {
        "last_seen": {"sid": "combo-1", "ts": 500, "name": "claude", "branch": "feat/combo", "cwd": "/dev/app"},
        "linked_pr": 99,
    }
    activity.insert_track({"id": "tk_arch", "name": "OldTrack", "repo": "/dev/app", "created_at": 1, "archived_at": 50})
    activity.set_pane_track("p-live", "tk_arch")

    live_jsonl = tmp_path / "combo-1.jsonl"
    live_jsonl.write_text(
        json.dumps(
            {
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-11-20T03:00:00Z",
                "message": {"role": "user", "content": "from live file"},
            }
        )
        + "\n"
    )
    mocker.patch(
        "history.search.get_session",
        return_value={
            "session_id": "combo-1",
            "summary": "Preserved archive summary",
            "jsonl_missing": True,
            "messages": [],
        },
    )
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=live_jsonl)

    r = client.get("/api/history/session/combo-1")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "transcript"
    assert body["jsonl_missing"] is False
    assert body["summary"] == "Preserved archive summary"
    assert body["messages"][0]["text"] == "from live file"
    assert body["pane_name"] is None
    assert body["track_name"] is None
    assert body["linked_pr"] == 99


def test_history_session_reports_missing_archive_jsonl(client, mocker):
    mocker.patch(
        "history.search.get_session",
        return_value={"session_id": "gone-file", "jsonl_missing": True, "messages": []},
    )
    mocker.patch("periscope.routes.history.jsonl_for_session", return_value=None)
    mocker.patch("periscope.store.all_windows", return_value={})

    r = client.get("/api/history/session/gone-file")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "missing"
    assert body["jsonl_missing"] is True
    assert body["messages"] == []
    assert body["resume_refusal"]["status"] == 404


def test_history_session_rejects_bad_id_with_400(client):
    assert client.get("/api/history/session/bad*glob").status_code == 400
    assert client.get("/api/history/session/..secret").status_code == 400
