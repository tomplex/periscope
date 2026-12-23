"""tmux + subprocess wrappers.

Tests don't require a live tmux. We monkeypatch subprocess.run to assert
the wrappers compose argv correctly and return what they claim to return.
"""

import logging
import subprocess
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
