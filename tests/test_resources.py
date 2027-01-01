"""resources: footprint and CPU per group. Everything except the smoke tests
runs on fake snapshots and fake rusage readings."""

import contextlib
import copy
import ctypes
import errno
import os
import subprocess
import sys
import threading

import pytest

from periscope import resources

# ── the real system calls ────────────────────────────────────────────────


def test_read_measures_this_process():
    r = resources._read(os.getpid())
    assert r.footprint > 0
    assert r.own_ns > 0
    assert 0 < r.start <= resources._now()


def test_read_counts_reaped_children():
    # A child that burned 0.2 s of CPU and was reaped shows up in our total:
    # rusage_info_v1's child_* fields are where D4's reaped CPU comes from.
    before = resources._read(os.getpid()).children_ns
    burn = "import time\nt = time.process_time()\nwhile time.process_time() - t < 0.2: pass"
    subprocess.run([sys.executable, "-c", burn], check=True)
    assert resources._read(os.getpid()).children_ns - before >= 150_000_000


def test_read_gone_pid_is_none():
    assert resources._read(99_999_999) is None


def test_probe_distinguishes_unreadable_from_gone():
    assert resources._probe(1) is resources._UNREADABLE
    assert resources._probe(99_999_999) is None


def test_footprint_mb_of_this_process():
    assert resources.footprint_mb(os.getpid()) > 0


def test_machine_reads_the_kernel():
    m = resources.machine()
    assert set(m) == {"load1", "ram_mb", "swap_used_mb", "swap_total_mb", "mem_free_pct"}
    assert m["ram_mb"] > 1024
    assert 0 <= m["swap_used_mb"] <= m["swap_total_mb"]
    assert 0 <= m["mem_free_pct"] <= 100


def test_responsible_pid_of_this_process_is_a_pid():
    assert resources._responsible(os.getpid()) > 0


def test_name_of_this_process_is_a_nonempty_str():
    name = resources._name(os.getpid())
    assert isinstance(name, str)
    assert name


# ── group assignment ─────────────────────────────────────────────────────

from periscope.agent_processes import ProcessInfo

SERVER = os.getpid()


def _proc(pid, ppid, exe="/bin/zsh", argv=None):
    return ProcessInfo(pid=pid, ppid=ppid, started_at=0, exe=exe, argv=argv if argv is not None else exe, state="S")


def _snapshot():
    return {
        p.pid: p
        for p in (
            _proc(1, 0, "/sbin/launchd"),
            _proc(SERVER, 1, "/usr/bin/python3"),
            _proc(900, SERVER, "/opt/homebrew/bin/tmux"),  # control-mode client
            _proc(500, 1, "/Applications/Periscope.app/Contents/MacOS/periscope-app"),
            _proc(600, 1, "/System/Library/.../com.apple.WebKit.WebContent"),
            _proc(100, 1, "/bin/zsh"),  # pane %1's root
            _proc(101, 100, "/opt/homebrew/bin/claude"),
            _proc(102, 101, "/usr/local/bin/node"),  # a tool child
            _proc(200, 1, "/bin/zsh"),  # pane %2's root
            _proc(700, 1, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        )
    }


def test_assign_puts_every_process_in_one_group(monkeypatch):
    monkeypatch.setattr(resources, "_responsible", {600: 500}.get)
    monkeypatch.setattr(resources, "_name", lambda pid: {500: "periscope-app"}.get(pid, ""))
    named, per_pane = resources._assign(_snapshot(), {"%1": 100, "%2": 200})
    assert named["server"] == {SERVER, 900}
    assert named["webview"] == {500, 600}  # the WebContent by responsible pid, not by parent
    assert per_pane == {"%1": {100, 101, 102}, "%2": {200}}
    assert named["panes"] == {100, 101, 102, 200}
    assert named["elsewhere"] == {1, 700}


def test_assign_counts_a_server_inside_a_pane_once(monkeypatch):
    # Periscope run from pane %1's shell: the server claims its subtree first.
    monkeypatch.setattr(resources, "_responsible", {600: 500}.get)
    monkeypatch.setattr(resources, "_name", lambda pid: {500: "periscope-app"}.get(pid, ""))
    snapshot = _snapshot() | {SERVER: _proc(SERVER, 100, "/usr/bin/python3")}
    named, per_pane = resources._assign(snapshot, {"%1": 100, "%2": 200})
    assert named["server"] == {SERVER, 900}
    assert per_pane["%1"] == {100, 101, 102}
    assert sum(len(pids) for pids in named.values()) == len(snapshot)


def test_assign_without_the_app_has_no_webview(monkeypatch):
    monkeypatch.setattr(resources, "_responsible", lambda pid: pid)
    monkeypatch.setattr(resources, "_name", lambda pid: "")
    snap = {pid: p for pid, p in _snapshot().items() if pid != 500}
    named, _ = resources._assign(snap, {"%1": 100})
    assert "webview" not in named
    assert 600 in named["elsewhere"]


# ── CPU accounting (spec D4, D5) ─────────────────────────────────────────

S = 1_000_000_000  # one second in ns


def _sample(at, *procs):
    """A tick's sample of (pid, start, own_ns, children_ns, ppid) processes."""
    return resources._Sample(
        at, {pid: resources._Proc(start, own, kids, ppid) for pid, start, own, kids, ppid in procs}
    )


def _cpu(prev, cur, pids):
    return resources._cpu_pcts(prev, cur, {"g": pids})["g"]


def test_cpu_is_unknown_without_a_previous_sample():
    assert _cpu(None, _sample(S, (1, 0, S, 0, 0)), {1}) is None


def test_cpu_steady_process():
    assert _cpu(_sample(0, (1, 0, S, 0, 0)), _sample(S, (1, 0, S + S // 2, 0, 0)), {1}) == 50.0


def test_cpu_counts_the_whole_total_of_a_process_new_to_the_sample():
    # Started before the previous sample but missing from it (it started after
    # that tick's snapshot): none of its CPU was counted yet.
    assert _cpu(_sample(S), _sample(2 * S, (2, S // 2, S // 10, S // 10, 1)), {2}) == 20.0


def test_cpu_counts_a_reaped_child_once():
    # Child 2 had 0.3 s; it ran 0.1 s more and exited, and parent 1 reaped it:
    # the parent's children time gains the child's final 0.4 s.
    prev = _sample(0, (1, 0, S, 0, 0), (2, 0, 3 * S // 10, 0, 1))
    cur = _sample(S, (1, 0, S + S // 10, 4 * S // 10, 0))
    assert _cpu(prev, cur, {1, 2}) == 20.0


def test_cpu_counts_a_bash_tool_command_once(monkeypatch):
    # Claude 101 runs zsh 300 → pytest 301 (10 s so far). In a 2 s tick pytest
    # burns 1 s more and exits, zsh reaps it and exits, claude reaps zsh: 1 s
    # in 2 s on 10 cores.
    monkeypatch.setattr(resources, "_CORES", 10)
    prev = _sample(0, (100, 0, S, 0, 1), (101, 0, 20 * S, 0, 100), (300, 0, S // 100, 0, 101), (301, 0, 10 * S, 0, 300))
    cur = _sample(2 * S, (100, 0, S, 0, 1), (101, 0, 20 * S, S // 100 + 11 * S, 100))
    assert _cpu(prev, cur, {100, 101}) == 5.0


def test_cpu_charges_a_closed_panes_shell_to_its_reaper():
    # Pane %1 closes: tmux server 50 (elsewhere) reaps its shell 100 (2 s) and
    # gains it, plus 0.1 s of its own. The shell's claude 101 (30 s) was
    # orphaned to launchd, so the server never gains it.
    prev = _sample(0, (50, 0, S, 0, 1), (100, 0, 2 * S, 0, 50), (101, 0, 30 * S, 0, 100))
    cur = _sample(S, (50, 0, S + S // 10, 2 * S, 1))
    assert _cpu(prev, cur, {1, 50}) == 10.0


def test_cpu_steals_nothing_for_an_orphan_launchd_reaped():
    # Zsh 12 exits (reaped by 10); its child 13 (30 s) is orphaned to launchd
    # and exits. 13's chain reaches 10, which never gains it: that charge
    # floors 10's children time and leaves 20's 0.3 s alone.
    prev = _sample(0, (10, 0, S, 0, 1), (12, 0, S // 100, 0, 10), (13, 0, 30 * S, 0, 12), (20, 0, S, 0, 1))
    cur = _sample(S, (10, 0, S + S // 2, S // 100, 1), (20, 0, S + 3 * S // 10, 0, 1))
    assert _cpu(prev, cur, {10, 20}) == 80.0


def test_cpu_is_unknown_past_every_core_for_the_whole_interval():
    # Two seconds of CPU in one second on one core came from outside it.
    assert _cpu(_sample(0, (1, 0, 0, 0, 0)), _sample(S, (1, 0, 2 * S, 0, 0)), {1}) is None


def test_cpu_never_diffs_a_reused_pid_against_its_predecessor():
    # pid 1 exited (5 s, reaped by 9) and a new pid 1 started since.
    prev = _sample(S, (1, 0, 5 * S, 0, 9), (9, 0, S, 0, 0))
    cur = _sample(2 * S, (9, 0, S, 5 * S, 0), (1, S + S // 2, S // 10, 0, 9))
    assert _cpu(prev, cur, {1, 9}) == 10.0
    # Apart, each side must stand alone: matching on pid only would read the
    # new pid 1 as -4.9 s against its predecessor and leave 9 its whole +5 s.
    assert resources._cpu_pcts(prev, cur, {"a": {1}, "b": {9}}) == {"a": 10.0, "b": 0.0}


def test_cpu_is_a_share_of_every_core(monkeypatch):
    monkeypatch.setattr(resources, "_CORES", 10)
    # 2.5 cores busy for a second on a 10-core machine: a quarter of it.
    assert _cpu(_sample(0, (1, 0, 0, 0, 0)), _sample(S, (1, 0, 5 * S // 2, 0, 0)), {1}) == 25.0


def test_cpu_spans_a_slow_tick():
    # A loaded machine was measured at 3–28 s a tick.
    assert _cpu(_sample(0, (1, 0, S, 0, 0)), _sample(30 * S, (1, 0, 4 * S, 0, 0)), {1}) == 10.0


def test_cpu_treats_a_stale_previous_sample_as_missing():
    assert _cpu(_sample(0, (1, 0, S, 0, 0)), _sample(61 * S, (1, 0, 2 * S, 0, 0)), {1}) is None


# ── measure ──────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _no_live_resources(monkeypatch):
    """Overrides conftest's stub of the same name: these tests install their
    own fakes, and the smoke tests read the real test process."""
    monkeypatch.setattr(resources, "_prev", None)
    monkeypatch.setattr(resources, "_last", None)
    # One core, so the CPU cases read in whole-core terms.
    monkeypatch.setattr(resources, "_CORES", 1)


MACHINE = {"load1": 1.0, "ram_mb": 16384, "swap_used_mb": 0, "swap_total_mb": 0, "mem_free_pct": 50}
MB = 1 << 20


class _Clock:
    def __init__(self):
        self.t = 10 * S

    def __call__(self):
        return self.t


@pytest.fixture
def fake(monkeypatch):
    """A machine of _snapshot()'s processes, each 100 MB, CPU set per test."""
    clock = _Clock()
    cpu = dict.fromkeys(_snapshot(), 0)
    monkeypatch.setattr(resources, "_responsible", {600: 500}.get)
    monkeypatch.setattr(resources, "_name", lambda pid: {500: "periscope-app"}.get(pid, ""))
    monkeypatch.setattr(resources, "machine", lambda: MACHINE)
    monkeypatch.setattr(resources, "_now", clock)
    monkeypatch.setattr(
        resources, "_read", lambda pid: resources.Reading(100 * MB, cpu[pid], 0, 0) if pid in cpu else None
    )
    return clock, cpu


PANES = {"%1": 100, "%2": 200}


def test_measure_first_pass_has_memory_and_unknown_cpu(fake):
    m = resources.measure(_snapshot(), PANES)
    assert m.panes == {"%1": {"mem_mb": 300, "cpu_pct": None}, "%2": {"mem_mb": 100, "cpu_pct": None}}
    assert m.totals["server"] == {"mem_mb": 200, "cpu_pct": None}
    assert m.totals["webview"] == {"mem_mb": 200, "cpu_pct": None}
    assert m.totals["panes"] == {"mem_mb": 400, "cpu_pct": None}
    assert m.totals["elsewhere"] == {"mem_mb": 200, "cpu_pct": None}
    assert m.totals["machine"] == MACHINE


def test_measure_second_pass_has_cpu(fake):
    clock, cpu = fake
    resources.measure(_snapshot(), PANES)
    clock.t += S
    cpu[102] += S // 2  # the pane's tool child: half a core
    m = resources.measure(_snapshot(), PANES)
    assert m.panes["%1"]["cpu_pct"] == 50.0
    assert m.panes["%2"]["cpu_pct"] == 0.0
    assert m.totals["panes"]["cpu_pct"] == 50.0
    assert m.totals["server"]["cpu_pct"] == 0.0


def test_measure_within_half_a_second_returns_the_previous_measurement(fake):
    clock, _ = fake
    first = resources.measure(_snapshot(), PANES)
    clock.t += S // 10
    assert resources.measure(_snapshot(), PANES) is first


def test_measure_within_half_a_second_measures_a_new_pane(fake):
    clock, _ = fake
    resources.measure(_snapshot(), {"%1": 100})
    clock.t += S // 10
    assert resources.measure(_snapshot(), PANES).panes["%2"]["mem_mb"] == 100


def test_measure_within_half_a_second_reads_nothing(fake, monkeypatch):
    clock, _ = fake
    resources.measure(_snapshot(), PANES)
    monkeypatch.setattr(resources, "_read", lambda pid: pytest.fail("read inside the throttle"))
    clock.t += S // 10
    resources.measure(_snapshot(), PANES)


def test_measure_stamps_the_sample_when_it_reads(fake, monkeypatch):
    # Assigning groups took a second: the reads, and so the sample, come after.
    clock, cpu = fake
    resources.measure(_snapshot(), PANES)
    clock.t += S

    def slow_name(pid):
        if pid == 1:
            clock.t += S
        return {500: "periscope-app"}.get(pid, "")

    monkeypatch.setattr(resources, "_name", slow_name)
    cpu[102] += S  # one core for the two seconds since the first sample
    assert resources.measure(_snapshot(), PANES).panes["%1"]["cpu_pct"] == 50.0


def test_measure_skips_unreadable_processes(fake, monkeypatch):
    monkeypatch.setattr(resources, "_read", lambda pid: None if pid == 102 else resources.Reading(100 * MB, 0, 0, 0))
    assert resources.measure(_snapshot(), PANES).panes["%1"]["mem_mb"] == 200


def test_measure_without_the_app_sends_no_webview(fake):
    snapshot = {p: v for p, v in _snapshot().items() if p != 500}
    assert resources.measure(snapshot, PANES).totals["webview"] is None


def test_measure_is_none_when_the_snapshot_failed(fake):
    assert resources.measure(None, PANES) is None


def test_measure_from_two_threads_at_once(fake, monkeypatch):
    # Without the lock both callers compute and meet at the barrier; with it
    # the barrier times out alone and the second caller gets the first's result.
    barrier = threading.Barrier(2, timeout=0.5)
    computed = []

    def machine():
        computed.append(1)
        with contextlib.suppress(threading.BrokenBarrierError):
            barrier.wait()
        return MACHINE

    monkeypatch.setattr(resources, "machine", machine)
    out = []
    threads = [threading.Thread(target=lambda: out.append(resources.measure(_snapshot(), PANES))) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(computed) == 1
    assert out[0] is out[1]


def test_measure_leaves_no_state_when_a_pass_fails(fake, monkeypatch):
    resources.measure(_snapshot(), PANES)
    clock, _ = fake
    clock.t += S
    prev_before, last_before = copy.deepcopy(resources._prev), copy.deepcopy(resources._last)

    def boom():
        raise RuntimeError("boom")

    monkeypatch.setattr(resources, "machine", boom)
    with pytest.raises(RuntimeError):
        resources.measure(_snapshot(), PANES)
    assert resources._prev == prev_before
    assert resources._last == last_before


# ── in-pass reap consistency ─────────────────────────────────────────────


def _install_table(monkeypatch, table, *, unreadable=(), on_read=None):
    """Install a mutable {pid: Reading} table as `_read` (with optional EPERM pids)."""
    clock = _Clock()
    monkeypatch.setattr(resources, "_responsible", {600: 500}.get)
    monkeypatch.setattr(resources, "_name", lambda pid: {500: "periscope-app"}.get(pid, ""))
    monkeypatch.setattr(resources, "machine", lambda: MACHINE)
    monkeypatch.setattr(resources, "_now", clock)

    def read(pid):
        if on_read is not None:
            on_read(pid)
        if pid in unreadable:
            ctypes.set_errno(errno.EPERM)
            return None
        return table.get(pid)

    monkeypatch.setattr(resources, "_read", read)
    return clock


def test_measure_child_reaped_between_parent_and_child_reads(monkeypatch):
    # Child 102 (5 s lifetime) is reaped by parent 101 AFTER 101 was read and
    # BEFORE 102 is read. Without re-reading 101, tick 2 under-counts (floors
    # at 0) and tick 3 spikes by 5.2 s (past 1 core -> None).
    snap = _snapshot()
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    reap_armed = False

    def on_read(pid):
        nonlocal reap_armed
        if reap_armed and pid == 102:
            # 102 burned 0.2 s more and was reaped by 101 after 101 was read.
            reap_armed = False
            table.pop(102)
            table[101] = resources.Reading(100 * MB, 0, 5 * S + 2 * S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    reap_armed = True
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 20.0
    assert tick2.panes["%1"]["mem_mb"] == 200  # 100 + 101; 102 exited

    # Next tick (steady): no spike and no None from 102's lifetime CPU.
    snap_after = {pid: p for pid, p in snap.items() if pid != 102}
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_child_reaped_mid_pass_on_first_tick(monkeypatch):
    # Even with _prev=None, a long-running child reaped mid-pass must land in
    # its parent's reading on tick 1; otherwise tick 2 sees its whole lifetime.
    snap = _snapshot()
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    reap_armed = True

    def on_read(pid):
        nonlocal reap_armed
        if reap_armed and pid == 102:
            reap_armed = False
            table.pop(102)
            table[101] = resources.Reading(100 * MB, 0, 5 * S, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    tick1 = resources.measure(snap, PANES)
    assert tick1.panes["%1"]["cpu_pct"] is None

    snap_after = {pid: p for pid, p in snap.items() if pid != 102}
    clock.t += S
    tick2 = resources.measure(snap_after, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 0.0


def test_measure_child_born_and_reaped_within_one_tick(monkeypatch):
    # Child 102 is absent from _prev, appears in tick 2's snapshot, and is
    # reaped into 101 mid-pass. Its CPU lands on tick 2 rather than tick 3.
    snap_without = {pid: p for pid, p in _snapshot().items() if pid != 102}
    snap_with = _snapshot()
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap_without}
    reap_armed = False

    def on_read(pid):
        nonlocal reap_armed
        if reap_armed and pid == 102:
            reap_armed = False
            table.pop(102, None)
            table[101] = resources.Reading(100 * MB, 0, 4 * S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap_without, PANES)

    clock.t += S
    table[102] = resources.Reading(100 * MB, 4 * S // 10, 0, clock.t - S // 2)
    reap_armed = True
    tick2 = resources.measure(snap_with, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 40.0

    clock.t += S
    tick3 = resources.measure(snap_without, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_multi_level_reap_mid_pass(monkeypatch):
    # Chain 100 -> 101 (3 s) -> 102 (5 s): 100 and 101 are both read alive,
    # then 102 (+0.2 s) is reaped by 101 and 101 (+0.1 s) is reaped by 100
    # before 102 is read. Re-reading 101 sees it gone, drops it, and walks up
    # to re-read grandparent 100.
    snap = _snapshot()
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[101] = resources.Reading(100 * MB, 3 * S, 0, 0)
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    reap_armed = False

    def on_read(pid):
        nonlocal reap_armed
        if reap_armed and pid == 102:
            reap_armed = False
            table.pop(102)
            table.pop(101)
            table[100] = resources.Reading(100 * MB, 0, 8 * S + 3 * S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    reap_armed = True
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 30.0
    assert tick2.panes["%1"]["mem_mb"] == 100  # only 100 survives

    snap_after = {pid: p for pid, p in snap.items() if pid not in (101, 102)}
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_parent_and_child_both_vanish_under_unreadable_root(monkeypatch):
    # 1 (unreadable launchd) -> 200 -> 201: both 200 and 201 vanish mid-pass.
    # Walking up from 200 stops cleanly at unreadable pid 1.
    snap = _snapshot() | {201: _proc(201, 200, "/usr/bin/python3")}
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap if pid != 1}
    table[200] = resources.Reading(100 * MB, 2 * S, 0, 0)
    table[201] = resources.Reading(100 * MB, 3 * S, 0, 0)
    reap_armed = False

    def on_read(pid):
        nonlocal reap_armed
        if reap_armed and pid == 201:
            reap_armed = False
            table.pop(201)
            table.pop(200)

    clock = _install_table(monkeypatch, table, unreadable={1}, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    reap_armed = True
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%2"] == {"mem_mb": 0, "cpu_pct": 0.0}


def test_measure_vanished_ancestor_evicts_vanished_descendants_and_keeps_live_orphans(monkeypatch):
    # Tree 100 -> 101 (3 s) -> {102 (5 s), 103 (4 s), 104 (2 s)}:
    # Pass 1: 100, 101 read alive; 102 vanishes (+0.1 s into 101, marking 101
    # dirty); 103 and 104 are read alive (104 burns +0.2 s).
    # Before pass 2 re-reads 101: 103 (+0.1 s) is reaped by 101, and 101 (+0.1 s)
    # is reaped by 100 (100 gains 12.3 s), while 104 survives orphaned to launchd.
    # Evicting 101 must drop 103 (no double-count) and keep live orphan 104.
    snap = _snapshot() | {
        103: _proc(103, 101, "/usr/local/bin/node"),
        104: _proc(104, 101, "/usr/local/bin/node"),
    }
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[101] = resources.Reading(100 * MB, 3 * S, 0, 0)
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    table[103] = resources.Reading(100 * MB, 4 * S, 0, 0)
    table[104] = resources.Reading(100 * MB, 2 * S, 0, 0)
    phase = 0
    reads_of_101 = 0

    def on_read(pid):
        nonlocal reads_of_101
        if phase == 1:
            if pid == 101:
                reads_of_101 += 1
                if reads_of_101 == 2:
                    # Before 101's pass-2 re-read: 103 and 101 are reaped into 100; 104 stays alive.
                    table.pop(103, None)
                    table.pop(101, None)
                    table[100] = resources.Reading(100 * MB, 0, 12 * S + 3 * S // 10, 0)
            elif pid == 102 and 102 in table:
                table.pop(102)
            elif pid == 104 and 104 in table:
                table[104] = resources.Reading(100 * MB, 2 * S + 2 * S // 10, 0, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    # 0.3 s via 100 (102+103+101 deltas) + 0.2 s on live orphan 104 = 50.0%
    assert tick2.panes["%1"]["cpu_pct"] == 50.0
    assert tick2.panes["%1"]["mem_mb"] == 200  # 100 + surviving orphan 104

    # On tick 3, orphan 104 is now reparented to pid 1 (elsewhere); pane %1 has only 100.
    snap_after = {pid: p for pid, p in snap.items() if pid not in (101, 102, 103)} | {
        104: _proc(104, 1, "/usr/local/bin/node")
    }
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0
    assert tick3.totals["elsewhere"]["cpu_pct"] == 0.0


def test_measure_sibling_reaped_before_parent_reread_not_double_counted(monkeypatch):
    # Parent 101 has two children 102 (5 s) and 103 (4 s).
    # In pass 1, 102 vanishes (+0.1 s into 101) while 103 is read alive (+0.2 s).
    # Before 101 is re-read in pass 2, 103 is ALSO reaped by 101. Re-checking
    # 101's surviving direct children drops 103 so it isn't double-counted.
    snap = _snapshot() | {103: _proc(103, 101, "/usr/local/bin/node")}
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    table[103] = resources.Reading(100 * MB, 4 * S, 0, 0)
    phase = 0
    reads_of_101 = 0

    def on_read(pid):
        nonlocal reads_of_101
        if phase == 1:
            if pid == 101:
                reads_of_101 += 1
                if reads_of_101 == 2:
                    # Just before 101's re-read, sibling 103 is also reaped.
                    table.pop(103, None)
                    table[101] = resources.Reading(100 * MB, 0, 9 * S + 3 * S // 10, 0)
            elif pid == 102 and 102 in table:
                table.pop(102)
                table[101] = resources.Reading(100 * MB, 0, 5 * S + S // 10, 0)
            elif pid == 103 and 103 in table:
                table[103] = resources.Reading(100 * MB, 4 * S + 2 * S // 10, 0, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 30.0
    assert tick2.panes["%1"]["mem_mb"] == 200  # 100 + 101; both 102 and 103 exited

    snap_after = {pid: p for pid, p in snap.items() if pid not in (102, 103)}
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_sibling_reaped_after_parent_reread_triggers_another_reread(monkeypatch):
    # 101 -> {102 (5 s), 103 (4 s)}: 102 vanishes in pass 1 (+0.1 s into 101).
    # Pass 2 re-reads 101 while 103 is STILL alive (101 lacks 103's CPU), then
    # 103 (+0.3 s) is reaped by 101 right before 103's direct-child check.
    # next_dirty.add(101) must trigger a 3rd read of 101 to pick up 103's CPU.
    snap = _snapshot() | {103: _proc(103, 101, "/usr/local/bin/node")}
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    table[103] = resources.Reading(100 * MB, 4 * S, 0, 0)
    phase = 0
    reads_of_101 = 0
    reads_of_103 = 0

    def on_read(pid):
        nonlocal reads_of_101, reads_of_103
        if phase == 1:
            if pid == 101:
                reads_of_101 += 1
            elif pid == 102 and 102 in table:
                table.pop(102)
                table[101] = resources.Reading(100 * MB, 0, 5 * S + S // 10, 0)
            elif pid == 103:
                reads_of_103 += 1
                if reads_of_103 == 2:
                    # Reaped AFTER 101's 2nd read returned and BEFORE 103's check.
                    table.pop(103, None)
                    table[101] = resources.Reading(100 * MB, 0, 9 * S + 4 * S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    assert reads_of_101 == 3
    assert tick2.panes["%1"]["cpu_pct"] == 40.0
    assert tick2.panes["%1"]["mem_mb"] == 200

    snap_after = {pid: p for pid, p in snap.items() if pid not in (102, 103)}
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_sibling_eviction_cleans_up_vanished_grandchildren(monkeypatch):
    # 101 -> {102 (5 s, vanishes in pass 1), 103 (3 s) -> 104 (4 s)}:
    # 103 and 104 are both read alive in pass 1, then 104 (+0.1 s) is reaped by
    # 103 and 103 (+0.1 s) is reaped by 101 before 101's pass-2 re-read.
    # Evicting 103 must also drop grandchild 104 so 104 isn't double-counted.
    snap = _snapshot() | {
        103: _proc(103, 101, "/bin/zsh"),
        104: _proc(104, 103, "/usr/local/bin/node"),
    }
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    table[103] = resources.Reading(100 * MB, 3 * S, 0, 0)
    table[104] = resources.Reading(100 * MB, 4 * S, 0, 0)
    phase = 0
    reads_of_101 = 0

    def on_read(pid):
        nonlocal reads_of_101
        if phase == 1:
            if pid == 101:
                reads_of_101 += 1
                if reads_of_101 == 2:
                    table.pop(104, None)
                    table.pop(103, None)
                    table[101] = resources.Reading(100 * MB, 0, 12 * S + 3 * S // 10, 0)
            elif pid == 102 and 102 in table:
                table.pop(102)
                table[101] = resources.Reading(100 * MB, 0, 5 * S + S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 30.0
    assert tick2.panes["%1"]["mem_mb"] == 200  # 100 + 101; 102, 103, 104 all exited

    snap_after = {pid: p for pid, p in snap.items() if pid not in (102, 103, 104)}
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_live_sibling_keeps_pass1_reading_without_subtree_cascade(monkeypatch):
    # 101 -> {102 (5 s, vanishes in pass 1), 103 (survives) -> 104 (5 s)}:
    # Between pass 1 and pass 2, 103 reaps 104 (+0.2 s). Pass 2 re-checks 103
    # (still alive) and MUST keep 103's pass-1 reading (pre-reap) without
    # descending into 104: otherwise 104 would be double-counted on tick 2.
    snap = _snapshot() | {
        103: _proc(103, 101, "/bin/zsh"),
        104: _proc(104, 103, "/usr/local/bin/node"),
    }
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    table[104] = resources.Reading(100 * MB, 5 * S, 0, 0)
    phase = 0
    reads_of_101 = 0
    reads_of_104 = 0

    def on_read(pid):
        nonlocal reads_of_101, reads_of_104
        if phase == 1:
            if pid == 101:
                reads_of_101 += 1
                if reads_of_101 == 2:
                    # 103 reaps 104 after pass 1 read both 103 and 104 alive.
                    table.pop(104, None)
                    table[103] = resources.Reading(100 * MB, 0, 5 * S + 2 * S // 10, 0)
            elif pid == 102 and 102 in table:
                table.pop(102)
                table[101] = resources.Reading(100 * MB, 0, 5 * S + S // 10, 0)
            elif pid == 104:
                reads_of_104 += 1

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    assert reads_of_104 == 1  # no cascade into 103's subtree
    assert tick2.panes["%1"]["cpu_pct"] == 10.0  # 102's delta; 104 not double-counted

    # On tick 3, 104 is absent and 103 holds 104's final 5.2 s -> exact 0.2 s delta.
    snap_after = {pid: p for pid, p in snap.items() if pid not in (102, 104)}
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 20.0


def test_measure_unreadable_setuid_intermediate_no_reread_and_no_double_count(monkeypatch):
    # Terminal app 700 (readable) -> setuid /usr/bin/login (EPERM) -> zsh (readable),
    # with two tabs (701->702 and 703->704).
    # 1) On a steady tick, EPERM intermediates must NOT dirty 700 (zero extra reads).
    # 2) If tab 1 closes in pass 1 (dirtying 700) and tab 2 closes (704 -> 703 -> 700)
    #    before 700's pass-2 re-read, checking through vanished EPERM child 703 must
    #    evict 704 so 704 isn't double-counted alongside 700's children_ns.
    snap = _snapshot() | {
        701: _proc(701, 700, "/usr/bin/login"),
        702: _proc(702, 701, "/bin/zsh"),
        703: _proc(703, 700, "/usr/bin/login"),
        704: _proc(704, 703, "/bin/zsh"),
    }
    unreadable = {1, 701, 703}
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap if pid not in unreadable}
    table[702] = resources.Reading(100 * MB, 2 * S // 10, 0, 0)
    calls: list[int] = []
    phase = 0
    reads_of_700 = 0

    def on_read(pid):
        nonlocal reads_of_700
        calls.append(pid)
        if phase == 1:
            if pid == 700:
                reads_of_700 += 1
                if reads_of_700 == 2:
                    # Before 700's pass-2 re-read, tab 2 (704 -> 703 -> 700) also closes.
                    unreadable.discard(703)
                    table.pop(704, None)
                    table[700] = resources.Reading(100 * MB, 0, 8 * S // 10, 0)
            elif pid == 701 and 701 in unreadable:
                # Tab 1 closes in pass 1 after 700 was read.
                unreadable.discard(701)
                table.pop(702, None)
                table[700] = resources.Reading(100 * MB, 0, 3 * S // 10, 0)
            elif pid == 704 and 704 not in table:
                pass
            elif pid == 704 and table[704].own_ns == 0:
                # 704 was born since tick 1 and burned 0.5 s before pass 1 reads it.
                table[704] = resources.Reading(100 * MB, 5 * S // 10, 0, 1)

    # Tick 1: steady with 704 not yet born; zero extra reads despite EPERM 701 & 703.
    snap_t1 = {pid: p for pid, p in snap.items() if pid != 704}
    clock = _install_table(monkeypatch, table, unreadable=unreadable, on_read=on_read)
    resources.measure(snap_t1, PANES)
    assert len(calls) == len(snap_t1)

    # Tick 2: 704 (0.5 s) exists in snapshot; tab 1 closes mid-pass 1 (702 had
    # 0.2 s on tick 1 -> 0.3 s on exit = +0.1 s, plus 0.2 s pre-existing because
    # unreadable 701 breaks prev.procs ancestor walk), and tab 2 (0.5 s) closes
    # before 700's pass-2 re-read. 704 must be evicted, not counted twice (0.5+0.5).
    calls.clear()
    table[704] = resources.Reading(100 * MB, 0, 0, 1)
    clock.t += S
    phase = 1
    tick2 = resources.measure(snap, PANES)
    # 700 gained 0.8 s total (0.3 s tab 1 + 0.5 s tab 2); 704 is evicted so 0.5 s is counted ONCE.
    assert tick2.totals["elsewhere"]["cpu_pct"] == 80.0
    assert tick2.totals["elsewhere"]["mem_mb"] == 100  # only 700 survives

    snap_after = {pid: p for pid, p in snap.items() if pid not in (701, 702, 703, 704)}
    phase = 2
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.totals["elsewhere"]["cpu_pct"] == 0.0


def test_measure_reads_parent_before_child_across_pid_wraparound(monkeypatch):
    # PID wraparound: child pid 50 appears BEFORE its parent pid 9000 in the
    # snapshot. Pass 1 must still read 9000 before 50 so a reap between them is
    # detected and reconciled rather than silently double-counted.
    snap = {
        1: _proc(1, 0, "/sbin/launchd"),
        50: _proc(50, 9000, "/usr/local/bin/node"),
        SERVER: _proc(SERVER, 1, "/usr/bin/python3"),
        9000: _proc(9000, 1, "/bin/zsh"),
    }
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[50] = resources.Reading(100 * MB, 5 * S, 0, 0)
    seen_order: list[int] = []
    reap_armed = False

    def on_read(pid):
        nonlocal reap_armed
        seen_order.append(pid)
        if reap_armed and pid == 50:
            reap_armed = False
            table.pop(50)
            table[9000] = resources.Reading(100 * MB, 0, 5 * S + 2 * S // 10, 0)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, {"%1": 9000})
    assert seen_order.index(9000) < seen_order.index(50)

    clock.t += S
    reap_armed = True
    tick2 = resources.measure(snap, {"%1": 9000})
    assert tick2.panes["%1"]["cpu_pct"] == 20.0

    snap_after = {pid: p for pid, p in snap.items() if pid != 50}
    clock.t += S
    tick3 = resources.measure(snap_after, {"%1": 9000})
    assert tick3.panes["%1"]["cpu_pct"] == 0.0


def test_measure_normal_reap_before_pass_and_minimal_rereads(monkeypatch):
    # 1) Steady pass with unreadable root processes (pid 1 + root daemon 2):
    #    zero extra _read calls beyond len(snapshot).
    # 2) Normal reap before snapshot (102 already absent from snapshot):
    #    zero extra _read calls and accurate CPU on both ticks.
    # 3) Child already reaped before pass 1, still listed in stale snapshot:
    #    only its parent (101) is re-read, not unrelated processes.
    snap = _snapshot() | {2: _proc(2, 1, "/usr/libexec/rootd")}
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap if pid not in (1, 2)}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    calls: list[int] = []

    clock = _install_table(monkeypatch, table, unreadable={1, 2}, on_read=calls.append)

    resources.measure(snap, PANES)
    assert len(calls) == len(snap)

    # Stale snapshot still lists 102, though 101 already reaped it before pass 1.
    calls.clear()
    table.pop(102)
    table[101] = resources.Reading(100 * MB, 0, 5 * S + 2 * S // 10, 0)
    clock.t += S
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 20.0
    assert calls.count(101) == 2  # initial + one re-read
    assert calls.count(200) == 1  # unrelated pane untouched
    assert calls.count(700) == 1  # unrelated process untouched

    # Next tick: 102 is gone from snapshot too; 101 burns 0.1 s more -> zero rereads.
    calls.clear()
    snap_after = {pid: p for pid, p in snap.items() if pid != 102}
    table[101] = resources.Reading(100 * MB, S // 10, 5 * S + 2 * S // 10, 0)
    clock.t += S
    tick3 = resources.measure(snap_after, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 10.0
    assert len(calls) == len(snap_after)


def test_measure_pid_reuse_mid_pass(monkeypatch):
    # Old 102 (start=0, 5 s) is reaped by 101 after 101 is read, and a brand-new
    # process (start=99, 0.1 s) immediately takes pid 102 before 102 is read.
    snap = _snapshot()
    table = {pid: resources.Reading(100 * MB, 0, 0, 0) for pid in snap}
    table[102] = resources.Reading(100 * MB, 5 * S, 0, 0)
    reuse_armed = False

    def on_read(pid):
        nonlocal reuse_armed
        if reuse_armed and pid == 102:
            reuse_armed = False
            table[101] = resources.Reading(100 * MB, 0, 5 * S + 2 * S // 10, 0)
            table[102] = resources.Reading(100 * MB, S // 10, 0, 99)

    clock = _install_table(monkeypatch, table, on_read=on_read)

    resources.measure(snap, PANES)

    clock.t += S
    reuse_armed = True
    tick2 = resources.measure(snap, PANES)
    assert tick2.panes["%1"]["cpu_pct"] == 30.0  # 0.2 s from old 102 + 0.1 s from new 102

    clock.t += S
    tick3 = resources.measure(snap, PANES)
    assert tick3.panes["%1"]["cpu_pct"] == 0.0
