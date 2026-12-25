"""Channels: tool implementations + alert log + GC.

The live MCP listener (binds /tmp/periscope-mcp.sock, runs an MCP Server
per connection) is exercised by `tests/test_channel_smoke.py` against the
sibling `channel_server.py` and by per-peel manual smoke. These pytest
tests cover the pure-logic surface that the listener dispatches into.
"""

import subprocess
from pathlib import Path

import pytest

from periscope.channels import (
    _CHANNEL_ALERTS,
    _CHANNEL_UNREAD,
    _CHANNELS_LOCK,
    _MCP_SESSIONS,
    _channel_gc,
    _do_link_linear_tool,
    _do_link_pr_tool,
    _do_notify_tool,
    _do_open_document_tool,
    _do_set_name_tool,
    recent_alerts,
    rehydrate_alerts_from_events,
)

_WINDOW = {
    "pane_id": "%5",
    "session": "tc/x",
    "index": "0",
    "name": "win",
    "cwd": "/tmp",
}


@pytest.fixture(autouse=True)
def bracketed_paste(mocker):
    """A spawn pastes its prompt: never into the developer's tmux server."""
    return mocker.patch("periscope.channels.bracketed_paste")


@pytest.fixture(autouse=True)
def tmux_checked(mocker):
    """A spawn sends Enter: never into the developer's tmux server."""
    return mocker.patch("periscope.channels._tmux_checked")


@pytest.fixture(autouse=True)
def reset_channel_state():
    """Clear the in-memory channel dicts between tests so each one starts
    from a clean slate."""
    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()
        _MCP_SESSIONS.clear()
    yield
    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()
        _MCP_SESSIONS.clear()


def test_recent_alerts_drops_panes_missing_from_windows():
    """The feed joins against live windows, so a closed pane's alerts fall out
    on their own — the same invariant _channel_gc enforces on the store."""
    _do_notify_tool("%5", {"message": "live", "kind": "info"})
    _do_notify_tool("%99", {"message": "pane is gone", "kind": "need_human"})
    assert [it["message"] for it in recent_alerts([_WINDOW])] == ["live"]


def test_recent_alerts_sorts_newest_first_and_caps_at_limit():
    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS["%5"] = [
            {"id": f"a{i}", "ts": i, "kind": "info", "severity": "info", "message": f"m{i}"} for i in range(5)
        ]
    items = recent_alerts([_WINDOW], limit=3)
    assert [it["message"] for it in items] == ["m4", "m3", "m2"]


def test_notify_kicks_state_hub_so_the_alert_pushes_immediately(mocker):
    """An alert's whole value is immediacy: notify() must wake the broadcast
    loop instead of letting the alert wait out the steady tick."""
    kick = mocker.patch("periscope.state_hub.kick")
    _do_notify_tool("%5", {"message": "blocked", "kind": "need_human"})
    kick.assert_called_once()


def test_notify_tool_appends_alert_and_bumps_unread():
    _do_notify_tool("%5", {"message": "done", "kind": "done"})
    assert len(_CHANNEL_ALERTS["%5"]) == 1
    entry = _CHANNEL_ALERTS["%5"][0]
    assert entry["message"] == "done"
    assert entry["kind"] == "done"
    assert "ts" in entry
    assert _CHANNEL_UNREAD["%5"] == 1


def test_notify_tool_multiple_alerts_accumulate():
    _do_notify_tool("%5", {"message": "first", "kind": "info"})
    _do_notify_tool("%5", {"message": "second", "kind": "done"})
    assert len(_CHANNEL_ALERTS["%5"]) == 2
    assert _CHANNEL_UNREAD["%5"] == 2


def test_channel_gc_drops_unknown_panes():
    _CHANNEL_ALERTS["%5"] = [{"message": "x", "kind": "info", "ts": 0}]
    _CHANNEL_UNREAD["%5"] = 1
    _CHANNEL_ALERTS["%99"] = [{"message": "y", "kind": "info", "ts": 0}]
    _CHANNEL_UNREAD["%99"] = 1

    _channel_gc({"%5"}, since=1)

    assert "%5" in _CHANNEL_ALERTS
    assert "%5" in _CHANNEL_UNREAD
    assert "%99" not in _CHANNEL_ALERTS
    assert "%99" not in _CHANNEL_UNREAD


def test_channel_gc_spares_a_pane_whose_newest_alert_is_at_or_after_the_poll_start():
    """A pane spawned mid-poll is absent from the poll's pinned pane set, but
    its alert must not be dropped before it ever has a chance to be seen."""
    _CHANNEL_ALERTS["%7"] = [{"message": "new pane", "kind": "info", "ts": 100}]
    _CHANNEL_UNREAD["%7"] = 1

    _channel_gc(set(), since=100)

    assert "%7" in _CHANNEL_ALERTS
    assert "%7" in _CHANNEL_UNREAD


def test_channel_gc_drops_a_pane_whose_newest_alert_predates_the_poll_start():
    _CHANNEL_ALERTS["%7"] = [{"message": "old pane", "kind": "info", "ts": 99}]
    _CHANNEL_UNREAD["%7"] = 1

    _channel_gc(set(), since=100)

    assert "%7" not in _CHANNEL_ALERTS
    assert "%7" not in _CHANNEL_UNREAD


def test_rehydrate_alerts_from_events(fresh_activity_db):
    """After a restart the in-memory cache is empty but the events log survives;
    rehydrate reloads every recent alert per pane (not just one)."""
    import time as _t

    from periscope import activity

    base = int(_t.time()) - 100
    activity.record("pane", "%1", "alert", "tests pass", detail="done", at=base)
    activity.record("pane", "%1", "alert", "need a nudge", detail="need_human", at=base + 10)
    activity.record("pane", "%2", "alert", "fyi", detail="info", at=base + 5)
    # A non-alert event must not be rehydrated as an alert.
    activity.record("pane", "%1", "channel", "hi", detail="message", at=base + 20)

    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()

    n = rehydrate_alerts_from_events()
    assert n == 3
    assert len(_CHANNEL_ALERTS["%1"]) == 2  # BOTH of %1's alerts, not one
    assert _CHANNEL_UNREAD["%1"] == 2
    assert {a["kind"] for a in _CHANNEL_ALERTS["%1"]} == {"done", "need_human"}
    assert _CHANNEL_ALERTS["%2"][0]["message"] == "fyi"


def test_rehydrate_skips_panes_with_live_alerts(fresh_activity_db):
    """A notify() racing startup already populated %1; rehydrate must leave it
    untouched wholesale rather than double-count the badge."""
    import time as _t

    from periscope import activity

    base = int(_t.time()) - 100
    activity.record("pane", "%1", "alert", "old", detail="info", at=base)
    activity.record("pane", "%1", "alert", "older", detail="info", at=base - 50)

    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()
        _CHANNEL_ALERTS["%1"] = [{"id": "live", "message": "fresh", "kind": "info", "severity": "info", "ts": 999}]
        _CHANNEL_UNREAD["%1"] = 1

    n = rehydrate_alerts_from_events()
    assert n == 0
    assert len(_CHANNEL_ALERTS["%1"]) == 1
    assert _CHANNEL_ALERTS["%1"][0]["id"] == "live"
    assert _CHANNEL_UNREAD["%1"] == 1


def test_rehydrate_respects_max_age(fresh_activity_db):
    import time as _t

    from periscope import activity

    activity.record("pane", "%1", "alert", "ancient", detail="info", at=int(_t.time()) - 200000)
    activity.record("pane", "%1", "alert", "recent", detail="info", at=int(_t.time()) - 10)

    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()

    n = rehydrate_alerts_from_events(max_age_s=3600)
    assert n == 1
    assert _CHANNEL_ALERTS["%1"][0]["message"] == "recent"


def test_link_pr_tool_writes_to_state(clean_state, mocker):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")  # don't actually write disk

    _do_link_pr_tool("%5", {"number": 1234})

    assert clean_state["windows"]["abc123"]["linked_pr"] == 1234


def test_link_linear_tool_writes_to_state(clean_state, mocker):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")

    _do_link_linear_tool("%5", {"id": "FAR-456"})

    assert clean_state["windows"]["abc123"]["linked_linear"] == "FAR-456"


def test_link_linear_tool_persists_title_and_status(clean_state, mocker):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")

    _do_link_linear_tool(
        "%5",
        {"id": "FAR-456", "title": "Fix the thing", "status": "In Progress"},
    )

    entry = clean_state["windows"]["abc123"]
    assert entry["linked_linear"] == "FAR-456"
    assert entry["linked_linear_title"] == "Fix the thing"
    assert entry["linked_linear_status"] == "In Progress"


def test_set_name_tool_renames_and_pins(clean_state, mocker):
    from periscope import narrator

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")
    mocker.patch("periscope.activity.stamp_pane_rename")
    tmux_mock = mocker.patch("periscope.channels.tmux", return_value="")

    _do_set_name_tool("%5", {"name": "pit-orchestrator"})

    assert tmux_mock.call_args.args == ("rename-window", "-t", "%5", "pit-orchestrator")
    assert clean_state["windows"]["abc123"]["name_pinned"] is True
    assert narrator.is_name_pinned({"pid": "abc123", "name": "pit-orchestrator"})


def test_set_name_tool_stamps_the_narrator_seen_name(clean_state, mocker):
    """Without the stamp the next tick reads its own pane's new name as an
    EXTERNAL rename and burns a cooldown branch on a window it can't touch."""
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")
    mocker.patch("periscope.channels.tmux", return_value="")
    stamp = mocker.patch("periscope.activity.stamp_pane_rename")

    _do_set_name_tool("%5", {"name": "pit-orchestrator"})

    assert stamp.call_args.args == ("%5",)
    assert stamp.call_args.kwargs["name"] == "pit-orchestrator"


@pytest.mark.parametrize("name", ["", "   ", "two\nlines"])
def test_set_name_tool_rejects_unusable_names(clean_state, mocker, name):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    tmux_mock = mocker.patch("periscope.channels.tmux", return_value="")

    _do_set_name_tool("%5", {"name": name})

    assert tmux_mock.call_count == 0
    assert "abc123" not in clean_state["windows"]


def test_set_name_tool_refuses_a_commander(clean_state, mocker):
    """A commander handle is not a tmux target — renaming it would fail
    obscurely inside tmux instead of saying what's wrong."""
    tmux_mock = mocker.patch("periscope.channels.tmux", return_value="")

    _do_set_name_tool("cmdr:abc", {"name": "whatever"})

    assert tmux_mock.call_count == 0


def test_link_linear_tool_clears_stale_metadata_on_relink(clean_state, mocker):
    """Each call fully describes the link — re-linking with just an id must
    not leave title/status pointing at the previous ticket."""
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")

    _do_link_linear_tool("%5", {"id": "FAR-1", "title": "First", "status": "Done"})
    _do_link_linear_tool("%5", {"id": "FAR-2"})

    entry = clean_state["windows"]["abc123"]
    assert entry["linked_linear"] == "FAR-2"
    assert "linked_linear_title" not in entry
    assert "linked_linear_status" not in entry


def test_open_document_tool_opens_persisted_tab(clean_state, mocker, tmp_path):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")
    f = tmp_path / "spec.md"
    f.write_text("hi")

    _do_open_document_tool("%5", {"path": str(f), "line": 12})

    entry = clean_state["windows"]["abc123"]
    assert entry["open_tabs"] == [{"path": str(f), "line": 12}]
    assert entry["active_tab"] == f"file:{f}"


def test_open_document_tool_resolves_relative_against_pane_cwd(clean_state, mocker, tmp_path):
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="abc123")
    mocker.patch("periscope.store._write_state")
    (tmp_path / "doc.md").write_text("hi")
    mocker.patch("periscope.channels.tmux", return_value=f"{tmp_path}\n")

    _do_open_document_tool("%5", {"path": "doc.md"})

    entry = clean_state["windows"]["abc123"]
    assert entry["open_tabs"][0]["path"] == str(tmp_path / "doc.md")


def test_open_document_tool_rejects_missing_file(clean_state, tmp_path):
    import json

    result = _do_open_document_tool("%5", {"path": str(tmp_path / "nope.md")})

    body = json.loads(result[0].text)
    assert body["ok"] is False
    assert "no such file" in body["error"]
    assert clean_state["windows"] == {}


def test_open_document_tool_errors_when_pane_unresolvable(clean_state, mocker, tmp_path):
    import json

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="")
    f = tmp_path / "spec.md"
    f.write_text("hi")

    result = _do_open_document_tool("%5", {"path": str(f)})

    body = json.loads(result[0].text)
    assert body["ok"] is False
    assert "could not resolve pid" in body["error"]
    assert clean_state["windows"] == {}


def test_notify_tool_stamps_unique_id():
    # Real signature: _do_notify_tool(pane: str, arguments: dict).
    # Both alerts append under the same pane key in _CHANNEL_ALERTS (a dict
    # pane→list), so read the list under that pane, not the dict itself.
    _do_notify_tool("%5", {"message": "first", "kind": "done"})
    _do_notify_tool("%5", {"message": "second", "kind": "done"})
    entries = _CHANNEL_ALERTS["%5"]
    ids = [a["id"] for a in entries]
    assert all(isinstance(i, str) and i for i in ids)
    assert len(set(ids)) == len(ids)  # unique


# --- history tools ---


def _body(result):
    import json

    return json.loads(result[0].text)


def _row(**over):
    row = {
        "session_id": "abc123",
        "jsonl_path": "/x.jsonl",
        "project_path": "/Users/tom/dev/periscope",
        "branch": "main",
        "started_at": 1700000000,
        "ended_at": 1700003600,
        "duration_s": 3600,
        "user_msg_count": 10,
        "asst_msg_count": 20,
        "tool_use_count": 30,
        "was_interrupted": False,
        "ended_cleanly": True,
        "summary": "Fixed the spinner",
        "summary_model": "haiku",
        "tags": ["bugfix"],
        "first_user_msg": "spinner flickers",
        "last_user_msg": "thanks",
        "files_touched": [f"/f{i}.py" for i in range(25)],
        "notable_cmds": ["pytest -q"],
        "tool_use_counts": {"Bash": 30},
        "unsummarized": False,
        "is_live": False,
        "rank": 1,
        "rerank_reason": None,
        "rerank_score": None,
    }
    row.update(over)
    return row


def test_search_history_tool_trims_fields_and_caps_files(mocker):
    from periscope.channels import _do_search_history_tool

    search = mocker.patch("history.search", return_value=[_row()])

    body = _body(_do_search_history_tool("%5", {"query": "spinner", "limit": 5}))

    search.assert_called_once_with("spinner", project=None, since=None, limit=5)
    assert body["ok"] is True
    r = body["results"][0]
    assert set(r) == {
        "session_id",
        "project_path",
        "branch",
        "started_at",
        "ended_at",
        "duration_s",
        "summary",
        "tags",
        "files_touched",
        "first_user_msg",
    }
    assert len(r["files_touched"]) == 10  # capped from 25


def test_search_history_tool_requires_query():
    from periscope.channels import _do_search_history_tool

    body = _body(_do_search_history_tool("%5", {"query": "   "}))
    assert body["ok"] is False


def test_get_history_session_tool_unknown_id(mocker):
    from periscope.channels import _do_get_history_session_tool

    mocker.patch("history.search.get_session", return_value=None)
    body = _body(_do_get_history_session_tool("%5", {"session_id": "nope"}))
    assert body["ok"] is False
    assert "unknown" in body["error"]


def _session_data(n_msgs):
    return {
        "session_id": "abc123",
        "jsonl_path": "/x.jsonl",
        "project_path": "/p",
        "branch": "main",
        "started_at": 1,
        "ended_at": 2,
        "duration_s": 1,
        "user_msg_count": n_msgs,
        "asst_msg_count": 0,
        "tool_use_count": 0,
        "was_interrupted": False,
        "ended_cleanly": True,
        "summary": "s",
        "tags": [],
        "first_user_msg": "f",
        "last_user_msg": "l",
        "final_assistant_msg": "fa",
        "files_touched": [],
        "notable_cmds": [],
        "tool_use_counts": {},
        "jsonl_missing": False,
        "messages": [{"role": "user", "uuid": f"u{i}", "ts_ms": i, "text": f"msg {i}"} for i in range(n_msgs)],
    }


def test_get_history_session_tool_default_tail_slice(mocker):
    from periscope.channels import _do_get_history_session_tool

    mocker.patch("history.search.get_session", return_value=_session_data(100))

    body = _body(_do_get_history_session_tool("%5", {"session_id": "abc123"}))

    assert body["ok"] is True
    assert body["total_messages"] == 100
    assert len(body["messages"]) == 30
    assert body["messages"][0]["text"] == "msg 70"  # tail-30 by default
    assert body["messages"][-1]["text"] == "msg 99"
    assert body.get("final_assistant_msg") != "messages"  # metadata present
    assert body["summary"] == "s"


def test_get_history_session_tool_explicit_offset_and_clamp(mocker):
    from periscope.channels import _do_get_history_session_tool

    mocker.patch("history.search.get_session", return_value=_session_data(10))

    body = _body(_do_get_history_session_tool("%5", {"session_id": "abc123", "offset": 2, "limit": 3}))
    assert [m["text"] for m in body["messages"]] == ["msg 2", "msg 3", "msg 4"]

    # negative offset beyond start clamps to 0
    body = _body(_do_get_history_session_tool("%5", {"session_id": "abc123", "offset": -50, "limit": 5}))
    assert body["messages"][0]["text"] == "msg 0"


def test_get_history_session_tool_caps_notable_cmds(mocker):
    from periscope.channels import _do_get_history_session_tool

    data = _session_data(5)
    data["notable_cmds"] = ["x" * 500] * 25
    mocker.patch("history.search.get_session", return_value=data)

    body = _body(_do_get_history_session_tool("%5", {"session_id": "abc123"}))

    assert len(body["notable_cmds"]) == 10
    assert all(len(c) < 200 and c.endswith("…[truncated]") for c in body["notable_cmds"])


def test_resume_session_tool_wraps_window_new_resume(mocker):
    from periscope.channels import _do_resume_session_tool

    resume = mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        return_value={
            "ok": True,
            "target": "resumes:3",
            "session": "resumes",
            "index": 3,
            "mode": "resume",
            "resumed_session_id": "abc123",
        },
    )
    stamp = mocker.patch("periscope.channels.stamp_new_window", return_value="beef4242")

    body = _body(_do_resume_session_tool("%5", {"session_id": "abc123"}))

    assert body["ok"] is True
    assert body["target"] == "resumes:3"
    # Untagged resumes stamp too: the caller gets the durable handle and its
    # (repo-default/loose) track without a follow-up list_claudes.
    stamp.assert_called_once_with("resumes:3")
    assert body["pid"] == "beef4242"
    assert body["track"]["kind"] == "loose"  # no cwd in the result → loose
    args = resume.call_args[0]
    assert args[0] == "resumes"  # default sentinel session
    assert "--resume abc123" in args[1]
    assert args[2] == "abc123"


def test_resume_session_tool_keeps_the_pid_of_a_closed_pane(mocker):
    from periscope.channels import _do_resume_session_tool

    mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        return_value={"ok": True, "target": "resumes:3", "session": "resumes", "index": 3, "pid": "dddd4444"},
    )
    stamp = mocker.patch("periscope.channels.stamp_new_window")
    move = mocker.patch("periscope.channels.tracks.move_pane")
    mocker.patch("periscope.activity.get_track", return_value={"id": "t2", "archived_at": None})

    body = _body(_do_resume_session_tool("%5", {"session_id": "abc123", "workspace_id": "t2"}))

    assert body["pid"] == "dddd4444"
    stamp.assert_not_called()
    move.assert_called_once_with("dddd4444", "t2")


def test_resume_session_tool_maps_http_errors(mocker):
    from fastapi import HTTPException

    from periscope.channels import _do_resume_session_tool

    mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        side_effect=HTTPException(409, "session looks live; wait a minute"),
    )

    body = _body(_do_resume_session_tool("%5", {"session_id": "abc123"}))

    assert body["ok"] is False
    assert "looks live" in body["error"]


def test_resume_session_tool_rejects_an_unregistered_account():
    # No schema enum to catch it, and store.account_config_dir fails OPEN to
    # the default account — so the handler must refuse, naming the valid ids.
    from periscope.channels import _do_resume_session_tool

    body = _body(_do_resume_session_tool("%5", {"session_id": "abc123", "account": "zz"}))
    assert body["ok"] is False
    assert "unknown account 'zz'" in body["error"]
    assert "default, b" in body["error"]


def test_spawn_claude_tool_rejects_an_unregistered_account():
    import asyncio

    from periscope.channels import _do_spawn_claude_tool

    body = _body(asyncio.run(_do_spawn_claude_tool("%5", {"prompt": "hi", "account": "zz"})))
    assert body["ok"] is False
    assert "unknown account 'zz'" in body["error"]


def test_resume_session_tool_requires_session_id():
    from periscope.channels import _do_resume_session_tool

    body = _body(_do_resume_session_tool("%5", {"session_id": ""}))
    assert body["ok"] is False


def test_resume_session_tool_tags_pane_track(fresh_activity_db, mocker):
    # workspace_id on resume is a TRACK id: tag the resumed pane in pane_tracks.
    from periscope import activity, tracks
    from periscope.channels import _do_resume_session_tool

    tk = tracks.create_track(name="Auth")
    mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        return_value={
            "ok": True,
            "target": "resumes:3",
            "session": "resumes",
            "index": 3,
            "mode": "resume",
            "resumed_session_id": "abc",
        },
    )
    # The tag keys on the @periscope_id stamped onto the brand-new window,
    # never a %N pane id.
    stamp = mocker.patch("periscope.channels.stamp_new_window", return_value="resu8888")

    body = _body(_do_resume_session_tool("%5", {"session_id": "abc", "workspace_id": tk["id"]}))

    assert body["ok"] is True and body["workspace_id"] == tk["id"]
    assert body["pid"] == "resu8888"
    stamp.assert_called_once_with("resumes:3")
    assert activity.get_pane_track("resu8888") == tk["id"]
    # The result names the track the resumed pane joined (its roster group).
    assert body["track"] == {"id": tk["id"], "label": "Auth", "kind": "goal"}


# --- inter-claude management tools ---

import asyncio
import json
from unittest.mock import AsyncMock


def test_spawn_claude_writes_spawned_by(mocker):
    from periscope import channels

    # tmux session lookup for the caller pane → session|cwd
    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))  # has-session ok
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    # Brand-new window: mint a fresh unique pid (stamp_new_window), NOT
    # _resolve_window — the latter rebinds and can steal a live pane's pid.
    stamp = mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    set_fields = mocker.patch("periscope.channels.set_window_fields")
    # "same" mode now tags the spawned pane into the caller's track — isolate
    # from the real DB (this test has no fresh_activity_db).
    mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_x")
    mocker.patch("periscope.channels.tracks.move_pane")

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    stamp.assert_called_once_with("sess:3")  # mint-fresh, no rebind collision
    set_fields.assert_any_call("child99", spawned_by="parent11")


def test_spawn_claude_tells_the_child_it_has_a_lead(mocker):
    """`report` is in the child's tool list regardless, but nothing tells it the
    tool applies to IT — so every brief hand-wrote 'report to your spawner'."""
    from periscope import channels

    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_x")
    mocker.patch("periscope.channels.tracks.move_pane")
    mocker.patch(
        "periscope.channels.list_windows", return_value=[{"pid_raw": "parent11", "name": "world-model-driver"}]
    )
    emit = mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    emit.assert_awaited_once()
    text = emit.await_args.args[1]
    assert "report" in text
    # Named, not hex: a name says what it is working under; a handle says nothing.
    assert "world-model-driver" in text


def test_spawn_claude_no_parent_sends_no_provenance_push(mocker):
    """An unparented spawn must not be told to report to nobody."""
    from periscope import channels

    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="")  # no parent
    mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_x")
    mocker.patch("periscope.channels.tracks.move_pane")
    emit = mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    emit.assert_not_awaited()


def test_spawn_claude_no_parent_tolerated(mocker):
    from periscope import channels

    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="")  # vanished caller
    set_fields = mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_x")
    mocker.patch("periscope.channels.tracks.move_pane")

    result = asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    # no spawned_by write when parent pid can't be resolved, and no crash
    for call in set_fields.call_args_list:
        assert "spawned_by" not in call.kwargs
    assert json.loads(result[0].text)["ok"] is True


def test_spawn_commander_anchors_on_cwd(fresh_activity_db, monkeypatch, mocker):
    from periscope import bg_commander, channels, open_ops

    bg_commander.insert_job(id="c1", text="x", cwd="/tmp", at=1)  # caller IS a live commander
    handle = "cmdr:c1"
    monkeypatch.setattr(
        open_ops, "resolve_worktree_session", lambda cwd: ("proj-sess", {"repo": "/r"})
    )  # git cwd resolves
    # Mirror the full mock set from test_spawn_claude_writes_spawned_by: the
    # spawn handler shells out heavily, so all of these must be stubbed or the
    # test hits real tmux.
    tmux_mock = mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    cap = mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")
    # The commander path makes `anchored` truthy, so the rail placement fires:
    # stub list_windows + place_session_in_rail so it never touches real tmux/state.
    mocker.patch("periscope.channels.list_windows", return_value=[])
    mocker.patch.object(open_ops, "place_session_in_rail", return_value=None)

    asyncio.run(channels._do_spawn_claude_tool(handle, {"prompt": "x", "cwd": "/r"}))

    # A commander handle is not a tmux target — the caller-context derivation
    # `display-message -t cmdr:c1` must be skipped entirely.
    assert not any(c.args and c.args[0] == "display-message" and handle in c.args for c in tmux_mock.call_args_list)
    # The session the worker landed in must be the RESOLVED "proj-sess",
    # never a derived caller session. Inspect the new-session/new-window
    # _tmux_mutate call args for "proj-sess".
    targets = [c.args for c in cap.call_args_list]
    assert any("proj-sess" in a for args in targets for a in args)


def test_spawn_commander_non_git_cwd_errors(fresh_activity_db, monkeypatch):
    from periscope import bg_commander, channels, open_ops

    bg_commander.insert_job(id="c1", text="x", cwd="/tmp", at=1)
    monkeypatch.setattr(open_ops, "resolve_worktree_session", lambda cwd: None)
    monkeypatch.setattr("os.path.isdir", lambda p: True)
    res = asyncio.run(channels._do_spawn_claude_tool("cmdr:c1", {"prompt": "x", "cwd": "/tmp"}))
    assert _body(res)["ok"] is False and "git" in _body(res)["error"].lower()


def test_spawn_with_branch_creates_worktree(fresh_activity_db, monkeypatch, mocker):
    from periscope import channels, open_ops, worktree_spawn

    created = {}
    monkeypatch.setattr(
        worktree_spawn,
        "spawn_worktree",
        lambda repo, branch: created.update(repo=repo, branch=branch) or {"path": "/wt/foo"},
    )
    seen = {}

    def fake_resolve(cwd):
        seen["cwd"] = cwd
        return ("wt-sess", {"repo": "/r"})

    monkeypatch.setattr(open_ops, "resolve_worktree_session", fake_resolve)
    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    cap = mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.list_windows", return_value=[])
    mocker.patch.object(open_ops, "place_session_in_rail", return_value=None)

    asyncio.run(channels._do_spawn_claude_tool("%C", {"prompt": "go", "repo": "/r", "branch": "tc/x"}))

    assert created == {"repo": "/r", "branch": "tc/x"}  # worktree created off repo+branch
    assert seen["cwd"] == "/wt/foo"  # cwd overridden to the new worktree
    targets = [c.args for c in cap.call_args_list]
    assert any("wt-sess" in a for args in targets for a in args)


def test_spawn_branch_without_repo_errors(fresh_activity_db, monkeypatch, mocker):
    from periscope import channels

    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    res = asyncio.run(channels._do_spawn_claude_tool("%C", {"prompt": "go", "branch": "tc/x"}))
    assert _body(res)["ok"] is False and "repo" in _body(res)["error"].lower()


# --- account selection (which Claude subscription a spawn runs on) ---


def _mock_spawn_plumbing(mocker, has_session=True):
    """Stub every shell-out `_do_spawn_claude_tool` makes. `has_session=False`
    steers it down the new-session branch (the one with the env spillover)."""
    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0 if has_session else 1, ""))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="")
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_x")
    mocker.patch("periscope.channels.tracks.move_pane")
    return mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))


def _created_call(cap):
    for c in cap.call_args_list:
        if c.args and c.args[0] in ("new-window", "new-session"):
            return c.args
    raise AssertionError(f"no window created: {cap.call_args_list}")


def test_spawn_claude_account_sets_config_dir_env(mocker):
    from periscope import channels

    cap = _mock_spawn_plumbing(mocker)

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "account": "b"}))

    args = _created_call(cap)
    env = [a for a in args if str(a).startswith("CLAUDE_CONFIG_DIR=")]
    assert env and env[0].endswith(".claude-b")
    assert args[args.index(env[0]) - 1] == "-e"


def test_spawn_claude_default_account_sets_no_env(mocker, clean_state):
    from periscope import channels

    cap = _mock_spawn_plumbing(mocker)

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    assert not any(str(a).startswith("CLAUDE_CONFIG_DIR=") for a in _created_call(cap))


def test_spawn_claude_new_session_scrubs_session_env(mocker):
    """`new-session -e` sets the SESSION env, so every later window in that
    session would inherit this account. Only that branch needs the scrub."""
    from periscope import channels

    cap = _mock_spawn_plumbing(mocker, has_session=False)
    scrub = mocker.patch("periscope.tmux.scrub_session_env")

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "account": "b"}))

    assert _created_call(cap)[0] == "new-session"
    scrub.assert_called_once_with("sess")


def test_spawn_claude_new_window_does_not_scrub(mocker):
    from periscope import channels

    _mock_spawn_plumbing(mocker, has_session=True)
    scrub = mocker.patch("periscope.tmux.scrub_session_env")

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "account": "b"}))

    scrub.assert_not_called()


def test_resume_session_passes_account_through(mocker):
    # ONE mechanism for account binding: `_window_new_resume` takes the account
    # and sets tmux `-e CLAUDE_CONFIG_DIR=…` on the window, so the binding lives
    # in the pane's process env. The command string carries no prefix — a prefix
    # would bind only the one invocation.
    from periscope.channels import _do_resume_session_tool

    resume = mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        return_value={
            "ok": True,
            "target": "resumes:3",
            "session": "resumes",
            "index": 3,
            "mode": "resume",
            "resumed_session_id": "abc",
        },
    )

    _body(_do_resume_session_tool("%5", {"session_id": "abc", "account": "b"}))

    assert resume.call_args.kwargs["account"] == "b"
    cmd = resume.call_args[0][1]
    assert "CLAUDE_CONFIG_DIR" not in cmd
    assert "--resume abc" in cmd


def test_resume_session_binds_nothing_when_the_default_account_is_emptiest(mocker):
    """An omitted account resolves through choose_launch, which names an id
    rather than passing None — but naming the DEFAULT must still bind no
    config dir, so the command stays byte-identical to the pre-accounts one."""
    from periscope import usage
    from periscope.channels import _do_resume_session_tool
    from periscope.launch_policy import Launch

    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "default", None, "")
    )
    resume = mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        return_value={
            "ok": True,
            "target": "resumes:3",
            "session": "resumes",
            "index": 3,
            "mode": "resume",
            "resumed_session_id": "abc",
        },
    )

    _body(_do_resume_session_tool("%5", {"session_id": "abc"}))

    assert resume.call_args.kwargs["account"] == "default"
    assert "CLAUDE_CONFIG_DIR" not in resume.call_args[0][1]


def test_spawn_workspace_id_tags_pane_track(fresh_activity_db, mocker):
    # workspace_id is now a TRACK id: the spawned pane must be tagged in
    # pane_tracks (not pane_workspaces).
    from periscope import activity, channels, tracks

    tk = tracks.create_track(name="Auth")
    # tmux() returns the spawned pane id from display-message #{pane_id}; mock it
    # to a stable %N so we can assert the tag landed on it.
    mocker.patch("periscope.channels.tmux", return_value="%77")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")

    res = _body(asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "workspace_id": tk["id"]})))

    assert res["ok"] is True
    assert res["workspace_id"] == tk["id"]
    # Tagged by the stamped @periscope_id (the stamp_new_window return).
    assert activity.get_pane_track("child99") == tk["id"]
    # The result names the FINAL track the spawn landed in — the roster group.
    assert res["track"] == {"id": tk["id"], "label": "Auth", "kind": "goal"}


def test_spawn_workspace_id_unknown_track_skips_tag(fresh_activity_db, mocker):
    from periscope import activity, channels

    mocker.patch("periscope.channels.tmux", return_value="%77")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")
    # The result's final-track resolve falls through the (skipped) tag to the
    # cwd default — keep it off real git.
    mocker.patch("periscope.git_pr.cached_git_state", return_value=None)

    res = _body(asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "workspace_id": "tk_nope"})))

    assert res["ok"] is True and res["workspace_id"] is None
    assert activity.get_pane_track("child99") is None


def test_spawn_anchored_tags_repo_default_track(fresh_activity_db, monkeypatch, mocker):
    # workspace="new" anchors the spawn to its cwd's worktree and tags the
    # spawned pane into the repo-default track for that repo.
    from periscope import activity, channels, open_ops, tracks

    monkeypatch.setattr(open_ops, "resolve_worktree_session", lambda cwd: ("proj-sess", {"repo": "/r"}))
    mocker.patch("periscope.channels.tmux", return_value="%77")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="parent11")
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.list_windows", return_value=[])
    place = mocker.patch.object(open_ops, "place_session_in_rail", return_value=None)

    res = _body(asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "cwd": "/r", "workspace": "new"})))

    assert res["ok"] is True
    # The spawned pane's session and pid, never the caller's.
    place.assert_called_once_with("proj-sess", {"repo": "/r"}, "child99")
    # repo_default_track keys the track id on the repo path; the tag keys on
    # the stamped @periscope_id.
    assert activity.get_pane_track("child99") == tracks.repo_default_track("/r")


def _mock_same_mode_spawn(mocker, parent_pid="parent11"):
    """Stub the spawn shell-outs for the "same"-mode tag-branch tests."""
    mocker.patch("periscope.channels.tmux", return_value="sess|/home/tom")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "3"))
    mocker.patch("periscope.channels.os.path.isdir", return_value=True)
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="child99")
    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value=parent_pid)
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.list_windows", return_value=[])
    mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))
    resolve = mocker.patch("periscope.channels.tracks.resolve_track_for_window", return_value="tk_caller")
    move = mocker.patch("periscope.channels.tracks.move_pane")
    return resolve, move


def test_spawn_same_inherits_callers_track_by_pid(mocker):
    """The "same" branch resolves the CALLER's track by its resolved pid (the
    re-keyed input contract — never the %N pane id) and tags the SPAWNED
    window's stamped pid into the result."""
    from periscope import channels, open_ops

    resolve, move = _mock_same_mode_spawn(mocker)
    place = mocker.patch.object(open_ops, "place_session_in_rail")

    res = asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    # First resolve is the caller's track (the tag); the result body triggers a
    # second resolve for the spawned pane's final track.
    assert resolve.call_args_list[0].args == ({"pid": "parent11", "cwd": "/home/tom"},)
    move.assert_called_once_with("child99", "tk_caller")
    assert _body(res)["track"]["id"] == "tk_caller"
    # A spawn into the caller's session nests under the caller's rail item: nothing to place.
    place.assert_not_called()


def test_spawn_same_vanished_caller_falls_to_cwd_default(mocker, caplog):
    """Empty parent_pid (caller vanished): resolve gets pid="" and falls
    through to the cwd's default, and the fallback is logged."""
    import logging

    from periscope import channels

    resolve, move = _mock_same_mode_spawn(mocker, parent_pid="")

    with caplog.at_level(logging.INFO, logger="periscope"):
        asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    assert resolve.call_args_list[0].args == ({"pid": "", "cwd": "/home/tom"},)
    move.assert_called_once_with("child99", "tk_caller")
    assert "caller pid unresolved" in caplog.text


def test_send_to_happy(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {"session": "s", "index": 2}))
    emit = mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))

    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "ab12", "message": "hi"})))

    emit.assert_awaited_once_with("%9", "hi")
    assert body["ok"] is True
    assert (body["handle"], body["pane_id"]) == ("ab12", "%9")
    # Queued, not delivered — see test_send_to_reports_queued_not_delivered.
    assert body["delivery"] == "queued"


def test_send_to_no_window(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("", "", {}))
    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "ab12", "message": "hi"})))
    assert body["ok"] is False and "no live window" in body["error"]


def test_send_to_not_attached(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {}))
    mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=False))
    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "ab12", "message": "hi"})))
    assert body["ok"] is False and "not attached" in body["error"]


def test_send_to_self_refused(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%1", {}))
    emit = mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))
    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "ab12", "message": "hi"})))
    assert body["ok"] is False and "own pane" in body["error"]
    emit.assert_not_awaited()


def test_send_to_missing_args(mocker):
    from periscope import channels

    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "", "message": "hi"})))
    assert body["ok"] is False and "handle" in body["error"]


def test_report_routes_to_spawner(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="child99")
    mocker.patch("periscope.channels.get_window", return_value={"spawned_by": "parent11"})
    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("parent11", "%2", {}))
    emit = mocker.patch("periscope.channels.emit_channel_event", new=AsyncMock(return_value=True))

    body = _body(asyncio.run(channels._do_report_tool("%9", {"message": "done"})))

    emit.assert_awaited_once_with("%2", "done")
    assert body == {"ok": True, "delivered_to": "parent11"}


def test_emit_channel_event_records_full_text_into_activity(fresh_activity_db):
    from periscope import activity, channels

    sess = AsyncMock()
    with _CHANNELS_LOCK:
        _MCP_SESSIONS["%5"] = sess
    body = "a long message periscope pushed into the pane " * 3
    sent = asyncio.run(channels.emit_channel_event("%5", body))
    assert sent is True
    sess._write_stream.send.assert_awaited_once()
    out = activity.events_for("%5", None, None)
    assert len(out) == 1
    assert out[0]["src"] == "channel"
    assert out[0]["kind"] == "message"
    assert out[0]["text"] == body  # untruncated


def test_emit_channel_event_unattached_records_nothing(fresh_activity_db):
    from periscope import activity, channels

    sent = asyncio.run(channels.emit_channel_event("%nope", "hi"))
    assert sent is False
    assert activity.events_for("%nope", None, None) == []


def test_report_without_a_spawner_surfaces_to_the_user(mocker):
    """No recorded spawner must not destroy the result. A pane whose
    provenance was lost (or that was hand-created) still has work to hand
    back — it lands as an alert on its own card instead."""
    from periscope import channels

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="child99")
    mocker.patch("periscope.channels.get_window", return_value={})  # no spawned_by
    alert = mocker.patch("periscope.channels._record_alert")
    body = _body(asyncio.run(channels._do_report_tool("%9", {"message": "done"})))
    assert body["ok"] is True
    assert body["delivered_to"] == "user"
    assert "no recorded spawner" in body["reason"]
    alert.assert_called_once_with("%9", "done", kind="done")


def test_report_to_an_exited_spawner_surfaces_to_the_user(mocker):
    """A lead that exits before its worker finishes is the NORM — leads
    delegate and quit. The worker's result must survive that."""
    from periscope import channels

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="child99")
    mocker.patch("periscope.channels.get_window", return_value={"spawned_by": "parent11"})
    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("", "", {}))
    alert = mocker.patch("periscope.channels._record_alert")
    body = _body(asyncio.run(channels._do_report_tool("%9", {"message": "done"})))
    assert body["ok"] is True
    assert body["delivered_to"] == "user"
    assert "no longer live" in body["reason"]
    alert.assert_called_once_with("%9", "done", kind="done")


def test_report_to_a_deaf_spawner_surfaces_to_the_user(mocker):
    """The spawner is live but was started without the channel flag, so the
    push would be discarded. Fall back rather than lose the report."""
    from periscope import channels

    mocker.patch("periscope.channels._resolve_pid_for_pane", return_value="child99")
    mocker.patch("periscope.channels.get_window", return_value={"spawned_by": "parent11"})
    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("parent11", "%2", {}))
    mocker.patch("periscope.channels.pane_channel_ready", return_value=False)
    alert = mocker.patch("periscope.channels._record_alert")
    body = _body(asyncio.run(channels._do_report_tool("%9", {"message": "done"})))
    assert body["ok"] is True
    assert body["delivered_to"] == "user"
    alert.assert_called_once_with("%9", "done", kind="done")


def test_list_claudes_filters_and_trims(mocker):
    from periscope import channels

    rows = [
        {"session": "s", "index": 1, "name": "lead", "cwd": "/a", "pane_id": "%2", "pid_raw": "p1"},
        {"session": "s", "index": 2, "name": "shell", "cwd": "/b", "pane_id": "%3", "pid_raw": "p2"},
    ]
    mocker.patch("periscope.channels.list_windows", return_value=rows)

    def _attach(ws, **kw):
        for w in ws:
            if "pid_raw" in w:
                w["pid"] = w.pop("pid_raw")

    mocker.patch("periscope.channels._attach_git_then_resolve_pids", side_effect=_attach)

    # capture returns the target so parse_pane can tell windows apart; agent
    # true only for the "s:1" pane. This exercises the real per-pane probe path.
    mocker.patch("periscope.tmux.capture", side_effect=lambda target, *a, **k: target)
    mocker.patch(
        "periscope.panes.parse_pane", side_effect=lambda content: {"agent": ("claude" if content == "s:1" else None)}
    )
    mocker.patch("periscope.activity.pane_status_lines", return_value={"%2": ("reviewing PR", 123, None)})
    mocker.patch("periscope.channels.channel_state_for", return_value={"attached": True})
    mocker.patch("periscope.channels.get_window", return_value={"spawned_by": "boss0"})
    mocker.patch(
        "periscope.git_pr.cached_git_signal",
        return_value={
            "toplevel": "/a",
            "head": "9eab154",
            "head_subject": "label status",
            "head_committed_at": 1700000000,
            "dirty": 6,
        },
    )
    # Untagged pid + mocked-out repo resolution → the LOOSE catchall, so the
    # exact-dict assertion stays hermetic (no real git run on the fake cwd).
    mocker.patch("periscope.git_pr.cached_git_state", return_value=None)

    body = _body(asyncio.run(channels._do_list_claudes_tool("%1", {})))

    assert body["ok"] is True
    # Caller pane %1 isn't in the window list, so the tool can't say who "you"
    # are — null, not a guess.
    assert body["you"] is None
    assert len(body["claudes"]) == 1
    c = body["claudes"][0]
    assert c == {
        "handle": "p1",
        "name": "lead",
        "session": "s",
        "cwd": "/a",
        "status_line_inferred": "reviewing PR",
        "attached": True,
        "spawned_by": "boss0",
        "head": "9eab154",
        "head_subject": "label status",
        "head_committed_at": 1700000000,
        "dirty": 6,
        "cwd_shared_with": [],
        "track": {"id": "loose", "label": "loose", "kind": "loose"},
        # None = no claude process resolved for the pane, so no assertion
        # either way about whether it registered the channel.
        "channel_ready": None,
    }
    assert "pane_id" not in c
    # The `_inferred` suffix is the entire P1 fix — a bare `status_line` reads
    # as the pane's own report and got a correctly-working worker interrupted.
    assert "status_line" not in c
    # `toplevel` backs cwd_shared_with; it is not itself part of the payload.
    assert "toplevel" not in c


def test_mark_shared_trees_pairs_panes_in_one_worktree():
    from periscope.channels import _mark_shared_trees

    rows = [{"handle": "a"}, {"handle": "b"}, {"handle": "c"}]
    out = _mark_shared_trees(rows, ["/w/one", "/w/one", "/w/two"])
    assert out[0]["cwd_shared_with"] == ["b"]
    assert out[1]["cwd_shared_with"] == ["a"]  # never lists itself
    assert out[2]["cwd_shared_with"] == []


def test_mark_shared_trees_groups_subdirs_of_one_tree():
    """Two panes in different subdirs of one worktree DO contend — grouping on
    raw cwd would have missed exactly the pair that collided."""
    from periscope.channels import _mark_shared_trees

    rows = [{"handle": "a"}, {"handle": "b"}]
    out = _mark_shared_trees(rows, ["/w/one", "/w/one"])
    assert out[0]["cwd_shared_with"] == ["b"]


def test_mark_shared_trees_ignores_unresolvable_trees():
    """An empty tree key must not collapse every such pane into one group."""
    from periscope.channels import _mark_shared_trees

    rows = [{"handle": "a"}, {"handle": "b"}]
    out = _mark_shared_trees(rows, ["", ""])
    assert out[0]["cwd_shared_with"] == []
    assert out[1]["cwd_shared_with"] == []


def test_list_claudes_non_git_cwd_has_null_signal(mocker):
    """A pane outside a repo must still list, with the git fields absent."""
    from periscope import channels

    rows = [{"session": "s", "index": 1, "name": "lead", "cwd": "/tmp", "pane_id": "%2", "pid_raw": "p1"}]
    mocker.patch("periscope.channels.list_windows", return_value=rows)
    mocker.patch(
        "periscope.channels._attach_git_then_resolve_pids",
        side_effect=lambda ws, **kw: [w.update(pid=w.pop("pid_raw")) for w in ws],
    )
    mocker.patch("periscope.tmux.capture", side_effect=lambda target, *a, **k: target)
    mocker.patch("periscope.panes.parse_pane", return_value={"agent": "claude"})
    mocker.patch("periscope.activity.pane_status_lines", return_value={})
    mocker.patch("periscope.channels.channel_state_for", return_value={"attached": True})
    mocker.patch("periscope.channels.get_window", return_value={})
    mocker.patch("periscope.git_pr.cached_git_signal", return_value=None)
    mocker.patch("periscope.git_pr.cached_git_state", return_value=None)

    body = _body(asyncio.run(channels._do_list_claudes_tool("%1", {})))

    c = body["claudes"][0]
    assert c["dirty"] is None and c["head"] is None


def _mock_list_claudes_roster(mocker):
    """Two-claude roster for the track tests: window A (%2/pa) and B (%3/pb),
    both parsing as claude, git state mocked out so an untagged pane falls
    deterministically to LOOSE instead of shelling git on a fake cwd."""
    from periscope import channels

    rows = [
        {"session": "s", "index": 1, "name": "lead", "cwd": "/a", "pane_id": "%2", "pid_raw": "pa"},
        {"session": "s", "index": 2, "name": "peer", "cwd": "/b", "pane_id": "%3", "pid_raw": "pb"},
    ]
    mocker.patch("periscope.channels.list_windows", return_value=rows)

    def _attach(ws, **kw):
        for w in ws:
            if "pid_raw" in w:
                w["pid"] = w.pop("pid_raw")

    mocker.patch("periscope.channels._attach_git_then_resolve_pids", side_effect=_attach)
    mocker.patch("periscope.tmux.capture", side_effect=lambda target, *a, **k: target)
    mocker.patch("periscope.panes.parse_pane", return_value={"agent": "claude"})
    mocker.patch("periscope.activity.pane_status_lines", return_value={})
    mocker.patch("periscope.channels.channel_state_for", return_value={"attached": True})
    mocker.patch("periscope.channels.get_window", return_value={})
    mocker.patch("periscope.git_pr.cached_git_signal", return_value=None)
    mocker.patch("periscope.git_pr.cached_git_state", return_value=None)
    return channels


def test_list_claudes_rows_carry_track_and_you(fresh_activity_db, mocker):
    """Each row carries its rail group; the response says who the CALLER is
    (handle + track) so `track: "mine"` and roster reasoning need no guessing."""
    from periscope import activity, tracks

    channels = _mock_list_claudes_roster(mocker)
    tk = tracks.create_track(name="Goal")
    activity.set_pane_track("pa", tk["id"])

    body = _body(asyncio.run(channels._do_list_claudes_tool("%2", {})))

    assert body["ok"] is True
    by_handle = {c["handle"]: c for c in body["claudes"]}
    assert by_handle["pa"]["track"] == {"id": tk["id"], "label": "Goal", "kind": "goal"}
    # Untagged, non-git cwd → the LOOSE bucket, surfaced as a full track dict
    # so same-track comparisons never need a null-guard.
    assert by_handle["pb"]["track"] == {"id": "loose", "label": "loose", "kind": "loose"}
    assert body["you"] == {"handle": "pa", "track": {"id": tk["id"], "label": "Goal", "kind": "goal"}}


def test_list_claudes_track_mine_filters(fresh_activity_db, mocker):
    from periscope import activity, tracks

    channels = _mock_list_claudes_roster(mocker)
    tk = tracks.create_track(name="Goal")
    activity.set_pane_track("pa", tk["id"])

    body = _body(asyncio.run(channels._do_list_claudes_tool("%2", {"track": "mine"})))

    assert body["ok"] is True
    assert [c["handle"] for c in body["claudes"]] == ["pa"]


def test_list_claudes_track_explicit_id_filters(fresh_activity_db, mocker):
    """An explicit track id filters regardless of which track the caller is in."""
    from periscope import activity, tracks

    channels = _mock_list_claudes_roster(mocker)
    tk = tracks.create_track(name="Goal")
    activity.set_pane_track("pa", tk["id"])

    body = _body(asyncio.run(channels._do_list_claudes_tool("%3", {"track": tk["id"]})))

    assert body["ok"] is True
    assert [c["handle"] for c in body["claudes"]] == ["pa"]
    assert body["you"]["handle"] == "pb"
    assert body["you"]["track"]["kind"] == "loose"


def test_list_claudes_track_mine_refused_without_you(fresh_activity_db, mocker):
    """Only the active pane per window is visible to list_windows — a caller in
    a background split pane can't resolve itself, so "mine" must refuse loudly
    instead of silently returning everything (or nothing)."""
    channels = _mock_list_claudes_roster(mocker)

    body = _body(asyncio.run(channels._do_list_claudes_tool("%9", {"track": "mine"})))

    assert body["ok"] is False
    assert "cannot resolve your own pane" in body["error"]
    assert "without the track filter" in body["error"]


def _peek_msgs(mocker, msgs):
    """Wire a peek call down to `msgs` as the pane's parsed transcript."""
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {}))
    mocker.patch("periscope.turns.session_id_for_pane", return_value="sess-abc")
    mocker.patch("periscope.turns.jsonl_for_session", return_value="/x/sess-abc.jsonl")
    mocker.patch("periscope.turns.messages_from_jsonl", return_value=msgs)
    return channels


def test_peek_happy_defaults_to_summary(mocker):
    msgs = [{"role": "user", "ts_ms": i, "text": str(i)} for i in range(30)]
    channels = _peek_msgs(mocker, msgs)

    body = _body(channels._do_peek_tool("%1", {"handle": "ab12"}))

    assert body["ok"] is True and body["handle"] == "ab12"
    assert body["detail"] == "summary"
    assert len(body["turns"]) == channels._PEEK_DEFAULT_LIMIT
    assert body["turns"][-1]["text"] == "29"


def test_peek_summary_drops_tool_inputs_and_results(mocker):
    """The 52KB payload was tool inputs + results inlined on every turn."""
    msgs = [
        {
            "role": "assistant",
            "ts_ms": 1,
            "text": "reading",
            "tool_uses": [{"id": "t1", "name": "Read", "input": {"file_path": "/a/b.rs"}, "result": "x" * 50_000}],
        }
    ]
    channels = _peek_msgs(mocker, msgs)

    body = _body(channels._do_peek_tool("%1", {"handle": "ab12"}))

    tool = body["turns"][0]["tools"][0]
    assert tool == {"name": "Read", "summary": "/a/b.rs"}
    assert "x" * 50_000 not in json.dumps(body)


def test_peek_full_detail_keeps_raw_turns(mocker):
    msgs = [
        {
            "role": "assistant",
            "ts_ms": 1,
            "text": "hi",
            "tool_uses": [{"id": "t1", "name": "Read", "input": {"file_path": "/a/b.rs"}, "result": "body"}],
        }
    ]
    channels = _peek_msgs(mocker, msgs)

    body = _body(channels._do_peek_tool("%1", {"handle": "ab12", "detail": "full"}))

    assert body["detail"] == "full"
    assert body["turns"][0]["tool_uses"][0]["result"] == "body"


def test_peek_limit_is_honoured_and_clamped(mocker):
    msgs = [{"role": "user", "ts_ms": i, "text": str(i)} for i in range(30)]
    channels = _peek_msgs(mocker, msgs)

    body = _body(channels._do_peek_tool("%1", {"handle": "ab12", "limit": 3}))
    assert [t["text"] for t in body["turns"]] == ["27", "28", "29"]

    # Clamped up from 0 and down from absurd, never empty and never unbounded.
    body = _body(channels._do_peek_tool("%1", {"handle": "ab12", "limit": 0}))
    assert len(body["turns"]) == 1
    body = _body(channels._do_peek_tool("%1", {"handle": "ab12", "limit": 99_999}))
    assert len(body["turns"]) == 30


def test_peek_rejects_bad_detail(mocker):
    channels = _peek_msgs(mocker, [])
    body = _body(channels._do_peek_tool("%1", {"handle": "ab12", "detail": "brief"}))
    assert body["ok"] is False and "summary" in body["error"]


def test_peek_no_session_refuses_without_transcript_read(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {}))
    mocker.patch("periscope.turns.session_id_for_pane", return_value=None)
    jsonl = mocker.patch("periscope.turns.jsonl_for_session")
    msgs = mocker.patch("periscope.turns.messages_from_jsonl")

    body = _body(channels._do_peek_tool("%1", {"handle": "ab12"}))

    assert body["ok"] is False and "no recorded session" in body["error"]
    jsonl.assert_not_called()  # the cwd-collision footgun is unreachable
    msgs.assert_not_called()


def test_peek_no_window(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("", "", {}))
    body = _body(channels._do_peek_tool("%1", {"handle": "ab12"}))
    assert body["ok"] is False and "no live window" in body["error"]


def test_terminate_happy(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {"session": "s", "index": 4}))
    mut = mocker.patch("periscope.channels._tmux_mutate", return_value=(True, ""))
    body = _body(channels._do_terminate_tool("%1", {"handle": "ab12"}))
    mut.assert_called_once_with("kill-window", "-t", "s:4")
    assert body == {"ok": True, "terminated": "ab12"}


def test_terminate_self_refused(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%1", {"session": "s", "index": 4}))
    mut = mocker.patch("periscope.channels._tmux_mutate")
    body = _body(channels._do_terminate_tool("%1", {"handle": "ab12"}))
    assert body["ok"] is False and "own pane" in body["error"]
    mut.assert_not_called()


def test_terminate_no_window(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("", "", {}))
    body = _body(channels._do_terminate_tool("%1", {"handle": "ab12"}))
    assert body["ok"] is False and "no live window" in body["error"]


def test_terminate_mutate_failure(mocker):
    from periscope import channels

    mocker.patch("periscope.channels._resolve_window_by_pid", return_value=("ab12", "%9", {"session": "s", "index": 4}))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(False, "no such window"))
    body = _body(channels._do_terminate_tool("%1", {"handle": "ab12"}))
    assert body["ok"] is False and body["error"] == "no such window"


# --- commander identity ---


def test_is_commander_checks_the_cmdr_prefix():
    from periscope import channels

    # prefix-only: the cmdr handle is a self-asserted token (owner-only socket);
    # it is NOT claude's session id, so there's no jobs-table cross-check.
    assert channels.is_commander("%3") is False
    assert channels.is_commander("") is False
    assert channels.is_commander("cmdr:anything") is True
    assert channels.is_commander("cmdr:7f3a9b21") is True


def test_list_workspaces_tool_returns_ids_and_live_counts(clean_state, fresh_activity_db, mocker):
    # list_workspaces lists TRACKS now (response key stays `workspaces`).
    from periscope import activity, tracks
    from periscope.channels import _do_list_workspaces_tool

    tk = tracks.create_track(name="Auth", repo="/d/fdy")
    # Tags key on the @periscope_id; liveness intersects live windows' pid_raw.
    activity.set_pane_track("aaaa0001", tk["id"])
    activity.set_pane_track("aaaa0099", tk["id"])  # dead pane — excluded from count
    mocker.patch("periscope.channels.list_windows", return_value=[{"pane_id": "%1", "pid_raw": "aaaa0001"}])
    r = _body(_do_list_workspaces_tool("%1", {}))
    assert r["ok"] is True
    rows = {w["id"]: w for w in r["workspaces"]}
    assert tracks.LOOSE_KEY not in rows
    assert tk["id"] in rows
    assert rows[tk["id"]]["name"] == "Auth"
    assert rows[tk["id"]]["base_repo"] == "/d/fdy"  # track.repo mapped to base_repo
    assert rows[tk["id"]]["tagged_tabs"] == 1  # aaaa0099 dead, not counted


def test_list_workspaces_tool_excludes_archived(clean_state, fresh_activity_db, mocker):
    from periscope import activity, tracks
    from periscope.channels import _do_list_workspaces_tool

    tk = tracks.create_track(name="Gone")
    activity.archive_track(tk["id"], ts=1)
    mocker.patch("periscope.channels.list_windows", return_value=[])
    r = _body(_do_list_workspaces_tool("%1", {}))
    assert all(w["id"] != tk["id"] for w in r["workspaces"])


def test_create_workspace_tool(fresh_activity_db):
    # create_workspace now creates a TRACK (response key stays `workspace_id`).
    from periscope import activity, channels

    res = channels._do_create_workspace_tool("%1", {"name": "x", "base_repo": "/r"})
    body = _body(res)
    assert body["ok"] is True and body["name"] == "x"
    row = activity.get_track(body["workspace_id"])
    assert row is not None and row["name"] == "x" and row["repo"] == "/r"


def test_open_tool_dispatches_path(monkeypatch):
    from periscope import channels, open_ops

    seen = {}

    def fake_open(desc):
        seen["desc"] = desc

        class R:
            tmux_session = "s"
            repo = "/r"
            claude_pid = "@1"
            claude_pane_id = "%2"
            ui = {}

        return R()

    monkeypatch.setattr(open_ops, "open_target", fake_open)
    res = channels._do_open_tool("%1", {"path": "/r"})
    body = _body(res)
    assert body["ok"] is True and isinstance(seen["desc"], open_ops.PathTarget)


def test_open_tool_bad_args(monkeypatch):
    from periscope import channels

    res = channels._do_open_tool("%1", {})  # none of path|repo+branch|repo+pr
    assert _body(res)["ok"] is False


def test_catalog_tool(monkeypatch):
    from periscope import channels, open_ops

    monkeypatch.setattr(open_ops, "build_catalog", lambda: {"repos": [], "worktrees": []})
    res = channels._do_catalog_tool("%1", {})
    assert _body(res)["ok"] is True


def test_spawn_claude_auto_picks_the_emptiest_account(mocker):
    """Omitting `account` means "wherever there is room", not "default".

    A spawning Claude cannot see either subscription's limits; the second
    account exists so work lands where the first has none left.
    """
    from periscope import channels, usage

    cap = _mock_spawn_plumbing(mocker)
    from periscope.launch_policy import Launch

    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    args = _created_call(cap)
    env = [a for a in args if str(a).startswith("CLAUDE_CONFIG_DIR=")]
    assert env and env[0].endswith(".claude-b"), args


def test_spawn_claude_without_model_honours_the_header_pin(mocker):
    """MCP spawns never see client prefs — the pin is a server setting so a
    lead's workers land on the pinned model too."""
    from periscope import channels, store

    cap = _mock_spawn_plumbing(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_model": "sonnet"})

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    assert "ANTHROPIC_MODEL=sonnet" in [str(a) for a in _created_call(cap)]


def test_spawn_claude_honours_the_effort_pin(mocker):
    """A lead's workers land at the pinned effort too — the pin is a server
    setting precisely because MCP spawns never see client prefs."""
    from periscope import channels, store

    cap = _mock_spawn_plumbing(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_effort": "high"})

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    sent = [c.args for c in channels.tmux.call_args_list if c.args[:1] == ("send-keys",)]
    assert any(str(a).endswith("--effort high") for args in sent for a in args), sent
    assert not any("CLAUDE_CODE_EFFORT_LEVEL" in str(a) for a in _created_call(cap))


def test_spawn_claude_explicit_model_overrides_the_pin(mocker):
    from periscope import channels, store

    cap = _mock_spawn_plumbing(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_model": "sonnet"})

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "model": "opus"}))

    assert "ANTHROPIC_MODEL=opus" in [str(a) for a in _created_call(cap)]


def test_spawn_claude_explicit_account_overrides_the_auto_pick(mocker):
    from periscope import channels, usage

    cap = _mock_spawn_plumbing(mocker)
    from periscope.launch_policy import Launch

    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go", "account": "default"}))

    assert not any(str(a).startswith("CLAUDE_CONFIG_DIR=") for a in _created_call(cap))


def test_resume_session_auto_picks_the_emptiest_account(mocker):
    """Resuming is a Claude launch like any other: with no account named it
    should land where there is room, not on the exhausted default."""
    from periscope import channels, usage

    seen = {}
    from periscope.launch_policy import Launch

    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )
    mocker.patch.object(channels, "_resolve_window_by_pid", return_value=None, create=True)
    mocker.patch(
        "periscope.routes.sessions._window_new_resume",
        side_effect=lambda *a, **kw: seen.update(kw) or {"target": "resumes:1"},
    )

    channels._do_resume_session_tool("%1", {"session_id": "sid-1"})

    assert seen.get("account") == "b"


# --- MCP session registry: reconnect must not be evicted by its predecessor ---


def test_connection_teardown_does_not_evict_a_successor_session(mocker):
    """The shim reconnects on the SAME pane after a periscope restart, so two
    connections briefly overlap. The dying one must deregister only the session
    it registered — an unconditional pop evicts the live successor, and the
    pane then reads attached=False while its Claude is in fact connected, so
    every inbound push (send_to, report, provenance) is refused.
    """
    import asyncio
    import json
    from unittest.mock import AsyncMock

    from periscope import channels

    old_sess, new_sess = object(), object()

    async def fake_run(reader, writer, pane, registered=None):
        # Connection A registers itself...
        with channels._CHANNELS_LOCK:
            channels._MCP_SESSIONS[pane] = old_sess
            if registered is not None:
                registered["sess"] = old_sess
        # ...then the shim reconnects and connection B replaces it, before
        # A's teardown runs.
        with channels._CHANNELS_LOCK:
            channels._MCP_SESSIONS[pane] = new_sess

    mocker.patch.object(channels, "_run_mcp_for_pane", side_effect=fake_run)
    reader, writer = mocker.MagicMock(), mocker.MagicMock()
    reader.readline = AsyncMock(return_value=(json.dumps({"pane": "%7"}) + "\n").encode())
    writer.wait_closed = AsyncMock()

    channels._MCP_SESSIONS.pop("%7", None)
    try:
        asyncio.run(channels._handle_mcp_connection(reader, writer))
        assert channels._MCP_SESSIONS.get("%7") is new_sess, "predecessor's teardown evicted the live successor session"
    finally:
        channels._MCP_SESSIONS.pop("%7", None)


def test_connection_teardown_deregisters_its_own_session(mocker):
    """The normal case still cleans up: when no successor replaced it, the
    connection's own session is removed so `attached` goes false."""
    import asyncio
    import json
    from unittest.mock import AsyncMock

    from periscope import channels

    sess = object()

    async def fake_run(reader, writer, pane, registered=None):
        with channels._CHANNELS_LOCK:
            channels._MCP_SESSIONS[pane] = sess
            if registered is not None:
                registered["sess"] = sess

    mocker.patch.object(channels, "_run_mcp_for_pane", side_effect=fake_run)
    reader, writer = mocker.MagicMock(), mocker.MagicMock()
    reader.readline = AsyncMock(return_value=(json.dumps({"pane": "%8"}) + "\n").encode())
    writer.wait_closed = AsyncMock()

    channels._MCP_SESSIONS.pop("%8", None)
    try:
        asyncio.run(channels._handle_mcp_connection(reader, writer))
        assert "%8" not in channels._MCP_SESSIONS
    finally:
        channels._MCP_SESSIONS.pop("%8", None)


# --- delivery refuses a target that cannot receive pushes ---


def test_deliver_refuses_a_flagless_target_instead_of_reporting_success(mocker):
    """A Claude started without the channel flag accepts the push and discards
    it, so `{"ok": true}` is a lie the sender acts on — it waits for a reply
    that can never come. Refuse before sending, and never emit."""
    import asyncio
    from unittest.mock import AsyncMock

    from periscope import channels

    mocker.patch.object(channels, "pane_channel_ready", return_value=False)
    emit = mocker.patch.object(channels, "emit_channel_event", new=AsyncMock(return_value=True))

    body = asyncio.run(channels._deliver("%9", "hello", "%1"))
    assert body["ok"] is False
    assert "FRESH shell" in body["error"]
    emit.assert_not_awaited()


def test_deliver_sends_when_the_target_is_channel_ready(mocker):
    """Ready target: unchanged behaviour."""
    import asyncio
    from unittest.mock import AsyncMock

    from periscope import channels

    mocker.patch.object(channels, "pane_channel_ready", return_value=True)
    emit = mocker.patch.object(channels, "emit_channel_event", new=AsyncMock(return_value=True))

    assert asyncio.run(channels._deliver("%9", "hello", "%1")) == {"ok": True}
    emit.assert_awaited_once()


def test_deliver_still_sends_when_readiness_is_unknown(mocker):
    """None means we couldn't resolve a claude for the pane — that is not
    evidence of deafness, so it must not become a refusal (a commander handle
    has no pane process at all)."""
    import asyncio
    from unittest.mock import AsyncMock

    from periscope import channels

    mocker.patch.object(channels, "pane_channel_ready", return_value=None)
    emit = mocker.patch.object(channels, "emit_channel_event", new=AsyncMock(return_value=True))

    assert asyncio.run(channels._deliver("%9", "hello", "%1")) == {"ok": True}
    emit.assert_awaited_once()


def test_stale_handle_error_names_the_recovery():
    """The bare 'no live window' was read as 'the agent is dead'."""
    from periscope import channels

    msg = channels._stale_handle_error("3dc7686a")
    assert "NOT that the pane exited" in msg
    assert "list_claudes" in msg and "peek" in msg


# --- peek surfaces delivered channel pushes (the delivery receipt) ---


def _write_jsonl(tmp_path, rows):
    import json

    p = tmp_path / "sess.jsonl"
    p.write_text("\n".join(json.dumps(r) for r in rows))
    return p


def test_channel_messages_from_jsonl_extracts_only_periscope_blocks(tmp_path):
    """A delivered push is a meta user turn opening with the channel marker.
    Ordinary meta turns and normal turns must not be mistaken for one."""
    from periscope.turns import channel_messages_from_jsonl

    p = _write_jsonl(
        tmp_path,
        [
            {
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-08-03T10:00:00.000Z",
                "isMeta": True,
                "message": {"role": "user", "content": '<channel source="periscope" kind="message">\nping'},
            },
            {
                "type": "user",
                "uuid": "u2",
                "timestamp": "2026-08-03T10:00:01.000Z",
                "isMeta": True,
                "message": {"role": "user", "content": "<system-reminder>noise"},
            },
            {
                "type": "user",
                "uuid": "u3",
                "timestamp": "2026-08-03T10:00:02.000Z",
                "message": {"role": "user", "content": "a real user turn"},
            },
        ],
    )
    out = channel_messages_from_jsonl(str(p))
    assert [m["uuid"] for m in out] == ["u1"]
    assert out[0]["role"] == "channel"
    assert "ping" in out[0]["text"]


def test_peek_surfaces_channel_messages_merged_in_time_order(mocker, tmp_path):
    """messages_from_jsonl drops every isMeta event, so a delivered push was
    invisible to the exact tool reached for to confirm delivery — a sender read
    that as 'my message vanished' and re-sent the same directive four times."""
    from periscope import channels

    p = _write_jsonl(
        tmp_path,
        [
            {
                "type": "user",
                "uuid": "u0",
                "timestamp": "2026-08-03T10:00:00.000Z",
                "message": {"role": "user", "content": "earlier real turn"},
            },
            {
                "type": "user",
                "uuid": "c1",
                "timestamp": "2026-08-03T10:00:05.000Z",
                "isMeta": True,
                "message": {"role": "user", "content": '<channel source="periscope" kind="message">\nthe brief'},
            },
        ],
    )
    mocker.patch.object(channels, "_resolve_window_by_pid", return_value=("h1", "%5", {}))
    mocker.patch("periscope.turns.session_id_for_pane", return_value="sess")
    mocker.patch("periscope.turns.jsonl_for_session", return_value=p)

    body = _body(channels._do_peek_tool("%1", {"handle": "h1", "detail": "full"}))
    assert body["ok"] is True
    assert body["channel_messages_seen"] == 1
    roles = [t["role"] for t in body["turns"]]
    assert "channel" in roles, f"channel push missing from peek: {roles}"
    # Time order: the real turn precedes the push that followed it.
    assert roles.index("user") < roles.index("channel")


def test_send_to_reports_queued_not_delivered(mocker):
    """ok:true was read as delivered-and-read. It means queued — the recipient
    surfaces it on its next turn."""
    import asyncio
    from unittest.mock import AsyncMock

    from periscope import channels

    mocker.patch.object(channels, "_resolve_window_by_pid", return_value=("h1", "%5", {}))
    mocker.patch.object(channels, "pane_channel_ready", return_value=True)
    mocker.patch.object(channels, "emit_channel_event", new=AsyncMock(return_value=True))
    body = _body(asyncio.run(channels._do_send_to_tool("%1", {"handle": "h1", "message": "x"})))
    assert body["ok"] is True
    assert body["delivery"] == "queued"
    assert "peek" in body["verify"]


def test_spawn_claude_sets_the_model_the_chooser_picked(mocker):
    from periscope import channels, usage
    from periscope.launch_policy import Launch

    cap = _mock_spawn_plumbing(mocker)
    mocker.patch.object(usage, "choose_launch", return_value=Launch("b", "opus[1m]", "b · fable walled"))

    asyncio.run(channels._do_spawn_claude_tool("%1", {"prompt": "go"}))

    args = _created_call(cap)
    assert "ANTHROPIC_MODEL=opus[1m]" in args


def test_spawn_claude_with_prompt_pastes_and_tags(mocker, bracketed_paste, tmux_checked):
    import uuid

    from periscope import channels, usage
    from periscope.launch_policy import Launch

    mocker.patch.object(usage, "choose_launch", return_value=Launch("b", None, ""))

    tmux = mocker.patch("periscope.channels.tmux", return_value="%9")
    mocker.patch("periscope.channels._run", return_value=(0, ""))  # has-session ok
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "4"))
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="kid42")
    mocker.patch("periscope.channels.set_window_fields")
    move = mocker.patch("periscope.channels.tracks.move_pane")

    out = asyncio.run(channels.spawn_claude_with_prompt("/tmp/wt", "/dev/repo", "do the thing", session="sess"))

    sid = out.pop("session_id")
    assert str(uuid.UUID(sid)) == sid
    assert out == {
        "target": "sess:4",
        "session": "sess",
        "index": 4,
        "pid": "kid42",
        "pane_id": "%9",
        "account": "b",
    }
    # The claude command line starts the session the spawn reports.
    claude_lines = [c.args[3] for c in tmux.call_args_list if c.args[0] == "send-keys" and len(c.args) == 5]
    assert len(claude_lines) == 1 and f"--session-id {sid}" in claude_lines[0]
    bracketed_paste.assert_called_once_with("sess:4", "do the thing")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "sess:4", "Enter")]
    move.assert_called_once_with("kid42", "/dev/repo")


_PROMPT_STEPS = ["load-buffer", "paste-buffer", "send-keys"]


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find window: 4\n"), "can't find window: 4"),
        (subprocess.TimeoutExpired(["tmux"], 5), "timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
@pytest.mark.parametrize("command", _PROMPT_STEPS)
def test_spawn_claude_with_prompt_kills_the_window_when_the_prompt_is_not_delivered(
    mocker, bracketed_paste, tmux_checked, command, failure, error
):
    # A Claude whose prompt was not submitted must not stay behind a spawn its caller reports as failed.
    from periscope import channels, tmux, usage
    from periscope.launch_policy import Launch

    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    mocker.patch("periscope.channels.tmux", return_value="%9")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "4"))
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    stamp = mocker.patch("periscope.channels.stamp_new_window")
    # The real load, paste, Enter and kill, over a tmux that fails `command`.
    bracketed_paste.side_effect = tmux.bracketed_paste
    tmux_checked.side_effect = tmux._tmux_checked
    ran = []

    def run(argv, **kwargs):
        ran.append(next(step for step in (*_PROMPT_STEPS, "kill-window") if step in argv))
        if command not in argv:
            return subprocess.CompletedProcess(argv, 0, "", "")
        if isinstance(failure, Exception):
            raise failure
        return failure

    mocker.patch("periscope.tmux.subprocess.run", side_effect=run)

    with pytest.raises(channels.SpawnFailed, match=f"tmux {command} failed: {error}"):
        asyncio.run(channels.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))
    # Nothing between the failed step and the kill.
    assert ran == [*_PROMPT_STEPS[: _PROMPT_STEPS.index(command) + 1], "kill-window"]
    assert tmux_checked.call_args.args == ("kill-window", "-t", "sess:4")
    stamp.assert_not_called()


@pytest.mark.parametrize(
    ("kill", "why"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find window: 4\n"), "can't find window: 4"),
        (subprocess.TimeoutExpired(["tmux", "kill-window"], 5), "timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
def test_spawn_claude_with_prompt_raises_spawn_failed_when_the_kill_fails_too(
    mocker, bracketed_paste, tmux_checked, caplog, kill, why
):
    # The route maps only SpawnFailed to 502: any other error is a bare 500.
    import logging

    from periscope import channels, tmux, usage
    from periscope.launch_policy import Launch

    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    mocker.patch("periscope.channels.tmux", return_value="%9")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "4"))
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    bracketed_paste.side_effect = RuntimeError("tmux load-buffer failed: timed out after 5 s")
    # The real kill, over a tmux that fails it: the only subprocess this path runs.
    tmux_checked.side_effect = tmux._tmux_checked
    mocker.patch("periscope.tmux.subprocess.run", side_effect=[kill])

    with caplog.at_level(logging.WARNING, logger="periscope"), pytest.raises(channels.SpawnFailed, match="load-buffer"):
        asyncio.run(channels.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))
    assert f"sess:4 keeps an agent after a failed prompt: tmux kill-window failed: {why}" in caplog.text


def test_spawn_claude_with_prompt_skips_track_when_none(mocker):
    from periscope import channels, usage
    from periscope.launch_policy import Launch

    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))

    mocker.patch("periscope.channels.tmux", return_value="%9")
    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "4"))
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="kid42")
    mocker.patch("periscope.channels.set_window_fields")
    move = mocker.patch("periscope.channels.tracks.move_pane")

    asyncio.run(channels.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))
    move.assert_not_called()


def test_spawn_claude_with_prompt_raises_on_tmux_failure(mocker):
    from periscope import channels, usage
    from periscope.launch_policy import Launch

    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))

    mocker.patch("periscope.channels._run", return_value=(0, ""))
    mocker.patch("periscope.channels._tmux_mutate", return_value=(False, "boom"))
    with pytest.raises(channels.SpawnFailed, match="boom"):
        asyncio.run(channels.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))


_AGY_SCREENS = Path(__file__).parent / "fixtures" / "antigravity"


def _mock_agy_spawn(mocker, *screens: str):
    """tmux for an agy spawn in window @7, sess:4 (pane %9, shell pid 4242), whose pane shows `screens` (fixture
    names under fixtures/antigravity) in turn, then the last one. Answers the tmux mock."""
    shown = [(_AGY_SCREENS / f"{s}.txt").read_text() for s in screens]
    mocker.patch(
        "periscope.channels._plain_pane_snapshot", side_effect=lambda _: shown.pop(0) if len(shown) > 1 else shown[0]
    )
    answers = {"#{pane_pid}": "4242", "#{window_id}": "@7", "#{window_index}": "4"}
    tmux = mocker.patch("periscope.channels.tmux", side_effect=lambda *a: answers.get(a[-1], "%9"))
    mocker.patch("periscope.channels._run", return_value=(0, ""))  # has-session ok
    mocker.patch("periscope.channels._tmux_mutate", return_value=(True, "4"))
    mocker.patch("periscope.channels.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.channels.note_focus")
    mocker.patch("periscope.channels.note_action")
    mocker.patch("periscope.channels.stamp_new_window", return_value="kid42")
    mocker.patch("periscope.channels.set_window_fields")
    mocker.patch("periscope.channels.tracks.move_pane")
    return tmux


def test_spawn_antigravity_with_prompt_pastes_once_the_composer_shows(mocker, bracketed_paste, tmux_checked):
    from periscope import agent_processes, channels

    tmux = _mock_agy_spawn(mocker, "1.5.24/login", "1.6.1/idle")
    sid = "9c1c308f-2e51-4796-86de-d7e118ff8749"
    conversation = mocker.patch.object(agent_processes, "antigravity_conversation", side_effect=[None, sid])

    out = asyncio.run(
        channels.spawn_antigravity_with_prompt("/tmp/wt", "/dev/repo", "one\ntwo", session="sess", trusted=False)
    )

    assert out == {
        "target": "sess:4",
        "session": "sess",
        "index": 4,
        "pid": "kid42",
        "pane_id": "%9",
        "session_id": sid,
        "account": None,
    }
    # The command line holds no prompt: resurrect reads it.
    assert [c.args for c in tmux.call_args_list if c.args[0] == "send-keys"] == [
        ("send-keys", "-t", "@7", "agy", "Enter")
    ]
    bracketed_paste.assert_called_once_with("@7", "one\ntwo")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    conversation.assert_called_with(4242)


def test_a_trusted_agy_trusts_its_folder_for_this_run(mocker, monkeypatch):
    from periscope import agent_processes, channels

    tmux = _mock_agy_spawn(mocker, "1.6.1/idle")
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(channels, "AGY_CONVERSATION_WAIT_S", 0.0)

    asyncio.run(channels.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=True))

    assert [c.args for c in tmux.call_args_list if c.args[0] == "send-keys"] == [
        ("send-keys", "-t", "@7", """agy --settings '{"trustedWorkspaces": ["/tmp/wt"]}'""", "Enter")
    ]


def test_an_agy_window_renumbered_during_the_wait_keeps_its_keys(mocker, monkeypatch, bracketed_paste, tmux_checked):
    # renumber-windows moved agy from sess:4 to sess:3 while it signed in: keys go by window id, and the answer
    # names the new index.
    from periscope import agent_processes, channels

    tmux = _mock_agy_spawn(mocker, "1.6.1/idle")
    moved = {"#{pane_pid}": "4242", "#{window_id}": "@7", "#{window_index}": "3"}
    tmux.side_effect = lambda *a: moved.get(a[-1], "%9")
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(channels, "AGY_CONVERSATION_WAIT_S", 0.0)

    out = asyncio.run(channels.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))

    assert (out["target"], out["index"]) == ("sess:3", 3)
    assert {c.args[2] for c in tmux.call_args_list if c.args[0] == "send-keys"} == {"@7"}
    bracketed_paste.assert_called_once_with("@7", "go")
    channels.stamp_new_window.assert_called_once_with("sess:3")


def test_an_agy_that_opens_no_conversation_in_time_answers_no_session(mocker, monkeypatch):
    from periscope import agent_processes, channels

    _mock_agy_spawn(mocker, "1.6.1/idle")
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(channels, "AGY_CONVERSATION_WAIT_S", 0.0)

    out = asyncio.run(channels.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))

    assert out["session_id"] is None and out["pid"] == "kid42"


def test_an_agy_with_no_composer_gets_no_key_and_is_closed(mocker, monkeypatch, bracketed_paste, tmux_checked):
    # agy's folder-trust dialog would take the Enter as "Yes, I trust this folder".
    from periscope import channels

    _mock_agy_spawn(mocker, "1.6.1/trust")
    monkeypatch.setattr(channels, "AGY_COMPOSER_WAIT_S", 0.0)

    with pytest.raises(channels.SpawnFailed, match="no composer"):
        asyncio.run(channels.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))
    bracketed_paste.assert_not_called()
    assert [c.args for c in tmux_checked.call_args_list] == [("kill-window", "-t", "@7")]
