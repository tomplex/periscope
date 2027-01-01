"""Per-window view assembly for /api/state.

`build_window_view(w, now_ts)` is the per-pane assembly function
extracted from routes/state.py. It mutates panes._completed_at and
panes._prev_state as part of the done-vs-idle edge detection — that's
intentional (the route would do the same mutations inline) and
documented here so callers don't expect it to be pure.

Returns `(view_dict, stamp_update | None)`. The view_dict goes straight
into the /api/state response payload; stamp_update is a `(pid, completed,
acked, needs_since)` tuple when the state.json entry needs writing. The route
batches stamp_updates across all panes and writes them under one
_STATE_LOCK acquisition for efficiency.
"""

import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from periscope import activity, session_status
from periscope.agent_processes import agent_process_for_pane
from periscope.channels import channel_state_for
from periscope.codex_sessions import codex_home
from periscope.codex_state import reconcile_codex_state, rollout_edge_for
from periscope.config import MEM_BAD_MB, MEM_WARN_AGE_S, MEM_WARN_MB
from periscope.cost_pressure import context_window_for_display_model
from periscope.git_pr import (
    cached_git_state,
    cached_linked_pr_state,
    cached_pr_state,
    linear_ticket_fields,
)
from periscope.log import log
from periscope.panes import (
    antigravity_state,
    clear_agent_state_transition,
    forget_agent,
    needs_since_for,
    parse_pane,
    recency_stamps_for,
    record_agent_state_transition,
    record_state_transition,
    smooth_parsed,
)
from periscope.session_status import claude_proc_for, session_state_for
from periscope.store import SessionSetting, get_accounts, get_window, linear_team_keys
from periscope.tmux import capture
from periscope.tracks import resolve_track_for_window, track_kind, track_label
from periscope.turns import last_reply_for_session, pending_question_for_session, session_id_for_pane
from periscope.worktrees import affiliation

# Cache of the parsed-pane dict, keyed by (target, pane_id). Skips
# capture()+parse_pane()+smoothing on a poll when tmux reports no new output
# (window_activity unchanged) AND the cached state is quiet (idle/shell) — the
# only states where re-running smoothing / record_state_transition would be a
# no-op. Working/needs-input/error panes are never skipped. Keying on pane_id
# (not just target) avoids serving a stale parse if a closed window's
# session:index is reused by a new pane whose activity coincidentally matches.
# Bounded by pane count; stale entries for closed panes are harmless. Cleared
# between tests.
#
# Known minor staleness: a Claude pane that exits to a shell and then goes
# silent can stay cached as agent="claude"/idle until its next output (the
# 120s smooth_agent expiry only fires on a recapture). The card still
# shows idle; only the agent coloring lags. Accepted — the next real
# output recaptures and corrects it.
_view_cache: dict[tuple[str, str], dict] = {}

_QUIET_STATES = ("idle", "shell")
CODEX_UNKNOWN_GRACE_S = 5
_TRUSTED_CODEX_BINDING_EVIDENCE = frozenset({"resume-explicit", "rollout-fallback", "launch-explicit"})


@dataclass(frozen=True)
class _CodexObservation:
    state: str
    session_id: str
    turn_id: str


# pane id -> (last valid observation, observed_at).  This is render-only
# hysteresis.  The causal completion baseline lives in panes and is updated
# only for valid observations.
_codex_last_valid: dict[str, tuple[_CodexObservation, int]] = {}
_codex_pid_panes: dict[str, str] = {}


def _codex_observation(pane_id: str, codex_live: bool | None) -> _CodexObservation | None:
    """Resolve a trusted binding and rollout edge for one live Codex pane."""
    if codex_live is not True:
        return None
    binding = activity.get_agent_session(pane_id)
    if (
        binding is None
        or binding.provider != "codex"
        or binding.evidence not in _TRUSTED_CODEX_BINDING_EVIDENCE
        or not binding.session_path
    ):
        return None
    sessions_root = codex_home() / "sessions"
    edge = rollout_edge_for(
        Path(binding.session_path),
        session_id=binding.session_id,
        sessions_root=sessions_root,
    )
    reconciled = reconcile_codex_state(
        session_id=binding.session_id,
        process="live",
        rollout_edge=edge,
    )
    if reconciled is None or reconciled.state not in {"working", "idle"} or edge is None:
        return None
    return _CodexObservation(reconciled.state, binding.session_id, edge.turn_id)


def _apply_codex_state(
    parsed: dict,
    *,
    pane_id: str,
    pid: str,
    target: str,
    codex_live: bool | None,
    now_ts: int,
) -> bool:
    """Apply structured Codex state; return whether it was a valid opinion."""
    prior_pane = _codex_pid_panes.get(pid)
    if prior_pane is not None and prior_pane != pane_id:
        clear_agent_state_transition(pid)
        _codex_last_valid.pop(prior_pane, None)
    if pid:
        _codex_pid_panes[pid] = pane_id
    observation = _codex_observation(pane_id, codex_live)
    if observation is not None:
        parsed.update(
            state=observation.state,
            needs_input=False,
            asked_question=False,
            question=None,
            waiting_for=None,
        )
        record_agent_state_transition(
            pid,
            target,
            provider="codex",
            session_id=observation.session_id,
            turn_id=observation.turn_id,
            state=observation.state,
            now_ts=now_ts,
        )
        _codex_last_valid[pane_id] = (observation, now_ts)
        return True

    # Unknown has no transition opinion.  Briefly retain the last valid render
    # to avoid flicker, then make uncertainty explicit without manufacturing
    # idle/done.
    last = _codex_last_valid.get(pane_id)
    if last and now_ts - last[1] <= CODEX_UNKNOWN_GRACE_S:
        parsed["state"] = last[0].state
    else:
        parsed["state"] = "unknown"
    parsed.update(needs_input=False, asked_question=False, question=None, waiting_for=None)
    return False


# One account scan per POLL, not per window. `pane_config_dirs` forks one `ps
# eww` over every candidate claude (the process table is the poll's shared
# snapshot); build_window_view runs across ~20 windows on a 32-thread fan-out,
# so per-window would be dozens of forks a poll. Same TTL-snapshot-plus-lock
# shape as agent_processes.process_snapshot — without the lock the fan-out's
# cold start stampedes 32 concurrent scans instead of 31 waiting on the
# first. The cost is the fork itself, not the number of processes probed,
# and that lands on the /api/state hot path, where up to 32 fan-out threads
# block on it. A long TTL is safe because the data is immutable: a process's
# environment cannot change after exec, so a pane's account is fixed for the
# life of its Claude. Only a NEW process changes the mapping, and a new pane
# waiting one interval for its chip is harmless.
_ACCOUNTS_TTL_S = 15.0
_pane_accounts_lock = threading.Lock()
_pane_accounts_cache: tuple[float, dict[str, str], dict[str, str], dict[str, str]] | None = None


def _pane_env_labels() -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    """(accounts, profiles, launch efforts), each tmux pane id -> label for
    panes NOT on the default. The effort comes off argv rather than env
    (session_status.pane_efforts) but is just as immutable for a process's
    lifetime, so it shares the scan's cache. Both come off the same live-process env scan, under one lock: they
    share a `ps eww` snapshot downstream, and two separately-locked callers
    would each pay the stampede this lock exists to prevent.

    Derived live via `session_status.pane_config_dirs` / `pane_profiles` —
    reused rather than reimplemented because they encode the `ps eww` trap
    (command and environment are concatenated with no delimiter, so a naive
    regex matches the variable NAME appearing inside some other process's
    command text).

    Never persisted. tmux recycles pane ids across a server restart, so a stored
    pane->account row would eventually be inherited by an unrelated later pane
    and mislabel which subscription it bills; the process environment is the one
    reading that cannot go stale.

    A config dir no registry entry claims reports "unknown", not the default:
    such a pane demonstrably is NOT on the default account (whose config_dir is
    ""), and reporting default would hide the chip — asserting the opposite of
    what is true, which is the exact mislabel the chip exists to prevent. The
    profile needs no such mapping: its env value IS the profile id.
    """
    global _pane_accounts_cache
    now = time.time()
    with _pane_accounts_lock:
        cached = _pane_accounts_cache
        if cached is not None and now - cached[0] < _ACCOUNTS_TTL_S:
            return cached[1], cached[2], cached[3]
        by_dir: dict[str, str] = {}
        for a in get_accounts():
            cfg, aid = a.get("config_dir"), a.get("id")
            if cfg and aid:
                by_dir[cfg] = aid
        accounts = {pane_id: by_dir.get(cfg, "unknown") for pane_id, cfg in session_status.pane_config_dirs().items()}
        profiles = dict(session_status.pane_profiles())
        efforts = dict(session_status.pane_efforts())
        _pane_accounts_cache = (now, accounts, profiles, efforts)
        return accounts, profiles, efforts


def mem_signal(proc: dict | None) -> dict | None:
    """Cycle-hint for a claude process, from claude_proc_for's stats dict:
    "bad" at ≥MEM_BAD_MB of footprint, "warn" at ≥MEM_WARN_MB or
    ≥MEM_WARN_AGE_S, None otherwise — None renders nothing, so a healthy pane
    costs no rail space. `trigger` says which limit tripped, so the chip leads
    with it. Policy (the config thresholds) lives here;
    measurement in session_status and resources."""
    if not proc:
        return None
    mb, age = proc["mem_mb"], proc["age_s"]
    if mb >= MEM_WARN_MB:
        trigger = "mem"
    elif age >= MEM_WARN_AGE_S:
        trigger = "age"
    else:
        return None
    tier = "bad" if mb >= MEM_BAD_MB else "warn"
    return {"tier": tier, "trigger": trigger, "gb": round(mb / 1024, 1), "age_s": age}


# How far before needs_since the request's own row can be stamped. The hook
# runs just before the dialog renders, but needs_since is when periscope first
# SAW the wait: now_ts of the first state build whose session-file read says
# waiting. Between them sit the hook -> render -> session-file latency, up to
# 1 s of session_status's cached index, the tail of the build in flight when
# the dialog appeared, state_hub's 1 s sleep between builds (3 s on the REST
# fallback, poll.js POLL_MS), and the next build's window listing + git attach
# before it takes now_ts. Flooring now_ts only shortens the gap, and a row
# stamped mid-build can even land just after needs_since (kept: `>=`, no upper
# bound). Too narrow silently drops the request's own row and Allow / Deny
# with it; too wide only lets back-to-back prompts read as two rows: Open
# only, the safe side.
_PERMISSION_WINDOW_S = 5
# A wait with no row in the window but one this far before it is a miss worth
# an info line (prod's level, so a hand check sees it), once per wait, to
# calibrate _PERMISSION_WINDOW_S.
_PERMISSION_MISS_LOOKBACK_S = 15
_NON_WAITING_STATES = frozenset({"working", "idle", "done", "shell"})
_permission_lock = threading.Lock()
_permission_miss_checked: set[tuple[str, int]] = set()
# pane_id -> (max_created_at, observed_at) of pane_permissions rows observed
# during the pane's current permission wait, where observed_at is the
# time.monotonic() stamp taken before the poll read the pane. Retired into
# _permission_retired_at only when a strictly newer poll observes this same
# pane_id in _NON_WAITING_STATES (never on window-level needs_since changes,
# which also fire when focus moves to a sibling pane in a split window).
_permission_wait_seen: dict[str, tuple[float, float]] = {}
# pane_id -> max created_at of rows already accounted for (their wait ended,
# or POST /api/pane/permission sent its key). Excluding created_at <= this
# lets back-to-back prompts (<5 s apart) still match without tightening
# _PERMISSION_WINDOW_S or trusting the poll's wall-clock `now_ts` (which can
# trail a cached session-file read and drop the new prompt's own row).
_permission_retired_at: dict[str, float] = {}
# A periscope.db error makes banners Open-only; say so, but not every tick.
_PERMISSION_ERROR_LOG_EVERY_S = 60.0
_permission_error_logged_at = 0.0


def _reset_permission_state() -> None:
    """Clear in-memory permission-wait tracking (tests)."""
    with _permission_lock:
        _permission_miss_checked.clear()
        _permission_wait_seen.clear()
        _permission_retired_at.clear()


def _advance_retired_at_locked(pane_id: str, created_at: float) -> None:
    """Advance `pane_id`'s retired watermark monotonically. Caller holds _permission_lock."""
    if created_at > _permission_retired_at.get(pane_id, 0.0):
        _permission_retired_at[pane_id] = created_at


def _retire_permission_wait(pane_id: str, *, observed_at: float) -> None:
    """Promote rows seen during `pane_id`'s ended wait into
    `_permission_retired_at`, skipping waits observed at or after `observed_at`
    so a stale concurrent poll cannot retire a newer wait."""
    if not pane_id:
        return
    with _permission_lock:
        seen = _permission_wait_seen.get(pane_id)
        if seen is None or observed_at <= seen[1]:
            return
        _permission_wait_seen.pop(pane_id, None)
        _advance_retired_at_locked(pane_id, seen[0])


def note_permission_answered(pane_id: str, created_at: float) -> None:
    """Retire a permission row after POST /api/pane/permission has sent its
    key, so a prompt that follows <5 s later (even before a poll sees working)
    doesn't collide with the row we just answered."""
    if not pane_id or not created_at:
        return
    with _permission_lock:
        _advance_retired_at_locked(pane_id, created_at)
        seen = _permission_wait_seen.get(pane_id)
        if seen is not None and seen[0] <= created_at:
            _permission_wait_seen.pop(pane_id, None)


def _log_permission_miss(pane_id: str, needs_since: int, *, retired_at: float = 0.0) -> None:
    """Log, once per (pane, wait), a request that fell just outside the
    window: the evidence _PERMISSION_WINDOW_S is too narrow."""
    start = needs_since - _PERMISSION_WINDOW_S
    if retired_at >= start:
        return
    key = (pane_id, needs_since)
    with _permission_lock:
        if key in _permission_miss_checked:
            return
        if len(_permission_miss_checked) > 1024:  # one entry per wait; never needs to be long
            _permission_miss_checked.clear()
        _permission_miss_checked.add(key)
    missed = activity.pane_permissions_between(
        pane_id,
        needs_since - _PERMISSION_MISS_LOOKBACK_S,
        start,
        after=retired_at if retired_at > 0.0 else None,
    )
    if missed:
        log.info(
            "pending_permission: %s waits since %d with no request in the last %ds, but %d in the %ds before — "
            "_PERMISSION_WINDOW_S too narrow?",
            pane_id,
            needs_since,
            _PERMISSION_WINDOW_S,
            missed,
            _PERMISSION_MISS_LOOKBACK_S - _PERMISSION_WINDOW_S,
        )


def _query_pending_permission(
    pane_id: str,
    state: str | None,
    waiting_for: str | None,
    needs_since: int,
    *,
    observe_at: float | None = None,
) -> dict | None:
    """Read `pane_permissions` for `pane_id`'s current permission wait.

    Read-only when `observe_at` is None (used by `pending_permission_row` and
    `POST /api/pane/permission`). When `observe_at` is given (dashboard poll in
    `build_window_view`), records the newest matching row's `created_at` in
    `_permission_wait_seen` so it can be retired once this pane leaves
    needs-input; aborts if `_permission_retired_at` moved mid-query."""
    global _permission_error_logged_at
    if state != "needs-input" or (waiting_for or "").lower() != "permission prompt":
        return None
    if not pane_id or not needs_since:
        return None
    with _permission_lock:
        retired = _permission_retired_at.get(pane_id, 0.0)
    try:
        rows = activity.pane_permissions_since(
            pane_id,
            needs_since - _PERMISSION_WINDOW_S,
            after=retired if retired > 0.0 else None,
        )
        if not rows:
            _log_permission_miss(pane_id, needs_since, retired_at=retired)
    except sqlite3.Error:
        now = time.monotonic()
        if now - _permission_error_logged_at >= _PERMISSION_ERROR_LOG_EVERY_S:
            _permission_error_logged_at = now
            log.warning("pending_permission: reading pane_permissions failed; banners are Open only", exc_info=True)
        return None
    if not rows:
        return None
    # Newest row first (ORDER BY created_at DESC LIMIT 2): rows[0][4] is the
    # true max created_at across ALL matching rows, even on 3+ parallel calls.
    # Recorded before the len==1 / match_key gates so unkeyed or multi-row
    # waits still retire completely once answered.
    newest_at = rows[0][4]
    if observe_at is not None:
        with _permission_lock:
            # If retirement advanced while the SQLite read ran (e.g. a working
            # poll or POST /api/pane/permission retired an earlier row), `rows`
            # was queried with a stale `after` bound — drop it instead of
            # recording or publishing stale results.
            if _permission_retired_at.get(pane_id, 0.0) != retired:
                return None
            cur = _permission_wait_seen.get(pane_id)
            if cur is None:
                _permission_wait_seen[pane_id] = (newest_at, observe_at)
            else:
                _permission_wait_seen[pane_id] = (max(cur[0], newest_at), max(cur[1], observe_at))
    if len(rows) != 1:
        return None
    request_id, tool, summary, match_key, created_at = rows[0]
    if not match_key:
        return None
    return {
        "request_id": request_id,
        "tool": tool,
        "summary": summary,
        "match_key": match_key,
        "created_at": created_at,
    }


def pending_permission_row(pane_id: str, state: str | None, waiting_for: str | None, needs_since: int) -> dict | None:
    """The permission request a pane's dialog is asking, as the hook's full
    row {request_id, tool, summary, match_key, created_at}, or None unless it
    can be told for sure AND checked on screen: the pane waits on a permission
    prompt, exactly one unretired pane_permissions row (pane_permission_hook.py)
    falls in this wait, and that row has a match_key. Two or more — parallel
    tool calls each asking, or back-to-back prompts inside one poll so
    needs_since never moved — can't be told apart; a row without a key is a
    tool whose dialog panes.dialog_matches can't verify. Either way a banner
    offers Open only: the cost is a button, never a wrong approval. Unkeyed
    rows still count toward "exactly one", since the dialog on screen may be
    theirs.

    Read-only: rows seen during a wait are tracked and retired by
    `build_window_view` when this pane leaves needs-input, and by
    `note_permission_answered` after `POST /api/pane/permission` sends its key.

    match_key and created_at are server-only (POST /api/pane/permission hands
    match_key to dialog_matches and retires created_at on send, recomputing
    this rather than trusting the banner's copy); pending_permission_for is
    what /api/state publishes. A periscope.db error is None too: the banner
    degrades to Open only rather than the pane card turning into an error
    view."""
    return _query_pending_permission(pane_id, state, waiting_for, needs_since)


def _publish_permission(row: dict | None) -> dict | None:
    if row is None:
        return None
    return {"request_id": row["request_id"], "tool": row["tool"], "summary": row["summary"]}


def pending_permission_for(pane_id: str, state: str | None, waiting_for: str | None, needs_since: int) -> dict | None:
    """pending_permission_row as the banner sees it: {request_id, tool,
    summary}, never the match_key — a Bash key is a digest of the whole
    command, and the client has no use for either kind."""
    return _publish_permission(pending_permission_row(pane_id, state, waiting_for, needs_since))


def build_window_view(
    w: dict,
    now_ts: int,
) -> tuple[dict, tuple[str, int, int, int] | None]:
    """Build the per-window dict the dashboard renders, plus an optional
    (pid, completed_at, acked_at, needs_since) tuple if state.json needs
    persisting.

    Side effects (intentional — match the in-route behavior before
    extraction):
      - panes._completed_at[target] bumps on busy→idle edge
      - panes._prev_state[pid] records the current state for next poll
    """
    target = f"{w['session']}:{w['index']}"
    pid = w.get("pid") or ""
    # Monotonic stamp taken before reading capture or session state so a
    # delayed concurrent poll can never retire a permission wait observed by a
    # later poll (even within the same integer second).
    observed_at = time.monotonic()

    # The kind of agent process alive under the pane: "codex", "antigravity",
    # False for none, None when ps has no opinion.
    live = agent_process_for_pane(w.get("pane_id", ""), w.get("pane_pid"))

    window_activity = w.get("activity", 0)
    cache_key = (target, w.get("pane_id", ""))
    cached = _view_cache.get(cache_key)
    parsed: dict  # unify the cache-hit (dict copy) and capture/error branches
    # A parse cached before agy's process was seen holds no reading of its
    # chrome, so it is not reused: the pane would read idle on a login menu.
    unread_antigravity = live == "antigravity" and cached is not None and cached["parsed"].get("agent") != "antigravity"
    if (
        cached is not None
        and cached["activity"] == window_activity
        and cached["parsed"].get("state") in _QUIET_STATES
        and not unread_antigravity
    ):
        # No new output since last poll and the pane is quiet — reuse the
        # parsed result, skip the capture() subprocess + smoothing. Downstream
        # assembly (stamps, git, channel) still runs every poll below.
        parsed = dict(cached["parsed"])
    else:
        content = None
        try:
            content = capture(target)
            parsed = parse_pane(content)
        except Exception as e:
            parsed = {"error": str(e), "state": "error", "agent": None}
        # What this screen says, before smoothing: a Claude that just quit in
        # this pane stays "claude" there for AGENT_STICKY_S.
        screen_agent = parsed.get("agent")

        # Hysteresis: smooth out per-poll detection gaps so cards / modal
        # subtitles don't flicker between "thinking" and idle.
        smooth_parsed(pane_id=w.get("pane_id", ""), parsed=parsed)

        # Antigravity's state is its composer chrome, so it is read with the
        # capture and a quiet pane's cached parse carries it. The fields
        # parse_pane read as Claude's are cleared: on an agy screen its
        # last_line is the footer row, which the done banner would quote.
        # When capture() failed (content is None), mark unknown rather than
        # letting the process fallback below fabricate "idle".
        if live == "antigravity" and screen_agent != "claude":
            parsed.update(
                agent="antigravity",
                state=antigravity_state(content) if content is not None else "unknown",
                needs_input=False,
                asked_question=False,
                question=None,
                waiting_for=None,
                spinner=None,
                pending_input=None,
                recap=None,
                last_line=None,
                api_error=False,
                api_error_code=None,
            )

        _view_cache[cache_key] = {
            "activity": window_activity,
            "parsed": dict(parsed),
        }

    # Process evidence is independent of terminal output, so apply it even
    # on quiet cache hits. Claude's distinctive parser wins for overlapping
    # synthetic content; otherwise the live executable names the agent.
    if live and parsed.get("agent") != "claude":
        parsed["agent"] = live
    elif live is False and parsed.get("agent") in ("codex", "antigravity"):
        forget_agent(w.get("pane_id", ""), "codex")
        clear_agent_state_transition(pid)
        _codex_last_valid.pop(w.get("pane_id", ""), None)
        _codex_pid_panes.pop(pid, None)
        parsed["agent"] = None
        parsed["state"] = "shell"

    # Authoritative state from the session status file (sessions/<pid>.json),
    # which replaces the scraped working/needs-input/idle signal whenever the
    # pane maps to a live Claude session. Applied every poll (outside the cache
    # branch) so a busy→waiting→idle transition shows even on a cache hit. Falls
    # through to the scraped state for shell/unknown status or unmapped panes.
    # A mapped live session is also proof the pane IS Claude (a dialog that
    # blanks the bottom status line no longer flips the card to "shell").
    sid = session_id_for_pane(w.get("pane_id", ""))
    sess = session_state_for(sid)
    if sess:
        had_dialog = bool(parsed.get("needs_input") and not parsed.get("asked_question"))
        parsed["agent"] = "claude"
        parsed["state"] = sess["state"]
        parsed["needs_input"] = sess["state"] == "needs-input"
        parsed["asked_question"] = False
        parsed["waiting_for"] = sess.get("waiting_for")
        if not had_dialog:
            parsed["question"] = None

    # done-vs-idle refinement. Uses per-pid stamps (persisted via
    # state.json) so a server restart preserves the "Claude finished
    # something you haven't looked at" signal across the gap.
    codex_valid = False
    if parsed.get("agent") == "codex":
        codex_valid = _apply_codex_state(
            parsed,
            pane_id=w.get("pane_id", ""),
            pid=pid,
            target=target,
            codex_live=live == "codex",
            now_ts=now_ts,
        )
    cur = parsed.get("state")
    persisted = get_window(pid) if pid else {}
    persisted_needs = int(persisted.get("needs_since") or 0)
    # Unknown / capture-error carry no transition evidence, so they move no
    # baseline: working → unknown/error → idle still completes.
    if parsed.get("agent") != "codex" and cur not in ("unknown", "error"):
        record_state_transition(pid, target, cur, now_ts, persisted_since=persisted_needs)

    # Pull persisted stamps; in-memory may be ahead (just bumped) or
    # behind (fresh process, never observed a transition this run).
    stamps = recency_stamps_for(target)
    completed = max(stamps["completed_at"], int(persisted.get("completed_at") or 0))
    acked = max(stamps["acted_at"], int(persisted.get("acked_at") or 0))

    if cur == "idle" and parsed.get("agent") and (parsed.get("agent") != "codex" or codex_valid) and completed > acked:
        parsed["state"] = "done"

    needs_since = needs_since_for(pid)
    stamp_update: tuple[str, int, int, int] | None = None
    if pid and (
        completed > int(persisted.get("completed_at") or 0)
        or acked > int(persisted.get("acked_at") or 0)
        or needs_since != persisted_needs
    ):
        stamp_update = (pid, completed, acked, needs_since)

    # One indexed read (plus one per wait on a miss), only for a pane waiting on a permission prompt.
    # Retire this pane's observed wait only on positive evidence it left
    # needs-input (an authoritative live session or a non-error screen parse).
    pane_id = w.get("pane_id") or ""
    if parsed.get("state") in _NON_WAITING_STATES and (sess or not parsed.get("error")):
        _retire_permission_wait(pane_id, observed_at=observed_at)
    pending_permission = _publish_permission(
        _query_pending_permission(
            pane_id, parsed.get("state"), parsed.get("waiting_for"), needs_since, observe_at=observed_at
        )
    )

    git = cached_git_state(w.get("cwd", "")) or {}
    pr = cached_pr_state(w.get("cwd", ""), git.get("branch")) or {}

    channel = channel_state_for(w.get("pane_id") or "")
    if parsed.get("agent") in ("codex", "antigravity"):
        # These participate in lifecycle attention, not Claude's MCP channel
        # alert/unread system.
        channel = {"attached": False, "unread": False, "alerts": []}

    # Resolve the spawner's NAME server-side, off the persisted block rather
    # than the live window list. Leads exit — on this box the only surviving
    # lineage is a 3-link chain whose middle pane is already dead — so a
    # live-only join renders nothing for exactly the "chain of four sessions,
    # three terminated" case lineage exists to make legible. `last_seen.name`
    # outlives the pane (GC'd at _PID_TTL_S, 30 days).
    spawned_by = persisted.get("spawned_by")
    spawner_name = None
    if spawned_by:
        spawner_name = (get_window(spawned_by).get("last_seen") or {}).get("name")

    # Persisted Claude-driven links (via the link_pr / link_linear MCP
    # tools). `linked_pr` overrides the auto-detected `pr` field — when
    # Claude has explicitly told us "this pane is for PR #N", we trust
    # that over heuristic title-bar parsing.
    linked_pr = persisted.get("linked_pr")
    if linked_pr:
        pr = dict(pr)
        # Keep `pr` an int to match the auto-detected path (pr_state_for
        # yields gh's `number` as an int); linked_pr is persisted as int too.
        pr["pr"] = int(linked_pr)
        pr["pr_linked"] = True
        # Resolve the linked PR by NUMBER (its own SWR cache) — the branch-keyed
        # `ci`/state above is for a different query and may not even be this PR.
        # A cold cache returns None on this poll (badge shows the bare number,
        # as before) and warms for the next. Once resolved, a merged/closed PR
        # carries `pr_state` so the rail stops showing it as a live open PR.
        linked_state = cached_linked_pr_state(w.get("cwd", ""), linked_pr)
        if linked_state:
            pr["pr_state"] = linked_state.get("pr_state")
            pr["ci"] = linked_state.get("ci")
            pr["ci_checks"] = linked_state.get("ci_checks") or []
            pr["pr_base"] = linked_state.get("pr_base")
        else:
            pr.pop("ci", None)
            pr.pop("ci_checks", None)
            pr.pop("pr_base", None)

    # The track is the grouping authority. A repo-default track has id == repo
    # (the anchor / pinned dir); a goal track carries its repo on the row (or
    # None — spans repos, so no worktree affiliation). Source the affiliation
    # chip from the track instead of the retired project registry.
    track_id = resolve_track_for_window(w)
    track_row = activity.get_track(track_id) or {}
    aff_repo = track_row.get("repo")
    pinned_for_aff = aff_repo if aff_repo else None
    aff = affiliation(w.get("cwd", ""), pinned_for_aff, aff_repo)

    pane_accounts, pane_profiles, pane_efforts = _pane_env_labels()
    pane_id = w.get("pane_id") or ""
    # A model/effort set from the pane header (POST /api/pane/session-setting)
    # is remembered with the claude pid it was typed into, and only shown while
    # that process is still the pane's claude. The pid lookup is skipped for
    # panes that never had one set.
    set_model, set_effort = persisted.get("session_model"), persisted.get("session_effort")
    live_claude = session_status.pane_claude_pids().get(pane_id) if set_model or set_effort else None

    def _while_live(entry: SessionSetting | None) -> str | None:
        if entry and live_claude and entry.get("claude_pid") == live_claude:
            return entry.get("value")
        return None

    view = {
        **w,
        **parsed,
        **git,
        **pr,
        "target": target,
        # 0 means "never engaged through periscope" — stream view
        # filters these out; grid view sorts cards within each session
        # by acted_at desc (most-recently-opened leftmost).
        "focused_at": stamps["focused_at"],
        "acted_at": acked,
        "completed_at": completed,
        "needs_since": needs_since,
        "session_id": sid,
        # What a done banner says: the reply, from the transcript, where
        # last_line is the screen's guess (THI-416). Only a done pane notifies,
        # and a working pane's file grows every poll.
        "last_reply": last_reply_for_session(sid)
        if parsed.get("state") == "done" and parsed.get("agent") == "claude"
        else None,
        # Verbatim question for a waiting Claude pane (AskUserQuestion dialog,
        # file-permission question, or soft question), falling back to the
        # transcript's pending AskUserQuestion / question turn when the screen
        # hasn't caught up or wrapped away from it.
        "question": (
            (parsed.get("question") or pending_question_for_session(sid))
            if parsed.get("state") == "needs-input" and parsed.get("agent") == "claude"
            else None
        ),
        # The request a banner's Allow / Deny would answer (or null: Open only).
        "pending_permission": pending_permission,
        "mem": mem_signal(claude_proc_for(sid)),
        "channel_attached": channel["attached"],
        "channel_unread": channel["unread"],
        "channel_alerts": channel["alerts"],
        "open_tabs": persisted.get("open_tabs") or [],
        "active_tab": persisted.get("active_tab") or "pane",
        # Provenance: the handle of the pane that spawned this one (written by
        # spawn_claude). Recorded since the tool shipped but never surfaced, so
        # a chain of delegated sessions read as unrelated tabs — the dashboard
        # could not show that pane A's work is continued by pane B.
        "spawned_by": persisted.get("spawned_by"),
        "spawner_name": spawner_name,
        # This name was chosen (typed here, set by the pane, or passed to
        # spawn_claude) and the narrator is locked out of it. Surfaced so the
        # rail can offer the unpin — the lock is otherwise invisible, and an
        # invisible lock is indistinguishable from a narrator that has simply
        # not gotten around to renaming yet.
        "name_pinned": bool(persisted.get("name_pinned")),
        **linear_ticket_fields(persisted, git.get("branch"), pr.get("pr_title"), linear_team_keys()),
        # The track this tab belongs to — the sole organizational primitive.
        # (project_pinned_dir / workspace_id / project_name / project_archived
        # are gone; the frontend groups purely by track_id.)
        "track_id": track_id,
        "track_name": track_label(track_id),
        # "loose" | "repo" | "goal" — the rail hides lifecycle actions on the
        # two catchalls. Server-derived: a repo-default's name is
        # basename(repo), which collides with the goal track a user is most
        # likely to name after the repo, so the label can't carry this.
        "track_kind": track_kind(track_id),
        "worktree_affiliation": aff,
        # Which Claude subscription this pane bills. The whole point of pooling
        # two accounts is balancing work across two weekly limits, and nothing
        # else on the card says which one a pane is spending. Snapshot lookup —
        # the scan behind it runs once per poll (see _pane_env_labels).
        "account": pane_accounts.get(w.get("pane_id") or "", "default"),
        # Which `claude` wrapper profile this pane runs — i.e. which plugin set
        # and system prompt. Same reasoning as the account: nothing else on the
        # card distinguishes a full-profile pane from a default one, and the difference
        # changes what the pane can do.
        "profile": pane_profiles.get(w.get("pane_id") or "", "default"),
        # The pane header's model/effort pickers. Claude reports effort nowhere
        # periscope can read, so the effort shown is what periscope last set,
        # else the `--effort` the claude was launched with.
        "launch_effort": pane_efforts.get(pane_id),
        "session_effort": _while_live(set_effort),
        "session_model": _while_live(set_model),
        # Context window denominator (200_000 vs 1_000_000) when STATUS_RE
        # parsed a Claude model; annotate_cost_pressure fills it from the
        # transcript sample when STATUS_RE did not match (THI-427).
        "ctx_window": context_window_for_display_model(parsed.get("model"))
        if parsed.get("agent") == "claude"
        else None,
    }
    return view, stamp_update
