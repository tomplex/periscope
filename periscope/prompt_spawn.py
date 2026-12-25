"""Spawn an agent (Claude or agy) in a tmux window with an initial prompt.

Shared by the `spawn_claude` MCP tool (`channels.py`) and `branch_spawn.py`
(`/api/reviews/prepare`, `/api/linear/start`). Also holds the dev-channels
consent dialog helpers used by the interactive window-spawn paths
(`routes/sessions.py`, `worktree_spawn.py`).

Every tmux call after window creation addresses the window by its stable
`#{window_id}` (`@N`, docs/invariants.md invariant 11) so `renumber-windows`
shifting indices during the TUI wait cannot redirect keys, pastes, stamps, or
cleanup kills to another window.
"""

import asyncio
import json
import shlex
import time
import uuid
from typing import TypedDict

from periscope import agent_processes, config, store, tracks, usage
from periscope import tmux as tmux_mod
from periscope.log import _bg, log
from periscope.panes import antigravity_composer_shown, note_action, note_focus
from periscope.pids import stamp_new_window
from periscope.store import set_window_fields
from periscope.tmux import _run, _tmux_checked, _tmux_mutate, bracketed_paste, tmux


def _plain_pane_snapshot(target: str) -> str:
    """Capture the visible tail of `target` without SGR escapes.

    `periscope.tmux.capture()` preserves escapes (`-e`) for parse_pane's
    color-sensitive logic. We need a plain string for substring searches
    against rendered TUI text — the channel-consent dialog title gets
    interleaved with `\\x1b[...m` codes under `-e`, breaking
    `"Loading development channels" in snap` checks.
    """
    return tmux("capture-pane", "-t", target, "-p", "-S", "-30")


def _dev_channels_consent_visible(target: str) -> bool:
    """Whether Claude's --dangerously-load-development-channels consent
    dialog is currently up in `target`:

        WARNING: Loading development channels
        ...
        ❯ 1. I am using this for local development
           2. Exit
        Enter to confirm · Esc to cancel

    Default selection is option 1; bare Enter confirms. Until dismissed
    the input chooser accepts only digit keys, so any send-keys text or
    paste-buffer aimed at the window is silently discarded."""
    return "Loading development channels" in _plain_pane_snapshot(target)


def dismiss_dev_channels_consent_bg(target: str, max_wait_s: float = 5.0) -> None:
    """Fire a background thread that polls `target` for the consent dialog
    and sends Enter to confirm option 1. No-op if the dialog never appears
    within `max_wait_s` (e.g. future Claude versions that persist the ack).

    Used by the window-spawn routes (`/api/window/new`, `+claude` tab,
    worktree spawn) so the user doesn't have to manually dismiss the
    dialog before typing. `spawn_claude_with_prompt` inlines the same poll
    (with a follow-up wait for the input handler) because it has a
    queued prompt to paste."""

    def _worker() -> None:
        # 100ms-grain polling matches the spawn_claude tool's pace.
        # Total wall-clock work is dominated by `tmux capture-pane`, not
        # the sleep, so a tighter interval mostly burns CPU for no win.
        steps = max(1, int(max_wait_s / 0.1))
        for _ in range(steps):
            time.sleep(0.1)
            if _dev_channels_consent_visible(target):
                tmux("send-keys", "-t", target, "Enter")
                return

    _bg(f"dismiss-dev-channels-consent[{target}]", _worker)


class SpawnFailed(Exception):
    """tmux refused to create the window, returned an unparseable window id, the window vanished
    before stamping, or tmux refused or timed out on loading, pasting or submitting the prompt."""


class Spawned(TypedDict):
    target: str
    session: str  # the tmux session
    index: int
    pid: str
    pane_id: str
    session_id: str | None  # Claude's --session-id, or the conversation agy holds open (None: none seen)
    account: str | None  # the account id the Claude runs on; None for agy


async def spawn_claude_with_prompt(
    cwd: str,
    track_id: str | None,
    prompt: str,
    *,
    session: str,
    name: str | None = None,
    account: str | None = None,
    model: str | None = None,
) -> Spawned:
    """Create a tmux window in `session` running `claude` in `cwd`, wait for
    its TUI, paste `prompt`, stamp a fresh @periscope_id, and (when given)
    tag the pane into `track_id`. Claude starts with a new --session-id, which
    the answer reports with the account. Shared by the spawn_claude MCP tool and
    branch_spawn (prepare, Linear start); everything caller-specific (provenance,
    rail placement, track precedence) stays with the caller.

    Async because Claude's TUI needs ~1.5s to mount before it can absorb a
    paste — time.sleep here would block the event loop for every other
    pane's MCP connection sharing it."""
    # An omitted account means "wherever there is room", not "the default": a
    # spawning Claude cannot see either subscription's limits, and the second
    # one exists precisely so work lands where the first has none left.
    # choose_launch degrades to "default" when usage is unknown, so a spawn is
    # never blocked or delayed on it.
    launch = usage.choose_launch(account, model)
    env = tmux_mod.env_args(store.account_config_dir(launch.account), None, config.model_env(launch.model))
    window_id = _new_window(session, cwd, name, env)

    # Let the shell rc finish before the `claude` command line arrives, so
    # it runs as a real prompt entry rather than mid-rc echoed text. The
    # dev-channels flag is what makes the spawned Claude connect back to
    # periscope's MCP socket. Address by window id (invariant 11):
    # renumber-windows can move the index across the TUI waits.
    await asyncio.sleep(0.1)
    session_id = str(uuid.uuid4())
    claude_cmd = shlex.join(config.build_agent_command("claude", cwd=cwd, effort=launch.effort, session_id=session_id))
    # The command lands in the shell history, where a re-run fails: Claude refuses one --session-id twice.
    tmux("send-keys", "-t", window_id, claude_cmd, "Enter")

    # Dismiss the consent dialog (see _dev_channels_consent_*).
    for _ in range(50):  # up to 5s
        await asyncio.sleep(0.1)
        if _dev_channels_consent_visible(window_id):
            tmux("send-keys", "-t", window_id, "Enter")
            break

    # Even after dismissal the React TUI takes another beat to mount its
    # keyboard handler — `❯` (the input glyph) and `auto mode on` (status
    # line) both render before paste-buffer is reliably accepted. Wait
    # for the post-dialog state, then a small settle window.
    for _ in range(50):  # up to 5s
        await asyncio.sleep(0.1)
        snap = _plain_pane_snapshot(window_id)
        if "auto mode on" in snap and "Loading development channels" not in snap:
            await asyncio.sleep(0.5)
            break

    await _submit_prompt(window_id, prompt)
    index, target, pid, pane_id = _stamp_spawned(session, window_id, name, track_id)
    return {
        "target": target,
        "session": session,
        "index": index,
        "pid": pid,
        "pane_id": pane_id,
        "session_id": session_id,
        "account": launch.account,
    }


# agy signs in before it draws its composer: ~1 s, more on a slow network.
AGY_COMPOSER_WAIT_S = 15.0
# agy makes its conversation ~2 s after it takes its first prompt.
AGY_CONVERSATION_WAIT_S = 20.0


async def spawn_antigravity_with_prompt(
    cwd: str, track_id: str | None, prompt: str, *, session: str, trusted: bool, name: str | None = None
) -> Spawned:
    """Create a tmux window in `session` running `agy` in `cwd`, wait for its composer, paste `prompt`, stamp a
    fresh @periscope_id, and (when given) tag the pane into `track_id`. agy asks to trust each new folder: a
    `trusted` start trusts `cwd` for this run only. agy has no flag that names a new conversation, so the answer's
    session_id is the conversation agy holds open once it takes the prompt, or None when none shows within
    AGY_CONVERSATION_WAIT_S."""
    window_id = _new_window(session, cwd, name, [])
    await asyncio.sleep(0.1)  # Let the shell rc finish, as for Claude.
    argv = config.build_agent_command("antigravity", cwd=cwd)
    if trusted:
        argv += ["--settings", json.dumps({"trustedWorkspaces": [cwd]})]  # agy never saves these settings
    # The prompt is pasted, never put in argv: resurrect's `~claude` match reads the command line, and its save file
    # holds one line for each pane.
    tmux("send-keys", "-t", window_id, shlex.join(argv), "Enter")
    deadline = time.monotonic() + AGY_COMPOSER_WAIT_S
    while not antigravity_composer_shown(_plain_pane_snapshot(window_id)):
        if time.monotonic() > deadline:
            # No key goes to another screen: an Enter in agy's folder-trust dialog trusts the folder.
            _kill_unprompted(window_id)
            hint = "" if trusted else " (periscope did not trust this folder, so agy may ask whether to trust it)"
            raise SpawnFailed(f"agy showed no composer in {AGY_COMPOSER_WAIT_S:.0f} s{hint}")
        await asyncio.sleep(0.1)
    await _submit_prompt(window_id, prompt)
    index, target, pid, pane_id = _stamp_spawned(session, window_id, name, track_id)
    pane_pid_s = tmux("display-message", "-t", window_id, "-p", "#{pane_pid}").strip()
    pane_pid = int(pane_pid_s) if pane_pid_s.isdigit() else 0
    session_id = None
    deadline = time.monotonic() + AGY_CONVERSATION_WAIT_S
    while session_id is None and time.monotonic() < deadline:
        await asyncio.sleep(0.5)
        session_id = await asyncio.to_thread(agent_processes.antigravity_conversation, pane_pid)
    if session_id is None:
        log.warning("spawn: no agy conversation under %s after %ss", target, AGY_CONVERSATION_WAIT_S)
    return {
        "target": target,
        "session": session,
        "index": index,
        "pid": pid,
        "pane_id": pane_id,
        "session_id": session_id,
        "account": None,
    }


async def _submit_prompt(window_id: str, prompt: str) -> None:
    """Paste `prompt` into `window_id`'s composer and submit it. On a tmux failure, kill the window and raise
    SpawnFailed."""
    # Paste the prompt, because send-keys strips embedded newlines (docs/invariants.md, invariant 5).
    try:
        bracketed_paste(window_id, prompt)
        # Same 100ms bracketed-paste delay as /api/send — without it the Enter
        # can land before the paste applies, submitting empty input.
        await asyncio.sleep(0.1)
        _tmux_checked("send-keys", "-t", window_id, "Enter")
    except RuntimeError as e:
        _kill_unprompted(window_id)
        raise SpawnFailed(str(e)) from e


def _kill_unprompted(window_id: str) -> None:
    # The caller reports a failed spawn, so leave no agent behind whose prompt was not submitted.
    # A kill that fails only logs: the caller still needs SpawnFailed.
    try:
        _tmux_checked("kill-window", "-t", window_id)
    except RuntimeError as kill_error:
        log.warning("spawn: %s keeps an agent after a failed prompt: %s", window_id, kill_error)


def _new_window(session: str, cwd: str, name: str | None, env: list[str]) -> str:
    """Open a window at `cwd` in `session`, creating the session when missing; returns its stable `#{window_id}`
    (`@N`). `env` is `tmux_mod.env_args`' `-e` args."""
    # `-P -F "#{window_id}"` captures the stable `@N` window id (invariant 11):
    # `renumber-windows` can shift `window_index` during the TUI wait, so the
    # live index is only read after submission in `_stamp_spawned`.
    code, _ = _run(tmux_mod._tmux_argv("has-session", "-t", f"={session}"))
    verb = ["new-session", "-d", "-s", session] if code != 0 else ["new-window", "-t", f"={session}:"]
    ok, msg = _tmux_mutate(*verb, "-c", cwd, *env, "-P", "-F", "#{window_id}", *(["-n", name] if name else []))
    # `new-session -e` sets the SESSION env, so without this every later
    # window spawned into this session inherits this account — silently
    # billing them to the wrong subscription. This window's shell already
    # forked with the value; `new-window -e` has no such spillover.
    if ok and code != 0 and env:
        tmux_mod.scrub_session_env(session)
    if not ok:
        raise SpawnFailed(msg)
    window_id = msg.strip()
    if not window_id.startswith("@"):
        raise SpawnFailed(f"tmux returned unexpected window id: {msg!r}")
    return window_id


def _stamp_spawned(session: str, window_id: str, name: str | None, track_id: str | None) -> tuple[int, str, str, str]:
    """Read the window's live index and pane id after the wait, stamp focus/action, stamp `@periscope_id` by
    `window_id` (invariant 11), pin `name`, and tag `track_id`. Returns `(index, target, pid, pane_id)`."""
    # The dashboard's focus keys on session:index, so read the live index now
    # (renumber-windows may have shifted it during the wait). Fail loudly if
    # the window vanished rather than falling back to a stale pre-wait slot.
    meta = tmux("display-message", "-t", window_id, "-p", "#{window_index} #{pane_id}").strip()
    index_s, _, pane_id = meta.partition(" ")
    if not index_s.isdigit():
        raise SpawnFailed(f"spawned window {window_id} vanished before stamping (got {meta!r})")
    index = int(index_s)
    target = f"{session}:{index}"
    note_focus(target)
    note_action(target)

    # Mint + stamp a fresh unique @periscope_id for the brand-new window.
    # Do NOT resolve via rebind here: a just-created window has no stamp yet,
    # and resolving a single window (empty taken-set) lets _rebind_pid match it
    # to a LIVE window's entry on (branch, cwd) — stealing that pid, so every
    # later write (e.g. the spawn_claude tool's provenance write) would corrupt
    # that window's row. stamp_new_window mints a guaranteed-unique id,
    # sidestepping rebind entirely. Stamp by window id (invariant 11).
    pid = stamp_new_window(window_id)

    # An explicit spawn name is a deliberate label — pin it so the narrator
    # never renames it (narrator.is_name_pinned). Only when `name` was passed:
    # without it tmux auto-names off the command/dir, which carries no intent
    # to protect.
    if name and pid:
        set_window_fields(pid, name_pinned=True)
    if pid and track_id:
        tracks.move_pane(pid, track_id)
    return index, target, pid, pane_id.strip()
