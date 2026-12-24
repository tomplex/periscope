"""Git-backed diffs for the pane's Changes tab.

Two scopes, both computed against the pane's worktree as it is *right now*
(committed + uncommitted, so the tab shows reality, not just what's staged):

- `branch`  — everything this branch has done: `git diff <merge-base(default,HEAD)>`
- `session` — everything since the current Claude session started:
              `git diff <session baseline>` (see periscope.activity.session_bases)

Why git and not the transcript: `git diff` catches edits made by Bash, by the
user in another editor, and by any tool Claude used — the JSONL only ever knew
about Edit/Write tool calls. It also gives real before/after, which a transcript
`old_string`/`new_string` pair cannot.

Line matching is git's job — unified-diff output IS the matched result, so there
is no LCS/Myers implementation here. This module shells out, parses hunks, and
returns a structure the client renders directly.
"""

import hashlib
import os
import re
from collections.abc import Collection

from periscope.gitutil import detect_default_branch
from periscope.tmux import _run

# Rendering caps. Explicit truncation with a count beats a silently clipped
# scroll box — the client shows "showing N of M" and the user knows.
MAX_FILES = 300
MAX_LINES_PER_FILE = 2000

_HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")

# Mirrors static/src/diff/noise.js: generated artifacts by PATH pattern only —
# folding by size would hide the large genuine refactor you most need to read.
_GENERATED_DIRS = ("dist/", "build/", "vendor/", ".next/", "target/debug/", "target/release/")
_GENERATED_FILES = frozenset(
    {
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "uv.lock",
        "poetry.lock",
        "Cargo.lock",
        "Gemfile.lock",
        "composer.lock",
        "go.sum",
    }
)
_GENERATED_SUFFIXES = (".min.js", ".min.css", ".map", ".snap")


def is_generated(path: str) -> bool:
    """A generated artifact (bundle, lockfile, minified/source-map) rather than work someone wrote."""
    leaf = path.rsplit("/", 1)[-1]
    if leaf in _GENERATED_FILES or leaf.endswith(_GENERATED_SUFFIXES):
        return True
    # Match on a path SEGMENT so "redistribute/x.js" isn't mistaken for "dist/".
    segs = f"{path}/"
    return any(f"/{d}" in segs or segs.startswith(d) for d in _GENERATED_DIRS)


def repo_root(cwd: str) -> str | None:
    """git toplevel for `cwd`, or None when it isn't a git worktree."""
    if not cwd or not os.path.isdir(cwd):
        return None
    code, out = _run(["git", "-C", cwd, "rev-parse", "--show-toplevel"])
    return out if code == 0 and out else None


def snapshot_base(repo: str) -> str | None:
    """A commit capturing the worktree as it is now, for use as a session
    baseline. `git stash create` writes a dangling commit WITHOUT touching the
    worktree or the stash ref (verified: `git status` is unchanged after).
    Returns HEAD when the tree is clean — stash create prints nothing then.

    Known gap: stash create does not capture *untracked* files, so a file that
    existed-but-untracked before the session reads as session-created. Tracking
    those would mean `git add -A` (mutates the index) — not worth it.
    """
    code, out = _run(["git", "-C", repo, "stash", "create"], timeout=10.0)
    if code == 0 and out:
        return out
    code, head = _run(["git", "-C", repo, "rev-parse", "HEAD"])
    return head if code == 0 and head else None


def branch_base(repo: str) -> str | None:
    """Fork point of this branch from the repo's default branch."""
    default = detect_default_branch(repo)
    for ref in (f"origin/{default}", default):
        code, out = _run(["git", "-C", repo, "merge-base", ref, "HEAD"])
        if code == 0 and out:
            return out
    return None


def _name_status(repo: str, base: str) -> list[tuple[str, str, str | None]] | None:
    """Changed files vs `base` as `(status_code, path, old_path)` via `-M --name-status -z`.

    `old_path` is set only for renames/copies (`R...`/`C...`); `path` is always
    the destination (b-side) path. Returns None when git fails.
    """
    code, out = _run(
        ["git", "-C", repo, "diff", "-M", "--name-status", "-z", base],
        timeout=20.0,
    )
    if code != 0:
        return None
    if not out:
        return []
    tokens = out.split("\x00")
    entries: list[tuple[str, str, str | None]] = []
    i = 0
    while i < len(tokens):
        st = tokens[i]
        i += 1
        if not st:
            continue
        if st[0] in ("R", "C"):
            if i + 1 >= len(tokens):
                break
            entries.append((st, tokens[i + 1], tokens[i]))
            i += 2
        else:
            if i >= len(tokens):
                break
            entries.append((st, tokens[i], None))
            i += 1
    return entries


def _numstat(repo: str, base: str, pathspecs: list[str] | None = None) -> dict[str, tuple[int, int]]:
    """path -> (additions, deletions). Binary files report '-' and land as 0."""
    cmd = ["git", "-C", repo, "diff", "-M", "--numstat", "-z", base]
    if pathspecs:
        cmd.extend(["--", *pathspecs])
    code, out = _run(cmd, timeout=20.0)
    if code != 0 or not out:
        return {}
    stats: dict[str, tuple[int, int]] = {}
    tokens = out.split("\x00")
    i = 0
    while i < len(tokens):
        entry = tokens[i]
        i += 1
        if not entry:
            continue
        parts = entry.split("\t", 2)
        if len(parts) != 3:
            continue
        adds, dels, path = parts
        if path == "":
            # Rename/copy in `-M --numstat -z`: `<adds>\t<dels>\t\0<old>\0<new>\0`.
            if i + 1 >= len(tokens):
                break
            path = tokens[i + 1]
            i += 2
        stats[path] = (
            int(adds) if adds.isdigit() else 0,
            int(dels) if dels.isdigit() else 0,
        )
    return stats


def _diff_header_path(raw: str) -> str:
    """Extract the b-side path from a `diff --git a/... b/...` header."""
    rest = raw[len("diff --git ") :]
    # When both sides match (everything except renames), split by length so
    # a path containing " b/" (e.g. "sub b/x.py") isn't split mid-name.
    if len(rest) >= 5 and len(rest) % 2 == 1:
        mid = len(rest) // 2
        if rest.startswith("a/") and rest[mid : mid + 3] == " b/" and rest[2:mid] == rest[mid + 3 :]:
            return rest[mid + 3 :]
    return raw.split(" b/", 1)[-1] if " b/" in raw else ""


def parse_unified(text: str) -> list[dict]:
    """Parse `git diff` unified output into per-file hunk structures.

    Each line carries its own kind so the client never has to re-derive it from
    a leading character (which is ambiguous for a context line that itself
    starts with '+').
    """
    files: list[dict] = []
    cur: dict | None = None
    hunk: dict | None = None
    for raw in text.split("\n"):
        if raw.startswith("diff --git "):
            # "diff --git a/x b/x" — take the b-side, which is correct for
            # non-renames; `rename to ` below sets the exact path for renames.
            cur = {
                "path": _diff_header_path(raw),
                "status": "modified",
                "hunks": [],
                "truncated": False,
            }
            files.append(cur)
            hunk = None
        elif cur is None:
            continue
        elif raw.startswith("new file mode"):
            cur["status"] = "added"
        elif raw.startswith("deleted file mode"):
            cur["status"] = "deleted"
        elif raw.startswith("rename to "):
            cur["status"] = "renamed"
            cur["path"] = raw[len("rename to ") :]
        elif raw.startswith("Binary files"):
            cur["status"] = "binary"
        elif raw.startswith("@@"):
            m = _HUNK_RE.match(raw)
            if not m:
                continue
            hunk = {
                "header": (m.group(5) or "").strip(),  # enclosing symbol, if git found one
                "old_start": int(m.group(1)),
                "new_start": int(m.group(3)),
                "lines": [],
            }
            cur["hunks"].append(hunk)
        elif hunk is not None and raw[:1] in ("+", "-", " "):
            if sum(len(h["lines"]) for h in cur["hunks"]) >= MAX_LINES_PER_FILE:
                cur["truncated"] = True
                continue
            kind = {"+": "add", "-": "del", " ": "ctx"}[raw[0]]
            hunk["lines"].append({"kind": kind, "text": raw[1:]})
    return files


def file_sig(f: dict) -> str:
    """Short content signature for one file's diff.

    The client marks files "viewed" against this. When the file changes again
    the signature moves, the mark drops, and the file re-surfaces — without it,
    a live-updating diff would keep hiding work you never actually looked at.
    Derived from the rendered hunk bodies (not the raw diff text) so cosmetic
    changes to git's headers — @@ line offsets shifting because an *earlier*
    hunk grew — don't spuriously un-view a file whose own content is untouched.
    """
    h = hashlib.sha1(f.get("status", "").encode())
    for hunk in f.get("hunks", []):
        for line in hunk["lines"]:
            h.update(line["kind"].encode())
            h.update(line["text"].encode("utf-8", "replace"))
            h.update(b"\n")
    return h.hexdigest()[:12]


_STATUS_NAMES = {"A": "added", "D": "deleted", "R": "renamed"}


def _run_diff(repo: str, base: str, context: int, pathspecs: list[str] | None = None) -> list[dict] | None:
    """Run `git diff`, parse hunks, and attach numstat counts + file_sig.

    Explicitly disables external diff drivers and pins `a/` / `b/` prefixes so
    user git configs (`diff.mnemonicPrefix`, `diff.noprefix`, `diff.external`)
    cannot break path parsing. Returns None when git fails.
    """
    context = max(0, min(int(context), 100))
    cmd = [
        "git",
        "-C",
        repo,
        "-c",
        "core.quotePath=false",
        "diff",
        "-M",
        f"-U{context}",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        base,
    ]
    if pathspecs:
        cmd.extend(["--", *pathspecs])
    code, text = _run(cmd, timeout=30.0)
    if code != 0:
        return None
    files = parse_unified(text)
    stats = _numstat(repo, base, pathspecs)
    for f in files:
        adds, dels = stats.get(f["path"], (0, 0))
        f["additions"], f["deletions"] = adds, dels
        f["sig"] = file_sig(f)
    return files


def diff_for(repo: str, base: str, context: int = 3) -> dict:
    """Structured diff of the worktree against `base`.

    `context` is git's -U. Widening it is how the client "expands context":
    at the default 3 git already merges hunks less than 6 lines apart, so
    there is little intra-hunk context to collapse — the useful direction is
    asking for more, not folding away what little there is.
    """
    files = _run_diff(repo, base, context)
    if files is None:
        return {"base": base, "files": [], "truncated": 0, "error": "git diff failed"}
    dropped = max(0, len(files) - MAX_FILES)
    return {"base": base, "files": files[:MAX_FILES], "truncated": dropped}


def diff_for_paths(
    repo: str,
    base: str,
    paths: Collection[str],
    *,
    context: int = 3,
    skip_generated: bool = False,
) -> dict:
    """Structured diff restricted to `paths`, with no `MAX_FILES` cutoff.

    Used by walkthroughs so branches past `MAX_FILES` never silently drop
    cited files behind the alphabetical cutoff (THI-446). Discovers changed
    files via `-M --name-status -z` first so rename sources are included in
    the `:(literal)` pathspecs — keeping `-M` rename detection intact instead
    of turning a renamed file into a full addition. With `skip_generated=True`,
    matched generated files return as hunk-less stubs without asking git to
    format megabytes of lockfile/bundle.
    """
    wanted = set(paths)
    if not wanted:
        return {"base": base, "files": [], "truncated": 0}
    changed = _name_status(repo, base)
    if changed is None:
        return {"base": base, "files": [], "truncated": 0, "error": "git diff failed"}
    specs: list[str] = []
    seen_specs: set[str] = set()
    generated_stubs: list[dict] = []
    for st, path, old_path in changed:
        if path not in wanted:
            continue
        if skip_generated and is_generated(path):
            stub = {
                "path": path,
                "status": _STATUS_NAMES.get(st[:1], "modified"),
                "hunks": [],
                "truncated": False,
                "additions": 0,
                "deletions": 0,
                "generated": True,
            }
            stub["sig"] = file_sig(stub)
            generated_stubs.append(stub)
            continue
        for p in (old_path, path):
            if p and p not in seen_specs:
                seen_specs.add(p)
                # :(literal) stops git treating [id], *, ? as pathspec globs.
                specs.append(f":(literal){p}")
    if not specs:
        return {"base": base, "files": generated_stubs, "truncated": 0}
    files = _run_diff(repo, base, context, specs)
    if files is None:
        return {"base": base, "files": [], "truncated": 0, "error": "git diff failed"}
    # Including a rename source can also pull in a file/dir created at old_path.
    files = [f for f in files if f["path"] in wanted]
    if generated_stubs:
        files.extend(generated_stubs)
        files.sort(key=lambda f: f["path"])
    return {"base": base, "files": files, "truncated": 0}
