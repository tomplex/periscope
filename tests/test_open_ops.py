import os
import subprocess

import pytest

from periscope import config, open_ops, projects, tracks, worktree_spawn
from periscope.tmux import _tmux_mutate
from tests.conftest import needs_tmux


def test_fetch_pr_into_worktree_rejects_non_positive_pr(tmp_git_repo):
    with pytest.raises(ValueError, match="pr must be positive"):
        projects.fetch_pr_into_worktree(str(tmp_git_repo), 0)


def test_fetch_pr_into_worktree_worktree_add_failure_cleans_up_branch(tmp_git_repo, monkeypatch):
    """If git worktree add fails after the branch was fetched, the orphan
    local branch is deleted so a retry doesn't hit a non-fast-forward 409.
    This is the critical rollback path that lived in the old pr-review route.
    """
    # Create the local branch (simulating a successful _fetch_pr_branch).
    subprocess.run(
        ["git", "branch", "pr-42"],
        cwd=tmp_git_repo,
        check=True,
        capture_output=True,
    )
    wt_dest = str(tmp_git_repo.parent / "wt-pr-42")
    monkeypatch.setattr(worktree_spawn, "worktree_path", lambda repo, slug: wt_dest)
    monkeypatch.setattr(
        projects,
        "_resolve_pr_metadata",
        lambda repo, pr: {
            "headRefName": "feature-x",
            "isCrossRepository": False,
            "baseRefName": "main",
            "state": "OPEN",
        },
    )
    monkeypatch.setattr(projects, "_fetch_pr_branch", lambda *a, **k: None)

    # The add runs through worktree_spawn.worktree_add; fail it there and let
    # every other git call (the branch -D rollback included) run for real.
    real_run = worktree_spawn._run

    def patched_run(cmd, **kwargs):
        if "worktree" in cmd and "add" in cmd:
            return (1, "fatal: simulated worktree add failure")
        return real_run(cmd, **kwargs)

    monkeypatch.setattr(worktree_spawn, "_run", patched_run)

    from fastapi import HTTPException as FastHTTPException

    with pytest.raises(FastHTTPException) as exc_info:
        projects.fetch_pr_into_worktree(str(tmp_git_repo), 42)
    assert exc_info.value.status_code == 500

    # The orphan branch must be gone — confirmed by running git branch.
    result = subprocess.run(
        ["git", "-C", str(tmp_git_repo), "branch", "--list", "pr-42"],
        capture_output=True,
        text=True,
    )
    assert "pr-42" not in result.stdout, "orphan branch was not cleaned up after worktree add failure"


def test_fetch_pr_into_worktree_carries_the_git_crypt_key(tmp_git_repo, tmp_path, monkeypatch):
    """The PR path creates its worktree the same two-step way as spawn_worktree,
    so an unlocked git-crypt repo's secrets check out instead of aborting."""
    from pathlib import Path

    from tests.test_worktree_spawn import arm_fake_git_crypt

    arm_fake_git_crypt(tmp_git_repo)
    subprocess.run(["git", "-C", str(tmp_git_repo), "branch", "pr-42"], check=True)
    monkeypatch.setattr(worktree_spawn, "worktree_path", lambda repo, slug: str(tmp_path / "wt-pr-42"))
    monkeypatch.setattr(
        projects,
        "_resolve_pr_metadata",
        lambda repo, pr: {
            "headRefName": "feature-x",
            "isCrossRepository": False,
            "baseRefName": "main",
            "state": "OPEN",
        },
    )
    monkeypatch.setattr(projects, "_fetch_pr_branch", lambda *a, **k: None)

    res = projects.fetch_pr_into_worktree(str(tmp_git_repo), 42)

    assert (Path(res.path) / "secret").read_text() == "hunter2\n"


def test_fetch_pr_into_worktree_takes_the_next_free_path(tmp_git_repo, monkeypatch):
    """A folder already at the PR's path (your own worktree on its head branch, say) stays as it is: the PR
    gets the next free path, as a branch start does."""
    taken = tmp_git_repo.parent / "wt-dup-branch"
    taken.mkdir()
    (taken / "mine").write_text("keep\n")
    monkeypatch.setattr(worktree_spawn, "worktree_path", lambda repo, slug: str(tmp_git_repo.parent / f"wt-{slug}"))
    subprocess.run(["git", "-C", str(tmp_git_repo), "branch", "pr-99"], check=True)
    monkeypatch.setattr(
        projects,
        "_resolve_pr_metadata",
        lambda repo, pr: {
            "headRefName": "dup-branch",
            "isCrossRepository": False,
            "baseRefName": "main",
            "state": "OPEN",
        },
    )
    monkeypatch.setattr(projects, "_fetch_pr_branch", lambda *a, **k: None)

    res = projects.fetch_pr_into_worktree(str(tmp_git_repo), 99)

    assert res.path == f"{taken}-2"
    assert (taken / "mine").read_text() == "keep\n"
    head = subprocess.run(["git", "-C", res.path, "branch", "--show-current"], capture_output=True, text=True)
    assert head.stdout.strip() == "pr-99"


def test_fetch_pr_into_worktree_returns_metadata(tmp_git_repo, monkeypatch):
    # Redirect worktree_path to a location inside tmp_git_repo so git worktree
    # add runs for real without touching ~/dev/worktrees.
    wt_dest = str(tmp_git_repo.parent / "wt-pr-7")
    monkeypatch.setattr(worktree_spawn, "worktree_path", lambda repo, slug: wt_dest)
    # Create the local branch that worktree add will check out — normally
    # created by _fetch_pr_branch (which we stub out).
    subprocess.run(
        ["git", "branch", "pr-7"],
        cwd=tmp_git_repo,
        check=True,
        capture_output=True,
    )
    monkeypatch.setattr(
        projects,
        "_resolve_pr_metadata",
        lambda repo, pr: {"headRefName": "pr-7", "isCrossRepository": False, "baseRefName": "main", "state": "OPEN"},
    )
    monkeypatch.setattr(projects, "_fetch_pr_branch", lambda *a, **k: None)
    res = projects.fetch_pr_into_worktree(str(tmp_git_repo), 7)
    assert res.path and res.base_branch == "main" and res.is_fork is False


def test_ensure_project_registers_when_absent(tmp_git_repo, clean_state):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    assert proj["tmux_session"] and proj["repo"] == repo
    assert repo in projects.all_projects()


def test_ensure_project_idempotent_no_409(tmp_git_repo, clean_state):
    repo = str(tmp_git_repo)
    first = open_ops.ensure_project(repo, repo)
    again = open_ops.ensure_project(repo, repo)  # must NOT raise
    assert again["tmux_session"] == first["tmux_session"]


@needs_tmux
def test_ensure_session_spawns_when_dead(tmp_git_repo, clean_state, tmux_test_server):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    session, claude_pid, created = open_ops.ensure_session(proj, repo)
    assert session == config.MANAGED_SESSION and claude_pid
    assert claude_pid in created and len(created) == 2  # agent + shell, for the caller to tag by pid
    assert _tmux_mutate("has-session", "-t", session)[0] is True


@needs_tmux
def test_ensure_session_ignores_prefix_sibling_session(tmp_git_repo, clean_state, tmux_test_server):
    # tmux resolves `-t periscope` to periscope-input by prefix when no exact
    # match exists: every ⌘K open landed hidden in the input client's session.
    from periscope.tmux import tmux

    sibling = f"{config.MANAGED_SESSION}-input"
    _tmux_mutate("new-session", "-d", "-s", sibling)
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    open_ops.ensure_session(proj, repo)
    assert tmux("list-windows", "-t", f"={sibling}", "-F", "#{window_id}").count("@") == 1
    assert tmux("list-windows", "-t", f"={config.MANAGED_SESSION}", "-F", "#{window_name}").split() == [
        "claude",
        "shell",
    ]


@needs_tmux
def test_ensure_session_focuses_when_live_and_ours(tmp_git_repo, clean_state, tmux_test_server):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    s1, pid1, _ = open_ops.ensure_session(proj, repo)
    s2, pid2, created = open_ops.ensure_session(proj, repo)  # must NOT spawn a 2nd window pair
    assert s1 == s2 and pid1 == pid2
    assert created == ()  # a focus made nothing, so nothing gets tagged by pid


@needs_tmux
def test_ensure_session_two_repos_share_session_distinct_panes(tmp_path, clean_state, tmux_test_server):
    """Core name-collision regression: two DIFFERENT repos both spawn into the
    one shared MANAGED_SESSION, yet each gets its OWN claude window — proving
    send-keys/stamp/select target by window id, not the ambiguous "claude"
    name (which would collapse onto the first match)."""

    def _repo(name: str) -> str:
        d = tmp_path / name
        d.mkdir()
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@t",
        }
        subprocess.run(["git", "init", "-q"], cwd=d, check=True)
        subprocess.run(["git", "commit", "--allow-empty", "-qm", "i"], cwd=d, env=env, check=True)
        return os.path.realpath(d)

    repo_a, repo_b = _repo("a"), _repo("b")
    proj_a = open_ops.ensure_project(repo_a, repo_a)
    proj_b = open_ops.ensure_project(repo_b, repo_b)
    sess_a, pid_a, _ = open_ops.ensure_session(proj_a, repo_a)
    sess_b, pid_b, _ = open_ops.ensure_session(proj_b, repo_b)

    assert sess_a == sess_b == config.MANAGED_SESSION
    assert pid_a and pid_b and pid_a != pid_b
    from periscope.tmux import tmux

    claude_count = sum(
        1
        for r in tmux("list-windows", "-t", config.MANAGED_SESSION, "-F", "#{window_name}").split("\n")
        if r.strip() == "claude"
    )
    assert claude_count >= 2


def test_resolve_worktree_session_non_git_returns_none(tmp_path, clean_state):
    # No worktree to anchor a rail item to → caller falls back to its session.
    assert open_ops.resolve_worktree_session(str(tmp_path)) is None


@needs_tmux
def test_resolve_worktree_session_registers_and_keeps_name(tmp_git_repo, clean_state, tmux_test_server):
    repo = str(tmp_git_repo)
    name, proj = open_ops.resolve_worktree_session(repo)
    assert name == proj["tmux_session"]  # name free → kept as-is
    assert proj["repo"] == repo
    assert repo in projects.all_projects()  # project registered
    # Creates no window — the caller spawns the pane itself.
    assert _tmux_mutate("has-session", "-t", name)[0] is False


@needs_tmux
def test_resolve_worktree_session_keeps_name_when_live_and_ours(tmp_git_repo, clean_state, tmux_test_server):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    # A live session that already owns the worktree → caller new-tabs into it.
    _tmux_mutate("new-session", "-d", "-s", proj["tmux_session"], "-c", repo)
    name, _ = open_ops.resolve_worktree_session(repo)
    assert name == proj["tmux_session"]  # NOT deduped


@needs_tmux
def test_resolve_worktree_session_dedupes_foreign_name(tmp_git_repo, clean_state, tmux_test_server):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    # The recorded name is occupied by an unrelated session in a different cwd.
    _tmux_mutate("new-session", "-d", "-s", proj["tmux_session"], "-c", "/tmp")
    name, _ = open_ops.resolve_worktree_session(repo)
    assert name != proj["tmux_session"]  # deduped
    assert projects.get_project(repo)["tmux_session"] == name  # row updated


@needs_tmux
@pytest.mark.parametrize("racer", ["spawn", "open"])
def test_concurrent_first_registrations_of_a_dir_both_succeed(
    racer, tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server, monkeypatch
):
    """ensure_project is check-then-insert, and create_project raises on an
    existing row. MCP spawn_claude (workspace="new", and every commander spawn)
    registers through resolve_worktree_session on the event loop, which raced a
    threadpool open (⌘K's POST /api/open, /api/workspaces/spawn) on a dir
    neither had registered: both saw no project, and the loser died "project
    already exists" (a 400 when it was the open). Here the second registration
    starts while the first sits between its check and its insert. [open] is
    that production pairing; [spawn] runs two resolve_worktree_session calls on
    threads, which production can't (MCP handlers run one at a time on the
    loop), so it tests that function's lock on its own."""
    import threading

    repo = str(tmp_git_repo)
    real_branch = open_ops.resolve_repo_and_branch  # ensure_project's step between check and insert
    first = threading.current_thread()
    second_checked = threading.Event()
    second: dict = {}

    def second_registration():
        try:
            if racer == "spawn":
                second["res"] = open_ops.resolve_worktree_session(repo)
            else:
                second["res"] = open_ops.open_target(open_ops.PathTarget(path=repo))
        except Exception as e:  # noqa: BLE001 — surfaced by the assert below
            second["err"] = e

    t2 = threading.Thread(target=second_registration)

    def branch(path):
        if threading.current_thread() is first:
            t2.start()
            # Unserialised, the second passes its check now; serialised, it waits
            # for this registration to return, and this times out.
            second_checked.wait(timeout=1.0)
        else:
            second_checked.set()
        return real_branch(path)

    monkeypatch.setattr(open_ops, "resolve_repo_and_branch", branch)
    try:
        name, proj = open_ops.resolve_worktree_session(repo)
    finally:
        t2.join(timeout=10)
    assert not t2.is_alive()
    assert "err" not in second, second.get("err")
    assert proj["repo"] == repo
    assert projects.get_project(repo)["tmux_session"] == name


def test_worktree_for_branch_matches_enumerated(tmp_git_repo, clean_state):
    repo = str(tmp_git_repo)
    from periscope.gitutil import detect_default_branch

    default = detect_default_branch(repo)
    assert open_ops.worktree_for_branch(repo, default) == os.path.realpath(repo)
    assert open_ops.worktree_for_branch(repo, "no-such-branch") is None


from periscope import store


@needs_tmux
def test_open_target_path_spawns_dormant_then_focuses(tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server):
    from periscope import tracks

    repo = str(tmp_git_repo)
    r1 = open_ops.open_target(open_ops.PathTarget(path=repo))
    assert r1.repo == repo and r1.claude_pid
    assert r1.tmux_session == config.MANAGED_SESSION
    # Opened panes are tagged into the repo's default track (pane_tracks),
    # NOT pane_projects — grouping is track-only, keyed on the @periscope_id.
    tid = tracks.repo_default_track(repo)
    assert tid == repo  # repo-default track id == repo path
    assert fresh_activity_db.get_pane_track(r1.claude_pid) == tid
    assert tid in r1.ui["track_order"]
    assert r1.claude_pid in r1.ui["tabs_by_track"][tid]
    r2 = open_ops.open_target(open_ops.PathTarget(path=repo))  # idempotent focus
    assert r2.tmux_session == r1.tmux_session
    # The focus branch must still report the pane it focused — that identity is
    # what lets the client select it, so "already open" is visible, not a no-op.
    assert r2.claude_pid == r1.claude_pid


def test_open_naming_no_agent_focuses_another_agents_pane(
    tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server, monkeypatch
):
    repo = str(tmp_git_repo)
    r1 = open_ops.open_target(open_ops.PathTarget(path=repo), agent="claude")
    clean_state["settings"]["spawn_agent"] = "antigravity"
    monkeypatch.setattr(open_ops.session_status, "installed_agents", lambda: ["claude", "antigravity"])
    # A second pair in a dir that already has an agent was the surprise: the pin names only a new pane's agent.
    r2 = open_ops.open_target(open_ops.PathTarget(path=repo))
    assert (r2.agent_pid, r2.agent) == (r1.agent_pid, "claude")


def test_open_target_non_git_path_raises(tmp_path, clean_state):
    with pytest.raises(ValueError):
        open_ops.open_target(open_ops.PathTarget(path=str(tmp_path)))


def test_open_target_missing_path_says_so(tmp_path, clean_state):
    """A typo must not report "not inside a git repo" — that sends you looking
    for the wrong problem. The existence check runs before the git check."""
    with pytest.raises(ValueError, match="no such directory"):
        open_ops.open_target(open_ops.PathTarget(path=str(tmp_path / "nope")))


def test_open_target_expands_tilde(monkeypatch, tmp_path, clean_state):
    """The omnibox hands over whatever was typed, so `~` arrives unexpanded;
    git -C takes it literally and fails."""
    monkeypatch.setenv("HOME", str(tmp_path))
    seen = {}

    def fake_toplevel(path):
        seen["path"] = path
        raise ValueError("stop here")  # far enough: expansion already happened

    monkeypatch.setattr(open_ops, "_git_toplevel", fake_toplevel)
    (tmp_path / "proj").mkdir()
    with pytest.raises(ValueError):
        open_ops.open_target(open_ops.PathTarget(path="~/proj"))
    assert seen["path"] == str(tmp_path / "proj")


@needs_tmux
def test_open_path_tags_only_its_own_panes(tmp_path, clean_state, fresh_activity_db, tmux_test_server):
    """Opening a project must tag ONLY the panes at its toplevel. The shared
    MANAGED_SESSION holds EVERY project's panes, so a session-wide re-tag
    moves the entire rail into the newly opened track (the sts2-seed-finder
    clobber: one open re-homed all 31 tabs)."""
    from periscope import tracks

    def _repo(name: str) -> str:
        d = tmp_path / name
        d.mkdir()
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@t",
        }
        subprocess.run(["git", "init", "-q"], cwd=d, check=True)
        subprocess.run(["git", "commit", "--allow-empty", "-qm", "i"], cwd=d, env=env, check=True)
        return os.path.realpath(d)

    repo_a, repo_b = _repo("a"), _repo("b")
    r_a = open_ops.open_target(open_ops.PathTarget(path=repo_a))
    assert fresh_activity_db.get_pane_track(r_a.claude_pid) == repo_a
    # A user goal-track move must also survive later opens. Tags key on the
    # stamped @periscope_id (pid_raw on raw rows), not the %N pane id.
    tk = tracks.create_track(name="my goal")
    # The shell sibling, found by its tag — NOT its cwd, which reads wrong while
    # the shell is still in its rc (see test_open_tags_new_panes_mid_rc).
    moved_pid = next(
        w["pid_raw"]
        for w in open_ops.list_windows()
        if w.get("pid_raw")
        and w["pid_raw"] != r_a.claude_pid
        and fresh_activity_db.get_pane_track(w["pid_raw"]) == repo_a
    )
    tracks.move_pane(moved_pid, tk["id"])

    r_b = open_ops.open_target(open_ops.PathTarget(path=repo_b))
    assert fresh_activity_db.get_pane_track(r_b.claude_pid) == repo_b
    # B's open left A's panes alone.
    assert fresh_activity_db.get_pane_track(r_a.claude_pid) == repo_a
    assert fresh_activity_db.get_pane_track(moved_pid) == tk["id"]
    # Re-opening A (focus path) keeps the explicit goal-track tag too.
    open_ops.open_target(open_ops.PathTarget(path=repo_a))
    assert fresh_activity_db.get_pane_track(moved_pid) == tk["id"]


@needs_tmux
def test_open_tags_new_panes_mid_rc(tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server, monkeypatch):
    """Regression (flaky test_open_path_tags_only_its_own_panes): a fresh
    pane's cwd is its foreground process's, and ~60ms into zsh's rc
    oh-my-zsh's `cd $ZSH` subshell reads as ~/.oh-my-zsh. The tag loop runs
    inside that window, so it must tag the panes it created by pid.

    The @periscope_opened record is blanked too: it also sits the new pair at
    the repo, so with it left in, dropping the pid path from the tag loop
    passed."""
    real = open_ops.list_windows
    monkeypatch.setattr(
        open_ops, "list_windows", lambda: [{**w, "cwd": "/Users/x/.oh-my-zsh", "opened": ""} for w in real()]
    )
    repo = str(tmp_git_repo)
    res = open_ops.open_target(open_ops.PathTarget(path=repo))
    new = [w["pid_raw"] for w in real() if w.get("pid_raw")]
    assert res.agent_pid in new and len(new) == 2  # agent + shell
    assert {fresh_activity_db.get_pane_track(p) for p in new} == {repo}


@needs_tmux
def test_repeat_open_mid_rc_focuses_instead_of_duplicating(
    tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server, monkeypatch
):
    """Create-or-focus read the same untrustworthy cwd the tag loop did: a
    second open of the dir, a moment after the first returned, landing while
    the first pair's shells were still in their rc saw nothing at the repo and
    spawned another agent+shell pair. (Concurrent opens: next test.)"""
    real = open_ops.list_windows
    monkeypatch.setattr(open_ops, "list_windows", lambda: [{**w, "cwd": "/Users/x/.oh-my-zsh"} for w in real()])
    repo = str(tmp_git_repo)
    r1 = open_ops.open_target(open_ops.PathTarget(path=repo))
    r2 = open_ops.open_target(open_ops.PathTarget(path=repo))
    assert r2.agent_pid == r1.agent_pid
    assert len([w for w in real() if w.get("pid_raw")]) == 2  # still one agent + one shell


@needs_tmux
def test_concurrent_repeat_open_focuses_instead_of_duplicating(
    tmp_git_repo, clean_state, fresh_activity_db, tmux_test_server, monkeypatch
):
    """A double submit is two POSTs on two threadpool threads (the MCP `open`
    tool races ⌘K the same way), so the second open's check can land while
    the first is still inside _layout_two_window before its agent window is
    created. It saw no agent at the repo and built a second pair. Here the
    second open starts right before the first creates its agent window."""
    import threading

    from periscope import tmux as tmux_mod

    repo = str(tmp_git_repo)
    real_open, real_layout = tmux_mod.open_window, open_ops._layout_two_window
    first = threading.current_thread()
    first_started = False
    second_built = threading.Event()
    second: dict = {}

    def second_open():
        try:
            second["res"] = open_ops.open_target(open_ops.PathTarget(path=repo))
        except Exception as e:  # noqa: BLE001 — surfaced by the assert below
            second["err"] = e

    t2 = threading.Thread(target=second_open)

    def hooked_open(*args, **kwargs):
        nonlocal first_started
        if threading.current_thread() is first and not first_started:
            first_started = True
            t2.start()
            # Unserialised, the second open builds its pair now; serialised,
            # it waits for this one to return, and this times out.
            second_built.wait(timeout=1.0)
        return real_open(*args, **kwargs)

    def layout(*a, **kw):
        try:
            return real_layout(*a, **kw)
        finally:
            if threading.current_thread() is not first:
                second_built.set()

    monkeypatch.setattr(tmux_mod, "open_window", hooked_open)
    monkeypatch.setattr(open_ops, "_layout_two_window", layout)
    r1 = open_ops.open_target(open_ops.PathTarget(path=repo))
    t2.join(timeout=10)
    assert not t2.is_alive()
    assert "err" not in second, second.get("err")
    assert second["res"].agent_pid == r1.agent_pid
    assert len([w for w in open_ops.list_windows() if w.get("pid_raw")]) == 2  # one agent + one shell


def test_recorded_open_dir_counts_only_while_the_pane_is_fresh(monkeypatch):
    """The agent window outlives its agent: quit claude, cd elsewhere, start
    another, and a record trusted forever would focus that pane on every later
    open of the dir it was first opened at."""
    import time

    row = {"session": "s", "name": "claude", "pid_raw": "aaaa1111", "cwd": "/elsewhere"}
    monkeypatch.setattr(open_ops, "list_windows", lambda: [row])
    row["opened"] = f"{int(time.time())} /repo"
    assert open_ops._session_owns_dir("s", "/repo")
    assert open_ops._agent_pid_for_dir("s", "/repo", "claude") == "aaaa1111"
    row["opened"] = f"{int(time.time()) - open_ops._OPENED_TRUST_S - 5} /repo"
    assert not open_ops._session_owns_dir("s", "/repo")
    assert open_ops._agent_pid_for_dir("s", "/repo", "claude") == ""


def test_empty_cwd_sits_nowhere(tmp_path, monkeypatch):
    """Mid-rc a pane's cwd can read "", and realpath("") is the server's own
    cwd: prod runs from the periscope checkout, so a fresh pane of any project
    sat "at" it."""
    monkeypatch.chdir(tmp_path)
    here = os.path.realpath(tmp_path)
    monkeypatch.setattr(
        open_ops, "list_windows", lambda: [{"session": "s", "name": "claude", "pid_raw": "aaaa1111", "cwd": ""}]
    )
    assert not open_ops._session_owns_dir("s", here)
    assert open_ops._agent_pid_for_dir("s", here, "claude") == ""


@needs_tmux
def test_open_of_the_server_cwd_leaves_a_pane_reading_empty_cwd_alone(
    tmp_git_repo, tmp_path, clean_state, fresh_activity_db, tmux_test_server, monkeypatch
):
    """Both readers of an empty cwd: opening the dir the server runs from
    focused another project's fresh agent window instead of creating, and its
    tag loop claimed that pane into this repo's track."""
    from periscope import pids

    (tmp_path / "other").mkdir()
    there = pids.mint_pid()
    ok, there_win = _tmux_mutate(
        "new-session", "-d", "-s", config.MANAGED_SESSION, "-n", "claude", "-c", str(tmp_path / "other"),
        "-P", "-F", "#{window_id}", "sleep 600",
        ";", "set-option", "-w", "-t", f"={config.MANAGED_SESSION}:", "@periscope_id", there,
    )  # fmt: skip
    assert ok, there_win
    real = open_ops.list_windows
    monkeypatch.setattr(
        open_ops, "list_windows", lambda: [{**w, "cwd": ""} if w.get("pid_raw") == there else w for w in real()]
    )
    repo = str(tmp_git_repo)
    monkeypatch.chdir(repo)

    res = open_ops.open_target(open_ops.PathTarget(path=repo))

    assert res.agent_pid != there
    assert fresh_activity_db.get_pane_track(there) is None


@needs_tmux
def test_open_claims_untagged_panes_at_its_toplevel_only(
    tmp_git_repo, tmp_path, clean_state, fresh_activity_db, tmux_test_server
):
    """Panes the open did NOT create reach the tag loop only through its cwd
    test: that is both the claim on this repo's untagged panes and the scope
    that leaves other projects' alone (the sts2-seed-finder clobber). Neither
    was tested once created panes went by pid. `sleep` keeps
    pane_current_path steady, unlike a shell mid-rc."""
    from periscope import pids

    (tmp_path / "other").mkdir()
    repo_s, other_s = str(tmp_git_repo), os.path.realpath(tmp_path / "other")
    sess = config.MANAGED_SESSION
    here, there = pids.mint_pid(), pids.mint_pid()
    ok, here_win = _tmux_mutate(
        "new-session", "-d", "-s", sess, "-c", repo_s, "-P", "-F", "#{window_id}", "sleep 600",
        ";", "set-option", "-w", "-t", f"={sess}:", "@periscope_id", here,
    )  # fmt: skip
    assert ok, here_win
    ok, there_win = _tmux_mutate(
        "new-window", "-t", f"{sess}:", "-c", other_s, "-P", "-F", "#{window_id}", "sleep 600",
        ";", "set-option", "-w", "-t", f"={sess}:", "@periscope_id", there,
    )  # fmt: skip
    assert ok, there_win

    open_ops.open_target(open_ops.PathTarget(path=repo_s))

    assert fresh_activity_db.get_pane_track(here) == repo_s
    assert fresh_activity_db.get_pane_track(there) is None


@needs_tmux
def test_open_target_pr_stamps_linked_pr(tmp_git_repo, clean_state, tmux_test_server, monkeypatch):
    repo = str(tmp_git_repo)
    monkeypatch.setattr(
        projects,
        "fetch_pr_into_worktree",
        lambda r, pr: projects.PRWorktree(
            path=repo, base_branch="main", is_fork=False, local_branch="pr-9", pr_state="OPEN", name="pr-9"
        ),
    )
    res = open_ops.open_target(open_ops.PRTarget(repo=repo, pr=9))
    assert store.get_window(res.claude_pid).get("linked_pr") == 9


def test_place_in_rail_writes_track_keys(tmp_git_repo, clean_state):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    ui = open_ops.place_in_rail(proj["tmux_session"], proj, ["p1", "p2"])
    track_id = tracks.repo_default_track(proj["repo"])
    assert track_id in ui["track_order"]
    assert ui["tabs_by_track"][track_id] == ["p1", "p2"]
    assert store.get_ui() == ui  # returns exactly what was persisted


def test_place_in_rail_writes_no_pre_tracks_keys(tmp_git_repo, clean_state):
    # Regression guard: the rail reads track_order/tabs_by_track. Writing the
    # pre-tracks trio persisted nothing once track_order existed, so the
    # omnibox's placement silently no-op'd.
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    ui = open_ops.place_in_rail(proj["tmux_session"], proj, ["p1"])
    assert "worktrees_by_repo" not in ui
    assert "panes_by_worktree" not in ui


def test_place_in_rail_is_idempotent(tmp_git_repo, clean_state):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    open_ops.place_in_rail(proj["tmux_session"], proj, ["p1"])
    ui = open_ops.place_in_rail(proj["tmux_session"], proj, ["p1", "p2"])
    track_id = tracks.repo_default_track(proj["repo"])
    assert ui["track_order"].count(track_id) == 1
    assert ui["tabs_by_track"][track_id] == ["p1", "p2"]  # p1 not duplicated


def test_place_session_in_rail_places_the_sessions_stamped_panes(tmp_git_repo, clean_state, mocker):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    rows = [
        {"session": "s", "pid_raw": "p1"},
        {"session": "s", "pid_raw": ""},
        {"session": "other", "pid_raw": "p9"},
        {"session": "s", "pid_raw": "p2"},
    ]
    listing = mocker.patch("periscope.open_ops.list_windows", return_value=rows)
    track_id = tracks.repo_default_track(proj["repo"])
    assert open_ops.place_session_in_rail("s", proj, "p2")["tabs_by_track"][track_id] == ["p1", "p2"]
    # No stamped pane in the listing yet: the spawned pane alone.
    listing.return_value = [{"session": "s", "pid_raw": ""}]
    assert open_ops.place_session_in_rail("s", proj, "p3")["tabs_by_track"][track_id] == ["p1", "p2", "p3"]


def test_build_catalog_lists_repo_and_main_worktree(tmp_git_repo, clean_state, monkeypatch):
    repo = str(tmp_git_repo)
    monkeypatch.setattr(open_ops, "discover_repos", lambda: {repo})
    cat = open_ops.build_catalog()
    assert any(r["repo"] == repo for r in cat["repos"])
    assert any(w["path"] == os.path.realpath(repo) and w["is_main"] for w in cat["worktrees"])


def test_build_catalog_gives_each_repo_its_github_slug(tmp_git_repo, clean_state, monkeypatch):
    repo = str(tmp_git_repo)
    monkeypatch.setattr(open_ops, "discover_repos", lambda: {repo})
    assert open_ops.build_catalog()["repos"][0]["slug"] is None
    subprocess.run(["git", "-C", repo, "remote", "add", "origin", "git@github.com:acme/api.git"], check=True)
    assert open_ops.build_catalog()["repos"][0]["slug"] == "acme/api"


def test_open_target_pr_rolls_back_worktree_on_open_failure(tmp_git_repo, clean_state, monkeypatch):
    repo = str(tmp_git_repo)
    discarded = {}
    monkeypatch.setattr(
        projects,
        "fetch_pr_into_worktree",
        lambda r, pr: projects.PRWorktree(
            path=repo, base_branch="main", is_fork=False, local_branch="pr-13", pr_state="OPEN", name="pr-13"
        ),
    )

    def boom(path, agent, focus_any_agent):  # make the path-case fail
        raise RuntimeError("spawn failed")

    monkeypatch.setattr(open_ops, "_open_path", boom)
    monkeypatch.setattr(
        projects,
        "_discard_pr_worktree",
        lambda repo_, path, branch: discarded.update(repo=repo_, path=path, branch=branch),
    )
    with pytest.raises(RuntimeError):
        open_ops.open_target(open_ops.PRTarget(repo=repo, pr=13))
    assert discarded == {"repo": repo, "path": repo, "branch": "pr-13"}


# --- account auto-selection on the unified-open surface ---------------------
# ⌘K omnibox / POST /api/open / PR review all land in ensure_session. Without
# this they pinned every pane to the default subscription — the one that fills
# up first, and the reason the second account exists.


def _capture_layout(monkeypatch):
    seen: dict = {}
    monkeypatch.setattr(open_ops, "_session_live", lambda _s: False)
    monkeypatch.setattr(open_ops, "_layout_two_window", lambda *a, **kw: seen.update(kw) or ("pidA", "pidB"))
    return seen


def test_ensure_session_auto_picks_the_emptiest_account(monkeypatch):
    from periscope import usage

    seen = _capture_layout(monkeypatch)
    from periscope.launch_policy import Launch

    monkeypatch.setattr(usage, "choose_launch", lambda account=None, model=None: Launch(account or "b", None, ""))
    open_ops.ensure_session({}, "/repo")
    assert seen.get("account") == "b"


def test_ensure_session_explicit_account_wins(monkeypatch):
    from periscope import usage

    seen = _capture_layout(monkeypatch)
    from periscope.launch_policy import Launch

    monkeypatch.setattr(usage, "choose_launch", lambda account=None, model=None: Launch(account or "b", None, ""))
    open_ops.ensure_session({}, "/repo", account="default")
    assert seen.get("account") == "default"


def test_ensure_session_passes_the_effort_pin_to_the_layout(monkeypatch):
    from periscope import usage

    seen = _capture_layout(monkeypatch)
    from periscope.launch_policy import Launch

    monkeypatch.setattr(usage, "choose_launch", lambda account=None, model=None: Launch("b", None, "", effort="low"))
    open_ops.ensure_session({}, "/repo")
    assert seen.get("effort") == "low"


def test_ensure_session_never_auto_picks_for_codex(monkeypatch):
    """Codex has no Claude subscription — binding one would be meaningless."""
    from periscope import usage

    seen = _capture_layout(monkeypatch)
    from periscope.launch_policy import Launch

    monkeypatch.setattr(usage, "choose_launch", lambda account=None, model=None: Launch(account or "b", None, ""))
    open_ops.ensure_session({}, "/repo", agent="codex")
    assert seen.get("account") in (None, "")


def test_ensure_session_never_gives_agy_the_effort_pin(monkeypatch):
    # The header's effort pin is Claude's; agy would get it as `--effort`.
    from periscope import usage

    seen = _capture_layout(monkeypatch)
    from periscope.launch_policy import Launch

    monkeypatch.setattr(usage, "choose_launch", lambda account=None, model=None: Launch("b", None, "", effort="max"))
    open_ops.ensure_session({}, "/repo", agent="antigravity")
    assert seen.get("effort") is None


def test_ensure_session_gives_the_pinned_agent_its_model_and_effort(monkeypatch):
    seen = _capture_layout(monkeypatch)
    pins = {"spawn_agent": "antigravity", "spawn_agent_model": "gemini-4-neon", "spawn_agent_effort": "high"}
    monkeypatch.setattr(open_ops.store, "get_settings", lambda: pins)
    open_ops.ensure_session({}, "/repo", agent="antigravity")
    assert (seen.get("model"), seen.get("effort")) == ("gemini-4-neon", "high")


def test_ensure_session_keeps_the_agent_pins_from_another_agent(monkeypatch):
    # agy's model id on Codex's command line would fail the launch.
    seen = _capture_layout(monkeypatch)
    pins = {"spawn_agent": "antigravity", "spawn_agent_model": "gemini-4-neon", "spawn_agent_effort": "high"}
    monkeypatch.setattr(open_ops.store, "get_settings", lambda: pins)
    open_ops.ensure_session({}, "/repo", agent="codex")
    assert (seen.get("model"), seen.get("effort")) == (None, None)


@pytest.mark.parametrize(
    ("pin", "named", "installed", "expected"),
    [
        (None, None, ["claude", "antigravity"], "claude"),
        ("antigravity", None, ["claude", "antigravity"], "antigravity"),
        ("antigravity", "claude", ["claude", "antigravity"], "claude"),
        # A pinned agent no pane can run would fail to start: Claude starts instead.
        ("antigravity", None, ["claude"], "claude"),
    ],
)
def test_open_target_starts_the_named_agent_else_the_pinned_one(monkeypatch, pin, named, installed, expected):
    seen = {}
    monkeypatch.setattr(open_ops.store, "get_settings", lambda: {"spawn_agent": pin} if pin else {})
    monkeypatch.setattr(open_ops.session_status, "installed_agents", lambda: installed)
    monkeypatch.setattr(
        open_ops, "_open_path", lambda path, agent, focus_any_agent: seen.update(agent=agent, any=focus_any_agent)
    )
    open_ops.open_target(open_ops.PathTarget(path="/repo"), agent=named)
    # Only an open that names its agent passes over another agent's pane at the dir.
    assert seen == {"agent": expected, "any": named is None}


def test_agent_pid_for_dir_with_no_agent_matches_any_agents_pane(mocker):
    rows = [
        {"session": "periscope", "name": "zsh", "pane_id": "%4", "pane_pid": "100", "pid_raw": "sh00", "cwd": "/repo"},
        {"session": "periscope", "name": "agy", "pane_id": "%5", "pane_pid": "101", "pid_raw": "ag11", "cwd": "/repo"},
    ]
    mocker.patch.object(open_ops, "list_windows", return_value=rows)
    mocker.patch(
        "periscope.agent_processes.agent_process_for_pane",
        side_effect=lambda p, _: "antigravity" if p == "%5" else None,
    )
    mocker.patch("periscope.session_status.live_session_id_for_pane", return_value=None)
    assert open_ops._agent_pid_for_dir("periscope", "/repo", None) == "ag11"
    assert open_ops._agent_pid_for_dir("periscope", "/repo", "claude") == ""


def test_worktree_for_branch_does_not_answer_from_a_stale_cache(tmp_git_repo, tmp_path):
    """A `git switch` inside a worktree moves a branch with NO invalidation.

    The 60s worktrees cache exists for the 3s /api/state poll, not for a
    create-or-reuse decision. Reading it here answered wrong in both
    directions: naming a worktree that had since drifted OFF the branch (the
    new tab lands in unrelated work), and missing one that had drifted ONTO it
    — which is how `.worktrees/master-2`, `-3`, `-4`, `-5` got minted on a repo
    whose owner branches off inside the master worktree as a matter of habit.
    """
    repo = str(tmp_git_repo)
    wt = tmp_path / "wt-feat"
    subprocess.run(["git", "-C", repo, "worktree", "add", "-q", "-b", "feat", str(wt)], check=True, capture_output=True)
    assert open_ops.worktree_for_branch(repo, "feat") == os.path.realpath(wt)

    subprocess.run(["git", "-C", str(wt), "switch", "-q", "-c", "elsewhere"], check=True, capture_output=True)
    assert open_ops.worktree_for_branch(repo, "feat") is None
    assert open_ops.worktree_for_branch(repo, "elsewhere") == os.path.realpath(wt)


def test_discover_repos_scans_each_root_one_level_deep(clean_state, tmp_path):
    root_a, root_b = tmp_path / "a", tmp_path / "b"
    for d in ("repo1/.git", ".hidden/.git", "worktrees/x/.git", "plain"):
        (root_a / d).mkdir(parents=True)
    (root_b / "repo2/.git").mkdir(parents=True)
    (tmp_path / "unlisted/repo3/.git").mkdir(parents=True)
    clean_state["settings"]["repo_roots"] = [str(root_a), str(root_b), str(tmp_path / "missing")]
    assert open_ops.discover_repos() == {str((root_a / "repo1").resolve()), str((root_b / "repo2").resolve())}


def test_agent_pid_for_dir_matches_renamed_agent_panes(mocker):
    rows = [
        {
            "session": "periscope",
            "name": "fix-login",
            "pane_id": "%5",
            "pane_pid": "101",
            "pid_raw": "cl11",
            "cwd": "/repo",
        },
        {
            "session": "periscope",
            "name": "refactor",
            "pane_id": "%6",
            "pane_pid": "102",
            "pid_raw": "cx22",
            "cwd": "/repo",
        },
    ]
    mocker.patch.object(open_ops, "list_windows", return_value=rows)
    mocker.patch(
        "periscope.agent_processes.agent_process_for_pane", side_effect=lambda p, _: "codex" if p == "%6" else False
    )
    mocker.patch(
        "periscope.session_status.live_session_id_for_pane", side_effect=lambda p: "sid-1" if p == "%5" else None
    )

    assert open_ops._agent_pid_for_dir("periscope", "/repo", "claude") == "cl11"
    assert open_ops._agent_pid_for_dir("periscope", "/repo", "codex") == "cx22"
    assert open_ops._agent_pid_for_dir("periscope", "/repo", "antigravity") == ""


def test_place_session_in_rail_does_not_scoop_unrelated_managed_panes(tmp_git_repo, clean_state, mocker):
    repo = str(tmp_git_repo)
    proj = open_ops.ensure_project(repo, repo)
    rows = [
        {"session": config.MANAGED_SESSION, "pid_raw": "other-repo-1"},
        {"session": config.MANAGED_SESSION, "pid_raw": "this-repo-1"},
    ]
    mocker.patch("periscope.open_ops.list_windows", return_value=rows)
    track_id = tracks.repo_default_track(proj["repo"])

    ui = open_ops.place_session_in_rail(config.MANAGED_SESSION, proj, "this-repo-1")
    assert ui["tabs_by_track"][track_id] == ["this-repo-1"]

    ui2 = open_ops.place_session_in_rail(
        config.MANAGED_SESSION, proj, "this-repo-1", only_pids=["this-repo-1", "this-shell-1"]
    )
    assert ui2["tabs_by_track"][track_id] == ["this-repo-1", "this-shell-1"]


def test_session_live_does_not_kick_state_hub(mocker):
    kick = mocker.patch("periscope.state_hub.kick")
    run = mocker.patch.object(open_ops, "_run", return_value=(0, ""))
    assert open_ops._session_live("periscope") is True
    kick.assert_not_called()
    assert run.call_args.args[0][-3:] == ["has-session", "-t", "=periscope"]
