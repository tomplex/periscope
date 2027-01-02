"""Tests for periscope.prompt_spawn — spawning Claude, agy or Codex with an initial prompt."""

import asyncio
import logging
import subprocess
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from periscope import agent_processes, prompt_spawn, store, tmux, usage
from periscope.launch_policy import Launch
from tests.conftest import needs_tmux

_PROMPT_STEPS = ["load-buffer", "paste-buffer", "send-keys"]
_SCREENS = Path(__file__).parent / "fixtures"


@pytest.fixture(autouse=True)
def bracketed_paste(mocker):
    """A spawn pastes its prompt: never into the developer's tmux server."""
    return mocker.patch("periscope.prompt_spawn.bracketed_paste")


@pytest.fixture(autouse=True)
def tmux_checked(mocker):
    """A spawn sends Enter / kill-window: never into the developer's tmux server."""
    return mocker.patch("periscope.prompt_spawn._tmux_checked")


def _mock_claude_spawn(mocker, *, has_session: bool = True, index: int = 4, window_id: str = "@7"):
    """Stub every shell-out `spawn_claude_with_prompt` makes. Returns `(tmux_mutate_mock, tmux_mock)`."""
    tmux_mock = mocker.patch(
        "periscope.prompt_spawn.tmux",
        side_effect=lambda *a: f"{index} %9" if a[:1] == ("display-message",) else "",
    )
    mocker.patch("periscope.tmux._run", return_value=(0 if has_session else 1, ""))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.prompt_spawn._plain_pane_snapshot", return_value="auto mode on")
    mocker.patch("periscope.prompt_spawn.note_focus")
    mocker.patch("periscope.prompt_spawn.note_action")
    mocker.patch("periscope.prompt_spawn.mint_pid", return_value="kid42")
    mocker.patch("periscope.prompt_spawn.set_window_fields")
    mocker.patch("periscope.prompt_spawn.tracks.move_pane")
    cap = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, window_id))
    return cap, tmux_mock


def _created_call(cap):
    for c in cap.call_args_list:
        if c.args and c.args[0] in ("new-window", "new-session"):
            return c.args
    raise AssertionError(f"no window created: {cap.call_args_list}")


def test_spawn_claude_with_prompt_pastes_and_tags(mocker, bracketed_paste, tmux_checked):
    mocker.patch.object(usage, "choose_launch", return_value=Launch("b", None, ""))

    cap, tmux_mock = _mock_claude_spawn(mocker)
    move = mocker.patch("periscope.prompt_spawn.tracks.move_pane")

    out = asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", "/dev/repo", "do the thing", session="sess"))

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
    # The claude command line starts the session the spawn reports, addressed by window id.
    claude_lines = [c.args for c in tmux_mock.call_args_list if c.args[0] == "send-keys" and len(c.args) == 5]
    assert len(claude_lines) == 1
    assert claude_lines[0][:3] == ("send-keys", "-t", "@7")
    assert f"--session-id {sid}" in claude_lines[0][3]
    bracketed_paste.assert_called_once_with("@7", "do the thing")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    # `@periscope_id` is chained onto the spawn command — never a follow-up set-option.
    assert list(_created_call(cap))[-7:] == [";", "set-option", "-w", "-t", "=sess:", "@periscope_id", "kid42"]
    assert not any(c.args and c.args[0] == "set-option" for c in tmux_mock.call_args_list)
    assert not any(c.args and c.args[0] == "set-option" for c in cap.call_args_list)
    move.assert_called_once_with("kid42", "/dev/repo")


def test_a_claude_window_renumbered_during_the_wait_keeps_its_keys(mocker, bracketed_paste, tmux_checked):
    """If a lower window closes and `renumber-windows` shifts the index from 4 to 2 during
    Claude's startup/consent wait, every post-spawn tmux call (`capture-pane`, consent dismiss,
    paste, Enter, `display-message`) must target `@7` rather than `sess:4`
    or `sess:2`, while focus/action and the return value report the new `sess:2`."""
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))

    captures = [
        "WARNING: Loading development channels\n❯ 1. I am using this for local development",
        "auto mode on\n❯ ",
    ]
    tmux_calls: list[tuple[str, ...]] = []

    def fake_tmux(*args: str) -> str:
        tmux_calls.append(args)
        if args[0] == "capture-pane":
            return captures.pop(0) if len(captures) > 1 else captures[0]
        if args[0] == "display-message" and args[-1] == "#{window_index} #{pane_id}":
            return "2 %9"  # renumber-windows moved @7 from index 4 to index 2 during the wait
        return ""

    mocker.patch("periscope.prompt_spawn.tmux", side_effect=fake_tmux)
    mocker.patch("periscope.tmux.tmux", side_effect=fake_tmux)
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mut = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    focus = mocker.patch("periscope.prompt_spawn.note_focus")
    action = mocker.patch("periscope.prompt_spawn.note_action")
    mocker.patch("periscope.prompt_spawn.mint_pid", return_value="kid42")
    mocker.patch("periscope.prompt_spawn.set_window_fields")
    mocker.patch("periscope.prompt_spawn.tracks.move_pane")

    out = asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))

    assert (out["target"], out["index"], out["pid"], out["pane_id"]) == ("sess:2", 2, "kid42", "%9")

    # Every single post-spawn tmux call targets the stable @7 window id — never session:index.
    targets = [args[args.index("-t") + 1] for args in tmux_calls if "-t" in args]
    assert targets and set(targets) == {"@7"}, f"expected only @7 targets, got {tmux_calls}"
    # Specifically verify capture-pane, launch send-keys, consent Enter, and display-message all ran on @7.
    assert any(c[0] == "capture-pane" and c[2] == "@7" for c in tmux_calls)
    assert ("send-keys", "-t", "@7", "Enter") in tmux_calls  # consent dismiss
    assert ("display-message", "-t", "@7", "-p", "#{window_index} #{pane_id}") in tmux_calls
    assert not any(c[0] == "set-option" for c in tmux_calls)
    assert list(_created_call(mut))[-7:] == [";", "set-option", "-w", "-t", "=sess:", "@periscope_id", "kid42"]

    bracketed_paste.assert_called_once_with("@7", "go")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    # Focus/action recency maps are keyed on session:index and receive the post-renumber slot.
    focus.assert_called_once_with("sess:2")
    action.assert_called_once_with("sess:2")


def test_a_claude_window_renumbered_during_the_wait_kills_by_window_id_on_failure(
    mocker, bracketed_paste, tmux_checked
):
    """When prompt submission fails after a renumber during Claude's wait, cleanup
    `kill-window` must still target `@7`, never the stale `sess:4`."""
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    mocker.patch("periscope.prompt_spawn.tmux", return_value="")
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.prompt_spawn._plain_pane_snapshot", return_value="auto mode on")
    set_fields = mocker.patch("periscope.prompt_spawn.set_window_fields")
    move = mocker.patch("periscope.prompt_spawn.tracks.move_pane")
    bracketed_paste.side_effect = RuntimeError("tmux paste-buffer failed: boom")

    with pytest.raises(prompt_spawn.SpawnFailed, match="boom"):
        asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", "tk1", "go", session="sess", name="worker"))

    assert [c.args for c in tmux_checked.call_args_list] == [("kill-window", "-t", "@7")]
    set_fields.assert_not_called()
    move.assert_not_called()


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find window: @7\n"), "can't find window: @7"),
        (subprocess.TimeoutExpired(["tmux"], 5), "timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
@pytest.mark.parametrize("command", _PROMPT_STEPS)
def test_spawn_claude_with_prompt_kills_the_window_when_the_prompt_is_not_delivered(
    mocker, bracketed_paste, tmux_checked, command, failure, error
):
    # A Claude whose prompt was not submitted must not stay behind a spawn its caller reports as failed.
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    mocker.patch("periscope.prompt_spawn.tmux", return_value="")
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.prompt_spawn._plain_pane_snapshot", return_value="auto mode on")
    set_fields = mocker.patch("periscope.prompt_spawn.set_window_fields")
    move = mocker.patch("periscope.prompt_spawn.tracks.move_pane")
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

    with pytest.raises(prompt_spawn.SpawnFailed, match=f"tmux {command} failed: {error}"):
        asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", "tk1", "go", session="sess", name="worker"))
    # Nothing between the failed step and the kill.
    assert ran == [*_PROMPT_STEPS[: _PROMPT_STEPS.index(command) + 1], "kill-window"]
    assert tmux_checked.call_args.args == ("kill-window", "-t", "@7")
    set_fields.assert_not_called()
    move.assert_not_called()


@pytest.mark.parametrize(
    ("kill", "why"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find window: @7\n"), "can't find window: @7"),
        (subprocess.TimeoutExpired(["tmux", "kill-window"], 5), "timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
def test_spawn_claude_with_prompt_raises_spawn_failed_when_the_kill_fails_too(
    mocker, bracketed_paste, tmux_checked, caplog, kill, why
):
    # The route maps only SpawnFailed to 502: any other error is a bare 500.
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    mocker.patch("periscope.prompt_spawn.tmux", return_value="")
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.prompt_spawn._plain_pane_snapshot", return_value="auto mode on")
    bracketed_paste.side_effect = RuntimeError("tmux load-buffer failed: timed out after 5 s")
    # The real kill, over a tmux that fails it: the only subprocess this path runs.
    tmux_checked.side_effect = tmux._tmux_checked
    mocker.patch("periscope.tmux.subprocess.run", side_effect=[kill])

    with (
        caplog.at_level(logging.WARNING, logger="periscope"),
        pytest.raises(prompt_spawn.SpawnFailed, match="load-buffer"),
    ):
        asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))
    assert f"@7 keeps an agent after a failed prompt: tmux kill-window failed: {why}" in caplog.text


def test_spawn_claude_with_prompt_skips_track_when_none(mocker):
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))
    _mock_claude_spawn(mocker)
    move = mocker.patch("periscope.prompt_spawn.tracks.move_pane")

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))
    move.assert_not_called()


def test_spawn_claude_with_prompt_raises_on_tmux_failure(mocker):
    mocker.patch.object(usage, "choose_launch", return_value=Launch("default", None, ""))

    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(False, "boom"))
    with pytest.raises(prompt_spawn.SpawnFailed, match="boom"):
        asyncio.run(prompt_spawn.spawn_claude_with_prompt("/tmp/wt", None, "go", session="sess"))


# --- _new_window & _finalize_spawned invariants ---


@pytest.mark.parametrize(("has_session_rc", "expected_verb"), [(0, "new-window"), (1, "new-session")])
def test_new_window_requests_window_id_stamps_pid_and_honours_socket(
    mocker, monkeypatch, has_session_rc, expected_verb
):
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "iso-sock")
    run = mocker.patch("periscope.tmux._run", return_value=(has_session_rc, ""))
    mut = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.mint_pid", return_value="abcd1234")

    wid, pid = prompt_spawn._new_window("sess", "/tmp/wt", "work", [])

    assert (wid, pid) == ("@7", "abcd1234")
    run.assert_called_once_with(["tmux", "-L", "iso-sock", "has-session", "-t", "=sess"])
    args = mut.call_args.args
    assert args[0] == expected_verb
    p_idx = args.index("-P")
    assert args[p_idx : p_idx + 3] == ("-P", "-F", "#{window_id}")
    assert list(args)[-7:] == [";", "set-option", "-w", "-t", "=sess:", "@periscope_id", "abcd1234"]


@pytest.mark.parametrize("bad_msg", ["", "4", "nope"])
def test_new_window_rejects_malformed_tmux_output(mocker, bad_msg):
    mocker.patch("periscope.tmux._run", return_value=(0, ""))
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, bad_msg))
    with pytest.raises(prompt_spawn.SpawnFailed, match="unexpected window id"):
        prompt_spawn._new_window("sess", "/tmp/wt", None, [])


@needs_tmux
@pytest.mark.parametrize("session_exists", [True, False], ids=["new-window", "new-session"])
def test_new_window_stamps_pid_in_tmux(tmp_path, tmux_test_server, session_exists):
    pre_sess = "sess" if session_exists else "other"
    ok, pre_wid = tmux._tmux_mutate(
        "new-session",
        "-d",
        "-s",
        pre_sess,
        "-n",
        "existing",
        "-P",
        "-F",
        "#{window_id}",
        "sleep 600",
        ";",
        "set-option",
        "-w",
        "-t",
        f"={pre_sess}:",
        "@periscope_id",
        "keep0000",
    )
    assert ok and pre_wid.startswith("@")

    wid, pid = prompt_spawn._new_window("sess", str(tmp_path), "worker", [])

    rows = tmux.tmux("list-windows", "-a", "-F", "#{session_name} #{window_id} #{@periscope_id}").splitlines()
    assert f"sess {wid} {pid}" in rows
    assert f"{pre_sess} {pre_wid} keep0000" in rows


@pytest.mark.parametrize("meta", ["", " %9", "oops %9"])
def test_finalize_spawned_raises_when_window_vanished(mocker, meta):
    mocker.patch("periscope.prompt_spawn.tmux", return_value=meta)
    focus = mocker.patch("periscope.prompt_spawn.note_focus")
    action = mocker.patch("periscope.prompt_spawn.note_action")
    set_fields = mocker.patch("periscope.prompt_spawn.set_window_fields")
    move = mocker.patch("periscope.prompt_spawn.tracks.move_pane")

    with pytest.raises(prompt_spawn.SpawnFailed, match="vanished before finalizing"):
        prompt_spawn._finalize_spawned("sess", "@7", "kid42", "work", "tk1")

    focus.assert_not_called()
    action.assert_not_called()
    set_fields.assert_not_called()
    move.assert_not_called()


# --- account / model / effort routing and session-env scrubbing ---


def test_spawn_claude_account_sets_config_dir_env(mocker):
    cap, _ = _mock_claude_spawn(mocker)

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess", account="b"))

    args = _created_call(cap)
    env = [a for a in args if str(a).startswith("CLAUDE_CONFIG_DIR=")]
    assert env and env[0].endswith(".claude-b")
    assert args[args.index(env[0]) - 1] == "-e"


def test_spawn_claude_default_account_sets_no_env(mocker, clean_state):
    cap, _ = _mock_claude_spawn(mocker)

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess"))

    assert not any(str(a).startswith("CLAUDE_CONFIG_DIR=") for a in _created_call(cap))


def test_spawn_claude_new_session_scrubs_session_env(mocker):
    """`new-session -e` sets the SESSION env, so every later window in that
    session would inherit this account. Only that branch needs the scrub."""
    cap, _ = _mock_claude_spawn(mocker, has_session=False)
    scrub = mocker.patch("periscope.tmux.scrub_session_env")

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess", account="b"))

    assert _created_call(cap)[0] == "new-session"
    scrub.assert_called_once_with("sess")


def test_spawn_claude_new_window_does_not_scrub(mocker):
    _mock_claude_spawn(mocker, has_session=True)
    scrub = mocker.patch("periscope.tmux.scrub_session_env")

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess", account="b"))

    scrub.assert_not_called()


def test_spawn_claude_auto_picks_the_emptiest_account(mocker):
    """Omitting `account` means "wherever there is room", not "default".

    A spawning Claude cannot see either subscription's limits; the second
    account exists so work lands where the first has none left.
    """
    cap, _ = _mock_claude_spawn(mocker)
    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess"))

    args = _created_call(cap)
    env = [a for a in args if str(a).startswith("CLAUDE_CONFIG_DIR=")]
    assert env and env[0].endswith(".claude-b"), args


def test_spawn_claude_without_model_honours_the_header_pin(mocker):
    """MCP spawns never see client prefs — the pin is a server setting so a
    lead's workers land on the pinned model too."""
    cap, _ = _mock_claude_spawn(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_model": "sonnet"})

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess"))

    assert "ANTHROPIC_MODEL=sonnet" in [str(a) for a in _created_call(cap)]


def test_spawn_claude_honours_the_effort_pin(mocker):
    """A lead's workers land at the pinned effort too — the pin is a server
    setting precisely because MCP spawns never see client prefs."""
    cap, tmux_mock = _mock_claude_spawn(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_effort": "high"})

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess"))

    sent = [c.args for c in tmux_mock.call_args_list if c.args[:1] == ("send-keys",)]
    assert any(str(a).endswith("--effort high") for args in sent for a in args), sent
    assert not any("CLAUDE_CODE_EFFORT_LEVEL" in str(a) for a in _created_call(cap))


def test_spawn_claude_explicit_model_overrides_the_pin(mocker):
    cap, _ = _mock_claude_spawn(mocker)
    mocker.patch.object(store, "get_settings", return_value={"spawn_model": "sonnet"})

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess", model="opus"))

    assert "ANTHROPIC_MODEL=opus" in [str(a) for a in _created_call(cap)]


def test_spawn_claude_explicit_account_overrides_the_auto_pick(mocker):
    cap, _ = _mock_claude_spawn(mocker)
    mocker.patch.object(
        usage, "choose_launch", side_effect=lambda account=None, model=None: Launch(account or "b", None, "")
    )

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess", account="default"))

    assert not any(str(a).startswith("CLAUDE_CONFIG_DIR=") for a in _created_call(cap))


def test_spawn_claude_sets_the_model_the_chooser_picked(mocker):
    cap, _ = _mock_claude_spawn(mocker)
    mocker.patch.object(usage, "choose_launch", return_value=Launch("b", "opus[1m]", "b · fable walled"))

    asyncio.run(prompt_spawn.spawn_claude_with_prompt("/home/tom", None, "go", session="sess"))

    assert "ANTHROPIC_MODEL=opus[1m]" in _created_call(cap)


# --- antigravity spawn ---


def _mock_agy_spawn(mocker, *screens: str, index: int = 4):
    return _mock_screens(mocker, *(f"antigravity/{s}" for s in screens), index=index)


def _mock_screens(mocker, *screens: str, index: int = 4):
    """tmux for a spawn in window @7, sess:`index` (pane %9, shell pid 4242), whose pane shows `screens`
    (names under fixtures) in turn, then the last one. Answers the tmux mock."""
    shown = [(_SCREENS / f"{s}.txt").read_text() for s in screens]
    answers = {"#{pane_pid}": "4242", "#{window_index} #{pane_id}": f"{index} %9"}

    def fake_tmux(*args: str) -> str:
        if args[0] == "capture-pane":
            return shown.pop(0) if len(shown) > 1 else shown[0]
        return answers.get(args[-1], "")

    tmux_mock = mocker.patch("periscope.prompt_spawn.tmux", side_effect=fake_tmux)
    mocker.patch("periscope.tmux.tmux", new=tmux_mock)
    mocker.patch("periscope.tmux._run", return_value=(0, ""))  # has-session ok
    mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, "@7"))
    mocker.patch("periscope.prompt_spawn.asyncio.sleep", new=AsyncMock())
    mocker.patch("periscope.prompt_spawn.note_focus")
    mocker.patch("periscope.prompt_spawn.note_action")
    mocker.patch("periscope.prompt_spawn.mint_pid", return_value="kid42")
    mocker.patch("periscope.prompt_spawn.set_window_fields")
    mocker.patch("periscope.prompt_spawn.tracks.move_pane")
    return tmux_mock


def test_spawn_antigravity_with_prompt_pastes_once_the_composer_shows(mocker, bracketed_paste, tmux_checked):
    tmux_mock = _mock_agy_spawn(mocker, "1.5.24/login", "1.6.1/idle")
    sid = "9c1c308f-2e51-4796-86de-d7e118ff8749"
    conversation = mocker.patch.object(
        agent_processes, "antigravity_conversation", side_effect=[None, (sid, "/tmp/x.lock")]
    )

    out = asyncio.run(
        prompt_spawn.spawn_antigravity_with_prompt("/tmp/wt", "/dev/repo", "one\ntwo", session="sess", trusted=False)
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
    assert [c.args for c in tmux_mock.call_args_list if c.args[0] == "send-keys"] == [
        ("send-keys", "-t", "@7", "agy", "Enter")
    ]
    bracketed_paste.assert_called_once_with("@7", "one\ntwo")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    conversation.assert_called_with(4242)


def test_a_trusted_agy_trusts_its_folder_for_this_run(mocker, monkeypatch):
    tmux_mock = _mock_agy_spawn(mocker, "1.6.1/idle")
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(prompt_spawn, "SESSION_WAIT_S", 0.0)

    asyncio.run(prompt_spawn.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=True))

    assert [c.args for c in tmux_mock.call_args_list if c.args[0] == "send-keys"] == [
        ("send-keys", "-t", "@7", """agy --settings '{"trustedWorkspaces": ["/tmp/wt"]}'""", "Enter")
    ]


def test_an_agy_window_renumbered_during_the_wait_keeps_its_keys(mocker, monkeypatch, bracketed_paste, tmux_checked):
    """renumber-windows moved agy from sess:4 to sess:3 while it signed in: every post-spawn tmux
    call (`send-keys`, `capture-pane`, `display-message` for index/pane_id/pane_pid, paste, Enter)
    must target `@7`, while focus/action and the answer name `sess:3`."""
    tmux_mock = _mock_agy_spawn(mocker, "1.5.24/login", "1.6.1/idle", index=3)
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(prompt_spawn, "SESSION_WAIT_S", 0.0)

    out = asyncio.run(prompt_spawn.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))

    assert (out["target"], out["index"], out["pid"], out["pane_id"]) == ("sess:3", 3, "kid42", "%9")

    tmux_calls = [c.args for c in tmux_mock.call_args_list]
    targets = [args[args.index("-t") + 1] for args in tmux_calls if "-t" in args]
    assert targets and set(targets) == {"@7"}, f"expected only @7 targets, got {tmux_calls}"
    assert any(c[0] == "send-keys" and c[2] == "@7" for c in tmux_calls)
    assert any(c[0] == "capture-pane" and c[2] == "@7" for c in tmux_calls)
    assert ("display-message", "-t", "@7", "-p", "#{window_index} #{pane_id}") in tmux_calls
    assert ("display-message", "-t", "@7", "-p", "#{pane_pid}") in tmux_calls
    assert not any(c[0] == "set-option" for c in tmux_calls)
    assert list(_created_call(tmux._tmux_mutate))[-7:] == [
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_id",
        "kid42",
    ]

    bracketed_paste.assert_called_once_with("@7", "go")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    prompt_spawn.note_focus.assert_called_once_with("sess:3")
    prompt_spawn.note_action.assert_called_once_with("sess:3")


def test_an_agy_that_opens_no_conversation_in_time_answers_no_session(mocker, monkeypatch):
    _mock_agy_spawn(mocker, "1.6.1/idle")
    mocker.patch.object(agent_processes, "antigravity_conversation", return_value=None)
    monkeypatch.setattr(prompt_spawn, "SESSION_WAIT_S", 0.0)

    out = asyncio.run(prompt_spawn.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))

    assert out["session_id"] is None and out["pid"] == "kid42"


def test_an_agy_with_no_composer_gets_no_key_and_is_closed(mocker, monkeypatch, bracketed_paste, tmux_checked):
    # agy's folder-trust dialog would take the Enter as "Yes, I trust this folder".
    _mock_agy_spawn(mocker, "1.6.1/trust")
    monkeypatch.setattr(prompt_spawn, "COMPOSER_WAIT_S", 0.0)

    with pytest.raises(prompt_spawn.SpawnFailed, match="no composer"):
        asyncio.run(prompt_spawn.spawn_antigravity_with_prompt("/tmp/wt", None, "go", session="sess", trusted=False))
    bracketed_paste.assert_not_called()
    assert [c.args for c in tmux_checked.call_args_list] == [("kill-window", "-t", "@7")]


# --- codex spawn ---

SID = "01a2c7db-5282-71f2-9a18-758ac08cf919"
NO_UPDATE = "-c check_for_update_on_startup=false"


def _spawn_codex(trusted: bool = True):
    return asyncio.run(
        prompt_spawn.spawn_codex_with_prompt("/tmp/wt", "/dev/repo", "one\ntwo", session="sess", trusted=trusted)
    )


def test_spawn_codex_pastes_after_the_startup_dialogs_and_saves_its_session(
    mocker, monkeypatch, bracketed_paste, tmux_checked, fresh_activity_db
):
    monkeypatch.setenv("PERISCOPE_CODEX_EXEC", "codex")
    tmux_mock = _mock_screens(mocker, "codex/0.180.0/early", "codex/0.180.0/hooks", "codex/0.180.0/ready")
    find = mocker.patch.object(agent_processes, "codex_session", side_effect=[None, (SID, "/tmp/rollout.jsonl")])

    out = _spawn_codex()

    assert (out["pid"], out["pane_id"], out["session_id"], out["account"]) == ("kid42", "%9", SID, None)
    # The command line trusts the folder for this run, and holds no prompt.
    assert [c.args for c in tmux_mock.call_args_list if c.args[0] == "send-keys"] == [
        (
            "send-keys",
            "-t",
            "@7",
            f"""codex -C /tmp/wt {NO_UPDATE} -c 'projects={{"/tmp/wt"={{trust_level="trusted"}}}}'""",
            "Enter",
        )
    ]
    assert len([c for c in tmux_mock.call_args_list if c.args[0] == "capture-pane"]) == 3
    bracketed_paste.assert_called_once_with("@7", "one\ntwo")
    assert [c.args for c in tmux_checked.call_args_list] == [("send-keys", "-t", "@7", "Enter")]
    find.assert_called_with(4242)
    saved = fresh_activity_db.get_agent_session("%9")
    assert (saved.provider, saved.session_id, saved.session_path) == ("codex", SID, "/tmp/rollout.jsonl")
    assert saved.evidence == "launch-explicit"


def test_codex_starts_in_no_folder_that_periscope_does_not_trust(mocker):
    # Codex can take the trust of the main checkout and ask nothing.
    opened = mocker.patch("periscope.prompt_spawn._new_window")
    with pytest.raises(prompt_spawn.SpawnFailed, match="fork"):
        _spawn_codex(trusted=False)
    opened.assert_not_called()


@pytest.mark.parametrize("screen", ["early", "trust", "hooks"])
def test_a_codex_that_asks_something_gets_no_key_and_is_closed(
    mocker, monkeypatch, bracketed_paste, tmux_checked, screen
):
    monkeypatch.setenv("PERISCOPE_CODEX_EXEC", "codex")
    tmux_mock = _mock_screens(mocker, f"codex/0.180.0/{screen}")
    monkeypatch.setattr(prompt_spawn, "COMPOSER_WAIT_S", 0.0)

    with pytest.raises(prompt_spawn.SpawnFailed, match="Open Codex once in a terminal"):
        _spawn_codex()
    assert len([c for c in tmux_mock.call_args_list if c.args[0] == "send-keys"]) == 1
    bracketed_paste.assert_not_called()
    assert [c.args for c in tmux_checked.call_args_list] == [("kill-window", "-t", "@7")]


def test_a_codex_with_no_session_in_time_answers_none(mocker, monkeypatch, fresh_activity_db):
    _mock_screens(mocker, "codex/0.180.0/ready")
    mocker.patch.object(agent_processes, "codex_session", return_value=None)
    monkeypatch.setattr(prompt_spawn, "SESSION_WAIT_S", 0.0)
    assert _spawn_codex()["session_id"] is None
    assert fresh_activity_db.get_agent_session("%9") is None
