"""tmux_input — control-mode keystroke delivery.

The wire format (`send-keys -t '<target>' -H <hex...>`) is the regression-
prone surface, same spirit as the channel smoke test: if it drifts, every
keystroke through the dashboard silently breaks. The round-trip test proves
the control client actually delivers bytes into a real pane.
"""

import asyncio
import logging
import shutil
import subprocess
import uuid

import pytest

from periscope import tmux_input
from tests.conftest import kill_tmux_test_server


def test_cmd_wire_format():
    # "hi" -> 68 69; target single-quoted; trailing newline submits the command.
    assert tmux_input._cmd("sess:1.0", b"hi") == b"send-keys -t 'sess:1.0' -H 68 69\n"


def test_cmd_handles_slash_session_and_escapes():
    # Session names with slashes (tc/foo/bar) and raw escape bytes (\x1b[A) must
    # round-trip as hex without the target being mangled.
    line = tmux_input._cmd("tc/foo/bar:2.1", b"\x1b[A")
    assert line == b"send-keys -t 'tc/foo/bar:2.1' -H 1b 5b 41\n"


def test_disabled_falls_back_to_fork(monkeypatch):
    # When control mode is disabled, send() must route to the fork path and
    # never touch the control client.
    monkeypatch.setattr(tmux_input, "_disabled", True)
    seen = {}

    async def fake_fork(target, text):
        seen["target"], seen["text"] = target, text

    monkeypatch.setattr(tmux_input, "_fork_fallback", fake_fork)
    asyncio.run(tmux_input.send("sess:1.0", "x"))
    assert seen == {"target": "sess:1.0", "text": "x"}


_PASTE = "x" * (tmux_input._SEND_KEYS_H_MAX + 1)


@pytest.mark.parametrize(
    ("disabled", "text", "command"),
    [(False, _PASTE, "load-buffer"), (False, _PASTE, "paste-buffer"), (True, "x", "send-keys")],
    ids=["load-buffer", "paste-buffer", "send-keys"],
)
def test_a_fork_path_tmux_timeout_is_logged_not_raised(mocker, monkeypatch, caplog, disabled, text, command):
    # A raise would end /ws/pane's drain task, and every key typed after it.
    monkeypatch.setattr(tmux_input, "_disabled", disabled)

    def run(argv, **kwargs):
        if command in argv:
            raise subprocess.TimeoutExpired(argv, 5)
        return subprocess.CompletedProcess(argv, 0, "", "")

    mocker.patch("periscope.tmux.subprocess.run", side_effect=run)
    with caplog.at_level(logging.WARNING, logger="periscope"):
        asyncio.run(tmux_input.send("sess:1.0", text))
    assert f"tmux {command} failed: timed out after 5 s" in caplog.text


# Dedicated server, unique per run (test_tmux_mirror's TEST_SOCKET pattern):
# the default server hosts prod periscope's live INPUT_CTL_SESSION — killing
# it there tears down real dashboard input — and a fixed socket name lets
# concurrent suites kill each other's test servers.
TEST_SOCKET = f"periscope-input-test-{uuid.uuid4().hex[:8]}"


def _t(*args):
    # -f /dev/null: the first _t() call boots a fresh server on the test
    # socket, which would otherwise source ~/.tmux.conf (tmux-continuum
    # restore-on-start would resurrect the user's real sessions onto it).
    return subprocess.run(
        ["tmux", "-L", TEST_SOCKET, "-f", "/dev/null", *args],
        capture_output=True,
        text=True,
        check=False,
    ).stdout


@pytest.mark.skipif(not shutil.which("tmux"), reason="tmux not installed")
def test_roundtrip_into_real_pane(monkeypatch):
    monkeypatch.setattr(tmux_input, "_TMUX", ("tmux", "-L", TEST_SOCKET))

    # The fork fallback runs periscope.tmux.deliver_input against the DEFAULT
    # server — fail loudly instead of silently escaping the test sandbox.
    async def no_fork(target, text):
        pytest.fail("control-mode path failed; fork fallback would hit the default server")

    monkeypatch.setattr(tmux_input, "_fork_fallback", no_fork)

    target_session = f"pstest-{uuid.uuid4().hex[:8]}"

    async def drive():
        # A throwaway target pane running `cat` so sent bytes echo into its
        # capture-pane output verbatim (no shell prompt interpretation).
        _t("new-session", "-d", "-s", target_session, "-x", "80", "-y", "24", "cat")
        # base-index may be 0 or 1 depending on the host's tmux config; ask
        # tmux for the real window index rather than assuming.
        idx = _t("list-windows", "-t", target_session, "-F", "#{window_index}").strip()
        target = f"{target_session}:{idx}"
        await asyncio.sleep(0.2)
        await tmux_input.send(target, "hello")
        await asyncio.sleep(0.3)
        return _t("capture-pane", "-t", target, "-p")

    try:
        out = asyncio.run(drive())
        assert "hello" in out
    finally:
        asyncio.run(tmux_input.shutdown())
        kill_tmux_test_server(TEST_SOCKET)
