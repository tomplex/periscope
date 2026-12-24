"""Claude usage tracking: two parallel paths.

(1) JSONL parsing: walks ~/.claude/projects/*/*.jsonl and sums token usage
    in the current 5-hour window. Cheap, no IO with Claude. Returns
    approximate numbers (input/output/cache_creation/cache_read tokens).

(2) Plan usage from Anthropic's OAuth usage endpoint — the same data that
    powers Claude Code's /usage screen (session %, weekly %s, exact reset
    timestamps). Authoritative; refreshed every 5 minutes in a background
    thread.

The dashboard prefers (2) when available, falls back to (1).
"""

import contextlib
import hashlib
import json
import os
import re
import subprocess
import threading
import time
from dataclasses import replace
from datetime import datetime
from pathlib import Path

import httpx

from periscope import activity, config, launch_policy, session_status, store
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
from periscope.launch_policy import AccountUsage, Launch, Meter
from periscope.log import _bg, log

# --- Claude Code plan usage (parsed from session JSONL files) -------------
#
# Claude Code logs every assistant message to ~/.claude/projects/<encoded-cwd>/
# <session-id>.jsonl. Each line is a JSON record; assistant lines carry a
# `message.usage` block with input_tokens, cache_creation_input_tokens,
# cache_read_input_tokens, and output_tokens. Summing across files in a
# rolling 5h window gives a real measurement of plan token usage, no API
# subscription / billing endpoint required.

_USAGE_TTL = 30.0
_usage_cache: tuple[float, dict] | None = None
_usage_lock = threading.Lock()
_CLAUDE_PROJECTS = Path.home() / ".claude" / "projects"


def compute_claude_usage(window_hours: float = 5.0) -> dict:
    """Walk every recent session JSONL and sum token usage in the window."""
    if not _CLAUDE_PROJECTS.exists():
        return {"available": False}

    cutoff = time.time() - window_hours * 3600
    fresh = cache_w = cache_r = out = msgs = 0
    earliest_msg_ts: float | None = None

    for jsonl in _CLAUDE_PROJECTS.glob("*/*.jsonl"):
        try:
            if jsonl.stat().st_mtime < cutoff:
                continue
        except OSError:
            continue
        try:
            with jsonl.open(encoding="utf-8", errors="replace") as f:
                for line in f:
                    try:
                        rec = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    ts_str = rec.get("timestamp")
                    if not isinstance(ts_str, str):
                        continue
                    try:
                        ts = datetime.fromisoformat(ts_str.replace("Z", "+00:00")).timestamp()
                    except Exception:
                        continue
                    if ts < cutoff:
                        continue
                    usage = ((rec.get("message") or {}).get("usage")) or {}
                    if not usage:
                        continue
                    fresh += int(usage.get("input_tokens") or 0)
                    cache_w += int(usage.get("cache_creation_input_tokens") or 0)
                    cache_r += int(usage.get("cache_read_input_tokens") or 0)
                    out += int(usage.get("output_tokens") or 0)
                    msgs += 1
                    if earliest_msg_ts is None or ts < earliest_msg_ts:
                        earliest_msg_ts = ts
        except OSError:
            continue

    # The plan's 5h rolling reset is anchored at the *first* message of the
    # window, so the next reset is window_hours after the earliest in-window
    # message (not "now + 5h"). If we found nothing, the window is wide open.
    reset_at = int(earliest_msg_ts + window_hours * 3600) if earliest_msg_ts else None
    return {
        "available": True,
        "window_hours": window_hours,
        "messages": msgs,
        "input_tokens": fresh,
        "cache_creation_tokens": cache_w,
        "cache_read_tokens": cache_r,
        "output_tokens": out,
        "total_tokens": fresh + cache_w + cache_r + out,
        "reset_at": reset_at,
    }


def cached_claude_usage() -> dict:
    global _usage_cache
    now = time.time()
    with _usage_lock:
        if _usage_cache and now - _usage_cache[0] < _USAGE_TTL:
            return _usage_cache[1]
    data = compute_claude_usage()
    with _usage_lock:
        _usage_cache = (now, data)
    return data


# --- Authoritative plan usage from the OAuth usage endpoint ---
#
# The JSONL aggregation above is a free local approximation. The real numbers
# (session %, weekly %s) live server-side at Anthropic, behind the same
# undocumented endpoint Claude Code's /usage screen renders from:
# GET https://api.anthropic.com/api/oauth/usage, authenticated with the OAuth
# access token Claude Code keeps in the macOS Keychain. The User-Agent must
# identify as claude-code/<version> — anonymous clients land in an
# aggressively rate-limited bucket and get persistent 429s.

PLAN_USAGE_REFRESH_S = 300.0
# Failed fetches retry sooner: post-wake the network is often not up yet for
# the first attempt, and a full 5-minute backoff pins the dashboard to
# yesterday's numbers exactly when the user sits down.
PLAN_USAGE_RETRY_S = 60.0
_OAUTH_USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
# account id -> (next attempt eligible at, last successful data). Keyed per
# account because each subscription has its own credential and its own meters;
# a single tuple would have whichever account refreshed last overwrite the
# other's numbers every 5 minutes.
_plan_cache: dict[str, tuple[float, AccountUsage | None]] = {}
_plan_in_flight: set[str] = set()
_plan_lock = threading.Lock()

# (response field, meter key, display label) — response fields that are null
# (e.g. seven_day_opus on plans without an Opus meter) are skipped.
_PLAN_METERS = [
    ("five_hour", "session", "Current session"),
    ("seven_day", "week_all", "Current week (all models)"),
    ("seven_day_opus", "week_opus", "Current week (Opus only)"),
    ("seven_day_sonnet", "week_sonnet", "Current week (Sonnet only)"),
]


def _keychain_item(config_dir: str) -> str:
    """The keychain item holding an account's OAuth credential.

    Claude Code namespaces the item by config dir — verified live on this
    machine: the default dir uses the bare name, any other appends the
    sha256[:8] of the CLAUDE_CONFIG_DIR path ("/Users/tom/.claude-b" ->
    "-f79ff3dd", which returned account B's meters where the bare item
    returned account A's). Computing the name means adding a second
    subscription needs no keychain-discovery step.
    """
    if not config_dir:
        return "Claude Code-credentials"
    digest = hashlib.sha256(config_dir.encode()).hexdigest()[:8]
    return f"Claude Code-credentials-{digest}"


def _read_oauth_token(config_dir: str = "") -> str | None:
    """Read one account's OAuth access token from the macOS Keychain.
    Returns None when missing or expired — we never refresh it ourselves;
    any running Claude Code session keeps it fresh."""
    try:
        out = subprocess.run(
            ["security", "find-generic-password", "-s", _keychain_item(config_dir), "-w"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        creds = json.loads(out.stdout)["claudeAiOauth"]
        if creds.get("expiresAt", 0) / 1000 <= time.time():
            return None
        return creds["accessToken"]
    except Exception:
        return None


_claude_version: str | None = None


def _claude_user_agent() -> str:
    global _claude_version
    if _claude_version is None:
        try:
            out = subprocess.run(
                ["claude", "--version"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            m = re.search(r"(\d+\.\d+\.\d+)", out.stdout)
            _claude_version = m.group(1) if m else "2.0.0"
        except Exception:
            # launchd's minimal PATH may not resolve `claude`; a plausible
            # version string still lands in the friendly rate-limit bucket.
            _claude_version = "2.0.0"
    return f"claude-code/{_claude_version}"


_KNOWN_USAGE_FIELDS = {f for f, _, _ in _PLAN_METERS} | {"extra_usage"}
_warned_unknown_fields: set[str] = set()
# Keychain items already reported as tokenless, so the warning stays evidence
# rather than becoming per-minute noise (see fetch_plan_usage).
_warned_missing_token: set[str] = set()


def parse_plan_usage(data: dict) -> AccountUsage:
    """Map the OAuth usage response onto the dashboard's meters shape."""
    # The response carries codename fields for unreleased meters (all null
    # until Anthropic ships them — seven_day_opus appeared this way). Warn
    # once per process when one goes live so a new per-model meter (Fable?)
    # doesn't get silently dropped from the dashboard.
    for field, entry in data.items():
        if (
            field not in _KNOWN_USAGE_FIELDS
            and field not in _warned_unknown_fields
            and isinstance(entry, dict)
            and entry.get("utilization") is not None
        ):
            _warned_unknown_fields.add(field)
            log.warning("usage endpoint has live unmapped meter %r: %s", field, entry)
    meters: dict[str, Meter] = {}
    for field, key, label in _PLAN_METERS:
        entry = data.get(field)
        if not isinstance(entry, dict) or entry.get("utilization") is None:
            continue
        resets_at = None
        rs = entry.get("resets_at")
        if isinstance(rs, str):
            with contextlib.suppress(ValueError):
                resets_at = int(datetime.fromisoformat(rs).timestamp())
        meters[key] = {
            "label": label,
            "percent": round(float(entry["utilization"])),
            "utilization": float(entry["utilization"]),
            "resets_at": resets_at,
        }
    # Per-model weekly sub-limits (e.g. Fable's "up to 50% of your weekly
    # limit") arrive as scoped entries in the `limits` array — NOT as a
    # top-level meter field, so the _PLAN_METERS loop above never sees them.
    # scope.model.display_name names the model; surface each active one as its
    # own meter keyed week_<slug>.
    for lim in data.get("limits", []):
        model = ((lim.get("scope") or {}).get("model") or {}).get("display_name")
        pct = float(lim.get("percent") or 0)
        # Show once there's any usage OR the sub-limit is the binding constraint.
        # `is_active` alone means "currently-binding limit" (like weekly_all),
        # so it stays False while Fable usage accumulates below its cap —
        # gating on it alone would hide the meter during exactly that window.
        if not model or not (lim.get("is_active") or pct > 0):
            continue
        slug = re.sub(r"[^a-z0-9]+", "_", model.lower()).strip("_")
        resets_at = None
        rs = lim.get("resets_at")
        if isinstance(rs, str):
            with contextlib.suppress(ValueError):
                resets_at = int(datetime.fromisoformat(rs).timestamp())
        meters[f"week_{slug}"] = {
            "label": f"Current week ({model} only)",
            "percent": round(pct),
            "utilization": pct,
            "resets_at": resets_at,
        }
    return {"available": bool(meters), "meters": meters}


# --- "On track to blow the limit" projections ---
#
# Two heuristics per meter, attached at fetch time (so at most 5 min stale):
#
#   projected_percent — average pace. The meter's window has a known length
#     and a known end (resets_at), so percent / fraction-of-window-elapsed
#     is where you land at reset if the whole-window average continues.
#     Suppressed early in the window (elapsed < 5%) where the ratio explodes.
#
#   projected_recent / limit_at — recent burn rate. Slope of the persisted
#     samples: last hour for the session meter (5h horizon — you're at the
#     desk, extrapolating active burn is right), last 24h for the weeklies.
#     The 24h window spans a full sleep/work cycle, so the weekly slope is
#     duty-cycle-adjusted for free — a shorter window measures active-hours
#     burn and extrapolating THAT across every remaining wall-clock hour of
#     the week over-projects ~3x. projected_recent extrapolates the rate to
#     reset; limit_at is when it crosses 100%, reported only when that lands
#     before resets_at (a pace that hits 100% after reset never blows the
#     limit). Usage is bursty, so avg and recent disagree often — the
#     frontend renders both as a range instead of pretending one number.
#     Each meter needs samples spanning at least half its slope window
#     before recent-burn outputs activate (12h for weeklies).
#
#   hot — recent rate >= 2x the even-burn rate for the window (the pace
#     that would consume exactly 100% by reset). The burst signal: 🔥.
#     With the 24h weekly slope this means "burning >2x sustainable for a
#     full day", not "had a hot morning".

_METER_WINDOW_S = {
    "session": 5 * 3600,
    "week_all": 7 * 86400,
    "week_opus": 7 * 86400,
    "week_sonnet": 7 * 86400,
}
_SLOPE_WINDOW_S = {
    "session": 3600,
    "week_all": 24 * 3600,
    "week_opus": 24 * 3600,
    "week_sonnet": 24 * 3600,
}
_MIN_ELAPSED_FRAC = 0.05
_MIN_SLOPE_SPAN_S = {
    "session": 600,
    "week_all": 12 * 3600,
    "week_opus": 12 * 3600,
    "week_sonnet": 12 * 3600,
}


def attach_projections(meters: dict, now: float, samples_for=None, account: str = "default") -> None:
    """Annotate each meter dict in place with projected_percent / limit_at.
    samples_for(meter_key, since) -> [(at, percent)] is injectable for tests;
    defaults to the persisted usage_samples series for `account`. The seam
    stays account-free so injected fakes don't have to model the registry."""
    fetch = samples_for or (lambda key, since: activity.usage_samples_since(account, key, since))
    for key, m in meters.items():
        m["projected_percent"] = None
        m["projected_recent"] = None
        m["limit_at"] = None
        m["hot"] = False
        # Scoped model meters (week_fable, ...) are keyed dynamically, so they
        # miss the static per-key window dicts — fall back to the weekly cadence.
        weekly = key.startswith("week_")
        window = _METER_WINDOW_S.get(key) or (7 * 86400 if weekly else None)
        resets_at = m.get("resets_at")
        if not window or not resets_at:
            continue
        window_start = resets_at - window
        elapsed = now - window_start
        if window >= elapsed >= window * _MIN_ELAPSED_FRAC:
            m["projected_percent"] = round(m["utilization"] * window / elapsed)
        slope_win = _SLOPE_WINDOW_S.get(key, 24 * 3600 if weekly else 3600)
        min_span = _MIN_SLOPE_SPAN_S.get(key, 12 * 3600 if weekly else 600)
        since = int(max(window_start, now - slope_win))
        samples = fetch(key, since)
        if len(samples) < 2:
            continue
        (t0, p0), (t1, p1) = samples[0], samples[-1]
        if t1 - t0 < min_span or p1 <= p0:
            continue
        rate = (p1 - p0) / (t1 - t0)
        m["projected_recent"] = round(m["utilization"] + rate * (resets_at - now))
        m["hot"] = rate >= 2 * 100.0 / window
        eta = max(now, now + (100.0 - m["utilization"]) / rate)
        if eta < resets_at:
            m["limit_at"] = int(eta)


def fetch_plan_usage(config_dir: str = "") -> AccountUsage | None:
    # Failures warn rather than pass silently: a broken token or endpoint
    # would otherwise serve stale meters forever with zero log evidence
    # (httpx only logs requests that get a response). Attempt rate is capped
    # by the cache backoff, so this can't spam.
    token = _read_oauth_token(config_dir)
    if not token:
        # Once per item, not once per attempt: a registered account that was
        # never logged in has no keychain item at all, and it re-attempts every
        # PLAN_USAGE_RETRY_S — ~1400 identical lines a day otherwise.
        item = _keychain_item(config_dir)
        if item not in _warned_missing_token:
            _warned_missing_token.add(item)
            log.warning("plan usage: no valid OAuth token in keychain (%s)", item)
        return None
    try:
        resp = httpx.get(
            _OAUTH_USAGE_URL,
            headers={
                "Authorization": f"Bearer {token}",
                "anthropic-beta": "oauth-2025-04-20",
                "User-Agent": _claude_user_agent(),
            },
            timeout=10,
        )
        resp.raise_for_status()
        return parse_plan_usage(resp.json())
    except Exception as e:
        log.warning("plan usage fetch failed: %r", e)
        return None


def _refresh_plan_usage_into_cache(account: str, config_dir: str) -> None:
    try:
        result = fetch_plan_usage(config_dir)
        if result:
            now = int(time.time())
            result["fetched_at"] = now
            activity.record_usage_samples(
                [(now, account, k, m["utilization"], m.get("resets_at")) for k, m in result["meters"].items()]
            )
            attach_projections(result["meters"], now, account=account)
    except Exception:
        log.exception("plan usage: sample recording/projection failed")
        result = None
    with _plan_lock:
        if result:
            _plan_cache[account] = (time.time() + PLAN_USAGE_REFRESH_S, result)
        else:
            # Back off even on failure instead of re-hitting the endpoint on
            # every poll (it 429s readily), but at the shorter retry interval.
            # Keep the previously-cached data; the frontend renders its
            # fetched_at as a staleness marker.
            prev = _plan_cache.get(account, (0.0, None))[1]
            _plan_cache[account] = (time.time() + PLAN_USAGE_RETRY_S, prev)
        _plan_in_flight.discard(account)


def cached_plan_usage() -> dict[str, AccountUsage]:
    """Stale-while-revalidate, per account: {account_id: {available, meters,
    fetched_at}}. Serves each account's last successful fetch immediately and
    kicks off that account's background refresh whenever its next-attempt time
    has passed (PLAN_USAGE_REFRESH_S after a success, PLAN_USAGE_RETRY_S after
    a failure).

    Every registered account gets an entry every call, so one account's dead
    credential (missing keychain item, expired token) shows as
    {"available": False} instead of dropping the key and taking the other
    account's meters down with it. Before the first successful fetch that same
    shape stands in; the dashboard's next poll sees the real numbers.
    """
    now = time.time()
    out: dict[str, AccountUsage] = {}
    for acct in store.get_accounts():
        aid = acct.get("id")
        if not aid:
            continue
        with _plan_lock:
            next_at, data = _plan_cache.get(aid, (0.0, None))
            if now >= next_at and aid not in _plan_in_flight:
                _plan_in_flight.add(aid)
                _bg(f"plan-usage:{aid}", _refresh_plan_usage_into_cache, aid, acct.get("config_dir", ""))
        out[aid] = data if data else {"available": False}
    return out


# --- Antigravity (Google) quota: shown on the pill, read by nothing else ---
#
# `agy usage --json` reports each model group's weekly and five-hour limits as
# a fraction remaining. It goes to /api/state under its own key, never into
# usage_plan: routing, the session poke, usage alerts and projections all read
# usage_plan, and there is one Google account with nothing to route between.

_AGY_WINDOWS = {"5h": "session", "weekly": "week"}
# argv[0] of every agy child. Not `agy`: agent_processes takes a process of
# that name under a pane for an Antigravity agent, and a server started in a
# pane (the dev loop) would turn its own pane's card into one on every call.
_AGY_ARGV0 = "periscope-agy"
# One entry, same shape as a _plan_cache value plus the in-flight flag.
_antigravity: dict = {"next_at": 0.0, "data": None, "in_flight": False}
_antigravity_warned: set[str] = set()


def parse_antigravity_usage(data: dict) -> AccountUsage:
    """Map `agy usage --json` onto the pill's meters shape: remaining becomes
    used, session before week within a group. A bucket never drawn from (full,
    with agy's 1970 reset time) is left out, and so is one this cannot read (a
    window it has no word for, a missing field): the rest still show."""
    try:
        if data.get("status") != "SUCCESS":
            return {"available": False}
        groups = [(group["name"], list(group["buckets"])) for group in data["command"]["data"]["groups"]]
    except (AttributeError, KeyError, TypeError):
        return {"available": False}
    meters: dict[str, Meter] = {}
    for group_name, buckets in groups:
        name = re.sub(r"\s+models$", "", group_name, flags=re.IGNORECASE)
        rows: list[tuple[int, str, Meter]] = []
        for bucket in buckets:
            try:
                order = list(_AGY_WINDOWS).index(bucket["window"])
                resets_at = int(datetime.fromisoformat(bucket["reset_time"].replace("Z", "+00:00")).timestamp())
                used = (1 - float(bucket["remaining_fraction"])) * 100
                key = str(bucket["id"])
            except (AttributeError, KeyError, TypeError, ValueError):
                continue
            if used <= 0 and resets_at <= 0:
                continue
            rows.append(
                (
                    order,
                    key,
                    {
                        "label": f"{name} {_AGY_WINDOWS[bucket['window']]}",
                        "percent": round(used),
                        "utilization": used,
                        "resets_at": resets_at or None,
                    },
                )
            )
        meters.update({key: meter for _, key, meter in sorted(rows, key=lambda row: row[0])})
    return {"available": True, "meters": meters}


def run_agy(*args: str) -> subprocess.CompletedProcess | None:
    """One `agy <args>` call, or None when agy is not installed. `--log-file`
    goes before the subcommand (agy rejects it after) and keeps each call from
    leaving a ~13 KB log under ~/.gemini/antigravity-cli/log."""
    agy = session_status.pane_which("agy")
    if not agy:
        return None
    return subprocess.run(
        [_AGY_ARGV0, "--log-file", os.devnull, *args], executable=agy, capture_output=True, text=True, timeout=20
    )


def fetch_antigravity_usage() -> AccountUsage | None:
    """One `agy usage` call: the meters, {"available": False} when agy is not
    installed (nothing to show, and nothing to say), or None when the call
    fails or answers in a shape parse_antigravity_usage does not know."""
    result, kind, detail = None, "", ""
    try:
        proc = run_agy("usage", "--json")
        if proc is None:
            return {"available": False}
        if proc.returncode != 0:
            kind, detail = f"exit {proc.returncode}", proc.stderr.strip()[:200]
        else:
            result = parse_antigravity_usage(json.loads(proc.stdout))
            if not result.get("available"):
                result, kind = None, "unrecognised output"
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        kind, detail = type(e).__name__, str(e)[:200]
    # Once per kind of failure until a fetch works again: a logged-out agy
    # fails on every retry. Keyed on the kind, never the message, which can
    # carry a timestamp.
    if not kind:
        _antigravity_warned.clear()
    elif kind not in _antigravity_warned:
        _antigravity_warned.add(kind)
        log.warning("antigravity usage fetch failed (%s): %s", kind, detail)
    return result


def _refresh_antigravity_usage_into_cache() -> None:
    try:
        result = fetch_antigravity_usage()
    except Exception:
        log.exception("antigravity usage: fetch raised")
        result = None
    with _plan_lock:
        if result is None:
            # The last numbers stay; the pill dims a row whose fetched_at is old.
            _antigravity["next_at"] = time.time() + PLAN_USAGE_RETRY_S
        else:
            if result.get("available"):
                result["fetched_at"] = int(time.time())
            _antigravity.update(next_at=time.time() + PLAN_USAGE_REFRESH_S, data=result)
        _antigravity["in_flight"] = False


def cached_antigravity_usage() -> AccountUsage:
    """Stale-while-revalidate like cached_plan_usage: the last successful
    fetch, or {"available": False} before one, with a background refresh
    started whenever the next attempt is due."""
    with _plan_lock:
        if time.time() >= _antigravity["next_at"] and not _antigravity["in_flight"]:
            _antigravity["in_flight"] = True
            _bg("antigravity-usage", _refresh_antigravity_usage_into_cache)
        return _antigravity["data"] or {"available": False}


def refresh_plan_usage_now(account: str, config_dir: str) -> AccountUsage | None:
    """Synchronous, TTL-bypassing refresh of one account — the poke's
    verification step. BLOCKING (a live httpx call + an activity-DB write):
    call it from a worker thread, never from the event loop or a request
    handler.

    Claims the account's in-flight slot first and yields (returning whatever
    is cached) when a background refresh already holds it:
    `_refresh_plan_usage_into_cache` discards the marker unconditionally, so
    an unguarded second caller would drop the first's marker and the next
    `cached_plan_usage` poll would fire a duplicate into an endpoint that
    429s readily.

    The return is NOT guaranteed fresh: when the slot is already held this
    yields whatever is cached, and a failed refresh keeps the previous
    entry. A caller that needs a post-event reading must compare the
    payload's `fetched_at` against its event time and retry.
    """
    with _plan_lock:
        if account in _plan_in_flight:
            return _plan_cache.get(account, (0.0, None))[1]
        _plan_in_flight.add(account)
    _refresh_plan_usage_into_cache(account, config_dir)
    with _plan_lock:
        return _plan_cache.get(account, (0.0, None))[1]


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

    Unlike the burn flag it replaces, this touches no plan-usage state — no
    OAuth call, no account gate.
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
    (`launch_policy.walls`). Published on /api/state for Clawd's nap, so the
    header's two answers to "can anything launch?" come from one rule."""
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


# A lifted stretch of walls stays published for a day: Clawd plans only the
# day it's in.
WALL_SPAN_KEEP_S = 24 * 3600


def _minute_after(t: float) -> int:
    return (int(t) // 60 + 1) * 60


def next_wall_spans(spans: list[store.WallSpan], walls: dict | None, now: float) -> list[store.WallSpan]:
    """The stretches every account was walled, after a poll that found `walls`.

    `walls` says only whether they hold now, and until when. The first usage
    refresh past the reset drops them (up to PLAN_USAGE_REFRESH_S late), a pin
    change can drop them early, and walls just landed read like walls held all
    day. Clawd fixes each half hour's scene when it starts, so planning from
    `walls` alone switched the knock-off half under way at that refresh, and
    walls landing at 5:15 re-planned the 5:00 half. So each stretch is dated:
    `since` is the minute after the poll that found the walls up; `until`,
    their reset while they hold (None while no walling meter reports one),
    then no later than the minute after the poll that found them gone. The
    minute after, since the client counts whole minutes: a moment it drew
    before the poll must read the same after it."""
    last = spans[-1] if spans else None
    if walls is not None:
        if last and last["holding"]:
            spans = [*spans[:-1], {**last, "until": walls["until"]}]
        else:
            spans = [*spans, {"since": _minute_after(now), "until": walls["until"], "holding": True}]
    elif last and last["holding"]:
        gone = _minute_after(now)
        until = gone if last["until"] is None else min(last["until"], gone)
        spans = [*spans[:-1], {"since": last["since"], "until": until, "holding": False}]
    return [s for s in spans if s["holding"] or (s["until"] or 0) > now - WALL_SPAN_KEEP_S]


def wall_spans(walls: dict | None) -> list[dict]:
    """Record this poll's `walls` (next_wall_spans) and return the stretches as
    /api/state publishes them, `[{since, until}]` oldest first: Clawd naps and
    knocks off on these rather than on `walls`."""
    spans = store.update_wall_spans(lambda s: next_wall_spans(s, walls, time.time()))
    return [{"since": s["since"], "until": s["until"]} for s in spans]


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
