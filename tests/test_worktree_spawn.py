"""Tests for periscope.worktree_spawn."""

import pytest

from tests.conftest import needs_tmux


@pytest.fixture
def tmp_worktrees(tmp_path, monkeypatch):
    """Redirect the sibling-layout worktree root into tmp.

    WORKTREES_DIR defaults to ~/dev/worktrees — the USER'S real directory. A
    spawn test without this fixture creates worktrees there for real, and then
    fails on the next run because `wt_path.exists()` short-circuits. (Two such
    strays from May 2026 are still sitting in that directory.)
    """
    from periscope import worktree_spawn

    root = tmp_path / "worktrees"
    monkeypatch.setattr(worktree_spawn, "WORKTREES_DIR", root)
    return root


def _patch_layout(monkeypatch, *, has_session: bool = True) -> list[tuple]:
    """Capture the tmux argv `_layout_two_window` issues, stubbing every real
    tmux / thread side effect.

    `_tmux_mutate` is patched in BOTH modules: worktree_spawn bound the name at
    import time, while `tmux.scrub_session_env` calls its own module-level
    binding — patching one alone lets the scrub reach the real tmux server.
    """
    from periscope import pids, worktree_spawn
    from periscope import tmux as tmux_mod

    calls: list[tuple] = []

    def fake_mutate(*args):
        calls.append(args)
        return True, "@9"

    minted = iter(["aaaa1111", "bbbb2222"])
    monkeypatch.setattr(tmux_mod, "_run", lambda cmd, **k: (0 if has_session else 1, ""))
    monkeypatch.setattr(worktree_spawn, "_tmux_mutate", fake_mutate)
    monkeypatch.setattr(tmux_mod, "_tmux_mutate", fake_mutate)
    monkeypatch.setattr(worktree_spawn, "tmux", lambda *a, **k: "9")
    monkeypatch.setattr(pids, "mint_pid", lambda: next(minted))
    monkeypatch.setattr(tmux_mod, "dismiss_dev_channels_consent_bg", lambda *a: None)
    return calls


def _created(calls: list[tuple]) -> list[tuple]:
    return [c for c in calls if c and c[0] in ("new-window", "new-session")]


def test_layout_two_window_passes_account_env(monkeypatch):
    """The unified-open surface (⌘K omnibox, /api/open, PR review) lands here —
    without the env every pane it creates is silently on the default account."""
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch)

    _layout_two_window("sess", "/tmp", account="b")

    created = _created(calls)
    assert created, "no window created"
    # Both the claude window and its sibling shell window carry the binding, so
    # a hand-run `claude` in the shell stays on the same account.
    for call in created:
        flat = list(call)
        assert "-e" in flat, flat
        assert any(a.startswith("CLAUDE_CONFIG_DIR=") and a.endswith("/.claude-b") for a in flat), flat


def test_layout_two_window_effort_rides_the_agent_command(monkeypatch):
    # A flag on the agent's own command line: the sibling shell inherits
    # nothing, and the pane's /effort keeps working (the env var would lock it).
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch)

    _layout_two_window("sess", "/tmp", effort="max")

    sent = [c for c in calls if c and c[0] == "send-keys"]
    assert [c for c in sent if any(str(a).endswith("--effort max") for a in c)], sent
    assert not any("CLAUDE_CODE_EFFORT_LEVEL" in str(a) for c in _created(calls) for a in c)


def test_layout_two_window_gives_agy_its_model_on_the_command_line(monkeypatch):
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch)

    _layout_two_window("sess", "/tmp", agent="antigravity", model="gemini-4-neon", effort="high")

    sent = [c for c in calls if c and c[0] == "send-keys"]
    assert [c for c in sent if any(str(a).endswith("agy --model gemini-4-neon --effort high") for a in c)], sent
    assert not any("ANTHROPIC_MODEL" in str(a) for c in _created(calls) for a in c)


def test_layout_two_window_default_account_sends_no_env(monkeypatch):
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch)

    _layout_two_window("sess", "/tmp")

    created = _created(calls)
    assert created
    assert all("-e" not in list(c) for c in created)


def test_layout_two_window_scrubs_new_session_env(monkeypatch):
    """`new-session -e` sets the SESSION env — every later window in the one
    shared session would otherwise inherit this account."""
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch, has_session=False)

    _layout_two_window("sess", "/tmp", account="b")

    assert _created(calls) and _created(calls)[0][0] == "new-session"
    assert any(c[0] == "set-environment" and "-u" in c and "CLAUDE_CONFIG_DIR" in c for c in calls), (
        f"session env never scrubbed: {calls}"
    )


@pytest.mark.parametrize("has_session", [True, False], ids=["new-window", "new-session"])
def test_layout_two_window_chains_stamps_on_both_windows(monkeypatch, has_session):
    """Both the agent window and the sibling shell window must stamp
    `@periscope_id` and `@periscope_opened` in the same tmux command that opens
    each window — never a follow-up `set-option`."""
    from periscope import pids
    from periscope.worktree_spawn import _layout_two_window

    calls = _patch_layout(monkeypatch, has_session=has_session)
    tmux_calls: list[tuple] = []
    monkeypatch.setattr("periscope.worktree_spawn.tmux", lambda *a, **k: (tmux_calls.append(a), "9")[1])
    monkeypatch.setattr(pids.time, "time", lambda: 1700000000.0)

    claude_pid, shell_pid = _layout_two_window("sess", "/tmp/my repo")

    assert (claude_pid, shell_pid) == ("aaaa1111", "bbbb2222")
    created = _created(calls)
    assert len(created) == 2
    assert created[0][0] == ("new-window" if has_session else "new-session")
    assert created[1][0] == "new-window"
    # Shell window drops dead `-P -F #{window_id}` flags (its window id is unused).
    assert "-P" not in created[1] and "-F" not in created[1]
    assert list(created[0])[-14:] == [
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_id",
        "aaaa1111",
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_opened",
        "1700000000 /tmp/my repo",
    ]
    assert list(created[1])[-14:] == [
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_id",
        "bbbb2222",
        ";",
        "set-option",
        "-w",
        "-t",
        "=sess:",
        "@periscope_opened",
        "1700000000 /tmp/my repo",
    ]
    assert not any(c and c[0] == "set-option" for c in calls)
    assert not any(c and c[0] == "set-option" for c in tmux_calls)


def test_layout_two_window_returns_empty_shell_pid_when_shell_window_fails(monkeypatch, caplog):
    """When the agent window succeeds and the sibling shell `new-window` fails,
    `_layout_two_window` keeps the agent window and returns `(agent_pid, "")`."""
    from periscope import pids, worktree_spawn
    from periscope import tmux as tmux_mod

    minted = iter(["aaaa1111", "bbbb2222"])
    monkeypatch.setattr(pids, "mint_pid", lambda: next(minted))
    monkeypatch.setattr(tmux_mod, "_run", lambda *a, **k: (0, ""))
    monkeypatch.setattr(worktree_spawn, "tmux", lambda *a, **k: "9")
    monkeypatch.setattr(tmux_mod, "dismiss_dev_channels_consent_bg", lambda *a: None)

    def fake_mutate(*args):
        if args[0] == "new-window" and "-n" in args and args[args.index("-n") + 1] == "shell":
            return False, "no space"
        return True, "@9"

    monkeypatch.setattr(worktree_spawn, "_tmux_mutate", fake_mutate)
    monkeypatch.setattr(tmux_mod, "_tmux_mutate", fake_mutate)

    with caplog.at_level("WARNING", logger="periscope"):
        claude_pid, shell_pid = worktree_spawn._layout_two_window("sess", "/tmp")

    assert (claude_pid, shell_pid) == ("aaaa1111", "")
    assert "no space" in caplog.text


@needs_tmux
@pytest.mark.parametrize("session_exists", [True, False], ids=["new-window", "new-session"])
def test_layout_two_window_stamps_both_windows(tmp_git_repo, tmux_test_server, session_exists):
    from periscope import config
    from periscope.tmux import _tmux_mutate, tmux
    from periscope.worktree_spawn import _layout_two_window

    session = config.MANAGED_SESSION
    # Pre-existing windows in both this session (when it exists) and another
    # must keep their own `@periscope_id` when `_layout_two_window` adds the new pair.
    if session_exists:
        assert _tmux_mutate(
            "new-session",
            "-d",
            "-s",
            session,
            "-n",
            "existing",
            ";",
            "set-option",
            "-w",
            "-t",
            f"={session}:",
            "@periscope_id",
            "keep0000",
        )[0]
    assert _tmux_mutate(
        "new-session",
        "-d",
        "-s",
        "other",
        "-n",
        "other",
        ";",
        "set-option",
        "-w",
        "-t",
        "=other:",
        "@periscope_id",
        "other000",
    )[0]

    claude_pid, shell_pid = _layout_two_window(session, str(tmp_git_repo))
    assert claude_pid and shell_pid and claude_pid != shell_pid
    # Under one shared session there can be many windows named "claude"/"shell",
    # so look up the stamped ids by window id, not by session:name (ambiguous).
    stamped = {}
    for row in tmux("list-windows", "-a", "-F", "#{session_name}:#{window_id} #{@periscope_id}").split("\n"):
        if not row.strip():
            continue
        wid, _, pid = row.partition(" ")
        stamped[wid] = pid.strip()
    pids = [p for p in stamped.values() if p]
    assert claude_pid in pids and shell_pid in pids
    assert "other000" in pids
    if session_exists:
        assert "keep0000" in pids
    # Both also record where they were opened: their live cwd reads wrong while
    # their shells run the rc, and open_ops' create-or-focus needs the answer.
    opened = tmux("list-windows", "-t", session, "-F", "#{@periscope_opened}").split("\n")
    assert sum(o.partition(" ")[2] == str(tmp_git_repo) for o in opened) == 2


@needs_tmux
def test_layout_two_window_stamps_recency_by_session_index(tmp_git_repo, tmux_test_server):
    """The new claude window's recency must land on the session:index key the
    rail sort reads (window_view.py) — not the window id. A window-id-keyed
    note_action would silently lose the action bump (focused_at self-heals on
    the next poll; acted_at never re-derives)."""
    from periscope import config, panes
    from periscope.tmux import tmux
    from periscope.worktree_spawn import _layout_two_window

    session = config.MANAGED_SESSION
    claude_pid, _ = _layout_two_window(session, str(tmp_git_repo))
    # Find the freshly-stamped claude window's index via its @periscope_id.
    idx = ""
    for row in tmux("list-windows", "-t", session, "-F", "#{window_index} #{@periscope_id}").split("\n"):
        wi, _, pid = row.partition(" ")
        if pid.strip() == claude_pid:
            idx = wi.strip()
            break
    assert idx, "claude window not found by periscope id"
    stamps = panes.recency_stamps_for(f"{session}:{idx}")
    assert stamps["acted_at"] > 0 and stamps["focused_at"] > 0


def test_spawn_worktree_checks_out_an_existing_branch(tmp_git_repo, tmp_worktrees):
    """A branch that already exists but has no worktree must be CHECKED OUT.

    `git worktree add -b <name>` fails outright on a known branch name, which
    left every existing-but-not-open branch unreachable from the launcher and
    from the omnibox's BranchTarget.
    """
    import subprocess

    from periscope.worktree_spawn import spawn_worktree

    repo = str(tmp_git_repo)
    subprocess.run(["git", "-C", repo, "branch", "already-here"], check=True)

    res = spawn_worktree(repo, "already-here", fetch=False)

    assert res["branch"] == "already-here"
    head = subprocess.run(
        ["git", "-C", res["path"], "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert head == "already-here"


def test_spawn_worktree_still_creates_a_brand_new_branch(tmp_git_repo, tmp_worktrees):
    import subprocess

    from periscope.worktree_spawn import spawn_worktree

    repo = str(tmp_git_repo)

    res = spawn_worktree(repo, "brand-new", fetch=False)

    head = subprocess.run(
        ["git", "-C", res["path"], "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert head == "brand-new"


def arm_fake_git_crypt(repo) -> None:
    """Make `repo` behave like an unlocked git-crypt repo: a required smudge
    filter that passes only when the key sits under the git dir of the
    checkout being written — where git-crypt looks, and where a fresh
    worktree has nothing."""
    import subprocess

    git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t"]
    keys = repo / ".git" / "git-crypt" / "keys"
    keys.mkdir(parents=True)
    (keys / "default").write_text("k")
    smudge = 'test -f "$(git rev-parse --git-dir)/git-crypt/keys/default" && cat'
    subprocess.run([*git, "config", "filter.fake.smudge", smudge], check=True)
    subprocess.run([*git, "config", "filter.fake.clean", "cat"], check=True)
    subprocess.run([*git, "config", "filter.fake.required", "true"], check=True)
    (repo / ".gitattributes").write_text("secret filter=fake\n")
    (repo / "secret").write_text("hunter2\n")
    subprocess.run([*git, "add", "."], check=True)
    subprocess.run([*git, "commit", "-qm", "secret"], check=True)


def test_spawn_worktree_carries_the_git_crypt_key_into_the_worktree(tmp_git_repo, tmp_worktrees):
    """A one-step `git worktree add` of an unlocked git-crypt repo dies on the
    first encrypted file: the filter looks for its key under the worktree's
    own git dir. fdy's vault/secrets/* failed every PR open this way."""
    from pathlib import Path

    from periscope.worktree_spawn import spawn_worktree

    arm_fake_git_crypt(tmp_git_repo)

    res = spawn_worktree(str(tmp_git_repo), "unlocked", fetch=False)

    assert (Path(res["path"]) / "secret").read_text() == "hunter2\n"


def test_spawn_worktree_de_collides_a_drifted_slug(tmp_git_repo, tmp_worktrees):
    """A worktree dir keeps the slug of the branch it was FORKED for; the
    branch INSIDE it drifts the moment anyone runs `git switch` there. Opening
    the original branch then found its slug path occupied and hard-failed —
    fdy's `.worktrees/master` had been sitting on a feature branch for weeks,
    which made "+ New tab → master" 409 with "worktree path already exists".
    """
    import subprocess

    from periscope.worktree_spawn import spawn_worktree

    repo = str(tmp_git_repo)

    first = spawn_worktree(repo, "wip", fetch=False)
    # Drift: the dir is still called `wip`, the branch in it is not.
    subprocess.run(["git", "-C", first["path"], "switch", "-q", "-c", "drifted"], check=True)

    res = spawn_worktree(repo, "wip", fetch=False)

    assert res["path"] != first["path"]
    head = subprocess.run(
        ["git", "-C", res["path"], "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert head == "wip"


def test_spawn_worktree_reuses_the_worktree_already_on_the_branch(tmp_git_repo, tmp_worktrees):
    """A branch already checked out somewhere must come back as THAT worktree,
    never as a second directory for the same branch.

    git refuses the second checkout — `fatal: 'master' is already checked out
    at …` — and that message carries no "already exists", so it surfaced in the
    launcher as a bare 400. Worse, when the branch happened to be free at that
    instant `free_worktree_path` quietly minted the next slug instead, which is
    where `.worktrees/master-2` … `-5` came from. The route's pre-check reads a
    60s cache and cannot be the guard; the authoritative one belongs here,
    under the repo lock that already serializes the mutation.
    """
    from periscope.worktree_spawn import spawn_worktree

    repo = str(tmp_git_repo)

    first = spawn_worktree(repo, "feat", fetch=False)
    again = spawn_worktree(repo, "feat", fetch=False)

    assert again["path"] == first["path"]
    assert again["reused"] is True
    # No second directory was minted for the same branch.
    assert sorted(p.name for p in (tmp_worktrees / "repo").iterdir()) == ["feat"]


@pytest.fixture
def cloned(tmp_path, tmp_worktrees, monkeypatch):
    """A clone of a bare origin that has `main` and `feat`; the clone has only `main` as a local branch. `push()` adds
    a commit to origin's `feat`, `git(*args)` runs in the clone, `head(ref)` is a ref's commit there."""
    import os
    import subprocess
    from types import SimpleNamespace

    for var in ("GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"):
        monkeypatch.setenv(var, "t")
    for var in ("GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"):
        monkeypatch.setenv(var, "t@t")

    def run(*args):
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout.strip()

    origin, author, repo = (str(tmp_path / n) for n in ("origin.git", "author", "repo"))
    run("init", "-q", "--bare", "-b", "main", origin)
    run("init", "-q", "-b", "main", author)
    run("-C", author, "commit", "-q", "--allow-empty", "-m", "one")
    run("-C", author, "push", "-q", origin, "main", "main:feat")
    run("clone", "-q", origin, repo)

    def push():
        run("-C", author, "commit", "-q", "--allow-empty", "-m", "theirs")
        run("-C", author, "push", "-q", origin, "HEAD:feat")
        return run("-C", author, "rev-parse", "HEAD")

    def git(*args):
        return run("-C", repo, *args)

    return SimpleNamespace(
        repo=os.path.realpath(repo),
        origin=origin,
        author=author,
        run=run,
        push=push,
        git=git,
        head=lambda ref: git("rev-parse", ref),
    )


def test_spawn_worktree_tracks_a_branch_only_origin_has(cloned):
    """A teammate's PR branch used to fork from origin/main: Claude started without the PR's commits."""
    from periscope.worktree_spawn import spawn_worktree

    theirs = cloned.push()
    res = spawn_worktree(cloned.repo, "feat")

    assert "warning" not in res
    assert cloned.head("feat") == theirs
    assert cloned.git("rev-parse", "--abbrev-ref", "feat@{upstream}") == "origin/feat"


def test_spawn_worktree_fast_forwards_a_local_branch_that_is_behind(cloned):
    from periscope.worktree_spawn import spawn_worktree

    cloned.git("branch", "feat", "origin/feat")
    theirs = cloned.push()
    res = spawn_worktree(cloned.repo, "feat")

    assert "warning" not in res
    assert cloned.git("-C", res["path"], "rev-parse", "HEAD") == theirs


@pytest.mark.parametrize("theirs", [False, True])
def test_spawn_worktree_keeps_a_local_branch_with_its_own_commits(cloned, theirs, caplog):
    """Ahead of origin: unpushed work, no warning. Diverged: the same, with a warning."""
    from periscope.worktree_spawn import spawn_worktree

    cloned.git("branch", "feat", "origin/feat")
    cloned.git("update-ref", "refs/heads/feat", cloned.git("commit-tree", "-p", "feat", "-m", "mine", "feat^{tree}"))
    mine = cloned.head("feat")
    if theirs:
        cloned.push()
    with caplog.at_level("WARNING", logger="periscope"):
        res = spawn_worktree(cloned.repo, "feat")

    expected = "feat has diverged from origin/feat: the worktree has the local branch" if theirs else None
    assert cloned.head("feat") == mine
    assert res.get("warning") == expected
    if expected:
        assert any(expected in rec.getMessage() for rec in caplog.records)


def test_spawn_worktree_forks_a_branch_origin_does_not_have_from_the_default_branch(cloned):
    from periscope.worktree_spawn import spawn_worktree

    res = spawn_worktree(cloned.repo, "brand-new")

    assert "warning" not in res
    assert cloned.head("brand-new") == cloned.head("origin/main")


def test_spawn_worktree_without_fetch_ignores_origins_branch(cloned):
    """Workspace tabs fork from a local base with no network: origin's branch of the same name stays out."""
    from periscope.worktree_spawn import spawn_worktree

    theirs = cloned.push()
    # Populate the cached remote-tracking ref too so the test distinguishes local `main` from cached `origin/feat`.
    cloned.git("fetch", "-q", "origin", "feat")
    spawn_worktree(cloned.repo, "feat", base_branch="main", fetch=False)

    assert cloned.head("feat") == cloned.head("main")
    assert cloned.head("feat") != theirs


def test_spawn_worktree_never_moves_the_local_default_branch(cloned):
    from periscope.worktree_spawn import spawn_worktree

    cloned.git("switch", "-q", "--detach")
    old = cloned.head("main")
    cloned.git("push", "-q", "origin", f"{cloned.git('commit-tree', '-p', 'main', '-m', 'new', 'main^{tree}')}:main")
    spawn_worktree(cloned.repo, "main")

    assert cloned.head("main") == old


def test_spawn_worktree_tracks_a_force_pushed_remote_branch(cloned):
    """The leading `+` in the fetch refspec lets rebased/force-pushed PR branches update `origin/<branch>`."""
    from periscope.worktree_spawn import spawn_worktree

    cloned.push()
    cloned.git("fetch", "-q", "origin", "feat")
    cloned.run("-C", cloned.author, "commit", "-q", "--amend", "--allow-empty", "-m", "rebased")
    cloned.run("-C", cloned.author, "push", "-q", "--force", cloned.origin, "HEAD:feat")
    rebased = cloned.run("-C", cloned.author, "rev-parse", "HEAD")

    res = spawn_worktree(cloned.repo, "feat")

    assert "warning" not in res
    assert cloned.head("feat") == rebased
    assert cloned.git("rev-parse", "--abbrev-ref", "feat@{upstream}") == "origin/feat"


def test_spawn_worktree_reused_worktree_does_not_fast_forward_under_fetch(cloned):
    """A branch already checked out in a worktree is returned untouched even when origin moved ahead."""
    from periscope.worktree_spawn import spawn_worktree

    first = spawn_worktree(cloned.repo, "feat")
    before = cloned.head("feat")
    cloned.push()

    again = spawn_worktree(cloned.repo, "feat")

    assert again["reused"] is True
    assert again["path"] == first["path"]
    assert cloned.head("feat") == before


def test_spawn_worktree_does_not_mutate_a_mid_rebase_worktree_branch(cloned):
    """A worktree paused mid-rebase has a detached HEAD so `for_branch` misses it; fast-forward must not mutate it."""
    from pathlib import Path

    from periscope.worktree_spawn import spawn_worktree

    # Set up a conflicting commit on `main` and a worktree on `feat` paused mid-rebase.
    cloned.git("branch", "feat", "origin/feat")
    wt = spawn_worktree(cloned.repo, "feat", fetch=False)["path"]
    (Path(wt) / "f.txt").write_text("feat\n")
    cloned.run("-C", wt, "add", "f.txt")
    cloned.run("-C", wt, "commit", "-qm", "feat file")
    (Path(cloned.repo) / "f.txt").write_text("main\n")
    cloned.git("add", "f.txt")
    cloned.git("commit", "-qm", "main file")
    before = cloned.head("feat")
    # Push a descendant of `feat` to origin so `local` is an ancestor of `origin/feat`.
    cloned.run("-C", wt, "push", "-q", "origin", "feat:feat")
    next_c = cloned.git("commit-tree", "-p", before, "-m", "after", f"{before}^{{tree}}")
    cloned.git("push", "-q", "origin", f"{next_c}:refs/heads/feat")
    # Start a conflicting rebase in `wt` so it is paused with detached HEAD.
    import subprocess

    r = subprocess.run(["git", "-C", wt, "rebase", "main"], capture_output=True, text=True)
    assert r.returncode != 0

    with pytest.raises(ValueError, match="git worktree add failed"):
        spawn_worktree(cloned.repo, "feat")
    assert cloned.head("feat") == before


def test_spawn_worktree_offline_fetch_uses_one_fetch_warns_and_falls_back_to_stale_ref(cloned, tmp_path, monkeypatch):
    """An unreachable origin runs only one fetch, surfaces a warning, and uses stale `origin/<branch>` if present."""
    from periscope import worktree_spawn

    stale = cloned.push()
    cloned.git("fetch", "-q", "origin", "feat")
    cloned.git("remote", "set-url", "origin", str(tmp_path / "missing.git"))

    fetches: list[list[str]] = []
    real_run = worktree_spawn._run

    def spy_run(cmd, *args, **kwargs):
        if len(cmd) >= 4 and cmd[0] == "git" and cmd[3] == "fetch":
            fetches.append(cmd)
        return real_run(cmd, *args, **kwargs)

    monkeypatch.setattr(worktree_spawn, "_run", spy_run)

    res = worktree_spawn.spawn_worktree(cloned.repo, "feat")

    assert len(fetches) == 1
    assert res["warning"].startswith("fetch failed: origin/feat may be stale")
    assert cloned.head("feat") == stale


def test_spawn_worktree_df_ref_conflict_warns_instead_of_silent_fork(cloned):
    """A stale `origin/feat` blocking `origin/feat/v2` must surface a warning rather than silently forking from main."""
    from periscope.worktree_spawn import spawn_worktree

    # `origin` deletes `feat` and creates `feat/v2`, while `repo` keeps its unpruned stale `refs/remotes/origin/feat`.
    cloned.run("-C", cloned.author, "push", "-q", cloned.origin, "--delete", "feat")
    cloned.run("-C", cloned.author, "commit", "-q", "--allow-empty", "-m", "v2")
    cloned.run("-C", cloned.author, "push", "-q", cloned.origin, "HEAD:refs/heads/feat/v2")
    res = spawn_worktree(cloned.repo, "feat/v2")

    assert res["warning"].startswith("fetch failed: origin/feat/v2 may be stale")


def test_spawn_worktree_tracks_remote_branch_in_single_branch_clone_and_with_ambiguous_tag(
    cloned, tmp_path, tmp_worktrees
):
    """`--no-track` + explicit config works in `--single-branch` clones and with a tag named `origin/<branch>`."""
    from periscope.worktree_spawn import spawn_worktree

    theirs = cloned.push()
    # 1. Single-branch clone (`remote.origin.fetch` only maps `main`).
    sb = str(tmp_path / "single-branch")
    cloned.run("clone", "-q", "--single-branch", "-b", "main", cloned.origin, sb)
    res_sb = spawn_worktree(sb, "feat")
    assert "warning" not in res_sb
    assert cloned.run("-C", sb, "rev-parse", "feat") == theirs
    assert cloned.run("-C", sb, "config", "--get", "branch.feat.remote") == "origin"
    assert cloned.run("-C", sb, "config", "--get", "branch.feat.merge") == "refs/heads/feat"

    # 2. Normal clone with an ambiguous tag literally named `origin/feat`.
    cloned.git("update-ref", "refs/tags/origin/feat", "main")
    res = spawn_worktree(cloned.repo, "feat")
    assert "warning" not in res
    assert cloned.head("feat") == theirs
    assert cloned.git("rev-parse", "--symbolic-full-name", "feat@{upstream}") == "refs/remotes/origin/feat"


def test_spawn_worktree_rejects_invalid_and_wildcard_branch_names(cloned, monkeypatch):
    """Glob/invalid branch names must fail before any fetch so `*` cannot force-fetch all remote refs."""
    from periscope import worktree_spawn

    fetches: list[list[str]] = []
    real_run = worktree_spawn._run

    def spy_run(cmd, *args, **kwargs):
        if len(cmd) >= 4 and cmd[0] == "git" and cmd[3] == "fetch":
            fetches.append(cmd)
        return real_run(cmd, *args, **kwargs)

    monkeypatch.setattr(worktree_spawn, "_run", spy_run)

    for bad in ("*", "feat/*", "a..b", "HEAD"):
        with pytest.raises(ValueError, match="invalid branch name"):
            worktree_spawn.spawn_worktree(cloned.repo, bad)
    assert fetches == []
