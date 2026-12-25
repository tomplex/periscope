"""Worktree creation primitive.

Caller passes a repo path + new branch name + optional base. We:
  1. Acquire per-repo lock (repo_locks.repo_lock).
  2. Resolve default branch via `git symbolic-ref refs/remotes/origin/HEAD`,
     fallback `main`/`master`.
  3. Fetch origin's `<branch>` (`+refs/heads/<branch>:refs/remotes/origin/<branch>`)
     when `branch != base` (non-fatal — on a real error, surface a warning and
     fall back to any stale local tracking ref; a missing remote ref is the
     normal new-branch case). Only fetch `origin <base>` when `<branch>` is
     neither local nor on origin (non-fatal — proceed with stale tracking ref
     on failure, surface a warning).
  4. `git worktree add -b <branch> <path> refs/remotes/origin/<base>`, or,
     when origin has the branch, `--no-track -b <branch> <path>
     refs/remotes/origin/<branch>` with `branch.<branch>.{remote,merge}` set.
     A local branch is checked out instead, fast-forwarded to origin's first
     via a local fast-forward-only `git fetch` when it is behind. Path layout
     is hardcoded sibling: `~/dev/worktrees/<repo-basename>/<branch>`
     (with `/` in branch → `-` for path safety), suffixed `-2`, `-3`, …
     when a drifted worktree already squats that name.
  5. Invalidate the worktrees cache for the repo so the next
     /api/state poll re-runs `git worktree list`.

Idempotent: step 4 is skipped and the existing path returned when `branch`
is already checked out in some worktree of the repo (git permits only one),
decided under the lock off a FRESH `git worktree list`.

Local default-branch ref is NOT touched, even when <branch> is it. Local
main-checkout HEAD is NOT touched. See the workflow-management spec §Verb 1
+ the v1 worktree-integration spec §"Pre-spawn fetch".
"""

import os
import re
import shlex
import time
from pathlib import Path

from fastapi import HTTPException

from periscope import config, store, worktrees
from periscope import tmux as tmux_mod
from periscope.gitutil import detect_default_branch
from periscope.log import log
from periscope.repo_locks import repo_lock
from periscope.tmux import _run, _tmux_mutate, tmux

WORKTREES_DIR = Path.home() / "dev" / "worktrees"


def _slug_for_path(branch: str) -> str:
    """`/` → `-` so `tc/foo` becomes `tc-foo` on disk. Strips any
    characters that aren't safe for a directory name; collapses repeats.
    """
    s = re.sub(r"[^A-Za-z0-9._/-]", "-", branch)
    s = s.replace("/", "-")
    s = re.sub(r"-+", "-", s).strip("-")
    return s or "branch"


def _resolve_layout(repo: str) -> str:
    """Return the worktree-layout string for `repo`. Order:
      1. settings.worktree_layout_overrides[repo] (sticky once set)
      2. Auto-detect from existing worktrees: if all non-main worktrees
         match the sibling pattern → 'sibling'; if all match inline →
         'inline'; mixed or zero → fall back to default.
      3. settings.worktree_layout_default (= 'sibling' if unset).

    Auto-detect runs ONCE per repo per process — once a layout is
    written to overrides, we never re-detect (Tom's design call: the
    first spawn determines the convention).

    Always-writes to `settings.worktree_layout_overrides[realpath(repo)]`
    after deciding, so subsequent spawns are O(1) settings lookups.
    """
    from periscope.store import get_settings, update_settings

    repo_real = os.path.realpath(repo)
    s = get_settings()
    overrides = s.get("worktree_layout_overrides") or {}
    if repo_real in overrides:
        return overrides[repo_real]

    default = s.get("worktree_layout_default") or "sibling"

    # Auto-detect.
    detected: set[str] = set()
    for wt_path, _branch in worktrees._cached_worktrees(repo_real):
        wt_real = os.path.realpath(wt_path)
        if wt_real == repo_real:
            continue  # skip main checkout
        if wt_real.startswith(str(WORKTREES_DIR) + "/"):
            detected.add("sibling")
        elif wt_real.startswith(os.path.join(repo_real, ".worktrees") + "/"):
            detected.add("inline")
    layout = next(iter(detected)) if len(detected) == 1 else default

    # Record + persist.
    new_overrides = {**overrides, repo_real: layout}
    update_settings({"worktree_layout_overrides": new_overrides})
    return layout


def worktree_path(repo: str, slug: str) -> str:
    """Absolute on-disk path for a worktree of `repo` identified by `slug`.

    Honors the repo's layout (see `_resolve_layout`): `inline` places
    worktrees at `<repo>/.worktrees/<slug>`, the default `sibling` layout
    at `~/dev/worktrees/<repo-basename>/<slug>`. `slug` is path-slugged.
    Shared by `spawn_worktree` and the PR-review route so a layout change
    reaches both.
    """
    safe = _slug_for_path(slug)
    if _resolve_layout(repo) == "inline":
        return str(Path(repo) / ".worktrees" / safe)
    repo_name = os.path.basename(repo.rstrip("/"))
    return str(WORKTREES_DIR / repo_name / safe)


def free_worktree_path(repo: str, slug: str) -> str:
    """First unoccupied worktree path for `slug`, suffixing `-2`, `-3`, ….

    The directory name is a fossil of the branch the worktree was FORKED for,
    never of the branch currently checked out there — one `git switch` inside a
    worktree drifts the two apart. fdy's `.worktrees/master` had been sitting on
    a feature branch for weeks, so deriving the path from the slug alone made
    `master` unopenable from BOTH open surfaces: "+ New tab → master" 409'd with
    "worktree path already exists". Nothing ever reads a path back to a branch
    (`open_ops.worktree_for_branch` asks `git worktree list`), so a de-collided
    directory name costs nothing.
    """
    base = worktree_path(repo, slug)
    if not Path(base).exists():
        return base
    for n in range(2, 51):
        cand = f"{base}-{n}"
        if not Path(cand).exists():
            return cand
    raise ValueError(f"worktree path already exists: {base}")


def worktree_add(repo: str, path: str, args: list[str]) -> tuple[int, str]:
    """`git worktree add <args>` (with `path` among them), populated in a second step so a
    git-crypt key reaches the checkout.

    git-crypt resolves its key under the WORKTREE's git dir
    (.git/worktrees/<name>/git-crypt), not the common one, and `git-crypt
    unlock` sets filter.git-crypt.required=true — so a plain add of an
    unlocked repo dies on the first encrypted file (fdy's vault/secrets/*
    failed every PR open). Linking the common key dir in before the files are
    written is what the hand-fixed fdy worktrees do. Repos without git-crypt
    skip the link and see the same result as a one-step add.
    """
    code, out = _run(["git", "-C", repo, "worktree", "add", "--no-checkout", *args], timeout=30.0)
    if code != 0:
        return code, out
    _, dirs = _run(["git", "-C", path, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])
    git_dir, common = (Path(d) for d in dirs.splitlines()[:2])
    key_dir = common / "git-crypt"
    link = git_dir / "git-crypt"
    if key_dir.is_dir() and not link.exists():
        os.symlink(os.path.relpath(key_dir, git_dir), link)
    code, out = _run(["git", "-C", path, "reset", "--hard", "--quiet"], timeout=60.0)
    if code != 0:
        _run(["git", "-C", repo, "worktree", "remove", "--force", path], timeout=30.0)
    return code, out


def _is_ancestor(repo: str, ancestor: str, ref: str) -> bool:
    """True when `ancestor` is `ref` or behind it."""
    return _run(["git", "-C", repo, "merge-base", "--is-ancestor", ancestor, ref], timeout=10.0)[0] == 0


def _ref_exists(repo: str, ref: str) -> bool:
    """True when `ref` resolves in `repo`."""
    code, _ = _run(["git", "-C", repo, "rev-parse", "--verify", "--quiet", ref], timeout=10.0)
    return code == 0


def _branch_exists(repo: str, branch: str) -> bool:
    """True when `branch` is already a local ref in `repo`."""
    return _ref_exists(repo, f"refs/heads/{branch}")


def spawn_worktree(
    repo: str,
    branch: str,
    base_branch: str | None = None,
    fetch: bool = True,
) -> dict:
    """Create a worktree of `repo` at branch `branch`, forked from
    `origin/<base_branch>` (or the detected default branch).

    When `fetch=True` (default), fetches origin's `branch` first (unless
    `branch == base`, whose local ref this module never moves): a branch
    only origin has tracks it, and a local one that is behind it moves
    forward (one ahead stays; one that diverged stays, with a warning).
    Fetches `origin/<base>` only when forking a new branch that is neither
    local nor on origin. When
    `fetch=False`, skips the network call and forks from the local
    <base_branch> ref directly, intended for new-worktree-tab callers
    where `base_branch` is the project's own (typically unpushed)
    feature branch.

    Returns:
      {
        "path": <absolute worktree path>,
        "base_branch": <resolved base branch name>,
        "branch": <new branch name as created>,
        "reused": <True when an existing worktree on `branch` was returned
                   rather than a new one created>,
        "warning": <optional message about a non-fatal fetch failure, or a
                    local branch that diverged from origin's>,
      }

    Raises:
      ValueError if `branch` is empty, `repo` doesn't exist, every
      de-collided path candidate is taken (see `free_worktree_path`),
      or `git worktree add` fails.
    """
    if not branch:
        raise ValueError("branch is required")
    repo = os.path.realpath(repo)
    if not os.path.isdir(os.path.join(repo, ".git")) and not os.path.isfile(os.path.join(repo, ".git")):
        # .git can be a dir (normal checkout) or a file (worktree itself).
        # Either way it must exist.
        raise ValueError(f"not a git repo: {repo}")

    base = base_branch or detect_default_branch(repo)

    # Branch-name safety: reject anything that would be interpreted as a
    # git flag or invalid/glob refspec (e.g. `*`, `..`, `@{`, `:`) before
    # any git fetch or filesystem operation.
    if branch.startswith("-"):
        raise ValueError(f"branch name cannot start with '-': {branch!r}")
    if branch == "HEAD" or _run(["git", "check-ref-format", f"refs/heads/{branch}"], timeout=10.0)[0] != 0:
        raise ValueError(f"invalid branch name: {branch!r}")

    warning: str | None = None

    def _warn(msg: str) -> None:
        nonlocal warning
        log.warning("worktree_spawn: %s", msg)
        warning = f"{warning}; {msg}" if warning else msg

    # Fetch runs OUTSIDE the per-repo lock (network op, idempotent vs.
    # concurrent fetches). Skipped when `fetch=False` — callers spawning
    # off a local-only ref (e.g. an unpushed project branch) don't want
    # to fetch and don't need the remote to be up to date.
    # Phase-1's repo_locks.py:33-35 documents this: "Callers should hold
    # the lock only across the git mutation itself, not surrounding work."
    remote_ref = f"refs/remotes/origin/{branch}"
    on_origin = False
    if fetch:
        need_base = True
        if branch != base:
            # Fetch origin's `branch` first (force refspec so rebased/force-pushed PR branches update): when origin
            # has it, `origin/<base>` is unused — saving a round-trip. A missing remote ref is the normal new-branch
            # case; any other failure (timeout, network error, D/F ref conflict) warns and falls back to any stale
            # local tracking ref without spending a second timeout on `<base>`. Skipped for `<base>`, whose local ref
            # this module never moves.
            refspec = f"+refs/heads/{branch}:{remote_ref}"
            branch_code, branch_out = _run(
                ["git", "-C", repo, "fetch", "origin", refspec],
                timeout=30.0,
                env_overrides={"LC_ALL": "C"},
            )
            if branch_code == 0:
                on_origin = True
                need_base = False
            elif "couldn't find remote ref" not in branch_out.lower():
                _warn(f"fetch failed: origin/{branch} may be stale ({branch_out!r})")
                on_origin = _ref_exists(repo, remote_ref)
                need_base = False
        if need_base and not _branch_exists(repo, branch):
            fetch_code, fetch_out = _run(["git", "-C", repo, "fetch", "origin", base], timeout=30.0)
            if fetch_code != 0:
                _warn(f"fetch failed: origin/{base} may be stale ({fetch_out!r})")

    with repo_lock(repo):
        # Idempotent: a branch already checked out somewhere comes back as THAT
        # worktree. git allows a branch in only one worktree, so without this
        # a second spawn either died `already checked out` (no "already
        # exists" in the message, so the launcher showed a bare 400) or — when
        # the branch was free for that instant — quietly minted the next slug,
        # which is where `.worktrees/master-2` … `-5` came from. The route's
        # pre-check cannot be the guard: it runs outside this lock, so two
        # clicks race straight past it.
        existing = worktrees.for_branch(repo, branch)
        if existing:
            result = {"path": existing, "base_branch": base, "branch": branch, "reused": True}
            if warning:
                result["warning"] = warning
            return result

        # Path resolution belongs under the lock too: two concurrent spawns
        # would otherwise both see the same slug free and race onto it.
        wt_path_str = free_worktree_path(repo, branch)
        wt_path = Path(wt_path_str)
        # Ensure parent dir exists for both layouts. mkdir(parents=True)
        # handles arbitrary depth.
        wt_path.parent.mkdir(parents=True, exist_ok=True)

        # An already-existing local branch is CHECKED OUT, not re-created:
        # `-b` fails outright on a name git already knows. Without this, any
        # branch that exists but has no worktree was unreachable from both the
        # launcher and the omnibox's BranchTarget — the "open something that
        # isn't currently open" gap.
        if _branch_exists(repo, branch):
            if on_origin:
                local = f"refs/heads/{branch}"
                if not _is_ancestor(repo, remote_ref, local):
                    if _is_ancestor(repo, local, remote_ref):
                        # Local fetch without `+` or `--update-head-ok` atomically enforces fast-forward-only and
                        # refuses branches checked out, mid-rebase, or mid-bisect in any worktree (git update-ref
                        # would silently mutate the ref underneath an active worktree).
                        ff_code, ff_out = _run(
                            ["git", "-C", repo, "fetch", "--no-write-fetch-head", ".", f"{remote_ref}:{local}"],
                            timeout=10.0,
                        )
                        if ff_code != 0:
                            _warn(f"could not fast-forward {branch} to origin/{branch} ({ff_out!r})")
                    else:
                        _warn(f"{branch} has diverged from origin/{branch}: the worktree has the local branch")
            code, out = worktree_add(repo, wt_path_str, [wt_path_str, branch])
        elif on_origin:
            # `--no-track` + explicit branch config works in `--single-branch`/`--depth` clones where `--track`
            # aborts because `remote.origin.fetch` omits `<branch>`, and `refs/remotes/origin/<branch>` avoids
            # ambiguity with any tag or local branch named `origin/<branch>`.
            code, out = worktree_add(repo, wt_path_str, ["--no-track", "-b", branch, wt_path_str, remote_ref])
            if code == 0:
                _run(["git", "-C", repo, "config", f"branch.{branch}.remote", "origin"], timeout=10.0)
                _run(["git", "-C", repo, "config", f"branch.{branch}.merge", f"refs/heads/{branch}"], timeout=10.0)
        else:
            # With fetch=True the fresh remote ref is the source of truth.
            # With fetch=False the local ref is what we want — typically
            # the project's own feature branch with the user's unpushed work.
            base_ref = f"refs/remotes/origin/{base}" if fetch else base
            code, out = worktree_add(repo, wt_path_str, ["-b", branch, wt_path_str, base_ref])
        if code != 0:
            raise ValueError(f"git worktree add failed: {out}")

    worktrees.invalidate(repo)

    result = {"path": wt_path_str, "base_branch": base, "branch": branch, "reused": False}
    if warning:
        result["warning"] = warning
    return result


def _layout_two_window(
    tmux_session: str,
    pinned_dir: str,
    agent: config.Agent = "claude",
    account: str | None = None,
    model: str | None = None,
    effort: str | None = None,
) -> tuple[str, str]:
    """Add the trellis-style 2-window pair (a 'claude' window + a 'shell'
    window) into `tmux_session`, creating the session on first use. The
    session is the single shared `config.MANAGED_SESSION` — many such pairs
    coexist in it, so every target is a stable `#{window_id}` (e.g. `@7`),
    NEVER `session:claude` (ambiguous — it resolves to the first match and
    would send-keys/stamp/select the WRONG window). Ends with the new claude
    window active. The user is NOT attached — periscope is a dashboard, not a
    terminal client.

    The 100ms sleep before send-keys lets the shell finish loading its rc
    file before `claude` lands (see CLAUDE.md "Key invariants" note 5).
    Without it, `claude` can land mid-rc and either get echoed as text or
    fail silently.

    `account` picks the Claude subscription: its CLAUDE_CONFIG_DIR is set on
    BOTH windows (see the env note below), so the shell sibling is bound too —
    running `claude` by hand there is the obvious next thing a user does in a
    fresh worktree, and an unbound shell would silently land on the default
    account.

    `model` is the already-resolved ANTHROPIC_MODEL value for Claude, or the
    model id for agy or Codex (or None), and `effort` the agent's effort level:
    callers run `usage.choose_launch` or read the agent pins first — this
    layout primitive applies no pin of its own.

    Returns `(claude_pid, shell_pid)` — both windows stamped (by window id).
    Phase 4's PR-review endpoint uses claude_pid to write
    state.windows[pid].linked_pr synchronously; other callers can ignore the
    return.

    Raises HTTPException(500) on any tmux failure — this layout primitive
    is deliberately coupled to FastAPI so its callers (the project-CRUD
    route handlers) can let the exception propagate as an HTTP error.
    """
    from periscope.panes import note_action, note_focus
    from periscope.pids import stamp_new_window

    # Create the shared session lazily (first pane), or add a claude window to
    # the existing one. Either way capture the new window's stable id from
    # `-P -F "#{window_id}"` so subsequent targets can't drift onto a
    # same-named sibling window.
    agent_name = agent
    config_dir = store.account_config_dir(account)
    # Only the agent window carries the model (the shell below gets the account
    # alone): a hand-typed `claude` in the shell would otherwise run on the
    # override with nothing on the card saying so. Effort rides the agent's own
    # command line (build_agent_command below), so the shell never sees it.
    model_env = config.model_env(model) if agent == "claude" else ""
    if not _tmux_mutate("has-session", "-t", f"={tmux_session}")[0]:
        ok, claude_win = _tmux_mutate(
            "new-session",
            "-d",
            "-s",
            tmux_session,
            "-c",
            pinned_dir,
            *tmux_mod.env_args(config_dir, None, model_env),
            "-n",
            agent_name,
            "-P",
            "-F",
            "#{window_id}",
        )
        if not ok:
            raise HTTPException(500, f"tmux new-session failed: {claude_win}")
        # `new-session -e` sets the SESSION env, so without this every later
        # window in the one shared session inherits this account — silently
        # billing account-A panes to account B. This window already forked
        # with the value; `new-window -e` has no such spillover.
        if config_dir or model_env:
            tmux_mod.scrub_session_env(tmux_session)
    else:
        ok, claude_win = _tmux_mutate(
            "new-window",
            "-t",
            f"={tmux_session}:",
            "-c",
            pinned_dir,
            *tmux_mod.env_args(config_dir, None, model_env),
            "-n",
            agent_name,
            "-P",
            "-F",
            "#{window_id}",
        )
        if not ok:
            raise HTTPException(500, f"tmux new-window (claude) failed: {claude_win}")

    # Send `claude` into the captured claude window, with the periscope
    # channels flag so the spawned Claude connects to periscope's MCP socket.
    from periscope.config import build_agent_command
    from periscope.prompt_spawn import dismiss_dev_channels_consent_bg

    exec_cmd = shlex.join(build_agent_command(agent, cwd=pinned_dir, effort=effort, model=model))
    time.sleep(0.1)
    _tmux_mutate("send-keys", "-t", claude_win, exec_cmd, "Enter")
    if agent == "claude" and "--dangerously-load-development-channels" in exec_cmd:
        dismiss_dev_channels_consent_bg(claude_win)

    # Second window: shell.
    ok, shell_win = _tmux_mutate(
        "new-window",
        "-t",
        f"={tmux_session}:",
        "-c",
        pinned_dir,
        *tmux_mod.env_args(config_dir),
        "-n",
        "shell",
        "-P",
        "-F",
        "#{window_id}",
    )
    if not ok:
        # Session + claude window already exist; don't roll back.
        log.warning("new-project: failed to create shell window: %s", shell_win)
        shell_win = ""

    # Stamp the shell window too — server-side rail placement needs the
    # complete pane list synchronously (it would otherwise only learn the
    # shell pid on the next /api/state poll's resolve_pids). `set-option -w`
    # accepts a `@id` target, so the captured window id works directly.
    shell_pid = stamp_new_window(shell_win, opened_dir=pinned_dir) if shell_win else ""

    # Park focus on the claude window.
    _tmux_mutate("select-window", "-t", claude_win)

    # Stamp focus + action so the new project sorts to the top on the next
    # poll. Match the pattern in routes/sessions.py for `+ session`. The
    # recency map is keyed by session:index (window_view.py), NOT window id —
    # so these two stamps must resolve the claude window's index, even though
    # everything else targets the unambiguous window id. The index is stable
    # between creation and the next poll (no kills in between), so it matches
    # what update_focus_from_windows / window_view compute.
    claude_idx = tmux("display-message", "-t", claude_win, "-p", "#{window_index}").strip()
    claude_si = f"{tmux_session}:{claude_idx}"
    note_focus(claude_si)
    note_action(claude_si)
    claude_pid = stamp_new_window(claude_win, opened_dir=pinned_dir)
    return claude_pid, shell_pid
