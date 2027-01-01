"""GET /api/idle-close/preview: the panes that close at the next 04:00."""

import json
from datetime import UTC, datetime

import pytest

from periscope import idle_close

# Monday 19:00. The next sweep is Tuesday 04:00, and 3 weekdays is 72 hours.
NOW = datetime(2026, 11, 23, 19)
OLD = datetime(2026, 11, 18, 1)  # Wednesday 01:00: 99 weekday hours at the sweep


def ts(at):
    return int(at.timestamp())


@pytest.fixture
def board(monkeypatch, tmp_path, clean_state):
    """Adds a Claude pane: `add("closes")`. Each one ran last at `idle`."""
    clean_state["settings"]["idle_close_weekdays"] = 3
    clean_state["ui"]["pinned_pids"] = ["pinned00"]
    views, sids, paths = [], {}, {}

    async def current_windows():
        return views

    monkeypatch.setattr("periscope.state_hub.current_windows", current_windows)
    monkeypatch.setattr(idle_close, "_now", lambda: NOW)
    monkeypatch.setattr(idle_close, "session_id_for_pane", sids.get)
    monkeypatch.setattr(idle_close, "jsonl_for_session", paths.get)

    def add(name, idle=OLD, transcript=True, pid="aaaa1111", **over):
        pane_id = f"%{len(views)}"
        sids[pane_id] = f"s-{name}"
        if transcript:
            path = tmp_path / f"{name}.jsonl"
            path.write_text(json.dumps({"type": "user", "timestamp": idle.astimezone(UTC).isoformat()}) + "\n")
            paths[f"s-{name}"] = path
        base = {"agent": "claude", "pid": pid, "pane_id": pane_id, "name": name, "state": "idle", "panes": 1}
        stamps = {"completed_at": 0 if transcript else ts(idle), "acted_at": 0}
        views.append({**base, **stamps, "res": {"mem_mb": 812}, "profile": "default", **over})

    return add


def preview(client):
    r = client.get("/api/idle-close/preview")
    assert r.status_code == 200
    return {row["name"]: row["verdict"] for row in r.json()}


def test_preview_has_one_row_for_each_verdict(client, board, monkeypatch):
    monkeypatch.setattr(idle_close.session_status, "has_background_shell", lambda sid: sid == "s-serves")
    board("closes")
    board("serves")
    board("types", pending_input="half a prompt")
    board("weekend", idle=datetime(2026, 11, 20, 23))  # Friday 23:00: 77 hours, 29 of them on weekdays
    board("pinned", pid="pinned00")
    board("split", panes=2)
    board("waits", state="needs-input")
    board("unread", state="done")
    board("runs", state="working")
    board("archived", transcript=False)
    assert preview(client) == {
        "closes": "closes",
        "serves": "background-shell",
        "types": "draft",
        "weekend": "weekend",
        "pinned": "pinned",
        "split": "split-window",
        "waits": "needs-input",
        "unread": "done",
        "runs": "working",
        "archived": "no-transcript",
    }


def test_preview_leaves_out_a_pane_with_no_stamp_or_not_near_the_limit(client, board):
    board("no-stamp", transcript=False, completed_at=0)
    board("fresh", idle=datetime(2026, 11, 23, 12))
    board("shell", agent=None)
    assert preview(client) == {}


def test_preview_counts_to_the_next_sweep_not_to_now(client, board):
    # Thursday 02:00: 65 weekday hours now, 74 at 04:00.
    board("crosses", idle=datetime(2026, 11, 19, 2))
    assert preview(client) == {"crosses": "closes"}


def test_preview_row_fields(client, board):
    board("closes")
    (row,) = client.get("/api/idle-close/preview").json()
    assert row == {"name": "closes", "idle_since": ts(OLD), "weekday_hours": 99.0, "mem_mb": 812, "verdict": "closes"}


def test_preview_is_empty_with_the_setting_off(client, board, clean_state):
    board("closes")
    del clean_state["settings"]["idle_close_weekdays"]
    assert preview(client) == {}


# --- GET /api/closed ----------------------------------------------------------


def test_closed_list_is_empty_with_no_records(client):
    r = client.get("/api/closed")
    assert r.status_code == 200
    assert r.json() == []


def test_closed_list_enriches_and_sorts_newest_first(client, clean_state, monkeypatch, tmp_path):
    import os
    import time

    from periscope import activity

    monkeypatch.setattr(idle_close, "list_windows", list)
    clean_state["settings"]["linear_team_keys"] = ["THI"]
    clean_state["windows"]["aaaa1111"] = {
        "last_seen": {
            "name": "notify-buttons",
            "branch": "thibaultdody/thi-473-closed",
            # Worktree path differs from repo root; repo_label must come from track["repo"].
            "cwd": "/Users/dev/worktrees/periscope/thi-473",
            "ts": 100,
        },
        "linked_pr": 71,
        "linked_linear": "THI-473",
    }
    clean_state["windows"]["bbbb2222"] = {
        "last_seen": {
            "name": "claude",  # placeholder -> dropped
            "branch": "main",
            "cwd": "/Users/dev/other",
            "ts": 90,
        },
    }
    activity.insert_track({"id": "tk_dash", "name": "Dashboard", "repo": "/Users/dev/periscope", "created_at": 1})
    activity.set_pane_track("aaaa1111", "tk_dash")
    activity.insert_track(
        {"id": "tk_old", "name": "Archived", "repo": None, "created_at": 1, "archived_at": 50},
    )
    activity.set_pane_track("bbbb2222", "tk_old")

    activity.record_closed_pane(
        {
            "session_id": "s-older",
            "pid": "bbbb2222",
            "mem_mb": None,
            "profile": None,
            "idle_since": 1000,
            "closed_at": 2000,
        }
    )
    activity.record_closed_pane(
        {
            "session_id": "s-newer",
            "pid": "aaaa1111",
            "mem_mb": 812,
            "profile": "full",
            "idle_since": 1500,
            "closed_at": 3000,
        }
    )

    quiet_jsonl = tmp_path / "s-newer.jsonl"
    quiet_jsonl.write_text("{}\n")
    os.utime(quiet_jsonl, (time.time() - 600, time.time() - 600))
    monkeypatch.setattr(idle_close, "jsonl_by_session", lambda: {"s-newer": quiet_jsonl})

    r = client.get("/api/closed")
    assert r.status_code == 200
    rows = r.json()
    assert [row["session_id"] for row in rows] == ["s-newer", "s-older"]

    first, second = rows
    assert first["name"] == "notify-buttons"
    assert first["track_id"] == "tk_dash"
    assert first["track_name"] == "Dashboard"
    assert first["branch"] == "thibaultdody/thi-473-closed"
    assert first["repo_label"] == "periscope"
    assert first["mem_mb"] == 812
    assert first["profile"] == "full"
    assert first["linked_pr"] == 71
    assert first["linked_linear"] == "THI-473"
    assert first["resume_refusal"] is None

    assert second["name"] is None
    assert second["track_id"] is None
    assert second["track_name"] is None
    assert second["repo_label"] == "other"
    assert second["resume_refusal"]["status"] == 404


def test_closed_list_skips_sessions_that_came_back(client, monkeypatch):
    from periscope import activity

    for sid, pid in [("still-closed", "aaaa1111"), ("worn-pid", "bbbb2222"), ("live-claude", "cccc3333")]:
        activity.record_closed_pane(
            {
                "session_id": sid,
                "pid": pid,
                "mem_mb": 400,
                "profile": None,
                "idle_since": 100,
                "closed_at": 200,
            }
        )
    monkeypatch.setattr(idle_close, "list_windows", lambda: [{"pid_raw": "bbbb2222"}])
    monkeypatch.setattr(
        idle_close.session_status,
        "claude_proc_for",
        lambda sid: {"pid": 99} if sid == "live-claude" else None,
    )
    monkeypatch.setattr(idle_close, "jsonl_by_session", dict)

    r = client.get("/api/closed")
    assert r.status_code == 200
    assert [row["session_id"] for row in r.json()] == ["still-closed"]
