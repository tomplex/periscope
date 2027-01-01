"""GET /api/state — the main dashboard poll endpoint.
POST /api/select — ask the dashboard to select a pane; it rides the next state blobs.

Fan-out + assembly: list_windows, then build_window_view per pane
(in periscope.window_view), then batched stamp persistence + resume GC.

Polled every 3s from the browser; everything underneath is cached on
its own clock, so this handler is mostly orchestration.
"""

import contextvars
import dataclasses
import time
from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter
from pydantic import BaseModel, Field

from periscope import (
    agent_processes,
    forks,
    resources,
    session_status,
    state_hub,
    store,
    tmux,
    tmux_persist,
    turns,
    updater,
    usage,
)
from periscope.activity import pane_status_lines
from periscope.agent_processes import process_snapshot
from periscope.channels import _channel_gc
from periscope.panes import (
    all_pane_ids,
    list_windows,
    update_focus_from_windows,
)
from periscope.pids import _attach_git_then_resolve_pids
from periscope.projects import all_projects
from periscope.store import get_settings, set_window_fields_bulk
from periscope.tmux import server_status as tmux_server_status
from periscope.usage import (
    annotate_cost_pressure,
    cached_antigravity_usage,
    cached_claude_usage,
    cached_plan_usage,
)
from periscope.window_view import build_window_view

router = APIRouter()

# The last select request from another app (POST /api/select). It rides every
# blob; each tab applies a request once, while it is fresh (static/src/select.js).
_select: dict | None = None


def _safe_build(w: dict, now_ts: int) -> tuple[dict, tuple[str, int, int, int] | None]:
    """Per-worker exception isolation for the parallel fan-out.

    build_window_view already catches capture()/parse_pane() failures, but the
    git / PR / affiliation calls run outside that guard. In executor.map
    one worker raising would re-raise on the join and 500 the whole /api/state
    response. Convert any per-pane exception into an error view so one bad pane
    can't sink the board.
    """
    try:
        return build_window_view(w, now_ts)
    except Exception as e:
        target = f"{w['session']}:{w['index']}"
        return (
            {**w, "target": target, "state": "error", "agent": None, "error": str(e)},
            None,
        )


# Every reader in one poll gets the list-panes rows its list_windows read
# and the one ps table it took, however long it runs; a poll running
# alongside it (the hub and a REST poll) pins its own.
@tmux.pinned_snapshot()
@agent_processes.pinned_snapshot()
def build_state() -> dict:
    """Assemble the full dashboard state blob.

    The body of GET /api/state, lifted out so the state hub's broadcast loop
    (periscope.state_hub) can compute the same blob on the server's own clock
    and push it over /ws/state. Blocking (tmux subprocess + 32-thread capture
    fan-out); callers off the event loop run it in an executor. Concurrent
    execution is already tolerated — multiple browser tabs hit /api/state at
    once today — so the hub running it alongside a REST poll adds no new race.
    """
    started = time.monotonic()
    # Wall-clock start, for _channel_gc and resume GC below: a pane created
    # after this but before the poll's pinned pane rows are read must not look
    # older than it is.
    poll_started_at = time.time()
    windows = list_windows()
    # Skip the extra fork on normal polls: any live window already proves the
    # server is up. Only an empty list probes whether the server actually died
    # (versus 0 user windows or a transient tmux/binary error).
    tmux_running = bool(windows) or tmux_server_status() != "stopped"
    update_focus_from_windows(windows)
    listed = time.monotonic()
    _attach_git_then_resolve_pids(windows, full_roster=True)
    now_ts = int(time.time())
    # The poll's pinned table: the fan-out's process readers and measure
    # below all read this one.
    snapshot = process_snapshot()
    resolved = time.monotonic()

    # Parallel fan-out: capture()+parse per pane is the only per-poll
    # subprocess and dominates wall-clock. The serial git-warm + pid mint
    # above (_attach_git_then_resolve_pids — writes state.json + tmux options)
    # is NOT thread-safe and stays before this pool; the stamp write below
    # stays single-threaded after the join. executor.map preserves input
    # order, so `result` matches `windows`. _safe_build isolates any per-pane
    # exception (capture, git, affiliation) into an error view. Each worker
    # runs in a copy of this context, which carries the pinned snapshots.
    if windows:
        context = contextvars.copy_context()
        with ThreadPoolExecutor(max_workers=min(32, len(windows))) as pool:
            built = list(pool.map(lambda w: context.copy().run(_safe_build, w, now_ts), windows))
    else:
        built = []

    result = [view for view, _ in built]
    annotate_cost_pressure(result)
    viewed = time.monotonic()

    # Memory and CPU per group. Each row's pane_pid roots its pane's group;
    # None when the snapshot failed.
    measured = resources.measure(snapshot, {v["pane_id"]: int(v["pane_pid"]) for v in result if v.get("pane_pid")})
    for view in result:
        view["res"] = measured.panes.get(view["pane_id"]) if measured else None

    # Narrator status merge: ONE bulk read here, NOT per-pane inside
    # build_window_view — the 32-thread fan-out would serialize on
    # activity._LOCK. status_at lets the UI dim stale lines.
    statuses = pane_status_lines()
    if statuses:
        for view in result:
            s = statuses.get(view.get("pane_id") or "")
            if s:
                view["status_line"], view["status_at"], rail = s
                # Absent-key contract (same as status_line): rows generated
                # before the rail column, or with model-rejected rails, send
                # nothing and the UI falls back to status_line.
                if rail:
                    view["status_rail"] = rail

    stamp_updates: list[tuple[str, int, int, int]] = [stamp for _, stamp in built if stamp is not None]

    # GC against ALL live panes, not the active-pane-per-window set `windows`
    # carries — otherwise a split window's background Claude pane has its alerts
    # dropped every poll. Skip entirely on an empty result (a tmux hiccup must
    # not wipe every pane's alerts). live_panes is as old as the poll (its
    # pinned pane rows); poll_started_at lets the GC spare a pane created
    # after that but before this point.
    live_panes = all_pane_ids()
    if live_panes:
        _channel_gc(live_panes, int(poll_started_at))

    # Batched stamp persistence: single lock + single write across every
    # pane in this poll. set_window_fields_bulk skips the write when no
    # field actually changed.
    set_window_fields_bulk(
        {
            pid: {"completed_at": completed, "acked_at": acked, "needs_since": needs}
            for pid, completed, acked, needs in stamp_updates
        }
    )

    live_targets = {f"{w['session']}:{w['index']}" for w in windows}
    turns.gc_resuming(live_targets, poll_started_at)

    # Map session→pinned_dir for the frontend's "unmanaged tmux session"
    # detection: any session that appears in `windows` but isn't owned by
    # any non-archived project gets the adopt affordance.
    projects = all_projects()
    projects_view = [{"pinned_dir": k, **v} for k, v in projects.items() if not v.get("archived_at")]

    from periscope.workspaces import all_workspaces

    workspaces_view = [v for v in all_workspaces().values() if not v.get("archived_at")]

    # Track registry rows (non-archived), so the rail can render EMPTY goal
    # tracks — live windows alone can't surface a track with no tabs yet, and
    # a freshly created track must be visible to receive its first tab.
    from periscope.activity import all_tracks

    tracks_view = [
        {"id": t["id"], "name": t["name"], "repo": t["repo"]} for t in all_tracks() if not t.get("archived_at")
    ]

    # Alerts ride the state blob so the dashboard has one transport and one
    # clock — notify() kicks the hub, so a need_human surfaces immediately.
    # Reuses `windows` above rather than re-running the tmux fan-out.
    from periscope.channels import recent_alerts

    stored = time.monotonic()
    walls = usage.walls()
    usage_plan = cached_plan_usage()
    has_live_plan = any(a["available"] for a in usage_plan.values())
    blob = {
        "windows": result,
        "projects": projects_view,
        "workspaces": workspaces_view,
        "tracks": tracks_view,
        "alerts": recent_alerts(windows),
        "ts": int(time.time()),
        # The pill shows this estimate only while no account has live meters,
        # and it costs a read of every recent transcript.
        "usage": {"available": False} if has_live_plan else cached_claude_usage(),
        "usage_plan": usage_plan,
        # Google quota from `agy usage`: its own key, because everything that
        # reads usage_plan (routing, alerts, the mascot) treats it as Claude accounts.
        "usage_antigravity": cached_antigravity_usage(),
        # Rides the poll (not /api/settings) so the header chip and the
        # launcher's seed stay fresh without a second fetch path.
        "spawn_account": store.get_settings().get("spawn_account"),
        "spawn_model": store.get_settings().get("spawn_model"),
        "spawn_effort": store.get_settings().get("spawn_effort"),
        "spawn_agent": store.get_settings().get("spawn_agent"),
        "spawn_agent_model": store.get_settings().get("spawn_agent_model"),
        "spawn_agent_effort": store.get_settings().get("spawn_agent_effort"),
        # The chooser's current answer — what an unnamed spawn would get right
        # now. Computed from the cache (never blocks) on every poll so the
        # header chip and the launcher's preselect track the meters.
        "launch_default": dataclasses.asdict(usage.choose_launch()),
        # Whether no account can take an unnamed launch, and until when
        # (launch_policy.walls): the critter is out of usage on it.
        "walls": walls,
        # The registry minus config dirs. Every account-naming surface reads
        # this, and hides itself when it holds a single account.
        "accounts": [{"id": a["id"], "label": a.get("label") or a["id"]} for a in store.get_accounts() if a.get("id")],
        # current account id -> where the rail's move chip sends a pane on it.
        "move_targets": usage.move_targets(),
        # Each account's most recent session poke; the pill tooltip shows it.
        "poke": store.get_poke_log(),
        "update": updater.summary(),
        # The agents a pane can run: the launcher and the ⌘K omnibox offer only these.
        "installed_agents": session_status.installed_agents(),
        # The rail gates its open-in-editor action on this. Read from settings
        # rather than re-scanning /Applications every poll — detection is only
        # needed at the Settings write boundary, which already validates it.
        "editor": (get_settings().get("editor") or ""),
        # The terminal links a Linear ticket by these keys, as git_pr reads a branch.
        "linear_team_keys": get_settings().get("linear_team_keys") or [],
        # server / webview / panes / elsewhere / machine (resources.measure);
        # the header pill and its popover.
        "resources": measured.totals if measured else None,
        # A pane another app asked the UI to select ({pid, at} in epoch ms), or None.
        "select": _select,
        # False only when tmux explicitly reports no server running; lets the
        # dashboard offer one-click restore after a server death.
        "tmux_running": tmux_running,
        "tmux_last_save_at": tmux_persist.last_save_at() if not tmux_running else None,
    }
    done = time.monotonic()
    forks.record_build(
        done - started,
        {
            "window list": listed - started,
            "git and pids": resolved - listed,
            "pane views": viewed - resolved,
            "stores": stored - viewed,
            "usage and settings": done - stored,
        },
    )
    # What this poll cost and how often the hub pushes one (forks.py) — the
    # resource popover's last line.
    blob["build_stats"] = forks.build_stats()
    return blob


@router.get("/api/state")
def state():
    return build_state()


class SelectBody(BaseModel):
    pid: str = Field(min_length=1)


@router.post("/api/select")
def select(body: SelectBody):
    """Ask every open tab to select the pane `pid`. A new request replaces the old one."""
    global _select
    _select = {"pid": body.pid, "at": int(time.time() * 1000)}
    state_hub.kick()  # push it now, not on the next tick
    return {"ok": True}
