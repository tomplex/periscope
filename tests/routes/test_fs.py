"""Route tests for /api/fs/read and /api/fs/open. Exercises the
HTTP surface; the safe-path logic itself is tested in tests/test_fs.py."""

import os

from fastapi.testclient import TestClient

from periscope.app import app


def test_fs_read_happy(tmp_path, monkeypatch):
    (tmp_path / "f.py").write_text("print('ok')\n")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": "f.py"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["content"] == "print('ok')\n"
    assert body["language"] == "python"
    assert body["path"].endswith("/f.py")


def test_fs_read_reports_the_docs_checkout(tmp_path, monkeypatch):
    # A cite in a doc is repo-relative to the DOC's checkout, which the
    # preview can't know from the pane's cwd (another repo, or a subdir).
    import shutil
    import subprocess

    subprocess.run(["git", "-C", str(tmp_path), "init", "-q"], check=True)
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "spec.md").write_text("see periscope/reviews.py:12\n")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path / "docs") + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": "spec.md"})
    assert r.status_code == 200, r.text
    assert r.json()["repo"] == os.path.realpath(tmp_path)
    # Outside any checkout (a plan under ~/.claude/plans) there is no repo to
    # anchor on: None, never the doc's own directory.
    (tmp_path / "plans").mkdir()
    (tmp_path / "plans" / "p.md").write_text("see periscope/reviews.py:12\n")
    shutil.rmtree(tmp_path / ".git")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path / "plans") + "\n")
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": "p.md"})
    assert r.status_code == 200 and r.json()["repo"] is None


def test_fs_read_image_returns_image_lang_without_bytes(tmp_path, monkeypatch):
    # Images resolve (safe-root gated) but skip the UTF-8 read that would
    # 415 on binary — the client streams them via /api/fs/render instead.
    (tmp_path / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\nnot-utf8\xff")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": "logo.png"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["language"] == "image"
    assert body["content"] is None
    assert body["path"].endswith("/logo.png")


def test_fs_read_blank_path(tmp_path, monkeypatch):
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": ""})
    assert r.status_code == 400


def test_fs_read_missing(tmp_path, monkeypatch):
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 1, "path": "nope.txt"})
    assert r.status_code == 404


def test_fs_read_unknown_pane_empty_tmux(monkeypatch):
    # Production path: tmux returns "" when target doesn't exist; the
    # route must surface 404 (not 500).
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: "")
    client = TestClient(app)
    r = client.get("/api/fs/read", params={"session": "s", "index": 99, "path": "x"})
    assert r.status_code == 404


def test_fs_open_reveal_invokes_subprocess(tmp_path, monkeypatch):
    (tmp_path / "f.py").write_text("x\n")
    called = []
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    monkeypatch.setattr("periscope.fs.subprocess.run", lambda c, **kw: called.append(c))
    client = TestClient(app)
    r = client.post("/api/fs/open", params={"session": "s", "index": 1, "path": "f.py", "action": "reveal"})
    assert r.status_code == 200
    assert called and called[0][:2] == ["open", "-R"]


def test_fs_open_unknown_action(tmp_path, monkeypatch):
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.post("/api/fs/open", params={"session": "s", "index": 1, "path": "x", "action": "edit"})
    assert r.status_code == 400


# ---- /api/fs/render ----

import base64


def _pane_token(target: str) -> str:
    return base64.urlsafe_b64encode(target.encode()).decode().rstrip("=")


def test_fs_render_html(tmp_path, monkeypatch):
    f = tmp_path / "page.html"
    f.write_text("<h1>hi</h1>", encoding="utf-8")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    token = _pane_token("s:1")
    r = client.get(f"/api/fs/render/{token}{f}")
    assert r.status_code == 200, r.text
    assert r.text == "<h1>hi</h1>"
    # mimetypes guesses text/html — accept either form.
    assert r.headers["content-type"].startswith("text/html")


def test_fs_render_sibling_asset(tmp_path, monkeypatch):
    # Simulates the browser following a relative <img src="logo.png">
    # from /api/fs/render/<tok>/abs/path/page.html → /.../abs/path/logo.png.
    (tmp_path / "page.html").write_text("<img src='logo.png'>", encoding="utf-8")
    (tmp_path / "logo.png").write_bytes(b"\x89PNGfake")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    token = _pane_token("s:1")
    r = client.get(f"/api/fs/render/{token}{tmp_path}/logo.png")
    assert r.status_code == 200
    assert r.content == b"\x89PNGfake"
    assert r.headers["content-type"] == "image/png"


def test_fs_render_safe_roots_enforced(tmp_path, monkeypatch):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "leak.html").write_text("nope")
    cwd = tmp_path / "cwd"
    cwd.mkdir()
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(cwd) + "\n")
    # Pin the safe roots to just cwd. The real policy also allows /tmp + ~, and
    # tmp_path lives under /tmp — pointing HOME away (below) isn't enough; the
    # /tmp root would still admit the escape. This isolates the enforcement path.
    from pathlib import Path

    monkeypatch.setattr("periscope.fs._safe_roots", lambda c: [Path(c).resolve()])
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    client = TestClient(app)
    token = _pane_token("s:1")
    r = client.get(f"/api/fs/render/{token}{outside}/leak.html")
    assert r.status_code == 403


def test_fs_render_invalid_token():
    client = TestClient(app)
    r = client.get("/api/fs/render/not-base64-at-all!/tmp/x.html")
    # urlsafe_b64decode accepts a lot of input — empty-after-decode or
    # missing-colon are the failure modes we surface.
    assert r.status_code == 400


def test_fs_render_token_without_colon():
    # base64url("nocolon") = "bm9jb2xvbg" — decodes to "nocolon" with no ":".
    bad = base64.urlsafe_b64encode(b"nocolon").decode().rstrip("=")
    client = TestClient(app)
    r = client.get(f"/api/fs/render/{bad}/tmp/x.html")
    assert r.status_code == 400


def test_fs_render_oversize(tmp_path, monkeypatch):
    # Patch the cap down so the test doesn't have to write 50MB.
    monkeypatch.setattr("periscope.routes.fs._RENDER_MAX_BYTES", 100)
    (tmp_path / "big.html").write_bytes(b"x" * 200)
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    token = _pane_token("s:1")
    r = client.get(f"/api/fs/render/{token}{tmp_path}/big.html")
    assert r.status_code == 413


# --- /api/fs/stat: the auto-refresh freshness probe ------------------------


def test_fs_stat_returns_mtime_and_size(tmp_path, monkeypatch):
    f = tmp_path / "doc.html"
    f.write_text("<h1>v1</h1>")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/stat", params={"session": "s", "index": 1, "path": "doc.html"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["size"] == len("<h1>v1</h1>")
    assert body["path"].endswith("/doc.html")
    assert isinstance(body["mtime"], float)


def test_fs_stat_mtime_moves_on_rewrite(tmp_path, monkeypatch):
    """The whole point: a rewrite must be observable. Sub-second precision
    matters — a generator rewriting twice in one second would be invisible if
    mtime were truncated to int seconds."""
    f = tmp_path / "doc.html"
    f.write_text("<h1>v1</h1>")
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    p = {"session": "s", "index": 1, "path": "doc.html"}
    first = client.get("/api/fs/stat", params=p).json()
    os.utime(f, (first["mtime"] + 5, first["mtime"] + 5))
    second = client.get("/api/fs/stat", params=p).json()
    assert second["mtime"] > first["mtime"]


def test_fs_stat_missing_is_404(tmp_path, monkeypatch):
    """A file deleted mid-rewrite must 404 so the client keeps last-good
    content rather than blanking the tab."""
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/stat", params={"session": "s", "index": 1, "path": "gone.html"})
    assert r.status_code == 404


def test_fs_stat_enforces_safe_roots(tmp_path, monkeypatch):
    """Polled endpoints get the same gating as read — otherwise stat becomes a
    path-existence oracle outside the pane's roots."""
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")
    client = TestClient(app)
    r = client.get("/api/fs/stat", params={"session": "s", "index": 1, "path": "../../../etc/passwd"})
    assert r.status_code in (400, 403, 404)


# --- POST /api/fs/write ----------------------------------------------------


def _pane_cwd(monkeypatch, tmp_path):
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: str(tmp_path) + "\n")


def test_fs_read_returns_mtime(tmp_path, monkeypatch):
    # The editor's save precondition rides on this field.
    f = tmp_path / "f.py"
    f.write_text("x = 1\n")
    _pane_cwd(monkeypatch, tmp_path)
    r = TestClient(app).get("/api/fs/read", params={"session": "s", "index": 1, "path": "f.py"})
    assert r.status_code == 200, r.text
    assert r.json()["mtime"] == f.stat().st_mtime


def test_fs_write_roundtrip(tmp_path, monkeypatch):
    f = tmp_path / "f.py"
    f.write_text("x = 1\n")
    _pane_cwd(monkeypatch, tmp_path)
    r = TestClient(app).post(
        "/api/fs/write",
        json={
            "session": "s",
            "index": 1,
            "path": "f.py",
            "content": "x = 2\n",
            "base_mtime": f.stat().st_mtime,
        },
    )
    assert r.status_code == 200, r.text
    assert f.read_text() == "x = 2\n"
    assert r.json()["mtime"] == f.stat().st_mtime
    assert r.json()["path"].endswith("/f.py")


def test_fs_write_409_on_stale_base_mtime(tmp_path, monkeypatch):
    f = tmp_path / "f.py"
    f.write_text("claude's edit\n")
    _pane_cwd(monkeypatch, tmp_path)
    r = TestClient(app).post(
        "/api/fs/write",
        json={
            "session": "s",
            "index": 1,
            "path": "f.py",
            "content": "mine\n",
            "base_mtime": f.stat().st_mtime - 10,
        },
    )
    assert r.status_code == 409
    assert f.read_text() == "claude's edit\n"


def test_fs_write_null_base_mtime_overwrites(tmp_path, monkeypatch):
    f = tmp_path / "f.py"
    f.write_text("theirs\n")
    _pane_cwd(monkeypatch, tmp_path)
    r = TestClient(app).post(
        "/api/fs/write",
        json={
            "session": "s",
            "index": 1,
            "path": "f.py",
            "content": "mine\n",
            "base_mtime": None,
        },
    )
    assert r.status_code == 200, r.text
    assert f.read_text() == "mine\n"


def test_fs_write_missing_base_mtime_is_422(tmp_path, monkeypatch):
    # base_mtime is required, not optional-with-default: a client that
    # forgets to send it must not silently get the clobbering path.
    f = tmp_path / "f.py"
    f.write_text("theirs\n")
    _pane_cwd(monkeypatch, tmp_path)
    r = TestClient(app).post(
        "/api/fs/write",
        json={
            "session": "s",
            "index": 1,
            "path": "f.py",
            "content": "mine\n",
        },
    )
    assert r.status_code == 422
    assert f.read_text() == "theirs\n"


def test_fs_write_unknown_pane(monkeypatch):
    monkeypatch.setattr("periscope.fs.tmux", lambda *a: "\n")
    r = TestClient(app).post(
        "/api/fs/write",
        json={
            "session": "s",
            "index": 9,
            "path": "f.py",
            "content": "x\n",
            "base_mtime": None,
        },
    )
    assert r.status_code == 404


def test_fs_dirs_completes_a_typed_prefix(tmp_path, monkeypatch):
    for d in ("peri", "periscope", ".peri-hidden", "other"):
        (tmp_path / d).mkdir()
    (tmp_path / "peri-file").write_text("")
    monkeypatch.setenv("HOME", str(tmp_path))
    client = TestClient(app)

    def dirs(prefix):
        r = client.get("/api/fs/dirs", params={"prefix": prefix})
        assert r.status_code == 200, r.text
        return r.json()["dirs"]

    # Directories only, sorted, in the typed form (~ kept); dot-dirs only on request.
    assert dirs("~/per") == ["~/peri", "~/periscope"]
    assert dirs("~/.per") == ["~/.peri-hidden"]
    assert dirs(f"{tmp_path}/o") == [f"{tmp_path}/other"]
    assert dirs("~") == ["~"]
    assert dirs("~/missing/x") == []
