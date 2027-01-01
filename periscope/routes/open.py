"""POST /api/open + GET /api/open/catalog — thin shim over open_ops — and the
launcher's Antigravity model list."""

import subprocess

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from periscope import agent_models, open_ops
from periscope.config import Agent

router = APIRouter()


class OpenBody(BaseModel):
    path: str | None = None
    repo: str | None = None
    branch: str | None = None
    pr: int | None = None
    agent: Agent | None = None  # None: any agent's pane at the dir, else a new pane on the header's agent pin


def _to_descriptor(b: OpenBody) -> open_ops.Descriptor:
    if b.path and not (b.repo or b.branch or b.pr):
        return open_ops.PathTarget(path=b.path)
    if b.repo and b.branch and b.pr is None and not b.path:
        return open_ops.BranchTarget(repo=b.repo, branch=b.branch)
    if b.repo and b.pr is not None and not (b.path or b.branch):
        return open_ops.PRTarget(repo=b.repo, pr=b.pr)
    raise HTTPException(400, "exactly one of {path | repo+branch | repo+pr} required")


@router.post("/api/open")
def open_endpoint(body: OpenBody):
    descriptor = _to_descriptor(body)
    try:
        result = open_ops.open_target(descriptor, agent=body.agent)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {
        "tmux_session": result.tmux_session,
        "repo": result.repo,
        "agent_pid": result.agent_pid,
        "agent_pane_id": result.agent_pane_id,
        "agent": result.agent,
        "ui": result.ui,
    }


@router.get("/api/open/catalog")
def open_catalog():
    return open_ops.build_catalog()


@router.get("/api/open/antigravity-models")
def open_antigravity_models():
    try:
        return {"models": agent_models.antigravity_models()}
    except (OSError, subprocess.SubprocessError) as e:
        # The cause alone: the launcher's toast already says "agy models failed".
        raise HTTPException(502, str(e)) from e


@router.get("/api/open/codex-models")
def open_codex_models():
    try:
        return {"models": agent_models.codex_models()}
    except (OSError, subprocess.SubprocessError) as e:
        raise HTTPException(502, str(e)) from e
