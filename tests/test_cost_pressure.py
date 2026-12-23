"""Pure unit tests for the cost-pressure decision core. No fixtures, no files."""

import dataclasses

import pytest

from periscope import cost_pressure as cp


def test_constants_match_the_calibrated_values():
    assert cp._BASE_CAP == 80_000
    assert cp._PAYBACK_CALLS_WARN == 4
    assert cp._PAYBACK_MINS_HOT == 2
    assert cp._ACTIVE_WITHIN_S == 300
    assert cp._CACHE_READ_MULT == 0.1
    assert cp._CACHE_WRITE_MULT == 2.0


def test_value_objects_are_frozen():
    rec = cp.UsageRecord(ts=1.0, ctx_tokens=100)
    with pytest.raises(dataclasses.FrozenInstanceError):
        rec.ctx_tokens = 200


def _rec(**over):
    """A well-formed assistant usage record, overridable per case."""
    rec = {
        "type": "assistant",
        "timestamp": "2026-08-19T12:00:00.000Z",
        "message": {
            "model": "claude-opus-5",
            "usage": {
                "input_tokens": 10,
                "cache_creation_input_tokens": 20,
                "cache_read_input_tokens": 300,
                "output_tokens": 40,
            },
        },
    }
    rec.update(over)
    return rec


def test_parse_sums_context_but_not_output():
    got = cp.parse_usage_record(_rec())
    assert got is not None
    assert got.ctx_tokens == 330  # 10 + 20 + 300; output is NOT context


def test_parse_reads_the_timestamp_as_epoch_seconds():
    got = cp.parse_usage_record(_rec())
    assert got is not None
    assert got.ts == 1787140800.0


def test_parse_rejects_synthetic_model():
    """Claude Code writes model=<synthetic> for interrupts, API errors and limit
    messages. Nine transcripts in the corpus END on one and nine BEGIN on one."""
    rec = _rec()
    rec["message"]["model"] = "<synthetic>"
    assert cp.parse_usage_record(rec) is None


def test_parse_rejects_all_zero_token_block():
    rec = _rec()
    rec["message"]["usage"] = {
        "input_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
        "output_tokens": 0,
    }
    assert cp.parse_usage_record(rec) is None


def test_parse_keeps_an_output_only_record():
    """Output-only is real work, not a synthetic placeholder — the four fields
    do not all sum to zero, so it survives even though its context is zero."""
    rec = _rec()
    rec["message"]["usage"] = {
        "input_tokens": 0,
        "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 0,
        "output_tokens": 99,
    }
    got = cp.parse_usage_record(rec)
    assert got is not None
    assert got.ctx_tokens == 0


def test_parse_rejects_non_assistant_and_missing_pieces():
    assert cp.parse_usage_record(_rec(type="user")) is None
    assert cp.parse_usage_record(_rec(timestamp=None)) is None
    assert cp.parse_usage_record(_rec(timestamp="not-a-date")) is None
    assert cp.parse_usage_record(_rec(message={})) is None
    assert cp.parse_usage_record(_rec(message={"model": "claude-opus-5"})) is None
    assert cp.parse_usage_record({}) is None


def test_summarize_tail_counts_only_records_at_or_after_cutoff():
    records = [
        cp.UsageRecord(ts=100.0, ctx_tokens=1000),
        cp.UsageRecord(ts=200.0, ctx_tokens=2000),
        cp.UsageRecord(ts=300.0, ctx_tokens=3000),
    ]
    got = cp.summarize_tail(records, cutoff=200.0)
    assert got.calls == 2
    assert got.cur_ctx == 3000
    assert got.last_ts == 300.0


def test_summarize_tail_keeps_cur_ctx_when_everything_predates_the_cutoff():
    """The parked case. A pane idle longer than the window has no records in it,
    but its debt is real and must still be reported."""
    records = [cp.UsageRecord(ts=100.0, ctx_tokens=600_000)]
    got = cp.summarize_tail(records, cutoff=99_999.0)
    assert got.calls == 0
    assert got.cur_ctx == 600_000
    assert got.last_ts == 100.0


def test_summarize_tail_on_no_records():
    got = cp.summarize_tail([], cutoff=0.0)
    assert got == cp.TailSummary(cur_ctx=None, last_ts=None, calls=0)


def test_summarize_tail_takes_the_last_record_not_the_largest():
    records = [
        cp.UsageRecord(ts=100.0, ctx_tokens=900_000),
        cp.UsageRecord(ts=200.0, ctx_tokens=50_000),
    ]
    got = cp.summarize_tail(records, cutoff=0.0)
    assert got.cur_ctx == 50_000


def _sample(**over):
    kw = {"cur_ctx": 300_000, "base_ctx": 50_000, "pace": 2.0, "last_ts": 1000.0}
    kw.update(over)
    return cp.CostSample(**kw)


def test_score_computes_payback_calls():
    # 2.0 * 50_000 / (0.1 * 250_000) == 4.0
    got = cp.score(_sample(), now=1000.0)
    assert got is not None
    assert got.payback_calls == 4.0
    assert got.payback_mins == 2.0  # 4 calls / 2.0 calls-per-min


def test_score_clamps_base_ctx_at_the_cap():
    """The clamp lives here, not in the reader — the reader stays honest about
    what it saw, and the clamp is testable without touching a file."""
    got = cp.score(_sample(base_ctx=500_000, cur_ctx=900_000), now=1000.0)
    assert got is not None
    # base clamped to 80_000: 2.0 * 80_000 / (0.1 * 820_000)
    assert round(got.payback_calls, 4) == round(160_000 / 82_000, 4)


def test_score_returns_none_when_there_is_nothing_to_say():
    assert cp.score(_sample(base_ctx=0), now=1000.0) is None
    assert cp.score(_sample(cur_ctx=50_000, base_ctx=50_000), now=1000.0) is None
    assert cp.score(_sample(cur_ctx=10_000, base_ctx=50_000), now=1000.0) is None


def test_score_bands_plain_above_the_warn_threshold():
    # base 50k, cur 100k -> debt 50k -> 2.0*50_000/(0.1*50_000) == 20 calls
    got = cp.score(_sample(cur_ctx=100_000), now=1000.0)
    assert got is not None
    assert got.band == "none"


def test_score_bands_warn_at_the_threshold():
    # pace=0 gives no payback_mins, which can never satisfy the hot branch —
    # pins this on warn instead of a disjunction that hot also satisfies.
    got = cp.score(_sample(pace=0.0), now=1000.0)  # exactly 4.0 calls
    assert got is not None
    assert got.band == "warn"
    assert got.payback_calls == 4.0


def test_score_bands_warn_just_above_the_hot_minutes_boundary():
    # payback_calls == 4.0 (the warn threshold) but pace is just slow enough
    # that payback_mins lands just past _PAYBACK_MINS_HOT -> stays warn.
    got = cp.score(_sample(pace=1.99), now=1000.0)
    assert got is not None
    assert got.payback_mins > cp._PAYBACK_MINS_HOT
    assert got.band == "warn"


def test_score_bands_hot_only_when_active_and_fast():
    fast = cp.score(_sample(pace=8.0), now=1000.0)  # 4 calls / 8 per min = 0.5 min
    assert fast is not None
    assert fast.band == "hot"
    assert fast.active is True


def test_score_parked_pane_is_warn_never_hot():
    """Idle past _ACTIVE_WITHIN_S: the remedy is a handoff, not /clear."""
    got = cp.score(_sample(pace=8.0), now=1000.0 + 301)
    assert got is not None
    assert got.active is False
    assert got.band == "warn"


def test_score_zero_pace_gives_no_payback_mins_and_never_hot():
    got = cp.score(_sample(pace=0.0), now=1000.0)
    assert got is not None
    assert got.payback_mins is None
    assert got.band == "warn"


def test_score_active_boundary_is_inclusive():
    assert cp.score(_sample(pace=8.0), now=1000.0 + 300).active is True
    assert cp.score(_sample(pace=8.0), now=1000.0 + 301).active is False


def test_hint_hot_names_the_payback_time_and_the_remedy():
    p = cp.Pressure(band="hot", active=True, cur_ctx=600_000, payback_calls=4.0, payback_mins=2.0)
    got = cp.hint(p)
    assert "600k" in got
    assert "2 min" in got
    assert "clearing" in got.lower()


def test_hint_hot_sub_minute_payback_reads_as_immediate_not_zero():
    p = cp.Pressure(band="hot", active=True, cur_ctx=600_000, payback_calls=4.0, payback_mins=0.4)
    got = cp.hint(p)
    assert "almost immediately" in got
    assert "~0 min" not in got


def test_hint_warn_parked_points_at_a_handoff_not_a_clear():
    p = cp.Pressure(band="warn", active=False, cur_ctx=600_000, payback_calls=4.0, payback_mins=None)
    got = cp.hint(p)
    assert "handoff" in got.lower()
    assert "clearing pays" not in got.lower()


def test_hint_warn_active_names_the_payback_in_calls():
    p = cp.Pressure(band="warn", active=True, cur_ctx=300_000, payback_calls=4.0, payback_mins=30.0)
    got = cp.hint(p)
    assert "300k" in got
    assert "4 calls" in got


def test_hint_warn_active_floors_sub_call_payback_at_one():
    p = cp.Pressure(band="warn", active=True, cur_ctx=900_000, payback_calls=0.3, payback_mins=30.0)
    got = cp.hint(p)
    assert "~1 call" in got
    assert "~0 call" not in got
    assert "1 calls" not in got  # floored to one, and singular reads as one


def test_hint_plain_says_clearing_would_not_pay_off_yet():
    p = cp.Pressure(band="none", active=True, cur_ctx=90_000, payback_calls=20.0, payback_mins=10.0)
    assert "wouldn't pay off yet" in cp.hint(p)


def test_fmt_tokens_rounds_to_k():
    assert cp.fmt_tokens(600_000) == "600k"
    assert cp.fmt_tokens(1_500) == "2k"
    assert cp.fmt_tokens(0) == "0k"


# --- THI-437: transcript fallback for model and context_pct ----------------


def test_parse_captures_trimmed_model_id():
    got = cp.parse_usage_record(_rec())
    assert got is not None
    assert got.model == "claude-opus-5"

    rec = _rec()
    rec["message"]["model"] = "  claude-opus-4-7  "
    got2 = cp.parse_usage_record(rec)
    assert got2 is not None and got2.model == "claude-opus-4-7"

    rec3 = _rec()
    rec3["message"]["model"] = ""
    got3 = cp.parse_usage_record(rec3)
    assert got3 is not None and got3.model is None


def test_summarize_tail_tracks_latest_non_empty_model_ignoring_cutoff():
    records = [
        cp.UsageRecord(ts=100.0, ctx_tokens=1000, model="claude-opus-4-7"),
        cp.UsageRecord(ts=200.0, ctx_tokens=2000, model="claude-sonnet-4-6"),
        cp.UsageRecord(ts=300.0, ctx_tokens=3000, model=None),
    ]
    got = cp.summarize_tail(records, cutoff=99_999.0)
    assert got.model == "claude-sonnet-4-6"
    assert got.calls == 0


@pytest.mark.parametrize(
    ("model_id", "cur_ctx", "configured", "expected"),
    [
        # Explicit [1m] suffix on transcript model id always wins
        ("claude-sonnet-4-6[1m]", 50_000, None, 1_000_000),
        ("claude-sonnet-4-5[1M]", 50_000, None, 1_000_000),
        # Matching-family [1m] on session_model / ANTHROPIC_MODEL enables 1M
        ("claude-sonnet-4-6", 50_000, "sonnet[1m]", 1_000_000),
        ("claude-opus-4-5-20251101", 50_000, "opus[1m]", 1_000_000),
        # Mismatched-family [1m] (e.g. stale launch env after /model haiku) is ignored
        ("claude-haiku-4-5-20251001", 50_000, "opus[1m]", 200_000),
        ("claude-sonnet-4-6", 50_000, "opus[1m]", 200_000),
        # Observed context above 200k proves a 1M window regardless of model id
        ("claude-sonnet-4-5-20250929", 250_000, None, 1_000_000),
        ("unknown-model", 300_000, None, 1_000_000),
        (None, 200_001, None, 1_000_000),
        # Native 1M models
        ("claude-opus-4-7", 50_000, None, 1_000_000),
        ("claude-opus-4-6", 50_000, None, 1_000_000),
        ("claude-opus-5", 50_000, None, 1_000_000),
        ("claude-opus-5-5", 50_000, None, 1_000_000),
        ("claude-fable-5", 50_000, None, 1_000_000),
        ("claude-fable-5-1", 50_000, None, 1_000_000),
        # Standard 200k models
        ("claude-opus-4-5-20251101", 50_000, None, 200_000),
        ("claude-opus-4-1-20250805", 50_000, None, 200_000),
        ("claude-opus-4-20250514", 50_000, None, 200_000),
        ("claude-sonnet-4-6", 50_000, None, 200_000),
        ("claude-sonnet-4-5-20250929", 50_000, None, 200_000),
        ("claude-haiku-4-5-20251001", 50_000, None, 200_000),
        ("claude-haiku-5-5", 50_000, None, 200_000),
        ("claude-3-5-sonnet-20241022", 50_000, None, 200_000),
        ("claude-3-opus-20240229", 50_000, None, 200_000),
        ("custom-model", 50_000, None, 200_000),
        (None, 50_000, None, 200_000),
    ],
)
def test_context_window_for(model_id, cur_ctx, configured, expected):
    assert cp.context_window_for(model_id, cur_ctx, configured_model=configured) == expected


@pytest.mark.parametrize(
    ("model_id", "window", "expected"),
    [
        ("claude-opus-4-7", 1_000_000, "Opus 4.7 (1M context)"),
        ("claude-opus-4-6", 1_000_000, "Opus 4.6 (1M context)"),
        ("claude-opus-4-6[1m]", None, "Opus 4.6 (1M context)"),
        ("claude-opus-4-5-20251101", 200_000, "Opus 4.5"),
        ("claude-opus-4-20250514", 200_000, "Opus 4"),
        ("claude-sonnet-4-6", 200_000, "Sonnet 4.6"),
        ("claude-sonnet-4-6", 1_000_000, "Sonnet 4.6 (1M context)"),
        ("claude-sonnet-4-5-20250929", 200_000, "Sonnet 4.5"),
        ("claude-haiku-4-5-20251001", 200_000, "Haiku 4.5"),
        ("claude-opus-5", 1_000_000, "Opus 5 (1M context)"),
        ("claude-opus-5-5", 1_000_000, "Opus 5.5 (1M context)"),
        ("claude-fable-5", 1_000_000, "Fable 5 (1M context)"),
        ("claude-3-7-sonnet-20250219", 200_000, "Sonnet 3.7"),
        ("claude-3-5-sonnet-20241022", 200_000, "Sonnet 3.5"),
        ("claude-3-opus-20240229", 200_000, "Opus 3"),
        ("us.anthropic.claude-sonnet-4-5-20250929-v1:0", 200_000, "Sonnet 4.5"),
        ("claude-sonnet-4-5@20250929", 200_000, "Sonnet 4.5"),
        ("custom-model", 200_000, "custom-model"),
        ("custom-model[1m]", 1_000_000, "custom-model (1M context)"),
    ],
)
def test_format_model(model_id, window, expected):
    assert cp.format_model(model_id, context_window=window) == expected


def test_fallback_context_and_model_rounds_clamps_and_handles_missing():
    s = _sample(cur_ctx=235_000, model="claude-opus-4-7")
    assert cp.fallback_context_and_model(s) == (24, "Opus 4.7 (1M context)")

    over = _sample(cur_ctx=1_200_000, model="claude-opus-4-7")
    assert cp.fallback_context_and_model(over) == (100, "Opus 4.7 (1M context)")

    sonnet_200k = _sample(cur_ctx=170_000, model="claude-sonnet-4-6")
    assert cp.fallback_context_and_model(sonnet_200k) == (85, "Sonnet 4.6")
    assert cp.fallback_context_and_model(sonnet_200k, configured_model="sonnet[1m]") == (
        17,
        "Sonnet 4.6 (1M context)",
    )

    # Output-only record (cur_ctx == 0) produces no misleading 0%, still formats model
    zero = _sample(cur_ctx=0, model="claude-opus-4-7")
    assert cp.fallback_context_and_model(zero) == (None, "Opus 4.7 (1M context)")

    # Missing model still produces context_pct
    no_model = _sample(cur_ctx=100_000, model=None)
    assert cp.fallback_context_and_model(no_model) == (50, None)


# --- THI-427: context window denominator & hints ---------------------------


@pytest.mark.parametrize(
    ("window", "expected"),
    [
        (200_000, "200k"),
        (1_000_000, "1M"),
        (2_000_000, "2M"),
        (128_000, "128k"),
    ],
)
def test_fmt_window(window, expected):
    assert cp.fmt_window(window) == expected


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("Opus 4.7 (1M context)", 1_000_000),
        ("Sonnet 4.6 (1M context)", 1_000_000),
        ("Sonnet 4.6 (200k context)", 200_000),
        ("claude-sonnet-4-6[1m]", 1_000_000),
        ("Opus 4.6", 1_000_000),
        ("Opus 4.7", 1_000_000),
        ("Fable 5", 1_000_000),
        ("Sonnet 4.6", 200_000),
        ("Sonnet 4.5", 200_000),
        ("Haiku 4.5", 200_000),
        ("Opus 4.5", 200_000),
        ("Opus 4", 200_000),
        ("claude-opus-4-7", 1_000_000),
        ("claude-sonnet-4-6", 200_000),
        ("gpt-5.4", None),
        ("", None),
        (None, None),
    ],
)
def test_context_window_for_display_model(model, expected):
    assert cp.context_window_for_display_model(model) == expected


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("Opus 4.7 (1M context)", 1_000_000),
        ("Sonnet 4.6 (200k context)", 200_000),
        ("claude-sonnet-4-6[1m]", 1_000_000),
        ("Sonnet 4.6", None),
        ("Opus 4.7", None),
        ("custom-proxy", None),
        (None, None),
    ],
)
def test_explicit_context_window(model, expected):
    assert cp.explicit_context_window(model) == expected


def test_context_window_for_combines_display_model_observed_usage_and_config():
    # Observed cur_ctx > 200k always proves 1M even against bare/200k labels
    assert cp.context_window_for("claude-sonnet-4-6", 350_000, display_model="Sonnet 4.6") == 1_000_000
    assert cp.context_window_for("claude-sonnet-4-6", 350_000, display_model="Sonnet 4.6 (200k context)") == 1_000_000
    # Explicit (200k context) beats a stale pre-switch 1M sample when cur_ctx <= 200k
    assert (
        cp.context_window_for(
            "claude-opus-4-7",
            100_000,
            configured_model="opus[1m]",
            display_model="Sonnet 4.6 (200k context)",
        )
        == 200_000
    )
    # Bare display label consults matching configured_model [1m]
    assert (
        cp.context_window_for(
            "claude-sonnet-4-6",
            150_000,
            configured_model="sonnet[1m]",
            display_model="Sonnet 4.6",
        )
        == 1_000_000
    )
    # Mismatched configured_model [1m] is ignored on a bare display label
    assert (
        cp.context_window_for(
            "claude-sonnet-4-6",
            150_000,
            configured_model="opus[1m]",
            display_model="Sonnet 4.6",
        )
        == 200_000
    )
    # Unrecognized display model falls back to sample.model + configured_model
    assert (
        cp.context_window_for(
            "claude-sonnet-4-6",
            100_000,
            configured_model="sonnet[1m]",
            display_model="custom-proxy",
        )
        == 1_000_000
    )


def test_hint_includes_context_window_denominator_when_provided():
    hot = cp.Pressure(band="hot", active=True, cur_ctx=600_000, payback_calls=4.0, payback_mins=2.0)
    assert "600k of a 1M context" in cp.hint(hot, context_window=1_000_000)

    hot_fast = cp.Pressure(band="hot", active=True, cur_ctx=150_000, payback_calls=2.0, payback_mins=0.3)
    assert "150k of a 200k context" in cp.hint(hot_fast, context_window=200_000)

    parked = cp.Pressure(band="warn", active=False, cur_ctx=600_000, payback_calls=4.0, payback_mins=None)
    assert "600k of a 1M context" in cp.hint(parked, context_window=1_000_000)

    warn = cp.Pressure(band="warn", active=True, cur_ctx=120_000, payback_calls=3.0, payback_mins=30.0)
    assert "120k of a 200k context" in cp.hint(warn, context_window=200_000)

    plain = cp.Pressure(band="none", active=True, cur_ctx=90_000, payback_calls=20.0, payback_mins=10.0)
    assert "(90k of 200k)" in cp.hint(plain, context_window=200_000)
