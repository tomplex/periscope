"""tmux + subprocess wrappers.

`tmux()` — read-only invocations; swallows stderr.
`_tmux_mutate()` — side-effecting; surfaces stderr on failure.
`_tmux_checked()` — side-effecting; raises RuntimeError when tmux fails or times out.
`_run()` — generic subprocess wrapper used by git_pr and sessions routes.
`capture()` — wraps `tmux capture-pane` with -e (SGR preserved).
`capture_plain()` — wraps `tmux capture-pane` without -e (plain text for TUI matching).
`send_launch_cmd()` — sends a launch command after the shell-rc settle and dismisses dev-channels consent when needed.
`dismiss_dev_channels_consent_bg()` — background auto-confirm of Claude's dev-channels consent dialog.
`load_buffer()` — loads text into a named paste buffer over stdin; raises on failure.
`bracketed_paste()` — loads text and pastes it into a pane as a bracketed paste; raises on failure.
`deliver_input()` — writes bytes into a pane. Small inputs (keystrokes
and normal-size pastes) use a single `send-keys -H` subprocess; large
inputs fall back to load-buffer + paste-buffer over stdin to dodge ARG_MAX.
"""

import contextlib
import os
import re
import subprocess
import threading
import time
import uuid
from collections.abc import Sequence
from contextvars import ContextVar
from typing import Literal

from periscope import config

# Strip SGR escape sequences from captured pane text before parsing.
_ANSI_SGR_RE = re.compile(r"\x1b\[[\d;]*m")

# tmux prints "no server running on ..." (older) or
# "error connecting to ... (No such file or directory|Connection refused)" (3.x+;
# Connection refused happens when a stale socket survives a SIGKILL / coalition kill).
_NO_SERVER_RE = re.compile(
    r"no server running|"
    r"failed to connect to server|"
    r"error connecting to .*\((?:No such file or directory|Connection refused)\)",
    re.IGNORECASE,
)

# Serializes start_server() so double-clicks or racing browser tabs can't both
# pass server_status() == "stopped" and spawn duplicate sessions.
_start_lock = threading.Lock()


def _tmux_argv(*args: str) -> list[str]:
    sock = os.environ.get("PERISCOPE_TMUX_SOCKET")
    conf = os.environ.get("PERISCOPE_TMUX_CONFIG")
    # Keep -L before -f so kill_tmux_test_server's `pkill -f "tmux -L <sock>"` matches.
    return [
        "tmux",
        *(("-L", sock) if sock else ()),
        *(("-f", conf) if conf else ()),
        *args,
    ]


def tmux(*args: str) -> str:
    r = subprocess.run(_tmux_argv(*args), capture_output=True, text=True, timeout=5)
    return r.stdout


def server_status() -> Literal["running", "stopped", "unknown"]:
    """Whether the target tmux server is accepting connections.

    Distinguishes a genuinely stopped server from a missing tmux binary,
    timeout, or permission error so callers never flash "tmux is not running"
    or try to spawn a server over a transient failure.
    """
    try:
        r = subprocess.run(_tmux_argv("list-sessions"), capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    if r.returncode == 0 or "no sessions" in r.stderr.lower():
        return "running"
    if _NO_SERVER_RE.search(r.stderr):
        return "stopped"
    return "unknown"


def start_server() -> Literal["started", "already_running"]:
    """Start the tmux server with a detached default session if none runs.

    No-op when a server is already running (returns "already_running"), never
    spawning a stray session on a live server. Uses plain `new-session -d` (no
    `-s`) so tmux creates session `0` with one pane — the shape tmux-resurrect's
    `restore.sh` expects for `detect_if_restoring_from_scratch` and
    `handle_session_0` cleanup when tmux-continuum's `@continuum-restore` fires
    on server start.

    Raises RuntimeError if tmux cannot be checked or fails to start.
    """
    with _start_lock:
        st = server_status()
        if st == "running":
            return "already_running"
        from periscope.log import log

        if st == "unknown":
            log.warning("tmux start_server refused: could not check tmux server status")
            raise RuntimeError("could not check tmux server status")
        # Strip TMUX/TMUX_PANE so a dev server launched from inside a pane
        # never leaks parent-pane env into the freshly started server.
        env = {k: v for k, v in os.environ.items() if k not in ("TMUX", "TMUX_PANE")}
        home = os.path.expanduser("~")
        extra = ("-c", home) if os.path.isdir(home) else ()
        try:
            r = subprocess.run(
                _tmux_argv("new-session", "-d", *extra),
                capture_output=True,
                text=True,
                stdin=subprocess.DEVNULL,
                timeout=15,
                env=env,
                start_new_session=True,
            )
        except subprocess.TimeoutExpired as e:
            msg = f"tmux new-session failed: timed out after {e.timeout:g} s"
            log.warning(msg)
            raise RuntimeError(msg) from e
        except OSError as e:
            msg = f"tmux new-session failed: {e}"
            log.warning(msg)
            raise RuntimeError(msg) from e
        if r.returncode != 0:
            detail = r.stderr.strip() or r.stdout.strip() or f"exit {r.returncode}"
            msg = f"tmux new-session failed: {detail}"
            log.warning(msg)
            raise RuntimeError(msg)
        log.info("started tmux server via new-session -d")
        from periscope import state_hub

        state_hub.kick()
        return "started"


# Fields of every `list-panes -a` row. window_* and the @periscope_* window
# options resolve against the pane's window, so one call answers both the
# per-window questions (panes.list_windows reads each window's active pane) and
# the per-pane ones (panes.all_pane_ids, session_status's pane -> pid map).
PANE_FIELDS = (
    "session_name",
    "window_index",
    "window_name",
    "window_active",
    "pane_current_path",
    "@periscope_id",
    "pane_id",
    "window_activity",
    "window_id",
    "pane_pid",
    "pane_current_command",
    "@periscope_opened",
    "pane_active",
    "window_panes",
    "start_time",
)
# \x1f (unit separator) between fields: tmux prints a tab inside a window name
# or path verbatim, which a tab separator would split out of shape.
_PANES_FMT = "\x1f".join(f"#{{{f}}}" for f in PANE_FIELDS)
_PANES_TTL_S = 1.0
_panes_lock = threading.Lock()
# (monotonic time, rows) from the last list_panes().
_panes_snapshot: tuple[float, list[dict[str, str]]] | None = None
# Inside pinned_snapshot(): a one-slot box for the block's rows, replaced on
# each read, shared by its context copies.
_pinned_rows: ContextVar[list[list[dict[str, str]]]] = ContextVar("pinned_rows")
_unparsed_logged = False


def _log_skipped_row(buf_lines: list[str]) -> None:
    global _unparsed_logged
    if not _unparsed_logged:
        from periscope.log import log

        log.warning("list-panes row skipped (a \\x1f in a window name or path, or a malformed row?): %r", buf_lines)
        _unparsed_logged = True


def list_panes() -> list[dict[str, str]]:
    """Every pane as {field: value} over PANE_FIELDS, from a fresh
    `list-panes -a` that becomes the snapshot `panes_snapshot()` serves. []
    when tmux has no server."""
    global _panes_snapshot
    raw_lines = tmux("list-panes", "-a", "-F", _PANES_FMT).split("\n")
    if raw_lines and raw_lines[-1] == "":
        raw_lines.pop()  # the trailing newline tmux's output ends with
    rows = []
    buf_lines: list[str] = []
    for line in raw_lines:
        if not buf_lines and not line:
            continue
        buf_lines.append(line)
        # A newline in a window name (only given with `new-window -n`; paths
        # and @-options reach the output raw) splits its pane's row across
        # raw lines — rejoin with "\n" until the field count is whole again.
        fields = "\n".join(buf_lines).split("\x1f")
        if len(fields) == len(PANE_FIELDS):
            rows.append(dict(zip(PANE_FIELDS, fields, strict=True)))
            buf_lines = []
        elif len(fields) > len(PANE_FIELDS):
            # Overshot: a \x1f inside a value. Not a newline — drop it and
            # resume scanning from the next raw line.
            _log_skipped_row(buf_lines)
            buf_lines = []
    if buf_lines:
        _log_skipped_row(buf_lines)  # never reached the field count
    _panes_snapshot = (time.monotonic(), rows)
    pinned = _pinned_rows.get(None)
    if pinned is not None:
        pinned[:] = [rows]
    return rows


@contextlib.contextmanager
def pinned_snapshot():
    """Inside the block, and in copies of its context, panes_snapshot() serves
    the rows the block's last list_panes() read, however long the block runs.
    build_state's poll is the block: its list_windows reads the rows, and
    a loaded poll runs 3–13 s."""
    token = _pinned_rows.set([])
    try:
        yield
    finally:
        _pinned_rows.reset(token)


def panes_snapshot() -> list[dict[str, str]]:
    """list_panes' rows: the pinned ones inside pinned_snapshot(), else the
    last call's while under _PANES_TTL_S old, else a fresh call. Locked, so
    concurrent callers wait for one fork instead of each forking."""
    pinned = _pinned_rows.get(None)
    if pinned:
        return pinned[-1]
    with _panes_lock:
        if not (_panes_snapshot and time.monotonic() - _panes_snapshot[0] < _PANES_TTL_S):
            return list_panes()
        rows = _panes_snapshot[1]
    if pinned is not None:
        pinned[:] = [rows]
    return rows


def _run(
    cmd: list[str], cwd: str | None = None, timeout: float = 3.0, env_overrides: dict[str, str] | None = None
) -> tuple[int, str]:
    """Run `cmd`. `env_overrides`, if given, is merged over `os.environ` here
    so a caller wanting e.g. `LC_ALL=C` doesn't rebuild the whole environment
    (and can't accidentally run the child with PATH/HOME missing)."""
    env = {**os.environ, **env_overrides} if env_overrides else None
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env)
        if r.returncode != 0:
            # git and gh explain failures on stderr, with stdout empty: every
            # "git worktree add failed: " the open surfaces raised ended blank,
            # and the "already in use" / "not found" matches on `out` never hit.
            return r.returncode, (r.stderr.strip() or r.stdout.strip())
        return r.returncode, r.stdout.strip()
    except Exception:
        return -1, ""


def _tmux_checked(*args: str, stdin: str | None = None) -> None:
    """Run a tmux command for its side effect. Raises RuntimeError when tmux fails or times out."""
    try:
        r = subprocess.run(_tmux_argv(*args), input=stdin, capture_output=True, text=True, timeout=5)
    except subprocess.TimeoutExpired as e:
        raise RuntimeError(f"tmux {args[0]} failed: timed out after {e.timeout:g} s") from e
    if r.returncode != 0:
        raise RuntimeError(f"tmux {args[0]} failed: {r.stderr.strip()}")


def load_buffer(buf: str, text: str) -> None:
    """Load `text` into the paste buffer `buf`. Over stdin, because as an argument tmux reads a
    leading `-` as flags and refuses text over ~16 KB. Raises RuntimeError when tmux fails or times out."""
    _tmux_checked("load-buffer", "-b", buf, "-", stdin=text)


def bracketed_paste(target: str, text: str) -> None:
    """Paste `text` into `target` as a bracketed paste. Each call loads its own buffer, so
    concurrent pastes never share one. Raises RuntimeError when tmux fails or times out."""
    buf = f"wd-{uuid.uuid4().hex[:8]}"
    load_buffer(buf, text)
    _tmux_checked("paste-buffer", "-d", "-p", "-b", buf, "-t", target)


def _tmux_mutate(*args: str) -> tuple[bool, str]:
    """Run a tmux command for its side effects. Surfaces stderr on failure
    instead of swallowing it like `tmux()` does."""
    r = subprocess.run(_tmux_argv(*args), capture_output=True, text=True, timeout=5)
    if r.returncode != 0:
        return False, (r.stderr.strip() or r.stdout.strip() or "tmux failed")
    # Every periscope-initiated structural change (new/kill/rename window,
    # kill-session) flows through here — kick the state hub so the dashboard
    # reflects it on the next event-loop tick instead of waiting out the
    # steady interval. Thread-safe + a no-op when the hub isn't running.
    from periscope import state_hub

    state_hub.kick()
    return True, r.stdout.strip()


def env_args(
    config_dir: str | None,
    profile: str | None = None,
    model: str | None = None,
) -> list[str]:
    """`-e VAR=...` args for new-window/new-session, or [].

    Three bindings ride here: CLAUDE_CONFIG_DIR (which subscription the pane
    bills), the wrapper profile (which plugin set it runs under), and the
    model override (ANTHROPIC_MODEL). Effort is deliberately NOT one of them —
    see config.EFFORT_LEVELS.

    Set on the window rather than prefixed onto the command string so the
    binding lives in the pane's process environment: a user re-running
    `claude` by hand in that pane keeps the same account and profile, and
    resurrect reads both back off the live process at save time.
    """
    args: list[str] = []
    if config_dir:
        args += ["-e", f"CLAUDE_CONFIG_DIR={config_dir}"]
    if profile:
        args += ["-e", f"{config.PROFILE_ENV_VAR}={profile}"]
    if model:
        args += ["-e", f"{config.MODEL_ENV_VAR}={model}"]
    return args


def scrub_session_env(session: str) -> bool:
    """Unset the env_args vars from a SESSION's environment. True on success.

    `new-session -e` sets the session env, not just the first window's — so
    every later window in periscope's single shared session would inherit the
    first window's account, silently billing account-A panes to account B (and,
    for the profile, silently running them on the wrong plugin set). The first
    window's shell has already forked with the values, so scrubbing immediately
    after creation keeps that pane correct and leaves the session clean for the
    next one.

    A failure here is the exact outcome this feature exists to prevent, and its
    blast radius is every LATER pane rather than this one — so it must never be
    silent. `_tmux_mutate` only returns stderr, it does not log, so log here.
    """
    ok = True
    for var in ("CLAUDE_CONFIG_DIR", config.PROFILE_ENV_VAR, config.MODEL_ENV_VAR):
        got, msg = _tmux_mutate("set-environment", "-t", f"={session}", "-u", var)
        if not got:
            ok = False
            from periscope.log import log

            log.error(
                "FAILED to scrub %s from session %s (%s) — later panes in this session may silently inherit it",
                var,
                session,
                msg,
            )
    return ok


def open_window(
    session: str,
    cwd: str,
    *,
    env: Sequence[str] = (),
    name: str | None = None,
    options: Sequence[tuple[str, str]] = (),
    fmt: str | None = "#{window_id}",
    create_session: bool = True,
) -> tuple[bool, str]:
    """Open a window in `session` at `cwd` — creating `session` on first use
    when `create_session=True` — and apply any window `options` atomically in
    the same tmux command queue.

    Uses `new-session -d -s <session>` (whose sole window is its current
    window) or `new-window -t =<session>:` WITHOUT `-d` (which selects the new
    window as the session's current window). Every chained `set-option -w`
    passes `-t =<session>:` explicitly so tmux never falls back to an attached
    client's session (e.g. `tmux_input`'s `periscope-input` or a user's
    terminal) or `$TMUX_PANE`.

    When `new-session` succeeds with `env`, immediately scrubs the session env
    so subsequent windows in the shared session don't inherit this launch's
    account, profile, or model.
    """
    creating = False
    if create_session:
        code, _ = _run(_tmux_argv("has-session", "-t", f"={session}"))
        creating = code != 0
    target = f"={session}:"
    argv: list[str] = ["new-session", "-d", "-s", session] if creating else ["new-window", "-t", target]
    argv += ["-c", cwd, *env]
    if name:
        argv += ["-n", name]
    if fmt:
        argv += ["-P", "-F", fmt]
    for key, value in options:
        argv += [";", "set-option", "-w", "-t", target, key, value]
    ok, msg = _tmux_mutate(*argv)
    if ok and creating and env:
        scrub_session_env(session)
    return ok, msg


# Substring of Claude's --dangerously-load-development-channels consent dialog
# (option 1 is selected by default; bare Enter confirms).
DEV_CHANNELS_CONSENT_MARKER = "Loading development channels"


def dismiss_dev_channels_consent_bg(target: str, max_wait_s: float = 5.0) -> None:
    """Fire a background thread that polls `target` for Claude's
    --dangerously-load-development-channels consent dialog and sends Enter to
    confirm option 1. No-op if the dialog never appears within `max_wait_s`
    (e.g. future Claude versions that persist the ack).

    Called by `send_launch_cmd` (used by `resume`, `routes/sessions`, and
    `worktree_spawn`) so the user doesn't have to manually dismiss the dialog
    before typing. `prompt_spawn.spawn_claude_with_prompt` inlines the same poll
    (with a follow-up wait for the input handler) because it has a queued
    prompt to paste."""
    from periscope.log import _bg

    def _worker() -> None:
        # 100ms-grain polling matches the spawn_claude tool's pace.
        # Total wall-clock work is dominated by `tmux capture-pane`, not
        # the sleep, so a tighter interval mostly burns CPU for no win.
        steps = max(1, int(max_wait_s / 0.1))
        for _ in range(steps):
            time.sleep(0.1)
            if DEV_CHANNELS_CONSENT_MARKER in capture_plain(target):
                tmux("send-keys", "-t", target, "Enter")
                return

    _bg(f"dismiss-dev-channels-consent[{target}]", _worker)


def send_launch_cmd(target: str, cmd: str) -> None:
    """Send a launch command into a freshly-created tmux window/pane after a
    100ms shell-rc settle so it lands as a real prompt entry, not mid-rc
    echoed text (CLAUDE.md "Key invariants" note 5).

    When `cmd` carries `config.CHANNEL_FLAG`, fires a background thread to
    auto-confirm Claude's dev-channels consent dialog so the user doesn't have
    to hit Enter before typing. No-op when `cmd` is empty."""
    if not cmd:
        return
    time.sleep(0.1)
    _tmux_mutate("send-keys", "-t", target, cmd, "Enter")
    if config.CHANNEL_FLAG in cmd:
        dismiss_dev_channels_consent_bg(target)


def capture(target: str, lines: int = 100) -> str:
    # -e preserves SGR escapes; parse_pane strips them for content parsing
    # but uses raw prompt-line color info to filter ghost-text input.
    return tmux("capture-pane", "-t", target, "-p", "-e", "-S", f"-{lines}")


def capture_plain(target: str, lines: int = 30) -> str:
    """Capture the last `lines` of `target` without SGR escapes — for
    substring checks against rendered TUI text (consent dialogs, prompts)
    where `-e` interleaves ANSI codes into words."""
    return tmux("capture-pane", "-t", target, "-p", "-S", f"-{lines}")


def pane_meta(target: str) -> tuple[str, str]:
    """`(window_name, cwd)` for a tmux target via display-message. Raises on
    tmux failure — callers decide whether to swallow it (pane detail) or
    surface it (auto-rename). For `(pane_id, cwd)` see turns.py, which queries
    a different field."""
    meta = tmux(
        "display-message",
        "-t",
        target,
        "-p",
        "#{window_name}\t#{pane_current_path}",
    ).strip()
    window_name, _, cwd = meta.partition("\t")
    return window_name, cwd


def window_identity(target: str) -> tuple[str, str, str]:
    """`(@periscope_id, pane_id, window_id)` for a tmux target, "" each on
    failure. Synthetic single-window rows fed to resolve_pids MUST carry the
    real stamp: a hard-coded pid_raw="" reads as an unstamped window, so every
    call rebinds (log spam at detail-pane poll cadence) and last_seen.pane_id
    flaps None↔%N against the real poll, dirtying state.json on each flip
    (observed 2026-08-06, post session-keyed-identity deploy)."""
    meta = tmux(
        "display-message",
        "-t",
        target,
        "-p",
        "#{@periscope_id}\t#{pane_id}\t#{window_id}",
    )
    # rstrip newline ONLY — .strip() would eat the leading tab of an
    # unstamped window's empty first field and shift every field left.
    parts = (meta.rstrip("\n").split("\t") + ["", "", ""])[:3]
    return parts[0], parts[1], parts[2]


# Threshold below which `send-keys -H` is used (single subprocess, fast path).
# Above this we go via load-buffer + paste-buffer to avoid argv bloat — each
# input byte becomes a 2-char hex arg, so ARG_MAX caps the -H path well below
# the OS limit. 4 KiB covers single keystrokes and normal clipboard pastes.
_SEND_KEYS_H_MAX = 4096


def deliver_input(target: str, text: str) -> None:
    """Pipe raw bytes into a pane.

    Fast path (the common case — keystrokes from xterm.js, short escape
    sequences, normal pastes): one `send-keys -H` subprocess with each
    byte as a hex arg. Hex args are never parsed as commands, so the
    standalone-`;` problem that motivated the old load-buffer dance
    doesn't apply here. Halves per-keystroke fork+exec cost compared to
    load-buffer + paste-buffer.

    Fallback (inputs above `_SEND_KEYS_H_MAX`): load-buffer + paste-buffer
    over stdin. Slower (two subprocesses) but unbounded in size — needed
    for multi-KB pastes that would otherwise overflow ARG_MAX.

    Raises RuntimeError when tmux fails or times out.
    """
    encoded = text.encode("utf-8")
    if len(encoded) <= _SEND_KEYS_H_MAX:
        _tmux_checked("send-keys", "-t", target, "-H", *(f"{b:02x}" for b in encoded))
        return
    # Not bracketed_paste: `text` is raw terminal input, as on the send-keys path above,
    # and xterm.js already brackets a paste in it when the app asks for that.
    buf = f"wd-in-{uuid.uuid4().hex[:8]}"
    load_buffer(buf, text)
    _tmux_checked("paste-buffer", "-d", "-b", buf, "-t", target)
