"""POST /api/linear/start and POST /api/linear/resume — another app on this Mac starts Claude or Antigravity (`agy`)
on a Linear issue's branch or on a pull request, or opens an issue's Claude session again.

The route makes the worktree, spawns the `agent` with a prompt through branch_spawn (the spawn path of
/api/reviews/prepare), and links the Linear issue to the new pane. With no `ticket`, the pane gets no Linear link.
With `pr` in place of `branch`, it checks the pull request out as `pr-<N>` with ⌘K's PR helper, or fast-forwards the
worktree already on `pr-<N>` to the PR's head, and links the PR too. Each answer names its `agent`. A spawn answers
with the new session id (agy's conversation id, or None when agy showed none in time), the email of its Claude account
(None for agy), and a `warning` when a worktree problem did not stop the start. A `name` labels the new pane and pins
the label.
A pane of the same agent already on the branch is only reported (mode "existing"): its prompt is never pasted into a
session that may be busy, and it keeps its name.
A resume takes a Claude session id and a ticket. It finds the folder where the session started, refuses with the
start's guard and answers mode "existing" for a Claude on that folder's branch, else resumes the session through the
dashboard's resume path (routes/sessions._window_new_resume) and links the ticket. A session whose folder has no
branch skips the check.
Selecting the pane is a separate request (POST /api/select), sent when the user asks for it.
"""

import asyncio
import os
import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from periscope import (
    branch_spawn,
    cleanup,
    git_pr,
    pids,
    projects,
    reviews,
    state_hub,
    store,
    turns,
    usage,
    worktree_spawn,
    worktrees,
)
from periscope.config import CLAUDE_EXEC
from periscope.repo_locks import repo_lock
from periscope.routes import sessions
from periscope.tmux import _run

router = APIRouter()


class StartBody(BaseModel):
    repo: str = Field(min_length=1)  # a main checkout, as GET /api/open/catalog lists it
    # Exactly one of: the branch to start on, or a pull request on the repo's origin, checked out as `pr-<N>`.
    branch: str = ""
    pr: int | None = Field(default=None, gt=0)
    ticket: str = ""  # empty: the pane gets no Linear link
    title: str = ""
    prompt: str = Field(min_length=1)
    name: str = ""  # the new pane's rail label, pinned; empty lets the narrator name it
    agent: Literal["claude", "antigravity"] = "claude"


@router.post("/api/linear/start")
async def linear_start(body: StartBody):
    if bool(body.branch) == (body.pr is not None):
        raise HTTPException(400, "send exactly one of branch and pr")
    repo = os.path.realpath(body.repo)
    branch = body.branch if body.pr is None else f"pr-{body.pr}"
    # Keyed on the label, as prepare is: it knows a repo only by its label, and the guard is shared.
    key = (os.path.basename(repo), branch)
    with branch_spawn.one_at_a_time(key):
        return await _start(body, repo, branch, key)


async def _start(body: StartBody, repo: str, branch: str, key: tuple[str, str]) -> dict:
    # Any pane of the agent counts, attached or not: the route only reports it, and /api/select needs only a live pane.
    on_repo = [w for w in await state_hub.current_windows() if w.get("repo_key") == repo]
    running = reviews.agent_on_branch(on_repo, {branch}, body.agent)
    branch_spawn.refuse_or_clear_recent_spawn(key, running, body.agent)
    if running:
        return {"mode": "existing", "pid": running["pid"], "agent": body.agent}
    if body.pr is None:
        try:
            wt = await asyncio.to_thread(worktree_spawn.spawn_worktree, repo, branch)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        path, reused, pr_fields, warning = wt["path"], wt["reused"], {}, wt.get("warning")
    else:
        path, reused, pr_fields, warning = await asyncio.to_thread(_pr_worktree, repo, body.pr, branch)
    # A fork's code is not the user's, so agy does not trust its worktree, nor one whose fork state GitHub did not give.
    trusted = body.pr is None or pr_fields.get("is_fork") is False
    spawned = await branch_spawn.spawn(
        key, path, body.prompt, body.name.strip() or None, agent=body.agent, trusted=trusted
    )
    store.set_window_fields(
        spawned["pid"], linked_linear=body.ticket or None, linked_linear_title=body.title or None, **pr_fields
    )
    account = spawned["account"]
    email = await asyncio.to_thread(store.account_email, account) if account else None
    return {
        "mode": "spawned",
        "pid": spawned["pid"],
        "path": path,
        "reused": reused,
        "agent": body.agent,
        "session_id": spawned["session_id"],
        "email": email,
        **({"warning": warning} if warning else {}),
    }


def _pr_worktree(repo: str, pr: int, branch: str) -> tuple[str, bool, dict, str | None]:
    """The worktree on `branch` (`pr-<N>`), whether it was there already, the card fields for the PR, and a warning.
    The card fields tell whether the PR comes from a fork, unless GitHub did not answer for a reused worktree. The
    fetch's 409s become 400: this route's 409 means only that a start is running. A failed spawn keeps the worktree,
    and a retry uses it.
    A worktree already on the branch moves to the PR's head by a fast-forward. When the fetch fails, the worktree has
    local changes or the move is not a fast-forward, the worktree stays as it is and the warning tells why."""
    path = worktrees.for_branch(repo, branch)
    if not path:
        try:
            prwt = projects.fetch_pr_into_worktree(repo, pr)
        except HTTPException as e:
            if e.status_code == 409:
                raise HTTPException(400, e.detail) from e
            raise
        return prwt.path, False, {"linked_pr": pr, "is_fork": prwt.is_fork}, None
    # The fetch runs outside the repo lock, as in spawn_worktree. It writes the worktree's own FETCH_HEAD.
    code, out = _run(["git", "-C", path, "fetch", "origin", f"pull/{pr}/head"], timeout=60.0)
    if code != 0:
        problem = f"fetch failed ({out!r})"
    else:
        with repo_lock(repo):
            if _run(["git", "-C", path, "merge-base", "--is-ancestor", "FETCH_HEAD", "HEAD"])[0] == 0:
                problem = None  # The worktree has the PR's head already.
            elif cleanup._is_dirty(path):
                problem = "the worktree has local changes"
            else:
                code, _ = _run(["git", "-C", path, "merge", "--ff-only", "FETCH_HEAD"], timeout=60.0)
                problem = "it cannot fast-forward" if code else None
    warning = f"{branch} may be behind PR #{pr}: {problem}" if problem else None
    try:
        meta = projects._resolve_pr_metadata(repo, pr)
    except HTTPException:
        return path, True, {"linked_pr": pr}, warning  # Fork state unknown: agy gets no trust.
    return path, True, {"linked_pr": pr, "is_fork": bool(meta.get("isCrossRepository"))}, warning


class ResumeBody(BaseModel):
    session_id: uuid.UUID  # typed into a pane as `claude --resume <id>`: never a free string
    ticket: str = Field(min_length=1)  # an idle-closed pane gets its pid back, and no ticket would clear its link
    title: str = ""


@router.post("/api/linear/resume")
async def linear_resume(body: ResumeBody):
    sid = str(body.session_id)
    transcript = turns.jsonl_for_session(sid)
    if transcript is None:
        raise HTTPException(404, f"Claude has no transcript for session {sid}")
    git = await asyncio.to_thread(git_pr.git_state_for, sessions._start_cwd(transcript))
    if git is None:
        return await _resume(body, sid, None)
    key = (git["repo_label"], git["branch"])
    with branch_spawn.one_at_a_time(key):
        on_repo = [w for w in await state_hub.current_windows() if w.get("repo_key") == git["repo_key"]]
        claude = reviews.agent_on_branch(on_repo, {git["branch"]}, "claude")
        branch_spawn.refuse_or_clear_recent_spawn(key, claude, "claude")
        if claude:
            return {"mode": "existing", "pid": claude["pid"], "agent": "claude"}
        return await _resume(body, sid, key)


async def _resume(body: ResumeBody, sid: str, key: tuple[str, str] | None) -> dict:
    pid, account = await asyncio.to_thread(_resume_pane, sid)
    if key:
        branch_spawn.note_spawn(key, "claude")
    store.set_window_fields(pid, linked_linear=body.ticket, linked_linear_title=body.title or None)
    email = await asyncio.to_thread(store.account_email, account)
    return {"mode": "resumed", "pid": pid, "agent": "claude", "session_id": sid, "email": email}


def _resume_pane(sid: str) -> tuple[str, str]:
    """Resume `sid` in a new window of `resumes`, as the dashboard's resume does: the window's pid and its account."""
    account = usage.choose_launch().account
    result = sessions._window_new_resume(
        sessions.RESUME_SESSION, f"{CLAUDE_EXEC} --resume {sid}", sid, "resume", account=account
    )
    # An idle-closed pane comes back with its own pid, stamped in the spawn; any other window gets one now.
    return result.get("pid") or pids.stamp_new_window(result["target"]), account
