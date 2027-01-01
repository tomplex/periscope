"""Git-backed diff core (periscope.gitdiff).

Uses real git in tmp_path — git is always available and mocking `git diff`
output would only test the mock. The invariant these exist to protect is the
session baseline: a snapshot taken while the tree is dirty must NOT attribute
that pre-existing work to the session (the /clear case).
"""

import subprocess

import pytest

from periscope import gitdiff


def _git(repo, *args) -> str:
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    return r.stdout.strip()


@pytest.fixture
def repo(tmp_path):
    _git(tmp_path, "init", "-q", "-b", "main")
    _git(tmp_path, "config", "user.email", "t@t")
    _git(tmp_path, "config", "user.name", "t")
    (tmp_path / "a.py").write_text("one\ntwo\nthree\n")
    _git(tmp_path, "add", "-A")
    _git(tmp_path, "commit", "-qm", "base")
    return tmp_path


@pytest.mark.parametrize(
    ("path", "generated"),
    [
        ("static/dist/app.js", True),
        ("dist/x.js", True),
        ("package-lock.json", True),
        ("a/uv.lock", True),
        ("src/app.min.js", True),
        ("src/app.js.map", True),
        ("redistribute/x.js", False),  # a segment match, not a substring one
        ("periscope/reviews.py", False),
        ("static/src/review/Walkthrough.jsx", False),
    ],
)
def test_is_generated_by_path_pattern(path, generated):
    assert gitdiff.is_generated(path) is generated


# --- session baseline -------------------------------------------------


def test_snapshot_excludes_preexisting_dirty_work(repo):
    """THE invariant. /clear mints a new session id mid-work; a plain-HEAD
    baseline would blame all the user's in-flight edits on the new session."""
    (repo / "a.py").write_text("one\nUSER-EDIT\nthree\n")

    base = gitdiff.snapshot_base(str(repo))
    assert gitdiff.diff_for(str(repo), base)["files"] == []

    # Work done *after* the baseline is attributed; the pre-existing edit isn't.
    (repo / "a.py").write_text("one\nUSER-EDIT\nSESSION-EDIT\n")
    files = gitdiff.diff_for(str(repo), base)["files"]
    assert len(files) == 1
    kinds = {(line["kind"], line["text"]) for line in files[0]["hunks"][0]["lines"]}
    assert ("ctx", "USER-EDIT") in kinds  # pre-existing → context
    assert ("add", "SESSION-EDIT") in kinds  # in-session → addition


def test_snapshot_is_non_destructive(repo):
    """stash create must not touch the worktree or the stash ref."""
    (repo / "a.py").write_text("dirty\n")
    before = _git(repo, "status", "--porcelain")
    gitdiff.snapshot_base(str(repo))
    assert _git(repo, "status", "--porcelain") == before
    assert _git(repo, "stash", "list") == ""


def test_snapshot_falls_back_to_head_when_clean(repo):
    """`git stash create` prints nothing on a clean tree."""
    assert gitdiff.snapshot_base(str(repo)) == _git(repo, "rev-parse", "HEAD")


# --- branch scope -----------------------------------------------------


def test_branch_base_is_fork_point_and_diff_spans_commits(repo):
    fork = _git(repo, "rev-parse", "HEAD")
    _git(repo, "checkout", "-qb", "feature")
    (repo / "a.py").write_text("one\nTWO\nthree\n")
    _git(repo, "commit", "-qam", "committed on branch")
    (repo / "b.py").write_text("new\n")  # uncommitted + untracked-then-added
    _git(repo, "add", "b.py")

    assert gitdiff.branch_base(str(repo)) == fork
    out = gitdiff.diff_for(str(repo), fork)
    by_path = {f["path"]: f for f in out["files"]}
    # Spans BOTH the commit and the uncommitted work — the tab shows reality.
    assert by_path["a.py"]["status"] == "modified"
    assert by_path["b.py"]["status"] == "added"


def test_repo_root_none_outside_git(tmp_path):
    assert gitdiff.repo_root(str(tmp_path / "nope")) is None
    plain = tmp_path / "plain"
    plain.mkdir()
    assert gitdiff.repo_root(str(plain)) is None


# --- unified-diff parsing --------------------------------------------


def test_parse_unified_line_kinds_and_status():
    text = (
        "diff --git a/x.py b/x.py\n"
        "new file mode 100644\n"
        "--- /dev/null\n"
        "+++ b/x.py\n"
        "@@ -0,0 +1,2 @@ def enclosing():\n"
        "+added\n"
        " context\n"
        "-removed\n"
    )
    files = gitdiff.parse_unified(text)
    assert len(files) == 1
    f = files[0]
    assert f["path"] == "x.py"
    assert f["status"] == "added"
    assert f["hunks"][0]["header"] == "def enclosing():"
    assert f["hunks"][0]["new_start"] == 1
    assert [line["kind"] for line in f["hunks"][0]["lines"]] == ["add", "ctx", "del"]


def test_parse_unified_context_line_starting_with_plus():
    """A context line whose text begins with '+' must not read as an addition —
    the kind comes from the diff column, not from the text."""
    text = "diff --git a/x.md b/x.md\n@@ -1,2 +1,2 @@\n +not an addition\n+real addition\n"
    lines = gitdiff.parse_unified(text)[0]["hunks"][0]["lines"]
    assert lines[0] == {"kind": "ctx", "text": "+not an addition"}
    assert lines[1] == {"kind": "add", "text": "real addition"}


def test_parse_unified_marks_binary_and_deleted():
    text = (
        "diff --git a/img.png b/img.png\n"
        "Binary files a/img.png and b/img.png differ\n"
        "diff --git a/gone.py b/gone.py\n"
        "deleted file mode 100644\n"
    )
    files = gitdiff.parse_unified(text)
    assert [f["status"] for f in files] == ["binary", "deleted"]


# --- viewed-mark signature -------------------------------------------


def test_file_sig_ignores_hunk_offset_shifts():
    """A file's signature must not move just because an EARLIER file/hunk grew
    and pushed its @@ offsets down — otherwise every unrelated edit elsewhere
    would un-view files whose own content never changed."""
    a = gitdiff.parse_unified("diff --git a/x.py b/x.py\n@@ -10,3 +10,3 @@ def f():\n-old\n+new\n")[0]
    b = gitdiff.parse_unified("diff --git a/x.py b/x.py\n@@ -99,3 +120,3 @@ def f():\n-old\n+new\n")[0]
    assert gitdiff.file_sig(a) == gitdiff.file_sig(b)


def test_file_sig_moves_when_content_changes():
    a = gitdiff.parse_unified("diff --git a/x.py b/x.py\n@@ -1,2 +1,2 @@\n-old\n+new\n")[0]
    b = gitdiff.parse_unified("diff --git a/x.py b/x.py\n@@ -1,2 +1,2 @@\n-old\n+newer\n")[0]
    assert gitdiff.file_sig(a) != gitdiff.file_sig(b)


def test_file_sig_moves_when_status_changes():
    base = "diff --git a/x.py b/x.py\n@@ -1,1 +1,1 @@\n+one\n"
    modified = gitdiff.parse_unified(base)[0]
    added = gitdiff.parse_unified("diff --git a/x.py b/x.py\nnew file mode 100644\n@@ -1,1 +1,1 @@\n+one\n")[0]
    assert gitdiff.file_sig(modified) != gitdiff.file_sig(added)


def test_parse_unified_truncates_huge_files(monkeypatch):
    monkeypatch.setattr(gitdiff, "MAX_LINES_PER_FILE", 3)
    body = "".join(f"+line{i}\n" for i in range(50))
    files = gitdiff.parse_unified("diff --git a/big.py b/big.py\n@@ -0,0 +1,50 @@\n" + body)
    assert files[0]["truncated"] is True
    assert len(files[0]["hunks"][0]["lines"]) == 3


def test_parse_unified_handles_b_slash_in_path_and_hunk_lookalikes():
    """Single source of truth for cur['path']: _diff_header_path handles non-renames
    (even with ' b/' or spaces and no +++ header), `rename to` handles renames, and
    diff-header-like lines inside hunk bodies never clobber path or status."""
    text = (
        "diff --git a/sub b/img.bin b/sub b/img.bin\n"
        "Binary files a/sub b/img.bin and b/sub b/img.bin differ\n"
        "diff --git a/old b/a.py b/new b/b.py\n"
        "similarity index 100%\n"
        "rename from old b/a.py\n"
        "rename to new b/b.py\n"
        "diff --git a/dir with spaces/gone.py b/dir with spaces/gone.py\n"
        "deleted file mode 100644\n"
        "diff --git a/sub b/x.py b/sub b/x.py\n"
        "@@ -1,2 +1,4 @@\n"
        " keep\n"
        "+++ b/not-the-path.py\n"
        "--- a/not-the-path.py\n"
        "+new file mode 100644\n"
    )
    files = gitdiff.parse_unified(text)
    assert [(f["path"], f["status"]) for f in files] == [
        ("sub b/img.bin", "binary"),
        ("new b/b.py", "renamed"),
        ("dir with spaces/gone.py", "deleted"),
        ("sub b/x.py", "modified"),
    ]
    assert [line["text"] for line in files[3]["hunks"][0]["lines"]] == [
        "keep",
        "++ b/not-the-path.py",
        "-- a/not-the-path.py",
        "new file mode 100644",
    ]


# --- path-scoped diffs (walkthroughs, THI-446) -----------------------


def test_diff_for_paths_bypasses_max_files_and_keeps_default_cap(repo, monkeypatch):
    fork = _git(repo, "rev-parse", "HEAD")
    _git(repo, "checkout", "-qb", "big")
    for i in range(1, 6):
        (repo / f"f{i}.py").write_text(f"val = {i}\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "five files")
    monkeypatch.setattr(gitdiff, "MAX_FILES", 2)

    # Default (Changes tab) keeps the MAX_FILES cap.
    full = gitdiff.diff_for(str(repo), fork)
    assert [f["path"] for f in full["files"]] == ["f1.py", "f2.py"]
    assert full["truncated"] == 3

    # Scoped (walkthrough) returns cited files well past the alphabetical cutoff.
    scoped = gitdiff.diff_for_paths(str(repo), fork, ["f3.py", "f4.py", "f5.py", "missing.py"])
    assert [f["path"] for f in scoped["files"]] == ["f3.py", "f4.py", "f5.py"]
    assert scoped["truncated"] == 0
    assert all(f["hunks"] for f in scoped["files"])


def test_diff_for_paths_preserves_rename_detection_and_filters_old_path(repo):
    (repo / "old.py").write_text("line1\nline2\nline3\nline4\nline5\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add old")
    fork = _git(repo, "rev-parse", "HEAD")
    _git(repo, "checkout", "-qb", "ren")
    (repo / "old.py").unlink()
    (repo / "new.py").write_text("line1\nline2\nline3\nline4\nline5_edit\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "rename and edit")

    out = gitdiff.diff_for_paths(str(repo), fork, ["new.py"])
    assert len(out["files"]) == 1
    f = out["files"][0]
    assert f["path"] == "new.py"
    assert f["status"] == "renamed"
    assert (f["additions"], f["deletions"]) == (1, 1)
    kinds = [line["kind"] for line in f["hunks"][0]["lines"]]
    assert "ctx" in kinds and "del" in kinds and "add" in kinds

    # Replacing `old.py` with a directory `old.py/child.py`: `git diff -M` still
    # detects `R old.py -> new.py`, and passing `:(literal)old.py` pulls
    # `old.py/child.py` into raw git output before the wanted filter drops it.
    (repo / "old.py").mkdir()
    (repo / "old.py" / "child.py").write_text("unwanted child\n")
    _git(repo, "add", "old.py/child.py")
    out2 = gitdiff.diff_for_paths(str(repo), fork, ["new.py"])
    assert [(entry["path"], entry["status"]) for entry in out2["files"]] == [("new.py", "renamed")]


def test_diff_for_paths_handles_glob_chars_spaces_unicode_and_deleted(repo):
    (repo / "gone.py").write_text("bye\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add gone")
    fork = _git(repo, "rev-parse", "HEAD")
    _git(repo, "checkout", "-qb", "special")
    (repo / "gone.py").unlink()
    (repo / "app" / "[id]").mkdir(parents=True)
    (repo / "app" / "[id]" / "page.tsx").write_text("export default 1\n")
    (repo / "sub b").mkdir()
    (repo / "sub b" / "x.py").write_text("hi\n")
    (repo / "café.py").write_text("x = 1\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "special paths")

    wanted = ["app/[id]/page.tsx", "sub b/x.py", "café.py", "gone.py"]
    out = gitdiff.diff_for_paths(str(repo), fork, wanted)
    by_path = {f["path"]: f for f in out["files"]}
    assert set(by_path) == set(wanted)
    assert all(f["hunks"] for f in by_path.values())
    assert (by_path["café.py"]["additions"], by_path["café.py"]["deletions"]) == (1, 0)
    assert (by_path["app/[id]/page.tsx"]["additions"], by_path["app/[id]/page.tsx"]["deletions"]) == (1, 0)
    assert (by_path["sub b/x.py"]["additions"], by_path["sub b/x.py"]["deletions"]) == (1, 0)
    assert by_path["gone.py"]["status"] == "deleted"
    assert (by_path["gone.py"]["additions"], by_path["gone.py"]["deletions"]) == (0, 1)


def test_diff_for_paths_empty_unmatched_and_invalid_base(repo):
    fork = _git(repo, "rev-parse", "HEAD")
    (repo / "a.py").write_text("changed\n")

    assert gitdiff.diff_for_paths(str(repo), fork, []) == {"base": fork, "files": [], "truncated": 0}
    assert gitdiff.diff_for_paths(str(repo), fork, ["not_in_diff.py"]) == {"base": fork, "files": [], "truncated": 0}
    assert gitdiff.diff_for_paths(str(repo), "0000000000000000000000000000000000000000", ["a.py"]) == {
        "base": "0000000000000000000000000000000000000000",
        "files": [],
        "truncated": 0,
        "error": "git diff failed",
    }


def test_diff_for_paths_skip_generated_returns_stubs_and_skips_git_diff(repo, mocker):
    (repo / "yarn.lock").write_text("v1\n")
    (repo / "poetry.lock").write_text("old1\nold2\nold3\n")
    (repo / "dist").mkdir()
    (repo / "dist" / "old.js").write_text("a\nb\nc\nd\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "base generated")
    fork = _git(repo, "rev-parse", "HEAD")

    (repo / "package-lock.json").write_text('{"lockfileVersion": 3}\n')
    (repo / "yarn.lock").write_text("v2\n")
    (repo / "poetry.lock").unlink()
    (repo / "dist" / "old.js").rename(repo / "dist" / "new.js")
    (repo / "real.py").write_text("x = 1\n")
    _git(repo, "add", "-A")

    # Generated-only request: must run only --name-status, never unified diff or --numstat.
    spy = mocker.spy(gitdiff, "_run")
    gen_only = gitdiff.diff_for_paths(
        str(repo),
        fork,
        ["package-lock.json", "yarn.lock", "poetry.lock", "dist/new.js", "static/dist/unchanged.js"],
        skip_generated=True,
    )
    assert spy.call_count == 1
    assert "--name-status" in spy.call_args.args[0]
    by_path = {f["path"]: f for f in gen_only["files"]}
    assert {p: (f["status"], f["hunks"], f["generated"]) for p, f in by_path.items()} == {
        "package-lock.json": ("added", [], True),
        "yarn.lock": ("modified", [], True),
        "poetry.lock": ("deleted", [], True),
        "dist/new.js": ("renamed", [], True),
    }

    # Mixed request returns hunks for real files and stubs for generated ones.
    mixed = gitdiff.diff_for_paths(str(repo), fork, ["package-lock.json", "real.py"], skip_generated=True)
    m_by_path = {f["path"]: f for f in mixed["files"]}
    assert m_by_path["package-lock.json"]["hunks"] == [] and m_by_path["package-lock.json"]["generated"] is True
    assert m_by_path["real.py"]["hunks"] and "generated" not in m_by_path["real.py"]


def test_diff_ignores_user_prefix_and_external_diff_config(repo):
    """User configs with diff.mnemonicPrefix, diff.noprefix, or diff.external
    must not break path parsing in either diff_for or diff_for_paths."""
    (repo / "del.py").write_text("bye\n")
    (repo / "old.py").write_text("line1\nline2\nline3\nline4\nline5\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "seed")
    fork = _git(repo, "rev-parse", "HEAD")

    _git(repo, "config", "diff.mnemonicPrefix", "true")
    _git(repo, "config", "diff.noprefix", "true")
    _git(repo, "config", "diff.external", "echo")

    (repo / "a.py").write_text("one\nTWO\nthree\n")
    (repo / "added.py").write_text("fresh\n")
    (repo / "del.py").unlink()
    (repo / "old.py").unlink()
    (repo / "new.py").write_text("line1\nline2\nline3\nline4\nline5_edit\n")
    _git(repo, "add", "-A")

    expected = {"a.py": "modified", "added.py": "added", "del.py": "deleted", "new.py": "renamed"}
    full = gitdiff.diff_for(str(repo), fork)
    assert {f["path"]: f["status"] for f in full["files"]} == expected
    scoped = gitdiff.diff_for_paths(str(repo), fork, list(expected))
    assert {f["path"]: f["status"] for f in scoped["files"]} == expected
    assert all(f["hunks"] for f in scoped["files"])
