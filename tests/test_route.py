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
        "fetched_at": NOW - 60,
        "meters": {
            "session": {"utilization": session_pct, "percent": session_pct, "resets_at": NOW + 3600},
            "week_all": {"utilization": week_pct, "percent": week_pct, "resets_at": week_resets},
        },
    }


def test_accounts_are_the_logged_in_config_dirs(tmp_path):
    home = _home(tmp_path)
    assert route.accounts(home) == {"default": "", "b": str(home / ".claude-b")}


def _headroom_lists(monkeypatch, claude):
    monkeypatch.setattr(route.usage, "read_headroom", lambda: {"claude": claude})


def test_without_headroom_every_account_reads_as_no_data_and_default_takes_the_launch(monkeypatch, tmp_path):
    def refused():
        raise ConnectionRefusedError("refused")

    monkeypatch.setattr(route.usage, "read_headroom", refused)
    out = route.route([], _home(tmp_path), NOW)
    assert out["account"] == "default"
    assert out["usage"] == {"default": {"available": False}, "b": {"available": False}}


def test_routes_to_earliest_weekly_reset_unless_an_account_is_named(monkeypatch, tmp_path):
    home = _home(tmp_path)
    _headroom_lists(
        monkeypatch, {"default": _usage(5, week_resets=NOW + 5 * 86400), "b": _usage(5, week_resets=NOW + 86400)}
    )
    assert route.route([], home, NOW)["account"] == "b"
    named = route.route(["--account", "default", "--effort", "high"], home, NOW)
    assert (named["account"], named["config_dir"], named["effort"]) == ("default", "", "high")
