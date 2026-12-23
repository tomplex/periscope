"""state.json: persistent UI prefs, per-window annotations, command palette.

Single JSON file at $XDG_CONFIG_HOME/periscope/state.json (default
~/.config/periscope/state.json), mutated only by the server, under
threading.Lock, with atomic tempfile+rename writes.

Lock choice: threading.Lock (not asyncio.Lock). FastAPI runs sync `def`
endpoints on anyio's threadpool, so two concurrent /api/state polls
execute in parallel threads. asyncio.Lock only blocks coroutines.

Import-time side effect: `_STATE = _load_state()` runs on import, then
`_seed_commands_if_empty()` + `_channels_migration_v1()` run. Importing
periscope.store mutates ~/.config/periscope/state.json (creates it if
missing, runs migrations).

First-load is NOT cheap: on a fresh or v1 state file the v1→v2 migration
shells out to `tmux list-panes` plus per-session `git rev-parse`
subprocesses and blocks until they return. Import of this module is only
pure/fast once state.json is already at v2 (the migration's idempotency
check then bails before spawning anything).

## Accessor API

Callers should NOT touch `_STATE` directly. Instead use the typed
accessor functions below — each holds `_STATE_LOCK` internally and
schedules a `_write_state` on mutation. This avoids the dict-by-reference
landmine where `from periscope.store import _STATE` captures the dict
object, so monkeypatching `periscope.store._STATE` in a test doesn't
reach consumers that imported the name. The function-level API dodges
this by dispatching against the module each time.

Windows (per-pid annotations):
  - `get_window(pid) -> WindowAnnotation` — copy
  - `set_window_fields(pid, **fields)` — merge + persist
  - `set_window_fields_bulk(updates)` — batch under one lock + one write
  - `all_windows() -> dict[str, WindowAnnotation]` — full snapshot copy

UI prefs (free-form key/value):
  - `get_ui() -> dict` — copy
  - `update_ui(patch: dict)` — merge + persist; None values delete the key

Walls (usage.next_wall_spans):
  - `get_wall_spans() -> list[WallSpan]` — copy
  - `update_wall_spans(step)` — step under the lock, persist on change

Commands (palette):
  - `get_commands() -> list[Command]` — copy
  - `add_command(label, exec_cmd)` — append + persist
  - `update_command(label, *, exec_cmd=None, new_label=None) -> bool`
  - `delete_command(label) -> bool`
  - `reorder_commands(labels)` — reorder by label sequence

Full state read (rarely needed, mostly for /api/prefs):
  - `snapshot() -> dict` — deep copy of everything
"""

import json
import os
import shutil
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import NotRequired, TypedDict, cast

from periscope import config
from periscope.config import CLAUDE_EXEC, instance_file
from periscope.log import log


class SessionSetting(TypedDict):
    """A model/effort typed into a running pane from its header
    (POST /api/pane/session-setting). `claude_pid` is the process it applies
    to: a fresh claude in the same pane starts over, so window_view stops
    showing the value once the pid differs."""

    value: str
    claude_pid: int | None
    set_at: NotRequired[float]


class WindowAnnotation(TypedDict, total=False):
    """Per-pid annotations persisted in state.json under windows[pid]."""

    linked_pr: int
    linked_linear: str
    linked_linear_title: str
    linked_linear_status: str
    completed_at: int
    acked_at: int
    # When the pane entered needs-input (0 once it stops waiting), so a server
    # restart doesn't start a new episode for a pane still waiting.
    needs_since: int
    alias: str
    is_fork: bool  # phase 4: set on PR-review projects' claude window
    open_tabs: list  # [{"path": str, "line": int|None}], see periscope.tabs
    active_tab: str  # "file:<path>"; absent means "pane"
    # The name was chosen deliberately (typed in the rail, set by the pane via
    # set_name, or passed to spawn_claude) — narrator.is_name_pinned locks the
    # auto-rename out. Absent means unpinned; never stored as False.
    name_pinned: bool
    colour: str  # the user's tab colour, one of routes/prefs.TAB_COLOURS
    session_model: SessionSetting
    session_effort: SessionSetting


class Settings(TypedDict, total=False):
    """Per-host preferences. Persisted under state['settings']."""

    worktree_layout_default: str  # "sibling" | "inline"
    worktree_layout_overrides: dict[str, str]  # realpath -> "sibling" | "inline"
    cleanup_idle_days: int
    idle_close_weekdays: int  # 1-30; unset => idle close is off (periscope.idle_close)
    bg_account: str  # account id background commander jobs bill; unset => default
    spawn_account: str  # account id every unnamed spawn lands on; unset => launch_policy decides
    spawn_model: str  # "auto" | "default" | ANTHROPIC_MODEL value; unset => "auto" (launch_policy decides)
    spawn_effort: str  # "default" | config.EFFORT_LEVELS value; unset => "default" (no override)
    spawn_agent: config.Agent  # the non-Claude agent an unnamed open starts; unset => "claude" (never stored)
    spawn_agent_model: str  # model id of the pinned non-Claude agent; unset or "default" => its CLI's default
    spawn_agent_effort: str  # effort of the pinned non-Claude agent; unset or "default" => its CLI's default
    editor: str  # display name of a KNOWN_EDITORS entry; unset => no open-in-editor action
    poke_at: (
        str  # local HH:MM the session poke fires; unset => "08:00", "" => disabled (validated by PATCH /api/settings)
    )
    poke_grace_min: int  # minutes past poke_at a missed poke may still fire; unset => 90
    repo_roots: list[str]  # dirs scanned one level deep for repos, "~" allowed; unset => DEFAULT_REPO_ROOTS
    linear_team_keys: list[str]  # the only keys a branch or PR title names (THI-441); unset => git_pr's shape rule


class PokeEntry(TypedDict):
    """One account's most recent session poke (periscope.poke)."""

    date: str  # local YYYY-MM-DD — what "already poked today" reads
    at: int  # epoch of the poke
    resets_at: int | None  # the 5h session reset observed right after
    verified: bool  # resets_at landed within tolerance of at + 5h


class IdleCloseLog(TypedDict, total=False):
    """The last night that idle close ran."""

    date: str  # local YYYY-MM-DD
    at: int


class WallSpan(TypedDict):
    """A stretch every account was walled (usage.next_wall_spans)."""

    since: int  # epoch: the minute after the poll that first found the walls up
    until: float | None  # their reset; once gone, no later than the poll that found them gone
    holding: bool  # still up at the last poll


class Command(TypedDict):
    """A command-palette entry."""

    label: str
    exec: str


def _state_path() -> Path:
    # instance_file, not config_dir: a dev instance writes state-dev.json so it
    # can never revert prod's state (see config.instance_file).
    return instance_file("state.json")


MAIN_KEY_LITERAL = "__main__"
_MIGRATION_RAN_THIS_LOAD = False

_STATE_LOCK = threading.Lock()
_STATE_DEFAULTS: dict = {
    "version": 2,
    "ui": {},
    "windows": {},
    "commands": [],
    "projects": {},
    "workspaces": {},
    "settings": {},
    "poke_log": {},
    "idle_close_log": {},
}


def _seed_dev_state(path: Path) -> None:
    """One-time copy of prod's state.json into a fresh dev state file.

    Dev writes its own file (see config.instance_file), so without this a dev
    instance boots to an empty dashboard — no projects, no rail order. Copies
    only when the dev file is absent; after that the two diverge freely and
    dev never writes back. No-op outside dev."""
    if not config.DEV or path.exists():
        return
    prod = config.config_dir() / "state.json"
    if not prod.exists():
        return
    try:
        shutil.copyfile(prod, path)
        log.info("seeded %s from prod state.json", path.name)
    except OSError as e:
        log.warning("dev state seed failed (%s); starting empty", e)


def _load_state() -> dict:
    """Read state.json. On parse failure rename to .corrupt-<ts> and return
    defaults — the next save writes a fresh valid file."""
    global _MIGRATION_RAN_THIS_LOAD
    path = _state_path()
    _seed_dev_state(path)
    if not path.exists():
        data = json.loads(json.dumps(_STATE_DEFAULTS))
        data, _migrated = _migrate_v1_to_v2(data)
        _MIGRATION_RAN_THIS_LOAD = _MIGRATION_RAN_THIS_LOAD or _migrated
        return data
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        for k, v in _STATE_DEFAULTS.items():
            data.setdefault(k, json.loads(json.dumps(v)))
        data, _migrated = _migrate_v1_to_v2(data)
        # _migrated bubbles up via a module-level flag — see post-load
        # write in Step 5.
        _MIGRATION_RAN_THIS_LOAD = _MIGRATION_RAN_THIS_LOAD or _migrated
        return data
    except (json.JSONDecodeError, OSError) as e:
        corrupt = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
        try:
            path.rename(corrupt)
            log.warning("state.json unreadable (%s); renamed to %s", e, corrupt)
        except OSError:
            pass
        data = json.loads(json.dumps(_STATE_DEFAULTS))
        data, _migrated = _migrate_v1_to_v2(data)
        _MIGRATION_RAN_THIS_LOAD = _MIGRATION_RAN_THIS_LOAD or _migrated
        return data


def _migrate_v1_to_v2(data: dict) -> tuple[dict, bool]:
    """Bring a v1 state.json forward to v2.

    v2 introduces `projects[pinned_dir]` and `settings`. The migration
    walks live tmux sessions (via periscope.panes.list_windows) and
    auto-adopts each as a project pinned to its first window's git
    toplevel.

    Runs live subprocesses, one batch per session: a `tmux list-panes`
    up front, then `git rev-parse` invocations per session to resolve the
    pinned dir, repo, and base branch. On a fresh/v1 file this happens at
    module import time and blocks — see the module docstring.

    Two import-time wrinkles:

    1. `_load_state()` runs at module import time (see `_STATE = _load_state()`
       at module bottom). Importing `periscope.panes` at module top would
       force the panes module to fully load before this module's namespace
       is published — fragile if panes ever grows a transitive dependency
       on this module. Lazy import keeps the side-effect chain shallow.
    2. The migration runs ONCE per import. If state.json is already at
       v2, this is a no-op.

    Tmux sessions named literally `main` or `general` bind to the
    `__main__` sentinel rather than a regular `projects[<dir>]` row,
    preserving Tom's unpinned catch-all (see spec §"Main project").

    Returns (data, True) iff the migration actually populated projects
    (i.e. the input did not already have a populated projects block from
    a prior run).
    """
    # Idempotency: if `projects` already has any non-sentinel rows,
    # someone has already migrated. The `__main__` sentinel alone
    # doesn't count — we always want to walk tmux on a fresh file
    # to populate the regular projects.
    existing = data.get("projects") or {}
    if any(k != MAIN_KEY_LITERAL for k in existing):
        return data, False

    # Lazy imports — see docstring.
    from periscope.gitutil import resolve_repo_and_branch
    from periscope.panes import list_windows
    from periscope.tmux import _run

    projects: dict = data.get("projects") or {}

    # Always ensure the main sentinel exists, even if no live `main`/`general`
    # session is currently running.
    projects.setdefault(
        MAIN_KEY_LITERAL,
        {
            "name": "main",
            "tmux_session": "main",
            "repo": None,
            "pinned_repo": None,
            "created_at": 0,
            "archived_at": None,
            "base_branch": None,
        },
    )

    try:
        windows = list_windows()
    except Exception as e:
        log.warning("v2 migration: list_windows failed: %s; main-only state written", e)
        windows = []

    # Group by session, sort each by tmux window index ascending so the
    # tiebreaker is deterministic (see spec §Migration step 1).
    by_session: dict[str, list[dict]] = {}
    for w in windows:
        by_session.setdefault(w["session"], []).append(w)
    for ws in by_session.values():
        ws.sort(key=lambda w: w["index"])

    for session_name in sorted(by_session.keys()):
        # `main`/`general` always map to __main__; never created as a regular
        # project even if their window 1 happens to be in a git repo.
        if session_name in ("main", "general"):
            projects[MAIN_KEY_LITERAL]["tmux_session"] = session_name
            continue

        pinned_dir = None
        for w in by_session[session_name]:
            cwd = w.get("cwd") or ""
            if not cwd:
                continue
            code, toplevel = _run(["git", "-C", cwd, "rev-parse", "--show-toplevel"])
            if code == 0 and toplevel:
                pinned_dir = os.path.realpath(toplevel)
                break
        if pinned_dir is None:
            # Unmigratable — no window has a git toplevel. Frontend will
            # surface these as "unmanaged" and offer the adopt affordance.
            continue

        if pinned_dir in projects:
            existing_row = projects[pinned_dir]
            log.warning(
                "v2 migration: %r and %r both resolve to %r; keeping existing project %r",
                existing_row.get("tmux_session"),
                session_name,
                pinned_dir,
                existing_row.get("name"),
            )
            continue

        # repo + base_branch from the pinned dir (gitutil documents the
        # --git-common-dir worktree-vs-checkout reasoning). base_branch is
        # the worktree's branch when first observed — empty if detached.
        repo, branch = resolve_repo_and_branch(pinned_dir)

        projects[pinned_dir] = {
            "name": session_name,
            "tmux_session": session_name,
            "repo": repo,
            "pinned_repo": None,
            "created_at": int(time.time()),
            "archived_at": None,
            "base_branch": branch or None,
        }

    data["projects"] = projects
    data["settings"] = data.get("settings") or {}
    data["version"] = 2
    return data, True


def _write_state(data: dict) -> None:
    """Atomic write: tempfile + os.replace. Caller must hold _STATE_LOCK."""
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


_STATE: dict = _load_state()

# Persist the v2 migration result so subsequent imports skip the
# tmux-walk fast-path. `_MIGRATION_RAN_THIS_LOAD` is set by
# `_migrate_v1_to_v2` when it actually populated projects this
# import. Subsequent imports against a populated file don't hit this
# branch — the migration's "any non-sentinel project row?" check
# bails before doing work.
if _MIGRATION_RAN_THIS_LOAD:
    with _STATE_LOCK:
        _write_state(_STATE)


class Account(TypedDict, total=False):
    id: str  # stable key; "default" is the machine's ~/.claude login
    label: str  # shown in the launcher
    config_dir: str  # "" for the default account, else an absolute path


# The registry lives in state.json under "accounts". `config_dir` is the
# de-facto primary key: the Claude credential binds to the PATH, so changing it
# orphans that account's login. The default account is always present.
_DEFAULT_ACCOUNT: Account = {"id": "default", "label": "A", "config_dir": ""}


def _initial_accounts() -> list[Account]:
    """The registry a state file with none gets: the default account, plus
    ~/.claude-b when that dir exists — the second account machines set up by
    hand before the registry was stored (docs/second-account-setup.md)."""
    accts: list[Account] = [cast(Account, dict(_DEFAULT_ACCOUNT))]
    b = Path.home() / ".claude-b"
    if b.is_dir():
        accts.append({"id": "b", "label": "B", "config_dir": str(b)})
    return accts


def seed_accounts_if_missing() -> None:
    """Persist `_initial_accounts()` when state.json has no registry. Called
    from the app lifespan, NOT at import: pytest imports this module during
    collection, before any fixture redirects XDG_CONFIG_HOME, so an
    import-time write lands in the developer's real prod state.json."""
    with _STATE_LOCK:
        if "accounts" not in _STATE:
            _STATE["accounts"] = _initial_accounts()
            _write_state(_STATE)


def get_accounts() -> list[Account]:
    """Snapshot of the account registry (copies of each entry)."""
    with _STATE_LOCK:
        accts = _STATE.get("accounts") or [_DEFAULT_ACCOUNT]
        return [cast(Account, dict(a)) for a in accts]


def account_config_dir(account_id: str | None) -> str:
    """CLAUDE_CONFIG_DIR for an account id, or "" for the default account.

    Fails OPEN to the default account on an unknown id: an unknown id is a
    periscope bug, and the default is the one account guaranteed to be logged
    in. A pane that fails to authenticate is recoverable; one silently billing
    the wrong subscription is not.
    """
    if not account_id or account_id == "default":
        return ""
    for a in get_accounts():
        if a.get("id") == account_id:
            return a.get("config_dir", "")
    return ""


def account_email(account_id: str | None) -> str | None:
    """The email the account is logged in with, from its `.claude.json` (`~/.claude.json` for the
    default account), or None, with a warning, when the file has none or cannot be read."""
    path = Path(account_config_dir(account_id) or Path.home()) / ".claude.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        log.warning("account_email: cannot read %s: %s", path, e)
        return None
    email = (data.get("oauthAccount") or {}).get("emailAddress")
    if not email:
        log.warning("account_email: no oauthAccount.emailAddress in %s", path)
    return email or None


_DEFAULT_COMMANDS = [
    # Seeded entry. The `_channels_migration_v1` rewriter below upgrades
    # any pre-existing user state's `"exec": "claude"` to the channels-
    # enabled form; this default matches that post-migration value so a
    # fresh state.json doesn't need a no-op migration pass on first load.
    {"label": "claude", "exec": CLAUDE_EXEC},
    {"label": "shell", "exec": ""},
    {"label": "vim", "exec": "vim"},
]


def _seed_commands_if_empty() -> None:
    """If `commands` is empty, seed the three legacy defaults so the
    new-window tile keeps working."""
    with _STATE_LOCK:
        if not _STATE["commands"]:
            _STATE["commands"] = [dict(c) for c in _DEFAULT_COMMANDS]
            _write_state(_STATE)


_seed_commands_if_empty()


def _channels_migration_v1() -> None:
    """One-shot: rewrite seeded `claude` exec entries to include the
    dev-channels flag. Idempotent — gated by `channels_migration_v1_done`."""
    with _STATE_LOCK:
        if _STATE.get("channels_migration_v1_done"):
            return
        for cmd in _STATE.get("commands", []):
            if cmd.get("exec") == "claude":
                cmd["exec"] = CLAUDE_EXEC
        _STATE["channels_migration_v1_done"] = True
        _write_state(_STATE)


_channels_migration_v1()


# === Migration flags ======================================================
# One-shot migrations persist a "done" flag here so they fire exactly once.
# Same persist idiom as _channels_migration_v1 above.


def is_single_session_migration_done() -> bool:
    with _STATE_LOCK:
        return bool(_STATE.get("migrations", {}).get("single_session_done"))


def mark_single_session_migration_done() -> None:
    with _STATE_LOCK:
        _STATE.setdefault("migrations", {})["single_session_done"] = True
        _write_state(_STATE)


# === Typed accessors ======================================================
# Every accessor holds _STATE_LOCK internally. Mutations call _write_state
# before releasing the lock. Read accessors return COPIES so callers can't
# mutate the cache by accident.


def get_window(pid: str) -> WindowAnnotation:
    """Return a copy of windows[pid], or an empty dict if unknown."""
    with _STATE_LOCK:
        return cast(WindowAnnotation, dict(_STATE.get("windows", {}).get(pid, {})))


def set_window_fields(pid: str, **fields) -> None:
    """Merge `fields` into windows[pid] and persist. Keys with `None`
    value are removed (symmetric with `update_ui`)."""
    with _STATE_LOCK:
        wblock = _STATE.setdefault("windows", {})
        entry = wblock.setdefault(pid, {})
        for k, v in fields.items():
            if v is None:
                entry.pop(k, None)
            else:
                entry[k] = v
        _write_state(_STATE)


def set_window_fields_bulk(updates: dict[str, dict]) -> int:
    """Apply many per-pid field updates under one lock + one write.

    `updates[pid]` is a dict of fields to merge into windows[pid].
    Returns the number of pids whose state changed (skipped writes when
    the new values match what's already persisted).

    Used by /api/state's batched stamp persistence — single lock
    acquisition per poll across every pane.
    """
    if not updates:
        return 0
    with _STATE_LOCK:
        wblock = _STATE.setdefault("windows", {})
        dirty = 0
        for pid, fields in updates.items():
            entry = wblock.setdefault(pid, {})
            changed = False
            for k, v in fields.items():
                if entry.get(k) != v:
                    entry[k] = v
                    changed = True
            if changed:
                dirty += 1
        if dirty:
            _write_state(_STATE)
        return dirty


def delete_window(pid: str) -> bool:
    """Remove windows[pid]. Returns True if it existed."""
    with _STATE_LOCK:
        wblock = _STATE.setdefault("windows", {})
        if pid not in wblock:
            return False
        del wblock[pid]
        _write_state(_STATE)
        return True


def all_windows() -> dict[str, WindowAnnotation]:
    """Snapshot of all window annotations (copies of each)."""
    with _STATE_LOCK:
        return {pid: cast(WindowAnnotation, dict(ann)) for pid, ann in _STATE.get("windows", {}).items()}


def get_ui() -> dict:
    """Return a copy of the ui prefs dict."""
    with _STATE_LOCK:
        return dict(_STATE.get("ui", {}))


def update_ui(patch: dict, writer: str = "", first_of_day: tuple[str, ...] = ()) -> None:
    """Merge `patch` into ui and persist. Keys with `None` value are removed.
    `writer` labels the caller in the track_order change log. `first_of_day`
    names keys holding a local "YYYY-MM-DDTHH:MM" whose stored value stands
    against a later one from the same day; checked under the lock, so two
    windows writing at once can't both see the day unnoted."""
    with _STATE_LOCK:
        ui = _STATE.setdefault("ui", {})
        # Diagnostic: tracks jump to the bottom of the rail with no user action,
        # and no reading of the writers explains it — catch the write in the act.
        if "track_order" in patch and patch["track_order"] != ui.get("track_order"):
            log.info("track_order change by %s: %s -> %s", writer or "?", ui.get("track_order"), patch["track_order"])
        for k, v in patch.items():
            old = ui.get(k)
            if v is None:
                ui.pop(k, None)
            elif not (k in first_of_day and isinstance(old, str) and old[:10] == v[:10] and old <= v):
                ui[k] = v
        _write_state(_STATE)


def get_settings() -> Settings:
    """Snapshot of the settings block."""
    with _STATE_LOCK:
        # Deep-ish copy: shallow-copy the top-level + deep-copy the
        # worktree_layout_overrides dict so callers can't mutate state
        # by reference.
        raw = _STATE.get("settings", {})
        return {
            **raw,
            "worktree_layout_overrides": dict(raw.get("worktree_layout_overrides", {}) or {}),
        }  # type: ignore[return-value]


def linear_team_keys() -> frozenset[str]:
    """settings.linear_team_keys in the shape git_pr.linear_ticket_fields takes:
    the only keys a branch or PR title names (THI-441); empty => the shape rule."""
    return frozenset(get_settings().get("linear_team_keys") or ())


def update_settings(patch: dict) -> None:
    """Merge `patch` into settings and persist. `worktree_layout_overrides`
    is replaced wholesale rather than merged (consumers always send the
    full override map). Keys with None value at the top level are removed.
    """
    with _STATE_LOCK:
        cur = _STATE.setdefault("settings", {})
        for k, v in patch.items():
            if v is None:
                cur.pop(k, None)
            else:
                cur[k] = v
        _write_state(_STATE)


DEFAULT_REPO_ROOTS = ("~/dev",)


def repo_roots() -> list[str]:
    """settings.repo_roots with `~` expanded. Stored as typed so the modal
    shows `~/dev` back and state.json survives a different $HOME."""
    with _STATE_LOCK:
        roots = _STATE.get("settings", {}).get("repo_roots")
    if roots is None:
        roots = list(DEFAULT_REPO_ROOTS)
    return [os.path.expanduser(r) for r in roots]


def get_poke_log() -> dict[str, PokeEntry]:
    """Snapshot of state['poke_log'] (copies of each entry). `.get` because a
    state file written before the key existed loads without it."""
    with _STATE_LOCK:
        return {k: cast(PokeEntry, dict(v)) for k, v in (_STATE.get("poke_log") or {}).items()}


def record_poke(account_id: str, entry: PokeEntry) -> None:
    with _STATE_LOCK:
        _STATE.setdefault("poke_log", {})[account_id] = dict(entry)
        _write_state(_STATE)


def get_idle_close_log() -> IdleCloseLog:
    """`.get` because a state file written before the key existed loads without it."""
    with _STATE_LOCK:
        return cast(IdleCloseLog, dict(_STATE.get("idle_close_log") or {}))


def record_idle_close(entry: IdleCloseLog) -> None:
    with _STATE_LOCK:
        _STATE["idle_close_log"] = dict(entry)
        _write_state(_STATE)


def get_wall_spans() -> list[WallSpan]:
    """Snapshot of state['wall_spans'] (copies of each span)."""
    with _STATE_LOCK:
        return [cast(WallSpan, dict(s)) for s in _STATE.get("wall_spans") or []]


def update_wall_spans(step: Callable[[list[WallSpan]], list[WallSpan]]) -> list[WallSpan]:
    """Apply `step` to the walls' stretches under the lock, since two
    /api/state polls run in parallel threads, and return the result. Persisted
    so a restart keeps the day's stretches; written only when `step` changed
    them, since it runs on every poll."""
    with _STATE_LOCK:
        old = [cast(WallSpan, dict(s)) for s in _STATE.get("wall_spans") or []]
        new = step([cast(WallSpan, dict(s)) for s in old])
        if new != old:
            _STATE["wall_spans"] = [dict(s) for s in new]
            _write_state(_STATE)
        return [cast(WallSpan, dict(s)) for s in new]


def get_commands() -> list[Command]:
    """Snapshot of the command palette (copies of each entry)."""
    with _STATE_LOCK:
        return [cast(Command, dict(c)) for c in _STATE.get("commands", [])]


def add_command(label: str, exec_cmd: str) -> Command:
    """Append a new {label, exec} entry and persist. Returns a copy of it."""
    with _STATE_LOCK:
        cmds = _STATE.setdefault("commands", [])
        new: Command = {"label": label, "exec": exec_cmd}
        cmds.append(dict(new))
        _write_state(_STATE)
        return cast(Command, dict(new))


def update_command(
    label: str,
    *,
    exec_cmd: str | None = None,
    new_label: str | None = None,
) -> bool:
    """Update the command with matching `label`. Returns True if found."""
    with _STATE_LOCK:
        for cmd in _STATE.get("commands", []):
            if cmd.get("label") == label:
                if exec_cmd is not None:
                    cmd["exec"] = exec_cmd
                if new_label is not None:
                    cmd["label"] = new_label
                _write_state(_STATE)
                return True
        return False


def delete_command(label: str) -> bool:
    """Remove the command with matching `label`. Returns True if found."""
    with _STATE_LOCK:
        cmds = _STATE.get("commands", [])
        for i, cmd in enumerate(cmds):
            if cmd.get("label") == label:
                del cmds[i]
                _write_state(_STATE)
                return True
        return False


def reorder_commands(labels: list[str]) -> None:
    """Reorder commands by the given label sequence. Labels not in the
    given list keep their relative order at the end."""
    with _STATE_LOCK:
        cmds = _STATE.get("commands", [])
        index = {c["label"]: c for c in cmds}
        listed = [index[label] for label in labels if label in index]
        leftover = [c for c in cmds if c["label"] not in set(labels)]
        _STATE["commands"] = listed + leftover
        _write_state(_STATE)


def snapshot() -> dict:
    """Deep copy of the full state. Used by GET /api/prefs."""
    with _STATE_LOCK:
        return json.loads(json.dumps(_STATE))
