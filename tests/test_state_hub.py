"""state_hub — the central compute + broadcast unit. Covers the kick contract
(must never raise from a thread when the loop is absent/closed — the bug that
broke every _tmux_mutate test) and the subscriber fan-out / drop-oldest."""

import asyncio
import contextlib
import json
import time

import pytest

from periscope import forks, state_hub, usage


@pytest.fixture(autouse=True)
def _reset_hub(monkeypatch):
    monkeypatch.setattr(forks, "_last_gap", None)
    state_hub._subscribers.clear()
    state_hub._last_blob = None
    state_hub._last_blob_at = 0.0
    state_hub._loop = None
    yield
    state_hub._subscribers.clear()
    state_hub._last_blob = None
    state_hub._last_blob_at = 0.0
    state_hub._loop = None


def test_kick_is_noop_without_loop():
    # _tmux_mutate fires this before the hub ever starts — must not raise.
    state_hub._loop = None
    state_hub.kick()


def test_kick_is_noop_on_closed_loop():
    # A prior test ran the lifespan, set _loop, then the loop closed. A late
    # kick() must swallow it rather than RuntimeError("Event loop is closed").
    loop = asyncio.new_event_loop()
    loop.close()
    state_hub._loop = loop
    state_hub.kick()


def test_subscribe_replays_last_blob():
    state_hub._last_blob = '{"hi":1}'
    q = state_hub.subscribe()
    assert q.get_nowait() == '{"hi":1}'


def test_broadcast_fans_out_and_caches():
    q1 = state_hub.subscribe()
    q2 = state_hub.subscribe()
    state_hub._broadcast("frame-a")
    assert q1.get_nowait() == "frame-a"
    assert q2.get_nowait() == "frame-a"
    assert state_hub._last_blob == "frame-a"


def test_broadcast_drops_oldest_for_slow_subscriber():
    # maxsize=1 + drop-oldest: a subscriber that never drains gets the newest
    # frame, never a stale backlog, and never blocks the loop.
    q = state_hub.subscribe()
    state_hub._broadcast("old")
    state_hub._broadcast("new")
    assert q.get_nowait() == "new"
    assert q.empty()


def test_run_loop_records_gaps_between_broadcasts_but_not_across_idle(monkeypatch, mocker):
    gaps = mocker.patch("periscope.state_hub.forks.record_gap")
    monkeypatch.setattr(state_hub, "_TICK_INTERVAL_S", 0.01)
    monkeypatch.setattr(state_hub, "_IDLE_POLL_S", 0.01)

    # Gaps, not builds: the loop records a gap only after the build's broadcast.
    async def until(n):
        while gaps.call_count < n:
            await asyncio.sleep(0.005)

    async def main():
        # The module's Event binds to the first loop that waits on it; give
        # this test's loop its own.
        monkeypatch.setattr(state_hub, "_wake", asyncio.Event())
        q = state_hub.subscribe()
        task = asyncio.create_task(state_hub._run_loop(asyncio.get_running_loop(), dict))
        await until(2)
        state_hub.unsubscribe(q)
        await asyncio.sleep(0.5)  # idle: nothing built, and no gap spans it
        state_hub.subscribe()
        await until(gaps.call_count + 1)
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    asyncio.run(asyncio.wait_for(main(), timeout=10))
    recorded = [c.args[0] for c in gaps.call_args_list]
    assert len(recorded) >= 3
    assert all(0 < g < 0.4 for g in recorded)


def test_run_loop_keeps_the_plan_usage_fresh_while_nobody_watches(monkeypatch):
    # An agent's launch with no dashboard open routes on the last reading.
    reads = []
    monkeypatch.setattr(usage, "_bg", lambda name, fn, *a: reads.append(name))

    async def scenario():
        monkeypatch.setattr(state_hub, "_wake", asyncio.Event())
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(state_hub._run_loop(asyncio.get_running_loop(), dict), timeout=0.05)

    asyncio.run(scenario())
    assert reads == ["headroom-usage"]


def test_last_windows_reads_the_last_blob():
    assert state_hub.last_windows() == []
    state_hub._last_blob = json.dumps({"windows": [{"pid": "a"}], "ts": 1})
    assert state_hub.last_windows() == [{"pid": "a"}]


def test_current_windows_reads_a_fresh_blob_with_no_tab_subscribed(mocker):
    # The last tab left a moment ago: the blob is as fresh as a tab's.
    build = mocker.patch("periscope.routes.state.build_state")
    state_hub._broadcast(json.dumps({"windows": [{"pid": "a"}]}))
    assert asyncio.run(state_hub.current_windows()) == [{"pid": "a"}]
    build.assert_not_called()


def test_current_windows_builds_fresh_when_a_tab_subscribes_again_after_an_idle_stretch(mocker):
    # The loop's first build after the idle stretch has not landed: the blob is from before it.
    mocker.patch("periscope.routes.state.build_state", return_value={"windows": [{"pid": "fresh"}]})
    state_hub._broadcast(json.dumps({"windows": [{"pid": "stale"}]}))
    state_hub._last_blob_at = time.monotonic() - 3600
    state_hub.subscribe()
    assert asyncio.run(state_hub.current_windows()) == [{"pid": "fresh"}]


@pytest.mark.parametrize(
    ("gap", "age", "pid"),
    [(None, 1.5, "blob"), (0.2, 1.5, "blob"), (None, 5, "fresh"), (7.0, 5, "blob"), (7.0, 15, "fresh")],
    ids=["no gap yet", "fast hub", "past two ticks", "slow builds", "past two slow gaps"],
)
def test_current_windows_trusts_a_blob_for_two_hub_gaps_and_at_least_two_ticks(monkeypatch, mocker, gap, age, pid):
    # With 6 s builds a broadcast lands every ~7 s: a blob 5 s old is the hub's latest, not a stale one.
    mocker.patch("periscope.routes.state.build_state", return_value={"windows": [{"pid": "fresh"}]})
    monkeypatch.setattr(forks, "_last_gap", gap)
    state_hub._broadcast(json.dumps({"windows": [{"pid": "blob"}]}))
    state_hub._last_blob_at = time.monotonic() - age
    state_hub.subscribe()
    assert asyncio.run(state_hub.current_windows()) == [{"pid": pid}]


def test_kick_during_build_triggers_immediate_follow_up_rebuild(monkeypatch):
    monkeypatch.setattr(state_hub, "_TICK_INTERVAL_S", 10.0)
    monkeypatch.setattr(state_hub, "_IDLE_POLL_S", 0.01)
    builds = 0

    def slow_build():
        nonlocal builds
        builds += 1
        if builds == 1:
            # Simulate a mutation kicking the hub while build #1 is in flight.
            state_hub.kick()
            time.sleep(0.02)
        return {"n": builds}

    async def main():
        loop = asyncio.get_running_loop()
        monkeypatch.setattr(state_hub, "_wake", asyncio.Event())
        monkeypatch.setattr(state_hub, "_loop", loop)
        q = state_hub.subscribe()
        task = asyncio.create_task(state_hub._run_loop(loop, slow_build))
        first = json.loads(await asyncio.wait_for(q.get(), timeout=1.0))
        second = json.loads(await asyncio.wait_for(q.get(), timeout=1.0))
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        return first, second

    first, second = asyncio.run(main())
    assert first == {"n": 1}
    assert second == {"n": 2}
