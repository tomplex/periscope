"""Tests for periscope.turns (pane -> session -> transcript) and the
pane_session_hook producer that records the pane -> session mapping."""

import json
from datetime import UTC, datetime

import pytest

import periscope.activity as activity
import periscope.session_status as session_status
import periscope.turns as turns
from periscope.session_binding_db import AgentSessionBinding, upsert_binding


def _write_jsonl(path, cwd, text="hello transcript"):
    path.write_text(
        json.dumps(
            {
                "type": "user",
                "sessionId": path.stem,
                "cwd": cwd,
                "gitBranch": "main",
                "timestamp": "2026-06-01T10:00:00.000Z",
                "uuid": "u1",
                "parentUuid": None,
                "message": {"role": "user", "content": text},
            }
        )
        + "\n"
    )


def _seed_projects(tmp_path, monkeypatch, cwd):
    enc = tmp_path / activity._encode_cwd(cwd)
    enc.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    return enc


# ── session_id_for_pane: live session file beats the recorded row ────────


def _live(monkeypatch, mapping):
    monkeypatch.setattr(session_status, "live_session_id_for_pane", lambda pane_id: mapping.get(pane_id))


def _record(pane_id, sid):
    activity._conn().execute(
        "INSERT INTO pane_sessions (pane_id, session_id, updated_at) VALUES (?,?,?)",
        (pane_id, sid, 1),
    )
    activity._conn().commit()


def test_live_session_wins_over_stale_row(fresh_activity_db, monkeypatch):
    """The production data-loss case: claude rotated its session id on resume,
    the hook never recorded the successor, and the row still names the
    superseded transcript."""
    _record("%56", "e88132ff-0000-0000-0000-000000000000")
    _live(monkeypatch, {"%56": "a01fde77-0000-0000-0000-000000000000"})
    assert turns.session_id_for_pane("%56") == "a01fde77-0000-0000-0000-000000000000"


def test_falls_back_to_row_without_live_answer(fresh_activity_db, monkeypatch):
    # Pane not running claude / no session file / pid not a live claude.
    _record("%56", "recorded-sid")
    _live(monkeypatch, {})
    assert turns.session_id_for_pane("%56") == "recorded-sid"


def test_none_when_neither_source_knows(fresh_activity_db, monkeypatch):
    _live(monkeypatch, {})
    assert turns.session_id_for_pane("%56") is None


# ── session_id_for_pane reads pane_sessions ──────────────────────────────


def test_session_id_for_pane_reads_db(fresh_activity_db):
    sid = "c0f5cc37-c50d-47e3-9b10-60bb363e4d10"
    activity._conn().execute(
        "INSERT INTO pane_sessions (pane_id, session_id, updated_at) VALUES (?,?,?)",
        ("%56", sid, 1),
    )
    activity._conn().commit()
    assert turns.session_id_for_pane("%56") == sid
    assert turns.session_id_for_pane("%999") is None  # no row for that pane
    assert turns.session_id_for_pane("") is None


def test_provider_binding_does_not_leak_into_legacy_claude_lookup(
    fresh_activity_db,
):
    binding = AgentSessionBinding(
        pane_id="%56",
        provider="codex",
        session_id="codex-session",
        session_path="/tmp/rollout.jsonl",
        updated_at=1,
        evidence="codex-hook",
    )
    upsert_binding(activity._conn(), binding)
    activity._conn().commit()

    assert activity.get_agent_session("%56") == binding
    assert activity.get_agent_session("") is None
    assert activity.get_pane_session("%56") is None
    assert turns.session_id_for_pane("%56") is None


# ── get_turns_for_pane ───────────────────────────────────────────────────


def test_picks_pane_specific_session_when_cwd_shared(tmp_path, monkeypatch):
    """Two panes, one cwd, two sessions — the recorded session id disambiguates."""
    cwd = "/Users/tom/dev/shared"
    enc = _seed_projects(tmp_path, monkeypatch, cwd)
    _write_jsonl(enc / "sid-A.jsonl", cwd, "conversation A")
    _write_jsonl(enc / "sid-B.jsonl", cwd, "conversation B")
    monkeypatch.setattr(turns, "tmux", lambda *a, **k: f"%7\t{cwd}")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "sid-B")

    out = turns.get_turns_for_pane("main", 4)
    assert out["session_id"] == "sid-B"
    assert out["messages"][0]["text"] == "conversation B"


def test_resolves_session_under_different_cwd_dir(tmp_path, monkeypatch):
    """The session started in /a but the pane has since cd'd to /b, so its JSONL
    is under /a's encoded dir. Glob-by-session-id finds it regardless of the
    pane's current cwd (the worktree-switch case)."""
    start_cwd = "/Users/tom/dev/started-here"
    cur_cwd = "/Users/tom/dev/worktrees/now-here"
    enc = tmp_path / activity._encode_cwd(start_cwd)
    enc.mkdir(parents=True)
    _write_jsonl(enc / "sid-X.jsonl", start_cwd, "moved convo")
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    monkeypatch.setattr(turns, "tmux", lambda *a, **k: f"%2\t{cur_cwd}")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "sid-X")

    out = turns.get_turns_for_pane("main", 1)
    assert out["session_id"] == "sid-X"
    assert out["messages"][0]["text"] == "moved convo"


def test_falls_back_to_newest_when_no_session(tmp_path, monkeypatch):
    cwd = "/Users/tom/dev/solo"
    enc = _seed_projects(tmp_path, monkeypatch, cwd)
    _write_jsonl(enc / "only.jsonl", cwd, "solo convo")
    monkeypatch.setattr(turns, "tmux", lambda *a, **k: f"%1\t{cwd}")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: None)

    out = turns.get_turns_for_pane("main", 0)
    assert out["session_id"] == "only"
    assert out["messages"][0]["text"] == "solo convo"


def test_falls_back_when_recorded_session_jsonl_missing(tmp_path, monkeypatch):
    """A recorded session whose JSONL isn't in this cwd (stale after /clear)
    falls back to the pane's current newest transcript, not nothing."""
    cwd = "/Users/tom/dev/rot"
    enc = _seed_projects(tmp_path, monkeypatch, cwd)
    _write_jsonl(enc / "current.jsonl", cwd, "current convo")
    monkeypatch.setattr(turns, "tmux", lambda *a, **k: f"%3\t{cwd}")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: "gone-sid")

    out = turns.get_turns_for_pane("main", 2)
    assert out["session_id"] == "current"


def test_none_when_no_transcript(tmp_path, monkeypatch):
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    monkeypatch.setattr(turns, "tmux", lambda *a, **k: "%1\t/no/such/cwd")
    monkeypatch.setattr(turns, "session_id_for_pane", lambda pid: None)
    assert turns.get_turns_for_pane("main", 0) is None


# ── last_reply: what a done banner says (THI-416) ────────────────────────
# Shapes from real 2.1.x transcripts: each content block is its own event,
# and the reply is followed by bookkeeping rows that carry no message.


def _prompt(text):
    return {"type": "user", "message": {"role": "user", "content": text}}


def _said(*blocks, **extra):
    return {"type": "assistant", "message": {"role": "assistant", "content": list(blocks)}, **extra}


def _text(t):
    return {"type": "text", "text": t}


_THINKING = _said({"type": "thinking", "thinking": "hmm"})
_TOOL_USE = _said({"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "ls"}})
_TOOL_RESULT = {"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "content": "ok"}]}}
_BOOKKEEPING = [
    {"type": "system", "subtype": "turn_duration", "durationMs": 42000},
    {"type": "artifact-autoreact-ledger", "entries": []},
    {"type": "mode", "mode": "auto"},
]


def _transcript(tmp_path, *events, name="s1.jsonl"):
    path = tmp_path / name
    path.write_text("".join(json.dumps(e) + "\n" for e in events))
    return path


def test_last_reply_is_the_newest_assistant_text_under_the_bookkeeping(tmp_path):
    path = _transcript(
        tmp_path,
        _prompt("fix the banner"),
        _said(_text("Looking at copy.js first.")),
        _TOOL_USE,
        _TOOL_RESULT,
        _THINKING,
        _said(_text("Fixed it. The banner now says the reply.")),
        *_BOOKKEEPING,
    )
    assert turns.last_reply(path) == "Fixed it. The banner now says the reply."


def test_last_reply_answers_a_notification_turn_too(tmp_path):
    # A background agent's <task-notification> starts a turn like a prompt does.
    path = _transcript(
        tmp_path,
        _said(_text("Waiting on the agent.")),
        _prompt("<task-notification>\n<task-id>a7</task-id>\n</task-notification>"),
        _said(_text("That's the report I summarized above.")),
        *_BOOKKEEPING,
    )
    assert turns.last_reply(path) == "That's the report I summarized above."


def test_last_reply_is_none_once_a_prompt_follows_it(tmp_path):
    # The new turn has no words yet; the previous turn's would describe the
    # wrong thing.
    path = _transcript(tmp_path, _said(_text("Done with the first ask.")), _prompt("now the second"), _TOOL_USE)
    assert turns.last_reply(path) is None


def test_last_reply_reads_past_meta_and_sidechain_events(tmp_path):
    path = _transcript(
        tmp_path,
        _said(_text("The real reply.")),
        {"type": "user", "isMeta": True, "message": {"role": "user", "content": '<channel source="periscope">hi'}},
        _said(_text("A subagent's words."), isSidechain=True),
        *_BOOKKEEPING,
    )
    assert turns.last_reply(path) == "The real reply."


def test_last_reply_flattens_markdown_for_a_banner(tmp_path):
    reply = (
        "## Summary\n\n"
        "I updated [FDY-8473](https://linear.app/x/issue/FDY-8473/grade) and **merged** `#534`.\n\n"
        "```sh\nbin/periscope restart\n```\n\n"
        "- first item\n"
        "1. second item\n"
        "> quoted"
    )
    path = _transcript(tmp_path, _said(_text(reply)))
    assert turns.last_reply(path) == "I updated FDY-8473 and merged #534. first item second item quoted"


def test_last_reply_is_capped(tmp_path):
    path = _transcript(tmp_path, _said(_text("word " * 500)))
    assert len(turns.last_reply(path)) == turns._REPLY_CHARS


def test_last_reply_reads_back_past_a_chunk_of_bookkeeping(tmp_path):
    ledger = {"type": "artifact-autoreact-ledger", "pad": "x" * 1000}
    rows = [ledger] * (2 * turns._TAIL_CHUNK // 1000)
    path = _transcript(tmp_path, _said(_text("Still found.")), *rows)
    assert turns.last_reply(path) == "Still found."


def test_last_reply_gives_up_past_its_reach(tmp_path, monkeypatch):
    monkeypatch.setattr(turns, "_TAIL_REACH", 4 * turns._TAIL_CHUNK)
    ledger = {"type": "artifact-autoreact-ledger", "pad": "x" * 1000}
    rows = [ledger] * (5 * turns._TAIL_CHUNK // 1000)
    path = _transcript(tmp_path, _said(_text("Too far back.")), *rows)
    assert turns.last_reply(path) is None


def test_last_reply_skips_a_torn_or_foreign_row(tmp_path):
    path = tmp_path / "s1.jsonl"
    path.write_text(json.dumps(_said(_text("Survives."))) + "\n[1, 2]\n" + '{"type": "assist')
    assert turns.last_reply(path) == "Survives."


# ── the tail read and last_turn_at: when a session last ran a prompt or reply ──


@pytest.mark.parametrize("chunk", [1, 7, 64, 1000])
@pytest.mark.parametrize("ends_mid_row", [False, True])
def test_the_tail_read_gives_every_row_once_newest_first(tmp_path, monkeypatch, chunk, ends_mid_row):
    monkeypatch.setattr(turns, "_TAIL_CHUNK", chunk)
    path = _transcript(tmp_path, *({"type": "mode", "n": n, "pad": "é" * n} for n in range(40)))
    if ends_mid_row:
        path.write_text(path.read_text() + '{"type": "mo')
    assert [ev["n"] for ev in turns._events_from_end(path)] == list(range(39, -1, -1))


def test_the_tail_read_stops_at_its_reach(tmp_path, monkeypatch):
    path = _transcript(tmp_path, *({"type": "mode", "n": n} for n in range(100)))
    row = len(json.dumps({"type": "mode", "n": 99})) + 1
    monkeypatch.setattr(turns, "_TAIL_CHUNK", 64)
    monkeypatch.setattr(turns, "_TAIL_REACH", 10 * row + 5)  # cuts the 11th row
    assert [ev["n"] for ev in turns._events_from_end(path)] == list(range(99, 89, -1))


def _at(event, when):
    return {**event, "timestamp": when}


def _epoch(*when):
    return datetime(*when, tzinfo=UTC).timestamp()


def test_last_turn_at_is_the_newest_prompt_or_reply_under_the_bookkeeping(tmp_path):
    path = _transcript(
        tmp_path,
        _at(_prompt("fix the banner"), "2026-11-16T22:00:00.000Z"),
        _at(_said(_text("Fixed.")), "2026-11-16T22:00:30.000Z"),
        *(_at(row, "2026-11-20T09:00:00.000Z") for row in _BOOKKEEPING),
    )
    assert turns.last_turn_at(path) == _epoch(2026, 11, 16, 22, 0, 30)


def test_last_turn_at_counts_a_turn_that_ends_in_a_tool_call(tmp_path):
    path = _transcript(tmp_path, _at(_TOOL_USE, "2026-11-16T22:00:00Z"), _at(_TOOL_RESULT, "2026-11-16T22:05:00Z"))
    assert turns.last_turn_at(path) == _epoch(2026, 11, 16, 22, 5)


def test_last_turn_at_skips_meta_and_sidechain_events_and_a_row_with_no_time(tmp_path):
    path = _transcript(
        tmp_path,
        _at(_prompt("go"), "2026-11-16T22:00:00Z"),
        _at(_said(_text("subagent"), isSidechain=True), "2026-11-17T22:00:00Z"),
        _at({**_prompt("pushed"), "isMeta": True}, "2026-11-18T22:00:00Z"),
        _said(_text("no time")),
        _at(_said(_text("bad time")), "yesterday"),
    )
    assert turns.last_turn_at(path) == _epoch(2026, 11, 16, 22)


def test_last_turn_at_is_none_without_a_turn_in_reach(tmp_path, monkeypatch):
    assert turns.last_turn_at(_transcript(tmp_path, *_BOOKKEEPING)) is None
    assert turns.last_turn_at(tmp_path / "gone.jsonl") is None
    monkeypatch.setattr(turns, "_TAIL_REACH", 4 * turns._TAIL_CHUNK)
    ledger = {"type": "artifact-autoreact-ledger", "pad": "x" * 1000}
    far = _transcript(tmp_path, _at(_prompt("go"), "2026-11-16T22:00:00Z"), *[ledger] * (5 * turns._TAIL_CHUNK // 1000))
    assert turns.last_turn_at(far) is None


def test_last_reply_for_session_finds_the_file_and_caches_by_size(tmp_path, monkeypatch):
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    monkeypatch.setattr(turns, "_reply_cache", {})
    (tmp_path / "-Users-tom-dev-x").mkdir()
    path = _transcript(tmp_path / "-Users-tom-dev-x", _said(_text("First.")), name="sid-R.jsonl")
    reads = []
    real = turns.last_reply
    monkeypatch.setattr(turns, "last_reply", lambda p: reads.append(p) or real(p))

    assert turns.last_reply_for_session("sid-R") == "First."
    assert turns.last_reply_for_session("sid-R") == "First."
    assert len(reads) == 1  # a done pane's file sits still between polls
    with path.open("a") as f:
        f.write(json.dumps(_said(_text("Second."))) + "\n")
    assert turns.last_reply_for_session("sid-R") == "Second."
    assert len(reads) == 2


def test_jsonl_by_session_finds_what_jsonl_for_session_finds(tmp_path, monkeypatch):
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    for folder, sid in (("-Users-tom-dev-x", "sid-A"), ("-Users-tom-dev-y", "sid-B")):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / f"{sid}.jsonl").write_text("{}\n")
    (tmp_path / "-Users-tom-dev-x" / "sid-A" / "subagents").mkdir(parents=True)
    (tmp_path / "-Users-tom-dev-x" / "sid-A" / "subagents" / "agent-1.jsonl").write_text("{}\n")
    found = turns.jsonl_by_session()
    assert found == {sid: turns.jsonl_for_session(sid) for sid in ("sid-A", "sid-B")}


def test_last_reply_for_session_is_none_without_a_transcript(tmp_path, monkeypatch):
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    monkeypatch.setattr(turns, "_reply_cache", {})
    assert turns.last_reply_for_session(None) is None
    assert turns.last_reply_for_session("sid-gone") is None


# ── pending_question: verbatim question for live needs-input ─────────────


def _ask_tool(*questions):
    return _said(
        {
            "type": "tool_use",
            "id": "ask1",
            "name": "AskUserQuestion",
            "input": {"questions": [{"question": q, "header": "Q"} for q in questions]},
        }
    )


def test_pending_question_reads_ask_user_question_tool_use(tmp_path):
    path = _transcript(
        tmp_path,
        _prompt("pick a db"),
        _said(_text("Let me check with you.")),
        _ask_tool("Which database should I use?"),
        *_BOOKKEEPING,
    )
    assert turns.pending_question(path) == "Which database should I use?"


def test_pending_question_stops_at_non_ask_tool_use_or_user_reply(tmp_path):
    # A pending Bash call must never pull an older prose question.
    bash_pending = _transcript(tmp_path, _said(_text("Should I run it?")), _TOOL_USE)
    assert turns.pending_question(bash_pending) is None

    # Same when text and a non-AskUserQuestion tool_use share one assistant message.
    mixed = _transcript(
        tmp_path,
        _said(_text("Should I run it?"), {"type": "tool_use", "id": "t2", "name": "Bash", "input": {"command": "ls"}}),
    )
    assert turns.pending_question(mixed) is None

    # Once a tool_result or prompt follows AskUserQuestion, it is already answered.
    answered = _transcript(tmp_path, _ask_tool("Which database?"), _TOOL_RESULT)
    assert turns.pending_question(answered) is None


def test_pending_question_reads_assistant_prose_question_and_last_paragraph(tmp_path):
    short = _transcript(tmp_path, _said(_text("Found two configs. Which one should I use?")), *_BOOKKEEPING)
    assert turns.pending_question(short) == "Found two configs. Which one should I use?"

    long_prose = (
        "I inspected every service in the cluster and summarized all the diffs "
        "across twelve configuration files so we can decide how to proceed cleanly.\n\n"
        "Should I roll out **staging** first?"
    )
    assert turns.pending_question(_transcript(tmp_path, _said(_text(long_prose)))) == "Should I roll out staging first?"

    # Statement without trailing '?' (both short and >140-char multi-paragraph) returns None.
    assert turns.pending_question(_transcript(tmp_path, _said(_text("All tests pass.")))) is None
    long_statement = (
        "I inspected every service in the cluster and summarized all the diffs "
        "across twelve configuration files so everything is ready for review.\n\n"
        "All checks are green."
    )
    assert turns.pending_question(_transcript(tmp_path, _said(_text(long_statement)))) is None

    # Fenced code block containing a blank line and '?' must not fabricate a question.
    code_false_pos = "Done updating the config.\n\n```python\n# What if x is None?\n\nx = 1?\n```"
    assert turns.pending_question(_transcript(tmp_path, _said(_text(code_false_pos)))) is None

    # >140-char question followed by a fenced code block containing a blank line still resolves.
    code_false_neg = (
        "I inspected all twelve configuration files across staging and production and verified "
        "every single timeout, retry policy, and connection pool setting. Should I apply staging first?\n\n"
        "```sh\nkubectl diff -f staging.yaml\n\nkubectl apply -f staging.yaml\n```"
    )
    assert turns.pending_question(_transcript(tmp_path, _said(_text(code_false_neg)))) == (
        "I inspected all twelve configuration files across staging and production and verified "
        "every single timeout, retry policy, and connection pool setting. Should I apply staging first?"
    )


def test_pending_question_for_session_caches_by_size(tmp_path, monkeypatch):
    monkeypatch.setattr(activity, "_PROJECTS_DIR", tmp_path)
    monkeypatch.setattr(turns, "_question_cache", {})
    (tmp_path / "-Users-tom-dev-x").mkdir()
    path = _transcript(tmp_path / "-Users-tom-dev-x", _ask_tool("First?"), name="sid-Q.jsonl")
    reads = []
    real = turns.pending_question
    monkeypatch.setattr(turns, "pending_question", lambda p: reads.append(p) or real(p))

    assert turns.pending_question_for_session("sid-Q") == "First?"
    assert turns.pending_question_for_session("sid-Q") == "First?"
    assert len(reads) == 1
    with path.open("a") as f:
        f.write(json.dumps(_TOOL_RESULT) + "\n")
    assert turns.pending_question_for_session("sid-Q") is None
    assert len(reads) == 2


# ── resume_refusal: the one answer to "can periscope resume this?" ───────


def _aged(path, age_s):
    import os
    import time

    path.write_text("{}\n")
    os.utime(path, (time.time() - age_s, time.time() - age_s))
    return path


def test_resume_refusal_404s_without_claudes_transcript():
    assert turns.resume_refusal("sid-gone", None) == (404, "Claude has no transcript for session sid-gone")


def test_resume_refusal_404s_a_transcript_deleted_after_the_glob(tmp_path):
    assert turns.resume_refusal("sid-swept", tmp_path / "sid-swept.jsonl") == (
        404,
        "Claude has no transcript for session sid-swept",
    )


def test_resume_refusal_409s_a_transcript_written_in_the_last_minute_unless_forced(tmp_path, monkeypatch):
    monkeypatch.setattr(turns, "_resuming", {})
    status, detail = turns.resume_refusal("sid-live", _aged(tmp_path / "sid-live.jsonl", 5))
    assert status == 409 and detail.startswith("session looks live (written 5s ago)")
    assert turns.resume_refusal("sid-live", tmp_path / "sid-live.jsonl", force=True) is None


def test_resume_refusal_409s_a_session_already_resumed_even_when_forced(tmp_path, monkeypatch):
    monkeypatch.setattr(turns, "_resuming", {"sid-r": {"target": "resumes:4", "started_at": 0}})
    old = _aged(tmp_path / "sid-r.jsonl", 600)
    assert turns.resume_refusal("sid-r", old, force=True) == (409, "already resumed in resumes:4")


@pytest.mark.parametrize(
    ("target", "detail"),
    [("dev:2", "already running in dev:2"), (None, "already running outside tmux")],
)
def test_resume_refusal_409s_a_session_that_a_live_claude_runs_even_when_forced(tmp_path, monkeypatch, target, detail):
    monkeypatch.setattr(turns, "_resuming", {})
    monkeypatch.setattr(turns.session_status, "claude_proc_for", {"sid-run": {"pid": 7}}.get)
    monkeypatch.setattr(turns.session_status, "claude_target", {7: target}.get, raising=False)
    old = _aged(tmp_path / "sid-run.jsonl", 600)
    assert turns.resume_refusal("sid-run", old, force=True) == (409, detail)


def test_resume_refusal_lets_move_account_resume_the_running_session_it_moves(tmp_path, monkeypatch):
    monkeypatch.setattr(turns, "_resuming", {})
    monkeypatch.setattr(turns.session_status, "claude_proc_for", {"sid-run": {"pid": 7}}.get)
    path = _aged(tmp_path / "sid-run.jsonl", 600)
    assert turns.resume_refusal("sid-run", path, moving=True) is None
    refusal = turns.resume_refusal("sid-run", _aged(path, 5), moving=True)
    assert refusal and refusal[1].startswith("session looks live")  # Rail offers "Move anyway" on this


def test_resume_refusal_is_none_for_a_quiet_transcript(tmp_path, monkeypatch):
    monkeypatch.setattr(turns, "_resuming", {})
    assert turns.resume_refusal("sid-ok", _aged(tmp_path / "sid-ok.jsonl", 600)) is None


# ── pane_session_hook producer (SessionStart / UserPromptSubmit) ─────────


def _hook_row(db_path, pane_id):
    import sqlite3

    with sqlite3.connect(db_path) as c:
        row = c.execute(
            "SELECT session_id FROM pane_sessions WHERE pane_id=?",
            (pane_id,),
        ).fetchone()
    return row[0] if row else None


def test_hook_records_pane_session(tmp_path, monkeypatch):
    import io

    import pane_session_hook as hook

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("TMUX_PANE", "%56")
    # session id comes from the hook payload (authoritative/current), not env.
    monkeypatch.setattr("sys.stdin", io.StringIO('{"session_id":"sess-abc","cwd":"/x"}'))
    hook.record()
    db = tmp_path / "periscope" / "periscope.db"
    assert _hook_row(db, "%56") == "sess-abc"


def test_hook_upserts_on_repeat(tmp_path, monkeypatch):
    """Second call for the same pane overwrites the recorded session id —
    important on /clear, which mints a fresh session id for an existing pane."""
    import io

    import pane_session_hook as hook

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("TMUX_PANE", "%56")
    monkeypatch.setattr("sys.stdin", io.StringIO('{"session_id":"old"}'))
    hook.record()
    monkeypatch.setattr("sys.stdin", io.StringIO('{"session_id":"new"}'))
    hook.record()
    db = tmp_path / "periscope" / "periscope.db"
    assert _hook_row(db, "%56") == "new"


def test_hook_noop_without_tmux_pane(tmp_path, monkeypatch):
    import io

    import pane_session_hook as hook

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.delenv("TMUX_PANE", raising=False)
    monkeypatch.setattr("sys.stdin", io.StringIO('{"session_id":"x"}'))
    hook.record()
    # No DB created — the hook bails before touching disk.
    assert not (tmp_path / "periscope" / "periscope.db").exists()


# ── pane_sessions helpers in activity.py ─────────────────────────────────


def test_prune_pane_sessions_drops_dead(fresh_activity_db):
    c = activity._conn()
    c.executemany(
        "INSERT INTO pane_sessions (pane_id, session_id, updated_at) VALUES (?,?,?)",
        [("%1", "a", 1), ("%2", "b", 1), ("%3", "c", 1)],
    )
    c.commit()
    dropped = activity.prune_pane_sessions({"%1", "%3"})
    assert dropped == 1
    rows = {r[0] for r in c.execute("SELECT pane_id FROM pane_sessions")}
    assert rows == {"%1", "%3"}


def test_migrate_legacy_pane_sessions(fresh_activity_db, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    legacy = tmp_path / "periscope" / "pane_sessions"
    legacy.mkdir(parents=True)
    (legacy / "%10").write_text("sid-10")
    (legacy / "%11").write_text("sid-11\n")
    (legacy / "skipme").write_text("not-a-pane-id")  # filtered out
    imported = activity.migrate_legacy_pane_sessions()
    assert imported == 2
    assert not legacy.exists()  # directory wiped on success
    rows = dict(activity._conn().execute("SELECT pane_id, session_id FROM pane_sessions").fetchall())
    assert rows == {"%10": "sid-10", "%11": "sid-11"}
    # Idempotent: second call sees no legacy dir, does nothing.
    assert activity.migrate_legacy_pane_sessions() == 0
