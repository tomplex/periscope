"""Spawn an agent (Claude, agy or Codex) with a prompt in a branch's worktree, once per (repo, branch, agent).

The spawn path of POST /api/reviews/prepare and POST /api/linear/start. Both routes share one guard,
keyed on (repo label, branch); each keeps its own check for an agent on the branch, worktree step, window
fields and answer.
"""

import asyncio
import time
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import HTTPException

from periscope import config, open_ops, prompt_spawn, tracks
from periscope.log import log

# A spawned agent shows in the windows a tick after the spawn returns, and a Claude attaches its channel ~10-20 s
# after it; until a caller sees it, a second spawn of that agent on the branch within this long is refused.
RECENT_SPAWN_S = 60.0

_in_flight: set[tuple[str, str]] = set()
# Keyed on (repo label, branch, agent): a start of another agent on the branch is a choice, not a twin.
_recent_spawn: dict[tuple[str, str, str], float] = {}


@contextmanager
def one_at_a_time(key: tuple[str, str]) -> Iterator[None]:
    # A spawn awaits ~10 s: a second request (a double press) sees no agent yet and spawns a twin.
    if key in _in_flight:
        raise HTTPException(409, "an agent is already starting on this branch")
    _in_flight.add(key)
    try:
        yield
    finally:
        _in_flight.discard(key)


def refuse_or_clear_recent_spawn(key: tuple[str, str], running: dict | None, agent: config.Agent) -> None:
    """No `running` pane of `agent`: refuse (409) a spawn of `agent` on `key` within RECENT_SPAWN_S of its last one.
    An attached pane clears the record. An unattached one leaves it, so a prepare, which needs an attached Claude,
    still waits."""
    if running is None:
        age = time.monotonic() - _recent_spawn.get((*key, agent), -RECENT_SPAWN_S)
        if age < RECENT_SPAWN_S:
            raise HTTPException(409, f"a pane was spawned {int(age)} s ago and hasn't attached yet")
    elif running.get("channel_attached"):
        _recent_spawn.pop((*key, agent), None)


def note_spawn(key: tuple[str, str], agent: config.Agent) -> None:
    """`agent` was just spawned or resumed on `key`; refuse_or_clear_recent_spawn then refuses another spawn of it
    there for RECENT_SPAWN_S."""
    _recent_spawn[(*key, agent)] = time.monotonic()


async def spawn(
    key: tuple[str, str],
    worktree: str,
    prompt: str,
    name: str | None = None,
    agent: config.Agent = "claude",
    trusted: bool = False,
) -> prompt_spawn.Spawned:
    """Spawn `agent` in `worktree` with `prompt`, in the repo's default track, and place it in the rail. A `name`
    names the window and pins it against the narrator. A `trusted` agy or Codex trusts the worktree, and a
    Codex starts in no other."""
    anchored = await asyncio.to_thread(open_ops.resolve_worktree_session, worktree)
    if not anchored:
        # The worktree exists, so this is git failing in periscope, not a bad request.
        raise HTTPException(502, f"{worktree} is not inside a git repo")
    session, project = anchored
    try:
        track = tracks.repo_default_track(project["repo"])
        if agent == "claude":
            spawned = await prompt_spawn.spawn_claude_with_prompt(worktree, track, prompt, session=session, name=name)
        else:
            spawn_agent = {
                "antigravity": prompt_spawn.spawn_antigravity_with_prompt,
                "codex": prompt_spawn.spawn_codex_with_prompt,
            }[agent]
            spawned = await spawn_agent(worktree, track, prompt, session=session, trusted=trusted, name=name)
    except prompt_spawn.SpawnFailed as e:
        raise HTTPException(502, f"spawn failed: {e}") from e
    note_spawn(key, agent)
    try:
        await asyncio.to_thread(open_ops.place_session_in_rail, session, project, spawned["pid"])
    except Exception:
        # Placement only orders the rail; the agent exists, and an error would invite a retry that spawns a twin.
        log.warning("branch_spawn: rail placement failed for %s", worktree, exc_info=True)
    return spawned
