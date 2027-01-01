"""Tests for GET /api/state — the big aggregator."""

import time
from types import SimpleNamespace

import pytest


def _patch(mocker, name, **kwargs):
    for prefix in (f"periscope.routes.state.{name}", f"server.{name}"):
        try:
            return mocker.patch(prefix, **kwargs)
        except (AttributeError, ModuleNotFoundError):
            continue
    return None


def test_state_empty(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    r = client.get("/api/state")
    assert r.status_code == 200
    body = r.json()
    assert body["windows"] == []
    assert "ts" in body
    assert "usage" in body


def test_state_estimates_usage_from_transcripts_only_without_live_plan_usage(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    estimate = _patch(mocker, "cached_claude_usage", return_value={"available": True, "messages": 3})
    dead = {"available": False}
    live = {"available": True, "meters": {"week_all": {"percent": 5}}}

    _patch(mocker, "cached_plan_usage", return_value={"default": live, "b": dead})
    assert client.get("/api/state").json()["usage"] == {"available": False}
    estimate.assert_not_called()

    _patch(mocker, "cached_plan_usage", return_value={"default": dead, "b": dead})
    assert client.get("/api/state").json()["usage"] == {"available": True, "messages": 3}


def test_state_offers_only_the_agents_a_pane_can_run(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    mocker.patch("periscope.config.codex_exec", return_value="codex")
    found = {"claude": "/opt/bin/claude", "agy": "/opt/bin/agy"}
    mocker.patch("periscope.session_status.pane_which", side_effect=found.get)

    r = client.get("/api/state")

    assert r.json()["installed_agents"] == ["claude", "antigravity"]


def test_state_with_window(client, mocker, clean_state):
    fake_windows = [
        {
            "session": "main",
            "index": 0,
            "name": "x",
            "active": True,
            "cwd": "/tmp",
            "pid_raw": "",
            "pane_id": "%7",
            "pid": "abc123",
        },
    ]
    _patch(mocker, "list_windows", return_value=fake_windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "capture", return_value="$ ls\n")
    _patch(mocker, "parse_pane", return_value={"agent": None, "spinner": None, "state": "shell"})
    _patch(mocker, "cached_git_state", return_value={"branch": "main"})
    _patch(mocker, "cached_pr_state", return_value={"pr": None})
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value={"%7", "%8"})
    gc = _patch(mocker, "_channel_gc")

    r = client.get("/api/state")
    assert r.status_code == 200
    # GC keys on the FULL live-pane set (which includes a split window's
    # background %8), not just the active-pane-per-window %7.
    gc.assert_called_once_with({"%7", "%8"}, mocker.ANY)
    body = r.json()
    assert len(body["windows"]) == 1
    w = body["windows"][0]
    assert w["session"] == "main"
    assert w["index"] == 0
    assert w["target"] == "main:0"
    assert w["state"] == "shell"


def test_state_skips_channel_gc_when_no_panes(client, mocker, clean_state):
    """An empty all_pane_ids (a transient tmux hiccup) must NOT run GC — else
    every pane's alerts get wiped on one bad poll."""
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value=set())
    gc = _patch(mocker, "_channel_gc")

    client.get("/api/state")
    gc.assert_not_called()


def test_state_resume_gc_drops_stale(client, mocker, clean_state):
    """_resuming entries pointing at dead targets get cleaned up."""
    from periscope import turns

    mocker.patch.dict(turns._resuming, clear=True)
    turns._resuming["sid-1"] = {"target": "dead:0", "started_at": 0}  # ancient + missing
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    client.get("/api/state")
    assert "sid-1" not in turns._resuming


def test_state_resume_gc_spares_pending_reservation_until_finalized_or_expired(client, mocker, clean_state):
    """A pre-spawn pending `_resuming` entry has no tmux window yet and must
    not be pruned by `/api/state` while the spawn is in flight; once finalized
    with a dead target (or expired past RESUME_EXPIRY_S), it IS pruned."""
    from periscope import turns

    now = time.time()
    mocker.patch.dict(
        turns._resuming,
        {
            "sid-pending": {"target": "resumes", "started_at": now - 1, "pending": True},
            "sid-leaked": {"target": "resumes", "started_at": 0, "pending": True},
            "sid-dead": {"target": "resumes:9", "started_at": now - 1},
        },
        clear=True,
    )
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    client.get("/api/state")
    assert "sid-pending" in turns._resuming
    assert "sid-leaked" not in turns._resuming
    assert "sid-dead" not in turns._resuming

    # Once finalized to a concrete target that is not live, GC prunes it.
    turns._resuming["sid-pending"] = {"target": "resumes:4", "started_at": time.time() - 1}
    client.get("/api/state")
    assert "sid-pending" not in turns._resuming


def test_state_resume_gc_spares_entry_finalized_mid_poll(client, mocker, clean_state, tmp_path):
    """A real `resume_claude` call that finalizes AFTER `build_state` took
    `list_windows` (even within the same integer second) is absent from
    `live_targets` only because the snapshot predates it — GC must spare it on
    that stale poll and judge it normally on the next one."""
    import json
    import os

    from periscope import resume, turns

    jsonl = tmp_path / "sid-mid.jsonl"
    jsonl.write_text(json.dumps({"type": "user", "cwd": str(tmp_path)}) + "\n")
    os.utime(jsonl, (700.0, 700.0))  # 300s before the 1000.x clock below

    clock = [1000.2]
    mocker.patch("periscope.routes.state.time.time", side_effect=lambda: clock[0])
    mocker.patch("periscope.turns.time.time", side_effect=lambda: clock[0])
    mocker.patch("periscope.resume.jsonl_for_session", return_value=jsonl)
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "5"))
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    def mid_poll_resume(_windows):
        clock[0] = 1000.5
        resume.resume_claude("resumes", "sid-mid")

    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows", side_effect=mid_poll_resume)
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    client.get("/api/state")
    assert "sid-mid" in turns._resuming
    assert turns._resuming["sid-mid"]["target"] == "resumes:5"
    assert not turns._resuming["sid-mid"].get("pending")

    # Next poll starts after sid-mid finalized (still in second 1000) with empty live_targets → pruned.
    clock[0] = 1000.8
    _patch(mocker, "update_focus_from_windows")
    client.get("/api/state")
    assert "sid-mid" not in turns._resuming


def test_state_preserves_window_order_across_fanout(client, mocker, clean_state):
    """The parallel fan-out must return views in the same order as list_windows."""
    windows = [
        {"session": "s", "index": i, "active": i == 0, "activity": 0, "pane_id": f"%{i}", "cwd": ""} for i in range(5)
    ]
    _patch(mocker, "list_windows", return_value=windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "all_projects", return_value={})
    _patch(
        mocker,
        "build_window_view",
        side_effect=lambda w, now_ts: ({"index": w["index"], "pane_id": w["pane_id"]}, None),
    )
    resp = client.get("/api/state")
    assert [v["index"] for v in resp.json()["windows"]] == [0, 1, 2, 3, 4]


def test_state_writes_stamps_once_after_join(client, mocker, clean_state):
    """All _STATE mutation stays single-threaded post-join: set_window_fields_bulk
    is called exactly once with every pane's stamp."""
    windows = [
        {"session": "s", "index": i, "active": False, "activity": 0, "pane_id": f"%{i}", "cwd": ""} for i in range(3)
    ]
    _patch(mocker, "list_windows", return_value=windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "all_projects", return_value={})
    _patch(
        mocker,
        "build_window_view",
        side_effect=lambda w, now_ts: ({"index": w["index"], "pane_id": w["pane_id"]}, (f"pid{w['index']}", 10, 5, 0)),
    )
    bulk = _patch(mocker, "set_window_fields_bulk")
    client.get("/api/state")
    assert bulk.call_count == 1
    written = bulk.call_args[0][0]
    assert set(written.keys()) == {"pid0", "pid1", "pid2"}


def test_state_isolates_one_pane_build_failure(client, mocker, clean_state):
    """A worker RAISING must not sink the response: _safe_build converts it to
    an error view, the other panes build normally, order is preserved."""
    windows = [
        {"session": "s", "index": 0, "active": True, "activity": 0, "pane_id": "%0", "cwd": ""},
        {"session": "s", "index": 1, "active": False, "activity": 0, "pane_id": "%1", "cwd": ""},
    ]
    _patch(mocker, "list_windows", return_value=windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "all_projects", return_value={})

    def fake_build(w, now_ts):
        if w["index"] == 0:
            raise RuntimeError("git blew up mid-build")  # NOT a capture error
        return ({"index": 1, "state": "idle", "pane_id": w["pane_id"]}, None)

    _patch(mocker, "build_window_view", side_effect=fake_build)
    resp = client.get("/api/state")
    views = {v["index"]: v for v in resp.json()["windows"]}
    assert views[0]["state"] == "error"  # _safe_build caught the raise
    assert views[1]["state"] == "idle"


def test_state_merges_narrator_status_lines(client, mocker, clean_state, fresh_activity_db):
    activity = fresh_activity_db
    activity.upsert_pane_status(
        activity.PaneStatusRow(
            pane_id="%7",
            session_id="sid",
            status="fixing flaky reconcile test",
            generated_at=1234,
            jsonl_size=10,
            seen_name="claude",
            renamed_at=None,
        )
    )
    windows = [
        {"session": "s", "index": 0, "active": True, "activity": 0, "pane_id": "%7", "cwd": ""},
        {"session": "s", "index": 1, "active": False, "activity": 0, "pane_id": "%8", "cwd": ""},
    ]
    _patch(mocker, "list_windows", return_value=windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "all_projects", return_value={})
    # Hermeticity: same usage patches as test_state_empty / test_state_with_window.
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(
        mocker,
        "build_window_view",
        side_effect=lambda w, now_ts: ({"index": w["index"], "pane_id": w["pane_id"]}, None),
    )

    body = client.get("/api/state").json()
    views = {v["index"]: v for v in body["windows"]}
    assert views[0]["status_line"] == "fixing flaky reconcile test"
    assert views[0]["status_at"] == 1234
    assert "status_line" not in views[1]
    assert "status_at" not in views[1]
    assert "status_rail" not in views[0]  # row exists but rail is NULL


def test_state_merges_status_rail_when_present(client, mocker, clean_state, fresh_activity_db):
    activity = fresh_activity_db
    activity.upsert_pane_status(
        activity.PaneStatusRow(
            pane_id="%7",
            session_id="sid",
            status="comparing figv2 lookup hit rates",
            generated_at=1234,
            jsonl_size=10,
            seen_name="claude",
            renamed_at=None,
            rail="comparing hit rates",
        )
    )
    windows = [
        {"session": "s", "index": 0, "active": True, "activity": 0, "pane_id": "%7", "cwd": ""},
    ]
    _patch(mocker, "list_windows", return_value=windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "all_projects", return_value={})
    # Hermeticity: same usage patches as test_state_merges_narrator_status_lines.
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(
        mocker,
        "build_window_view",
        side_effect=lambda w, now_ts: ({"index": w["index"], "pane_id": w["pane_id"]}, None),
    )

    body = client.get("/api/state").json()
    w = body["windows"][0]
    assert w["status_line"] == "comparing figv2 lookup hit rates"
    assert w["status_at"] == 1234
    assert w["status_rail"] == "comparing hit rates"


def test_state_includes_workspaces(client, mocker, clean_state, fresh_activity_db):
    """The /api/state payload carries non-archived workspaces."""
    from periscope.workspaces import create_workspace

    ws = create_workspace(name="WS", base_repo="/dev/fdy")
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    body = client.get("/api/state").json()
    ids = [w["id"] for w in body["workspaces"]]
    assert ws["id"] in ids


def test_state_includes_tracks_registry(client, mocker, clean_state, fresh_activity_db):
    """The payload carries non-archived track rows — the rail needs them to
    render EMPTY goal tracks (live windows can't surface a track with no tabs)."""
    from periscope import tracks

    kept = tracks.create_track(name="Fresh goal", repo="/dev/fdy")
    gone = tracks.create_track(name="Old goal")
    tracks.dissolve_track(gone["id"])  # archived → excluded
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    body = client.get("/api/state").json()
    rows = {t["id"]: t for t in body["tracks"]}
    assert rows[kept["id"]] == {"id": kept["id"], "name": "Fresh goal", "repo": "/dev/fdy"}
    assert gone["id"] not in rows


def test_state_includes_alerts_so_the_dashboard_needs_no_alert_poll(client, mocker, clean_state):
    """Alerts ride the state blob — that's what lets the frontend drop its
    own /api/alerts/recent loop and inherit the hub's push transport."""
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    mocker.patch(
        "periscope.channels.recent_alerts",
        return_value=[{"id": "a1", "kind": "need_human", "message": "blocked"}],
    )

    body = client.get("/api/state").json()
    assert body["alerts"] == [{"id": "a1", "kind": "need_human", "message": "blocked"}]


def test_state_publishes_the_chooser_answer(client, mocker, clean_state):
    # The header chip and the launcher preselect read this; it must be the
    # SAME function a spawn resolves through, so the two never disagree.
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    body = client.get("/api/state").json()
    # The chooser reads usage.cached_plan_usage directly (the _patch above only
    # covers the route's own binding); under clean_state + the autouse
    # no-refresh guard that is {available: False} per account → default, no override.
    assert body["launch_default"] == {
        "account": "default",
        "model": None,
        "reason": "no usage data",
        "effort": None,
    }


def test_state_publishes_the_effort_pin(client, mocker, clean_state):
    # The header's effort picker renders from this; unset must read as null so
    # the picker shows "default", and a set pin must come back verbatim.
    from periscope import store

    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    assert client.get("/api/state").json()["spawn_effort"] is None
    store.update_settings({"spawn_effort": "high"})
    body = client.get("/api/state").json()
    assert body["spawn_effort"] == "high"
    assert body["launch_default"]["effort"] == "high"


def test_state_carries_the_poke_log(client, mocker, clean_state):
    from periscope import store

    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    store.record_poke("b", {"date": "2026-09-08", "at": 5, "resets_at": 18005, "verified": True})
    body = client.get("/api/state").json()
    assert body["poke"] == {"b": {"date": "2026-09-08", "at": 5, "resets_at": 18005, "verified": True}}


def test_state_serves_the_registry_without_config_dirs_and_move_targets(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    mocker.patch("periscope.usage.cached_plan_usage", return_value={})
    clean_state["accounts"].append({"id": "c", "config_dir": "/x/.claude-c"})

    body = client.get("/api/state").json()
    assert body["accounts"] == [{"id": "default", "label": "A"}, {"id": "b", "label": "B"}, {"id": "c", "label": "c"}]
    # No usage data: each account moves to the first other registered one.
    assert body["move_targets"] == {"default": "b", "b": "default", "c": "default"}


def test_state_has_no_move_targets_with_one_account(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    mocker.patch("periscope.usage.cached_plan_usage", return_value={})
    clean_state["accounts"] = clean_state["accounts"][:1]

    body = client.get("/api/state").json()
    assert body["accounts"] == [{"id": "default", "label": "A"}]
    assert body["move_targets"] == {}


def test_state_has_the_walls_of_all_accounts(client, mocker, clean_state):
    from periscope import usage

    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    walls = mocker.patch.object(usage, "walls", return_value={"until": 1_792_603_799})
    assert client.get("/api/state").json()["walls"] == {"until": 1_792_603_799}
    walls.return_value = None
    assert client.get("/api/state").json()["walls"] is None


def _patch_one_window(mocker):
    fake_windows = [
        {
            "session": "main",
            "index": 0,
            "name": "x",
            "active": True,
            "cwd": "/tmp",
            "pid_raw": "",
            "pane_id": "%7",
            "pane_pid": "4242",
            "pid": "abc123",
        },
    ]
    _patch(mocker, "list_windows", return_value=fake_windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "capture", return_value="$ ls\n")
    _patch(mocker, "parse_pane", return_value={"agent": None, "spinner": None, "state": "shell"})
    _patch(mocker, "cached_git_state", return_value={"branch": "main"})
    _patch(mocker, "cached_pr_state", return_value={"pr": None})
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value={"%7"})
    _patch(mocker, "_channel_gc")


def test_state_carries_each_panes_resources_and_the_totals(client, mocker, clean_state):
    from periscope import resources

    _patch_one_window(mocker)
    group = {"mem_mb": 512, "cpu_pct": 12.5}
    totals = {"server": group, "webview": None, "panes": group, "elsewhere": group, "machine": {"load1": 1.0}}
    measure = mocker.patch.object(resources, "measure", return_value=resources.Measurement({"%7": group}, totals))
    snapshot = {4242: "the tick's snapshot"}
    take = _patch(mocker, "process_snapshot", return_value=snapshot)

    body = client.get("/api/state").json()
    take.assert_called_once_with()
    measure.assert_called_once_with(snapshot, {"%7": 4242})
    assert body["windows"][0]["res"] == group
    assert body["resources"] == totals


def test_state_sends_no_resources_when_the_snapshot_failed(client, mocker, clean_state):
    from periscope import resources

    _patch_one_window(mocker)
    mocker.patch.object(resources, "measure", return_value=None)

    body = client.get("/api/state").json()
    assert body["windows"][0]["res"] is None
    assert body["resources"] is None


def test_state_reports_what_the_poll_cost(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value=set())

    r = client.get("/api/state").json()["build_stats"]
    assert set(r) == {"build_s", "build_max_s", "gap_s", "forks_per_min", "top_forks"}
    assert 0 <= r["build_s"] <= r["build_max_s"]


@pytest.mark.parametrize(
    ("slow", "step"),
    [
        ("list_windows", "window list"),
        ("_attach_git_then_resolve_pids", "git and pids"),
        ("annotate_cost_pressure", "pane views"),
        ("pane_status_lines", "stores"),
        ("cached_claude_usage", "usage and settings"),
    ],
)
def test_state_times_each_step_of_a_poll(client, mocker, clean_state, monkeypatch, slow, step):
    clock = SimpleNamespace(now=1000.0)
    monkeypatch.setattr("periscope.routes.state.time", SimpleNamespace(monotonic=lambda: clock.now, time=time.time))

    def wait(result):
        clock.now += 4
        return result

    results = {
        "list_windows": [],
        "_attach_git_then_resolve_pids": None,
        "annotate_cost_pressure": None,
        "pane_status_lines": {},
        "cached_claude_usage": {},
    }
    for name, result in results.items():
        _patch(
            mocker,
            name,
            side_effect=lambda *a, name=name, result=result, **kw: wait(result) if name == slow else result,
        )
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value=set())
    record_build = mocker.patch("periscope.routes.state.forks.record_build")

    client.get("/api/state")
    seconds, steps = record_build.call_args.args
    assert seconds == 4
    assert {name: s for name, s in steps.items() if s} == {step: 4}


def test_a_poll_slower_than_the_ttls_forks_ps_and_list_panes_once(client, mocker, clean_state, monkeypatch):
    # A loaded poll runs 3–13 s: the fan-out's process readers and
    # all_pane_ids after it must still read the snapshots the poll took.
    from periscope import agent_processes, tmux

    clock = SimpleNamespace(now=1000.0)
    monotonic = SimpleNamespace(monotonic=lambda: clock.now)
    monkeypatch.setattr(agent_processes, "time", monotonic)
    monkeypatch.setattr(tmux, "time", monotonic)
    monkeypatch.setattr(agent_processes, "_snapshot_cache", None)
    monkeypatch.setattr(tmux, "_panes_snapshot", None)
    fields = dict.fromkeys(tmux.PANE_FIELDS, "")
    fields.update(session_name="slow-build", window_index="0", window_active="1", pane_active="1")
    fields.update(pane_id="%7", window_id="@1", pane_pid="4242", window_activity="0")
    row = "\x1f".join(fields.values()) + "\n"
    list_panes = mocker.patch.object(tmux, "tmux", return_value=row)
    ps = mocker.patch.object(agent_processes, "_take_snapshot", return_value={})
    _patch(mocker, "process_snapshot", side_effect=agent_processes.process_snapshot)

    def slow_capture(target):
        clock.now += 3
        return "$ ls\n"

    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    capture = mocker.patch("periscope.window_view.capture", side_effect=slow_capture)
    _patch(mocker, "cached_git_state", return_value={"branch": "main"})
    _patch(mocker, "cached_pr_state", return_value={"pr": None})
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    gc = _patch(mocker, "_channel_gc")

    assert client.get("/api/state").status_code == 200
    capture.assert_called_once()
    gc.assert_called_once_with({"%7"}, mocker.ANY)
    assert (list_panes.call_count, ps.call_count) == (1, 1)

    # Off the poll, the snapshots are 3 s old: the TTL holds again.
    agent_processes.process_snapshot()
    tmux.panes_snapshot()
    assert (list_panes.call_count, ps.call_count) == (2, 2)


def test_a_select_request_rides_the_state_blob(client, mocker, clean_state):
    from periscope.routes import state as route

    mocker.patch.object(route, "_select", None)
    kick = mocker.patch("periscope.state_hub.kick")
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})

    assert client.get("/api/state").json()["select"] is None
    assert client.post("/api/select", json={"pid": "a"}).json() == {"ok": True}
    kick.assert_called_once()
    first = client.get("/api/state").json()["select"]
    assert first["pid"] == "a"
    assert abs(first["at"] - time.time() * 1000) < 5_000
    client.post("/api/select", json={"pid": "b"})
    assert client.get("/api/state").json()["select"]["pid"] == "b"


def test_select_needs_a_pid(client):
    assert client.post("/api/select", json={"pid": ""}).status_code == 422


def test_state_reports_tmux_not_running_with_last_save(client, mocker, clean_state):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "tmux_server_status", return_value="stopped")
    mocker.patch("periscope.tmux_persist.last_save_at", return_value=1717240000)

    r = client.get("/api/state")
    assert r.status_code == 200
    body = r.json()
    assert body["windows"] == []
    assert body["tmux_running"] is False
    assert body["tmux_last_save_at"] == 1717240000


@pytest.mark.parametrize("probe", ["running", "unknown"])
def test_state_reports_tmux_running_when_empty_windows_not_stopped(client, mocker, clean_state, probe):
    _patch(mocker, "list_windows", return_value=[])
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "tmux_server_status", return_value=probe)
    last_save = mocker.patch("periscope.tmux_persist.last_save_at", return_value=1717240000)

    body = client.get("/api/state").json()
    assert body["tmux_running"] is True
    assert body["tmux_last_save_at"] is None
    last_save.assert_not_called()


def test_state_skips_tmux_probe_when_windows_are_present(client, mocker, clean_state):
    fake_windows = [
        {
            "session": "main",
            "index": 0,
            "name": "x",
            "active": True,
            "cwd": "/tmp",
            "pid_raw": "",
            "pane_id": "%7",
            "pid": "abc123",
        },
    ]
    _patch(mocker, "list_windows", return_value=fake_windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "capture", return_value="$ ls\n")
    _patch(mocker, "parse_pane", return_value={"agent": None, "spinner": None, "state": "shell"})
    _patch(mocker, "cached_git_state", return_value={"branch": "main"})
    _patch(mocker, "cached_pr_state", return_value={"pr": None})
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    probe = _patch(mocker, "tmux_server_status", return_value="stopped")

    body = client.get("/api/state").json()
    assert body["tmux_running"] is True
    assert body["tmux_last_save_at"] is None
    probe.assert_not_called()


def test_state_populates_context_pct_and_model_from_transcript_fallback(client, mocker, clean_state):
    """THI-437: a Claude pane whose statusLine doesn't match STATUS_RE still
    gets context_pct and model from the cached transcript sample; a shell pane
    gets neither."""
    from periscope import cost_pressure, usage

    fake_windows = [
        {
            "session": "main",
            "index": 0,
            "name": "claude-no-status",
            "active": True,
            "cwd": "/tmp",
            "pid_raw": "",
            "pane_id": "%7",
            "pid": "abc123",
        },
        {
            "session": "main",
            "index": 1,
            "name": "zsh",
            "active": False,
            "cwd": "/tmp",
            "pid_raw": "",
            "pane_id": "%8",
            "pid": "def456",
        },
    ]
    _patch(mocker, "list_windows", return_value=fake_windows)
    _patch(mocker, "update_focus_from_windows")
    _patch(mocker, "_attach_git_then_resolve_pids")
    _patch(mocker, "cached_claude_usage", return_value={})
    _patch(mocker, "cached_plan_usage", return_value={})
    _patch(mocker, "all_pane_ids", return_value={"%7", "%8"})
    _patch(mocker, "_channel_gc")
    _patch(
        mocker,
        "build_window_view",
        side_effect=[
            ({"pane_id": "%7", "agent": "claude", "context_pct": None, "model": None}, None),
            ({"pane_id": "%8", "agent": None, "context_pct": None, "model": None}, None),
        ],
    )
    mocker.patch.object(
        usage,
        "pane_cost_pressure",
        return_value={
            "%7": cost_pressure.CostSample(
                cur_ctx=235_000, base_ctx=50_000, pace=1.0, last_ts=time.time(), model="claude-opus-4-7"
            ),
            "%8": cost_pressure.CostSample(
                cur_ctx=235_000, base_ctx=50_000, pace=1.0, last_ts=time.time(), model="claude-opus-4-7"
            ),
        },
    )

    body = client.get("/api/state").json()
    by_pane = {w["pane_id"]: w for w in body["windows"]}
    assert by_pane["%7"]["context_pct"] == 24
    assert by_pane["%7"]["model"] == "Opus 4.7 (1M context)"
    assert by_pane["%8"]["context_pct"] is None
    assert by_pane["%8"]["model"] is None
