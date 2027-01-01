"""Plan usage read from Headroom, the launch shell over it, cost pressure."""

import http.server
import io
import json as _json
import threading
import time
from pathlib import Path

import pytest

from periscope import store, usage
from periscope.launch_policy import AccountUsage, Meter

# --- plan usage: read from Headroom over local HTTP ---------------------------


def _headroom_answers(monkeypatch, body):
    monkeypatch.setattr(usage, "_open", lambda url, **kw: io.BytesIO(_json.dumps(body).encode()))
    usage._refresh_headroom()


def _reading(**meter):
    return {
        "available": True,
        "fetched_at": int(time.time()),
        "meters": {"week_all": {"percent": 49, "resets_at": 9, "limit_at": None, **meter}},
    }


NO_READING = {"default": {"available": False}, "b": {"available": False}}


def test_cached_plan_usage_is_headrooms_reading_for_each_registered_account(monkeypatch, clean_state):
    reading = _reading()
    # "zzz" is an account Headroom lists and periscope does not; "b" the reverse.
    _headroom_answers(monkeypatch, {"claude": {"default": reading, "zzz": reading}})
    assert usage.cached_plan_usage() == {"default": reading, "b": {"available": False}}


def test_a_registered_account_headroom_does_not_list_is_warned_once_per_set(monkeypatch, clean_state, caplog):
    # A second account left out of Headroom's accounts.json drops out of
    # routing although every read succeeds: only this warning says why.
    body = {"claude": {"default": _reading()}}
    _headroom_answers(monkeypatch, body)
    usage._refresh_headroom()
    registered = store.get_accounts()
    monkeypatch.setattr(store, "get_accounts", lambda: [*registered, {"id": "c", "label": "C", "config_dir": "/c"}])
    usage._refresh_headroom()
    warned = [r.getMessage() for r in caplog.records if "does not list" in r.getMessage()]
    assert len(warned) == 2
    assert "account(s) b," in warned[0]
    assert "account(s) b, c," in warned[1]


def test_a_reading_older_than_two_headroom_refetches_is_no_reading(monkeypatch, clean_state):
    # With no dashboard open nothing refreshes periscope's copy, so the
    # morning's first launch must not route on last night's walls.
    fresh = _reading()
    old = {**_reading(percent=100), "fetched_at": time.time() - usage.HEADROOM_STALE_S - 1}
    _headroom_answers(monkeypatch, {"claude": {"default": old, "b": fresh}})
    assert usage.cached_plan_usage() == {"default": {"available": False}, "b": fresh}


def test_an_answer_not_shaped_like_headrooms_is_a_failed_read(monkeypatch, clean_state, caplog):
    # Another program on Headroom's port. A list once made cached_plan_usage
    # raise on every poll; a string reset breaks the order of the accounts.
    for body in (
        [1],
        "x",
        {"claude": [1]},
        {"claude": {"default": _reading(resets_at="")}},
        {"claude": {"default": _reading(percent=None)}},
        {"claude": {"default": {**_reading(), "fetched_at": None}}},
        {"claude": {"default": {"available": True, "fetched_at": 5, "meters": {"week_all": {"percent": 1}}}}},
    ):
        _headroom_answers(monkeypatch, body)
        assert usage.cached_plan_usage() == NO_READING, body
    assert "no usable answer from Headroom" in caplog.text


def test_cached_plan_usage_keeps_the_reading_through_one_missed_read_and_drops_it_at_the_second(
    monkeypatch, clean_state, caplog
):
    reading = _reading()
    _headroom_answers(monkeypatch, {"claude": {"default": reading}})

    def refused(url, **kw):
        raise ConnectionRefusedError("refused")

    monkeypatch.setattr(usage, "_open", refused)
    usage._refresh_headroom()
    assert usage.cached_plan_usage()["default"] == reading
    usage._refresh_headroom()
    usage._refresh_headroom()
    # A stale reading must not keep steering launches; one warning per outage.
    assert usage.cached_plan_usage() == NO_READING
    assert len([r for r in caplog.records if "no usable answer from Headroom" in r.getMessage()]) == 1


# Captured from a running Headroom (5a88ba6) with `curl 127.0.0.1:17380/usage`.
HEADROOM_SAMPLE = Path(__file__).parent / "fixtures" / "headroom" / "usage.json"


@pytest.fixture
def headroom_server(monkeypatch):
    """The captured `/usage` sample, served over real HTTP on a free port, with
    a dead http_proxy: a read through a proxy, or of another path, fails.
    Yields the paths asked for."""
    body = HEADROOM_SAMPLE.read_bytes()
    paths = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            paths.append(self.path)
            self.send_response(200 if self.path == "/usage" else 404)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    monkeypatch.setattr(usage, "HEADROOM_URL", f"http://127.0.0.1:{server.server_port}")
    for var in ("http_proxy", "HTTP_PROXY"):
        monkeypatch.setenv(var, "http://127.0.0.1:9")
    for var in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(var, raising=False)
    yield paths
    server.shutdown()
    server.server_close()
    thread.join()


def test_headroom_is_read_over_http_past_any_proxy(monkeypatch, headroom_server, clean_state):
    sample = _json.loads(HEADROOM_SAMPLE.read_text())
    timeouts = []
    real_open = usage._open
    monkeypatch.setattr(usage, "_open", lambda url, **kw: timeouts.append(kw) or real_open(url, **kw))
    usage._refresh_headroom()
    assert headroom_server == ["/usage"]
    assert timeouts == [{"timeout": 2}]
    monkeypatch.setattr(usage.time, "time", lambda: sample["claude"]["default"]["fetched_at"] + 60)
    assert usage.cached_plan_usage()["default"] == sample["claude"]["default"]


def test_the_captured_headroom_sample_has_every_field_periscope_reads():
    # A rename on either side fails here: Headroom's in a new capture,
    # periscope's in the TypedDicts that routing and Clawd's mood read through.
    entries = _json.loads(HEADROOM_SAMPLE.read_text())["claude"].values()
    assert [e for e in entries if e["available"]], "recapture with an available account"
    for entry in entries:
        if entry["available"]:
            assert AccountUsage.__annotations__.keys() <= entry.keys()
            for meter in entry["meters"].values():
                assert Meter.__annotations__.keys() <= meter.keys()


def test_cached_plan_usage_starts_one_read_when_due_and_none_inside_the_interval(monkeypatch, clean_state):
    spawned = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *a: spawned.append(name))
    usage.cached_plan_usage()
    usage.cached_plan_usage()  # the first is still in flight
    assert spawned == ["headroom-usage"]
    usage._headroom.update(next_at=usage.time.time() + 60)
    usage.cached_plan_usage()
    assert spawned == ["headroom-usage"]


def test_a_read_that_never_finishes_does_not_block_the_next_one(monkeypatch, clean_state):
    # A listener that trickles bytes beats the 2 s socket timeout forever.
    spawned = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *a: spawned.append(name))
    now = usage.time.time()
    usage.cached_plan_usage()
    monkeypatch.setattr(usage.time, "time", lambda: now + usage.HEADROOM_READ_LIMIT_S + 1)
    usage.cached_plan_usage()
    assert spawned == ["headroom-usage", "headroom-usage"]


# --- choose_launch: the impure shell over launch_policy.choose ----------------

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


# --- per-pane cost pressure: transcript readers and the refresh cache -----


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
