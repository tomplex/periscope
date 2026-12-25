"""Periscope window-ids (@periscope_id): mint, stamp, rebind, resolve."""

import time

import pytest

from periscope.pids import (
    _PID_TTL_S,
    _REBIND_TTL_S,
    _gc_windows,
    _rebind_pid,
    _stamp_pid,
    mint_pid,
    pid_for_session,
    resolve_pids,
    stamp_options,
)


def _mkwin(
    session="periscope", index=1, name="w", branch="main", cwd="/repo", pane_id="%1", window_id="@1", pid_raw=""
):
    return {
        "session": session,
        "index": index,
        "name": name,
        "branch": branch,
        "cwd": cwd,
        "pane_id": pane_id,
        "window_id": window_id,
        "pid_raw": pid_raw,
    }


def _record(sid, ts, **fields):
    last_seen = {"session": "x", "name": "y", "branch": None, "cwd": "/wt", "pane_id": "%9", "sid": sid, "ts": ts}
    return {"last_seen": last_seen, **fields}


def test_gc_windows_keeps_spawned_by_only_entry():
    """A freshly-written provenance entry (spawned_by set, NO last_seen yet)
    must survive a GC pass that doesn't see its window — otherwise a poll
    straddling spawn_claude reaps the breadcrumb before the window's first
    resolve stamps last_seen. Regression: report() found no spawner because
    spawned_by was GC'd at write time."""
    now = int(time.time())
    wblock = {"child99": {"spawned_by": "parent11"}}  # no last_seen
    # child99 not in `taken` (its window absent from this pass) → only
    # immunity can save it.
    deleted = _gc_windows(wblock, taken=set(), now_ts=now)
    assert "child99" in wblock
    assert wblock["child99"]["spawned_by"] == "parent11"
    assert deleted is False


def test_gc_windows_reaps_stale_unannotated_entry():
    """Control: an entry with no immunity field and an expired last_seen IS
    reaped — confirms the test above isn't passing for a trivial reason."""
    now = int(time.time())
    wblock = {"stale01": {"last_seen": {"ts": now - _PID_TTL_S - 100}}}
    deleted = _gc_windows(wblock, taken=set(), now_ts=now)
    assert "stale01" not in wblock
    assert deleted is True


def test_mint_pid_format():
    """mint_pid returns an 8-char lowercase hex string."""
    pid = mint_pid()
    assert isinstance(pid, str)
    assert len(pid) == 8
    assert all(c in "0123456789abcdef" for c in pid)


def test_mint_pid_uniqueness():
    """100 mints are highly unlikely to collide — guards against accidental
    counter-based regressions."""
    seen = {mint_pid() for _ in range(100)}
    assert len(seen) == 100


def test_stamp_options_without_opened_dir():
    assert stamp_options("abcd1234") == [("@periscope_id", "abcd1234")]


def test_stamp_options_with_opened_dir(mocker):
    mocker.patch("periscope.pids.time.time", return_value=1700000000.9)
    assert stamp_options("abcd1234", opened_dir="/tmp/my repo") == [
        ("@periscope_id", "abcd1234"),
        ("@periscope_opened", "1700000000 /tmp/my repo"),
    ]


def test_pid_for_session_returns_most_recent_non_live_pid(clean_state):
    clean_state["windows"] = {
        "aaaa1111": _record("sid-1", ts=100),
        "bbbb2222": _record("sid-1", ts=200),
        "cccc3333": _record("sid-2", ts=300),
    }
    assert pid_for_session("sid-1", set()) == "bbbb2222"
    # Live pids are excluded so a resume never steals a live window's identity.
    assert pid_for_session("sid-1", {"bbbb2222"}) == "aaaa1111"
    assert pid_for_session("sid-1", {"aaaa1111", "bbbb2222"}) is None
    assert pid_for_session("unknown", set()) is None


def test_stamp_pid_calls_tmux_set_option(mocker):
    """_stamp_pid should call `tmux set-option -w -t <target> @periscope_id <pid>`."""
    mock_tmux = mocker.patch("periscope.pids.tmux", return_value="")
    _stamp_pid("foo:0", "abc12345")
    mock_tmux.assert_called_once()
    args = mock_tmux.call_args.args
    assert "set-option" in args
    assert "-w" in args
    assert "-t" in args
    assert "foo:0" in args
    assert "@periscope_id" in args
    assert "abc12345" in args


def test_rebind_pid_strong_match_on_session_and_name():
    """Pass 1 matches when (session, name) line up and the entry is fresh."""
    now = int(time.time())
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "main",
                "name": "shell",
                "branch": "feature",
                "cwd": "/tmp",
                "ts": now,
            }
        }
    }
    pid, pass_name = _rebind_pid(
        wblock,
        session="main",
        name="shell",
        branch=None,
        cwd=None,
        taken_pids=set(),
    )
    assert pid == "deadbeef"
    assert pass_name == "session+name"


def test_rebind_pid_returns_none_when_no_match():
    pid = _rebind_pid(
        {},
        session="main",
        name="shell",
        branch=None,
        cwd=None,
        taken_pids=set(),
    )
    assert pid is None


def test_rebind_pid_skips_taken_pids():
    now = int(time.time())
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "main",
                "name": "shell",
                "branch": None,
                "cwd": None,
                "ts": now,
            }
        }
    }
    pid = _rebind_pid(
        wblock,
        session="main",
        name="shell",
        branch=None,
        cwd=None,
        taken_pids={"deadbeef"},
    )
    assert pid is None


def test_rebind_pid_skips_entries_older_than_rebind_ttl():
    """A fresh pane must NOT inherit a long-dead entry's identity.

    Regression: rebind shared the 30-day GC TTL, so a brand-new Claude at a
    repo root on master matched any entry from the past month via the
    (branch, cwd) fallback and inherited its immunity fields — surfacing as a
    fresh pane wearing a stale PR and Linear ticket.
    """
    stale = int(time.time()) - _REBIND_TTL_S - 60
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "periscope",
                "name": "old-goal",
                "branch": "master",
                "cwd": "/repo",
                "ts": stale,
            }
        }
    }
    pid = _rebind_pid(
        wblock,
        session="periscope",
        name="fresh-claude",
        branch="master",
        cwd="/repo",
        taken_pids=set(),
    )
    assert pid is None, "stale entry must not capture a fresh pane"


def test_rebind_pid_still_matches_within_rebind_ttl():
    """The legitimate case survives: a tmux server restart drops @periscope_id
    from every window, and they are re-sighted unstamped moments later."""
    recent = int(time.time()) - 30
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "periscope",
                "name": "old-goal",
                "branch": "master",
                "cwd": "/repo",
                "ts": recent,
            }
        }
    }
    pid, pass_name = _rebind_pid(
        wblock,
        session="periscope",
        name="fresh-claude",
        branch="master",
        cwd="/repo",
        taken_pids=set(),
    )
    assert pid == "deadbeef"
    assert pass_name == "branch+cwd"


def test_rebind_pid_skips_expired_entries():
    """Entries with last_seen.ts older than the rebind TTL must not be rebound."""
    old = int(time.time()) - _PID_TTL_S - 100
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "main",
                "name": "shell",
                "branch": None,
                "cwd": None,
                "ts": old,
            }
        }
    }
    pid = _rebind_pid(
        wblock,
        session="main",
        name="shell",
        branch=None,
        cwd=None,
        taken_pids=set(),
    )
    assert pid is None


def test_rebind_pid_secondary_match_on_branch_and_cwd():
    """Pass 2 (branch + cwd) fires when pass 1 (session + name) misses."""
    now = int(time.time())
    wblock = {
        "deadbeef": {
            "last_seen": {
                "session": "old-session",
                "name": "old-name",
                "branch": "feature",
                "cwd": "/tmp",
                "ts": now,
            }
        }
    }
    pid, pass_name = _rebind_pid(
        wblock,
        session="new-session",
        name="new-name",
        branch="feature",
        cwd="/tmp",
        taken_pids=set(),
    )
    assert pid == "deadbeef"
    assert pass_name == "branch+cwd"


def test_resolve_pids_uses_existing_periscope_id_when_well_formed(clean_state, mocker):
    """When @periscope_id is already an 8-char hex string, resolve_pids
    must NOT mint a new one or call _stamp_pid."""
    mock_stamp = mocker.patch("periscope.pids._stamp_pid")
    windows = [
        {
            "session": "main",
            "index": 0,
            "name": "shell",
            "cwd": "/tmp",
            "pid_raw": "deadbeef",
        },
    ]
    resolve_pids(windows)
    assert windows[0]["pid"] == "deadbeef"
    assert "pid_raw" not in windows[0]
    mock_stamp.assert_not_called()


def test_resolve_pids_mints_when_periscope_id_missing(clean_state, mocker):
    """When @periscope_id is empty, resolve_pids mints + stamps a fresh id."""
    mock_stamp = mocker.patch("periscope.pids._stamp_pid")
    mocker.patch("periscope.pids.mint_pid", return_value="aaaabbbb")
    windows = [
        {
            "session": "main",
            "index": 0,
            "name": "shell",
            "cwd": "/tmp",
            "pid_raw": "",
        },
    ]
    resolve_pids(windows)
    assert windows[0]["pid"] == "aaaabbbb"
    mock_stamp.assert_called_once_with("main:0", "aaaabbbb")


def test_resolve_pids_assigns_unique_pids_to_each_window(clean_state, mocker):
    """resolve_pids walks every window; each ends up with a non-empty pid."""
    mocker.patch("periscope.pids._stamp_pid")
    mocker.patch(
        "periscope.pids.mint_pid",
        side_effect=[f"pid{i:05x}" for i in range(10)],
    )
    windows = [
        {"session": "main", "index": 0, "name": "shell", "cwd": "/x", "pid_raw": ""},
        {"session": "main", "index": 1, "name": "claude", "cwd": "/y", "pid_raw": ""},
    ]
    resolve_pids(windows)
    for w in windows:
        assert w.get("pid")
    # Distinct pids.
    assert windows[0]["pid"] != windows[1]["pid"]


def test_resolve_pids_handles_empty_windows_list(clean_state):
    """No-op on an empty input list; doesn't touch state."""
    resolve_pids([])
    # Did not raise; nothing else to assert.


def test_resolve_pids_re_mints_when_two_windows_share_periscope_id(clean_state, mocker):
    """Real-world failure: tmux can end up with the same @periscope_id
    stamped on multiple windows (e.g. after session-copy or set-option
    races). resolve_pids must keep that id for the first window only and
    re-mint a fresh id for the duplicate, then re-stamp tmux so future
    polls take the fast path with the corrected id.

    Without this gate, all duplicates resolve to the same state.windows
    entry — collapsing acted_at / linked_pr / notes onto a single record
    and breaking grid sort (the bug Tom hit with the `lgtm` session, where
    `shell` kept appearing leftmost because every window shared one pid).
    """
    mock_stamp = mocker.patch("periscope.pids._stamp_pid")
    mocker.patch(
        "periscope.pids.mint_pid",
        side_effect=[f"minted{i:02x}" for i in range(10)],
    )
    windows = [
        {"session": "lgtm", "index": 1, "name": "shell", "cwd": "/x", "pid_raw": "deadbeef", "window_id": "@11"},
        {
            "session": "lgtm",
            "index": 2,
            "name": "walkthrough-pr-review",
            "cwd": "/x",
            "pid_raw": "deadbeef",
            "window_id": "@12",
        },
        {
            "session": "lgtm",
            "index": 3,
            "name": "walkthrough-design",
            "cwd": "/x",
            "pid_raw": "deadbeef",
            "window_id": "@13",
        },
    ]
    resolve_pids(windows)
    pids = [w["pid"] for w in windows]
    assert len(set(pids)) == 3, f"expected 3 distinct pids, got {pids}"
    assert pids[0] == "deadbeef"  # first window keeps the id
    assert "deadbeef" not in pids[1:]  # duplicates re-minted
    # Re-stamped the corrected pid on the duplicate windows so the next poll
    # sees the right @periscope_id directly — targeted by WINDOW ID, never
    # session:index. An index-targeted stamp lands on the wrong window after a
    # move-window renumber, leaving the duplicate uncleared so the next poll
    # re-mints again (the observed 683-re-mint loop).
    stamped_targets = {call.args[0] for call in mock_stamp.call_args_list}
    assert stamped_targets == {"@12", "@13"}
    assert "lgtm:2" not in stamped_targets


def test_rebind_pass0_sid_beats_branch_cwd(clean_state, mocker):
    """Two same-worktree entries are indistinguishable to the (branch, cwd)
    fallback — the FDY-6630 hub topology. The sid names exactly one."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "aaaa1111": {
            "last_seen": {
                "session": "old",
                "name": "a",
                "branch": "b1",
                "cwd": "/wt",
                "ts": now - 60,
                "sid": "sid-A",
                "pane_id": "%90",
            }
        },
        "bbbb2222": {
            "last_seen": {
                "session": "old",
                "name": "b",
                "branch": "b1",
                "cwd": "/wt",
                "ts": now - 30,
                "sid": "sid-B",
                "pane_id": "%91",
            }
        },
    }
    w = _mkwin(session="resumes", name="fresh", branch="b1", cwd="/wt", pane_id="%5")
    resolve_pids([w], session_hints={"%5": {"sid": "sid-B", "resume": None}})
    assert w["pid"] == "bbbb2222"


def test_rebind_pass0_ignores_rebind_ttl(clean_state, mocker):
    """A sid is unique, so the 15-min TTL's collision rationale (invariant 12)
    doesn't apply: `claude --resume` of a days-old session reattaches its
    notes/linked_pr instead of minting fresh."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "cccc3333": {
            "last_seen": {
                "session": "x",
                "name": "y",
                "branch": None,
                "cwd": "/z",
                "ts": now - _REBIND_TTL_S * 10,
                "sid": "sid-OLD",
                "pane_id": "%2",
            },
            "linked_pr": 777,
        },
    }
    w = _mkwin(pane_id="%6", branch=None, cwd="/z")
    resolve_pids([w], session_hints={"%6": {"sid": "sid-OLD", "resume": None}})
    assert w["pid"] == "cccc3333"


def test_rebind_pass0_sid_beats_session_name(clean_state, mocker):
    """Pass 0 outranks pass 1 too: an occupancy match on (session, name) is
    circumstantial, the sid names the actual conversation."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "ffff6666": {
            "last_seen": {
                "session": "periscope",
                "name": "fresh",
                "branch": "b1",
                "cwd": "/other",
                "ts": now - 30,
                "sid": "sid-OTHER",
                "pane_id": "%92",
            }
        },
        "abcd7777": {
            "last_seen": {
                "session": "old",
                "name": "elsewhere",
                "branch": "b2",
                "cwd": "/wt",
                "ts": now - 60,
                "sid": "sid-MINE",
                "pane_id": "%93",
            }
        },
    }
    w = _mkwin(session="periscope", name="fresh", branch="b1", cwd="/wt", pane_id="%9")
    resolve_pids([w], session_hints={"%9": {"sid": "sid-MINE", "resume": None}})
    assert w["pid"] == "abcd7777"


def test_rebind_pass0_never_steals_a_carried_pid(clean_state, mocker):
    """The taken|carried exclusion applies to pass 0 as well: a sid hint
    pointing at an entry whose pid a live window in the SAME pass still
    carries must not hand that pid to an unstamped window — same duplicate
    factory as the (session, name) / (branch, cwd) steal, just via sid."""
    mocker.patch("periscope.pids._stamp_pid")
    mocker.patch("periscope.pids.mint_pid", side_effect=[f"fresh{i:03x}" for i in range(10)])
    from periscope import store

    now = int(time.time())
    store._STATE["windows"] = {
        "beef0002": {
            "last_seen": {
                "session": "periscope",
                "name": "claude",
                "branch": "main",
                "cwd": "/repo",
                "ts": now,
                "sid": "sid-LIVE",
                "pane_id": "%40",
            },
            "linked_pr": 4321,
        },
    }
    windows = [
        # Unstamped window whose (stale/argv-derived) sid hint points at the
        # live window's entry.
        _mkwin(index=1, name="claude", pane_id="%41", window_id="@30"),
        # The live window that actually owns beef0002.
        _mkwin(index=2, name="claude", pane_id="%40", window_id="@31", pid_raw="beef0002"),
    ]
    resolve_pids(
        windows,
        session_hints={
            "%41": {"sid": "sid-LIVE", "resume": None},
            "%40": {"sid": "sid-LIVE", "resume": None},
        },
    )
    assert windows[1]["pid"] == "beef0002", f"live window lost its identity: {windows[1]['pid']}"
    assert windows[0]["pid"] != "beef0002"


def test_rebind_pass0b_resume_lineage_with_cwd_corroboration(clean_state, mocker):
    """Live sid matches nothing (rotation case) but argv's --resume uuid names
    the lineage — honored only when the window sits in the entry's own cwd."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "dddd4444": {
            "last_seen": {
                "session": "x",
                "name": "y",
                "branch": None,
                "cwd": "/z",
                "ts": now - 60,
                "sid": "sid-PRE",
                "pane_id": "%3",
            }
        },
    }
    w = _mkwin(pane_id="%7", branch=None, cwd="/z")
    resolve_pids([w], session_hints={"%7": {"sid": "sid-ROTATED", "resume": "sid-PRE"}})
    assert w["pid"] == "dddd4444"


def test_rebind_pass0b_refuses_without_cwd_match(clean_state, mocker):
    """The resume hint is regex over ps argv, which flattens the PROMPT too —
    a fresh pane whose prompt mentions `claude --resume <uuid>` must not
    inherit a dead session's identity. cwd corroboration is the gate."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "eeee5555": {
            "last_seen": {
                "session": "x",
                "name": "y",
                "branch": None,
                "cwd": "/somewhere-else",
                "ts": now - 60,
                "sid": "sid-DEAD",
                "pane_id": "%4",
            },
            "linked_pr": 123,
        },
    }
    w = _mkwin(pane_id="%8", branch=None, cwd="/fresh")
    resolve_pids([w], session_hints={"%8": {"sid": "sid-NEW", "resume": "sid-DEAD"}})
    assert w["pid"] != "eeee5555"


def test_last_seen_records_sid_and_pane_id(clean_state, mocker):
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    w = _mkwin(pane_id="%8")
    resolve_pids([w], session_hints={"%8": {"sid": "sid-X", "resume": None}})
    entry = store._STATE["windows"][w["pid"]]["last_seen"]
    assert entry["sid"] == "sid-X"
    assert entry["pane_id"] == "%8"


def test_duplicate_arbitration_sid_picks_keeper_regardless_of_order(clean_state, mocker):
    """2026-08-05 20:06→20:11: the same pid duplicated across two windows and
    the dedup gate kept whichever came FIRST in list order — which flipped
    between polls, ping-ponging the identity. The keeper must be the window
    whose live sid matches the entry, in either list order."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    for order in (False, True):
        store._STATE["windows"] = {
            "eeee5555": {
                "last_seen": {
                    "session": "s",
                    "name": "n",
                    "branch": "b",
                    "cwd": "/w",
                    "ts": now,
                    "sid": "sid-OWNER",
                    "pane_id": "%10",
                }
            },
        }
        rightful = _mkwin(session="resumes", index=4, pane_id="%10", window_id="@10", pid_raw="eeee5555")
        imposter = _mkwin(session="periscope", index=4, pane_id="%11", window_id="@11", pid_raw="eeee5555")
        windows = [imposter, rightful] if order else [rightful, imposter]
        resolve_pids(
            windows,
            session_hints={
                "%10": {"sid": "sid-OWNER", "resume": None},
                "%11": {"sid": "sid-OTHER", "resume": None},
            },
        )
        assert rightful["pid"] == "eeee5555", f"order={order}"
        assert imposter["pid"] != "eeee5555", f"order={order}"


def test_duplicate_arbitration_no_sid_falls_back_to_first(clean_state, mocker):
    """No sid evidence on any window → status quo (first-in-list keeps it)."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    store._STATE["windows"] = {}
    first = _mkwin(index=1, pane_id="%20", window_id="@20", pid_raw="ffff6666")
    second = _mkwin(index=2, pane_id="%21", window_id="@21", pid_raw="ffff6666")
    resolve_pids([first, second], session_hints={})
    assert first["pid"] == "ffff6666"
    assert second["pid"] != "ffff6666"


def test_duplicate_arbitration_recorded_sid_not_on_screen(clean_state, mocker, caplog):
    """The entry DOES record a sid but no on-screen window carries it
    (rotation / dead pane) — a different incident story from "no recorded
    sid", and the log must keep them apart: the greppable reason string is
    the requirement. Status quo keeps first-in-list; the demoted window is
    named (its phase-1 mint is silent)."""
    mocker.patch("periscope.pids._stamp_pid")
    now = int(time.time())
    from periscope import store

    store._STATE["windows"] = {
        "abab1212": {
            "last_seen": {
                "session": "s",
                "name": "n",
                "branch": "b",
                "cwd": "/w",
                "ts": now,
                "sid": "sid-GONE",
                "pane_id": "%30",
            }
        },
    }
    first = _mkwin(session="a", index=1, pane_id="%30", window_id="@40", pid_raw="abab1212")
    second = _mkwin(session="b", index=2, pane_id="%31", window_id="@41", pid_raw="abab1212")
    with caplog.at_level("INFO", logger="periscope"):
        resolve_pids(
            [first, second],
            session_hints={
                "%30": {"sid": "sid-NEW", "resume": None},
                "%31": {"sid": "sid-OTHER", "resume": None},
            },
        )
    assert first["pid"] == "abab1212"
    assert second["pid"] != "abab1212"
    assert "recorded sid not on screen" in caplog.text
    assert "demoted b:2" in caplog.text


def test_rebind_never_steals_a_pid_a_live_window_still_carries(clean_state, mocker):
    """An unstamped window must NOT rebind onto a pid that another window in
    the SAME pass is still carrying in tmux.

    `taken` is built incrementally, so a window resolved LATER in the pass is
    an eligible rebind candidate: its state entry was refreshed 3s ago and is
    well inside `_REBIND_TTL_S`. A freshly-created window sitting earlier in
    the list therefore matches the live window's entry — on (session, name),
    or on the (branch, cwd) fallback that a spawn into the caller's own
    worktree hits by construction — and gets that live pid stamped onto it.

    That is the duplicate FACTORY. The dedup gate in `_resolve_one` only
    cleans up afterwards: on the next poll one of the two windows is re-minted
    and silently changes identity, detaching pid-keyed UI state and orphaning
    the `spawned_by` breadcrumb that `report()` routes on.
    """
    mocker.patch("periscope.pids._stamp_pid")
    mocker.patch("periscope.pids.mint_pid", side_effect=[f"fresh{i:03x}" for i in range(10)])
    from periscope import store as _store

    now = int(time.time())
    _store._STATE["windows"] = {
        "beef0001": {
            "last_seen": {"session": "periscope", "name": "claude", "branch": "main", "cwd": "/repo", "ts": now},
            "linked_pr": 1234,
        },
    }
    windows = [
        # Brand-new spawn, not yet stamped, sharing the caller's worktree.
        {
            "session": "periscope",
            "index": 1,
            "name": "claude",
            "branch": "main",
            "cwd": "/repo",
            "pid_raw": "",
            "window_id": "@20",
        },
        # The live window that actually owns livepid0.
        {
            "session": "periscope",
            "index": 2,
            "name": "claude",
            "branch": "main",
            "cwd": "/repo",
            "pid_raw": "beef0001",
            "window_id": "@21",
        },
    ]
    resolve_pids(windows)
    assert windows[1]["pid"] == "beef0001", f"live window lost its identity to a rebind steal: {windows[1]['pid']}"
    assert windows[0]["pid"] != "beef0001"


def test_resolve_migrates_legacy_pane_track_row(clean_state, fresh_activity_db, mocker):
    """A %-keyed pane_tracks row (pre-re-key) converts to the window's pid on
    first sight; the % row is deleted."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids

    activity.set_pane_track("%30", "tk_x")
    pids._TRACKS_MAINTAINED = False
    w = _mkwin(pane_id="%30", window_id="@30", pid_raw="feed0001")
    resolve_pids([w], full_roster=True)
    assert activity.get_pane_track("feed0001") == "tk_x"
    assert activity.get_pane_track("%30") is None


def test_resolve_migration_never_clobbers_pid_row(clean_state, fresh_activity_db, mocker):
    """A pid-keyed row wins over a legacy % row for the same window — a user
    move made after the re-key must not be undone by stale legacy data."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids

    activity.set_pane_track("%31", "tk_old")
    activity.set_pane_track("feed0002", "tk_new")
    pids._TRACKS_MAINTAINED = False
    w = _mkwin(pane_id="%31", window_id="@31", pid_raw="feed0002")
    resolve_pids([w], full_roster=True)
    assert activity.get_pane_track("feed0002") == "tk_new"
    assert activity.get_pane_track("%31") is None  # legacy row still cleaned


def test_prune_gated_on_completed_resolve(clean_state, fresh_activity_db, mocker):
    """The prune runs once, from a completed full-roster pass, and drops the
    rows of pids that state.json does not have."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids

    activity.set_pane_track("feed0003", "tk_live")
    activity.set_pane_track("dead0004", "tk_dead")
    pids._TRACKS_MAINTAINED = False
    w = _mkwin(pane_id="%32", window_id="@32", pid_raw="feed0003")
    resolve_pids([w], full_roster=True)
    assert activity.get_pane_track("feed0003") == "tk_live"
    assert activity.get_pane_track("dead0004") is None
    # One-shot: the pass above completed, so a later full-roster pass must NOT
    # prune again — a pid absent from that pass (pane closed mid-boot, tmux
    # blip) keeps its tag until the next boot's first full pass.
    assert pids._TRACKS_MAINTAINED is True
    activity.set_pane_track("dead0005", "tk_late")
    resolve_pids([w], full_roster=True)
    assert activity.get_pane_track("dead0005") == "tk_late"


def test_maintenance_never_runs_on_partial_pass(clean_state, fresh_activity_db, mocker):
    """resolve_pids is also called with SINGLE windows (channels.py:311,
    routes/pane.py:70, routes/auto_rename.py:119). If one of those lands
    before the first full poll, pids it did not see may not be in state.json
    yet, and the prune would delete their rows — the mass-deletion class the
    conftest documents as real data loss. Maintenance requires full_roster=True."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids

    activity.set_pane_track("feed0005", "tk_a")
    activity.set_pane_track("feed0006", "tk_b")
    pids._TRACKS_MAINTAINED = False
    w = _mkwin(pane_id="%33", window_id="@33", pid_raw="feed0005")
    resolve_pids([w])  # default: partial pass
    assert activity.get_pane_track("feed0006") == "tk_b"  # untouched
    assert pids._TRACKS_MAINTAINED is False


def test_identity_merge_scenario_end_to_end(clean_state, fresh_activity_db, mocker):
    """The 2026-08-05 incident: two same-worktree panes; a restart rotates
    pane ids AND tmux session names. sid-carrying entries must reattach to the
    right windows and track tags must survive the pane-id rotation."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids

    # Before: two panes in one worktree, distinct sids, one in a goal track.
    hub = _mkwin(
        session="periscope", index=1, name="pit-architecture", branch="spike", cwd="/wt", pane_id="%50", window_id="@50"
    )
    impl = _mkwin(
        session="periscope", index=2, name="pit-optimization", branch="spike", cwd="/wt", pane_id="%51", window_id="@51"
    )
    resolve_pids(
        [hub, impl],
        session_hints={"%50": {"sid": "sid-hub", "resume": None}, "%51": {"sid": "sid-impl", "resume": None}},
    )
    hub_pid, impl_pid = hub["pid"], impl["pid"]
    assert hub_pid != impl_pid
    activity.set_pane_track(hub_pid, "tk_pit")

    # Restart: unstamped windows, rotated pane ids, new session name, and the
    # IMPL window enumerates first (the order that used to misassign — both
    # windows share (branch, cwd), so the occupancy passes can't tell them
    # apart; only the sid can).
    pids._TRACKS_MAINTAINED = False
    hub2 = _mkwin(session="resumes", index=1, name="claude", branch="spike", cwd="/wt", pane_id="%60", window_id="@60")
    impl2 = _mkwin(session="resumes", index=2, name="claude", branch="spike", cwd="/wt", pane_id="%61", window_id="@61")
    resolve_pids(
        [impl2, hub2],
        session_hints={"%60": {"sid": "sid-hub", "resume": None}, "%61": {"sid": "sid-impl", "resume": None}},
        full_roster=True,
    )

    assert hub2["pid"] == hub_pid  # identity survived by sid, not order
    assert impl2["pid"] == impl_pid
    # The full-roster maintenance pass ran: state.json has the hub's pid, so
    # prune keeps its tag, and the impl pane — never tagged — must not have
    # grown one.
    assert activity.get_pane_track(hub_pid) == "tk_pit"  # tag keyed on pid
    assert activity.get_pane_track(impl_pid) is None
    assert pids._TRACKS_MAINTAINED is True


# --- tmux restart: a window comes back before its Claude does -------------------


@pytest.fixture
def prod(monkeypatch):
    from periscope import config

    monkeypatch.setattr(config, "PORT", config.PROD_PORT)


@pytest.mark.parametrize("hint", [{"sid": "sid-A", "resume": None}, {"sid": None, "resume": "sid-A"}])
def test_restored_window_takes_back_its_pid_once_its_claude_starts(clean_state, mocker, prod, hint):
    """The poll that lists it first finds no session, mints a pid and stamps it."""
    stamp = mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    start = int(time.time()) - 5
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600, linked_pr=9609)}
    w = _mkwin(cwd="/wt")
    resolve_pids([w], server_start=start)
    minted = w["pid"]
    assert minted != "aaaa1111"

    w = _mkwin(cwd="/wt", pid_raw=minted)
    resolve_pids([w], session_hints={"%1": hint}, server_start=start)
    assert w["pid"] == "aaaa1111"
    stamp.assert_called_with("@1", "aaaa1111")


def test_spawn_stamp_is_not_undone_by_the_pid_a_poll_minted(clean_state, mocker, prod):
    """A poll mints A for a new window, its Claude starts, then the spawn stamps
    B. A's record has the session, but it is from this tmux server."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    now = int(time.time())
    start = now - 3600
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", now - 2)}
    w = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    resolve_pids([w], session_hints={"%1": {"sid": "sid-A", "resume": None}}, server_start=start)
    assert w["pid"] == "bbbb2222"


@pytest.mark.parametrize(
    "fresh",
    [
        pytest.param({"linked_linear": "THI-1"}, id="has a ticket"),
        pytest.param(_record("sid-B", 0), id="ran another session"),
    ],
)
def test_a_pid_in_use_is_not_given_up_for_an_older_one(clean_state, mocker, prod, fresh):
    """The session of an older pid can come to a window by hand (/resume)."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    start = int(time.time()) - 60
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600), "bbbb2222": fresh}
    w = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    resolve_pids([w], session_hints={"%1": {"sid": "sid-A", "resume": None}}, server_start=start)
    assert w["pid"] == "bbbb2222"


@pytest.mark.parametrize("stamp", ["acked_at", "completed_at"])
def test_a_stamp_periscope_sets_itself_does_not_keep_the_minted_pid(clean_state, mocker, prod, stamp):
    """Opening a restored pane stamps acked_at, and a poll stamps completed_at."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    start = int(time.time()) - 60
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600), "bbbb2222": {stamp: start + 10}}
    w = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    resolve_pids([w], session_hints={"%1": {"sid": "sid-A", "resume": None}}, server_start=start)
    assert w["pid"] == "aaaa1111"


def test_a_single_pane_route_takes_the_pid_back_too(clean_state, mocker, prod):
    """/api/pane polls the open pane with a row it builds itself, and can be
    first to see the session."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import pids, session_status, store

    start = int(time.time()) - 60
    mocker.patch("periscope.pids.panes_snapshot", return_value=[{"start_time": str(start)}])
    mocker.patch.object(session_status, "pane_resume_ids", return_value={})
    mocker.patch.object(session_status, "live_session_id_for_pane", return_value="sid-A")
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600), "bbbb2222": {}}
    w = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    pids._attach_git_then_resolve_pids([w])
    assert w["pid"] == "aaaa1111"


def test_dev_never_takes_a_pid_back(clean_state, mocker, monkeypatch):
    """Dev shares prod's tmux, and its records are as old as its last run."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import config, store

    monkeypatch.setattr(config, "PORT", config.DEV_PORT)
    start = int(time.time()) - 60
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600)}
    w = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    resolve_pids([w], session_hints={"%1": {"sid": "sid-A", "resume": None}}, server_start=start)
    assert w["pid"] == "bbbb2222"


def test_restored_window_never_takes_a_pid_another_window_wears(clean_state, mocker, prod):
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    start = int(time.time()) - 5
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600)}
    first = _mkwin(cwd="/wt", pid_raw="bbbb2222")
    wearer = _mkwin(index=2, pane_id="%2", window_id="@2", pid_raw="aaaa1111")
    resolve_pids([first, wearer], session_hints={"%1": {"sid": "sid-A", "resume": None}}, server_start=start)
    assert (first["pid"], wearer["pid"]) == ("bbbb2222", "aaaa1111")


@pytest.mark.parametrize("hint", [{"sid": "sid-A", "resume": None}, {"sid": None, "resume": "sid-A"}])
def test_a_session_with_several_records_rebinds_to_the_one_seen_last(clean_state, mocker, hint):
    """A spawn leaves two: the pid a poll minted, then the one the spawn stamped."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import store

    now = int(time.time())
    store._STATE["windows"] = {
        "aaaa1111": _record("sid-A", now - 9000),
        "bbbb2222": _record("sid-A", now - 5000, linked_pr=9609),
        "cccc3333": _record("sid-A", now - 8000),
    }
    w = _mkwin(cwd="/wt")
    resolve_pids([w], session_hints={"%1": hint})
    assert w["pid"] == "bbbb2222"


def test_rail_group_survives_a_first_pass_in_the_middle_of_a_restore(clean_state, fresh_activity_db, mocker):
    """The first full-roster pass after a tmux restart can see one scratch window."""
    mocker.patch("periscope.pids._stamp_pid")
    from periscope import activity, pids, store

    start = int(time.time()) - 5
    store._STATE["windows"] = {"aaaa1111": _record("sid-A", start - 3600)}
    activity.set_pane_track("aaaa1111", "tk_goal")
    activity.set_pane_track("dead0001", "tk_goal")
    pids._TRACKS_MAINTAINED = False
    resolve_pids([_mkwin(session="0", pane_id="%0", window_id="@0")], full_roster=True, server_start=start)
    assert activity.get_pane_track("aaaa1111") == "tk_goal"
    assert activity.get_pane_track("dead0001") is None  # state.json has no such pid


# --- window_by_pid (moved from channels._resolve_window_by_pid) ---------------


def test_window_by_pid_matches_stamped_handle(mocker):
    from periscope import pids

    rows = [
        {"session": "s", "index": 2, "name": "w", "cwd": "/x", "pane_id": "%7", "pid_raw": "abcd1234"},
    ]
    mocker.patch.object(pids, "list_windows", return_value=rows)

    def _attach(ws, **kw):
        for w in ws:
            w["pid"] = w.pop("pid_raw")

    mocker.patch.object(pids, "_attach_git_then_resolve_pids", side_effect=_attach)

    pid, pane_id, window = pids.window_by_pid("abcd1234")
    assert pid == "abcd1234"
    assert pane_id == "%7"
    assert window["session"] == "s" and window["index"] == 2


def test_window_by_pid_miss_returns_empty(mocker):
    from periscope import pids

    mocker.patch.object(
        pids, "list_windows", return_value=[{"session": "s", "index": 2, "pane_id": "%7", "pid_raw": "other"}]
    )
    mocker.patch.object(pids, "_attach_git_then_resolve_pids")
    assert pids.window_by_pid("abcd1234") == ("", "", {})


def test_window_by_pid_empty_handle_returns_empty(mocker):
    from periscope import pids

    listed = mocker.patch.object(pids, "list_windows")
    assert pids.window_by_pid("") == ("", "", {})
    listed.assert_not_called()


def test_window_by_pid_falls_back_to_pane_id(mocker):
    """A pid can change under a live pane (re-mint, or a rebind that misses
    after a tmux restart). The observed shape was always the same: spawn
    returned a pid, minutes later send_to said "no live window" while the pane
    was alive at the SAME pane_id. Callers hold that pane_id, so it must work
    as a handle — one session read the dead handle as death and respawned a
    duplicate worker onto the live task."""
    from periscope import pids

    rows = [{"session": "s", "index": 1, "name": "w", "cwd": "/a", "pane_id": "%106", "pid_raw": "e42b3b40"}]
    mocker.patch.object(pids, "list_windows", return_value=rows)
    mocker.patch.object(
        pids, "_attach_git_then_resolve_pids", side_effect=lambda ws, **kw: [w.update(pid=w["pid_raw"]) for w in ws]
    )

    # The stale spawn-time pid no longer resolves...
    assert pids.window_by_pid("3dc7686a") == ("", "", {})
    # ...but the pane id the caller still holds does.
    pid, pane_id, _w = pids.window_by_pid("%106")
    assert (pid, pane_id) == ("e42b3b40", "%106")


def test_channels_still_resolves_through_window_by_pid():
    # The MCP tools (and the tests that patch it there) use the old name.
    from periscope import channels, pids

    assert channels._resolve_window_by_pid is pids.window_by_pid


def test_stamped_pids_are_the_ids_the_windows_wear():
    from periscope.pids import stamped_pids

    windows = [_mkwin(pid_raw="aaaa1111"), _mkwin(pid_raw=" bbbb2222\n"), _mkwin(pid_raw=""), _mkwin(pid_raw="%5")]
    assert stamped_pids(windows) == {"aaaa1111", "bbbb2222"}
