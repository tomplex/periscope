"""Guarded Claude `--resume` path shared by routes and MCP channels.

Reads the start directory from Claude's transcript, enforces the liveness and
double-resume guards (`turns.resume_refusal`), restores an idle-closed pane's
identity (`@periscope_id`, name, wrapper profile), and spawns `claude --resume
<id>` into a tmux window (auto-creating `RESUME_SESSION` on first use).
"""

import os
import shlex

from fastapi import HTTPException

from periscope import activity, config, idle_close, store
from periscope import tmux as tmux_mod
from periscope.narrator import is_placeholder_name
from periscope.panes import list_windows, note_action, note_focus
from periscope.pids import mint_pid, pid_for_session, stamp_options, stamped_pids
from periscope.turns import finalize_resume, jsonl_for_session, release_resume, reserve_resume, resume_refusal

# Sentinel tmux session every resumed pane lands in. `resume_claude` creates
# it on first use; the rail never shows it, because membership is
# track-anchored and every resumed pane is re-tagged into a real track.
RESUME_SESSION = "resumes"


def resume_claude(
    session: str,
    resume_id: str | None,
    *,
    exec_cmd: str = "",
    account: str | None = None,
    profile: str | None = None,
    force: bool = False,
    moving: bool = False,
) -> dict:
    """Run `claude --resume <id>` in the directory the session started in.
    The sentinel `session` is auto-created on first use. Returns the standard
    window-spawn result dict; raises HTTPException with `turns.resume_refusal`'s
    answer when it refuses.

    Claude's transcript is the only source, never the history index: Claude
    resumes from its own file, so an indexed session whose transcript Claude
    deleted cannot resume, and a LIVE session (what move-account resumes) has
    no history row until SessionEnd.

    `account` binds the pane to a Claude subscription via `-e
    CLAUDE_CONFIG_DIR=…` on the tmux window (see `tmux.env_args`) — process
    env, not a command-string prefix, so a user who exits and re-runs `claude`
    by hand in that pane stays on the same account. `profile` rides the same
    window env (`CLAUDE_WRAPPER_PROFILE=…`); when unset, a closed-pane record's
    profile is used.

    A session whose pane idle close closed has a record: the new window takes
    back its pid, name and wrapper profile. A manually-closed session with a
    non-live `state.json` entry (`pid_for_session`) also takes back its prior
    pid (keeping its linked PR, Linear ticket, name pin, and track); otherwise
    (including `moving=True` or a session that already came back) a fresh pid
    is minted. Either way `@periscope_id` is stamped in the same tmux command
    that opens the window, and the result always carries `pid`.

    `force` skips ONLY the transcript-mtime liveness guard. Claude writes the
    limit-reached message into the JSONL, so a walled pane — the one the user
    most wants to move off an exhausted subscription — always looks live to
    that guard. The already-resumed-elsewhere guard is never skipped: two
    concurrent appenders interleaving into one JSONL is a different failure.

    `moving` (move-account) skips ONLY the check that a live Claude runs the
    session: the pane it moves still does.
    """
    if not resume_id:
        raise HTTPException(400, "resume_id required for mode=resume")
    config_dir = store.account_config_dir(account)
    transcript = jsonl_for_session(resume_id)
    if refusal := resume_refusal(resume_id, transcript, force=force, moving=moving):
        raise HTTPException(*refusal)
    assert transcript is not None  # resume_refusal refuses a missing transcript

    # Reserve before spawning: `has-session` + `new-window` + the 100ms
    # send-keys settle leave a ~0.2-0.5s gap where a concurrent resume would
    # otherwise pass `resume_refusal` and put two Claudes on one JSONL.
    reservation, refusal = reserve_resume(resume_id, session)
    if refusal is not None:
        raise HTTPException(*refusal)
    assert reservation is not None

    try:
        cwd = activity.transcript_cwd(transcript)
        if not os.path.isdir(cwd):
            cwd = os.path.expanduser("~")

        record = activity.get_closed_pane(resume_id)
        live_pids = stamped_pids(list_windows()) if (record is not None or not moving) else set()
        came_back = False
        if record and idle_close.came_back(record, live_pids):
            # A second window with the record's pid would take its PR, ticket and name pin.
            activity.delete_closed_pane(resume_id)
            record = None
            came_back = True
        if record:
            pid = record["pid"]
        elif not moving and not came_back:
            # Recover a manually-closed session's prior non-live pid so resuming
            # from /history or ⌘K keeps its linked PR, Linear ticket, name pin, and track.
            pid = pid_for_session(resume_id, live_pids) or mint_pid()
        else:
            pid = mint_pid()
        window_name: str | None = None
        if record:
            # Read before the spawn: the next poll writes the new window's name over it.
            name = (store.get_window(record["pid"]).get("last_seen") or {}).get("name")
            if name and not is_placeholder_name(name):
                window_name = name
        profile_env = config.profile_env(profile or (record["profile"] if record else None))

        # `-P -F #{window_index}` is essential: with `base-index 1` in tmux.conf
        # the first window isn't 0, and a hardcoded `:0` target makes the follow-up
        # send-keys silently no-op.
        ok, msg = tmux_mod.open_window(
            session,
            cwd,
            env=tmux_mod.env_args(config_dir, profile_env),
            name=window_name,
            options=stamp_options(pid),
            fmt="#{window_index}",
        )
        if not ok:
            raise HTTPException(500, msg)

        try:
            index = int(msg)
        except ValueError:
            raise HTTPException(500, f"tmux returned unexpected index: {msg!r}") from None
        target = f"{session}:{index}"

        cmd = exec_cmd.strip() or shlex.join(config.build_agent_command("claude", cwd=cwd, resume_id=resume_id))
        tmux_mod.send_launch_cmd(target, cmd)
    except BaseException:
        release_resume(resume_id, reservation)
        raise

    finalize_resume(resume_id, reservation, target)
    note_focus(target)
    note_action(target)
    if record is not None:
        activity.delete_closed_pane(record["session_id"])
    return {
        "ok": True,
        "session": session,
        "index": index,
        "target": target,
        "pid": pid,
        "mode": "resume",
        "exec": cmd,
        "resumed_session_id": resume_id,
    }
