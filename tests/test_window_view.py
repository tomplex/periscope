"""Per-window view assembly (`build_window_view`).

Tests cover the smoothing chain, done-vs-idle refinement, linked-PR
override, channel-attached lookup, and stamp-update detection. The
function mutates panes._completed_at and _prev_state as a side effect;
tests assert against those mutations directly when relevant.
"""

import hashlib
from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def reset_panes_and_channels(monkeypatch):
    """Clear in-memory pane + channel state between tests.

    Also neutralizes the account scan: the real `pane_config_dirs` shells out
    to the developer's live tmux server plus one `ps` per claude it finds, so an
    unpatched view build would fork dozens of processes per test. Tests that
    care re-patch it with their own map.
    """
    from periscope import panes, session_status, window_view

    monkeypatch.setattr(session_status, "pane_config_dirs", dict)
    window_view._pane_accounts_cache = None
    from periscope.channels import (
        _CHANNEL_ALERTS,
        _CHANNEL_UNREAD,
        _CHANNELS_LOCK,
        _MCP_SESSIONS,
    )

    panes._focused_at.clear()
    panes._acted_at.clear()
    panes._completed_at.clear()
    panes._prev_state.clear()
    panes._needs_since.clear()
    panes._agent_transition_baseline.clear()
    panes._spinner_last_seen.clear()
    panes._agent_last_seen.clear()
    from periscope import window_view

    window_view._view_cache.clear()
    window_view._codex_last_valid.clear()
    window_view._codex_pid_panes.clear()
    window_view._reset_permission_state()
    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()
        _MCP_SESSIONS.clear()
    yield
    window_view._pane_accounts_cache = None
    panes._focused_at.clear()
    panes._acted_at.clear()
    panes._completed_at.clear()
    panes._prev_state.clear()
    panes._needs_since.clear()
    panes._agent_transition_baseline.clear()
    panes._spinner_last_seen.clear()
    panes._agent_last_seen.clear()
    from periscope import window_view

    window_view._view_cache.clear()
    window_view._codex_last_valid.clear()
    window_view._codex_pid_panes.clear()
    window_view._reset_permission_state()
    with _CHANNELS_LOCK:
        _CHANNEL_ALERTS.clear()
        _CHANNEL_UNREAD.clear()
        _MCP_SESSIONS.clear()


def _window(**overrides) -> dict:
    """Minimal tmux-window dict for tests."""
    base = {
        "session": "main",
        "index": 0,
        "name": "claude",
        "active": True,
        "cwd": "/tmp/nowhere",
        "pid": "abc12345",
        "pane_id": "%5",
    }
    base.update(overrides)
    return base


def _stub_subsystems(mocker, *, pane_content="", git=None, pr=None, linked_pr=None):
    """Mock the read-only caches the view consumes. `linked_pr` defaults to None
    (a cold SWR miss) — patched unconditionally so no real `gh pr view` thread
    ever fires from a test (leaked-thread + live-network hazard)."""
    mocker.patch("periscope.window_view.capture", return_value=pane_content)
    mocker.patch("periscope.window_view.cached_git_state", return_value=git or {})
    mocker.patch("periscope.window_view.cached_pr_state", return_value=pr or {})
    mocker.patch("periscope.window_view.cached_linked_pr_state", return_value=linked_pr)


def test_view_returns_target_and_focused_at(mocker, clean_state):
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker)
    w = _window()
    view, _ = build_window_view(w, now_ts=1000)
    assert view["target"] == "main:0"
    assert view["focused_at"] == 0  # never engaged through periscope


def test_view_classifies_non_claude_as_shell(mocker, clean_state):
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker, pane_content="$ ls\nREADME.md\n$")
    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["agent"] is None
    assert view["state"] == "shell"


def test_view_promotes_blank_state_to_working_when_spinner_present(mocker, clean_state):
    """Spinner hysteresis: if we have a spinner but parse_pane returned
    a blank/idle state, the spinner promotes the state to 'working'."""
    from periscope.window_view import build_window_view

    mocker.patch("periscope.window_view.capture", return_value="claude pane")
    # parse_pane returns agent="claude", state=idle, but has a spinner.
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={
            "agent": "claude",
            "state": "idle",
            "spinner": "Envisioning",
        },
    )
    _stub_subsystems(mocker, pane_content="x")
    # Re-patch capture since _stub_subsystems clobbered it above.
    mocker.patch("periscope.window_view.capture", return_value="claude pane")
    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["state"] == "working"


def test_view_done_refinement_promotes_idle_to_done_after_busy(mocker, clean_state):
    """If the previous state was working and current is idle, the
    completed_at stamp bumps. If acked_at < completed_at and the pane
    agent identity, the state becomes 'done'."""
    from periscope import panes
    from periscope.window_view import build_window_view

    pid = "abc12345"
    # Seed prior state: was working last poll.
    panes._prev_state[pid] = "working"

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, stamp = build_window_view(_window(pid=pid), now_ts=5000)
    assert view["state"] == "done"
    assert view["completed_at"] == 5000
    # Stamp update should record the new completed_at for persistence.
    assert stamp == (pid, 5000, 0, 0)


def test_view_publishes_a_done_panes_reply_from_its_transcript(mocker, clean_state):
    # THI-416: the done banner's body. Read only for a done pane, the one
    # state that notifies, so a working pane's growing file isn't re-read.
    from periscope import panes
    from periscope.window_view import build_window_view

    mocker.patch("periscope.window_view.parse_pane", return_value={"agent": "claude", "state": "idle", "spinner": None})
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.session_id_for_pane", return_value="sid-1")
    reply = mocker.patch("periscope.window_view.last_reply_for_session", return_value="Fixed it.")

    view, _ = build_window_view(_window(), now_ts=4000)
    assert (view["state"], view["last_reply"]) == ("idle", None)
    assert view["session_id"] == "sid-1"  # what the critter's poll asks for
    reply.assert_not_called()

    panes._prev_state["abc12345"] = "working"
    view, _ = build_window_view(_window(activity=1), now_ts=5000)
    assert (view["state"], view["last_reply"]) == ("done", "Fixed it.")
    reply.assert_called_once_with("sid-1")


def test_view_stamps_when_a_pane_started_waiting(mocker, clean_state):
    """needs_since holds the needs-input edge across polls and clears when the
    pane stops waiting, so a question's age doesn't reset on a reload."""
    from periscope.window_view import build_window_view

    pid = "abc12345"
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")
    parse = mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "needs-input", "spinner": None},
    )
    assert build_window_view(_window(pid=pid), now_ts=1000)[0]["needs_since"] == 1000
    assert build_window_view(_window(pid=pid), now_ts=1600)[0]["needs_since"] == 1000
    parse.return_value = {"agent": "claude", "state": "working", "spinner": "✻"}
    assert build_window_view(_window(pid=pid), now_ts=1700)[0]["needs_since"] == 0


def test_view_persists_needs_since_so_a_restart_continues_the_episode(mocker, clean_state):
    """A restart forgets _needs_since; a pane still waiting keeps the persisted
    stamp (the notification feed keys a needs-input banner on it), while a
    pane this process watched start waiting again gets a fresh one."""
    from periscope import panes
    from periscope.window_view import build_window_view

    pid = "abc12345"
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")
    parse = mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "needs-input", "spinner": None},
    )
    view, stamp = build_window_view(_window(pid=pid), now_ts=1000)
    assert stamp == (pid, 0, 0, 1000)
    clean_state["windows"][pid] = {"completed_at": 0, "acked_at": 0, "needs_since": 1000}
    # The restart: in-memory stamps are gone, the persisted one isn't.
    panes._needs_since.clear()
    panes._prev_state.clear()
    view, stamp = build_window_view(_window(pid=pid), now_ts=2000)
    assert view["needs_since"] == 1000
    assert stamp is None
    # Stops waiting: cleared, and the clear is persisted.
    parse.return_value = {"agent": "claude", "state": "working", "spinner": "✻"}
    view, stamp = build_window_view(_window(pid=pid), now_ts=2100)
    assert view["needs_since"] == 0
    assert stamp == (pid, 0, 0, 0)
    clean_state["windows"][pid]["needs_since"] = 0
    # A new episode in the same process is stamped now, not from state.json.
    parse.return_value = {"agent": "claude", "state": "needs-input", "spinner": None}
    assert build_window_view(_window(pid=pid), now_ts=2200)[0]["needs_since"] == 2200


# --- account attribution ---------------------------------------------------

_ACCOUNT_B_DIR = "/Users/x/.claude-b"  # conftest clean_state registry


def test_view_reports_account_for_second_subscription_pane(
    mocker,
    clean_state,
    monkeypatch,
):
    from periscope import session_status, window_view

    _stub_subsystems(mocker)
    monkeypatch.setattr(
        session_status,
        "pane_config_dirs",
        lambda: {"%5": _ACCOUNT_B_DIR},
    )
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert view["account"] == "b"


def test_view_default_account_pane_reports_default(mocker, clean_state):
    """No entry in the scan == default account == no chip."""
    from periscope import window_view

    _stub_subsystems(mocker)
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert view["account"] == "default"


def test_view_unregistered_config_dir_is_unknown_not_default(
    mocker,
    clean_state,
    monkeypatch,
):
    """A config dir no account claims must NOT read as the default account:
    the pane demonstrably isn't on it (default's config_dir is ""), and a
    missing chip would assert the opposite."""
    from periscope import session_status, window_view

    _stub_subsystems(mocker)
    monkeypatch.setattr(
        session_status,
        "pane_config_dirs",
        lambda: {"%5": "/Users/tom/.claude-zzz"},
    )
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert view["account"] == "unknown"


def test_account_scan_runs_once_per_poll_not_once_per_window(
    mocker,
    clean_state,
    monkeypatch,
):
    """`pane_config_dirs` forks ps once for the table plus once per candidate
    claude; ~20 windows a poll would be hundreds of forks every 3s."""
    from periscope import session_status, window_view

    _stub_subsystems(mocker)
    calls = []

    def _scan():
        calls.append(1)
        return {"%5": _ACCOUNT_B_DIR}

    monkeypatch.setattr(session_status, "pane_config_dirs", _scan)
    for i in range(5):
        view, _ = window_view.build_window_view(
            _window(index=i, pid=f"pid{i}"),
            now_ts=1000,
        )
        assert view["account"] == "b"
    assert len(calls) == 1


_AGY_SCREENS = Path(__file__).parent / "fixtures" / "antigravity" / "1.5.24"


def _antigravity_view(mocker, screen: str, *, now_ts: int, activity: int = 0, live="antigravity"):
    """One poll of a pane whose screen is the named agy fixture."""
    from periscope import window_view

    _stub_subsystems(mocker, pane_content=(_AGY_SCREENS / f"{screen}.txt").read_text())
    mocker.patch("periscope.window_view.agent_process_for_pane", return_value=live)
    return window_view.build_window_view(_window(pane_pid="42", activity=activity), now_ts=now_ts)[0]


def test_antigravity_pane_is_labelled_with_its_footer_state(mocker, clean_state):
    view = _antigravity_view(mocker, "working", now_ts=1000)
    assert (view["agent"], view["state"]) == ("antigravity", "working")


def test_antigravity_working_to_idle_is_done(mocker, clean_state):
    _antigravity_view(mocker, "working", now_ts=1000, activity=1)
    view = _antigravity_view(mocker, "idle", now_ts=1010, activity=2)
    assert view["state"] == "done"
    assert view["completed_at"] == 1010


def test_antigravity_first_idle_is_baseline_not_done(mocker, clean_state):
    view = _antigravity_view(mocker, "idle", now_ts=1000)
    assert view["state"] == "idle"
    assert view["completed_at"] == 0


def test_antigravity_unknown_screen_moves_no_baseline(mocker, clean_state):
    # A screen the footer reader has no word for sits between working and
    # idle: it is rendered as unknown, and the turn still completes.
    _antigravity_view(mocker, "working", now_ts=1000, activity=1)
    assert _antigravity_view(mocker, "login", now_ts=1005, activity=2)["state"] == "unknown"
    view = _antigravity_view(mocker, "idle", now_ts=1010, activity=3)
    assert view["state"] == "done"
    assert view["completed_at"] == 1010


def test_antigravity_overlay_over_an_idle_composer_is_not_a_turn(mocker, clean_state):
    # The sequence the live pane showed: idle, "esc to cancel" with no spinner
    # for 2 s, idle again. Nothing ran, so nothing completed.
    _antigravity_view(mocker, "idle", now_ts=1000, activity=1)
    _antigravity_view(mocker, "overlay", now_ts=1002, activity=2)
    view = _antigravity_view(mocker, "idle", now_ts=1004, activity=3)
    assert view["state"] == "idle"
    assert view["completed_at"] == 0


def test_antigravity_quiet_pane_keeps_its_state_without_a_capture(mocker, clean_state):
    from periscope import window_view

    _antigravity_view(mocker, "idle", now_ts=1000, activity=7)
    capture = mocker.patch("periscope.window_view.capture")
    view = window_view.build_window_view(_window(pane_pid="42", activity=7), now_ts=1003)[0]
    capture.assert_not_called()
    assert (view["agent"], view["state"]) == ("antigravity", "idle")


def test_antigravity_exit_returns_the_pane_to_a_shell(mocker, clean_state):
    _antigravity_view(mocker, "idle", now_ts=1000, activity=7)
    view = _antigravity_view(mocker, "idle", now_ts=1003, activity=7, live=False)
    assert (view["agent"], view["state"]) == (None, "shell")


def test_antigravity_view_carries_none_of_the_footer_as_agent_output(mocker, clean_state):
    # parse_pane's last_line on an agy screen is the footer row; the done
    # banner would quote "? for shortcuts auto · Gemini 4 Argon · medium".
    _antigravity_view(mocker, "working", now_ts=1000, activity=1)
    view = _antigravity_view(mocker, "idle", now_ts=1010, activity=2)
    assert view["state"] == "done"
    assert (view["last_line"], view["recap"], view["pending_input"]) == (None, None, None)


def test_antigravity_started_where_claude_just_quit_is_antigravity(mocker, clean_state):
    # smooth_agent keeps the pane "claude" for AGENT_STICKY_S after Claude's
    # composer leaves the screen; the agy screen and process outrank that.
    from periscope import panes

    panes._agent_last_seen["%5"] = ("claude", panes.time.time() - 30)
    view = _antigravity_view(mocker, "working", now_ts=1000, activity=1)
    assert (view["agent"], view["state"]) == ("antigravity", "working")


def test_antigravity_parse_cached_before_its_process_was_seen_is_reread(mocker, clean_state):
    # The poll that captured agy's login menu ran on a process table from
    # before the exec, so the parse was cached as a quiet shell. The next
    # poll sees the process with no new output: it reads the screen rather
    # than calling a login menu idle.
    _antigravity_view(mocker, "login", now_ts=1000, activity=7, live=False)
    view = _antigravity_view(mocker, "login", now_ts=1003, activity=7)
    assert (view["agent"], view["state"]) == ("antigravity", "unknown")


def test_antigravity_does_not_surface_claude_channel_attention(mocker, clean_state):
    mocker.patch(
        "periscope.window_view.channel_state_for",
        return_value={"attached": True, "unread": True, "alerts": [{"kind": "done"}]},
    )
    view = _antigravity_view(mocker, "idle", now_ts=1000)
    assert view["channel_attached"] is False
    assert view["channel_alerts"] == []


def test_antigravity_capture_exception_is_unknown_and_retries(mocker, clean_state):
    # A failed capture on a live Antigravity pane must report unknown (not
    # fabricate idle) and stay out of the quiet cache so the next poll retries.
    from periscope import window_view

    _stub_subsystems(mocker)
    mocker.patch("periscope.window_view.agent_process_for_pane", return_value="antigravity")
    mocker.patch("periscope.window_view.capture", side_effect=RuntimeError("tmux busy"))

    view, _ = window_view.build_window_view(_window(pane_pid="42", activity=7), now_ts=1000)
    assert (view["agent"], view["state"]) == ("antigravity", "unknown")

    # Next poll with unchanged activity still re-captures and recovers.
    recovered = _antigravity_view(mocker, "idle", now_ts=1003, activity=7)
    assert (recovered["agent"], recovered["state"]) == ("antigravity", "idle")


def test_claude_sticky_agent_unrecognized_screen_is_unknown_not_done(mocker, clean_state):
    # If Claude was working and the next capture shows unrecognized chrome with
    # no session status file, state becomes unknown (not idle/done) so the
    # transition baseline stays intact until a real idle screen returns.
    from periscope import panes, window_view

    _stub_subsystems(mocker, pane_content="unrecognized overlay")
    mocker.patch("periscope.window_view.agent_process_for_pane", return_value=False)
    mocker.patch("periscope.window_view.session_id_for_pane", return_value=None)
    mocker.patch("periscope.window_view.session_state_for", return_value=None)

    panes._agent_last_seen["%5"] = ("claude", panes.time.time() - 5)
    panes._prev_state["abc12345"] = "working"

    view, _ = window_view.build_window_view(_window(activity=2), now_ts=1005)
    assert (view["agent"], view["state"]) == ("claude", "unknown")
    assert view["completed_at"] == 0
    assert panes._prev_state["abc12345"] == "working"

    # Once a recognizable idle Claude screen returns, the preserved baseline
    # still completes the turn as done.
    idle_screen = f"{'─' * 40}\n❯ \n{'─' * 40}\n"
    mocker.patch("periscope.window_view.capture", return_value=idle_screen)
    recovered, _ = window_view.build_window_view(_window(activity=3), now_ts=1010)
    assert (recovered["agent"], recovered["state"]) == ("claude", "done")
    assert recovered["completed_at"] == 1010


def _codex_view_stubs(mocker):
    _stub_subsystems(mocker, pane_content="")
    mocker.patch("periscope.window_view.agent_process_for_pane", return_value="codex")


def test_codex_first_idle_is_baseline_not_done(mocker, clean_state):
    from periscope import window_view

    _codex_view_stubs(mocker)
    mocker.patch(
        "periscope.window_view._codex_observation",
        return_value=window_view._CodexObservation("idle", "session-a", "turn-a"),
    )

    view, stamp = window_view.build_window_view(_window(pane_pid="42"), now_ts=1000)

    assert view["agent"] == "codex"
    assert view["state"] == "idle"
    assert view["completed_at"] == 0
    assert stamp is None


def test_codex_same_turn_working_to_idle_completes_once(mocker, clean_state):
    from periscope import window_view

    _codex_view_stubs(mocker)
    opinion = mocker.patch(
        "periscope.window_view._codex_observation",
        side_effect=[
            window_view._CodexObservation("working", "session-a", "turn-a"),
            window_view._CodexObservation("idle", "session-a", "turn-a"),
            window_view._CodexObservation("idle", "session-a", "turn-a"),
        ],
    )
    w = _window(pane_pid="42")

    first, _ = window_view.build_window_view(w, now_ts=1000)
    second, stamp = window_view.build_window_view(w, now_ts=1001)
    third, _ = window_view.build_window_view(w, now_ts=1002)

    assert opinion.call_count == 3  # structured state bypasses quiet capture cache
    assert first["state"] == "working"
    assert second["state"] == third["state"] == "done"
    assert second["completed_at"] == third["completed_at"] == 1001
    assert stamp == ("abc12345", 1001, 0, 0)


def test_codex_unknown_is_no_opinion_then_same_turn_idle_completes(mocker, clean_state):
    from periscope import window_view

    _codex_view_stubs(mocker)
    mocker.patch(
        "periscope.window_view._codex_observation",
        side_effect=[
            window_view._CodexObservation("working", "session-a", "turn-a"),
            None,
            window_view._CodexObservation("idle", "session-a", "turn-a"),
        ],
    )
    w = _window(pane_pid="42")

    window_view.build_window_view(w, now_ts=1000)
    unknown, _ = window_view.build_window_view(w, now_ts=1010)
    done, _ = window_view.build_window_view(w, now_ts=1011)

    assert unknown["state"] == "unknown"
    assert unknown["completed_at"] == 0
    assert done["state"] == "done"
    assert done["completed_at"] == 1011


def test_codex_different_turn_idle_does_not_complete(mocker, clean_state):
    from periscope import window_view

    _codex_view_stubs(mocker)
    mocker.patch(
        "periscope.window_view._codex_observation",
        side_effect=[
            window_view._CodexObservation("working", "session-a", "turn-a"),
            None,
            window_view._CodexObservation("idle", "session-a", "turn-b"),
        ],
    )
    w = _window(pane_pid="42")

    window_view.build_window_view(w, now_ts=1000)
    window_view.build_window_view(w, now_ts=1010)
    view, stamp = window_view.build_window_view(w, now_ts=1011)

    assert view["state"] == "idle"
    assert view["completed_at"] == 0
    assert stamp is None


def test_codex_unverified_hook_binding_has_no_state_opinion(mocker):
    from periscope import window_view
    from periscope.session_binding_db import AgentSessionBinding

    mocker.patch(
        "periscope.window_view.activity.get_agent_session",
        return_value=AgentSessionBinding(
            "%5",
            "codex",
            "session-a",
            "/tmp/rollout.jsonl",
            1000,
            "codex-hook-unverified",
        ),
    )
    rollout = mocker.patch("periscope.window_view.rollout_edge_for")

    assert window_view._codex_observation("%5", True) is None
    rollout.assert_not_called()


def test_a_started_codex_reads_its_state_from_its_rollout(tmp_path, monkeypatch, fresh_activity_db):
    from periscope import window_view

    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    rollout = tmp_path / "sessions" / "rollout.jsonl"
    rollout.parent.mkdir()
    rollout.write_bytes((Path(__file__).parent / "fixtures/codex/0.146.0/normal.jsonl").read_bytes())
    session = "11111111-1111-4111-8111-111111111111"
    fresh_activity_db.bind_codex_session("%5", session, str(rollout), "launch-explicit")

    assert window_view._codex_observation("%5", True).state == "idle"


def test_codex_does_not_surface_claude_channel_attention(mocker, clean_state):
    from periscope import window_view

    _codex_view_stubs(mocker)
    mocker.patch(
        "periscope.window_view._codex_observation",
        return_value=window_view._CodexObservation("idle", "session-a", "turn-a"),
    )
    mocker.patch(
        "periscope.window_view.channel_state_for",
        return_value={"attached": True, "unread": True, "alerts": [{"kind": "done"}]},
    )

    view, _ = window_view.build_window_view(_window(pane_pid="42"), now_ts=1000)

    assert view["channel_attached"] is False
    assert view["channel_unread"] is False
    assert view["channel_alerts"] == []


def test_view_no_stamp_update_when_persisted_already_current(mocker, clean_state):
    """If the persisted completed_at/acked_at already match the in-memory
    values, no stamp update is needed."""
    from periscope import panes
    from periscope.window_view import build_window_view

    pid = "abc12345"
    panes._completed_at["main:0"] = 5000
    panes._acted_at["main:0"] = 6000
    clean_state["windows"][pid] = {"completed_at": 5000, "acked_at": 6000}

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    _, stamp = build_window_view(_window(pid=pid), now_ts=7000)
    assert stamp is None


def test_view_linked_pr_overrides_auto_detected(mocker, clean_state):
    """When _STATE["windows"][pid]["linked_pr"] is set, it overrides the
    auto-detected pr field. With the linked-PR resolver cold (None), the
    branch-keyed CI glyph — which is for a different query — is dropped."""
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"linked_pr": 1234}

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(
        mocker,
        pane_content="x",
        pr={"pr": "999", "ci": "✓"},
    )

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    # `pr` is normalized to int regardless of source (auto-detect or linked).
    assert view["pr"] == 1234
    assert view["pr_linked"] is True
    assert "ci" not in view  # stale glyph dropped
    assert view.get("pr_state") is None


def test_view_linked_pr_merged_carries_state(mocker, clean_state):
    """A resolved merged PR carries pr_state='merged' and its own CI, so the
    rail can stop showing it as live open work."""
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"linked_pr": 1234}
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(
        mocker,
        pane_content="x",
        pr={"pr": "999", "ci": "✓"},
        linked_pr={"pr_state": "merged", "ci": None},
    )

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["pr"] == 1234
    assert view["pr_state"] == "merged"
    assert view["ci"] is None


def test_view_linked_pr_carries_its_own_checks_and_base(mocker, clean_state):
    """The linked PR's checks and base replace the branch PR's, as `ci` does:
    the CI-failed banner must name this PR's checks, not another query's."""
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"linked_pr": 1234}
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(
        mocker,
        pane_content="x",
        pr={"pr": "999", "ci": "✓", "ci_checks": [{"name": "other", "state": "success"}], "pr_base": "dev"},
        linked_pr={
            "pr_state": "open",
            "ci": "✗",
            "ci_checks": [{"name": "test", "state": "failure"}],
            "pr_base": "main",
        },
    )

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["ci_checks"] == [{"name": "test", "state": "failure"}]
    assert view["pr_base"] == "main"


def test_view_linked_pr_cold_drops_the_branch_prs_checks(mocker, clean_state):
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"linked_pr": 1234}
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(
        mocker,
        pane_content="x",
        pr={"pr": "999", "ci": "✓", "ci_checks": [{"name": "x", "state": "success"}], "pr_base": "dev"},
    )

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert "ci_checks" not in view
    assert "pr_base" not in view


def test_view_surfaces_linked_linear(mocker, clean_state):
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {
        "linked_linear": "FAR-456",
        "linked_linear_title": "Fix the thing",
        "linked_linear_status": "In Progress",
    }

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["linked_linear"] == "FAR-456"
    assert view["linked_linear_title"] == "Fix the thing"
    assert view["linked_linear_status"] == "In Progress"


def test_view_derives_a_linear_ticket_when_none_is_linked(mocker, clean_state):
    # THI-441: link_linear was the only way to a ticket chip, so a pane on
    # `tdody/fdy-8562-…` with its PR open showed the PR and no ticket.
    from periscope.window_view import build_window_view

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(
        mocker,
        pane_content="x",
        git={"branch": "tdody/fdy-8562-checkpoint-tooling"},
        pr={"pr": 8818, "pr_title": "feat(outcomes): restack"},
    )

    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["linked_linear"] is None
    assert view["linear_ticket"] == "FDY-8562"
    assert view["linear_ticket_source"] == "branch"


def test_view_derives_only_the_team_keys_set(mocker, clean_state):
    from periscope.window_view import build_window_view

    clean_state["settings"] = {"linear_team_keys": ["THI"]}
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x", git={"branch": "tdody/fdy-8562-checkpoint-tooling"})

    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["linear_ticket"] is None


def test_view_derives_no_linear_ticket_over_a_linked_one(mocker, clean_state):
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"linked_linear": "FAR-456"}
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x", git={"branch": "tdody/fdy-8562-checkpoint-tooling"})

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["linked_linear"] == "FAR-456"
    assert view["linear_ticket"] is None
    assert view["linear_ticket_source"] is None


def test_view_channel_attached_reflects_mcp_session_presence(mocker, clean_state):
    from periscope.channels import _CHANNEL_UNREAD, _CHANNELS_LOCK, _MCP_SESSIONS
    from periscope.window_view import build_window_view

    pane_id = "%7"
    with _CHANNELS_LOCK:
        _MCP_SESSIONS[pane_id] = object()  # presence is the signal
        _CHANNEL_UNREAD[pane_id] = 3

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pane_id=pane_id), now_ts=1000)
    assert view["channel_attached"] is True
    assert view["channel_unread"] == 3


def test_view_handles_capture_exception(mocker, clean_state):
    """If capture() raises, the view preserves state=error, keeps any prior
    transition baseline, and retries capture on the next unchanged-activity poll."""
    from periscope import panes
    from periscope.window_view import build_window_view

    cap = mocker.patch("periscope.window_view.capture", side_effect=Exception("tmux died"))
    mocker.patch("periscope.window_view.agent_process_for_pane", return_value=False)
    mocker.patch("periscope.window_view.session_id_for_pane", return_value=None)
    mocker.patch("periscope.window_view.session_state_for", return_value=None)
    mocker.patch("periscope.window_view.cached_git_state", return_value={})
    mocker.patch("periscope.window_view.cached_pr_state", return_value={})
    panes._prev_state["abc12345"] = "working"

    view, _ = build_window_view(_window(activity=7), now_ts=1000)
    assert view["state"] == "error"
    assert view["error"] == "tmux died"
    assert panes._prev_state["abc12345"] == "working"

    # Next poll with unchanged activity is NOT served from the quiet cache: it
    # retries capture and recovers.
    cap.side_effect = None
    cap.return_value = "$ ls\n$"
    recovered, _ = build_window_view(_window(activity=7), now_ts=1003)
    assert cap.call_count == 2
    assert recovered["state"] == "shell"


def test_view_includes_track_id(mocker, clean_state, fresh_activity_db):
    """The view ships a resolved track_id (explicit pane_tracks tag wins)."""
    from periscope import activity
    from periscope.window_view import build_window_view

    activity.insert_track({"id": "tk_x", "name": "X", "repo": None, "created_at": 1, "archived_at": None})
    # pane_tracks keys on the @periscope_id (the window's `pid`), not %N.
    activity.set_pane_track("abc12345", "tk_x")
    _stub_subsystems(mocker)
    view, _ = build_window_view(_window(pid="abc12345"), now_ts=1000)
    assert view["track_id"] == "tk_x"
    # The rail labels off track_name (no separate /api/state tracks payload).
    assert view["track_name"] == "X"


def test_view_track_id_falls_back_to_loose_for_non_git(mocker, clean_state, fresh_activity_db):
    """Untagged + non-git window resolves to the loose catchall."""
    from periscope import tracks
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker, git={})  # cached_git_state → {} (no repo_key)
    view, _ = build_window_view(_window(pane_id="%99"), now_ts=1000)
    assert view["track_id"] == tracks.LOOSE_KEY


def test_view_persisted_acked_at_suppresses_done_state(mocker, clean_state):
    """When acked_at >= completed_at, state stays 'idle' (user has
    already engaged since the last completion)."""
    from periscope.window_view import build_window_view

    pid = "abc12345"
    clean_state["windows"][pid] = {"completed_at": 5000, "acked_at": 6000}

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pid=pid), now_ts=7000)
    assert view["state"] == "idle"  # NOT promoted to "done"


def test_idle_pane_skips_recapture_when_activity_unchanged(mocker, clean_state):
    from periscope import window_view

    cap = mocker.patch("periscope.window_view.capture", return_value="")  # parses to shell/idle
    w = _window()
    w["activity"] = 500
    window_view.build_window_view(w, now_ts=1000)
    assert cap.call_count == 1
    # Second poll, same activity, cached state is quiet → capture NOT called again.
    window_view.build_window_view(w, now_ts=1001)
    assert cap.call_count == 1


def test_pane_recaptures_when_activity_advances(mocker, clean_state):
    from periscope import window_view

    cap = mocker.patch("periscope.window_view.capture", return_value="")
    w = _window()
    w["activity"] = 500
    window_view.build_window_view(w, now_ts=1000)
    w2 = _window()
    w2["activity"] = 700  # tmux saw new output
    window_view.build_window_view(w2, now_ts=1001)
    assert cap.call_count == 2


def test_working_pane_always_recaptures_even_if_activity_unchanged(mocker, clean_state):
    """Spinner grace + done-edge are non-idempotent, so a working pane is never
    skipped even when activity is stale."""
    from periscope import window_view

    cap = mocker.patch(
        "periscope.window_view.capture",
        # Real Claude status block (status line present) so parse_pane returns
        # agent + spinner → working. A bare "⠋ thinking…" line has no status
        # line and parses to shell, which would never exercise the working path.
        return_value=(
            "some output\n⠋ Thinking…\n  fdy | master | clean\n  24% | ↑235k ↓479 | $17.04 | Opus 4.7 (1M context)"
        ),  # parses agent + spinner → working
    )
    w = _window()
    w["activity"] = 500
    view, _ = window_view.build_window_view(w, now_ts=1000)
    assert view["state"] == "working"
    window_view.build_window_view(w, now_ts=1001)  # same activity
    assert cap.call_count == 2  # working pane re-captured


def test_skipped_pane_still_reflects_fresh_focus(mocker, clean_state):
    """A skipped (quiet) pane still gets fresh focused_at — only capture+parse
    is skipped, not the recency assembly."""
    from periscope import panes, window_view

    mocker.patch("periscope.window_view.capture", return_value="")
    w = _window()
    w["activity"] = 500
    window_view.build_window_view(w, now_ts=1000)
    panes.note_focus(f"{w['session']}:{w['index']}")  # focus shifts to this pane
    expected = panes._focused_at[f"{w['session']}:{w['index']}"]
    view, _ = window_view.build_window_view(w, now_ts=1001)  # activity unchanged → skip capture
    assert view["focused_at"] == expected


def test_window_view_drops_dead_project_workspace_fields(mocker, clean_state, fresh_activity_db):
    """track_id supersedes project_pinned_dir / workspace_id (and the
    project_name/project_archived fields the frontend never read off windows)
    — the view no longer ships any of them."""
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker)
    view, _ = build_window_view(_window(pane_id="%9"), now_ts=1000)
    assert "project_pinned_dir" not in view
    assert "workspace_id" not in view
    assert "project_name" not in view
    assert "project_archived" not in view
    assert "track_id" in view


# ── mem_signal: cycle-hint tiers from claude process stats ───────────────


def test_mem_signal_none_when_healthy():
    from periscope.window_view import mem_signal

    assert mem_signal(None) is None
    assert mem_signal({"pid": 1, "mem_mb": 600, "age_s": 3600}) is None


def test_mem_signal_warn_on_footprint():
    from periscope.window_view import mem_signal

    out = mem_signal({"pid": 1, "mem_mb": 2048, "age_s": 60})
    assert out == {"tier": "warn", "trigger": "mem", "gb": 2.0, "age_s": 60}


def test_mem_signal_warn_on_age_alone():
    from periscope.window_view import mem_signal

    out = mem_signal({"pid": 1, "mem_mb": 500, "age_s": 3 * 86400})
    assert out == {"tier": "warn", "trigger": "age", "gb": 0.5, "age_s": 3 * 86400}


def test_mem_signal_bad_overrides_warn():
    from periscope.window_view import mem_signal

    out = mem_signal({"pid": 1, "mem_mb": 4300, "age_s": 60})
    assert out["tier"] == "bad"
    assert out["gb"] == 4.2


def test_view_surfaces_spawned_by_lineage(mocker, clean_state):
    """spawn_claude has recorded spawned_by since the tool shipped, but the
    payload never carried it — so a chain of delegated sessions rendered as
    unrelated tabs and the dashboard could not show A's work continuing in B."""
    from periscope.window_view import build_window_view

    pid = "d188cde1"
    clean_state["windows"][pid] = {"spawned_by": "2c453c8c"}

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["spawned_by"] == "2c453c8c"


def test_view_names_a_spawner_that_has_already_exited(mocker, clean_state):
    """The name is resolved off the PERSISTED block, not the live window list:
    leads exit, and on a real box the only surviving lineage was a 3-link chain
    whose middle pane was already dead. A live-only join renders nothing for
    exactly the long-chain case lineage exists to make legible."""
    from periscope.window_view import build_window_view

    pid = "b6bde664"
    clean_state["windows"][pid] = {"spawned_by": "d188cde1"}
    # The lead is gone from tmux, but its last_seen name survives (GC'd at 30d).
    clean_state["windows"]["d188cde1"] = {
        "last_seen": {"name": "model-migration", "session": "periscope"},
    }

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert view["spawned_by"] == "d188cde1"
    assert view["spawner_name"] == "model-migration"


def test_view_spawned_by_is_none_for_a_hand_created_pane(mocker, clean_state):
    """The key must always be present so the client can join on it uniformly."""
    from periscope.window_view import build_window_view

    pid = "solo0001"
    clean_state["windows"][pid] = {}

    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": "idle", "spinner": None},
    )
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch("periscope.window_view.capture", return_value="x")

    view, _ = build_window_view(_window(pid=pid), now_ts=1000)
    assert "spawned_by" in view and view["spawned_by"] is None


def test_view_reports_the_launch_effort_from_argv(mocker, clean_state, monkeypatch):
    from periscope import session_status, window_view

    _stub_subsystems(mocker)
    monkeypatch.setattr(session_status, "pane_efforts", lambda: {"%5": "high"})
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert view["launch_effort"] == "high"
    assert view["session_effort"] is None


def test_view_shows_a_set_effort_only_while_the_same_claude_runs(
    mocker,
    clean_state,
    monkeypatch,
):
    # The per-pane control's value is remembered because Claude never reports
    # effort back. A new claude in the same pane starts fresh, so the label
    # must not follow it.
    from periscope import session_status, window_view
    from periscope.store import set_window_fields

    _stub_subsystems(mocker)
    set_window_fields(
        "abc12345",
        session_effort={"value": "low", "claude_pid": 4242},
        session_model={"value": "sonnet", "claude_pid": 4242},
    )
    monkeypatch.setattr(session_status, "pane_claude_pids", lambda: {"%5": 4242})
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert (view["session_effort"], view["session_model"]) == ("low", "sonnet")

    monkeypatch.setattr(session_status, "pane_claude_pids", lambda: {"%5": 9999})
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert (view["session_effort"], view["session_model"]) == (None, None)


# --- pending_permission: the request a banner's Allow / Deny answers ----------

# What the hook stores for `touch probe.txt` (pane_permission_hook.match_key):
# a digest the server never reads, only hands to panes.dialog_matches.
_BASH_KEY = "sha256:" + hashlib.sha256(b"touchprobe.txt").hexdigest()


def _permission_row(
    act,
    pane_id: str,
    request_id: str,
    created_at: float,
    summary: str = "touch probe.txt",
    tool: str = "Bash",
    match_key: str | None = _BASH_KEY,
) -> None:
    """A row as pane_permission_hook.py writes it."""
    with act._LOCK:
        c = act._conn()
        c.execute(
            "INSERT INTO pane_permissions "
            "(pane_id, session_id, agent_id, request_id, tool, summary, match_key, created_at) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (pane_id, "sid-1", None, request_id, tool, summary, match_key, created_at),
        )
        c.commit()


def _waiting_on(mocker, waiting_for: str | None, state: str = "needs-input"):
    _stub_subsystems(mocker, pane_content="x")
    mocker.patch(
        "periscope.window_view.parse_pane",
        return_value={"agent": "claude", "state": state, "spinner": None, "waiting_for": waiting_for},
    )


def test_view_publishes_the_one_permission_request_of_this_wait(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    _waiting_on(mocker, "permission prompt")
    # Answered before this wait began: not the dialog on screen.
    _permission_row(fresh_activity_db, "%5", "0ld0000000000000", 990.0, summary="ls")
    # Stamped by the hook just before the dialog rendered, a poll before needs_since.
    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    # Another pane's prompt is its own.
    _permission_row(fresh_activity_db, "%6", "ffff000000000000", 1000.0)
    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["needs_since"] == 1000
    # match_key stays server-side: only the endpoint's screen check reads it.
    assert view["pending_permission"] == {
        "request_id": "a1b2c3d4e5f60718",
        "tool": "Bash",
        "summary": "touch probe.txt",
    }


def test_view_has_no_pending_permission_without_a_row(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    _waiting_on(mocker, "permission prompt")
    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["pending_permission"] is None


def test_view_has_no_pending_permission_when_two_requests_fit(mocker, clean_state, fresh_activity_db):
    # Parallel tool calls each asking (or two prompts inside one poll): which
    # one the dialog shows can't be told, so the banner offers Open only.
    from periscope.window_view import build_window_view

    _waiting_on(mocker, "Permission Prompt")
    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    _permission_row(fresh_activity_db, "%5", "b1b2c3d4e5f60718", 999.8)
    view, _ = build_window_view(_window(), now_ts=1000)
    assert view["pending_permission"] is None


def test_view_has_no_pending_permission_outside_a_permission_wait(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    _waiting_on(mocker, "approve AskUserQuestion")
    assert build_window_view(_window(), now_ts=1000)[0]["pending_permission"] is None
    _waiting_on(mocker, None, state="working")
    assert build_window_view(_window(), now_ts=1000)[0]["pending_permission"] is None


def test_pending_permission_matches_waiting_for_case_insensitively(fresh_activity_db):
    from periscope.window_view import pending_permission_for

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    assert pending_permission_for("%5", "needs-input", "Permission Prompt", 1000)["request_id"] == "a1b2c3d4e5f60718"
    # needs_since 0 means "not waiting": no episode to scope the rows to.
    assert pending_permission_for("%5", "needs-input", "permission prompt", 0) is None


def test_pending_permission_row_carries_the_match_key_the_published_one_drops(fresh_activity_db):
    from periscope.window_view import pending_permission_for, pending_permission_row

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) == {
        "request_id": "a1b2c3d4e5f60718",
        "tool": "Bash",
        "summary": "touch probe.txt",
        "match_key": _BASH_KEY,
        "created_at": 999.4,
    }
    published = pending_permission_for("%5", "needs-input", "permission prompt", 1000)
    assert "match_key" not in published
    assert "created_at" not in published


@pytest.mark.parametrize("match_key", [None, ""])
def test_a_request_without_a_match_key_gets_no_allow(fresh_activity_db, match_key):
    # A tool whose dialog can't be checked for an exact match (WebFetch, an
    # MCP tool, NotebookEdit — the hook stores no key): the banner is Open-only.
    from periscope.window_view import pending_permission_for, pending_permission_row

    _permission_row(
        fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4, tool="WebFetch", summary="https://x", match_key=match_key
    )
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None
    assert pending_permission_for("%5", "needs-input", "permission prompt", 1000) is None


def test_an_unkeyed_row_still_counts_against_the_one_row_rule(fresh_activity_db):
    # Two requests in one wait, only one of them verifiable: the dialog on
    # screen may be the other one, so neither is named.
    from periscope.window_view import pending_permission_row

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 999.4)
    _permission_row(fresh_activity_db, "%5", "b1b2c3d4e5f60718", 999.8, tool="WebFetch", match_key=None)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None


def test_the_window_reaches_exactly_five_seconds_before_needs_since(fresh_activity_db):
    from periscope.window_view import pending_permission_row

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 995.0)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000)["request_id"] == "a1b2c3d4e5f60718"
    _permission_row(fresh_activity_db, "%6", "b1b2c3d4e5f60718", 994.99)
    assert pending_permission_row("%6", "needs-input", "permission prompt", 1000) is None


def test_a_row_stamped_after_needs_since_still_counts(fresh_activity_db):
    # needs_since is the build's floored now_ts, taken before its fan-out reads
    # the session file: the hook can stamp mid-build, after it.
    from periscope.window_view import pending_permission_row

    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 1000.6)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000)["request_id"] == "a1b2c3d4e5f60718"


def test_view_publishes_a_permission_request_from_the_session_file(mocker, clean_state, fresh_activity_db):
    # The real path: a mapped pane's state and waiting_for come from Claude's
    # session file, not the scrape (a permission dialog's footer is outside
    # parse_pane's family).
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker, pane_content="x")
    mocker.patch(
        "periscope.window_view.session_state_for",
        return_value={"state": "needs-input", "status": "waiting", "waiting_for": "permission prompt"},
    )
    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 997.0)
    view, _ = build_window_view(_window(), now_ts=1000)
    assert (view["state"], view["needs_since"]) == ("needs-input", 1000)
    assert view["pending_permission"] == {
        "request_id": "a1b2c3d4e5f60718",
        "tool": "Bash",
        "summary": "touch probe.txt",
    }


def test_a_request_just_outside_the_window_is_logged_once_per_wait(fresh_activity_db, caplog):
    import logging

    from periscope.window_view import pending_permission_row

    caplog.set_level(logging.INFO, logger="periscope")  # prod's level
    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 990.0)
    for _ in range(3):  # every tick of the same wait
        assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None
    misses = [r for r in caplog.records if "too narrow" in r.getMessage()]
    assert len(misses) == 1
    assert misses[0].levelno == logging.INFO and "%5" in misses[0].getMessage()


def test_a_wait_with_no_request_anywhere_logs_nothing(fresh_activity_db, caplog):
    # A pane whose Claude hasn't loaded the hook: Open only, and not a miss.
    import logging

    from periscope.window_view import pending_permission_row

    caplog.set_level(logging.INFO, logger="periscope")  # prod's level
    _permission_row(fresh_activity_db, "%5", "a1b2c3d4e5f60718", 980.0)  # an older wait's
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None
    assert not [r for r in caplog.records if "too narrow" in r.getMessage()]


def test_a_db_error_leaves_the_banner_open_only_not_the_card_an_error(
    mocker, clean_state, fresh_activity_db, monkeypatch, caplog
):
    import sqlite3

    from periscope import window_view

    monkeypatch.setattr(window_view, "_permission_error_logged_at", 0.0)
    mocker.patch.object(
        window_view.activity, "pane_permissions_since", side_effect=sqlite3.OperationalError("database is locked")
    )
    _waiting_on(mocker, "permission prompt")
    view, _ = window_view.build_window_view(_window(), now_ts=1000)
    assert view["state"] == "needs-input"
    assert view["pending_permission"] is None
    # Logged, but not again on the next tick.
    assert window_view.pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None
    assert len([r for r in caplog.records if "Open only" in r.getMessage()]) == 1


# --- THI-452: back-to-back permission prompts (<5 s apart) --------------------


def test_back_to_back_prompts_within_5s_answered_in_terminal_both_get_allow(mocker, clean_state, fresh_activity_db):
    """Write then Edit <5 s apart, first answered in the terminal: once a poll
    sees the pane leave needs-input, the first prompt's row is retired so the
    second banner still gets Allow."""
    from periscope.window_view import build_window_view

    # Wait 1: Write at t=1000.0, seen at now_ts=1001.
    _permission_row(fresh_activity_db, "%5", "req1", 1000.0, tool="Write", summary="/a/foo.py", match_key="/a/foo.py")
    _waiting_on(mocker, "permission prompt")
    v1, _ = build_window_view(_window(), now_ts=1001)
    assert v1["pending_permission"]["request_id"] == "req1"

    # Answered in terminal -> pane is working at now_ts=1002.
    _waiting_on(mocker, None, state="working")
    v2, _ = build_window_view(_window(), now_ts=1002)
    assert v2["pending_permission"] is None

    # Wait 2: Edit at t=1002.8 (only 2.8 s after req1, well inside the 5 s lookback).
    _permission_row(fresh_activity_db, "%5", "req2", 1002.8, tool="Edit", summary="/a/foo.py", match_key="/a/foo.py")
    _waiting_on(mocker, "permission prompt")
    v3, _ = build_window_view(_window(), now_ts=1003)
    assert v3["needs_since"] == 1003
    assert v3["pending_permission"] == {
        "request_id": "req2",
        "tool": "Edit",
        "summary": "/a/foo.py",
    }


def test_three_back_to_back_prompts_within_5s_all_get_allow(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    for i, (row_at, wait_ts, work_ts) in enumerate([(1000.0, 1001, 1002), (1002.2, 1003, 1004), (1004.2, 1005, 1006)]):
        req = f"req{i}"
        _permission_row(fresh_activity_db, "%5", req, row_at, summary=f"cmd {i}")
        _waiting_on(mocker, "permission prompt")
        view, _ = build_window_view(_window(), now_ts=wait_ts)
        assert view["pending_permission"]["request_id"] == req
        _waiting_on(mocker, None, state="working")
        build_window_view(_window(), now_ts=work_ts)


def test_back_to_back_prompt_after_idle_transition_gets_allow(mocker, clean_state, fresh_activity_db):
    # User pressed Escape/denied in terminal -> pane went straight to idle/done,
    # then a new prompt arrived <5 s later.
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(activity=1), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    _waiting_on(mocker, None, state="idle")
    build_window_view(_window(activity=2), now_ts=1002)

    _permission_row(fresh_activity_db, "%5", "req2", 1002.5)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(activity=3), now_ts=1003)[0]["pending_permission"]["request_id"] == "req2"


def test_hook_firing_before_working_poll_now_ts_is_not_dropped(mocker, clean_state, fresh_activity_db):
    """Poll 2's cached session read saw `working` while `now_ts=1002`, even
    though prompt 2's hook already stamped `created_at=1001.5`. Retiring by the
    previous wait's row timestamp (1000.0), not Poll 2's wall-clock `now_ts`,
    keeps prompt 2 intact."""
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    # Prompt 2 arrives at 1001.5, BEFORE Poll 2's now_ts=1002 sees working.
    _permission_row(fresh_activity_db, "%5", "req2", 1001.5)
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)

    _waiting_on(mocker, "permission prompt")
    v3, _ = build_window_view(_window(), now_ts=1003)
    assert v3["pending_permission"]["request_id"] == "req2"


def test_prompt_1_stamped_after_its_needs_since_still_retires_cleanly(mocker, clean_state, fresh_activity_db):
    # Row 1 landed mid-build at 1000.6 (> needs_since=1000). Retiring by
    # created_at (1000.6), not prev needs_since (1000), still excludes Row 1.
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.6)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1000)[0]["pending_permission"]["request_id"] == "req1"

    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)

    _permission_row(fresh_activity_db, "%5", "req2", 1002.4)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1003)[0]["pending_permission"]["request_id"] == "req2"


def test_unkeyed_first_prompt_retires_so_keyed_second_prompt_gets_allow(mocker, clean_state, fresh_activity_db):
    # Wait 1 is WebFetch (no match_key -> Open only). Once answered, its row
    # must still retire so Wait 2 (Edit, <5 s later) doesn't see 2 rows.
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0, tool="WebFetch", summary="https://x", match_key=None)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"] is None

    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)

    _permission_row(fresh_activity_db, "%5", "req2", 1002.5, tool="Edit", summary="/a/f.py", match_key="/a/f.py")
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1003)[0]["pending_permission"]["request_id"] == "req2"


def test_parallel_tool_calls_still_return_none_even_after_an_earlier_prompt(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    # Wait 1: single prompt, answered.
    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)

    # Wait 2: two parallel tool calls pending at once -> Open only.
    _permission_row(fresh_activity_db, "%5", "req2", 1002.5)
    _permission_row(fresh_activity_db, "%5", "req3", 1002.6)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1003)[0]["pending_permission"] is None


def test_parallel_call_arriving_mid_wait_revokes_allow(mocker, clean_state, fresh_activity_db):
    # Poll 1 saw req1 alone; req2 arrived while the same wait is still open.
    # Once the pane leaves needs-input, BOTH req1 and req2 must be retired so a
    # working flicker fails closed (None) and a genuinely new req3 gets Allow.
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    _permission_row(fresh_activity_db, "%5", "req2", 1001.5)
    assert build_window_view(_window(), now_ts=1002)[0]["pending_permission"] is None

    # Wait ends (both rows retired).
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1003)

    # Flicker back to needs-input with no new row -> fails closed (req2 retired).
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1004)[0]["pending_permission"] is None

    # A fresh req3 (<5 s after req2) gets Allow.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1004)
    _permission_row(fresh_activity_db, "%5", "req3", 1004.5)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1005)[0]["pending_permission"]["request_id"] == "req3"


def test_three_parallel_calls_all_retire_so_working_flicker_never_publishes_third(
    mocker, clean_state, fresh_activity_db
):
    """3 parallel calls (r1, r2, r3): retiring only LIMIT 2 oldest would leave
    r3 unretired and publish r3 when r2 is on screen. Newest-first retires the
    true max (r3), so a working flicker fails closed (None), and a genuinely
    new r4 afterwards gets Allow."""
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "r1", 1000.0)
    _permission_row(fresh_activity_db, "%5", "r2", 1000.1)
    _permission_row(fresh_activity_db, "%5", "r3", 1000.2)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"] is None

    # Brief working flicker between r1 and r2: all three rows retired.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)

    # r2 now showing (no new hook): fails closed (None), never publishes r3.
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1003)[0]["pending_permission"] is None

    # After all three are answered, a fresh r4 (<5 s later) gets Allow.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1003)
    _permission_row(fresh_activity_db, "%5", "r4", 1003.5)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1004)[0]["pending_permission"]["request_id"] == "r4"


def test_cold_start_restart_fails_closed_when_two_rows_sit_within_5s(mocker, clean_state, fresh_activity_db):
    """After a server restart in-memory retirement state is gone: two rows
    inside the 5 s window fail closed (Open only) instead of guessing, while a
    single still-waiting row restored from persisted needs_since still works."""
    from periscope import panes, window_view

    # Single prompt still open across restart (restored from state.json).
    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    clean_state["windows"]["abc12345"] = {"completed_at": 0, "acked_at": 0, "needs_since": 1001}
    _waiting_on(mocker, "permission prompt")
    assert window_view.build_window_view(_window(), now_ts=1002)[0]["pending_permission"]["request_id"] == "req1"

    # Simulate restart after req1 was answered and req2 arrived <5 s later.
    panes._prev_state.clear()
    panes._needs_since.clear()
    window_view._reset_permission_state()
    clean_state["windows"]["abc12345"] = {"completed_at": 0, "acked_at": 0, "needs_since": 0}
    _permission_row(fresh_activity_db, "%5", "req2", 1002.5)
    assert window_view.build_window_view(_window(), now_ts=1003)[0]["pending_permission"] is None


def test_split_window_pane_switch_does_not_retire_unfocused_waiting_pane(mocker, clean_state, fresh_activity_db):
    """In a split window sharing one pid, focusing sibling pane %6 while %5 is
    waiting pops window-level _needs_since[pid], but must NOT retire %5's open
    wait: returning to %5 keeps req1, and a subagent/parallel req2 arriving in
    the meantime fails closed (None) instead of publishing req2 over req1."""
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(pane_id="%5"), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    # Focus moves to sibling pane %6 (same window pid) which is working.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(pane_id="%6"), now_ts=1002)

    # Focus returns to %5 (still waiting on req1; new needs_since=1003): keeps req1.
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(pane_id="%5"), now_ts=1003)[0]["pending_permission"]["request_id"] == "req1"

    # Focus moves to %6 again while a second row req2 arrives for %5.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(pane_id="%6"), now_ts=1004)
    _permission_row(fresh_activity_db, "%5", "req2", 1004.2)

    # Focus returns to %5: req1 is NOT retired, so both rows are seen -> None.
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(pane_id="%5"), now_ts=1005)[0]["pending_permission"] is None


def test_unknown_state_and_ask_user_question_preserve_permission_tracking(mocker, clean_state, fresh_activity_db):
    from periscope.window_view import build_window_view

    # Active wait must NOT be retired by transient unknown state.
    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"
    _waiting_on(mocker, None, state="unknown")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"] is None
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    # Leave needs-input (retires req1), then have an AskUserQuestion wait, then
    # a second permission prompt: the retired cutoff survives the intervening wait.
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1002)
    _waiting_on(mocker, "approve AskUserQuestion")
    assert build_window_view(_window(), now_ts=1003)[0]["pending_permission"] is None
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=1003)
    _permission_row(fresh_activity_db, "%5", "req2", 1003.5)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1004)[0]["pending_permission"]["request_id"] == "req2"


def test_failed_capture_without_session_does_not_retire_active_wait(mocker, clean_state, fresh_activity_db):
    """A transient capture() error (state='unknown' for a sticky Claude pane,
    'error' once sticky expires) provides no evidence
    the pane left needs-input and must not retire an open permission wait."""
    from periscope import panes
    from periscope.window_view import build_window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    # Capture fails while session_state_for is None and pane is sticky Claude -> state='unknown'.
    mocker.patch("periscope.window_view.session_state_for", return_value=None)
    mocker.patch("periscope.window_view.capture", side_effect=RuntimeError("tmux glitch"))
    err_view, _ = build_window_view(_window(), now_ts=1002)
    assert err_view["state"] == "unknown"

    # Capture fails after sticky agent expires -> smooth_parsed keeps state='error'.
    panes._agent_last_seen.clear()
    expired_view, _ = build_window_view(_window(), now_ts=1002)
    assert expired_view["state"] == "error"

    # When capture recovers, req1 is STILL unretired and published.
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(activity=1), now_ts=1003)[0]["pending_permission"]["request_id"] == "req1"


def test_stale_concurrent_working_poll_cannot_retire_newer_wait(mocker, clean_state, fresh_activity_db, monkeypatch):
    """Even within the same integer second (and across seconds where
    record_state_transition pops _needs_since), a delayed working poll whose
    monotonic observed_at predates the newer wait cannot retire it."""
    from periscope import window_view

    # Poll B starts at mono=200.0 (now_ts=1003), observes Wait 2 (req2 at 1002.5).
    # Delayed Poll A had started earlier at mono=199.5 (same second now_ts=1003)
    # and another stale Poll A2 from mono=199.0 (now_ts=1002).
    mono = [200.0]
    monkeypatch.setattr(window_view.time, "monotonic", lambda: mono[0])

    _permission_row(fresh_activity_db, "%5", "req2", 1002.5)
    _waiting_on(mocker, "permission prompt")
    assert window_view.build_window_view(_window(), now_ts=1003)[0]["pending_permission"]["request_id"] == "req2"

    # Stale same-second working poll (mono=199.5 < 200.0) and cross-second working poll (mono=199.0 < 200.0).
    _waiting_on(mocker, None, state="working")
    mono[0] = 199.5
    window_view.build_window_view(_window(), now_ts=1003)
    mono[0] = 199.0
    window_view.build_window_view(_window(), now_ts=1002)

    # Next waiting poll (mono=201.0, now_ts=1004): req2 is STILL live and published.
    _waiting_on(mocker, "permission prompt")
    mono[0] = 201.0
    assert window_view.build_window_view(_window(), now_ts=1004)[0]["pending_permission"]["request_id"] == "req2"


def test_pending_permission_row_is_read_only_and_never_retires_active_wait(mocker, clean_state, fresh_activity_db):
    """POST /api/pane/permission calls pending_permission_row with a cached
    session read; a stale 'working' reading there must not retire a live wait."""
    from periscope.window_view import build_window_view, pending_permission_row

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=1001)[0]["pending_permission"]["request_id"] == "req1"

    assert pending_permission_row("%5", "working", None, 0) is None
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1001)["request_id"] == "req1"


def test_concurrent_retirement_mid_query_aborts_stale_poll_without_poisoning_wait_seen(
    mocker, clean_state, fresh_activity_db
):
    """If note_permission_answered retires req1 while a poll's SQLite query is
    in flight (and req2 arrives at the same instant), Lock 2 sees that
    _permission_retired_at advanced since Lock 1, returns None, and does not
    record req2 under the stale poll so the next poll publishes req2 cleanly."""
    from periscope import window_view

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    real_query = window_view.activity.pane_permissions_since

    def interleaved(pane_id, since, *, after=None):
        # Simulate POST /api/pane/permission retiring req1 and req2 landing
        # after Lock 1 read retired=0.0, before SQLite finishes.
        window_view.note_permission_answered(pane_id, 1000.0)
        _permission_row(fresh_activity_db, pane_id, "req2", 1001.2)
        return real_query(pane_id, since, after=after)

    mocker.patch.object(window_view.activity, "pane_permissions_since", side_effect=interleaved, autospec=False)
    _waiting_on(mocker, "permission prompt")
    assert window_view.build_window_view(_window(), now_ts=1001)[0]["pending_permission"] is None

    # Restoring the real query: req2 was NOT poisoned/retired and is published.
    mocker.patch.object(window_view.activity, "pane_permissions_since", side_effect=real_query)
    assert window_view.build_window_view(_window(), now_ts=1002)[0]["pending_permission"]["request_id"] == "req2"


def test_note_permission_answered_retires_row_even_without_working_poll(fresh_activity_db):
    from periscope.window_view import note_permission_answered, pending_permission_row

    _permission_row(fresh_activity_db, "%5", "req1", 1000.0)
    row = pending_permission_row("%5", "needs-input", "permission prompt", 1001)
    assert row["request_id"] == "req1"

    # Endpoint sends key and retires req1 (at 1000.0).
    note_permission_answered("%5", row["created_at"])
    # Before req2 arrives, req1 is no longer published.
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1001) is None

    # Exact boundary: a row stamped at the exact retired timestamp is excluded;
    # one stamped strictly after is included (even if needs_since didn't advance).
    _permission_row(fresh_activity_db, "%5", "same_ts", 1000.0)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1001) is None
    _permission_row(fresh_activity_db, "%5", "req2", 1000.001)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1001)["request_id"] == "req2"

    # Two parallel calls after an answered row still return None.
    _permission_row(fresh_activity_db, "%5", "req3", 1000.002)
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1001) is None


def test_miss_logger_ignores_already_retired_rows_in_lookback_band(mocker, clean_state, fresh_activity_db, caplog):
    import logging

    from periscope.window_view import build_window_view, pending_permission_row

    caplog.set_level(logging.INFO, logger="periscope")
    # Wait 1 at t=990.0, seen and retired.
    _permission_row(fresh_activity_db, "%5", "req1", 990.0)
    _waiting_on(mocker, "permission prompt")
    assert build_window_view(_window(), now_ts=991)[0]["pending_permission"]["request_id"] == "req1"
    _waiting_on(mocker, None, state="working")
    build_window_view(_window(), now_ts=992)

    # Wait 2 at t=1000 has no new row (e.g. hook missed): req1 at 990.0 sits in
    # [985, 995), but it was already retired so it must not log "too narrow?".
    assert pending_permission_row("%5", "needs-input", "permission prompt", 1000) is None
    assert not [r for r in caplog.records if "too narrow" in r.getMessage()]


def test_view_stamps_ctx_window_from_status_line_model(mocker, clean_state):
    """THI-427: STATUS_RE model labels expose ctx_window (1M vs 200k) even
    before transcript cost pressure attaches; non-Claude panes stay None."""
    from periscope.window_view import build_window_view

    _stub_subsystems(
        mocker,
        pane_content="hello\n  24% | ↑235k ↓479 | $17.04 | Opus 4.7 (1M context)\n",
    )
    view_1m, _ = build_window_view(_window(pid="p1", pane_id="%1", index=0), now_ts=1000)
    assert view_1m["ctx_window"] == 1_000_000

    _stub_subsystems(
        mocker,
        pane_content="hello\n  42% | ↑84k ↓479 | $1.20 | Sonnet 4.6\n",
    )
    view_200k, _ = build_window_view(_window(pid="p2", pane_id="%2", index=1), now_ts=1000)
    assert view_200k["ctx_window"] == 200_000

    _stub_subsystems(mocker, pane_content="$ ls\n")
    view_shell, _ = build_window_view(_window(pid="p3", pane_id="%3", index=2), now_ts=1000)
    assert view_shell["ctx_window"] is None


# --- verbatim question on live needs-input panes ----------------------------


def test_view_publishes_verbatim_question_from_screen_or_transcript_only_while_waiting(mocker, clean_state):
    from periscope import window_view
    from periscope.window_view import build_window_view

    _stub_subsystems(mocker, pane_content="x")
    mocker.patch.object(window_view, "session_id_for_pane", return_value="sid-1")
    mocker.patch.object(
        window_view,
        "session_state_for",
        return_value={"state": "needs-input", "status": "waiting", "waiting_for": "approve AskUserQuestion"},
    )
    ask_q = mocker.patch.object(window_view, "pending_question_for_session", return_value="Transcript question?")
    # Screen dialog question wins over transcript fallback (handles active multi-tab questions).
    mocker.patch.object(
        window_view,
        "parse_pane",
        return_value={
            "agent": "claude",
            "state": "needs-input",
            "needs_input": True,
            "asked_question": False,
            "question": "Screen question?",
        },
    )
    view, _ = build_window_view(_window(), now_ts=1001)
    assert view["question"] == "Screen question?"
    ask_q.assert_not_called()

    # When screen has no dialog question yet, stale soft question is cleared and transcript fallback provides it.
    mocker.patch.object(
        window_view,
        "parse_pane",
        return_value={
            "agent": "claude",
            "state": "needs-input",
            "needs_input": True,
            "asked_question": True,
            "question": "Stale soft question?",
        },
    )
    view2, _ = build_window_view(_window(activity=2), now_ts=1002)
    assert view2["question"] == "Transcript question?"

    # Leaving needs-input clears question.
    mocker.patch.object(
        window_view,
        "session_state_for",
        return_value={"state": "working", "status": "busy", "waiting_for": None},
    )
    view3, _ = build_window_view(_window(activity=3), now_ts=1003)
    assert view3["question"] is None


def test_build_window_view_publishes_api_error_code(mocker, clean_state):
    from periscope.window_view import build_window_view

    status = "  17% | ↑30k ↓74 | $0.50 | Opus 4.7 (1M context)"
    _stub_subsystems(
        mocker,
        pane_content=f"  ⎿  API Error: 503 Service Unavailable\n❯\n{status}\n",
    )
    view, _ = build_window_view(_window(activity=1), now_ts=1000)
    assert view["api_error"] is True
    assert view["api_error_code"] == 503

    _stub_subsystems(
        mocker,
        pane_content=f"⏺ API Error: The response stopped arriving.\n❯\n{status}\n",
    )
    view2, _ = build_window_view(_window(activity=2), now_ts=1001)
    assert view2["api_error"] is True
    assert view2["api_error_code"] is None
