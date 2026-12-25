"""tmux + subprocess wrappers.

Tests don't require a live tmux. We monkeypatch subprocess.run to assert
the wrappers compose argv correctly and return what they claim to return.
"""

import logging
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

import periscope.tmux as tmux_mod
from periscope import config
from periscope.tmux import (
    _ANSI_SGR_RE,
    _run,
    _tmux_mutate,
    capture,
    deliver_input,
    env_args,
    tmux,
)
from tests.conftest import kill_tmux_test_server, needs_tmux


def test_ansi_sgr_re_strips_color_codes():
    s = "\x1b[31mred\x1b[0m plain"
    assert _ANSI_SGR_RE.sub("", s) == "red plain"


def test_tmux_invokes_subprocess_with_tmux_prefix(mocker):
    mock_run = mocker.patch("subprocess.run")
    mock_run.return_value = subprocess.CompletedProcess(
        args=[],
        returncode=0,
        stdout="hello\n",
        stderr="",
    )
    out = tmux("display-message", "-p", "hello")
    assert out == "hello\n"
    args, kwargs = mock_run.call_args
    assert args[0] == ["tmux", "display-message", "-p", "hello"]
    assert kwargs["capture_output"] is True
    assert kwargs["text"] is True


def test_tmux_argv_uses_periscope_tmux_socket_and_config(monkeypatch):
    monkeypatch.delenv("PERISCOPE_TMUX_SOCKET", raising=False)
    monkeypatch.delenv("PERISCOPE_TMUX_CONFIG", raising=False)
    assert tmux_mod._tmux_argv("list-sessions") == ["tmux", "list-sessions"]

    monkeypatch.setenv("PERISCOPE_TMUX_CONFIG", "/dev/null")
    assert tmux_mod._tmux_argv("list-sessions") == ["tmux", "-f", "/dev/null", "list-sessions"]

    # -L precedes -f so kill_tmux_test_server's `pkill -f "tmux -L <sock>"` matches.
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "periscope-iso")
    assert tmux_mod._tmux_argv("new-session", "-d") == [
        "tmux",
        "-L",
        "periscope-iso",
        "-f",
        "/dev/null",
        "new-session",
        "-d",
    ]


def test_tmux_mutate_returns_ok_on_zero_exit(mocker):
    mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout="renamed\n",
            stderr="",
        ),
    )
    ok, msg = _tmux_mutate("rename-window", "-t", "foo:0", "bar")
    assert ok is True
    assert msg == "renamed"


def test_tmux_mutate_surfaces_stderr_on_failure(mocker):
    mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(
            args=[],
            returncode=1,
            stdout="",
            stderr="no such window\n",
        ),
    )
    ok, msg = _tmux_mutate("rename-window", "-t", "missing:0", "bar")
    assert ok is False
    assert msg == "no such window"


@pytest.mark.parametrize("text", ["- Read FDY-12", "-x foo", "x" * 20_000], ids=["dash", "flag", "20KB"])
def test_load_buffer_sends_the_text_over_stdin(mocker, text):
    # As an argument, tmux reads a leading `-` as flags and refuses ~16 KB: the buffer stays empty.
    mock_run = mocker.patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, "", ""))
    tmux_mod.load_buffer("b1", text)
    args, kwargs = mock_run.call_args
    assert args[0] == ["tmux", "load-buffer", "-b", "b1", "-"]
    assert kwargs["input"] == text


@pytest.mark.parametrize(
    ("run", "error"),
    [
        (subprocess.CompletedProcess([], 1, "", "no server running\n"), "load-buffer failed: no server running"),
        (subprocess.TimeoutExpired(["tmux", "load-buffer"], 5), "load-buffer failed: timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
def test_load_buffer_raises_when_tmux_fails(mocker, run, error):
    # The callers handle RuntimeError: a spawn kills its window, /api/send answers 500.
    mocker.patch("subprocess.run", side_effect=[run])
    with pytest.raises(RuntimeError, match=error):
        tmux_mod.load_buffer("b1", "go")


def test_bracketed_paste_pastes_the_loaded_buffer_bracketed(mocker):
    mock_run = mocker.patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, "", ""))
    tmux_mod.bracketed_paste("foo:0", "- a list")
    tmux_mod.bracketed_paste("foo:1", "more")
    load, paste, second_load, _ = [c.args[0] for c in mock_run.call_args_list]
    buf = load[3]
    assert load == ["tmux", "load-buffer", "-b", buf, "-"]
    assert mock_run.call_args_list[0].kwargs["input"] == "- a list"
    assert paste == ["tmux", "paste-buffer", "-d", "-p", "-b", buf, "-t", "foo:0"]
    # Concurrent pastes (send-bulk, two spawns) never share a buffer.
    assert second_load[3] != buf


_PASTE_STEPS = ["load-buffer", "paste-buffer"]


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find window: 0\n"), "can't find window: 0"),
        (subprocess.TimeoutExpired(["tmux"], 5), "timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
@pytest.mark.parametrize("command", _PASTE_STEPS)
def test_bracketed_paste_raises_and_runs_nothing_after_a_failed_step(mocker, command, failure, error):
    # The callers handle RuntimeError: a spawn kills its window, /api/send and /api/paste-image answer 500.
    ran = []

    def run(argv, **kwargs):
        ran.append(next(step for step in _PASTE_STEPS if step in argv))
        if command not in argv:
            return subprocess.CompletedProcess(argv, 0, "", "")
        if isinstance(failure, Exception):
            raise failure
        return failure

    mocker.patch("subprocess.run", side_effect=run)
    with pytest.raises(RuntimeError, match=f"tmux {command} failed: {error}"):
        tmux_mod.bracketed_paste("foo:0", "go")
    assert ran == _PASTE_STEPS[: _PASTE_STEPS.index(command) + 1]


def test_tmux_mutate_falls_back_to_generic_error(mocker):
    mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(
            args=[],
            returncode=1,
            stdout="",
            stderr="",
        ),
    )
    ok, msg = _tmux_mutate("bad-cmd")
    assert ok is False
    assert msg == "tmux failed"


def test_run_returns_returncode_and_stdout(mocker):
    mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(
            args=[],
            returncode=0,
            stdout="abcdef\n",
            stderr="",
        ),
    )
    code, out = _run(["git", "rev-parse", "HEAD"])
    assert code == 0
    assert out == "abcdef"


def test_run_returns_stderr_when_the_command_fails(mocker):
    """git and gh explain failures on stderr with stdout empty — stdout-only
    made every 'git worktree add failed:' end blank."""
    mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(
            args=[], returncode=128, stdout="", stderr="fatal: smudge filter git-crypt failed\n"
        ),
    )
    assert _run(["git", "worktree", "add", "x"]) == (128, "fatal: smudge filter git-crypt failed")


def test_run_returns_minus_one_on_exception(mocker):
    mocker.patch("subprocess.run", side_effect=OSError("no such command"))
    code, out = _run(["nonexistent"])
    assert code == -1
    assert out == ""


def test_run_passes_no_env_through_when_no_overrides_are_given(mocker):
    """Identical subprocess behavior for callers that pass nothing: env=None,
    so the child inherits the process environment untouched."""
    run = mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(args=[], returncode=0, stdout="ok\n", stderr=""),
    )
    assert _run(["gh", "pr", "list"]) == (0, "ok")
    assert run.call_args.kwargs["env"] is None


def test_run_merges_overrides_over_os_environ(mocker, monkeypatch):
    monkeypatch.setenv("PATH", "/usr/bin")
    run = mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess(args=[], returncode=0, stdout="ok\n", stderr=""),
    )
    assert _run(["gh", "pr", "list"], env_overrides={"GH_TOKEN": "t"}) == (0, "ok")
    env = run.call_args.kwargs["env"]
    assert env["GH_TOKEN"] == "t"
    assert env["PATH"] == "/usr/bin"  # the rest of the environment rides along


def test_capture_calls_tmux_capture_pane_with_lines(mocker):
    mock_tmux = mocker.patch("periscope.tmux.tmux", return_value="pane body\n")
    out = capture("foo:0", lines=50)
    mock_tmux.assert_called_once_with(
        "capture-pane",
        "-t",
        "foo:0",
        "-p",
        "-e",
        "-S",
        "-50",
    )
    assert out == "pane body\n"


def test_capture_plain_calls_tmux_capture_pane_without_sgr(mocker):
    mock_tmux = mocker.patch("periscope.tmux.tmux", return_value="plain body\n")
    assert tmux_mod.capture_plain("s:1") == "plain body\n"
    mock_tmux.assert_called_once_with("capture-pane", "-t", "s:1", "-p", "-S", "-30")


def test_dismiss_dev_channels_consent_bg_polls_until_marker_and_confirms_once(mocker):
    mocker.patch("periscope.log._bg", side_effect=lambda name, fn, *args: fn(*args))
    mocker.patch("periscope.tmux.time.sleep")
    snapshots = iter(["starting...", f"WARNING: {tmux_mod.DEV_CHANNELS_CONSENT_MARKER}\n❯ 1. Yes", "after"])
    calls: list[tuple] = []

    def fake_tmux(*args):
        calls.append(args)
        if args[0] == "capture-pane":
            return next(snapshots)
        return ""

    mocker.patch("periscope.tmux.tmux", side_effect=fake_tmux)
    tmux_mod.dismiss_dev_channels_consent_bg("s:1", max_wait_s=0.5)

    assert calls == [
        ("capture-pane", "-t", "s:1", "-p", "-S", "-30"),
        ("capture-pane", "-t", "s:1", "-p", "-S", "-30"),
        ("send-keys", "-t", "s:1", "Enter"),
    ]


def test_dismiss_dev_channels_consent_bg_no_op_on_timeout(mocker):
    mocker.patch("periscope.log._bg", side_effect=lambda name, fn, *args: fn(*args))
    mocker.patch("periscope.tmux.time.sleep")
    mock_tmux = mocker.patch("periscope.tmux.tmux", return_value="normal prompt")

    tmux_mod.dismiss_dev_channels_consent_bg("s:1", max_wait_s=0.2)

    assert mock_tmux.call_args_list == [
        mocker.call("capture-pane", "-t", "s:1", "-p", "-S", "-30"),
        mocker.call("capture-pane", "-t", "s:1", "-p", "-S", "-30"),
    ]


def test_send_launch_cmd_sends_and_dismisses_when_channel_flag_present(mocker):
    sleep = mocker.patch("periscope.tmux.time.sleep")
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, ""))
    dismiss = mocker.patch("periscope.tmux.dismiss_dev_channels_consent_bg")
    cmd = f"claude {config.CHANNEL_FLAG} server:periscope --resume abc"

    tmux_mod.send_launch_cmd("s:1", cmd)

    sleep.assert_called_once_with(0.1)
    mutate.assert_called_once_with("send-keys", "-t", "s:1", cmd, "Enter")
    dismiss.assert_called_once_with("s:1")


def test_send_launch_cmd_plain_command_skips_consent_dismissal(mocker):
    sleep = mocker.patch("periscope.tmux.time.sleep")
    mutate = mocker.patch("periscope.tmux._tmux_mutate", return_value=(True, ""))
    dismiss = mocker.patch("periscope.tmux.dismiss_dev_channels_consent_bg")

    tmux_mod.send_launch_cmd("s:1", "agy --model gemini")

    sleep.assert_called_once_with(0.1)
    mutate.assert_called_once_with("send-keys", "-t", "s:1", "agy --model gemini", "Enter")
    dismiss.assert_not_called()


def test_send_launch_cmd_empty_is_noop(mocker):
    sleep = mocker.patch("periscope.tmux.time.sleep")
    mutate = mocker.patch("periscope.tmux._tmux_mutate")
    dismiss = mocker.patch("periscope.tmux.dismiss_dev_channels_consent_bg")

    tmux_mod.send_launch_cmd("s:1", "")

    sleep.assert_not_called()
    mutate.assert_not_called()
    dismiss.assert_not_called()


def test_deliver_input_small_uses_send_keys_hex(mocker):
    """Common path — keystrokes and small pastes — go through a single
    `send-keys -H` subprocess. Each byte becomes a hex arg, which sidesteps
    tmux's argv parser eating standalone `;` as a command separator."""
    mock_run = mocker.patch("subprocess.run")
    mock_run.return_value = subprocess.CompletedProcess(
        args=[],
        returncode=0,
        stdout="",
        stderr="",
    )
    deliver_input("foo:0", "a;b\n")
    assert mock_run.call_count == 1
    argv = mock_run.call_args_list[0].args[0]
    assert argv[:5] == ["tmux", "send-keys", "-t", "foo:0", "-H"]
    # 'a' 0x61, ';' 0x3b, 'b' 0x62, '\n' 0x0a — order preserved.
    assert argv[5:] == ["61", "3b", "62", "0a"]


def test_deliver_input_large_falls_back_to_paste_buffer(mocker):
    """Inputs above the hex-arg threshold use load-buffer + paste-buffer
    over stdin so argv length stays bounded regardless of paste size."""
    mock_run = mocker.patch("subprocess.run")
    mock_run.return_value = subprocess.CompletedProcess(
        args=[],
        returncode=0,
        stdout="",
        stderr="",
    )
    big = "x" * 5000
    deliver_input("foo:0", big)
    assert mock_run.call_count == 2
    first_call = mock_run.call_args_list[0]
    assert first_call.args[0][:2] == ["tmux", "load-buffer"]
    assert first_call.kwargs.get("input") == big
    second_call = mock_run.call_args_list[1]
    assert second_call.args[0][:2] == ["tmux", "paste-buffer"]
    assert "foo:0" in second_call.args[0]


@pytest.mark.parametrize(("text", "commands"), [("a", ["send-keys"]), ("x" * 5000, ["load-buffer", "paste-buffer"])])
def test_deliver_input_uses_the_tmux_socket(mocker, monkeypatch, text, commands):
    # The paste must read the buffer from the server the load wrote it to.
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "t1")
    mock_run = mocker.patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, "", ""))
    deliver_input("foo:0", text)
    assert [c.args[0][:4] for c in mock_run.call_args_list] == [["tmux", "-L", "t1", cmd] for cmd in commands]


def test_deliver_input_raises_and_does_not_paste_when_the_load_fails(mocker):
    mock_run = mocker.patch(
        "subprocess.run", return_value=subprocess.CompletedProcess([], 1, "", "no server running\n")
    )
    with pytest.raises(RuntimeError, match="load-buffer failed"):
        deliver_input("foo:0", "x" * 5000)
    assert mock_run.call_count == 1


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        (subprocess.CompletedProcess([], 1, "", "can't find pane: %5\n"), "failed: can't find pane: %5"),
        (subprocess.TimeoutExpired(["tmux"], 5), "failed: timed out after 5 s"),
    ],
    ids=["exit", "timeout"],
)
@pytest.mark.parametrize(
    ("text", "command"), [("a", "send-keys"), ("x" * 5000, "paste-buffer")], ids=["send-keys", "paste-buffer"]
)
def test_deliver_input_raises_runtime_error_when_tmux_fails(mocker, failure, error, text, command):
    # tmux_input's fork path handles RuntimeError; anything else ends /ws/pane's drain task.
    def run(argv, **kwargs):
        if command not in argv:
            return subprocess.CompletedProcess(argv, 0, "", "")
        if isinstance(failure, Exception):
            raise failure
        return failure

    mocker.patch("subprocess.run", side_effect=run)
    with pytest.raises(RuntimeError, match=f"tmux {command} {error}"):
        deliver_input("foo:0", text)


def test_env_args_empty_for_default_account():
    assert env_args("") == []
    assert env_args(None) == []
    assert env_args("", "") == []
    assert env_args(None, None) == []


def test_env_args_builds_e_flag():
    assert env_args("/Users/tom/.claude-b") == ["-e", "CLAUDE_CONFIG_DIR=/Users/tom/.claude-b"]


def test_env_args_carries_the_wrapper_profile():
    assert env_args("", "full") == ["-e", "CLAUDE_WRAPPER_PROFILE=full"]


def test_env_args_carries_the_model_override():
    assert env_args("", None, "opus") == ["-e", "ANTHROPIC_MODEL=opus"]
    assert env_args("/c", "full", "opus") == [
        "-e",
        "CLAUDE_CONFIG_DIR=/c",
        "-e",
        "CLAUDE_WRAPPER_PROFILE=full",
        "-e",
        "ANTHROPIC_MODEL=opus",
    ]


def test_env_args_account_and_profile_are_independent():
    """The two axes compose: a full pane on the second subscription carries both."""
    assert env_args("/Users/tom/.claude-b", "full") == [
        "-e",
        "CLAUDE_CONFIG_DIR=/Users/tom/.claude-b",
        "-e",
        "CLAUDE_WRAPPER_PROFILE=full",
    ]


def test_profile_env_fails_open_to_the_default():
    """An unknown id is a periscope bug; the default profile is the one that
    behaves like a hand-typed `claude`, so it is the safe landing."""
    assert config.profile_env("full") == "full"
    assert config.profile_env("default") == ""
    assert config.profile_env(None) == ""
    assert config.profile_env("") == ""
    assert config.profile_env("nonsense") == ""


def test_window_identity_parses_three_fields(mocker):
    """Synthetic single-window rows must carry the real stamp — a hard-coded
    pid_raw="" made every detail-pane poll rebind and flap last_seen.pane_id
    (2026-08-06, post session-keyed-identity deploy)."""
    from periscope import tmux as tmux_mod

    mocker.patch.object(tmux_mod, "tmux", return_value="abc12345\t%7\t@9\n")
    assert tmux_mod.window_identity("s:1") == ("abc12345", "%7", "@9")


def test_window_identity_empty_on_unstamped(mocker):
    from periscope import tmux as tmux_mod

    mocker.patch.object(tmux_mod, "tmux", return_value="\t%7\t@9\n")
    assert tmux_mod.window_identity("s:1") == ("", "%7", "@9")


_FIELDS = [
    "main",
    "0",
    "shell",
    "1",
    "/home/tom",
    "",
    "%5",
    "1717250000",
    "@1",
    "4242",
    "zsh",
    "",
    "1",
    "1",
    "1717240000",
]
_ROW = "\x1f".join(_FIELDS)


def test_list_panes_asks_for_every_field_in_one_call(monkeypatch):
    calls = []
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: calls.append(a) or "")
    tmux_mod.list_panes()
    assert calls == [("list-panes", "-a", "-F", "\x1f".join(f"#{{{f}}}" for f in tmux_mod.PANE_FIELDS))]


def test_list_panes_reads_every_field(monkeypatch):
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: _ROW + "\n")
    assert tmux_mod.list_panes() == [dict(zip(tmux_mod.PANE_FIELDS, _FIELDS, strict=True))]


def test_a_tab_in_a_window_name_is_kept(monkeypatch):
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: _ROW.replace("shell", "tab\tname") + "\n")
    assert tmux_mod.list_panes()[0]["window_name"] == "tab\tname"


def test_a_window_name_with_one_embedded_newline_is_reconstructed(monkeypatch):
    broken = _ROW.replace("shell", "new\nline")
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: broken + "\n" + _ROW.replace("%5", "%6") + "\n")
    rows = tmux_mod.list_panes()
    assert [r["pane_id"] for r in rows] == ["%5", "%6"]  # the split row survives, the next row is intact
    assert rows[0]["window_name"] == "new\nline"


def test_a_window_name_with_two_embedded_newlines_is_reconstructed(monkeypatch):
    broken = _ROW.replace("shell", "new\nmulti\nline")
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: broken + "\n" + _ROW.replace("%5", "%6") + "\n")
    rows = tmux_mod.list_panes()
    assert [r["pane_id"] for r in rows] == ["%5", "%6"]
    assert rows[0]["window_name"] == "new\nmulti\nline"


def test_an_overshooting_row_is_skipped_and_logged_once(monkeypatch, caplog):
    """A \\x1f inside a value (not a newline) can't be reconstructed — skip it
    and keep going, same as a malformed row."""
    overshoot = _ROW + "\x1fextra"
    monkeypatch.setattr(tmux_mod, "_unparsed_logged", False)
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: overshoot + "\n" + _ROW.replace("%5", "%6") + "\n")
    with caplog.at_level(logging.WARNING, logger="periscope"):
        assert [p["pane_id"] for p in tmux_mod.list_panes()] == ["%6"]
        tmux_mod.list_panes()
    assert len(caplog.records) == 1


def test_panes_snapshot_reuses_a_snapshot_under_a_second_old(monkeypatch):
    clock = [100.0]
    calls = []
    monkeypatch.setattr(tmux_mod, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(tmux_mod, "_panes_snapshot", None)
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: calls.append(a) or _ROW + "\n")
    tmux_mod.list_panes()
    clock[0] += 0.5
    assert [p["pane_id"] for p in tmux_mod.panes_snapshot()] == ["%5"]
    assert len(calls) == 1
    clock[0] += 0.6
    tmux_mod.panes_snapshot()
    assert len(calls) == 2


def test_pinned_rows_outlive_the_ttl_for_their_block_only(monkeypatch):
    # build_state pins its list_windows' rows for the whole poll; an
    # off-poll caller keeps the TTL.
    clock = [100.0]
    calls = []
    monkeypatch.setattr(tmux_mod, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(tmux_mod, "_panes_snapshot", None)
    monkeypatch.setattr(tmux_mod, "tmux", lambda *a: calls.append(a) or _ROW + "\n")
    with tmux_mod.pinned_snapshot():
        rows = tmux_mod.list_panes()
        clock[0] += 5
        assert tmux_mod.panes_snapshot() is rows
        assert len(calls) == 1
        with ThreadPoolExecutor(1) as pool:
            assert pool.submit(tmux_mod.panes_snapshot).result() is not rows
        assert len(calls) == 2
    clock[0] += 5
    assert tmux_mod.panes_snapshot() is not rows
    assert len(calls) == 3


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        (subprocess.CompletedProcess([], 0, "periscope: 1 windows\n", ""), "running"),
        (subprocess.CompletedProcess([], 1, "", "no sessions\n"), "running"),
        (subprocess.CompletedProcess([], 1, "", "no server running on /tmp/tmux-501/default\n"), "stopped"),
        (subprocess.CompletedProcess([], 1, "", "failed to connect to server: No such file or directory\n"), "stopped"),
        (
            subprocess.CompletedProcess(
                [], 1, "", "error connecting to /private/tmp/tmux-501/default (No such file or directory)\n"
            ),
            "stopped",
        ),
        (
            subprocess.CompletedProcess(
                [], 1, "", "error connecting to /private/tmp/tmux-501/default (Connection refused)\n"
            ),
            "stopped",
        ),
        (
            subprocess.CompletedProcess(
                [], 1, "", "error connecting to /private/tmp/tmux-501/default (Operation not permitted)\n"
            ),
            "unknown",
        ),
        (subprocess.CompletedProcess([], 1, "", "unexpected tmux error\n"), "unknown"),
    ],
    ids=[
        "exit-0",
        "no-sessions",
        "no-server-running",
        "failed-to-connect",
        "enoent",
        "econnrefused",
        "eperm",
        "other-error",
    ],
)
def test_server_status_distinguishes_running_stopped_and_unknown(mocker, result, expected):
    mocker.patch("subprocess.run", return_value=result)
    assert tmux_mod.server_status() == expected


@pytest.mark.parametrize(
    "exc",
    [FileNotFoundError("tmux"), subprocess.TimeoutExpired(["tmux", "list-sessions"], 5)],
    ids=["missing-binary", "timeout"],
)
def test_server_status_returns_unknown_on_missing_binary_or_timeout(mocker, exc):
    mocker.patch("subprocess.run", side_effect=exc)
    assert tmux_mod.server_status() == "unknown"


def test_server_status_respects_periscope_tmux_socket(mocker, monkeypatch):
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "periscope-iso")
    mock_run = mocker.patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, "", ""))
    assert tmux_mod.server_status() == "running"
    assert mock_run.call_args.args[0] == ["tmux", "-L", "periscope-iso", "list-sessions"]


def test_start_server_is_noop_when_already_running(mocker):
    mock_run = mocker.patch(
        "subprocess.run",
        return_value=subprocess.CompletedProcess([], 0, "periscope: 1 windows\n", ""),
    )
    kick = mocker.patch("periscope.state_hub.kick")
    assert tmux_mod.start_server() == "already_running"
    # Only the list-sessions probe ran — never spawns a stray new-session.
    assert [c.args[0] for c in mock_run.call_args_list] == [["tmux", "list-sessions"]]
    kick.assert_not_called()


def test_start_server_refuses_when_status_unknown(mocker):
    mock_run = mocker.patch("subprocess.run", side_effect=FileNotFoundError("tmux"))
    kick = mocker.patch("periscope.state_hub.kick")
    with pytest.raises(RuntimeError, match="could not check tmux server status"):
        tmux_mod.start_server()
    assert mock_run.call_count == 1
    kick.assert_not_called()


def test_start_server_starts_detached_default_session_and_kicks_hub(mocker, monkeypatch, tmp_path):
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "periscope-restore-test")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("TMUX", "/tmp/tmux-501/stale,999,0")
    monkeypatch.setenv("TMUX_PANE", "%9")
    mock_run = mocker.patch(
        "subprocess.run",
        side_effect=[
            subprocess.CompletedProcess(
                [], 1, "", "error connecting to /tmp/tmux-501/periscope-restore-test (No such file or directory)\n"
            ),
            subprocess.CompletedProcess([], 0, "", ""),
        ],
    )
    kick = mocker.patch("periscope.state_hub.kick")

    assert tmux_mod.start_server() == "started"

    assert len(mock_run.call_args_list) == 2
    probe_call, start_call = mock_run.call_args_list
    assert probe_call.args[0] == ["tmux", "-L", "periscope-restore-test", "list-sessions"]
    # Plain `new-session -d` (no `-s`): session 0 lets tmux-resurrect's
    # handle_session_0 clean up the scratch session after restoring.
    assert start_call.args[0] == ["tmux", "-L", "periscope-restore-test", "new-session", "-d", "-c", str(tmp_path)]
    assert start_call.kwargs["stdin"] is subprocess.DEVNULL
    assert start_call.kwargs["start_new_session"] is True
    assert "TMUX" not in start_call.kwargs["env"]
    assert "TMUX_PANE" not in start_call.kwargs["env"]
    kick.assert_called_once()


@pytest.mark.parametrize(
    ("start_outcome", "match"),
    [
        (subprocess.CompletedProcess([], 1, "", "boom\n"), "tmux new-session failed: boom"),
        (subprocess.TimeoutExpired(["tmux", "new-session"], 15), "timed out after 15 s"),
        (FileNotFoundError("tmux"), "tmux new-session failed"),
    ],
    ids=["nonzero", "timeout", "oserror"],
)
def test_start_server_raises_and_does_not_kick_on_failure(mocker, start_outcome, match):
    mocker.patch(
        "subprocess.run",
        side_effect=[
            subprocess.CompletedProcess([], 1, "", "no server running on /tmp/tmux-501/default\n"),
            start_outcome,
        ],
    )
    kick = mocker.patch("periscope.state_hub.kick")
    with pytest.raises(RuntimeError, match=match):
        tmux_mod.start_server()
    kick.assert_not_called()


def test_start_server_serializes_concurrent_calls(mocker):
    # Two overlapping POST /api/tmux/restore calls must not both see "stopped"
    # and spawn a duplicate session.
    started = threading.Event()
    release = threading.Event()
    running = False
    new_session_calls = 0

    def fake_run(argv, **kwargs):
        nonlocal running, new_session_calls
        if "list-sessions" in argv:
            if running:
                return subprocess.CompletedProcess(argv, 0, "0: 1 windows\n", "")
            return subprocess.CompletedProcess(argv, 1, "", "no server running on /tmp/tmux-501/default\n")
        if "new-session" in argv:
            new_session_calls += 1
            started.set()
            assert release.wait(timeout=5)
            running = True
            return subprocess.CompletedProcess(argv, 0, "", "")
        raise AssertionError(f"unexpected argv: {argv}")

    mocker.patch("subprocess.run", side_effect=fake_run)
    kick = mocker.patch("periscope.state_hub.kick")

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(tmux_mod.start_server)
        assert started.wait(timeout=5)
        second = pool.submit(tmux_mod.start_server)
        # Second caller blocks on _start_lock until first finishes.
        assert not second.done()
        release.set()
        results = [first.result(timeout=5), second.result(timeout=5)]

    assert sorted(results) == ["already_running", "started"]
    assert new_session_calls == 1
    kick.assert_called_once()


@needs_tmux
def test_server_status_and_start_server_against_real_tmux(tmux_test_server, monkeypatch, tmp_path, mocker):
    # Isolate HOME and unset XDG/TPM env so the test tmux server never reads
    # the host's ~/.tmux.conf or triggers a real tmux-continuum restore.
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.delenv("TMUX_PLUGIN_MANAGER_PATH", raising=False)
    kick = mocker.patch("periscope.state_hub.kick")

    assert tmux_mod.server_status() == "stopped"
    assert tmux_mod.start_server() == "started"
    assert tmux_mod.server_status() == "running"
    assert tmux_mod.tmux("list-sessions", "-F", "#{session_name}").splitlines() == ["0"]
    kick.assert_called_once()

    # Second call is a no-op and never spawns a second session.
    assert tmux_mod.start_server() == "already_running"
    assert tmux_mod.tmux("list-sessions", "-F", "#{session_name}").splitlines() == ["0"]
    kick.assert_called_once()

    subprocess.run(["tmux", "-L", tmux_test_server, "kill-server"], check=True, capture_output=True)
    assert tmux_mod.server_status() == "stopped"


@needs_tmux
def test_tmux_test_server_never_loads_user_tmux_conf(tmux_test_server, monkeypatch, tmp_path, mocker):
    # Plant both user config locations tmux searches by default so the test
    # proves `-f /dev/null` suppresses them even on CI hosts with no ~/.tmux.conf.
    conf = "set -g @continuum-restore 'on'\nset -g base-index 7\n"
    (tmp_path / ".tmux.conf").write_text(conf)
    xdg_tmux = tmp_path / "xdg" / "tmux"
    xdg_tmux.mkdir(parents=True)
    (xdg_tmux / "tmux.conf").write_text(conf)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    mocker.patch("periscope.state_hub.kick")

    ok, msg = tmux_mod._tmux_mutate("new-session", "-d", "-s", "probe", "cat")
    assert ok, msg
    assert tmux_mod.tmux("list-sessions", "-F", "#{session_name}").splitlines() == ["probe"]
    # Positive check that show-options is talking to the live server (tmux's default base-index is 0).
    assert tmux_mod.tmux("show-options", "-gv", "base-index").strip() == "0"


@pytest.mark.parametrize(("has_session_rc", "expected_verb"), [(0, "new-window"), (1, "new-session")])
def test_open_window_chains_options_and_scrubs_only_new_session_with_env(
    mocker, monkeypatch, has_session_rc, expected_verb
):
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", "iso-sock")
    run = mocker.patch.object(tmux_mod, "_run", return_value=(has_session_rc, ""))
    mut = mocker.patch.object(tmux_mod, "_tmux_mutate", return_value=(True, "@7"))
    scrub = mocker.patch.object(tmux_mod, "scrub_session_env")

    ok, msg = tmux_mod.open_window(
        "sess",
        "/tmp/wt",
        env=["-e", "CLAUDE_CONFIG_DIR=/c"],
        name="work",
        options=[("@periscope_id", "abcd1234"), ("@periscope_opened", "1700 /tmp/wt")],
    )

    assert (ok, msg) == (True, "@7")
    run.assert_called_once_with(["tmux", "-L", "iso-sock", "has-session", "-t", "=sess"])
    args = list(mut.call_args.args)
    assert args[0] == expected_verb
    if expected_verb == "new-window":
        assert "-d" not in args[: args.index(";")]
    assert args[args.index("-n") + 1] == "work"
    assert args[args.index("-P") : args.index("-P") + 3] == ["-P", "-F", "#{window_id}"]
    assert args[-14:] == [
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_id",
        "abcd1234",
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_opened",
        "1700 /tmp/wt",
    ]
    if expected_verb == "new-session":
        scrub.assert_called_once_with("sess")
    else:
        scrub.assert_not_called()


def test_open_window_create_session_false_and_fmt_none(mocker):
    run = mocker.patch.object(tmux_mod, "_run")
    mut = mocker.patch.object(tmux_mod, "_tmux_mutate", return_value=(True, ""))
    scrub = mocker.patch.object(tmux_mod, "scrub_session_env")

    ok, msg = tmux_mod.open_window(
        "sess",
        "/tmp/wt",
        env=["-e", "CLAUDE_CONFIG_DIR=/c"],
        name="shell",
        options=[("@periscope_id", "bbbb2222")],
        fmt=None,
        create_session=False,
    )

    assert (ok, msg) == (True, "")
    run.assert_not_called()
    scrub.assert_not_called()
    assert list(mut.call_args.args) == [
        "new-window",
        "-t",
        "=sess:",
        "-c",
        "/tmp/wt",
        "-e",
        "CLAUDE_CONFIG_DIR=/c",
        "-n",
        "shell",
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_id",
        "bbbb2222",
    ]


def test_open_window_does_not_scrub_on_failed_new_session_or_empty_env(mocker):
    mocker.patch.object(tmux_mod, "_run", return_value=(1, ""))
    scrub = mocker.patch.object(tmux_mod, "scrub_session_env")

    mocker.patch.object(tmux_mod, "_tmux_mutate", return_value=(False, "boom"))
    assert tmux_mod.open_window("sess", "/tmp", env=["-e", "A=1"]) == (False, "boom")
    scrub.assert_not_called()

    mocker.patch.object(tmux_mod, "_tmux_mutate", return_value=(True, "@1"))
    assert tmux_mod.open_window("sess", "/tmp") == (True, "@1")
    scrub.assert_not_called()


@needs_tmux
@pytest.mark.parametrize("session_exists", [True, False], ids=["new-window", "new-session"])
def test_open_window_target_isolation_with_tmux_pane_and_prefix_session(
    tmux_test_server, monkeypatch, tmp_path, session_exists
):
    """Explicit `-t =<session>:` on the chained `set-option -w` must land on
    the newly opened window even when a prefix-colliding session (`<session>-input`)
    exists and `$TMUX_PANE` points into it."""
    from periscope import pids

    session = "periscope"
    prefix_sess = f"{session}-input"
    ok, pre_pane_id = tmux_mod._tmux_mutate(
        "new-session",
        "-d",
        "-s",
        prefix_sess,
        "-n",
        "ctl",
        "-P",
        "-F",
        "#{pane_id}",
        "sleep 600",
        ";",
        "set-option",
        "-w",
        "-t",
        f"={prefix_sess}:",
        "@periscope_id",
        "keep0000",
    )
    assert ok and pre_pane_id.startswith("%")
    if session_exists:
        ok, _ = tmux_mod._tmux_mutate(
            "new-session",
            "-d",
            "-s",
            session,
            "-n",
            "existing",
            "sleep 600",
            ";",
            "set-option",
            "-w",
            "-t",
            f"={session}:",
            "@periscope_id",
            "existing1",
        )
        assert ok

    monkeypatch.setenv("TMUX_PANE", pre_pane_id)

    ok, new_wid = tmux_mod.open_window(
        session, str(tmp_path), name="fresh", options=pids.stamp_options("newpid99", opened_dir=str(tmp_path))
    )
    assert ok and new_wid.startswith("@")

    rows = tmux_mod.tmux(
        "list-windows", "-a", "-F", "#{session_name} #{window_id} #{window_name} #{@periscope_id}"
    ).splitlines()
    assert any(r.startswith(f"{prefix_sess} ") and r.endswith(" ctl keep0000") for r in rows), rows
    if session_exists:
        assert any(r.startswith(f"{session} ") and r.endswith(" existing existing1") for r in rows), rows
    assert f"{session} {new_wid} fresh newpid99" in rows
    assert tmux_mod.tmux("show-options", "-gv", "@continuum-restore").strip() == ""
    assert "@continuum-restore" not in tmux_mod.tmux("show-options", "-g")

    # Killing and re-booting via start_server() must stay config-free too.
    subprocess.run(tmux_mod._tmux_argv("kill-server"), check=True, capture_output=True)
    assert tmux_mod.start_server() == "started"
    assert tmux_mod.tmux("list-sessions", "-F", "#{session_name}").splitlines() == ["0"]
    assert tmux_mod.tmux("show-options", "-gv", "base-index").strip() == "0"
    assert tmux_mod.tmux("show-options", "-gv", "@continuum-restore").strip() == ""
    assert "@continuum-restore" not in tmux_mod.tmux("show-options", "-g")


@needs_tmux
def test_the_test_cleanup_stops_a_server_that_tmux_cannot_reach():
    sock = f"periscope-open-test-{uuid.uuid4().hex[:8]}"

    def is_alive():
        return subprocess.run(["pgrep", "-f", f"tmux -L {sock}"], capture_output=True).returncode == 0

    # The server ends with its only pane, so a failure here leaves nothing behind.
    new_session = ["new-session", "-d", "-P", "-F", "#{socket_path}", "sleep 30"]
    r = subprocess.run(
        ["tmux", "-L", sock, "-f", "/dev/null", *new_session], check=True, capture_output=True, text=True
    )
    Path(r.stdout.strip()).unlink()
    assert is_alive()
    kill_tmux_test_server(sock)
    deadline = time.monotonic() + 5
    while is_alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not is_alive()
