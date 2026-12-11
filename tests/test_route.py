from periscope import route

NOW = 1_800_000_000.0


def _home(tmp_path):
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude-b").mkdir()
    (tmp_path / ".claude-b" / ".claude.json").write_text("{}")
    (tmp_path / ".claude-stale").mkdir()  # no .claude.json: not a logged-in account
    return tmp_path


def _usage(session_pct, week_pct=10, week_resets=NOW + 86400):
    return {
        "available": True,
        "meters": {
            "session": {"utilization": session_pct, "percent": session_pct, "resets_at": NOW + 3600},
            "week_all": {"utilization": week_pct, "percent": week_pct, "resets_at": week_resets},
        },
    }


def test_accounts_are_the_logged_in_config_dirs(tmp_path):
    home = _home(tmp_path)
    assert route.accounts(home) == {"default": "", "b": str(home / ".claude-b")}


def test_fresh_cache_is_not_refetched_and_failure_keeps_last_usage(tmp_path):
    accts = {"default": ""}
    cache = tmp_path / "cache.json"
    calls = []

    def fetch(config_dir):
        calls.append(config_dir)
        return _usage(5) if len(calls) == 1 else None

    first = route.plan_usage(accts, NOW, cache=cache, fetch=fetch)
    route.plan_usage(accts, NOW + 60, cache=cache, fetch=fetch)
    assert len(calls) == 1
    later = route.plan_usage(accts, NOW + 400, cache=cache, fetch=fetch)
    assert len(calls) == 2
    assert later == first


def test_routes_to_earliest_weekly_reset_unless_an_account_is_named(tmp_path):
    home = _home(tmp_path)
    usage = {"": _usage(5, week_resets=NOW + 5 * 86400), str(home / ".claude-b"): _usage(5, week_resets=NOW + 86400)}
    kw = {"cache": tmp_path / "cache.json", "fetch": usage.get}
    assert route.route([], home, NOW, **kw)["account"] == "b"
    named = route.route(["--account", "default", "--effort", "high"], home, NOW, **kw)
    assert (named["account"], named["config_dir"], named["effort"]) == ("default", "", "high")
    assert route.route(["--move-from", "b"], home, NOW, **kw)["account"] == "default"
