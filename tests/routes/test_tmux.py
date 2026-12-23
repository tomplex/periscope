"""Tests for POST /api/tmux/restore."""

import subprocess


def test_restore_starts_tmux_when_stopped(client, mocker, monkeypatch, tmp_path):
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "periscope-route-test")
    monkeypatch.setenv("HOME", str(tmp_path))
    run = mocker.patch(
        "subprocess.run",
        side_effect=[
            subprocess.CompletedProcess([], 1, "", "no server running on /tmp/tmux-501/periscope-route-test\n"),
            subprocess.CompletedProcess([], 0, "", ""),
        ],
    )
    kick = mocker.patch("periscope.state_hub.kick")

    r = client.post("/api/tmux/restore")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "status": "started"}
    assert [c.args[0][:4] for c in run.call_args_list] == [
        ["tmux", "-L", "periscope-route-test", "list-sessions"],
        ["tmux", "-L", "periscope-route-test", "new-session"],
    ]
    kick.assert_called_once()


def test_restore_is_noop_when_server_already_running(client, mocker):
    run = mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess([], 0, "periscope: 2 windows\n", ""),
    )
    kick = mocker.patch("periscope.state_hub.kick")

    r = client.post("/api/tmux/restore")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "status": "already_running"}
    assert run.call_count == 1
    assert run.call_args.args[0][-1] == "list-sessions"
    kick.assert_not_called()


def test_restore_returns_500_on_start_failure(client, mocker):
    mocker.patch("periscope.tmux.start_server", side_effect=RuntimeError("tmux new-session failed: boom"))

    r = client.post("/api/tmux/restore")
    assert r.status_code == 500
    assert "boom" in r.json()["detail"]


def test_restore_blocks_cross_origin_post(client, mocker):
    start = mocker.patch("periscope.tmux.start_server")

    r = client.post("/api/tmux/restore", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    start.assert_not_called()
