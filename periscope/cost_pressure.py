"""Pure decision core for per-pane cost pressure.

No I/O, no threads, no state. Every ambiguous choice in this feature lives in
exactly one function here, which is what makes `usage.py`'s readers thin and
this module testable with zero fixtures. Modelled on `narrator.py`, whose
decision core is pure for the same reason.

The model: a Claude pane re-sends its whole conversation on every API call,
billed at the cache-read rate. A long-running pane therefore overpays on every
future call by an amount set by how far its context has grown past a fresh
start. Clearing costs one cache WRITE of the base context and then makes every
subsequent call cheap, so the question "should this be cleared" reduces to "how
many calls until that write pays for itself".
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from periscope.launch_policy import model_family

Band = Literal["none", "warn", "hot"]

# Above the measured fresh-session ceiling (p50 50.7k, p95 67.9k, max 71.0k on
# this machine's corpus), so a genuinely fresh session is never clamped, while a
# transcript that inherited history stays an order of magnitude above it.
_BASE_CAP = 80_000

# Measured p50 of payback_calls across sessions active in the last 7 days.
# Warn is deliberately common: most working panes ARE past break-even, and warn
# is a recolour of a number already on screen rather than a new mark.
_PAYBACK_CALLS_WARN = 4

# Hot must stay rare — its remedy (/clear) is disruptive. An earlier value of 5
# put 12 of 15 recently-active panes in hot.
_PAYBACK_MINS_HOT = 2

# A pane with no API call in five minutes is not working, so it gets the parked
# remedy ("write a handoff") rather than the active one ("clear now").
_ACTIVE_WITHIN_S = 300

# Ratios to base input price, identical across every current model — which is
# why this feature is model-independent and never shows dollars.
_CACHE_READ_MULT = 0.1  # re-reading the whole context, once per API call
_CACHE_WRITE_MULT = 2.0  # re-writing base_ctx on the 1h TTL a subscription gets

_CTX_200K = 200_000
_CTX_1M = 1_000_000
_1M_SUFFIX_RE = re.compile(r"\[1m\]", re.IGNORECASE)
_BRACKET_SUFFIX_RE = re.compile(r"\[[^\]]*\]$")
_DISPLAY_1M_RE = re.compile(r"\(\s*1m\b", re.IGNORECASE)
_DISPLAY_200K_RE = re.compile(r"\(\s*200k\b", re.IGNORECASE)
_DISPLAY_MODEL_RE = re.compile(
    r"^(?P<family>opus|sonnet|haiku|fable)\s+(?P<major>\d{1,2})(?:\.(?P<minor>\d{1,2}))?\b",
    re.IGNORECASE,
)

# Claude 4+ API ids: claude-opus-4-7, claude-sonnet-4-5-20250929, claude-opus-5,
# claude-fable-5-1, plus Bedrock (us.anthropic.…-v1:0) and Vertex (…@YYYYMMDD).
_MODEL_V4_RE = re.compile(
    r"^(?:[a-z0-9-]+\.)?(?:anthropic\.)?claude-(?P<family>[a-z]+)-(?P<major>\d{1,2})"
    r"(?:-(?P<minor>\d{1,2})(?=[-@:\[]|$))?"
    r"(?:(?:-\d{8}|@\d{8}|-latest)?(?:-v\d+(?::\d+)?)?(?:\[[^\]]*\])?)?$",
    re.IGNORECASE,
)
# Claude 3.x API ids: claude-3-5-sonnet-20241022, claude-3-opus-20240229.
_MODEL_V3_RE = re.compile(
    r"^(?:[a-z0-9-]+\.)?(?:anthropic\.)?claude-(?P<major>\d{1,2})"
    r"(?:-(?P<minor>\d{1,2}))?-(?P<family>[a-z]+)"
    r"(?:(?:-\d{8}|@\d{8}|-latest)?(?:-v\d+(?::\d+)?)?(?:\[[^\]]*\])?)?$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class UsageRecord:
    """One real assistant response's usage, already validated."""

    ts: float
    ctx_tokens: int  # input + cache_creation + cache_read
    model: str | None = None


@dataclass(frozen=True)
class TailSummary:
    """What one pass over a transcript tail yields."""

    cur_ctx: int | None  # last record's context, IGNORING the cutoff
    last_ts: float | None
    calls: int  # records at/after the cutoff — API calls, not prompts
    model: str | None = None  # last non-empty model, IGNORING the cutoff


@dataclass(frozen=True)
class CostSample:
    """Clock-free measurement for one pane. This is what the cache holds."""

    cur_ctx: int
    base_ctx: int
    pace: float  # calls per minute over the pace-measurement window
    last_ts: float
    model: str | None = None


@dataclass(frozen=True)
class Pressure:
    """A scored sample, ready to render."""

    band: Band
    active: bool
    cur_ctx: int
    payback_calls: float
    payback_mins: float | None  # None when pace is zero


def parse_usage_record(rec: dict) -> UsageRecord | None:
    """One record from a session JSONL, or None if it is not a real API call.

    Rejecting the right records is the whole job. Claude Code writes an
    `assistant` record with `model: "<synthetic>"` and a fully-populated but
    all-zero usage block for interrupts, API errors and rate-limit messages.
    Unfiltered, those break the signal in both directions, and they land exactly
    when the user is already looking at the dashboard: one real transcript ends
    with a zero record reading "You've reached your Fable 5 limit" immediately
    after a 503,613-token record. Ending on one would report cur_ctx=0 and paint
    a half-million-token pane plain; beginning on one would report base_ctx=0 and
    paint it hot instantly.

    Sidechain records need no filter: on Claude Code 2.1.236 subagent transcripts
    live in a sibling `<session-uuid>/subagents/` directory, and zero of 72,999
    August usage records in main transcripts carry `isSidechain: true`. Re-verify
    if record shapes change.
    """
    if not isinstance(rec, dict):
        return None
    if rec.get("type") != "assistant":
        return None
    message = rec.get("message") or {}
    raw_model = message.get("model")
    if raw_model == "<synthetic>":
        return None
    usage = message.get("usage") or {}
    if not usage:
        return None

    ts_str = rec.get("timestamp")
    if not isinstance(ts_str, str):
        return None
    try:
        ts = datetime.fromisoformat(ts_str.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None

    fresh = int(usage.get("input_tokens") or 0)
    written = int(usage.get("cache_creation_input_tokens") or 0)
    read = int(usage.get("cache_read_input_tokens") or 0)
    out = int(usage.get("output_tokens") or 0)
    # An all-zero block is a synthetic placeholder even when the model field
    # doesn't say so. An output-only record is real work and survives.
    if fresh + written + read + out == 0:
        return None

    model = raw_model.strip() if isinstance(raw_model, str) and raw_model.strip() else None
    return UsageRecord(ts=ts, ctx_tokens=fresh + written + read, model=model)


def summarize_tail(records: Iterable[UsageRecord], *, cutoff: float) -> TailSummary:
    """Reduce one pass over a transcript tail.

    `cur_ctx`, `last_ts`, and `model` IGNORE the cutoff; `calls` respects it.
    That asymmetry is the parked case: a pane idle longer than the pace window
    has no records inside it, but its context debt is real and is owed the
    moment it resumes. Filtering everything by the cutoff would silence exactly
    the panes the parked remedy exists for.
    """
    cur_ctx: int | None = None
    last_ts: float | None = None
    model: str | None = None
    calls = 0
    for rec in records:
        cur_ctx = rec.ctx_tokens
        last_ts = rec.ts
        if rec.model:
            model = rec.model
        if rec.ts >= cutoff:
            calls += 1
    return TailSummary(cur_ctx=cur_ctx, last_ts=last_ts, calls=calls, model=model)


def score(sample: CostSample, *, now: float) -> Pressure | None:
    """Band one pane's measurement against a fresh clock, or None for silence.

    None is the single "no annotation" contract, covering both a base we cannot
    trust (<= 0) and a pane that has not grown past its own fresh start
    (debt <= 0). The caller already handles absence for panes with no session
    and no usage record, so this collapses three silent paths into one.

    Scoring happens here rather than at cache-refresh time because `active` is a
    clock comparison and the cache is up to 60s stale — freezing `active` at
    refresh time would keep showing the active remedy for a minute after a pane
    stopped working.
    """
    base = min(sample.base_ctx, _BASE_CAP)
    if base <= 0:
        return None
    debt = sample.cur_ctx - base
    if debt <= 0:
        return None

    payback_calls = (_CACHE_WRITE_MULT * base) / (_CACHE_READ_MULT * debt)
    payback_mins = payback_calls / sample.pace if sample.pace > 0 else None
    active = (now - sample.last_ts) <= _ACTIVE_WITHIN_S

    band: Band = "none"
    if payback_calls <= _PAYBACK_CALLS_WARN:
        band = "warn"
        if active and payback_mins is not None and payback_mins <= _PAYBACK_MINS_HOT:
            band = "hot"

    return Pressure(
        band=band,
        active=active,
        cur_ctx=sample.cur_ctx,
        payback_calls=payback_calls,
        payback_mins=payback_mins,
    )


def fmt_tokens(n: int) -> str:
    """600_000 -> '600k'. The frontend formats its own chip text; this is only
    for the sentence, and the two-line duplication is cheaper than shipping a
    pre-formatted display string for one chip."""
    return f"{round(n / 1000)}k"


def fmt_window(n: int) -> str:
    """Format a context window size for display: 200_000 -> '200k', 1_000_000 -> '1M'."""
    if n >= 1_000_000 and n % 1_000_000 == 0:
        return f"{n // 1_000_000}M"
    return f"{round(n / 1000)}k"


def hint(p: Pressure, *, context_window: int | None = None) -> str:
    """The tooltip sentence. Separate from score() on purpose: copy churns and
    banding does not, so editing a sentence must not touch an arithmetic test.

    The spec's fifth case ("plain, no cost data") is a frontend default, not a
    string from here — in that case the server sends nothing at all.
    """
    ctx = fmt_tokens(p.cur_ctx)
    win = fmt_window(context_window) if context_window else None
    span = f"{ctx} of a {win} context" if win else f"{ctx} of context"
    if p.band == "hot" and p.payback_mins is not None:
        if p.payback_mins < 1:
            return f"each call re-reads {span}; clearing pays for itself almost immediately at this pace"
        return f"each call re-reads {span}; clearing pays for itself in ~{round(p.payback_mins)} min at this pace"
    if p.band == "warn" and not p.active:
        return f"carrying {span} — write a handoff before resuming rather than picking this up as-is"
    if p.band == "warn":
        calls = max(1, round(p.payback_calls))
        return f"carrying {span}; clearing pays back in ~{calls} call{'' if calls == 1 else 's'}"
    detail = f"{ctx} of {win}" if win else ctx
    return f"context window used — clearing this wouldn't pay off yet ({detail})"


def _is_native_1m(family: str, major: int, minor: int | None) -> bool:
    return family == "fable" or (family == "opus" and (major, minor or 0) >= (4, 6))


def _parse_model_id(model_id: str) -> tuple[str, int, int | None] | None:
    """Parse an Anthropic model id into (family, major, minor), or None."""
    m = _MODEL_V4_RE.match(model_id) or _MODEL_V3_RE.match(model_id)
    if not m:
        return None
    family = m.group("family").lower()
    major = int(m.group("major"))
    minor = int(m.group("minor")) if m.group("minor") is not None else None
    return family, major, minor


def explicit_context_window(model: str | None) -> int | None:
    """Return an explicitly tagged context window (`(1M context)`, `[1m]`,
    `(200k context)`) on a model string, or None when the string carries no
    explicit window annotation."""
    if not model or not isinstance(model, str):
        return None
    raw = model.strip()
    if not raw:
        return None
    if _DISPLAY_1M_RE.search(raw) or _1M_SUFFIX_RE.search(raw):
        return _CTX_1M
    if _DISPLAY_200K_RE.search(raw):
        return _CTX_200K
    return None


def context_window_for_display_model(model: str | None) -> int | None:
    """Infer context window size (200k vs 1M) from a status-line display label
    like 'Opus 4.7 (1M context)' or 'Sonnet 4.6', or None when unrecognized."""
    explicit = explicit_context_window(model)
    if explicit is not None:
        return explicit
    if not model or not isinstance(model, str):
        return None
    raw = model.strip()
    if not raw:
        return None
    m = _DISPLAY_MODEL_RE.match(raw)
    if m:
        family = m.group("family").lower()
        major = int(m.group("major"))
        minor = int(m.group("minor")) if m.group("minor") is not None else None
        return _CTX_1M if _is_native_1m(family, major, minor) else _CTX_200K
    parsed = _parse_model_id(raw)
    if parsed is not None:
        return _CTX_1M if _is_native_1m(*parsed) else _CTX_200K
    return None


def context_window_for(
    model_id: str | None,
    cur_ctx: int,
    *,
    configured_model: str | None = None,
    display_model: str | None = None,
) -> int:
    """Infer the session's context window size (200k vs 1M) combining all
    available evidence (THI-437, THI-427):

    1. Observed usage (`cur_ctx > 200k`) always proves a 1M window, so a pane
       can never report e.g. '350k of a 200k context'.
    2. An explicit window tag on `display_model` (`(1M context)`, `[1m]`,
       `(200k context)`) or `[1m]` on `model_id` is authoritative.
    3. A matching-family `[1m]` `configured_model` (`session_model` / launch
       env) upgrades a bare model label (like 'Sonnet 4.6' or
       'claude-sonnet-4-6') to 1M.
    4. Otherwise fall back to the recognized `display_model` family default,
       then `model_id` native 1M rules (Opus 4.6+, Fable), else 200k."""
    if cur_ctx > _CTX_200K:
        return _CTX_1M
    explicit = explicit_context_window(display_model)
    if explicit is not None:
        return explicit
    if model_id and _1M_SUFFIX_RE.search(model_id):
        return _CTX_1M
    if configured_model and _1M_SUFFIX_RE.search(configured_model):
        ref_model = display_model if (display_model and model_family(display_model) is not None) else model_id
        if not ref_model:
            return _CTX_1M
        cfg_fam = model_family(configured_model)
        mod_fam = model_family(ref_model)
        if (cfg_fam is not None and cfg_fam == mod_fam) or _BRACKET_SUFFIX_RE.sub(
            "", configured_model
        ).lower() == ref_model.lower():
            return _CTX_1M
    if display_model:
        inferred = context_window_for_display_model(display_model)
        if inferred is not None:
            return inferred
    parsed = _parse_model_id(model_id) if model_id else None
    if parsed is not None and _is_native_1m(*parsed):
        return _CTX_1M
    return _CTX_200K


def format_model(model_id: str, *, context_window: int | None = None) -> str:
    """Format a transcript model id to match Claude's status-line display
    shape (e.g. 'claude-opus-4-7' -> 'Opus 4.7 (1M context)').

    RailRows.jsx (`shortModel`) and sessionPickers.js (`modelShown`) both strip
    trailing `(...)` for compact display while keeping the full string in the
    hover tooltip, so matching STATUS_RE's format lights up every UI surface
    with no frontend changes."""
    raw = model_id.strip()
    is_1m = context_window == _CTX_1M or bool(_1M_SUFFIX_RE.search(raw))
    parsed = _parse_model_id(raw)
    if parsed is not None:
        family, major, minor = parsed
        ver = f"{major}.{minor}" if minor is not None else str(major)
        base = f"{family.capitalize()} {ver}"
    else:
        base = _BRACKET_SUFFIX_RE.sub("", raw).strip() if is_1m else raw
    return f"{base} (1M context)" if is_1m else base


def fallback_context_and_model(
    sample: CostSample,
    *,
    configured_model: str | None = None,
    context_window: int | None = None,
) -> tuple[int | None, str | None]:
    """Derive (context_pct, model) from a cached transcript sample when
    STATUS_RE did not parse the pane's status line."""
    window = (
        context_window
        if context_window is not None
        else context_window_for(sample.model, sample.cur_ctx, configured_model=configured_model)
    )
    pct = min(100, round(sample.cur_ctx * 100 / window)) if sample.cur_ctx > 0 else None
    model = format_model(sample.model, context_window=window) if sample.model else None
    return pct, model
