"""Spawn an agent (Claude, agy or Codex) in a tmux window with an initial prompt.

Shared by the `spawn_claude` MCP tool (`channels.py`) and `branch_spawn.py`
(`/api/reviews/prepare`, `/api/linear/start`).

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
from collections.abc import Callable
from typing import TypedDict, TypeVar

from periscope import activity, agent_processes, config, session_binding_db, store, tracks, usage
from periscope import tmux as tmux_mod
from periscope.log import log
from periscope.panes import antigravity_composer_shown, codex_composer_ready, note_action, note_focus
from periscope.pids import mint_pid, stamp_options
from periscope.store import set_window_fields
from periscope.tmux import _tmux_checked, bracketed_paste, tmux

_Session = TypeVar("_Session")


def _plain_pane_snapshot(target: str) -> str:
    """Capture the visible tail of `target` without SGR escapes.

    `periscope.tmux.capture()` preserves escapes (`-e`) for parse_pane's
    color-sensitive logic. We need a plain string for substring searches
    against rendered TUI text — the channel-consent dialog title gets
    interleaved with `\\x1b[...m` codes under `-e`, breaking
    `DEV_CHANNELS_CONSENT_MARKER in snap` checks.
    """
    return tmux_mod.capture_plain(target)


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
    return tmux_mod.DEV_CHANNELS_CONSENT_MARKER in _plain_pane_snapshot(target)


class SpawnFailed(Exception):
    """tmux refused to create the window, returned an unparseable window id, the window vanished
    before finalizing, or tmux refused or timed out on loading, pasting or submitting the prompt."""


class Spawned(TypedDict):
    target: str
    session: str  # the tmux session
    index: int
    pid: str
    pane_id: str
    session_id: str | None  # Claude's --session-id, or the session agy or Codex holds open (None: none seen)
    account: str | None  # the account id the Claude runs on; None for agy and Codex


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
    """Create a tmux window in `session` (stamped with a fresh `@periscope_id`
    in the same tmux command), run `claude` in `cwd`, wait for its TUI, paste
    `prompt`, and (when given) tag the pane into `track_id`. Claude starts with
    a new --session-id, which the answer reports with the account. Shared by the
    spawn_claude MCP tool and branch_spawn (prepare, Linear start); everything
    caller-specific (provenance, rail placement, track precedence) stays with
    the caller.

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
    window_id, pid = _new_window(session, cwd, name, env)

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
        if "auto mode on" in snap and tmux_mod.DEV_CHANNELS_CONSENT_MARKER not in snap:
            await asyncio.sleep(0.5)
            break

    await _submit_prompt(window_id, prompt)
    index, target, pane_id = _finalize_spawned(session, window_id, pid, name, track_id)
    return {
        "target": target,
        "session": session,
        "index": index,
        "pid": pid,
        "pane_id": pane_id,
        "session_id": session_id,
        "account": launch.account,
    }


# How long an agent may take to show the composer that takes the prompt. agy signs in first: ~1 s, more on a slow
# network. Codex takes ~1 s.
COMPOSER_WAIT_S = 15.0
# agy and Codex make their session after they take their first prompt, in ~2 s and ~0.5 s.
SESSION_WAIT_S = 20.0


async def spawn_antigravity_with_prompt(
    cwd: str, track_id: str | None, prompt: str, *, session: str, trusted: bool, name: str | None = None
) -> Spawned:
    """_spawn_with_composer for `agy`. agy asks to trust each new folder: a `trusted` start trusts `cwd` for this run
    only. The answer's session_id is the conversation agy holds open."""
    argv = config.build_agent_command("antigravity", cwd=cwd)
    if trusted:
        argv += ["--settings", json.dumps({"trustedWorkspaces": [cwd]})]  # agy never saves these settings
    hint = "" if trusted else " (periscope did not trust this folder, so agy may ask whether to trust it)"
    spawned, conversation = await _spawn_with_composer(
        argv,
        cwd,
        track_id,
        prompt,
        session=session,
        name=name,
        composer_ready=antigravity_composer_shown,
        no_composer=f"agy showed no composer in {COMPOSER_WAIT_S:.0f} s{hint}",
        find_session=agent_processes.antigravity_conversation,
    )
    spawned["session_id"] = conversation
    return spawned


async def spawn_codex_with_prompt(
    cwd: str, track_id: str | None, prompt: str, *, session: str, trusted: bool, name: str | None = None
) -> Spawned:
    """_spawn_with_composer for Codex. A `trusted` start trusts `cwd` for this run only. The answer's session_id is
    the session whose rollout file Codex holds open; the pane is bound to it, which gives its card a state."""
    argv = config.build_agent_command("codex", cwd=cwd)
    # No update screen. A `-c` also keeps the session out of Codex's shared background server, whose process is not
    # under the pane.
    argv += ["-c", "check_for_update_on_startup=false"]
    if trusted:
        argv += ["-c", f'projects={{{json.dumps(cwd)}={{trust_level="trusted"}}}}']
    spawned, found = await _spawn_with_composer(
        argv,
        cwd,
        track_id,
        prompt,
        session=session,
        name=name,
        composer_ready=codex_composer_ready,
        no_composer=f"Codex took no prompt in {COMPOSER_WAIT_S:.0f} s. Open Codex once in a terminal, in {cwd}, "
        "and answer its questions. Then start again",
        find_session=agent_processes.codex_session,
    )
    if found:
        session_id, session_path = found
        spawned["session_id"] = session_id
        activity.save_agent_session(
            session_binding_db.AgentSessionBinding(
                pane_id=spawned["pane_id"],
                provider="codex",
                session_id=session_id,
                session_path=session_path,
                updated_at=int(time.time()),
                evidence="launch-explicit",
            )
        )
    return spawned


async def _spawn_with_composer(
    argv: list[str],
    cwd: str,
    track_id: str | None,
    prompt: str,
    *,
    session: str,
    name: str | None,
    composer_ready: Callable[[str], bool],
    no_composer: str,
    find_session: Callable[[int], _Session | None],
) -> tuple[Spawned, _Session | None]:
    """Create a tmux window in `session` (stamped with a fresh `@periscope_id` in the same tmux command), run `argv`
    in `cwd`, wait until `composer_ready` accepts the screen, paste `prompt`, and (when given) tag the pane into
    `track_id`. With no such screen in COMPOSER_WAIT_S, close the window and raise SpawnFailed(no_composer). The agent
    has no flag that names a new session, so the second answer is what `find_session` finds under the pane once the
    agent has the prompt, or None when it finds nothing within SESSION_WAIT_S."""
    window_id, pid = _new_window(session, cwd, name, [])
    await asyncio.sleep(0.1)  # Let the shell rc finish, as for Claude.
    # The prompt is pasted, never put in argv: resurrect's `~claude` match reads the command line, and its save file
    # holds one line for each pane.
    tmux("send-keys", "-t", window_id, shlex.join(argv), "Enter")
    deadline = time.monotonic() + COMPOSER_WAIT_S
    while not composer_ready(_plain_pane_snapshot(window_id)):
        if time.monotonic() > deadline:
            # No key goes to another screen: an Enter in a folder-trust dialog trusts the folder.
            _kill_unprompted(window_id)
            raise SpawnFailed(no_composer)
        await asyncio.sleep(0.1)
    await _submit_prompt(window_id, prompt)
    index, target, pane_id = _finalize_spawned(session, window_id, pid, name, track_id)
    pane_pid_s = tmux("display-message", "-t", window_id, "-p", "#{pane_pid}").strip()
    pane_pid = int(pane_pid_s) if pane_pid_s.isdigit() else 0
    found = None
    deadline = time.monotonic() + SESSION_WAIT_S
    while found is None and time.monotonic() < deadline:
        await asyncio.sleep(0.5)
        found = await asyncio.to_thread(find_session, pane_pid)
    if found is None:
        log.warning("spawn: no %s session under %s after %ss", argv[0], target, SESSION_WAIT_S)
    spawned: Spawned = {
        "target": target,
        "session": session,
        "index": index,
        "pid": pid,
        "pane_id": pane_id,
        "session_id": None,
        "account": None,
    }
    return spawned, found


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


def _new_window(session: str, cwd: str, name: str | None, env: list[str]) -> tuple[str, str]:
    """Open a window at `cwd` in `session`, creating the session when missing, and stamp a fresh `@periscope_id` in
    the same tmux command; returns `(window_id, pid)` (`@N`, 8-char hex). `env` is `tmux_mod.env_args`' `-e` args."""
    # `-P -F "#{window_id}"` captures the stable `@N` window id (invariant 11):
    # `renumber-windows` can shift `window_index` during the TUI wait, so the
    # live index is only read after submission in `_finalize_spawned`.
    # Stamp `@periscope_id` in the spawn command itself so a poll during the
    # TUI wait cannot mint a competing id and orphan name_pinned / track / provenance.
    pid = mint_pid()
    ok, msg = tmux_mod.open_window(session, cwd, env=env, name=name, options=stamp_options(pid))
    if not ok:
        raise SpawnFailed(msg)
    window_id = msg.strip()
    if not window_id.startswith("@"):
        raise SpawnFailed(f"tmux returned unexpected window id: {msg!r}")
    return window_id, pid


def _finalize_spawned(
    session: str, window_id: str, pid: str, name: str | None, track_id: str | None
) -> tuple[int, str, str]:
    """Read the window's live index and pane id after the wait, stamp focus/action, pin `name`, and tag `track_id`.
    `@periscope_id` (`pid`) was stamped atomically in `_new_window`. Returns `(index, target, pane_id)`."""
    # The dashboard's focus keys on session:index, so read the live index now
    # (renumber-windows may have shifted it during the wait). Fail loudly if
    # the window vanished rather than falling back to a stale pre-wait slot.
    meta = tmux("display-message", "-t", window_id, "-p", "#{window_index} #{pane_id}").strip()
    index_s, _, pane_id = meta.partition(" ")
    if not index_s.isdigit():
        raise SpawnFailed(f"spawned window {window_id} vanished before finalizing (got {meta!r})")
    index = int(index_s)
    target = f"{session}:{index}"
    note_focus(target)
    note_action(target)

    # An explicit spawn name is a deliberate label — pin it so the narrator
    # never renames it (narrator.is_name_pinned). Only when `name` was passed:
    # without it tmux auto-names off the command/dir, which carries no intent
    # to protect.
    if name and pid:
        set_window_fields(pid, name_pinned=True)
    if pid and track_id:
        tracks.move_pane(pid, track_id)
    return index, target, pane_id.strip()
