"""Shared pytest fixtures for periscope's test suite.

These fixtures sandbox side-effecting helpers so tests don't write to
~/.config/periscope or bind real unix sockets.
"""

import math
import os
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest

# Shared across the real-tmux integration tests (test_open_ops,
# test_worktree_spawn). Imported as `from tests.conftest import needs_tmux`.
needs_tmux = pytest.mark.skipif(not shutil.which("tmux"), reason="tmux not installed")


@pytest.fixture(autouse=True)
def _no_plan_usage_refresh(monkeypatch):
    """Stop cached_plan_usage() from spawning its real network+DB refresh thread
    during tests.

    On a cache miss cached_plan_usage() fires _bg("plan-usage", ...), which does
    a live httpx fetch then record_usage_samples(...). As a leaked daemon that
    thread writes into whichever per-test ACTIVITY_DB happens to be live when it
    finishes — bleeding real usage_samples rows into unrelated tests AND racing
    fresh_activity_db's connection close (use-after-free → the intermittent
    CPython 3.14 sqlite segfault). It is reachable from any path that builds
    /api/state, so patching one call site (e.g. periscope.app.cached_plan_usage)
    isn't enough — routes.state holds its own binding.

    The guard is neutering usage._bg itself, not seeding the cache: the cache is
    now per account (account id -> (next_attempt, data)), so a seeded entry only
    covers the accounts it names — any account the registry grows, or a test
    that swaps the registry, would still spawn. A no-op _bg closes the hazard by
    construction for every account and for the sibling pane-cost thread too.
    Tests that exercise spawning monkeypatch _bg themselves, which overrides
    this; the fresh cache/in-flight containers keep per-test state from leaking
    into the module globals."""
    try:
        from periscope import usage
    except ImportError:
        return
    monkeypatch.setattr(usage, "_plan_cache", {}, raising=False)
    monkeypatch.setattr(usage, "_plan_in_flight", set(), raising=False)
    monkeypatch.setattr(usage, "_antigravity", {"next_at": 0.0, "data": None, "in_flight": False}, raising=False)
    monkeypatch.setattr(usage, "_antigravity_warned", set(), raising=False)
    monkeypatch.setattr(usage, "_bg", lambda *a, **kw: None, raising=False)
    monkeypatch.setattr(usage, "_usage_cache", (0.0, {"available": False}), raising=False)
    monkeypatch.setattr(usage, "_usage_in_flight", False, raising=False)
    monkeypatch.setattr(usage, "_cost_cache", (0.0, {}), raising=False)
    monkeypatch.setattr(usage, "_cost_in_flight", False, raising=False)
    monkeypatch.setattr(usage, "_base_ctx_cache", {}, raising=False)
    # The session poke's worker thread does the same httpx + record_usage_samples
    # write through usage.refresh_plan_usage_now — the same leaked-thread class.
    # It imports _bg into its own namespace, so neuter it by that name too.
    from periscope import poke

    monkeypatch.setattr(poke, "_bg", lambda *a, **kw: None, raising=False)
    monkeypatch.setattr(poke, "_in_flight", set(), raising=False)
    # The sweep's thread writes the activity DB, kills panes, and indexes into
    # the real ~/.claude/history.db (and can call Haiku).
    from periscope import idle_close

    monkeypatch.setattr(idle_close, "_bg", lambda *a, **kw: None, raising=False)


@pytest.fixture(autouse=True)
def _no_live_session_scan(monkeypatch):
    """Keep turns.session_id_for_pane's live lookup off the real machine.

    It resolves a pane to its running claude by walking the process tree
    (`tmux list-panes` + `ps`), and it runs on every /api/state poll — so any
    test that builds a window view would otherwise fork against the developer's
    real tmux server and read their real ~/.claude/sessions. An unexpiring
    empty list-panes snapshot makes pane_claude_pids() return {} by its own
    no-panes path (a test's own list_windows() replaces it, as a refresh
    would), and an unexpiring empty process snapshot answers command_lines() /
    _claude_procs() without forking `ps`; every test falls back to the
    pane_sessions row unless it opts in. Tests of the live path patch these
    same seams themselves, which overrides this."""
    try:
        from periscope import agent_processes, session_status, tmux
    except ImportError:
        return
    monkeypatch.setattr(tmux, "_panes_snapshot", (math.inf, []), raising=False)
    monkeypatch.setattr(session_status, "_pane_pids_cache", None, raising=False)
    monkeypatch.setattr(agent_processes, "_snapshot_cache", (math.inf, {}), raising=False)
    # pane_config_dirs' 15s TTL outlives a test — a populated cache would bleed
    # one test's pane->config-dir map into every later view build.
    monkeypatch.setattr(session_status, "_config_dirs_cache", None, raising=False)
    # pane_which would ask the real tmux for its PATH: search the test's own PATH.
    monkeypatch.setattr(session_status, "_panes_path_cache", (math.inf, os.environ.get("PATH", "")), raising=False)


@pytest.fixture(autouse=True)
def _fresh_git_caches():
    """git_pr's and gitutil's per-path caches are module globals: an entry one
    test left behind would answer the next test's read of the same path, and a
    stale one would start a real `_bg` git refresh thread."""
    from periscope import git_pr, gitutil

    git_pr._git_cache.clear()
    git_pr._repo_identity_cache.clear()
    git_pr._git_fetching.clear()
    gitutil._GH_SLUG.clear()


@pytest.fixture(autouse=True)
def _no_gh_token(monkeypatch):
    """Keep gh.run from forking `gh auth token` against the developer's real
    keychain: an unexpiring "no token" entry makes every call run on gh's own
    credentials. tests/test_gh.py overrides this fixture by name."""
    from periscope import gh

    monkeypatch.setattr(gh, "_token_cache", (0.0, math.inf, None))


@pytest.fixture(autouse=True)
def _no_live_tmux_probe(monkeypatch):
    """Keep /api/state's empty-window tmux liveness probe off the real server."""
    from periscope.routes import state as state_route

    monkeypatch.setattr(state_route, "tmux_server_status", lambda: "running")


@pytest.fixture(autouse=True)
def _no_live_resources(monkeypatch):
    """Keep resources.measure off the real machine: no `ps` snapshot, no
    rusage reads, no sysctl. Every /api/state build takes a snapshot and
    measures it, so without this any route test would read the developer's
    real processes. tests/test_resources.py overrides this fixture by name and
    installs its own fakes."""
    from periscope import resources

    monkeypatch.setattr("periscope.routes.state.process_snapshot", dict)
    monkeypatch.setattr(resources, "_read", lambda pid: None)
    monkeypatch.setattr(resources, "_responsible", lambda pid: 0)
    monkeypatch.setattr(resources, "_name", lambda pid: "")
    monkeypatch.setattr(
        resources,
        "machine",
        lambda: {"load1": 0.0, "ram_mb": 0, "swap_used_mb": 0, "swap_total_mb": 0, "mem_free_pct": 100},
    )
    monkeypatch.setattr(resources, "_prev", None)
    monkeypatch.setattr(resources, "_last", None)


@pytest.fixture(scope="session", autouse=True)
def _session_activity_db_guard(tmp_path_factory):
    """Session-wide floor that the real periscope.db is NEVER the active
    ACTIVITY_DB — not even for a `_bg` daemon thread that leaks past a test.

    The lifespan spawns daemon housekeeping threads (e.g. pane-sessions
    housekeeping → prune_pane_workspaces/projects) that can run AFTER a test's
    function-scoped `monkeypatch` has reverted ACTIVITY_DB. A per-test redirect
    therefore can't protect the real DB from a late-firing leaked thread — the
    revert target must itself be a temp path. Pinning ACTIVITY_DB to a session
    temp here makes every revert land on a throwaway DB. Function-scoped
    redirects (below / fresh_activity_db) layer per-test isolation on top; their
    revert target is this session DB, never the user's real file."""
    from periscope import config

    mp = pytest.MonkeyPatch()
    db = tmp_path_factory.mktemp("activity-session") / "session.db"
    mp.setattr(config, "ACTIVITY_DB", db)
    yield
    mp.undo()


@pytest.fixture(autouse=True)
def _isolate_activity_db(tmp_path, monkeypatch):
    """Backstop: NO test may ever touch the real ~/.config/periscope/periscope.db.

    `config.ACTIVITY_DB` is frozen to the real path at import, and
    `activity._conn()` lazily caches a connection to it — so ANY test that runs
    activity-DB code without redirecting writes to the user's real database.
    This actually caused data loss: `test_app.py`'s lifespan tests run the
    housekeeping pruners (`prune_pane_workspaces`/`prune_pane_tracks`) against
    the real DB, and with an `alive` set that didn't cover the live panes they
    deleted every row — real workspace/project membership gone. The opt-in
    `fresh_activity_db` fixture only protected tests that remembered to request
    it. This autouse guard redirects every test to a per-test temp DB and resets
    the cached connection unconditionally. `fresh_activity_db` still layers its
    own redirect on top for tests that want the module handle."""
    from periscope import activity, config, window_view

    monkeypatch.setattr(config, "ACTIVITY_DB", tmp_path / "autouse-activity.db")
    activity._CONN = None
    activity._git_cache.clear()
    activity._git_fetching.clear()
    window_view._reset_permission_state()
    yield
    window_view._reset_permission_state()
    # Close under _LOCK so a leaked in-flight write doesn't use-after-free the
    # connection mid-close (the documented CPython 3.14 sqlite segfault).
    with activity._LOCK:
        if activity._CONN is not None:
            activity._CONN.close()
            activity._CONN = None


@pytest.fixture(autouse=True)
def _no_tmux_persistence_tick(monkeypatch, tmp_path):
    """Keep the worker tick's tmux-persistence steps off the real machine.

    config.is_prod() is True under pytest (prod port, no PERISCOPE_DEV), so a
    test that runs activity._worker_tick would run the real continuum_save.sh
    against the developer's tmux server, and let tmux_persist.heal rewrite
    their ~/.config/periscope/tmux.conf with the hook pointed at whatever
    checkout the tests run from. Stubbed at seams the unit tests of save_now
    and heal don't go through."""
    from periscope import activity, resurrect

    monkeypatch.setattr(activity, "_heal_tmux_conf", lambda: None)
    monkeypatch.setattr(resurrect, "_CONTINUUM_SAVE_SH", tmp_path / "no-continuum" / "continuum_save.sh")


@pytest.fixture(autouse=True)
def _no_store_backup(monkeypatch):
    """Keep the lifespan's boot copy off the real machine: config.is_prod() is
    True under pytest, so each lifespan test would write into the developer's
    ~/.config/periscope/backups and push out a real copy. test_backup.py binds
    the real function at import."""
    from periscope import backup

    monkeypatch.setattr(backup, "back_up_stores", lambda: None)


@pytest.fixture(autouse=True)
def _no_track_maintenance(monkeypatch):
    """Keep resolve_pids' one-shot pane_tracks maintenance OFF by default.

    The module flag `pids._TRACKS_MAINTAINED` defaults to False (prod runs
    maintenance once per boot, from the first full-roster resolve), and a
    completed pass flips it True — module state that would leak across tests
    and make any suite exercising a full-roster resolve (routes/state,
    list_claudes) order-dependent. Pin it True here so maintenance never fires
    unless a test opts in by setting it False itself; monkeypatch restores the
    import-time default afterward."""
    from periscope import pids

    monkeypatch.setattr(pids, "_TRACKS_MAINTAINED", True, raising=False)


@pytest.fixture
def tmp_xdg_home(monkeypatch, tmp_path: Path) -> Path:
    """Redirect XDG_CONFIG_HOME so state.json, pidfile, and the log
    file all land in a per-test tempdir."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    return tmp_path


@pytest.fixture
def fake_tmux(mocker):
    """Replace periscope.tmux.tmux with a Mock. Returns the mock so the
    test can configure side_effect / return_value and assert call args.

    Activates only after Peel 2 ships periscope/tmux.py. Tests written
    before then skip when they request this fixture.
    """
    try:
        import periscope.tmux as tmux_mod
    except ImportError:
        pytest.skip("periscope.tmux not yet present (pre-Peel-2)")
    mock = mocker.patch.object(tmux_mod, "tmux", autospec=True)
    mock.return_value = ""
    return mock


@pytest.fixture
def fresh_activity_db(tmp_path, monkeypatch):
    """Point periscope.activity's lazy SQLite connection at a per-test
    tmp_path DB and clear its in-module caches, so tests never touch the
    user's real ~/.config/periscope/periscope.db. Yields the activity
    module for convenience."""
    from periscope import activity, config

    monkeypatch.setattr(config, "ACTIVITY_DB", tmp_path / "periscope.db")
    activity._CONN = None
    activity._git_cache.clear()
    activity._git_fetching.clear()
    yield activity
    # Acquire _LOCK before closing: a leaked background thread (e.g. the lifespan
    # prewarms) may be mid-executemany on this connection, and closing it from
    # under the C layer is a use-after-free → segfault under CPython 3.14. The
    # lock serializes us behind any in-flight write; every DB accessor holds it.
    with activity._LOCK:
        if activity._CONN is not None:
            activity._CONN.close()
            activity._CONN = None


@pytest.fixture(autouse=True)
def clean_state(tmp_xdg_home, monkeypatch):
    """Reset periscope.store._STATE to a fresh defaults dict for the test.
    Returns the dict so the test can prepopulate fields before exercising
    code-under-test.

    Autouse, because `_STATE` is loaded from the developer's REAL state.json at
    import and any test that never asked for this fixture read it. The spawn
    paths made that visible: `usage.choose_launch()` consults
    `settings.spawn_model`, so a pin set in the live dashboard put an `-e
    ANTHROPIC_MODEL=...` on windows that four "default sends no env" tests
    assert are bare — they passed or failed by what Tom had clicked.

    All in-tree consumers now go through the typed accessors in
    `periscope.store` (set_window_fields, get_window, update_ui, etc.) or
    via module-qualified `periscope.store._STATE` access. Monkeypatching
    `periscope.store._STATE` here is therefore sufficient — no rebind loop
    across consumer modules needed.
    """
    import periscope.store as store

    fresh = {
        "version": 2,
        "ui": {},
        "windows": {},
        "commands": [],
        "projects": {},
        "workspaces": {},
        "settings": {},
        "poke_log": {},
        # Two accounts, so account-B paths are exercisable by default; the
        # seeding rule itself is tested in test_store.py.
        "accounts": [
            {"id": "default", "label": "A", "config_dir": ""},
            {"id": "b", "label": "B", "config_dir": "/Users/x/.claude-b"},
        ],
    }
    monkeypatch.setattr(store, "_STATE", fresh)
    return fresh


def kill_tmux_test_server(sock):
    # In an agent's sandbox that denies socket connections, `new-session` still
    # starts a server, but `kill-server` cannot reach it.
    if subprocess.run(["tmux", "-L", sock, "kill-server"], capture_output=True).returncode:
        subprocess.run(["pkill", "-f", f"tmux -L {sock}"])


@pytest.fixture
def tmux_test_server(monkeypatch):
    """Isolated tmux server (-L) with no user config (-f /dev/null) + a
    harmless CLAUDE_EXEC stub, so spawns don't touch the default server,
    run user plugins (TPM / continuum), or launch real Claude."""
    sock = f"periscope-open-test-{uuid.uuid4().hex[:8]}"
    monkeypatch.setenv("PERISCOPE_TMUX_SOCKET", sock)
    monkeypatch.setenv("PERISCOPE_TMUX_CONFIG", "/dev/null")
    monkeypatch.setenv("PERISCOPE_CLAUDE_EXEC", "cat")  # sits on stdin; window stays alive
    monkeypatch.delenv("TMUX", raising=False)
    monkeypatch.delenv("TMUX_PANE", raising=False)
    yield sock
    kill_tmux_test_server(sock)


@pytest.fixture
def tmp_git_repo(tmp_path):
    """Real git repo with one commit. Returns a realpath'd Path (macOS
    /var -> /private/var, so callers compare against realpath)."""
    repo = tmp_path / "repo"
    repo.mkdir()
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@t",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@t",
    }
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "--allow-empty", "-qm", "init"], cwd=repo, env=env, check=True)
    return Path(os.path.realpath(repo))
