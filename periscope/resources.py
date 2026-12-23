"""Memory footprint and CPU per group: each pane, the periscope server, its
webview, and everything else on the machine.

Footprint (`phys_footprint`, Activity Monitor's Memory), not RSS: RSS leaves
out compressed and swapped pages, which is where a machine deep in swap keeps
most of its memory — the webview read 276 MB resident against 2.8 GB of
footprint. Read through libproc/libSystem with ctypes: ~3 µs a process, no
subprocess.
"""

from __future__ import annotations

import ctypes
import errno
import os
import threading
from collections.abc import Callable
from dataclasses import dataclass

from periscope.agent_processes import ProcessInfo, descendants

_u64 = ctypes.c_uint64
_RUSAGE_INFO_V1 = 1

# The Tauri shell's executable (src-tauri), matched by `_name`. Its WebKit
# helpers have launchd as their parent, so they're found by responsible pid.
_APP_NAME = "periscope-app"

# A previous sample older than this (a hub that idled with no subscribers)
# would average hours into one number; it counts as missing. Well past the
# slowest tick: a loaded machine was measured at 3–28 s a tick.
_STALE_NS = 60 * 1_000_000_000

# A delta over less than this reads noise (5 ms windows measured 0% for a
# server averaging 10%); a caller inside it with the same panes gets the previous measurement.
_MIN_INTERVAL_NS = 500_000_000

# CPU is a share of the whole machine: a group listed next to the others reads
# as a part of 100%, where per-core figures ran past it (2.25 cores = 225%).
_CORES = os.sysconf("SC_NPROCESSORS_ONLN")


class _RusageInfoV1(ctypes.Structure):
    # <sys/resource.h> rusage_info_v1: the v0 fields recycle.rs binds, plus
    # the CPU time of reaped children (144 bytes).
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (name, _u64)
        for name in (
            "user_time",
            "system_time",
            "pkg_idle_wkups",
            "interrupt_wkups",
            "pageins",
            "wired_size",
            "resident_size",
            "phys_footprint",
            "proc_start_abstime",
            "proc_exit_abstime",
            "child_user_time",
            "child_system_time",
            "child_pkg_idle_wkups",
            "child_interrupt_wkups",
            "child_pageins",
            "child_elapsed_abstime",
        )
    ]


class _Timebase(ctypes.Structure):
    _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]


class _SwapUsage(ctypes.Structure):
    # <sys/sysctl.h> struct xsw_usage
    _fields_ = [
        ("total", _u64),
        ("avail", _u64),
        ("used", _u64),
        ("pagesize", ctypes.c_uint32),
        ("encrypted", ctypes.c_int32),
    ]


_libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
_libproc.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
_libproc.proc_name.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
_libsystem = ctypes.CDLL("/usr/lib/libSystem.dylib")
_libsystem.responsibility_get_pid_responsible_for_pid.argtypes = [ctypes.c_int]
_libsystem.responsibility_get_pid_responsible_for_pid.restype = ctypes.c_int
_libsystem.mach_absolute_time.restype = _u64
_timebase = _Timebase()
_libsystem.mach_timebase_info(ctypes.byref(_timebase))
# rusage times are mach absolute units: 125/3 ns each on Apple silicon.
_NS_PER_TICK = _timebase.numer / _timebase.denom


@dataclass(frozen=True)
class Reading:
    footprint: int  # bytes
    own_ns: int  # CPU time, user + system
    children_ns: int  # its reaped children's CPU time
    start: int  # ns on _now()'s clock; (pid, start) is a process's identity


class _Unreadable:
    pass


# Sentinel for proc_pid_rusage returning EPERM (alive, owned by another user,
# e.g. launchd or setuid /usr/bin/login) as distinct from ESRCH (vanished).
_UNREADABLE = _Unreadable()


def _read(pid: int) -> Reading | None:
    """One process's rusage, or None when it is gone or not the user's
    (root-owned processes refuse)."""
    info = _RusageInfoV1()
    if _libproc.proc_pid_rusage(pid, _RUSAGE_INFO_V1, ctypes.byref(info)) != 0:
        return None
    return Reading(
        info.phys_footprint,
        int((info.user_time + info.system_time) * _NS_PER_TICK),
        int((info.child_user_time + info.child_system_time) * _NS_PER_TICK),
        int(info.proc_start_abstime * _NS_PER_TICK),
    )


def _probe(pid: int) -> Reading | _Unreadable | None:
    """`_read(pid)`, distinguishing EPERM (alive, another user) from ESRCH (gone)."""
    ctypes.set_errno(0)
    reading = _read(pid)
    if reading is not None:
        return reading
    return _UNREADABLE if ctypes.get_errno() == errno.EPERM else None


def _responsible(pid: int) -> int:
    """The pid macOS holds responsible for `pid`: for a WebKit helper, the app
    hosting the webview. A private libSystem call, like the shell's
    `_webProcessIdentifier`."""
    return _libsystem.responsibility_get_pid_responsible_for_pid(pid)


def _name(pid: int) -> str:
    """The process's name from the kernel (up to 32 characters) — `ps`'s comm
    column cuts it to 16, which loses "periscope-app"."""
    buf = ctypes.create_string_buffer(64)
    _libproc.proc_name(pid, buf, ctypes.sizeof(buf))
    return buf.value.decode(errors="replace")


def _now() -> int:
    """ns on the clock `proc_start_abstime` counts on."""
    return int(_libsystem.mach_absolute_time() * _NS_PER_TICK)


def footprint_mb(pid: int) -> int | None:
    reading = _read(pid)
    return None if reading is None else reading.footprint >> 20


def _sysctl(name: str, buf: ctypes.Structure | ctypes.c_int | ctypes.c_uint64) -> None:
    size = ctypes.c_size_t(ctypes.sizeof(buf))
    _libsystem.sysctlbyname(name.encode(), ctypes.byref(buf), ctypes.byref(size), None, ctypes.c_size_t(0))


def machine() -> dict:
    """Load, RAM, swap and free memory, straight from the kernel. RAM is the
    yardstick: footprints count compressed and swapped pages, so the groups can
    add up past it. mem_free_pct is the figure `memory_pressure` prints."""
    ram = ctypes.c_uint64()
    swap = _SwapUsage()
    level = ctypes.c_int()
    _sysctl("hw.memsize", ram)
    _sysctl("vm.swapusage", swap)
    _sysctl("kern.memorystatus_level", level)
    return {
        "load1": round(os.getloadavg()[0], 1),
        "ram_mb": ram.value >> 20,
        "swap_used_mb": swap.used >> 20,
        "swap_total_mb": swap.total >> 20,
        "mem_free_pct": level.value,
    }


def _assign(snapshot: dict[int, ProcessInfo], panes: dict[str, int]) -> tuple[dict[str, set[int]], dict[str, set[int]]]:
    """Every process in exactly one group: ({"server", "webview"?, "panes",
    "elsewhere"} → pids, pane_id → pids). Claimed in that order, so a process
    is never counted twice."""
    claimed: set[int] = set()

    def claim(pids: set[int]) -> set[int]:
        fresh = pids - claimed
        claimed.update(fresh)
        return fresh

    def subtree(root: int) -> set[int]:
        return {p.pid for p in descendants(root, snapshot)}

    named = {"server": claim(subtree(os.getpid()))}
    apps = {pid for pid in snapshot if _name(pid) == _APP_NAME}
    if apps:
        named["webview"] = claim(apps | {pid for pid in snapshot if _responsible(pid) in apps})
    per_pane = {pane_id: claim(subtree(root)) for pane_id, root in panes.items()}
    named["panes"] = set().union(*per_pane.values())
    named["elsewhere"] = set(snapshot) - claimed
    return named, per_pane


@dataclass(frozen=True)
class _Proc:
    start: int  # (pid, start) is its identity
    own_ns: int
    children_ns: int
    ppid: int  # from the snapshot


@dataclass(frozen=True)
class _Sample:
    at: int  # ns, _now()'s clock
    procs: dict[int, _Proc]  # pid → every readable process


def _cpu_pcts(prev: _Sample | None, cur: _Sample, groups: dict[str, set[int]]) -> dict[str, float | None]:
    """Each group's share of the machine's CPU since `prev` (100 = every core
    busy), or None with no usable previous sample.

    A process that vanished was reaped, and its whole CPU time reappears in
    its reaper's children time: its last total was counted already, so it
    comes off the children time of its nearest surviving ancestor. That
    floors at 0 per ancestor: an orphan launchd reaped never reaches it.
    A group past every core for the whole interval holds CPU from outside
    it: None."""
    if prev is None or cur.at - prev.at > _STALE_NS:
        return dict.fromkeys(groups)

    def alive(pid: int) -> bool:
        return pid in cur.procs and pid in prev.procs and cur.procs[pid].start == prev.procs[pid].start

    counted: dict[int, int] = {}  # surviving pid → its vanished descendants' last totals
    for pid, p in prev.procs.items():
        if alive(pid):
            continue
        ancestor = p.ppid
        while ancestor in prev.procs and not alive(ancestor):
            ancestor = prev.procs[ancestor].ppid
        if ancestor in prev.procs:  # else launchd or another unreadable process
            counted[ancestor] = counted.get(ancestor, 0) + p.own_ns + p.children_ns
    delta: dict[int, int] = {}
    for pid, c in cur.procs.items():
        if alive(pid):
            p = prev.procs[pid]
            delta[pid] = c.own_ns - p.own_ns + max(0, c.children_ns - p.children_ns - counted.get(pid, 0))
        else:  # none of it counted yet
            delta[pid] = c.own_ns + c.children_ns
    elapsed = cur.at - prev.at
    out: dict[str, float | None] = {}
    for key, pids in groups.items():
        ns = sum(delta.get(pid, 0) for pid in pids)
        out[key] = None if ns > elapsed * _CORES else round(ns / elapsed / _CORES * 100, 1)
    return out


def _read_order(snapshot: dict[int, ProcessInfo]) -> tuple[list[int], dict[int, list[int]]]:
    """Parent-before-child DFS order over `snapshot`, plus the child map.

    Reading every parent before its children prevents the double-count race
    where a child is read alive and then reaped before its parent is read
    (including across PID wraparound, where a child's pid is lower than its
    parent's). DFS keeps parent and child microseconds apart.
    """
    children: dict[int, list[int]] = {}
    roots: list[int] = []
    for pid, proc in snapshot.items():
        if proc.ppid in snapshot and proc.ppid != pid:
            children.setdefault(proc.ppid, []).append(pid)
        else:
            roots.append(pid)
    order: list[int] = []
    seen: set[int] = set()

    def walk(starts: list[int]) -> None:
        stack = list(reversed(starts))
        while stack:
            pid = stack.pop()
            if pid in seen:
                continue
            seen.add(pid)
            order.append(pid)
            if pid in children:
                stack.extend(reversed(children[pid]))

    walk(roots)
    if len(order) < len(snapshot):
        walk([pid for pid in snapshot if pid not in seen])
    return order, children


def _surviving_ancestor(pid: int, readings: dict[int, Reading], ppid_of: Callable[[int], int | None]) -> int | None:
    """Nearest ancestor of `pid` currently in `readings`, or None."""
    seen = {pid}
    ancestor = ppid_of(pid)
    while ancestor is not None and ancestor not in seen:
        if ancestor in readings:
            return ancestor
        seen.add(ancestor)
        ancestor = ppid_of(ancestor)
    return None


def _read_snapshot(snapshot: dict[int, ProcessInfo], prev: _Sample | None) -> dict[int, Reading]:
    """Read every readable process in `snapshot` consistently across in-pass reaps.

    If a child is reaped between its parent's read and its own, the parent's
    reading lacks the child's CPU while the child is absent: that tick floors
    the ancestor's children delta at 0, and the next tick sees the child's whole
    lifetime jump in with nothing left to subtract. Re-reading the nearest
    surviving ancestor of each vanished pid pulls the reaped CPU into this pass
    without re-reading the whole machine; re-checking that ancestor's surviving
    direct children prevents the re-read from double-counting a sibling reaped
    in between.
    """
    order, children = _read_order(snapshot)
    readings: dict[int, Reading] = {}
    unreadable: set[int] = set()
    for pid in order:
        res = _probe(pid)
        if isinstance(res, Reading):
            readings[pid] = res
        elif res is _UNREADABLE:
            unreadable.add(pid)

    def ppid_snap(pid: int) -> int | None:
        return snapshot[pid].ppid if pid in snapshot else None

    def ppid_prev(pid: int) -> int | None:
        return prev.procs[pid].ppid if prev is not None and pid in prev.procs else None

    def apply(pid: int, fresh: Reading | _Unreadable | None) -> None:
        if isinstance(fresh, Reading):
            readings[pid] = fresh
            unreadable.discard(pid)
        elif fresh is _UNREADABLE:
            readings.pop(pid, None)
            unreadable.add(pid)
        else:
            readings.pop(pid, None)
            unreadable.discard(pid)

    def evict(root: int, fresh: Reading | _Unreadable | None) -> None:
        """Apply a vanish/reuse update to `root`, then drop descendants that
        also vanished (they may have been reaped by `root` before it exited;
        leaving earlier readings would double-count them against `root`'s reaper).
        A descendant still alive with the same `start` (or still EPERM) was
        orphaned to launchd, not reaped."""
        apply(root, fresh)
        stack = list(children.get(root, ()))
        while stack:
            pid = stack.pop()
            if pid in unreadable:
                probe = _probe(pid)
                if probe is not _UNREADABLE:
                    apply(pid, probe)
                    stack.extend(children.get(pid, ()))
            elif (old := readings.get(pid)) is not None:
                probe = _probe(pid)
                if not isinstance(probe, Reading) or probe.start != old.start:
                    apply(pid, probe)
                    stack.extend(children.get(pid, ()))

    dirty: set[int] = set()
    for pid in snapshot:
        if (
            pid not in readings
            and pid not in unreadable
            and (anc := _surviving_ancestor(pid, readings, ppid_snap)) is not None
        ):
            dirty.add(anc)
    if prev is not None:
        for pid, p in prev.procs.items():
            if (pid in unreadable or (pid in readings and readings[pid].start != p.start)) and (
                anc := _surviving_ancestor(pid, readings, ppid_prev)
            ) is not None:
                dirty.add(anc)

    for _ in range(len(snapshot) + 1):
        if not dirty:
            break
        next_dirty: set[int] = set()
        for anc in [pid for pid in order if pid in dirty]:
            old = readings.get(anc)
            if old is None:
                continue
            fresh = _probe(anc)
            if not isinstance(fresh, Reading) or fresh.start != old.start:
                evict(anc, fresh)
                if (upper := _surviving_ancestor(anc, readings, ppid_snap)) is not None:
                    next_dirty.add(upper)
                continue
            readings[anc] = fresh
            # Re-reading `anc` moved its timestamp past surviving direct children
            # read in pass 1. Verify each is still alive; keep a live child's
            # pass-1 reading so it stays earlier than its own children (no cascade).
            for child in children.get(anc, ()):
                if child in dirty:
                    continue
                if child in unreadable:
                    c_fresh = _probe(child)
                    if c_fresh is not _UNREADABLE:
                        evict(child, c_fresh)
                        next_dirty.add(anc)
                elif (c_old := readings.get(child)) is not None:
                    c_fresh = _probe(child)
                    if not isinstance(c_fresh, Reading) or c_fresh.start != c_old.start:
                        evict(child, c_fresh)
                        next_dirty.add(anc)
        dirty = next_dirty
    return readings


@dataclass(frozen=True)
class Measurement:
    panes: dict[str, dict]  # pane_id → {mem_mb, cpu_pct}
    totals: dict  # server, webview (None without the app), panes, elsewhere: {mem_mb, cpu_pct}; machine


# build_state runs from the state hub, the REST fallback poll and other tabs at
# once; the lock makes each read-diff-write of _prev whole.
_lock = threading.Lock()
_prev: _Sample | None = None
_last: tuple[int, dict[str, int], Measurement] | None = None  # at, panes, measurement


def measure(snapshot: dict[int, ProcessInfo] | None, panes: dict[str, int]) -> Measurement | None:
    """Footprint and CPU for each pane (pane_id → its root pid, tmux's
    pane_pid) and every other group, over the tick's process snapshot. None
    when the snapshot failed: an empty tree would collapse every pane to its
    shell and read as real."""
    global _prev, _last
    if snapshot is None:
        return None
    with _lock:
        # Only for the same panes: a pane new to this tick would have no res.
        if _last is not None and _last[1] == panes and _now() - _last[0] < _MIN_INTERVAL_NS:
            return _last[2]
        named, per_pane = _assign(snapshot, panes)
        # Stamped here, not before _assign: the sample is when it was read.
        now = _now()
        readings = _read_snapshot(snapshot, _prev)
        cur = _Sample(
            now, {pid: _Proc(r.start, r.own_ns, r.children_ns, snapshot[pid].ppid) for pid, r in readings.items()}
        )
        groups = named | {f"pane:{pane_id}": pids for pane_id, pids in per_pane.items()}
        cpu = _cpu_pcts(_prev, cur, groups)

        def group(key: str) -> dict:
            mem = sum(readings[pid].footprint for pid in groups[key] if pid in readings)
            return {"mem_mb": mem >> 20, "cpu_pct": cpu[key]}

        totals: dict = {"webview": None} | {key: group(key) for key in named}
        totals["machine"] = machine()
        measurement = Measurement({pane_id: group(f"pane:{pane_id}") for pane_id in per_pane}, totals)
        _prev, _last = cur, (now, panes, measurement)
        return measurement
