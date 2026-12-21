"""Settings endpoints: GET + PATCH the persisted settings block."""

import os
import re

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StrictInt

from periscope import config, updater
from periscope.editors import detect_editors
from periscope.store import get_accounts, get_settings, update_settings

router = APIRouter()


_VALID_LAYOUTS = ("sibling", "inline")
_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
# A Linear team key, as git_pr.linear_ticket_for reads one off a PR title.
_TEAM_KEY = re.compile(r"[A-Z][A-Z0-9]{1,9}")
# An effort as agy and Codex list them (`high`, `xhigh`, `none`); each CLI checks its own levels.
_AGENT_EFFORT = re.compile(r"[a-z]+")


@router.get("/api/settings")
def settings_get():
    # editors_available rides along so the modal populates its dropdown from
    # one request. It is derived (a scan of /Applications), never persisted —
    # an editor uninstalled since the setting was written just drops out.
    # version is read now too, so a checkout moved since boot shows as a
    # pending restart in the title row.
    return {"settings": get_settings(), "editors_available": detect_editors(), "version": updater.version()}


class SettingsPatch(BaseModel):
    # All fields optional. Pydantic's model_fields_set distinguishes
    # "not sent" from "sent as null"; null at the top level clears.
    worktree_layout_default: str | None = None
    worktree_layout_overrides: dict[str, str] | None = None
    cleanup_idle_days: int | None = None
    idle_close_weekdays: StrictInt | None = None  # StrictInt: a lax int reads `true` as 1
    bg_account: str | None = None
    spawn_account: str | None = None
    spawn_model: str | None = None
    spawn_effort: str | None = None
    spawn_agent: config.Agent | None = None
    spawn_agent_model: str | None = None
    spawn_agent_effort: str | None = None
    editor: str | None = None
    poke_at: str | None = None
    poke_grace_min: int | None = None
    repo_roots: list[str] | None = None
    linear_team_keys: list[str] | None = None


@router.patch("/api/settings")
def settings_patch(body: SettingsPatch):
    sent = body.model_fields_set
    patch: dict = {}

    if "worktree_layout_default" in sent:
        v = body.worktree_layout_default
        if v is None or v in _VALID_LAYOUTS:
            patch["worktree_layout_default"] = v
        else:
            raise HTTPException(400, f"worktree_layout_default must be one of {_VALID_LAYOUTS}")

    if "worktree_layout_overrides" in sent:
        overrides = body.worktree_layout_overrides
        if overrides is not None:
            # Validate values + normalize keys to realpath. `_resolve_layout`
            # looks up by realpath, so accepting a non-realpath'd key from
            # the modal would mean the override silently never matches.
            # Normalize on the way in.
            normalized: dict[str, str] = {}
            for repo, layout in overrides.items():
                if layout not in _VALID_LAYOUTS:
                    raise HTTPException(
                        400,
                        f"worktree_layout_overrides[{repo!r}] must be one of {_VALID_LAYOUTS}",
                    )
                normalized[os.path.realpath(repo)] = layout
            patch["worktree_layout_overrides"] = normalized
        else:
            patch["worktree_layout_overrides"] = None

    if "cleanup_idle_days" in sent:
        v = body.cleanup_idle_days
        if v is None or (isinstance(v, int) and v > 0):
            patch["cleanup_idle_days"] = v
        else:
            raise HTTPException(400, "cleanup_idle_days must be a positive integer")

    if "idle_close_weekdays" in sent:
        v = body.idle_close_weekdays
        if v is None or 1 <= v <= 30:
            patch["idle_close_weekdays"] = v
        else:
            raise HTTPException(400, f"idle_close_weekdays must be 1..30: {v!r}")

    if "bg_account" in sent:
        v = body.bg_account
        # Reject an unknown id rather than letting account_config_dir fail open
        # to the default: at the write boundary a typo'd id is a user error worth
        # reporting, and silently billing the wrong account is the one outcome
        # this whole feature exists to prevent.
        if v is None or any(a.get("id") == v for a in get_accounts()):
            patch["bg_account"] = v
        else:
            raise HTTPException(400, f"unknown account id {v!r}")

    if "spawn_account" in sent:
        v = body.spawn_account
        # Same write-boundary strictness as bg_account: a typo'd pin routing
        # EVERY future spawn to the fail-open default is the worst outcome.
        if v is None or any(a.get("id") == v for a in get_accounts()):
            patch["spawn_account"] = v
        else:
            raise HTTPException(400, f"unknown account id {v!r}")

    if "spawn_model" in sent:
        v = body.spawn_model
        # Character-set check only (config.model_env): Claude accepts aliases
        # and full ids alike and the list moves, but a value that fails the
        # check would fail OPEN to no override at every spawn — reject it here
        # where the user can see it. "auto" (launch_policy decides) and
        # "default" (no override) are stored LITERALLY: they are different
        # launches, and unset reads as "auto".
        if v is None or v in ("auto", "default") or config.model_env(v):
            patch["spawn_model"] = v
        else:
            raise HTTPException(400, f"spawn_model {v!r} is not a model id")
    if "spawn_effort" in sent:
        v = body.spawn_effort
        # "default" is stored literally, like spawn_model's: it is the pin's
        # explicit "leave effort to Claude", which keeps /effort usable.
        if v is None or v == "default" or config.effort_level(v):
            patch["spawn_effort"] = v
        else:
            raise HTTPException(400, f"spawn_effort {v!r} is not an effort level")

    if "spawn_agent" in sent:
        # Claude is stored as unset: every reader takes a set pin for another agent.
        agent = None if body.spawn_agent == "claude" else body.spawn_agent
        patch["spawn_agent"] = agent
        # The model and effort pins name one CLI's ids, which another agent refuses.
        if agent != get_settings().get("spawn_agent"):
            patch["spawn_agent_model"] = None
            patch["spawn_agent_effort"] = None
    if "spawn_agent_model" in sent:
        v = body.spawn_agent_model
        # The same character-set check as spawn_model: the id lands on the agent's command line.
        if v is None or v == "default" or config.model_env(v):
            patch["spawn_agent_model"] = v
        else:
            raise HTTPException(400, f"spawn_agent_model {v!r} is not a model id")
    if "spawn_agent_effort" in sent:
        v = body.spawn_agent_effort
        if v is None or v == "default" or _AGENT_EFFORT.fullmatch(v):
            patch["spawn_agent_effort"] = v
        else:
            raise HTTPException(400, f"spawn_agent_effort {v!r} is not an effort level")

    if "poke_at" in sent:
        v = body.poke_at
        # "" disables; null pops the key (back to the 08:00 default) — the two
        # cannot share a meaning because update_settings deletes null keys.
        if v is None or v == "" or _HHMM.match(v):
            patch["poke_at"] = v
        else:
            raise HTTPException(400, f"poke_at must be HH:MM (24h) or empty: {v!r}")

    if "poke_grace_min" in sent:
        v = body.poke_grace_min
        # Bounded so a typo cannot make the catch-up window span the day: past
        # ~90 min a late poke shortens the first work block instead of
        # helping it (periscope.poke), and 12h is already past any useful
        # value.
        if v is None or 1 <= v <= 720:
            patch["poke_grace_min"] = v
        else:
            raise HTTPException(400, f"poke_grace_min must be 1..720: {v!r}")

    if "repo_roots" in sent:
        v = body.repo_roots
        if v is None:
            patch["repo_roots"] = None
        else:
            # Reject a path that isn't a directory here, where the user can see
            # it: the scan silently skips missing roots, so a typo would read
            # as "periscope found nothing" with no further clue.
            roots: list[str] = []
            for raw in v:
                r = raw.strip()
                if not r:
                    continue
                r = r.rstrip("/") or "/"
                if not os.path.isdir(os.path.expanduser(r)):
                    raise HTTPException(400, f"repo root is not a directory: {r}")
                if r not in roots:
                    roots.append(r)
            patch["repo_roots"] = roots

    if "linear_team_keys" in sent:
        v = body.linear_team_keys
        if v is None:
            patch["linear_team_keys"] = None
        else:
            # Rejected here, where it's typed: a key that can't match drops every
            # derived chip with nothing on screen to say why.
            keys: list[str] = []
            for raw in v:
                k = raw.strip().upper()
                if not k:
                    continue
                if not _TEAM_KEY.fullmatch(k):
                    raise HTTPException(400, f"not a Linear team key: {raw!r}")
                if k not in keys:
                    keys.append(k)
            patch["linear_team_keys"] = keys

    if "editor" in sent:
        v = body.editor
        # Same reasoning as bg_account: validate at the write boundary. An app
        # name that isn't installed can never launch, so storing it would leave
        # a button that fails every time it is clicked.
        if v is None or v in detect_editors():
            patch["editor"] = v
        else:
            raise HTTPException(400, f"not an available editor: {v!r}")

    update_settings(patch)
    return {"ok": True, "settings": get_settings()}
