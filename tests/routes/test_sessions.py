"""Tests for /api/session/* and /api/window/*.

POST /api/session/new was retired; session creation is now handled by
POST /api/open (open_ops.ensure_session). Tests for session/new have been
removed; the equivalent coverage lives in tests/test_open_ops.py.
"""

import time

import pytest

from tests.conftest import needs_tmux


def _patch(mocker, name, **kwargs):
    """Patch in either the route module (post-extract) or server (pre)."""
    for prefix in (f"periscope.routes.sessions.{name}", f"server.{name}"):
        try:
            return mocker.patch(prefix, **kwargs)
        except (AttributeError, ModuleNotFoundError):
            continue
    return None


def _fake_window_tmux(index="3", pane_id="%new"):
    """tmux() side_effect for the plain-window path: window_id → index/pane_id
    via display-message; other calls → ''."""

    def fake(*a):
        if a and a[0] == "display-message":
            if "#{window_index}" in a:
                return index
            if "#{pane_id}" in a:
                return pane_id
        return ""

    return fake


def test_window_new_simple_shell(client, mocker, fresh_activity_db):
    # `session` is now a track id. An unknown track → cwd ~/dev; the window is
    # created in MANAGED_SESSION; the new pane is tagged into the track param.
    from periscope import config

    tmux_mock = _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%new"))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@9"))  # new-window → window_id
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # has-session: exists
    _patch(mocker, "mint_pid", return_value="feed0001")
    r = client.post("/api/window/new?session=untracked&mode=shell")
    body = r.json()
    assert body["ok"] is True
    assert body["session"] == config.MANAGED_SESSION
    assert body["index"] == 3
    assert body["target"] == f"{config.MANAGED_SESSION}:3"
    # `@periscope_id` is chained onto the spawn command — never a follow-up set-option.
    created = next(list(c.args) for c in mutate.call_args_list if c.args[0] == "new-window")
    assert created[-7:] == [";", "set-option", "-w", "-t", f"={config.MANAGED_SESSION}:", "@periscope_id", "feed0001"]
    assert not any(c.args and c.args[0] == "set-option" for c in tmux_mock.call_args_list)
    assert not any(c.args and c.args[0] == "set-option" for c in mutate.call_args_list)
    assert fresh_activity_db.get_pane_track("feed0001") == "untracked"


def test_window_new_codex_builds_typed_command(client, mocker, fresh_activity_db, tmp_path):
    cwd = tmp_path / "repo with spaces"
    cwd.mkdir()
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%codex"))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@9"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    _patch(mocker, "mint_pid", return_value="feed0002")
    send = mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.config.codex_exec", return_value="/opt/Codex CLI/codex")

    r = client.post(
        "/api/window/new",
        params={
            "session": "untracked",
            "mode": "agent",
            "agent": "codex",
            "cwd": str(cwd),
        },
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["agent"] == "codex"
    assert body["exec"] == f"'/opt/Codex CLI/codex' -C '{cwd}'"
    send.assert_called_once_with(body["target"], body["exec"])


def test_window_new_antigravity_runs_plain_agy_in_the_cwd(client, mocker, fresh_activity_db, tmp_path):
    # agy has no directory flag, so the directory is the window's; the header's
    # effort pin and Claude's account stay out of its command line.
    cwd = tmp_path / "repo with spaces"
    cwd.mkdir()
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%agy"))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@9"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    _patch(mocker, "mint_pid", return_value="feed0003")
    send = mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.store.get_settings", return_value={"spawn_effort": "xhigh"})

    r = client.post(
        "/api/window/new",
        params={"session": "untracked", "mode": "agent", "agent": "antigravity", "cwd": str(cwd)},
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["agent"], body["exec"], body["effort"]) == ("antigravity", "agy", "default")
    created = next(c.args for c in mutate.call_args_list if c.args[0] == "new-window")
    assert created[created.index("-c") + 1] == str(cwd)
    send.assert_called_once_with(body["target"], "agy")


def test_window_new_antigravity_carries_the_launchers_model_and_effort(client, mocker, fresh_activity_db, tmp_path):
    # agy reads both from its own flags; ANTHROPIC_MODEL on its window would only
    # reach a hand-typed claude there.
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%agy"))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@9"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    _patch(mocker, "mint_pid", return_value="feed0004")
    send = mocker.patch("periscope.tmux.send_launch_cmd")

    r = client.post(
        "/api/window/new",
        params={
            "session": "untracked",
            "mode": "agent",
            "agent": "antigravity",
            "cwd": str(tmp_path),
            "model": "gemini-4-neon",
            "effort": "high",
        },
    )

    assert r.status_code == 200, r.text
    assert r.json()["exec"] == "agy --model gemini-4-neon --effort high"
    created = next(c.args for c in mutate.call_args_list if c.args[0] == "new-window")
    assert not any("ANTHROPIC_MODEL" in str(a) for a in created)
    send.assert_called_once_with(r.json()["target"], "agy --model gemini-4-neon --effort high")


def test_window_new_codex_carries_the_launchers_model_and_effort(client, mocker, fresh_activity_db, tmp_path):
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%codex"))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@9"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    _patch(mocker, "mint_pid", return_value="feed0005")
    send = mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.config.codex_exec", return_value="codex")

    r = client.post(
        "/api/window/new",
        params={
            "session": "untracked",
            "mode": "agent",
            "agent": "codex",
            "cwd": str(tmp_path),
            "model": "gpt-6.2-sol",
            "effort": "xhigh",
        },
    )

    assert r.status_code == 200, r.text
    assert r.json()["exec"] == f"codex -C {tmp_path} -m gpt-6.2-sol -c model_reasoning_effort=xhigh"
    created = next(c.args for c in mutate.call_args_list if c.args[0] == "new-window")
    assert not any("ANTHROPIC_MODEL" in str(a) for a in created)
    send.assert_called_once_with(r.json()["target"], r.json()["exec"])


def test_window_new_rejects_invalid_agent(client):
    r = client.post("/api/window/new?session=untracked&mode=agent&agent=other")
    assert r.status_code == 422


def test_window_new_refuses_an_antigravity_resume(client, mocker):
    # The generic resume below it is Claude's: it would run `claude --resume <agy conversation id>`.
    resume = mocker.patch("periscope.resume.resume_claude")
    r = client.post(
        "/api/window/new",
        params={"session": "t", "mode": "resume", "agent": "antigravity", "resume_id": "0a451c69"},
    )
    assert r.status_code == 400
    resume.assert_not_called()


def test_window_new_resume_unknown_session_id(client, mocker):
    mocker.patch("periscope.resume.jsonl_for_session", return_value=None)
    r = client.post("/api/window/new?session=resumes&mode=resume&resume_id=nope")
    assert r.status_code == 404
    assert r.json()["detail"] == "Claude has no transcript for session nope"


def test_window_new_resume_routes_the_account_through_the_chooser(client, mocker):
    from periscope.launch_policy import Launch

    resume = mocker.patch(
        "periscope.resume.resume_claude",
        return_value={
            "ok": True,
            "session": "resumes",
            "index": 3,
            "target": "resumes:3",
            "mode": "resume",
            "resumed_session_id": "abc",
        },
    )
    mocker.patch(
        "periscope.usage.choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )
    r = client.post("/api/window/new?session=resumes&mode=resume&resume_id=abc")
    assert r.status_code == 200
    assert resume.call_args.kwargs.get("account") == "b"  # unnamed → the chooser's pick
    client.post("/api/window/new?session=resumes&mode=resume&resume_id=abc&account=default")
    assert resume.call_args.kwargs.get("account") == "default"  # explicit passes through


def test_window_new_resume_honours_caller_exec_cmd(mocker, tmp_path):
    """The create-session branch used to rebuild the command from scratch and
    throw the caller's away — silently dropping whatever flags the caller
    composed, on exactly the branch that runs after a tmux restart. (The
    account no longer rides on the command string; it is a tmux `-e` arg.)"""
    from periscope import resume, turns

    sent: list[str] = []

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.tmux._run", return_value=(1, ""))  # nonzero code → no session → create branch
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "0"))
    mocker.patch("periscope.tmux.send_launch_cmd", side_effect=lambda target, cmd: sent.append(cmd))
    mocker.patch.dict(turns._resuming, clear=True)

    result = resume.resume_claude("resumes", "abc", exec_cmd="PFX=1 claude --resume abc")

    assert sent, "nothing sent"
    assert sent[0].startswith("PFX=1 "), f"caller command was discarded: {sent[0]!r}"
    assert result["exec"] == "PFX=1 claude --resume abc"


def test_window_move(client, mocker):
    # display-message → window_id "@42"; list-windows → "@42 5"
    def fake_tmux(*args):
        if args and args[0] == "display-message":
            return "@42"
        if args and args[0] == "list-windows":
            return "@42 5\n"
        return ""

    _patch(mocker, "tmux", side_effect=fake_tmux)
    _patch(mocker, "_tmux_mutate", return_value=(True, ""))
    _patch(mocker, "_run", return_value=(0, ""))
    r = client.post("/api/window/move?session=src&index=0&dest=dst")
    body = r.json()
    assert body["ok"] is True
    assert body["index"] == 5
    assert body["target"] == "dst:5"


def test_window_move_rejects_same_session(client, mocker):
    r = client.post("/api/window/move?session=main&index=0&dest=main")
    assert r.status_code == 400
    assert "same as source" in r.json()["detail"]


def test_window_delete(client, mocker):
    _patch(mocker, "_tmux_mutate", return_value=(True, ""))
    r = client.delete("/api/window?session=main&index=0")
    body = r.json()
    assert body["ok"] is True
    assert body["target"] == "main:0"


# === track-model "+ New tab" ==============================================
# /api/window/new's `session` param is a TRACK ID. cwd comes from the track's
# repo (repo-default track id == repo path; loose/None → the first repo root,
# ~/dev by default). The window is
# always created in MANAGED_SESSION; the new pane is tagged into the track.


def test_window_new_repo_track_uses_repo_cwd(client, mocker, fresh_activity_db):
    # A repo-default track (id == repo path, repo set) → cwd is the repo.
    from periscope import config, tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="7", pane_id="%p7"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # MANAGED_SESSION exists
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    _patch(mocker, "mint_pid", return_value="feed0007")
    r = client.post(f"/api/window/new?session={tid}&mode=shell")
    assert r.status_code == 200, r.text
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == "/Users/foo/dev/myproj"
    # Target MANAGED_SESSION exactly (=prefix), and tag the new pane by pid.
    assert call.args[2] == f"={config.MANAGED_SESSION}:"
    assert fresh_activity_db.get_pane_track("feed0007") == tid


def test_window_new_loose_track_defaults_to_dev_dir(client, mocker, fresh_activity_db):
    # A goal track with no repo (or an unknown track id) → cwd is the first
    # repo root, ~/dev when none is configured.
    import os

    from periscope import tracks

    tk = tracks.create_track(name="my goal")  # repo=None
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="2", pane_id="%pg"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # MANAGED_SESSION exists
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@2"))
    _patch(mocker, "mint_pid", return_value="feed0022")
    r = client.post(f"/api/window/new?session={tk['id']}&mode=shell")
    assert r.status_code == 200, r.text
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == os.path.expanduser("~/dev")
    assert fresh_activity_db.get_pane_track("feed0022") == tk["id"]


def test_window_new_creates_managed_session_when_absent(client, mocker, fresh_activity_db):
    # If MANAGED_SESSION doesn't exist yet, new-session creates it (the new
    # window IS the tab — no follow-on new-window).
    import os

    from periscope import config

    tmux_mock = _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="1", pane_id="%p1"))
    mocker.patch("periscope.tmux._run", return_value=(1, ""))  # has-session: missing
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@1"))
    _patch(mocker, "mint_pid", return_value="feed0011")
    r = client.post("/api/window/new?session=untracked&mode=shell")
    assert r.status_code == 200
    new_session = next(c for c in mutate.call_args_list if c.args[0] == "new-session")
    cwd_idx = list(new_session.args).index("-c") + 1
    assert new_session.args[cwd_idx] == os.path.expanduser("~/dev")
    assert list(new_session.args)[-7:] == [
        ";",
        "set-option",
        "-w",
        "-t",
        f"={config.MANAGED_SESSION}:",
        "@periscope_id",
        "feed0011",
    ]
    assert not any(c.args[0] == "new-window" for c in mutate.call_args_list)
    assert not any(c.args and c.args[0] == "set-option" for c in tmux_mock.call_args_list)
    assert fresh_activity_db.get_pane_track("feed0011") == "untracked"


def test_window_new_existing_branch_cwd_override(client, mocker, fresh_activity_db):
    # An existing-branch pick: the client passes `cwd` (that branch's worktree
    # path). It overrides the track's repo and the new pane is tagged into the
    # track. Use a real dir so the `os.path.isdir` guard passes.
    import tempfile

    from periscope import config, tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="4", pane_id="%pb"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # MANAGED_SESSION exists
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@4"))
    _patch(mocker, "mint_pid", return_value="feed0044")
    with tempfile.TemporaryDirectory() as wt:
        r = client.post(f"/api/window/new?session={tid}&mode=shell&cwd={wt}")
        assert r.status_code == 200, r.text
        call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
        cwd_idx = list(call.args).index("-c") + 1
        assert call.args[cwd_idx] == wt
        assert call.args[2] == f"={config.MANAGED_SESSION}:"
        assert fresh_activity_db.get_pane_track("feed0044") == tid


def test_window_new_nonexistent_cwd_falls_back_to_repo(client, mocker, fresh_activity_db):
    # A `cwd` that isn't a real dir is ignored — fall back to the track's repo.
    from periscope import tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="4", pane_id="%pn"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@4"))
    _patch(mocker, "mint_pid", return_value="feed0045")
    r = client.post(f"/api/window/new?session={tid}&mode=shell&cwd=/no/such/dir")
    assert r.status_code == 200, r.text
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == "/Users/foo/dev/myproj"


def test_window_new_branch_spawns_worktree_when_none_exists(client, mocker, fresh_activity_db):
    # branch set + the track has a repo + no existing worktree → spawn_worktree
    # is called with the repo + branch, and its path becomes the window's cwd.
    from periscope import config, tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    spawn = _patch(
        mocker,
        "spawn_worktree",
        return_value={
            "path": "/Users/foo/dev/worktrees/myproj/tc-feat",
            "base_branch": "main",
            "branch": "tc/feat",
        },
    )
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="6", pane_id="%pw"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@6"))
    _patch(mocker, "mint_pid", return_value="feed0066")
    r = client.post(f"/api/window/new?session={tid}&mode=shell&branch=tc/feat")
    assert r.status_code == 200, r.text
    spawn.assert_called_once_with("/Users/foo/dev/myproj", "tc/feat")
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == "/Users/foo/dev/worktrees/myproj/tc-feat"
    assert call.args[2] == f"={config.MANAGED_SESSION}:"
    assert fresh_activity_db.get_pane_track("feed0066") == tid


def test_window_new_branch_409_on_existing(client, mocker, fresh_activity_db):
    # spawn_worktree raising "already exists" maps to 409.
    from periscope import tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    _patch(mocker, "spawn_worktree", side_effect=ValueError("worktree path already exists: /x"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@6"))
    r = client.post(f"/api/window/new?session={tid}&mode=shell&branch=tc/dup")
    assert r.status_code == 409


def test_window_new_branch_ignored_for_loose_track(client, mocker, fresh_activity_db):
    # branch on a repo-less (loose) track has no repo to resolve against → it's
    # ignored and the tab opens at ~/dev (no spawn_worktree call).
    import os

    from periscope import tracks

    tk = tracks.create_track(name="my goal")  # repo=None
    spawn = _patch(mocker, "spawn_worktree", return_value={})
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="2", pane_id="%pl"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@2"))
    _patch(mocker, "mint_pid", return_value="feed0023")
    r = client.post(f"/api/window/new?session={tk['id']}&mode=shell&branch=tc/x")
    assert r.status_code == 200, r.text
    spawn.assert_not_called()
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == os.path.expanduser("~/dev")


def test_window_new_branch_reuses_an_existing_worktree(client, mocker, fresh_activity_db):
    """A branch that already has a worktree but no live pane must land in that
    worktree — NOT spawn a second one, and NOT fall back to the repo root.

    This is the "open something that isn't currently open" case: the launcher
    offers catalog branches, most of which have a worktree on disk already.
    """
    from periscope import open_ops, tracks

    tid = tracks.repo_default_track("/Users/foo/dev/myproj")
    mocker.patch.object(open_ops, "worktree_for_branch", return_value="/Users/foo/dev/worktrees/myproj/tc-old")
    spawn = _patch(mocker, "spawn_worktree", return_value={})
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="7", pane_id="%pr"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    _patch(mocker, "mint_pid", return_value="feed0077")

    r = client.post(f"/api/window/new?session={tid}&mode=shell&branch=tc/old")

    assert r.status_code == 200, r.text
    spawn.assert_not_called()
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    cwd_idx = list(call.args).index("-c") + 1
    assert call.args[cwd_idx] == "/Users/foo/dev/worktrees/myproj/tc-old"


def _patch_account_path(mocker, calls, has_session=0):
    """Patch the plain-window path down to captured tmux argv."""

    def fake_mutate(*args):
        calls.append(args)
        return True, "@9"

    mocker.patch("periscope.tmux._run", return_value=(has_session, ""))
    mocker.patch("periscope.tmux._tmux_mutate", side_effect=fake_mutate)
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="9", pane_id="%99"))
    _patch(mocker, "mint_pid", return_value="feed0099")
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.tracks.move_pane")


def _created(calls):
    return [c for c in calls if c and c[0] in ("new-window", "new-session")]


def test_window_new_passes_account_env_to_tmux(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&account=b")

    assert r.status_code == 200, r.text
    created = _created(calls)
    assert created, "no window created"
    flat = list(created[0])
    assert "-e" in flat
    assert any(a.startswith("CLAUDE_CONFIG_DIR=") and a.endswith("/.claude-b") for a in flat)


def test_window_new_default_account_sends_no_env(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude")

    assert r.status_code == 200, r.text
    created = _created(calls)
    assert created
    assert "-e" not in list(created[0])


def test_window_new_shell_gets_no_claude_pins(client, mocker, fresh_activity_db):
    # The launcher sends a shell or custom command as mode=shell&agent=claude.
    # The header pins would reach only a hand-typed claude there, on an account
    # the rail cannot show (sendsAccount in LauncherModal.jsx).
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_account": "b", "spawn_model": "sonnet"})
    mocker.patch(
        "periscope.store.get_accounts",
        return_value=[{"id": "default"}, {"id": "b", "config_dir": "/Users/x/.claude-b"}],
    )

    r = client.post("/api/window/new?session=/repo&mode=shell&agent=claude&exec=vim")

    assert r.status_code == 200, r.text
    assert r.json()["exec"] == "vim"
    assert "-e" not in list(_created(calls)[0])


def test_new_session_env_is_scrubbed(client, mocker, fresh_activity_db):
    """Otherwise every later window inherits the first window's account."""
    calls: list[tuple] = []
    _patch_account_path(mocker, calls, has_session=1)  # no session yet → new-session

    r = client.post("/api/window/new?session=/repo&mode=claude&account=b")

    assert r.status_code == 200, r.text
    assert _created(calls) and _created(calls)[0][0] == "new-session"
    assert any(c[0] == "set-environment" and "-u" in c and "CLAUDE_CONFIG_DIR" in c for c in calls), (
        f"session env never scrubbed: {calls}"
    )


# --- wrapper profile (which plugin set the pane runs) -------------------------


def test_window_new_passes_profile_env_to_tmux(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&profile=full")

    assert r.status_code == 200, r.text
    assert r.json()["profile"] == "full"
    flat = list(_created(calls)[0])
    assert "CLAUDE_WRAPPER_PROFILE=full" in flat


def test_window_new_default_profile_sends_no_env(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&profile=default")

    assert r.status_code == 200, r.text
    assert r.json()["profile"] == "default"
    assert "-e" not in list(_created(calls)[0])


def test_window_new_passes_model_env_to_tmux(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&model=opus")

    assert r.status_code == 200, r.text
    assert r.json()["model"] == "opus"
    assert "ANTHROPIC_MODEL=opus" in list(_created(calls)[0])


def test_window_new_without_model_honours_the_header_pin(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_model": "sonnet"})

    r = client.post("/api/window/new?session=/repo&mode=claude")

    assert r.status_code == 200, r.text
    assert r.json()["model"] == "sonnet"
    assert "ANTHROPIC_MODEL=sonnet" in list(_created(calls)[0])


def test_window_new_explicit_default_beats_the_header_pin(client, mocker, fresh_activity_db):
    """The launcher sends `model=default` on purpose: a per-launch opt-out of
    the pin. Omitting the param is what means "use the pin"."""
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_model": "sonnet"})

    r = client.post("/api/window/new?session=/repo&mode=claude&model=default")

    assert r.status_code == 200, r.text
    assert r.json()["model"] == "default"
    assert "-e" not in list(_created(calls)[0])


def test_window_new_honours_the_effort_pin(client, mocker, fresh_activity_db):
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_effort": "xhigh"})

    r = client.post("/api/window/new?session=/repo&mode=claude")

    assert r.status_code == 200, r.text
    assert r.json()["effort"] == "xhigh"
    assert r.json()["exec"].endswith("--effort xhigh")
    assert not any("CLAUDE_CODE_EFFORT_LEVEL" in str(a) for a in _created(calls)[0])


def test_window_new_explicit_effort_beats_the_pin(client, mocker, fresh_activity_db):
    # The launcher's Effort picker: an explicit level wins for this launch,
    # and an explicit "default" is the per-launch opt-out (omitting the param
    # is what means "use the pin").
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_effort": "xhigh"})

    r = client.post("/api/window/new?session=/repo&mode=claude&effort=low")
    assert r.status_code == 200, r.text
    assert r.json()["effort"] == "low"
    assert r.json()["exec"].endswith("--effort low")

    r = client.post("/api/window/new?session=/repo&mode=claude&effort=default")
    assert r.status_code == 200, r.text
    assert r.json()["effort"] == "default"
    assert "--effort" not in r.json()["exec"]
    assert "-e" not in list(_created(calls)[1])


def test_window_new_codex_gets_no_effort_pin(client, mocker, fresh_activity_db):
    # The header's effort pin is Claude's: Codex gets an effort only from the launcher's pick.
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)
    mocker.patch("periscope.store.get_settings", return_value={"spawn_effort": "xhigh"})

    r = client.post("/api/window/new?session=/repo&mode=agent&agent=codex")

    assert r.status_code == 200, r.text
    assert r.json()["effort"] == "default"
    assert "--effort" not in r.json()["exec"]
    assert "model_reasoning_effort" not in r.json()["exec"]


def test_window_new_rejects_unsafe_model_string_to_default(client, mocker, fresh_activity_db):
    """Lands in a tmux -e arg and a resurrect shell prefix: anything outside
    the model-id character set fails OPEN to the default, like profile."""
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&model=opus%20%26%26%20rm")

    assert r.status_code == 200, r.text
    assert r.json()["model"] == "default"
    assert "-e" not in list(_created(calls)[0])


def test_window_new_unknown_profile_falls_back_to_default(client, mocker, fresh_activity_db):
    """Fails OPEN, like account_config_dir: an unknown id is a periscope bug,
    and the default profile is the one that behaves like a hand-typed claude."""
    calls: list[tuple] = []
    _patch_account_path(mocker, calls)

    r = client.post("/api/window/new?session=/repo&mode=claude&profile=nonsense")

    assert r.status_code == 200, r.text
    assert r.json()["profile"] == "default"
    assert "-e" not in list(_created(calls)[0])


def test_profile_only_spawn_still_scrubs_session_env(client, mocker, fresh_activity_db):
    """The scrub gate must not stay account-only: a full pane on the DEFAULT
    account creates the session with -e too, and an unscrubbed session env
    would put every later window on the full plugin set."""
    calls: list[tuple] = []
    _patch_account_path(mocker, calls, has_session=1)  # no session yet → new-session

    r = client.post("/api/window/new?session=/repo&mode=claude&profile=full")

    assert r.status_code == 200, r.text
    assert _created(calls)[0][0] == "new-session"
    assert any(c[0] == "set-environment" and "-u" in c and "CLAUDE_WRAPPER_PROFILE" in c for c in calls), (
        f"session env never scrubbed: {calls}"
    )


# --- resume path: account binding + move-account ------------------------------


def _transcript(tmp_path, *, age_s):
    """Claude's transcript for session "abc", started in `tmp_path` and written
    `age_s` seconds ago (the liveness check reads mtime)."""
    import json
    import os
    import time

    jsonl = tmp_path / "abc.jsonl"
    jsonl.write_text(json.dumps({"type": "summary"}) + "\n" + json.dumps({"type": "user", "cwd": str(tmp_path)}) + "\n")
    os.utime(jsonl, (time.time() - age_s, time.time() - age_s))
    return jsonl


def _patch_resume_path(mocker, calls, tmp_path, has_session=0, age_s=300):
    """Patch the resume path down to captured tmux argv, over a transcript
    written `age_s` seconds ago."""

    def fake_mutate(*args):
        calls.append(args)
        return True, "3"

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=age_s))
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.tmux._run", return_value=(has_session, ""))
    mocker.patch("periscope.tmux._tmux_mutate", side_effect=fake_mutate)
    mocker.patch("periscope.tmux.send_launch_cmd")
    from periscope import turns

    mocker.patch.dict(turns._resuming, clear=True)


def test_window_new_resume_passes_account_env_to_tmux(mocker, tmp_path):
    """A resumed pane must carry CLAUDE_CONFIG_DIR in its process env, not just
    on the one command line — the user re-running `claude` by hand in that pane
    has to stay on the same subscription."""
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=0)  # session exists → new-window

    resume.resume_claude("resumes", "abc", account="b")

    created = [c for c in calls if c and c[0] in ("new-window", "new-session")]
    assert created, f"no window created: {calls}"
    flat = list(created[0])
    assert "-e" in flat
    assert any(a.startswith("CLAUDE_CONFIG_DIR=") and a.endswith("/.claude-b") for a in flat)


def test_window_new_resume_default_account_sends_no_env(mocker, tmp_path):
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=0)

    resume.resume_claude("resumes", "abc")

    created = [c for c in calls if c and c[0] in ("new-window", "new-session")]
    assert created and "-e" not in list(created[0])


def test_window_new_resume_scrubs_new_session_env(mocker, tmp_path):
    """The sentinel session is created on first use with `-e`, which sets the
    SESSION env — every later resume into it would inherit this account."""
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=1)  # no session yet → new-session

    resume.resume_claude("resumes", "abc", account="b")

    created = [c for c in calls if c and c[0] in ("new-window", "new-session")]
    assert created and created[0][0] == "new-session"
    assert any(c[0] == "set-environment" and "-u" in c and "CLAUDE_CONFIG_DIR" in c for c in calls), (
        f"session env never scrubbed: {calls}"
    )


@pytest.mark.parametrize("has_session", [0, 1], ids=["new-window", "new-session"])
def test_window_new_resume_passes_profile_env_and_scrubs_new_session(mocker, tmp_path, has_session):
    """Explicit `profile` binds CLAUDE_WRAPPER_PROFILE on both branches and
    scrubs the sentinel session env on `new-session` even on the default account."""
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=has_session)

    resume.resume_claude("resumes", "abc", profile="full")

    spawn = _spawn(calls)
    assert spawn[0] == ("new-window" if has_session == 0 else "new-session")
    assert "CLAUDE_WRAPPER_PROFILE=full" in spawn
    assert not any(a.startswith("ANTHROPIC_MODEL=") for a in spawn)
    scrubbed = any(c[0] == "set-environment" and "-u" in c and "CLAUDE_WRAPPER_PROFILE" in c for c in calls)
    assert scrubbed == (has_session == 1)


@pytest.mark.parametrize("profile", [None, "", "default", "nonsense"])
def test_window_new_resume_default_or_unknown_profile_sends_no_env(mocker, tmp_path, profile):
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=0)

    resume.resume_claude("resumes", "abc", profile=profile)

    assert "-e" not in _spawn(calls)


@pytest.mark.parametrize(
    ("passed", "recorded", "expect_full"),
    [
        ("", "full", True),
        ("default", "full", False),
        ("full", None, True),
    ],
)
def test_window_new_resume_profile_precedence_over_closed_record(
    mocker, tmp_path, closed_pane, passed, recorded, expect_full
):
    """Unset (`""`) falls back to the closed record's profile; explicit
    `"default"` or `"full"` wins over the record."""
    from periscope import resume

    closed_pane(profile=recorded)
    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=0)
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)

    resume.resume_claude("resumes", "abc", profile=passed)

    spawn = _spawn(calls)
    assert ("CLAUDE_WRAPPER_PROFILE=full" in spawn) is expect_full


def test_window_new_resume_starts_in_the_transcripts_first_cwd(mocker, tmp_path):
    """The cwd comes from Claude's transcript, never the history index: a LIVE
    session — exactly what move-account resumes — has no history row until
    SessionEnd (9 of 12 panes on the dev host, measured)."""
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path)
    get_session = mocker.patch("history.search.get_session")

    result = resume.resume_claude("resumes", "abc")

    assert result["ok"] is True
    assert "--resume abc" in result["exec"]
    created = [c for c in calls if c and c[0] == "new-window"]
    cwd_idx = list(created[0]).index("-c") + 1
    assert created[0][cwd_idx] == str(tmp_path), "resume must start in the session's OWN dir"
    assert not get_session.called


def test_window_new_resume_refuses_an_indexed_session_whose_transcript_claude_deleted(mocker, tmp_path):
    """Claude deletes a transcript after `cleanupPeriodDays`; history keeps its
    archive copy and the row. Resume used to find the row and spawn a Claude
    with nothing to resume (39 of 252 rows on 2026-11-19)."""
    import pytest
    from fastapi import HTTPException

    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path)
    mocker.patch(
        "history.search.get_session", return_value={"project_path": "/tmp", "jsonl_path": "/archive/abc.jsonl"}
    )
    mocker.patch("periscope.resume.jsonl_for_session", return_value=None)
    with pytest.raises(HTTPException) as e:
        resume.resume_claude("resumes", "abc")
    assert e.value.status_code == 404
    assert e.value.detail == "Claude has no transcript for session abc"
    assert not [c for c in calls if c and c[0] in ("new-window", "new-session")]


def test_window_new_resume_refuses_a_recently_written_transcript_and_says_how_recent(mocker, tmp_path):
    import re

    import pytest
    from fastapi import HTTPException

    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, age_s=12)
    with pytest.raises(HTTPException) as e:
        resume.resume_claude("resumes", "abc")
    assert e.value.status_code == 409
    # The client matches on this prefix (Rail.movePaneAccount) — keep them in sync.
    assert e.value.detail.startswith("session looks live")
    # ...and the detail carries the measured age (12s here), not a constant.
    m = re.match(r"session looks live \(written (\d+)s ago\); wait a minute", e.value.detail)
    assert m and 12 <= int(m.group(1)) < 60
    assert not [c for c in calls if c and c[0] == "new-window"]


def test_window_new_resume_force_skips_only_the_mtime_guard(mocker, tmp_path):
    """Claude writes the limit-reached message INTO the transcript, so a walled
    pane — the one the user most wants to move — always looks live. `force`
    is the override for exactly that; it must not widen anything else."""
    import pytest
    from fastapi import HTTPException

    from periscope import resume, turns

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, age_s=12)

    result = resume.resume_claude("resumes", "abc", force=True)
    assert result["ok"] is True
    assert [c for c in calls if c and c[0] == "new-window"]

    # The already-resumed-elsewhere guard is NOT behind force: two concurrent
    # appenders interleaving into one JSONL is a different failure entirely.
    # The successful call above registered the session in `_resuming`.
    assert "abc" in turns._resuming
    with pytest.raises(HTTPException) as e:
        resume.resume_claude("resumes", "abc", force=True)
    assert e.value.status_code == 409
    assert "already resumed" in e.value.detail


def test_window_new_resume_refuses_a_session_that_a_live_claude_runs_unless_moving(mocker, tmp_path):
    from fastapi import HTTPException

    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path)
    mocker.patch("periscope.session_status.claude_proc_for", return_value={"pid": 1})

    with pytest.raises(HTTPException) as e:
        resume.resume_claude("resumes", "abc")
    assert (e.value.status_code, e.value.detail) == (409, "already running outside tmux")
    assert calls == []

    resume.resume_claude("resumes", "abc", moving=True)
    assert [c for c in calls if c[0] == "new-window"]


def _patch_move_account(mocker, session_id="sess-abc", track="tk_1"):
    resume = mocker.patch(
        "periscope.resume.resume_claude",
        return_value={
            "ok": True,
            "session": "resumes",
            "index": 3,
            "target": "resumes:3",
            "pid": "bb22",
            "mode": "resume",
            "resumed_session_id": session_id,
        },
    )
    _patch(mocker, "_resolve_window_by_pid", return_value=("aa11", "%7", {"pane_id": "%7", "cwd": "/dev/repo"}))
    _patch(mocker, "session_id_for_pane", return_value=session_id)
    _patch(mocker, "tmux", return_value="%99")
    mocker.patch("periscope.tracks.resolve_track_for_window", return_value=track)
    move = mocker.patch("periscope.tracks.move_pane")
    return resume, move


def test_move_account_spawns_resume_on_target_account(client, mocker):
    resume, _move = _patch_move_account(mocker)

    r = client.post("/api/pane/move-account?pid=aa11&account=b")

    assert r.status_code == 200, r.text
    assert r.json()["pid"] == "bb22"
    assert resume.call_args.args == ("resumes", "sess-abc")
    assert resume.call_args.kwargs["account"] == "b"
    assert resume.call_args.kwargs["profile"] is None
    assert resume.call_args.kwargs["moving"] is True  # its own pane still runs the session


def test_move_account_preserves_the_panes_wrapper_profile(client, mocker):
    resume, _move = _patch_move_account(mocker)
    profiles = mocker.patch("periscope.session_status.pane_profiles", return_value={"%7": "full", "%8": "default"})

    r = client.post("/api/pane/move-account?pid=aa11&account=b")

    assert r.status_code == 200, r.text
    profiles.assert_called_once_with(fresh=True)
    assert resume.call_args.kwargs["account"] == "b"
    assert resume.call_args.kwargs["profile"] == "full"


@pytest.mark.parametrize("has_session", [0, 1], ids=["new-window", "new-session"])
def test_move_account_passes_account_and_profile_env_without_model_to_tmux(client, mocker, tmp_path, has_session):
    """End-to-end route → `resume.resume_claude` → tmux: a `full` pane moved onto
    another account carries both env bindings and never sets ANTHROPIC_MODEL."""
    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=has_session)
    _patch(mocker, "_resolve_window_by_pid", return_value=("aa11", "%7", {"pane_id": "%7", "cwd": str(tmp_path)}))
    _patch(mocker, "session_id_for_pane", return_value="abc")
    tmux_mock = _patch(mocker, "tmux", return_value="%99")
    mocker.patch("periscope.resume.mint_pid", return_value="bb22")
    mocker.patch("periscope.tracks.resolve_track_for_window", return_value="tk_1")
    mocker.patch("periscope.tracks.move_pane")
    mocker.patch("periscope.session_status.pane_profiles", return_value={"%7": "full"})

    r = client.post("/api/pane/move-account?pid=aa11&account=b")

    assert r.status_code == 200, r.text
    assert r.json()["pid"] == "bb22"
    spawn = _spawn(calls)
    assert any(a.startswith("CLAUDE_CONFIG_DIR=") and a.endswith("/.claude-b") for a in spawn)
    assert "CLAUDE_WRAPPER_PROFILE=full" in spawn
    assert not any(a.startswith("ANTHROPIC_MODEL=") for a in spawn)
    assert spawn[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "bb22"]
    assert not any(c[0] == "set-option" for c in calls)
    assert not any(c.args and c.args[0] == "set-option" for c in tmux_mock.call_args_list)
    scrubbed = any(c[0] == "set-environment" and "-u" in c and "CLAUDE_WRAPPER_PROFILE" in c for c in calls)
    assert scrubbed == (has_session == 1)


def test_move_account_lands_in_the_original_track(client, mocker):
    """The `resumes` sentinel tmux session is plumbing; the rail is
    track-anchored, so without the re-tag the moved pane surfaces in the
    repo-default bucket instead of beside where it came from."""
    _resume, move = _patch_move_account(mocker, track="tk_feature")

    r = client.post("/api/pane/move-account?pid=aa11&account=b")

    assert r.status_code == 200, r.text
    # The re-tag keys on the freshly minted @periscope_id, not the %N pane id.
    move.assert_called_once_with("bb22", "tk_feature")


def test_move_account_rejects_unknown_account(client, mocker):
    """account_config_dir fails OPEN to the default — so an unknown id here
    would silently 'move' the pane back onto the exhausted subscription."""
    resume, _move = _patch_move_account(mocker)

    r = client.post("/api/pane/move-account?pid=aa11&account=nope")

    assert r.status_code == 400
    assert "nope" in r.json()["detail"]
    resume.assert_not_called()


def test_move_account_passes_force_through_and_defaults_it_off(client, mocker):
    resume, _move = _patch_move_account(mocker)
    r = client.post("/api/pane/move-account?pid=aa11&account=b")
    assert r.status_code == 200
    assert resume.call_args.kwargs.get("force") is False
    r = client.post("/api/pane/move-account?pid=aa11&account=b&force=1")
    assert r.status_code == 200
    assert resume.call_args.kwargs.get("force") is True


def test_move_account_force_does_not_widen_the_account_check(client, mocker):
    resume, _move = _patch_move_account(mocker)
    r = client.post("/api/pane/move-account?pid=aa11&account=nope&force=1")
    assert r.status_code == 400
    resume.assert_not_called()


def test_move_account_404s_when_pane_has_no_session(client, mocker):
    resume, _move = _patch_move_account(mocker)
    _patch(mocker, "session_id_for_pane", return_value=None)

    r = client.post("/api/pane/move-account?pid=aa11&account=b")

    assert r.status_code == 404
    resume.assert_not_called()


def test_move_account_404s_on_unknown_pid(client, mocker):
    resume, _move = _patch_move_account(mocker)
    _patch(mocker, "_resolve_window_by_pid", return_value=("", "", {}))

    r = client.post("/api/pane/move-account?pid=zzzz&account=b")

    assert r.status_code == 404
    resume.assert_not_called()


def test_window_new_loose_track_uses_first_repo_root(client, mocker, fresh_activity_db, clean_state, tmp_path):
    from periscope import tracks

    clean_state["settings"]["repo_roots"] = [str(tmp_path), "/elsewhere"]
    tk = tracks.create_track(name="my goal")  # repo=None
    _patch(mocker, "tmux", side_effect=_fake_window_tmux(index="3", pane_id="%pr"))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # MANAGED_SESSION exists
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@3"))
    _patch(mocker, "mint_pid", return_value="feed0033")
    r = client.post(f"/api/window/new?session={tk['id']}&mode=shell")
    assert r.status_code == 200, r.text
    call = next(c for c in mutate.call_args_list if c.args[0] == "new-window")
    assert call.args[list(call.args).index("-c") + 1] == str(tmp_path)


# --- resume of a pane that idle close closed ----------------------------------


@pytest.fixture
def closed_pane(clean_state):
    """Session "abc" ran in pane dddd4444, which idle close closed. Returns a
    function that writes the record, with the fields you pass in."""
    from periscope import activity

    clean_state["windows"]["dddd4444"] = {
        "linked_pr": 12,
        "name_pinned": True,
        "last_seen": {"name": "notify-buttons", "session": "main", "sid": "abc", "ts": int(time.time())},
    }
    activity.set_pane_track("dddd4444", "t1")

    def record(**over):
        row = {"session_id": "abc", "pid": "dddd4444", "mem_mb": 812, "profile": None, "idle_since": 1, "closed_at": 2}
        activity.record_closed_pane(row | over)

    record()
    return record


def _resume_closed(mocker, tmp_path, has_session):
    """Resume session "abc", with no live window or Claude on it. Returns the
    route's result and the tmux calls."""
    from periscope import resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path, has_session=has_session)
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    return resume.resume_claude("resumes", "abc"), calls


def _spawn(calls):
    return next(list(c) for c in calls if c[0] in ("new-window", "new-session"))


# `_run` returns tmux has-session's code: 0 is the new-window branch, 1 the new-session one.
BOTH_BRANCHES = pytest.mark.parametrize("has_session", [0, 1], ids=["new-window", "new-session"])


@BOTH_BRANCHES
def test_resume_of_a_closed_pane_takes_back_its_pid_name_track_and_links(mocker, tmp_path, closed_pane, has_session):
    from periscope import activity, store
    from periscope.pids import resolve_pids

    stamp = mocker.patch("periscope.pids._stamp_pid")
    result, calls = _resume_closed(mocker, tmp_path, has_session)

    spawn = _spawn(calls)
    assert spawn[spawn.index("-n") + 1] == "notify-buttons"
    assert spawn[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "dddd4444"]
    assert not any(c[0] == "set-option" for c in calls)
    assert result["pid"] == "dddd4444"
    assert activity.get_closed_pane("abc") is None
    # The next poll keeps the stamp, so the window gets its old entry and tag.
    window = {"session": "resumes", "index": 3, "name": "notify-buttons", "pid_raw": "dddd4444"}
    window |= {"pane_id": "%9", "window_id": "@9", "cwd": str(tmp_path), "branch": None}
    resolve_pids([window])
    assert window["pid"] == "dddd4444"
    entry = store.get_window("dddd4444")
    assert (entry["linked_pr"], entry["name_pinned"]) == (12, True)
    assert activity.get_pane_track("dddd4444") == "t1"
    # A second stamp after the spawn is the race that the chained one closes.
    stamp.assert_not_called()


@BOTH_BRANCHES
def test_resume_of_a_closed_pane_keeps_its_wrapper_profile(mocker, tmp_path, closed_pane, has_session):
    closed_pane(profile="full")
    _, calls = _resume_closed(mocker, tmp_path, has_session)

    spawn = _spawn(calls)
    assert "CLAUDE_WRAPPER_PROFILE=full" in spawn
    assert not any(a.startswith("ANTHROPIC_MODEL=") for a in spawn)
    scrubbed = any(c[0] == "set-environment" and "CLAUDE_WRAPPER_PROFILE" in c for c in calls)
    assert scrubbed == (has_session == 1), "only new-session -e sets the session env"


@BOTH_BRANCHES
def test_resume_of_a_closed_pane_on_the_default_profile_sends_no_profile(mocker, tmp_path, closed_pane, has_session):
    _, calls = _resume_closed(mocker, tmp_path, has_session)
    assert "-e" not in _spawn(calls)


def test_resume_does_not_restore_a_placeholder_name(mocker, tmp_path, closed_pane, clean_state):
    clean_state["windows"]["dddd4444"]["last_seen"]["name"] = "claude.exe"
    _, calls = _resume_closed(mocker, tmp_path, has_session=0)
    assert "-n" not in _spawn(calls)
    assert _spawn(calls)[-1] == "dddd4444"


@BOTH_BRANCHES
def test_resume_of_a_session_with_no_closed_record_stamps_a_fresh_pid(mocker, tmp_path, has_session):
    mocker.patch("periscope.resume.mint_pid", return_value="beef1234")
    stamp = mocker.patch("periscope.pids._stamp_pid")
    result, calls = _resume_closed(mocker, tmp_path, has_session)
    spawn = _spawn(calls)
    assert spawn[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "beef1234"]
    assert "-n" not in spawn
    assert result["pid"] == "beef1234"
    assert not any(c[0] == "set-option" for c in calls)
    stamp.assert_not_called()


@pytest.mark.parametrize("how", ["a window wears the pid", "a live Claude runs the session"])
def test_resume_of_a_session_that_came_back_takes_a_fresh_pid(mocker, tmp_path, closed_pane, how):
    from periscope import activity, resume

    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path)
    mocker.patch("periscope.resume.mint_pid", return_value="beef5678")
    by_window = how == "a window wears the pid"
    mocker.patch("periscope.resume.list_windows", return_value=[{"pid_raw": "dddd4444"}] if by_window else [])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None if by_window else {"pid": 1})

    # Only a move resumes a session that a live Claude runs.
    result = resume.resume_claude("resumes", "abc", moving=not by_window)

    assert _spawn(calls)[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "beef5678"]
    assert result["pid"] == "beef5678"
    assert activity.get_closed_pane("abc") is None


@BOTH_BRANCHES
def test_resume_of_a_manually_closed_session_recovers_its_prior_pid_and_metadata(
    mocker, tmp_path, clean_state, has_session
):
    """Resuming a manually-closed session (no `closed_panes` record) from
    /history or ⌘K must take back its prior non-live `state.json` pid so its
    PR, ticket, name pin, and track survive — even across a tmux restart."""
    from periscope import store
    from periscope.pids import resolve_pids

    clean_state["windows"]["aaaa1111"] = {
        "linked_pr": 42,
        "name_pinned": True,
        "last_seen": {"name": "my-task", "session": "periscope", "sid": "abc", "ts": 100},
    }
    stamp = mocker.patch("periscope.pids._stamp_pid")
    result, calls = _resume_closed(mocker, tmp_path, has_session)

    spawn = _spawn(calls)
    assert spawn[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "aaaa1111"]
    assert result["pid"] == "aaaa1111"
    assert not any(c[0] == "set-option" for c in calls)
    # Post-poll resolve_pids keeps the recovered pid and metadata even after a tmux restart (ts < server_start).
    window = {
        "session": "resumes",
        "index": 3,
        "name": "claude",
        "pid_raw": "aaaa1111",
        "pane_id": "%9",
        "window_id": "@9",
        "cwd": str(tmp_path),
        "branch": None,
    }
    resolve_pids([window], session_hints={"%9": {"sid": "abc", "resume": "abc"}}, server_start=200)
    assert window["pid"] == "aaaa1111"
    assert store.get_window("aaaa1111")["linked_pr"] == 42
    stamp.assert_not_called()


@pytest.mark.parametrize("reason", ["live", "moving"])
def test_resume_mints_fresh_pid_when_prior_pid_is_live_or_moving(mocker, tmp_path, clean_state, reason):
    """When the prior pid is still worn by a live window, or on `moving=True`
    (move-account of a live pane), resume must mint a fresh pid instead of
    reusing `aaaa1111`."""
    from periscope import resume

    clean_state["windows"]["aaaa1111"] = {
        "linked_pr": 42,
        "last_seen": {"name": "my-task", "session": "periscope", "sid": "abc", "ts": 100},
    }
    calls: list[tuple] = []
    _patch_resume_path(mocker, calls, tmp_path)
    mocker.patch("periscope.resume.mint_pid", return_value="beef9999")
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    if reason == "live":
        mocker.patch("periscope.resume.list_windows", return_value=[{"pid_raw": "aaaa1111"}])

    result = resume.resume_claude("resumes", "abc", moving=(reason == "moving"))

    assert result["pid"] == "beef9999"
    assert _spawn(calls)[-7:] == [";", "set-option", "-w", "-t", "=resumes:", "@periscope_id", "beef9999"]


def test_a_failed_spawn_keeps_the_closed_record(mocker, tmp_path, closed_pane):
    from fastapi import HTTPException

    from periscope import activity, resume

    _patch_resume_path(mocker, [], tmp_path)
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(False, "no space for new pane"))
    with pytest.raises(HTTPException):
        resume.resume_claude("resumes", "abc")
    assert activity.get_closed_pane("abc") is not None


@needs_tmux
@pytest.mark.parametrize("session_exists", [True, False], ids=["new-window", "new-session"])
def test_the_resumed_window_wears_the_records_pid_in_tmux(
    mocker, tmp_path, closed_pane, tmux_test_server, session_exists
):
    from periscope import resume, tmux, turns

    pre_sess = "resumes" if session_exists else "other"
    ok, _ = tmux._tmux_mutate(
        "new-session",
        "-d",
        "-s",
        pre_sess,
        "-n",
        "existing",
        ";",
        "set-option",
        "-w",
        "-t",
        f"={pre_sess}:",
        "@periscope_id",
        "keep0000",
    )
    assert ok
    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    resume.resume_claude("resumes", "abc")

    listed = tmux.tmux("list-windows", "-a", "-F", "#{session_name} #{window_name} #{@periscope_id}")
    rows = listed.splitlines()
    assert "resumes notify-buttons dddd4444" in rows
    assert f"{pre_sess} existing keep0000" in rows


@needs_tmux
@pytest.mark.parametrize("session_exists", [True, False], ids=["new-window", "new-session"])
def test_window_new_plain_stamps_new_window_without_overwriting_existing_in_tmux(
    client, mocker, fresh_activity_db, tmux_test_server, session_exists
):
    from periscope import config, tmux

    pre_sess = config.MANAGED_SESSION if session_exists else "other"
    ok, _ = tmux._tmux_mutate(
        "new-session",
        "-d",
        "-s",
        pre_sess,
        "-n",
        "existing",
        ";",
        "set-option",
        "-w",
        "-t",
        f"={pre_sess}:",
        "@periscope_id",
        "keep1111",
    )
    assert ok
    _patch(mocker, "mint_pid", return_value="aaaa2222")
    mocker.patch("periscope.tmux.send_launch_cmd")

    r = client.post("/api/window/new?session=untracked&mode=shell")
    assert r.status_code == 200, r.text

    listed = tmux.tmux("list-windows", "-a", "-F", "#{session_name} #{window_name} #{@periscope_id}")
    rows = listed.splitlines()
    assert f"{pre_sess} existing keep1111" in rows
    assert any(row.startswith(f"{config.MANAGED_SESSION} ") and row.endswith(" aaaa2222") for row in rows)
    assert fresh_activity_db.get_pane_track("aaaa2222") == "untracked"


@pytest.mark.parametrize("evidence", ["resume-explicit", "launch-explicit"])
def test_codex_binding_detects_live_codex_via_process_tree(mocker, fresh_activity_db, evidence):
    from periscope.routes import sessions

    # %3 ran the session before, and its pane is closed.
    fresh_activity_db.bind_codex_session("%3", "cx-1", "/tmp/cx.jsonl", "resume-explicit")
    fresh_activity_db.bind_codex_session("%12", "cx-1", "/tmp/cx.jsonl", evidence)
    # Real list_windows() rows carry pane_pid, never an "agent" key.
    _patch(mocker, "list_windows", return_value=[{"pane_id": "%12", "pane_pid": "9001", "name": "renamed"}])
    mocker.patch("periscope.agent_processes.agent_process_for_pane", return_value="codex")
    assert sessions._codex_binding("cx-1") == "%12"

    mocker.patch("periscope.agent_processes.agent_process_for_pane", return_value=False)
    assert sessions._codex_binding("cx-1") is None


def test_window_new_resume_uses_exact_session_match(mocker, tmp_path, clean_state):
    from periscope import resume, turns

    run_calls: list[list[str]] = []
    mutate_calls: list[tuple] = []
    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux._run", side_effect=lambda cmd, **_: (run_calls.append(cmd), (0, ""))[1])
    mocker.patch("periscope.tmux._tmux_mutate", side_effect=lambda *a: (mutate_calls.append(a), (True, "2"))[1])
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    resume.resume_claude("resumes", "abc")

    assert ["tmux", "has-session", "-t", "=resumes"] in run_calls
    assert any(c[0] == "new-window" and "=resumes:" in c for c in mutate_calls)


def test_concurrent_resumes_of_same_session_only_one_spawns(mocker, tmp_path):
    """A second resume arriving while the first is mid-spawn must fail fast
    with 409 without spawning a second tmux window or clearing the first's
    reservation."""
    import threading

    from fastapi import HTTPException

    from periscope import resume, turns

    in_spawn = threading.Event()
    release_spawn = threading.Event()
    spawn_calls: list[tuple] = []

    def blocking_mutate(*args):
        spawn_calls.append(args)
        in_spawn.set()
        assert release_spawn.wait(timeout=5), "timed out waiting for release_spawn"
        return True, "3"

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", side_effect=blocking_mutate)
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    outcome: list[object] = []

    def first_resume():
        try:
            outcome.append(resume.resume_claude("resumes", "abc"))
        except BaseException as exc:
            outcome.append(exc)

    t = threading.Thread(target=first_resume)
    t.start()
    try:
        assert in_spawn.wait(timeout=5), "first resume never reached _tmux_mutate"
        assert turns._resuming["abc"]["pending"] is True

        with pytest.raises(HTTPException) as e:
            resume.resume_claude("resumes", "abc")
        assert e.value.status_code == 409
        assert e.value.detail == "already resumed in resumes"
        # The 409 loser must not drop the in-flight reservation or touch tmux.
        assert turns._resuming["abc"]["pending"] is True
        assert len(spawn_calls) == 1
    finally:
        release_spawn.set()
        t.join(timeout=5)
        assert not t.is_alive()

    assert len(outcome) == 1 and isinstance(outcome[0], dict)
    assert outcome[0]["ok"] is True
    assert outcome[0]["target"] == "resumes:3"
    assert len(spawn_calls) == 1
    assert turns._resuming["abc"]["target"] == "resumes:3"
    assert not turns._resuming["abc"].get("pending")


def test_concurrent_resumes_passing_refusal_together_are_serialized(mocker, tmp_path):
    """Two threads that pass `resume_refusal` at the exact same instant must
    serialize on the check-and-reserve lock: exactly one spawns, and the other
    gets 409 without touching tmux."""
    import threading

    from fastapi import HTTPException

    from periscope import resume, turns
    from periscope.turns import resume_refusal as real_refusal

    barrier = threading.Barrier(2, timeout=5)
    spawn_calls: list[tuple] = []

    def synced_refusal(*args, **kwargs):
        res = real_refusal(*args, **kwargs)
        barrier.wait()
        return res

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.resume.resume_refusal", side_effect=synced_refusal)
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", side_effect=lambda *a: (spawn_calls.append(a), (True, "3"))[1])
    mocker.patch("periscope.tmux.send_launch_cmd")
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    results: list[object] = []
    results_lock = threading.Lock()

    def worker():
        try:
            res: object = resume.resume_claude("resumes", "abc")
        except BaseException as exc:
            res = exc
        with results_lock:
            results.append(res)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=5)
        assert not t.is_alive()

    succeeded = [r for r in results if isinstance(r, dict)]
    refused = [r for r in results if isinstance(r, HTTPException)]
    assert len(succeeded) == 1
    assert succeeded[0]["target"] == "resumes:3"
    assert len(refused) == 1
    assert refused[0].status_code == 409
    assert refused[0].detail.startswith("already resumed in ")
    assert len(spawn_calls) == 1
    assert turns._resuming["abc"]["target"] == "resumes:3"


@pytest.mark.parametrize(
    ("failure", "has_session", "exc_type"),
    [
        ("new_window_fail", 0, "HTTPException"),
        ("new_session_fail", 1, "HTTPException"),
        ("bad_index", 0, "HTTPException"),
        ("mutate_raises", 0, "RuntimeError"),
        ("send_launch_raises", 0, "RuntimeError"),
    ],
)
def test_failed_resume_spawn_clears_reservation_so_retry_succeeds(mocker, tmp_path, failure, has_session, exc_type):
    """Any spawn failure must remove the pre-spawn `_resuming` reservation so
    an immediate retry can resume."""
    from fastapi import HTTPException

    from periscope import resume, turns

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux._run", return_value=(has_session, ""))
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    saw_pending = False

    def failing_mutate(*_args):
        nonlocal saw_pending
        saw_pending = turns._resuming.get("abc", {}).get("pending") is True
        if failure in ("new_window_fail", "new_session_fail"):
            return False, "no space for new pane"
        if failure == "bad_index":
            return True, "not-an-int"
        if failure == "mutate_raises":
            raise RuntimeError("tmux crashed")
        return True, "3"

    def failing_send(_target, _cmd):
        nonlocal saw_pending
        saw_pending = turns._resuming.get("abc", {}).get("pending") is True
        raise RuntimeError("send-keys failed")

    mutate = mocker.patch("periscope.tmux._tmux_mutate", side_effect=failing_mutate)
    send = mocker.patch(
        "periscope.tmux.send_launch_cmd",
        side_effect=failing_send if failure == "send_launch_raises" else None,
    )

    expected = HTTPException if exc_type == "HTTPException" else RuntimeError
    with pytest.raises(expected):
        resume.resume_claude("resumes", "abc")

    assert saw_pending, "reservation must be pending while spawn is in flight"
    assert "abc" not in turns._resuming

    # Clearing the fault lets an immediate retry succeed cleanly.
    mutate.side_effect = None
    mutate.return_value = (True, "3")
    send.side_effect = None
    result = resume.resume_claude("resumes", "abc")
    assert result["ok"] is True
    assert result["target"] == "resumes:3"
    assert turns._resuming["abc"]["target"] == "resumes:3"
    assert not turns._resuming["abc"].get("pending")


def test_resume_records_live_target_even_if_reservation_evicted_mid_spawn(mocker, tmp_path):
    """If GC evicted the pending reservation mid-spawn, finalization must
    still record the live tmux target so a subsequent resume is refused."""
    from periscope import resume, turns

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    def mutate_after_eviction(*_args):
        turns._resuming.pop("abc", None)
        return True, "3"

    mocker.patch("periscope.tmux._tmux_mutate", side_effect=mutate_after_eviction)
    mocker.patch("periscope.tmux.send_launch_cmd")

    result = resume.resume_claude("resumes", "abc")
    assert result["target"] == "resumes:3"
    assert turns._resuming["abc"]["target"] == "resumes:3"
    assert not turns._resuming["abc"].get("pending")


@pytest.mark.parametrize("outcome", ["fail", "succeed", "evicted_then_fail"])
def test_resume_identity_checks_protect_newer_entry_on_rollback_and_finalize(mocker, tmp_path, outcome):
    """When a reservation is replaced by a newer caller mid-spawn, neither
    rollback nor finalization may delete or overwrite the newer entry; an
    evicted-then-failing spawn must also roll back without KeyError."""
    from fastapi import HTTPException

    from periscope import resume, turns

    mocker.patch("periscope.resume.jsonl_for_session", return_value=_transcript(tmp_path, age_s=300))
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.resume.list_windows", return_value=[])
    mocker.patch("periscope.session_status.claude_proc_for", return_value=None)
    mocker.patch.dict(turns._resuming, clear=True)

    newer = {"target": "resumes:9", "started_at": time.time(), "pending": True}

    def mutate_with_interference(*_args):
        if outcome == "evicted_then_fail":
            turns._resuming.pop("abc", None)
            return False, "tmux failed"
        turns._resuming["abc"] = newer
        return (False, "tmux failed") if outcome == "fail" else (True, "3")

    mocker.patch("periscope.tmux._tmux_mutate", side_effect=mutate_with_interference)
    mocker.patch("periscope.tmux.send_launch_cmd")

    if outcome in ("fail", "evicted_then_fail"):
        with pytest.raises(HTTPException):
            resume.resume_claude("resumes", "abc")
        if outcome == "fail":
            assert turns._resuming.get("abc") is newer
        else:
            assert "abc" not in turns._resuming
    else:
        result = resume.resume_claude("resumes", "abc")
        assert result["target"] == "resumes:3"
        assert turns._resuming.get("abc") is newer
