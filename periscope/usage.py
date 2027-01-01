"""Plan usage as periscope reads it, and what it decides from it.

Periscope does not fetch plan usage. Headroom (github.com/tomplex/headroom, a
menu-bar app) polls each account's meters, keeps the samples and computes the
projections; this module reads its `GET /usage` over local HTTP. Headroom not
running means no reading: every account is {"available": False}, and routing
falls back to the default account (docs/account-routing.md, rule 9).

Also here: per-pane cost pressure (read from transcripts, no plan data) and
the gatherers that hand plan usage to `launch_policy`.
"""

import json
import threading
import time
import urllib.request
from collections.abc import Iterable
from dataclasses import replace
from pathlib import Path
from typing import Any

from periscope import config, launch_policy, session_status, store
from periscope.cost_pressure import (
    _CTX_200K,
    CostSample,
    TailSummary,
    context_window_for,
    explicit_context_window,
    fallback_context_and_model,
    hint,
    parse_usage_record,
    score,
    summarize_tail,
)
from periscope.launch_policy import AccountUsage, Launch
from periscope.log import _bg, log

# --- Plan usage, from Headroom ---

HEADROOM_URL = "http://127.0.0.1:17380"
# Headroom refetches every 5 minutes; this is only how stale periscope's copy
# of its answer may be. Local and cheap, but /api/state polls every 3s.
HEADROOM_REFRESH_S = 15.0
# The next read starts this long after one that has not finished: the 2 s
# timeout bounds each socket read, not the whole read.
HEADROOM_READ_LIMIT_S = 30.0
# A reading older than two of Headroom's refetches is no reading: its fetch is
# failing, or periscope's copy is old because no dashboard asked for hours.
HEADROOM_STALE_S = 600
# next_at: when the next read is due. data: Headroom's last answer. fails:
# consecutive failed reads; the answer survives one (a single slow read must
# not send a launch to the default account) and is dropped at the second.
# missing: the registered ids the last good answer did not list.
_headroom: dict = {"next_at": 0.0, "data": None, "fails": 0, "missing": []}
_headroom_lock = threading.Lock()
# No proxy: urllib would send a loopback call through http_proxy or the macOS
# system proxy. urllib, not httpx: httpx logs every request at INFO.
_open = urllib.request.build_opener(urllib.request.ProxyHandler({})).open

_NUMBER = (int, float)
_TIME = (int, float, type(None))  # epoch seconds, or None: no reset, no crossing


def _is_reading(entry: object) -> bool:
    """Whether one account's entry has the types that routing reads."""
    if not isinstance(entry, dict) or not isinstance(meters := entry.get("meters", {}), dict):
        return False
    if entry.get("available") and type(entry.get("fetched_at")) not in _NUMBER:
        return False
    return all(
        isinstance(m, dict)
        and type(m.get("percent")) in _NUMBER
        and type(m.get("resets_at", "")) in _TIME
        and type(m.get("limit_at", "")) in _TIME
        for m in meters.values()
    )


def _checked(answer: Any) -> dict:
    """`answer`, or ValueError when it is not the shape Headroom sends, so that
    it counts as a failed read. Headroom's types guarantee the shape; another
    program on its port does not, and a bad reset would reach state.json."""
    if not isinstance(answer, dict) or not isinstance(answer.get("claude"), dict):
        raise ValueError("no `claude` object")
    if bad := [aid for aid, entry in answer["claude"].items() if not _is_reading(entry)]:
        raise ValueError(f"malformed reading for {', '.join(bad)}")
    return answer


def read_headroom() -> dict:
    """One `GET /usage` from Headroom, shape-checked; raises when Headroom does
    not answer, or answers with something else."""
    with _open(f"{HEADROOM_URL}/usage", timeout=2) as resp:
        return _checked(json.load(resp))


def readings(claude: dict, ids: Iterable[str], now: float) -> dict[str, AccountUsage]:
    """Headroom's `claude` map for each id in `ids`. An id Headroom does not
    list, or a reading older than HEADROOM_STALE_S, is {"available": False}
    rather than a missing key."""
    oldest = now - HEADROOM_STALE_S
    return {
        aid: entry if (entry := claude.get(aid)) and entry.get("fetched_at", 0) >= oldest else {"available": False}
        for aid in ids
    }


def _refresh_headroom() -> None:
    data, fails, missing = None, _headroom["fails"] + 1, _headroom["missing"]
    try:
        data, fails = read_headroom(), 0
    except Exception as e:
        # Once per outage, not once per 15s.
        if fails == 1:
            log.warning("plan usage: no usable answer from Headroom at %s (%r)", HEADROOM_URL, e)
    if data:
        missing = [aid for a in store.get_accounts() if (aid := a.get("id")) and aid not in data["claude"]]
        # Once per set: the read succeeded, so nothing else says why these
        # accounts drop out of routing.
        if missing and missing != _headroom["missing"]:
            log.warning(
                "plan usage: Headroom does not list account(s) %s, so routing skips them; "
                "add them to ~/.config/headroom/accounts.json (docs/second-account-setup.md)",
                ", ".join(missing),
            )
    with _headroom_lock:
        if fails == 1:
            data = _headroom["data"]
        _headroom.update(next_at=time.time() + HEADROOM_REFRESH_S, data=data, fails=fails, missing=missing)


def _headroom_usage() -> dict:
    """Headroom's last `/usage` answer, or {} without one. Never blocks: a
    read that is due runs on a background thread, and this call returns what
    the previous one stored."""
    with _headroom_lock:
        if time.time() >= _headroom["next_at"]:
            _headroom["next_at"] = time.time() + HEADROOM_READ_LIMIT_S
            _bg("headroom-usage", _refresh_headroom)
        return _headroom["data"] or {}


def cached_plan_usage() -> dict[str, AccountUsage]:
    """{account_id: {available, meters, fetched_at}} for every registered
    account, from Headroom (`readings`). Every account is {"available": False}
    while Headroom is down."""
    ids = [aid for acct in store.get_accounts() if (aid := acct.get("id"))]
    return readings(_headroom_usage().get("claude") or {}, ids, time.time())


# --- Per-pane cost pressure ---
#
# Which pane is expensive to keep carrying? Each Claude pane maps to its
# session JSONL (pane_sessions table, via periscope.turns). For each one we
# read three numbers off that transcript — its current context size, the
# base_ctx a fresh session in this pane would have cost (it varies by repo
# CLAUDE.md, MCP set and wrapper profile, so it can't be a constant), and how
# many API calls it's making per minute — and hand them to cost_pressure.py's
# pure core, which decides whether a /clear would pay for itself soon enough
# to be worth recommending.
#
# Those reads are bounded (a capped tail plus a head scan that stops at the
# first real usage record) but they're still file I/O, and /api/state polls
# every 3s: doing this inline would mean re-reading every visible pane's
# transcript three times a second. So it runs on a background refresh into a
# cache instead, and the request path only ever reads that cache.

_TAIL_BYTES = 4_000_000
_COST_REFRESH_S = 60.0
_PACE_WINDOW_S = 1800

_cost_cache: tuple[float, dict[str, CostSample]] = (0.0, {})
_cost_in_flight = False
_cost_lock = threading.Lock()
# session id -> first observed context. Written and read ONLY by the single
# refresh thread that _cost_in_flight guarantees, so it needs no lock — and it
# must never be read from the request path.
_base_ctx_cache: dict[str, int] = {}


def _tail_summary_from_jsonl(path: Path, *, cutoff: float) -> TailSummary:
    """Bounded tail read of one transcript. Transcripts run to tens of MB and
    4MB comfortably covers a heavy 30 minutes."""
    try:
        size = path.stat().st_size
        with path.open("rb") as f:
            if size > _TAIL_BYTES:
                f.seek(size - _TAIL_BYTES)
                f.readline()  # discard the partial line
            data = f.read()
    except OSError:
        return TailSummary(cur_ctx=None, last_ts=None, calls=0)

    def _records():
        for line in data.splitlines():
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            parsed = parse_usage_record(rec)
            if parsed is not None:
                yield parsed

    return summarize_tail(_records(), cutoff=cutoff)


def _base_ctx_from_jsonl(path: Path) -> int | None:
    """The session's FIRST real usage record — what a fresh session costs in this
    pane, which varies by repo CLAUDE.md, MCP set and wrapper profile. Median 86KB
    to reach it; stops at the first hit."""
    try:
        with path.open("rb") as f:
            for line in f:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                parsed = parse_usage_record(rec)
                # An output-only record (ctx_tokens == 0) is real work by
                # parse_usage_record's own contract, but it is not a usable
                # base: base 0 is never memoized below, so landing on one as
                # the session's first hit would re-walk the head every 60s
                # and silence the pane's score() forever. Keep scanning for
                # the first record that actually has context.
                if parsed is not None and parsed.ctx_tokens > 0:
                    return parsed.ctx_tokens
    except OSError:
        return None
    return None


def _refresh_cost_into_cache(pane_ids: list[str]) -> None:
    global _cost_cache, _cost_in_flight
    samples: dict[str, CostSample] = {}
    seen_sids: set[str] = set()
    try:
        # Imported inside the try: if this ever raises, the finally below
        # still clears _cost_in_flight, so a broken import can't latch the
        # refresh permanently in-flight and freeze the feature with no way
        # to self-recover.
        from periscope import turns

        now = time.time()
        cutoff = now - _PACE_WINDOW_S
        # Include every live Claude pane from the process table alongside the
        # caller's list: a refresh triggered by activity._worker_tick (which
        # only spots Claude via parse_pane) must never evict a live Claude pane
        # temporarily hidden behind a dialog or tmux scrollback.
        all_pane_ids = list(dict.fromkeys([*pane_ids, *session_status.pane_claude_pids()]))
        for pid in all_pane_ids:
            sid = turns.session_id_for_pane(pid)
            jsonl = turns.jsonl_for_session(sid) if sid else None
            if not jsonl or not sid:
                continue
            tail = _tail_summary_from_jsonl(jsonl, cutoff=cutoff)
            if tail.cur_ctx is None or tail.last_ts is None:
                continue
            seen_sids.add(sid)
            # Gated on a successful tail read, which bounds the head read: a
            # transcript with no usage record in its 4MB tail is genuinely
            # usage-free, so we never re-walk a pathological file every 60s.
            base = _base_ctx_cache.get(sid)
            if base is None:
                base = _base_ctx_from_jsonl(jsonl) or 0
                if base > 0:  # only cache a real answer; a new session retries
                    _base_ctx_cache[sid] = base
            samples[pid] = CostSample(
                cur_ctx=tail.cur_ctx,
                base_ctx=base,
                pace=tail.calls / (_PACE_WINDOW_S / 60.0),
                last_ts=tail.last_ts,
                model=tail.model,
            )
        for stale in set(_base_ctx_cache) - seen_sids:
            del _base_ctx_cache[stale]
    finally:
        with _cost_lock:
            _cost_cache = (time.time(), samples)
            _cost_in_flight = False


def pane_cost_pressure(pane_ids: list[str]) -> dict[str, CostSample]:
    """Stale-while-revalidate per-pane cost measurements. Serves the last
    computed samples immediately; refreshes in a background thread when older
    than _COST_REFRESH_S. Returns MEASUREMENTS, not scores — banding needs a
    fresh clock and happens at annotate time."""
    global _cost_in_flight
    now = time.time()
    with _cost_lock:
        ts, samples = _cost_cache
        if now - ts >= _COST_REFRESH_S and not _cost_in_flight:
            _cost_in_flight = True
            _bg("pane-cost", _refresh_cost_into_cache, list(pane_ids))
        return samples


def annotate_cost_pressure(views: list[dict]) -> None:
    """Stamp cost-pressure fields and transcript fallbacks on Claude panes.

    `ctx_class` is "none" | "warn" | "hot", and the key is ABSENT when there is
    nothing to say. Never "": in JS "" and undefined are both falsy, so the
    natural `w.ctx_class || pctBand(w.context_pct)` idiom would collapse "server
    said plain" into "server said nothing" and silently fall a cost-classified
    pane back onto the auto-compact percent bands.

    When `STATUS_RE` left `context_pct` or `model` as None (any statusLine
    script other than Tom's, or none — THI-437), fill them in from the same
    cached transcript sample — even when `score()` is None (e.g. a fresh
    session with zero debt). Non-Claude panes are always skipped.

    It reads transcripts only, no plan usage.
    """
    ids = [v["pane_id"] for v in views if v.get("agent") == "claude" and v.get("pane_id")]
    if not ids:
        return
    samples = pane_cost_pressure(ids)
    if not samples:
        return
    launch_models: dict[str, str] | None = None
    now = time.time()
    for v in views:
        if v.get("agent") != "claude":
            continue
        pane_id = v.get("pane_id") or ""
        sample = samples.get(pane_id)
        if sample is None:
            continue
        display_model = v.get("model")
        need_fallback = v.get("context_pct") is None or display_model is None
        configured = None
        if need_fallback or (explicit_context_window(display_model) is None and sample.cur_ctx <= _CTX_200K):
            configured = v.get("session_model")
            if not configured:
                if launch_models is None:
                    launch_models = session_status.pane_models()
                configured = launch_models.get(pane_id)
        window = context_window_for(
            sample.model,
            sample.cur_ctx,
            configured_model=configured,
            display_model=display_model,
        )
        v["ctx_window"] = window
        if need_fallback:
            pct, model = fallback_context_and_model(sample, context_window=window)
            if v.get("context_pct") is None and pct is not None:
                v["context_pct"] = pct
            if display_model is None and model is not None:
                # If the user switched models via SessionPickers after the last
                # sampled turn, leave v["model"] None so modelShown(w) keeps
                # showing session_model until a post-switch turn lands.
                sm_entry = (
                    store.get_window(v["pid"]).get("session_model") if v.get("session_model") and v.get("pid") else None
                )
                if not (sm_entry and (sm_entry.get("set_at") or 0) > sample.last_ts):
                    v["model"] = model
        pressure = score(sample, now=now)
        if pressure is None:
            continue
        v["ctx_class"] = pressure.band
        v["ctx_hint"] = hint(pressure, context_window=window)
        v["ctx_tokens"] = pressure.cur_ctx


def move_targets() -> dict[str, str]:
    """Registered account id -> the account a pane on it would move to right
    now (`launch_policy.choose_move`). Empty with fewer than two accounts.
    Published on /api/state so the rail's move chip names its destination and
    the click sends exactly that id."""
    ids = tuple(a["id"] for a in store.get_accounts() if a.get("id"))
    base = launch_policy.LaunchInputs(
        accounts=ids,
        usage=cached_plan_usage(),
        account_arg=None,
        model_arg=None,
        account_pin=None,
        model_pin=None,
        now=time.time(),
    )
    return {aid: t for aid in ids if (t := launch_policy.choose_move(base, aid))}


def walls() -> dict | None:
    """Whether no account can take an unnamed launch right now, and until when
    (`launch_policy.walls`). Published on /api/state for the critter, so its
    answer to "can anything launch?" and the header's come from one rule."""
    return launch_policy.walls(
        launch_policy.LaunchInputs(
            accounts=tuple(a["id"] for a in store.get_accounts() if a.get("id")),
            usage=cached_plan_usage(),
            account_arg=None,
            model_arg=None,
            account_pin=None,
            model_pin=store.get_settings().get("spawn_model"),
            now=time.time(),
        )
    )


def choose_launch(
    account: str | None = None,
    model: str | None = None,
    effort: str | None = None,
) -> Launch:
    """The account and model a new pane lands on. The one choke point every
    unnamed spawn path shares — launcher New Tab, unified open, MCP
    spawn_claude / resume_session — so the header pins are honored
    server-side and MCP spawns see them without any client pref.

    Explicit args win over the pins (an explicit "default" model or effort
    means no override — that is how a single launch opts out of a pin). The
    policy itself is `launch_policy.choose`; this gathers its inputs.
    `cached_plan_usage` never blocks, so a launch never waits on usage.
    """
    settings = store.get_settings()
    launch = launch_policy.choose(
        launch_policy.LaunchInputs(
            accounts=tuple(a["id"] for a in store.get_accounts() if a.get("id")),
            usage=cached_plan_usage(),
            account_arg=account,
            model_arg=model,
            account_pin=settings.get("spawn_account"),
            model_pin=settings.get("spawn_model"),
            now=time.time(),
        )
    )
    # No meter depends on effort, so the policy never sees it; the pin rides on
    # the answer so every spawn path gets it from the same call as the model.
    pick = effort if effort is not None else settings.get("spawn_effort")
    return replace(launch, effort=config.effort_level(pick) or None)
