"""Claude usage tracking: JSONL parsing + OAuth plan-usage endpoint."""

import json as _json

from periscope.usage import compute_claude_usage, parse_plan_usage


def test_parse_plan_usage_empty_input_returns_unavailable():
    """parse_plan_usage on {} returns {'available': False, 'meters': {}}."""
    out = parse_plan_usage({})
    assert out == {"available": False, "meters": {}}


def test_parse_plan_usage_maps_meters_and_skips_nulls():
    """Real response shape: present meters map to dashboard keys with epoch
    reset timestamps; null meters (no Opus meter on this plan) are skipped."""
    sample = {
        "five_hour": {"utilization": 52.0, "resets_at": "2026-06-11T18:39:59.916459+00:00"},
        "seven_day": {"utilization": 43.0, "resets_at": "2026-06-14T13:59:59.916478+00:00"},
        "seven_day_opus": None,
        "seven_day_sonnet": {"utilization": 0.0, "resets_at": "2026-06-14T14:00:00.916486+00:00"},
        "extra_usage": {"is_enabled": False},
    }
    out = parse_plan_usage(sample)
    assert out["available"] is True
    assert set(out["meters"].keys()) == {"session", "week_all", "week_sonnet"}
    sess = out["meters"]["session"]
    assert sess["label"] == "Current session"
    assert sess["percent"] == 52
    assert sess["resets_at"] == 1781203199  # 2026-06-11T18:39:59Z
    # 0% utilization is a real meter, not a missing one.
    assert out["meters"]["week_sonnet"]["percent"] == 0


def test_parse_plan_usage_includes_opus_meter_when_present():
    sample = {
        "five_hour": {"utilization": 10.0, "resets_at": "2026-06-11T18:00:00+00:00"},
        "seven_day_opus": {"utilization": 88.4, "resets_at": "2026-06-14T14:00:00+00:00"},
    }
    out = parse_plan_usage(sample)
    assert out["meters"]["week_opus"]["percent"] == 88
    assert out["meters"]["week_opus"]["label"] == "Current week (Opus only)"


def test_parse_plan_usage_includes_scoped_model_meter_when_active():
    """An active per-model weekly sub-limit (Fable) in the `limits` array
    surfaces as week_<slug>; scope.model.display_name names it."""
    sample = {
        "five_hour": {"utilization": 6.0, "resets_at": "2026-07-01T17:10:00+00:00"},
        "limits": [
            {
                "kind": "weekly_scoped",
                "group": "weekly",
                "percent": 31,
                "is_active": True,
                "resets_at": "2026-07-05T14:00:00+00:00",
                "scope": {"model": {"id": "fable-5", "display_name": "Fable"}},
            }
        ],
    }
    out = parse_plan_usage(sample)
    assert out["meters"]["week_fable"]["percent"] == 31
    assert out["meters"]["week_fable"]["label"] == "Current week (Fable only)"


def test_parse_plan_usage_surfaces_scoped_meter_with_usage_but_not_active():
    """is_active means 'currently-binding limit', not 'has usage' — it stays
    False while Fable accumulates below its cap. Any percent > 0 surfaces it."""
    sample = {
        "five_hour": {"utilization": 6.0, "resets_at": "2026-07-01T17:10:00+00:00"},
        "limits": [
            {
                "kind": "weekly_scoped",
                "group": "weekly",
                "percent": 1,
                "is_active": False,
                "resets_at": "2026-07-05T14:00:00+00:00",
                "scope": {"model": {"id": None, "display_name": "Fable"}},
            }
        ],
    }
    out = parse_plan_usage(sample)
    assert out["meters"]["week_fable"]["percent"] == 1


def test_parse_plan_usage_skips_dormant_scoped_model_meter():
    """A scoped limit with is_active=False AND percent 0 (the pre-launch
    dormant state) is NOT surfaced — matches null seven_day_opus/sonnet."""
    sample = {
        "five_hour": {"utilization": 6.0, "resets_at": "2026-07-01T17:10:00+00:00"},
        "limits": [
            {
                "kind": "weekly_scoped",
                "group": "weekly",
                "percent": 0,
                "is_active": False,
                "resets_at": None,
                "scope": {"model": {"id": None, "display_name": "Fable"}},
            }
        ],
    }
    out = parse_plan_usage(sample)
    assert "week_fable" not in out["meters"]


def test_parse_plan_usage_tolerates_bad_resets_at():
    """A malformed resets_at yields resets_at=None, not a parse failure."""
    sample = {"five_hour": {"utilization": 5.0, "resets_at": "soon"}}
    out = parse_plan_usage(sample)
    assert out["available"] is True
    assert out["meters"]["session"]["percent"] == 5
    assert out["meters"]["session"]["resets_at"] is None


def test_compute_claude_usage_returns_unavailable_when_dir_missing(monkeypatch, tmp_path):
    """When ~/.claude/projects/ doesn't exist, available=False."""
    monkeypatch.setattr("periscope.usage._CLAUDE_PROJECTS", tmp_path / "no-such")
    out = compute_claude_usage()
    assert out == {"available": False}


def test_compute_claude_usage_returns_zero_for_empty_dir(monkeypatch, tmp_path):
    """Empty projects dir: available=True, all counters zero, reset_at=None."""
    monkeypatch.setattr("periscope.usage._CLAUDE_PROJECTS", tmp_path)
    out = compute_claude_usage()
    assert isinstance(out, dict)
    assert out["available"] is True
    assert out["messages"] == 0
    assert out["total_tokens"] == 0
    assert out["reset_at"] is None


# --- attach_projections: "on track to blow the limit" heuristics ---------

from periscope.usage import attach_projections

NOW = 1_800_000_000


def _meter(utilization, resets_at, key="session"):
    return {
        key: {"label": "x", "percent": round(utilization), "utilization": float(utilization), "resets_at": resets_at}
    }


def _no_samples(_meter_key, _since):
    return []


def test_projected_percent_average_pace():
    """Halfway through the 5h window at 60% -> on pace for 120%."""
    meters = _meter(60.0, NOW + int(2.5 * 3600))
    attach_projections(meters, NOW, samples_for=_no_samples)
    assert meters["session"]["projected_percent"] == 120
    assert meters["session"]["limit_at"] is None


def test_projected_percent_suppressed_early_in_window():
    """10 minutes into a 5h window (3% elapsed) the ratio explodes — None."""
    meters = _meter(2.0, NOW + 5 * 3600 - 600)
    attach_projections(meters, NOW, samples_for=_no_samples)
    assert meters["session"]["projected_percent"] is None


def test_projections_none_without_resets_at():
    meters = _meter(50.0, None)
    attach_projections(meters, NOW, samples_for=_no_samples)
    assert meters["session"]["projected_percent"] is None
    assert meters["session"]["limit_at"] is None


def test_limit_at_from_recent_slope():
    """40% -> 70% over the last hour; at that rate 100% lands in 1h,
    before the reset 2.5h out."""
    meters = _meter(70.0, NOW + int(2.5 * 3600))
    samples = lambda k, since: [(NOW - 3600, 40.0), (NOW, 70.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["limit_at"] == NOW + 3600


def test_limit_at_none_when_eta_lands_after_reset():
    """Slow burn: 100% would land after resets_at -> never blows -> None."""
    meters = _meter(52.0, NOW + int(2.5 * 3600))
    samples = lambda k, since: [(NOW - 3600, 40.0), (NOW, 52.0)]  # 4h to 100
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["limit_at"] is None


def test_limit_at_none_for_flat_or_falling_slope():
    meters = _meter(50.0, NOW + 4 * 3600)
    samples = lambda k, since: [(NOW - 3600, 50.0), (NOW, 50.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["limit_at"] is None


def test_limit_at_none_when_samples_span_too_short():
    meters = _meter(50.0, NOW + 4 * 3600)
    samples = lambda k, since: [(NOW - 300, 40.0), (NOW, 50.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["limit_at"] is None


def test_limit_at_clamped_to_now_when_already_at_100():
    meters = _meter(101.0, NOW + 3600)
    samples = lambda k, since: [(NOW - 3600, 80.0), (NOW, 101.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["limit_at"] == NOW


def test_weekly_meter_uses_seven_day_window():
    """3.5 days into the week at 80% -> on pace for 160%."""
    meters = {"week_all": {"label": "x", "percent": 80, "utilization": 80.0, "resets_at": NOW + int(3.5 * 86400)}}
    attach_projections(meters, NOW, samples_for=_no_samples)
    assert meters["week_all"]["projected_percent"] == 160


def test_projected_recent_extrapolates_current_burn():
    """40% -> 70% over the last hour (30%/h), 2.5h to reset -> 70 + 75 = 145."""
    meters = _meter(70.0, NOW + int(2.5 * 3600))
    samples = lambda k, since: [(NOW - 3600, 40.0), (NOW, 70.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["session"]["projected_recent"] == 145


def test_hot_when_recent_rate_at_least_twice_even_burn():
    """Even burn for the 5h session window is 20%/h; 30%/h is warm (not
    hot), 40%/h is hot."""
    warm = _meter(50.0, NOW + 3600)
    samples = lambda k, since: [(NOW - 3600, 20.0), (NOW, 50.0)]  # 30%/h
    attach_projections(warm, NOW, samples_for=samples)
    assert warm["session"]["hot"] is False

    hot = _meter(60.0, NOW + 3600)
    samples = lambda k, since: [(NOW - 3600, 20.0), (NOW, 60.0)]  # 40%/h
    attach_projections(hot, NOW, samples_for=samples)
    assert hot["session"]["hot"] is True


def test_projected_recent_and_hot_default_none_false():
    meters = _meter(50.0, NOW + 3600)
    attach_projections(meters, NOW, samples_for=_no_samples)
    assert meters["session"]["projected_recent"] is None
    assert meters["session"]["hot"] is False


# --- weekly meters: duty-cycle-adjusted recent burn (24h slope) -----------


def _week(utilization, resets_at):
    return {
        "week_all": {
            "label": "x",
            "percent": round(utilization),
            "utilization": float(utilization),
            "resets_at": resets_at,
        }
    }


def test_weekly_recent_burn_uses_24h_slope_window():
    seen = []

    def samples(k, since):
        seen.append(since)
        return []

    meters = _week(50.0, NOW + 3 * 86400)
    attach_projections(meters, NOW, samples_for=samples)
    assert seen == [NOW - 86400]


def test_weekly_recent_burn_needs_12h_of_samples():
    """A hot 6 active hours must NOT extrapolate across the whole week —
    suppressed until the slope spans a sleep/work cycle."""
    meters = _week(50.0, NOW + 3 * 86400)
    samples = lambda k, since: [(NOW - 6 * 3600, 40.0), (NOW, 50.0)]
    attach_projections(meters, NOW, samples_for=samples)
    assert meters["week_all"]["projected_recent"] is None
    assert meters["week_all"]["hot"] is False
    assert meters["week_all"]["limit_at"] is None


def test_weekly_hot_means_a_full_hot_day():
    """Even-burn for the week is ~14.3%/day. 30%/day over the last 24h
    (sleep included) is hot; 20%/day is not."""
    hot = _week(40.0, NOW + 3 * 86400)
    samples = lambda k, since: [(NOW - 86400, 10.0), (NOW, 40.0)]
    attach_projections(hot, NOW, samples_for=samples)
    assert hot["week_all"]["hot"] is True
    # 40% + 30%/day * 3 days = 130
    assert hot["week_all"]["projected_recent"] == 130

    warm = _week(30.0, NOW + 3 * 86400)
    samples = lambda k, since: [(NOW - 86400, 10.0), (NOW, 30.0)]
    attach_projections(warm, NOW, samples_for=samples)
    assert warm["week_all"]["hot"] is False


def test_parse_plan_usage_warns_once_on_live_unknown_meter(caplog):
    """A codename field going non-null logs a warning (once) instead of
    being silently dropped; null codename fields stay quiet."""
    import logging

    import periscope.usage as usage

    usage._warned_unknown_fields.clear()
    sample = {
        "five_hour": {"utilization": 10.0, "resets_at": "2026-06-11T18:00:00+00:00"},
        "seven_day_omelette": {"utilization": 12.0, "resets_at": "2026-06-14T14:00:00+00:00"},
        "cinder_cove": None,
    }
    with caplog.at_level(logging.WARNING):
        parse_plan_usage(sample)
        parse_plan_usage(sample)  # second call must not re-warn
    hits = [r for r in caplog.records if "unmapped meter" in r.message]
    assert len(hits) == 1
    assert "seven_day_omelette" in hits[0].getMessage()


# --- fetch failure visibility + cache backoff ---


def test_fetch_plan_usage_warns_when_token_missing(caplog, monkeypatch):
    """A missing/expired keychain token logs a warning instead of silently
    serving stale meters forever."""
    import logging

    import periscope.usage as usage

    monkeypatch.setattr(usage, "_read_oauth_token", lambda cfg: None)
    # The warning dedupes per keychain item across the process, so an earlier
    # test that hit the same item would otherwise silence this one.
    monkeypatch.setattr(usage, "_warned_missing_token", set())
    with caplog.at_level(logging.WARNING):
        assert usage.fetch_plan_usage() is None
    assert any("no valid OAuth token" in r.getMessage() for r in caplog.records)


def test_fetch_plan_usage_warns_on_http_failure(caplog, monkeypatch):
    """Network/HTTP failures warn — httpx only logs requests that get a
    response, so this is the only evidence a fetch was even attempted."""
    import logging

    import periscope.usage as usage

    def boom(*a, **kw):
        raise RuntimeError("connect timeout")

    monkeypatch.setattr(usage, "_read_oauth_token", lambda cfg: "tok")
    monkeypatch.setattr(usage.httpx, "get", boom)
    with caplog.at_level(logging.WARNING):
        assert usage.fetch_plan_usage() is None
    assert any("plan usage fetch failed" in r.getMessage() for r in caplog.records)


def test_refresh_success_stamps_fetched_at_and_full_backoff(monkeypatch):
    """A successful refresh attaches fetched_at and schedules the next
    attempt PLAN_USAGE_REFRESH_S out."""
    import time

    import periscope.usage as usage

    monkeypatch.setattr(usage, "fetch_plan_usage", lambda cfg: {"available": True, "meters": {}})
    monkeypatch.setattr(usage.activity, "record_usage_samples", lambda rows: None)
    monkeypatch.setattr(usage, "attach_projections", lambda *a, **kw: None)
    monkeypatch.setattr(usage, "_plan_cache", {})
    monkeypatch.setattr(usage, "_plan_in_flight", {"default"})
    before = time.time()
    usage._refresh_plan_usage_into_cache("default", "")
    next_at, data = usage._plan_cache["default"]
    assert data["fetched_at"] >= int(before)
    assert next_at - before >= usage.PLAN_USAGE_REFRESH_S - 1
    assert usage._plan_in_flight == set()


def test_refresh_failure_keeps_data_and_retries_sooner(monkeypatch):
    """A failed refresh keeps the previously-cached data (with its old
    fetched_at) and retries at PLAN_USAGE_RETRY_S, not the full interval —
    the post-wake first attempt often fails before the network is up."""
    import time

    import periscope.usage as usage

    old = {"available": True, "meters": {}, "fetched_at": 123}
    monkeypatch.setattr(usage, "fetch_plan_usage", lambda cfg: None)
    monkeypatch.setattr(usage, "_plan_cache", {"default": (0.0, old)})
    monkeypatch.setattr(usage, "_plan_in_flight", {"default"})
    before = time.time()
    usage._refresh_plan_usage_into_cache("default", "")
    next_at, data = usage._plan_cache["default"]
    assert data is old
    assert usage.PLAN_USAGE_RETRY_S - 1 <= next_at - before < usage.PLAN_USAGE_REFRESH_S
    assert usage._plan_in_flight == set()


def test_refresh_plan_usage_now_bypasses_the_ttl_and_returns_the_fresh_payload(monkeypatch):
    import periscope.usage as usage

    # `utilization` is required: _refresh_plan_usage_into_cache reads m["utilization"]
    # for the sample row, and a KeyError there is swallowed into "keep the stale entry".
    fresh = {"available": True, "meters": {"session": {"percent": 1, "utilization": 0.01, "resets_at": 99}}}
    monkeypatch.setattr(usage, "fetch_plan_usage", lambda cfg: dict(fresh))
    monkeypatch.setattr(usage.activity, "record_usage_samples", lambda rows: None)
    monkeypatch.setattr(usage, "attach_projections", lambda *a, **kw: None)
    stale = {"available": True, "meters": {}, "fetched_at": 1}
    monkeypatch.setattr(usage, "_plan_cache", {"b": (9e12, stale)})  # TTL far in the future
    monkeypatch.setattr(usage, "_plan_in_flight", set())
    out = usage.refresh_plan_usage_now("b", "/cfg")
    assert out["meters"]["session"]["resets_at"] == 99
    assert usage._plan_cache["b"][1] is out
    assert usage._plan_in_flight == set()


def test_refresh_plan_usage_now_yields_to_a_refresh_already_in_flight(monkeypatch):
    # _refresh_plan_usage_into_cache discards the in-flight marker
    # unconditionally; a second caller must not drop the first's marker and
    # let cached_plan_usage fire a duplicate into an endpoint that 429s readily.
    import periscope.usage as usage

    calls = []
    monkeypatch.setattr(usage, "_refresh_plan_usage_into_cache", lambda a, c: calls.append(a))
    stale = {"available": True, "meters": {}, "fetched_at": 1}
    monkeypatch.setattr(usage, "_plan_cache", {"b": (0.0, stale)})
    monkeypatch.setattr(usage, "_plan_in_flight", {"b"})
    assert usage.refresh_plan_usage_now("b", "/cfg") is stale
    assert calls == []
    assert usage._plan_in_flight == {"b"}


def _two_accounts(monkeypatch):
    import periscope.usage as usage

    monkeypatch.setattr(
        usage.store,
        "get_accounts",
        lambda: [
            {"id": "default", "label": "A", "config_dir": ""},
            {"id": "b", "label": "B", "config_dir": "/Users/tom/.claude-b"},
        ],
    )
    return usage


def test_cached_plan_usage_no_spawn_before_next_attempt(monkeypatch):
    """Inside the backoff window every account is served from cache with no
    refresh spawn, and each payload keeps its single-account shape."""
    usage = _two_accounts(monkeypatch)
    a = {"available": True, "meters": {}, "fetched_at": 1}
    b = {"available": True, "meters": {}, "fetched_at": 2}
    monkeypatch.setattr(usage, "_plan_cache", {"default": (float("inf"), a), "b": (float("inf"), b)})
    monkeypatch.setattr(
        usage, "_bg", lambda *a: (_ for _ in ()).throw(AssertionError("refresh spawned inside backoff window"))
    )
    assert usage.cached_plan_usage() == {"default": a, "b": b}


def test_cached_plan_usage_unfetched_account_reports_unavailable(monkeypatch):
    """An account with nothing cached yet degrades to available:False rather
    than None — the meters of the OTHER account must still render."""
    usage = _two_accounts(monkeypatch)
    a = {"available": True, "meters": {}, "fetched_at": 1}
    monkeypatch.setattr(usage, "_plan_cache", {"default": (float("inf"), a)})
    monkeypatch.setattr(usage, "_plan_in_flight", {"b"})
    monkeypatch.setattr(
        usage, "_bg", lambda *a: (_ for _ in ()).throw(AssertionError("refresh spawned while in flight"))
    )
    assert usage.cached_plan_usage() == {"default": a, "b": {"available": False}}


def test_cached_plan_usage_spawns_one_refresh_per_due_account(monkeypatch):
    """Past the next-attempt time: one refresh per account, each carrying its
    own config dir, and the in-flight set dedupes concurrent polls."""
    usage = _two_accounts(monkeypatch)
    spawned = []
    monkeypatch.setattr(usage, "_plan_cache", {})
    monkeypatch.setattr(usage, "_plan_in_flight", set())
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *args: spawned.append((name, args)))
    usage.cached_plan_usage()
    usage.cached_plan_usage()
    assert spawned == [("plan-usage:default", ("default", "")), ("plan-usage:b", ("b", "/Users/tom/.claude-b"))]


def test_refresh_records_samples_under_its_own_account(monkeypatch):
    """Samples land tagged with the account that produced them."""
    import periscope.usage as usage

    rows = []
    monkeypatch.setattr(
        usage,
        "fetch_plan_usage",
        lambda cfg: {
            "available": True,
            "meters": {"session": {"utilization": 12.0, "resets_at": 999}},
        },
    )
    monkeypatch.setattr(usage.activity, "record_usage_samples", rows.extend)
    monkeypatch.setattr(usage, "attach_projections", lambda *a, **kw: None)
    monkeypatch.setattr(usage, "_plan_cache", {})
    monkeypatch.setattr(usage, "_plan_in_flight", {"b"})
    usage._refresh_plan_usage_into_cache("b", "/Users/tom/.claude-b")
    assert [(r[1], r[2], r[3], r[4]) for r in rows] == [("b", "session", 12.0, 999)]


def test_missing_token_degrades_only_that_account(monkeypatch):
    """A dead/absent keychain item for one account leaves the other's cached
    meters untouched."""
    usage = _two_accounts(monkeypatch)
    a = {"available": True, "meters": {}, "fetched_at": 1}
    monkeypatch.setattr(usage, "_read_oauth_token", lambda cfg: None)
    monkeypatch.setattr(usage, "_plan_cache", {"default": (float("inf"), a)})
    monkeypatch.setattr(usage, "_plan_in_flight", {"b"})
    usage._refresh_plan_usage_into_cache("b", "/Users/tom/.claude-b")
    monkeypatch.setattr(usage, "_bg", lambda *args: None)
    assert usage.cached_plan_usage() == {"default": a, "b": {"available": False}}


# --- per-account credentials ---------------------------------------------


def test_keychain_item_default_account_is_bare_name():
    """The default config dir ("") uses the unsuffixed item name."""
    from periscope.usage import _keychain_item

    assert _keychain_item("") == "Claude Code-credentials"


def test_keychain_item_named_config_dir_uses_sha256_prefix():
    """Verified live against the real keychain: ~/.claude-b's credential is
    stored under the sha256[:8] of the config dir path."""
    from periscope.usage import _keychain_item

    assert _keychain_item("/Users/tom/.claude-b") == "Claude Code-credentials-f79ff3dd"


def test_missing_token_warns_once_per_account(caplog, monkeypatch):
    """A second subscription that was never logged in has no keychain item at
    all, and the retry cadence is 60s — warning on every attempt would put
    ~1400 identical lines a day in the log. Once per item is enough evidence."""
    import logging

    import periscope.usage as usage

    monkeypatch.setattr(usage, "_read_oauth_token", lambda cfg: None)
    monkeypatch.setattr(usage, "_warned_missing_token", set())
    with caplog.at_level(logging.WARNING):
        assert usage.fetch_plan_usage("/Users/tom/.claude-b") is None
        assert usage.fetch_plan_usage("/Users/tom/.claude-b") is None
        assert usage.fetch_plan_usage("") is None
    msgs = [r.getMessage() for r in caplog.records if "no valid OAuth token" in r.getMessage()]
    assert len(msgs) == 2  # one per distinct keychain item, not per attempt


# --- choose_launch: the impure shell over launch_policy.choose ----------------

from periscope import store, usage
from periscope.launch_policy import Launch


def _plan(**pcts):
    """account id -> plan payload; None means 'no usable data'. Session-only
    meters: enough for the shell tests, which check plumbing, not policy."""
    return {
        aid: (
            {"available": False}
            if p is None
            else {"available": True, "meters": {"session": {"percent": p}}, "fetched_at": 1}
        )
        for aid, p in pcts.items()
    }


def test_choose_launch_feeds_the_registry_and_cache_to_the_policy(monkeypatch, clean_state):
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    launch = usage.choose_launch()
    assert isinstance(launch, Launch)
    assert launch.account == "b"  # default is session-walled


def test_choose_launch_honors_the_account_pin(monkeypatch, clean_state):
    store.update_settings({"spawn_account": "default"})
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    assert usage.choose_launch().account == "default"


def test_choose_launch_ignores_a_pin_naming_no_registered_account(monkeypatch, clean_state):
    store.update_settings({"spawn_account": "gone"})
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    assert usage.choose_launch().account == "b"


def test_choose_launch_honors_the_model_pin(monkeypatch, clean_state):
    # The one input no other shell test drives: a wrong settings key here would
    # leave the header's model pin silently inert with the suite green.
    store.update_settings({"spawn_model": "sonnet"})
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    assert usage.choose_launch().model == "sonnet"


def test_choose_launch_honors_the_effort_pin(monkeypatch, clean_state):
    # Effort isn't routed, only passed through — but a wrong settings key here
    # would leave the header's effort pin inert with the suite green.
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    assert usage.choose_launch().effort is None
    store.update_settings({"spawn_effort": "xhigh"})
    assert usage.choose_launch().effort == "xhigh"
    store.update_settings({"spawn_effort": "default"})
    assert usage.choose_launch().effort is None


def test_choose_launch_sets_effort_even_without_usage(monkeypatch, clean_state):
    # The no-usage-data early return builds its own Launch; the pin must
    # survive it, or a cold server spawns at the wrong effort.
    store.update_settings({"spawn_effort": "low"})
    monkeypatch.setattr(usage, "cached_plan_usage", dict)
    assert usage.choose_launch().effort == "low"


def test_choose_launch_passes_explicit_args_through(monkeypatch, clean_state):
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    launch = usage.choose_launch("default", "sonnet", "high")
    assert (launch.account, launch.model, launch.effort) == ("default", "sonnet", "high")


def test_choose_launch_explicit_effort_beats_the_pin(monkeypatch, clean_state):
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=100, b=8))
    store.update_settings({"spawn_effort": "xhigh"})
    assert usage.choose_launch(effort="low").effort == "low"
    # "default" is the per-launch opt-out; an unknown level fails open to it.
    assert usage.choose_launch(effort="default").effort is None
    assert usage.choose_launch(effort="ultracode").effort is None


def test_choose_launch_falls_back_to_default_when_nothing_is_known(monkeypatch, clean_state):
    monkeypatch.setattr(usage, "cached_plan_usage", lambda: _plan(default=None, b=None))
    assert usage.choose_launch().account == "default"
    monkeypatch.setattr(usage, "cached_plan_usage", dict)
    assert usage.choose_launch().account == "default"


# --- the walls' stretches: when every account was walled, dated -----------

T0 = 1_792_598_400  # on a minute
DAY = 24 * 3600


def test_wall_spans_date_a_landing_to_the_minute_after_the_poll_that_saw_it():
    assert usage.next_wall_spans([], None, now=T0) == []
    held = {"since": T0 + 60, "until": T0 + 3600, "holding": True}
    assert usage.next_wall_spans([], {"until": T0 + 3600}, now=T0 + 10) == [held]
    # Strictly after: a poll on the minute itself may come after a scene drawn on it.
    assert usage.next_wall_spans([], {"until": T0 + 3600}, now=T0) == [held]


def test_wall_spans_keep_the_landing_and_follow_the_reset_while_the_walls_hold():
    held = [{"since": T0, "until": T0 + 3600, "holding": True}]
    assert usage.next_wall_spans(held, {"until": T0 + 7200}, now=T0 + 600) == [
        {"since": T0, "until": T0 + 7200, "holding": True}
    ]
    assert usage.next_wall_spans(held, {"until": None}, now=T0 + 600) == [{"since": T0, "until": None, "holding": True}]


def test_wall_spans_keep_the_reset_once_the_next_refresh_drops_the_walls():
    # launch_policy.walls holds them until a usage refresh past the reset (up to
    # PLAN_USAGE_REFRESH_S later); the stretch ends at the reset all the same.
    held = [{"since": T0, "until": T0 + 3599, "holding": True}]
    assert usage.next_wall_spans(held, None, now=T0 + 3600 + 200) == [
        {"since": T0, "until": T0 + 3599, "holding": False}
    ]


def test_wall_spans_end_walls_dropped_before_their_reset_at_the_minute_after_the_poll():
    # A model pin changed, an account added: the walls go long before the reset.
    held = [{"since": T0, "until": T0 + 3600, "holding": True}]
    assert usage.next_wall_spans(held, None, now=T0 + 130) == [{"since": T0, "until": T0 + 180, "holding": False}]
    # No walling meter reported a reset: they held until that poll.
    held = [{"since": T0, "until": None, "holding": True}]
    assert usage.next_wall_spans(held, None, now=T0 + 130) == [{"since": T0, "until": T0 + 180, "holding": False}]


def test_wall_spans_open_a_new_stretch_when_the_walls_land_again():
    lifted = [{"since": T0, "until": T0 + 600, "holding": False}]
    assert usage.next_wall_spans(lifted, None, now=T0 + 900) == lifted
    assert usage.next_wall_spans(lifted, {"until": T0 + 7200}, now=T0 + 900) == [
        *lifted,
        {"since": T0 + 960, "until": T0 + 7200, "holding": True},
    ]


def test_wall_spans_keep_a_lifted_stretch_for_a_day_and_a_held_one_for_good():
    old = {"since": T0 - 2 * DAY, "until": T0 - DAY - 60, "holding": False}
    recent = {"since": T0 - 3600, "until": T0 - 600, "holding": False}
    assert usage.next_wall_spans([old, recent], None, now=T0) == [recent]
    held = {"since": T0 - 9 * DAY, "until": T0 + DAY, "holding": True}
    assert usage.next_wall_spans([held], {"until": T0 + DAY}, now=T0) == [held]


def test_wall_spans_record_each_poll_and_publish_the_stretches(monkeypatch, clean_state):
    clock = [T0 + 10]
    monkeypatch.setattr(usage.time, "time", lambda: clock[0])
    assert usage.wall_spans({"until": T0 + 3599}) == [{"since": T0 + 60, "until": T0 + 3599}]
    clock[0] = T0 + 300
    assert usage.wall_spans({"until": T0 + 3599}) == [{"since": T0 + 60, "until": T0 + 3599}]
    # Past the reset the walls are gone; their stretch isn't.
    clock[0] = T0 + 3700
    assert usage.wall_spans(None) == [{"since": T0 + 60, "until": T0 + 3599}]
    assert store.get_wall_spans() == [{"since": T0 + 60, "until": T0 + 3599, "holding": False}]


# --- per-pane cost pressure: transcript readers and the refresh cache -----

import time


def _iso(epoch):
    from datetime import UTC, datetime

    return datetime.fromtimestamp(epoch, UTC).isoformat().replace("+00:00", "Z")


def _assistant_line(ts_iso, usage, model="claude-opus-5"):
    """A well-formed assistant record — the shape parse_usage_record accepts.

    NOTE: this file imports `json as _json`, not `json`.
    """
    return _json.dumps(
        {
            "type": "assistant",
            "timestamp": ts_iso,
            "message": {"model": model, "usage": usage},
        }
    )


def _synthetic_line(ts_iso):
    """Claude Code's interrupt/error/limit placeholder: all-zero usage."""
    return _json.dumps(
        {
            "type": "assistant",
            "timestamp": ts_iso,
            "message": {
                "model": "<synthetic>",
                "usage": {
                    "input_tokens": 0,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0,
                    "output_tokens": 0,
                },
            },
        }
    )


def test_tail_summary_ignores_a_synthetic_final_record(tmp_path):
    """A transcript that ends on a limit message must still report its real
    context, not zero."""
    path = tmp_path / "s.jsonl"
    now = time.time()
    path.write_text(
        "\n".join(
            [
                _assistant_line(_iso(now - 60), {"input_tokens": 5, "cache_read_input_tokens": 503_608}),
                _synthetic_line(_iso(now - 30)),
            ]
        )
        + "\n"
    )
    got = usage._tail_summary_from_jsonl(path, cutoff=now - 1800)
    assert got.cur_ctx == 503_613
    assert got.calls == 1


def test_tail_summary_reports_cur_ctx_for_a_fully_parked_transcript(tmp_path):
    path = tmp_path / "s.jsonl"
    now = time.time()
    path.write_text(_assistant_line(_iso(now - 7200), {"cache_read_input_tokens": 600_000}) + "\n")
    got = usage._tail_summary_from_jsonl(path, cutoff=now - 1800)
    assert got.cur_ctx == 600_000
    assert got.calls == 0
    assert got.last_ts is not None


def test_base_ctx_skips_a_synthetic_first_record(tmp_path):
    path = tmp_path / "s.jsonl"
    now = time.time()
    path.write_text(
        "\n".join(
            [
                _synthetic_line(_iso(now - 300)),
                _assistant_line(_iso(now - 200), {"input_tokens": 1, "cache_creation_input_tokens": 49_999}),
                _assistant_line(_iso(now - 100), {"cache_read_input_tokens": 400_000}),
            ]
        )
        + "\n"
    )
    assert usage._base_ctx_from_jsonl(path) == 50_000


def test_pane_cost_pressure_serves_cache_and_schedules_refresh(monkeypatch):
    scheduled = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *a: scheduled.append(name))
    monkeypatch.setattr(usage, "_cost_cache", (0.0, {"%1": "sample"}))
    monkeypatch.setattr(usage, "_cost_in_flight", False)

    got = usage.pane_cost_pressure(["%1"])

    assert got == {"%1": "sample"}  # stale value served immediately
    assert scheduled == ["pane-cost"]  # refresh scheduled, not awaited


def test_refresh_cost_into_cache_builds_a_sample(tmp_path, monkeypatch):
    """The background path never runs under pytest — conftest neuters usage._bg —
    so it is called directly here or it ships untested."""
    from periscope import turns

    now = time.time()
    jsonl = tmp_path / "sess.jsonl"
    jsonl.write_text(
        "\n".join(
            [
                _assistant_line(_iso(now - 600), {"cache_creation_input_tokens": 50_000}),
                _assistant_line(_iso(now - 60), {"cache_read_input_tokens": 600_000}),
            ]
        )
        + "\n"
    )
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "sess")
    monkeypatch.setattr(turns, "jsonl_for_session", lambda sid: jsonl)
    monkeypatch.setattr(usage, "_base_ctx_cache", {})
    monkeypatch.setattr(usage, "_cost_in_flight", True)

    usage._refresh_cost_into_cache(["%1"])

    sample = usage._cost_cache[1]["%1"]
    assert sample.cur_ctx == 600_000
    assert sample.base_ctx == 50_000
    assert sample.pace == 2 / 30.0  # 2 calls over the 30-minute window
    assert usage._cost_in_flight is False  # the finally block released it


def test_refresh_cost_into_cache_does_not_memoize_a_zero_base(tmp_path, monkeypatch):
    """Spec Data flow item 2: only a successful non-zero read is cached, so a
    brand-new session is retried rather than frozen for its lifetime."""
    from periscope import turns

    now = time.time()
    jsonl = tmp_path / "sess.jsonl"
    jsonl.write_text(_assistant_line(_iso(now - 60), {"output_tokens": 5}) + "\n")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "sess")
    monkeypatch.setattr(turns, "jsonl_for_session", lambda sid: jsonl)
    monkeypatch.setattr(usage, "_base_ctx_cache", {})
    monkeypatch.setattr(usage, "_cost_in_flight", True)

    usage._refresh_cost_into_cache(["%1"])

    assert "sess" not in usage._base_ctx_cache


def test_pane_cost_pressure_does_not_double_schedule(monkeypatch):
    scheduled = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *a: scheduled.append(name))
    monkeypatch.setattr(usage, "_cost_cache", (0.0, {}))
    monkeypatch.setattr(usage, "_cost_in_flight", True)

    usage.pane_cost_pressure(["%1"])

    assert scheduled == []


def test_readers_return_nothing_on_a_usage_free_transcript(tmp_path):
    path = tmp_path / "s.jsonl"
    path.write_text(_json.dumps({"type": "user", "timestamp": "x"}) + "\n")
    assert usage._tail_summary_from_jsonl(path, cutoff=0).cur_ctx is None
    assert usage._base_ctx_from_jsonl(path) is None


def test_readers_survive_a_missing_file(tmp_path):
    path = tmp_path / "nope.jsonl"
    assert usage._tail_summary_from_jsonl(path, cutoff=0).cur_ctx is None
    assert usage._base_ctx_from_jsonl(path) is None


# --- annotate_cost_pressure: stamping pane views for the dashboard ----------

import pytest

from periscope import cost_pressure


def test_annotate_stamps_three_keys_on_a_pressured_pane(monkeypatch):
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(cur_ctx=600_000, base_ctx=50_000, pace=8.0, last_ts=now),
        },
    )
    views = [{"pane_id": "%1", "agent": "claude"}]
    usage.annotate_cost_pressure(views)
    assert views[0]["ctx_class"] == "hot"
    assert "clearing" in views[0]["ctx_hint"]
    assert views[0]["ctx_tokens"] == 600_000


def test_annotate_stamps_nothing_without_a_sample(monkeypatch):
    monkeypatch.setattr(usage, "pane_cost_pressure", lambda ids: {})
    views = [{"pane_id": "%1", "agent": "claude"}]
    usage.annotate_cost_pressure(views)
    assert "ctx_class" not in views[0]
    assert "ctx_hint" not in views[0]
    assert "ctx_tokens" not in views[0]


def test_annotate_stamps_the_none_sentinel_when_payback_is_too_slow_to_flag(monkeypatch):
    """'server said plain' must be distinguishable from 'server said nothing'.
    This pane has real debt (100k - 50k) — it's plain because payback is 20
    calls, above _PAYBACK_CALLS_WARN, not because debt is zero."""
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now),
        },
    )
    views = [{"pane_id": "%1", "agent": "claude"}]
    usage.annotate_cost_pressure(views)
    assert views[0]["ctx_class"] == "none"


def test_annotate_ignores_shell_panes(monkeypatch):
    monkeypatch.setattr(usage, "pane_cost_pressure", lambda ids: pytest.fail("should not be asked"))
    views = [{"pane_id": "%1", "agent": None}]
    usage.annotate_cost_pressure(views)
    assert "ctx_class" not in views[0]


def test_refresh_cost_into_cache_records_latest_model(tmp_path, monkeypatch):
    from periscope import turns

    now = time.time()
    jsonl = tmp_path / "sess.jsonl"
    jsonl.write_text(
        "\n".join(
            [
                _assistant_line(_iso(now - 600), {"cache_creation_input_tokens": 50_000}, model="claude-opus-4-7"),
                _assistant_line(_iso(now - 60), {"cache_read_input_tokens": 120_000}, model="claude-sonnet-4-6"),
            ]
        )
        + "\n"
    )
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "sess")
    monkeypatch.setattr(turns, "jsonl_for_session", lambda sid: jsonl)
    monkeypatch.setattr(usage, "_base_ctx_cache", {})
    monkeypatch.setattr(usage, "_cost_in_flight", True)

    usage._refresh_cost_into_cache(["%1"])

    assert usage._cost_cache[1]["%1"].model == "claude-sonnet-4-6"


def test_annotate_fills_missing_context_pct_and_model_even_on_fresh_session(monkeypatch):
    """THI-437: a fresh session has debt == 0 so score() returns None, yet
    context_pct and model must still populate when STATUS_RE left them None."""
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=50_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-opus-4-7"
            ),
        },
    )
    views = [{"pane_id": "%1", "agent": "claude", "context_pct": None, "model": None}]
    usage.annotate_cost_pressure(views)
    assert views[0]["context_pct"] == 5
    assert views[0]["model"] == "Opus 4.7 (1M context)"
    assert "ctx_class" not in views[0]


def test_annotate_preserves_status_line_context_pct_and_model(monkeypatch):
    """STATUS_RE always wins when present; transcript is fallback only."""
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=500_000, base_ctx=50_000, pace=2.0, last_ts=now, model="claude-sonnet-4-6"
            ),
        },
    )
    views = [
        {
            "pane_id": "%1",
            "agent": "claude",
            "context_pct": 24,
            "model": "Opus 4.7 (1M context)",
        }
    ]
    usage.annotate_cost_pressure(views)
    assert views[0]["context_pct"] == 24
    assert views[0]["model"] == "Opus 4.7 (1M context)"
    assert views[0]["ctx_tokens"] == 500_000


def test_annotate_uses_session_model_then_launch_env_for_1m_window(monkeypatch):
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%2": cost_pressure.CostSample(
                cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
        },
    )
    monkeypatch.setattr(usage.session_status, "pane_models", lambda: {"%1": "sonnet[1m]", "%2": "sonnet[1m]"})
    views = [
        # %1 switched away from [1m] via session_model; session_model takes precedence over ANTHROPIC_MODEL
        {"pane_id": "%1", "agent": "claude", "context_pct": None, "model": None, "session_model": "sonnet"},
        # %2 has no session_model, so ANTHROPIC_MODEL=sonnet[1m] applies
        {"pane_id": "%2", "agent": "claude", "context_pct": None, "model": None, "session_model": None},
    ]
    usage.annotate_cost_pressure(views)
    assert (views[0]["context_pct"], views[0]["model"]) == (50, "Sonnet 4.6")
    assert (views[1]["context_pct"], views[1]["model"]) == (10, "Sonnet 4.6 (1M context)")


def test_annotate_never_stamps_non_claude_panes_even_with_stale_cache(monkeypatch):
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=400_000, base_ctx=50_000, pace=4.0, last_ts=now, model="claude-opus-4-7"
            ),
            "%2": cost_pressure.CostSample(
                cur_ctx=400_000, base_ctx=50_000, pace=4.0, last_ts=now, model="claude-opus-4-7"
            ),
            "%3": cost_pressure.CostSample(
                cur_ctx=400_000, base_ctx=50_000, pace=4.0, last_ts=now, model="claude-opus-4-7"
            ),
        },
    )
    views = [
        {"pane_id": "%1", "agent": "claude", "context_pct": None, "model": None},
        {"pane_id": "%2", "agent": "codex", "context_pct": None, "model": None},
        {"pane_id": "%3", "agent": None, "context_pct": None, "model": None},
    ]
    usage.annotate_cost_pressure(views)
    assert views[0]["context_pct"] == 40
    assert views[1]["context_pct"] is None and views[1]["model"] is None and "ctx_class" not in views[1]
    assert views[2]["context_pct"] is None and views[2]["model"] is None and "ctx_class" not in views[2]


def test_refresh_cost_into_cache_keeps_live_claude_panes_missed_by_caller(tmp_path, monkeypatch):
    """If activity._worker_tick triggers a refresh without a pane whose screen
    was momentarily obscured, _refresh_cost_into_cache still unions in live
    Claude panes from pane_claude_pids so it never evicts them for 60s."""
    from periscope import turns

    now = time.time()
    jsonl1 = tmp_path / "s1.jsonl"
    jsonl2 = tmp_path / "s2.jsonl"
    jsonl1.write_text(
        _assistant_line(_iso(now - 60), {"cache_read_input_tokens": 120_000}, model="claude-opus-4-7") + "\n"
    )
    jsonl2.write_text(
        _assistant_line(_iso(now - 60), {"cache_read_input_tokens": 250_000}, model="claude-sonnet-4-6") + "\n"
    )
    sids = {"%1": "s1", "%2": "s2"}
    files = {"s1": jsonl1, "s2": jsonl2}
    monkeypatch.setattr(turns, "session_id_for_pane", sids.get)
    monkeypatch.setattr(turns, "jsonl_for_session", files.get)
    monkeypatch.setattr(usage.session_status, "pane_claude_pids", lambda: {"%1": 100, "%2": 200})
    monkeypatch.setattr(usage, "_base_ctx_cache", {})
    monkeypatch.setattr(usage, "_cost_in_flight", True)

    # Caller only passed %1 (e.g. %2 was showing a dialog or scrollback)
    usage._refresh_cost_into_cache(["%1"])

    assert set(usage._cost_cache[1]) == {"%1", "%2"}
    assert usage._cost_cache[1]["%2"].cur_ctx == 250_000


def test_annotate_respects_fresh_session_model_until_post_switch_turn(monkeypatch, clean_state):
    """Switching models via SessionPickers records set_at; while that switch is
    newer than the cached transcript's last_ts, v['model'] stays None so
    modelShown(w) displays session_model instead of snapping back."""
    sample = cost_pressure.CostSample(
        cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=1000.0, model="claude-opus-4-7"
    )
    monkeypatch.setattr(usage, "pane_cost_pressure", lambda ids: {"%1": sample})
    clean_state["windows"]["pid1"] = {"session_model": {"value": "sonnet", "claude_pid": 42, "set_at": 1010.0}}
    view = {
        "pane_id": "%1",
        "pid": "pid1",
        "agent": "claude",
        "context_pct": None,
        "model": None,
        "session_model": "sonnet",
    }

    usage.annotate_cost_pressure([view])
    assert view["context_pct"] == 10  # context % still populates
    assert view["model"] is None  # picker keeps showing session_model="sonnet"

    # Once a post-switch turn lands (last_ts > set_at), transcript model resumes.
    newer = cost_pressure.CostSample(
        cur_ctx=110_000, base_ctx=50_000, pace=1.0, last_ts=1020.0, model="claude-sonnet-4-6"
    )
    monkeypatch.setattr(usage, "pane_cost_pressure", lambda ids: {"%1": newer})
    view2 = {
        "pane_id": "%1",
        "pid": "pid1",
        "agent": "claude",
        "context_pct": None,
        "model": None,
        "session_model": "sonnet",
    }
    usage.annotate_cost_pressure([view2])
    assert view2["context_pct"] == 55
    assert view2["model"] == "Sonnet 4.6"
    assert view2["ctx_window"] == 200_000


def test_annotate_stamps_ctx_window_and_names_it_in_ctx_hint(monkeypatch):
    """THI-427: annotate_cost_pressure stamps ctx_window (1M vs 200k) and
    includes the denominator in ctx_hint for both STATUS_RE and fallback panes."""
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=600_000, base_ctx=50_000, pace=8.0, last_ts=now, model="claude-opus-4-7"
            ),
            "%2": cost_pressure.CostSample(
                cur_ctx=180_000, base_ctx=20_000, pace=0.5, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%3": cost_pressure.CostSample(
                cur_ctx=120_000, base_ctx=40_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%4": cost_pressure.CostSample(
                cur_ctx=50_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
        },
    )
    views = [
        {"pane_id": "%1", "agent": "claude", "context_pct": 60, "model": "Opus 4.7 (1M context)"},
        {"pane_id": "%2", "agent": "claude", "context_pct": None, "model": None},
        {"pane_id": "%3", "agent": "claude", "context_pct": None, "model": None},
        # Fresh session (debt == 0, no ctx_class/ctx_hint) still gets ctx_window
        {"pane_id": "%4", "agent": "claude", "context_pct": None, "model": None},
    ]
    usage.annotate_cost_pressure(views)
    assert views[0]["ctx_window"] == 1_000_000
    assert "600k of a 1M context" in views[0]["ctx_hint"]
    assert views[1]["ctx_window"] == 200_000
    assert "180k of a 200k context" in views[1]["ctx_hint"]
    assert views[2]["ctx_window"] == 200_000
    assert "(120k of 200k)" in views[2]["ctx_hint"]
    assert views[3]["ctx_window"] == 200_000
    assert "ctx_hint" not in views[3]


def test_annotate_upgrades_bare_display_model_when_observed_ctx_or_config_proves_1m(monkeypatch):
    """THI-427 regression: a bare STATUS_RE label (pre-stamped ctx_window=200k
    or unrecognized custom label) must upgrade to 1M when cur_ctx > 200k or a
    matching [1m] config applies, while explicit (200k/1M context) tags hold."""
    now = time.time()
    monkeypatch.setattr(
        usage,
        "pane_cost_pressure",
        lambda ids: {
            "%1": cost_pressure.CostSample(
                cur_ctx=350_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%2": cost_pressure.CostSample(
                cur_ctx=150_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%3": cost_pressure.CostSample(
                cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
            "%4": cost_pressure.CostSample(
                cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-opus-4-7"
            ),
            "%5": cost_pressure.CostSample(
                cur_ctx=100_000, base_ctx=50_000, pace=1.0, last_ts=now, model="claude-sonnet-4-6"
            ),
        },
    )
    monkeypatch.setattr(usage.session_status, "pane_models", lambda: {"%3": "sonnet[1m]", "%4": "opus[1m]"})
    views = [
        # Bare "Sonnet 4.6" pre-stamped with 200k, but observed cur_ctx=350k proves 1M
        {
            "pane_id": "%1",
            "agent": "claude",
            "context_pct": 35,
            "model": "Sonnet 4.6",
            "ctx_window": 200_000,
        },
        # Bare "claude-sonnet-4-6" with session_model="sonnet[1m]" and cur_ctx=150k -> 1M
        {
            "pane_id": "%2",
            "agent": "claude",
            "context_pct": 15,
            "model": "claude-sonnet-4-6",
            "session_model": "sonnet[1m]",
            "ctx_window": 200_000,
        },
        # need_fallback=False with unrecognized "custom-proxy" and pane_models returning sonnet[1m]
        {
            "pane_id": "%3",
            "agent": "claude",
            "context_pct": 10,
            "model": "custom-proxy",
            "ctx_window": None,
        },
        # Explicit (200k context) with cur_ctx <= 200k stays 200k despite stale Opus 4.7 sample
        {
            "pane_id": "%4",
            "agent": "claude",
            "context_pct": 50,
            "model": "Sonnet 4.6 (200k context)",
            "ctx_window": 200_000,
        },
        # Pre-stamped 1M with explicit (1M context) stays 1M despite stale Sonnet sample
        {
            "pane_id": "%5",
            "agent": "claude",
            "context_pct": 10,
            "model": "Opus 4.7 (1M context)",
            "ctx_window": 1_000_000,
        },
    ]
    usage.annotate_cost_pressure(views)
    assert views[0]["ctx_window"] == 1_000_000
    assert "350k of a 1M context" in views[0]["ctx_hint"]
    assert views[1]["ctx_window"] == 1_000_000
    assert "(150k of 1M)" in views[1]["ctx_hint"]
    assert views[2]["ctx_window"] == 1_000_000
    assert "(100k of 1M)" in views[2]["ctx_hint"]
    assert views[3]["ctx_window"] == 200_000
    assert "(100k of 200k)" in views[3]["ctx_hint"]
    assert views[4]["ctx_window"] == 1_000_000
    assert "(100k of 1M)" in views[4]["ctx_hint"]


# --- Antigravity (Google) usage: shown, not routed -----------------------------

# `agy --log-file /dev/null usage --json` on agy 1.5.24, with the prose fields cut.
_AGY_USAGE = {
    "status": "SUCCESS",
    "command": {
        "name": "usage",
        "data": {
            "groups": [
                {
                    "name": "Gemini Models",
                    "buckets": [
                        {
                            "id": "gemini-weekly",
                            "window": "weekly",
                            "remaining_fraction": 0.9627933502197266,
                            "reset_time": "2026-12-11T18:00:17Z",
                        },
                        {
                            "id": "gemini-5h",
                            "window": "5h",
                            "remaining_fraction": 0.9079008102416992,
                            "reset_time": "2026-12-04T23:00:17Z",
                        },
                    ],
                },
                {
                    "name": "Claude and GPT models",
                    "buckets": [
                        {
                            "id": "3p-weekly",
                            "window": "weekly",
                            "remaining_fraction": 1,
                            "reset_time": "1970-01-01T00:00:00Z",
                        },
                        {"id": "3p-5h", "window": "5h", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"},
                    ],
                },
            ]
        },
    },
}


def _fresh_antigravity(monkeypatch, **state):
    from periscope import usage

    monkeypatch.setattr(usage, "_antigravity", {"next_at": 0.0, "data": None, "in_flight": False, **state})
    monkeypatch.setattr(usage, "_antigravity_warned", set())
    return usage


def test_parse_antigravity_usage_turns_remaining_into_used_session_first():
    from periscope.usage import parse_antigravity_usage

    out = parse_antigravity_usage(_AGY_USAGE)
    assert out["available"] is True
    assert list(out["meters"]) == ["gemini-5h", "gemini-weekly"]
    session, week = out["meters"]["gemini-5h"], out["meters"]["gemini-weekly"]
    assert (session["label"], session["percent"], session["resets_at"]) == ("Gemini session", 9, 1796425217)
    assert (week["label"], week["percent"], week["resets_at"]) == ("Gemini week", 4, 1797012017)
    assert session["utilization"] == pytest.approx(9.20991897583008)


def test_parse_antigravity_usage_drops_a_group_never_used():
    # Full, with a 1970 reset: nothing has been drawn from it. An empty bar for
    # models that are never run says nothing.
    from periscope.usage import parse_antigravity_usage

    assert not any(key.startswith("3p") for key in parse_antigravity_usage(_AGY_USAGE)["meters"])


@pytest.mark.parametrize(
    "data",
    [{}, {"status": "ERROR"}, {"status": "SUCCESS", "command": {"data": {"groups": "soon"}}}, {"command": None}],
)
def test_parse_antigravity_usage_is_unavailable_for_a_shape_it_does_not_know(data):
    from periscope.usage import parse_antigravity_usage

    assert parse_antigravity_usage(data) == {"available": False}


def test_parse_antigravity_usage_leaves_out_only_the_bucket_it_cannot_read():
    # An agy update that adds a window, or drops a field from one bucket, must
    # not take the meters that still parse down with it.
    import copy

    from periscope.usage import parse_antigravity_usage

    data = copy.deepcopy(_AGY_USAGE)
    gemini = data["command"]["data"]["groups"][0]["buckets"]
    gemini.append({"id": "gemini-daily", "window": "daily", "remaining_fraction": 0.5, "reset_time": "soon"})
    del gemini[0]["reset_time"]
    assert list(parse_antigravity_usage(data)["meters"]) == ["gemini-5h"]


def test_fetch_antigravity_usage_leaves_no_log_file_and_no_agent_process(monkeypatch):
    # Without --log-file every call writes ~13 KB under ~/.gemini/antigravity-cli/log;
    # agy takes the flag only before the subcommand. And the child is not named
    # `agy`: a process of that name under a pane makes the pane an Antigravity
    # agent (agent_processes), which a dev server's own pane would become for
    # the length of every fetch.
    from periscope import agent_processes

    usage = _fresh_antigravity(monkeypatch)
    calls = []

    def run(argv, **kw):
        calls.append((argv, kw))
        return usage.subprocess.CompletedProcess(argv, 0, stdout=_json.dumps(_AGY_USAGE), stderr="")

    monkeypatch.setattr(usage.session_status, "pane_which", lambda name: "/opt/bin/agy")
    monkeypatch.setattr(usage.subprocess, "run", run)
    assert usage.fetch_antigravity_usage()["meters"]["gemini-5h"]["percent"] == 9
    ((argv, kw),) = calls
    assert argv[1:] == ["--log-file", "/dev/null", "usage", "--json"]
    assert kw["executable"] == "/opt/bin/agy"
    assert kw["timeout"] == 20
    child = agent_processes.ProcessInfo(pid=2, ppid=1, started_at=0, exe=argv[0], argv=" ".join(argv), state="S")
    assert agent_processes._agent_kind(child) is None


def test_fetch_antigravity_usage_without_agy_has_nothing_to_show_and_says_nothing(monkeypatch, caplog):
    usage = _fresh_antigravity(monkeypatch)
    monkeypatch.setattr(usage.session_status, "pane_which", lambda name: None)
    monkeypatch.setattr(usage.subprocess, "run", lambda *a, **kw: pytest.fail("no agy to run"))
    assert usage.fetch_antigravity_usage() == {"available": False}
    assert caplog.records == []


def test_fetch_antigravity_usage_warns_once_per_kind_of_failure_until_it_works_again(monkeypatch, caplog):
    # A logged-out agy fails every minute; one line says so, whatever changes
    # in its message from one attempt to the next. A success ends the episode,
    # so the next logout is logged too.
    usage = _fresh_antigravity(monkeypatch)
    results = iter(
        [
            (1, "", "10:01 not logged in"),
            (1, "", "10:02 not logged in"),
            (0, _json.dumps(_AGY_USAGE), ""),
            (1, "", "11:00 not logged in"),
        ]
    )

    def run(argv, **kw):
        code, out, err = next(results)
        return usage.subprocess.CompletedProcess(argv, code, stdout=out, stderr=err)

    monkeypatch.setattr(usage.session_status, "pane_which", lambda name: "/opt/bin/agy")
    monkeypatch.setattr(usage.subprocess, "run", run)
    assert usage.fetch_antigravity_usage() is None
    assert usage.fetch_antigravity_usage() is None
    assert [r.getMessage() for r in caplog.records] == ["antigravity usage fetch failed (exit 1): 10:01 not logged in"]
    assert usage.fetch_antigravity_usage()["available"] is True
    assert usage.fetch_antigravity_usage() is None
    assert len(caplog.records) == 2


def test_cached_antigravity_usage_starts_one_refresh_when_due(monkeypatch):
    usage = _fresh_antigravity(monkeypatch)
    spawned = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *args: spawned.append(name))
    assert usage.cached_antigravity_usage() == {"available": False}
    assert usage.cached_antigravity_usage() == {"available": False}
    assert spawned == ["antigravity-usage"]


def test_cached_antigravity_usage_serves_the_last_numbers_inside_the_interval(monkeypatch):
    data = {"available": True, "meters": {}, "fetched_at": 1}
    usage = _fresh_antigravity(monkeypatch, next_at=float("inf"), data=data)
    monkeypatch.setattr(usage, "_bg", lambda *a: pytest.fail("refresh started inside the interval"))
    assert usage.cached_antigravity_usage() == data


def test_refresh_antigravity_usage_keeps_the_last_numbers_through_a_failure(monkeypatch):
    # The row then dims as stale on the pill; a blank would read as "no Google usage".
    data = {"available": True, "meters": {}, "fetched_at": 1}
    usage = _fresh_antigravity(monkeypatch, data=data, in_flight=True)
    monkeypatch.setattr(usage, "fetch_antigravity_usage", lambda: None)
    usage._refresh_antigravity_usage_into_cache()
    assert usage._antigravity["data"] == data
    assert usage._antigravity["in_flight"] is False
    assert usage._antigravity["next_at"] <= time.time() + usage.PLAN_USAGE_RETRY_S


def test_refresh_antigravity_usage_drops_the_numbers_once_agy_is_gone(monkeypatch):
    # Uninstalled is not a failed fetch: nothing will refresh the row, so it goes.
    data = {"available": True, "meters": {}, "fetched_at": 1}
    usage = _fresh_antigravity(monkeypatch, data=data, in_flight=True)
    monkeypatch.setattr(usage.session_status, "pane_which", lambda name: None)
    usage._refresh_antigravity_usage_into_cache()
    assert usage._antigravity["data"] == {"available": False}
    assert usage._antigravity["next_at"] > time.time() + usage.PLAN_USAGE_RETRY_S


def test_refresh_antigravity_usage_stamps_a_fetch_and_writes_no_samples(monkeypatch):
    # Shown, not routed: no usage_samples rows, so no projection, wall or pace reads it.
    from periscope import activity

    usage = _fresh_antigravity(monkeypatch, in_flight=True)
    monkeypatch.setattr(usage, "fetch_antigravity_usage", lambda: usage.parse_antigravity_usage(_AGY_USAGE))
    monkeypatch.setattr(activity, "record_usage_samples", lambda rows: pytest.fail("antigravity samples recorded"))
    usage._refresh_antigravity_usage_into_cache()
    assert usage._antigravity["data"]["fetched_at"] == pytest.approx(time.time(), abs=5)
    assert usage._antigravity["next_at"] > time.time() + usage.PLAN_USAGE_RETRY_S
