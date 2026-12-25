import shutil
from unittest.mock import MagicMock, patch

from history.cli import main


def _fake_anthropic():
    client = MagicMock()
    blk = MagicMock()
    blk.type = "tool_use"
    blk.name = "save_session_summary"
    blk.input = {"summary": "x", "tags": ["a", "b", "c"]}
    m = MagicMock()
    m.content = [blk]
    client.messages.create.return_value = m
    return client


def test_cli_help_no_verb(capsys):
    rc = main([])
    out = capsys.readouterr().out
    assert rc == 2
    assert "verbs:" in out


def test_cli_unknown_verb(capsys):
    rc = main(["whoami"])
    out = capsys.readouterr().out
    assert rc != 0
    assert "unknown verb" in out.lower()


def test_cli_backfill(tmp_path, fixture_dir, capsys):
    proj_dir = tmp_path / "projects"
    cwd_dir = proj_dir / "-Users-tom-dev-foo"
    cwd_dir.mkdir(parents=True)
    shutil.copy(fixture_dir / "short_session.jsonl", cwd_dir / "s1.jsonl")
    # Back-date so live-skip doesn't fire
    import os

    os.utime(cwd_dir / "s1.jsonl", (1700000000, 1700000000))
    db_path = tmp_path / "h.db"
    with patch("history.indexer.get_anthropic_client", return_value=_fake_anthropic()):
        rc = main(["backfill", "--projects-dir", str(proj_dir), "--db-path", str(db_path), "--workers", "1"])
    out = capsys.readouterr().out
    assert rc == 0
    assert "scanned 1" in out.lower() or '"scanned": 1' in out


def test_cli_search(tmp_path, fixture_dir, capsys):
    proj_dir = tmp_path / "projects"
    cwd_dir = proj_dir / "-Users-tom-dev-foo"
    cwd_dir.mkdir(parents=True)
    shutil.copy(fixture_dir / "normal_session.jsonl", cwd_dir / "n1.jsonl")
    import os

    os.utime(cwd_dir / "n1.jsonl", (1700000000, 1700000000))
    db_path = tmp_path / "h.db"
    with patch("history.indexer.get_anthropic_client", return_value=_fake_anthropic()):
        main(["backfill", "--projects-dir", str(proj_dir), "--db-path", str(db_path), "--workers", "1"])
    capsys.readouterr()  # discard backfill output
    rc = main(["search", "investigate", "--db-path", str(db_path)])
    out = capsys.readouterr().out
    assert rc == 0
    assert "normal-001" in out


def test_cli_stats(tmp_path, capsys):
    db_path = tmp_path / "h.db"
    rc = main(["stats", "--db-path", str(db_path)])
    out = capsys.readouterr().out
    assert rc == 0
    assert "sessions" in out.lower()


def test_cli_stats_counts_all_unsummarized_sessions(tmp_path, capsys):
    """CLI stats unsummarized total matches search.stats()['unsummarized'] —
    both short-placeholder rows and rows with NULL summary."""
    from history.db import connect
    from history.search import stats as search_stats

    db_path = tmp_path / "h.db"
    conn = connect(db_path)
    base = (
        "INSERT INTO sessions(session_id, jsonl_path, project_path, started_at, ended_at, "
        "duration_s, user_msg_count, asst_msg_count, tool_use_count, summary, summary_model, "
        "indexed_at, mechanical_version, source_mtime, source_size, files_touched, notable_cmds, "
        "tool_use_counts) VALUES (?, ?, '/p', 0, 60, 60, 2, 2, 1, ?, ?, 0, 1, 0, 0, '[]', '[]', '{}')"
    )
    conn.execute(base, ("haiku-1", "/p/1.jsonl", "Fixed bug", "claude-haiku-5-5"))
    conn.execute(base, ("short-1", "/p/2.jsonl", "Short session (1 messages, 5s)", None))
    conn.execute(base, ("nosum-1", "/p/3.jsonl", None, None))
    conn.execute(base, ("nosum-2", "/p/4.jsonl", None, None))
    conn.commit()
    conn.close()

    rc = main(["stats", "--db-path", str(db_path)])
    out = capsys.readouterr().out
    assert rc == 0
    st = search_stats(db_path=db_path)
    assert (st["total"], st["summarized"], st["unsummarized"]) == (4, 1, 3)
    assert "sessions: 4" in out
    assert "Haiku-summarized: 1" in out
    assert "unsummarized: 3 (1 short, 2 no summary)" in out


def test_cli_search_include_unsummarized(tmp_path, capsys):
    from history.db import connect

    db_path = tmp_path / "h.db"
    conn = connect(db_path)
    conn.execute(
        "INSERT INTO sessions(session_id, jsonl_path, project_path, started_at, ended_at, "
        "duration_s, user_msg_count, asst_msg_count, tool_use_count, summary, summary_model, "
        "first_user_msg, indexed_at, mechanical_version, source_mtime, source_size, "
        "files_touched, notable_cmds, tool_use_counts) "
        "VALUES ('uns-1', '/p/u.jsonl', '/p', 1000, 1060, 60, 1, 1, 0, NULL, NULL, "
        "'check cohort latency', 0, 1, 0, 0, '[]', '[]', '{}')"
    )
    conn.execute(
        "INSERT INTO sessions_fts(session_id, summary, tags, first_user_msg, last_user_msg, "
        "final_assistant_msg, user_messages, assistant_text, files_touched, notable_cmds) "
        "VALUES ('uns-1', NULL, NULL, 'check cohort latency', 'check cohort latency', '', "
        "'check cohort latency', '', '', '')"
    )
    conn.commit()
    conn.close()

    rc = main(["search", "cohort", "--db-path", str(db_path)])
    assert rc == 0
    assert capsys.readouterr().out == ""

    rc = main(["search", "cohort", "--include-unsummarized", "--db-path", str(db_path)])
    out = capsys.readouterr().out
    assert rc == 0
    assert "uns-1" in out


def test_cli_hook_delegates_to_run_hook(monkeypatch):
    import io

    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    rc = main(["hook"])
    assert rc == 0


def test_cli_clean_removes_missing_files(tmp_path, capsys):
    from history.db import connect

    db_path = tmp_path / "h.db"
    conn = connect(db_path)
    conn.execute(
        "INSERT INTO sessions(session_id, jsonl_path, project_path, started_at, ended_at, "
        "duration_s, user_msg_count, asst_msg_count, tool_use_count, indexed_at, "
        "mechanical_version, source_mtime, source_size, files_touched, notable_cmds, "
        "tool_use_counts) "
        "VALUES ('orphan', '/nope/missing.jsonl', '/p', 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, '[]', '[]', '{}')"
    )
    conn.commit()
    conn.close()
    rc = main(["clean", "--db-path", str(db_path)])
    assert rc == 0
    out = capsys.readouterr().out
    assert "1 row" in out.lower() or "removed 1" in out.lower()
    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
    conn.close()


def test_cli_backfill_dry_run_without_projects_dir(tmp_path, capsys):
    """Regression: --dry-run with no --projects-dir crashed with AttributeError
    because find_jsonl_files(None) doesn't work; we now resolve to the default."""
    # Point at a real (empty) dir so the test is deterministic
    proj_dir = tmp_path / "empty-projects"
    proj_dir.mkdir()
    rc = main(["backfill", "--dry-run", "--projects-dir", str(proj_dir)])
    out = capsys.readouterr().out
    assert rc == 0
    assert "would scan 0 jsonl files" in out
    # Now check the no-projects-dir path doesn't crash. We can't predict the
    # count (depends on the real user's ~/.claude/projects), so just assert
    # no exception and rc=0.
    rc2 = main(["backfill", "--dry-run"])
    assert rc2 == 0
