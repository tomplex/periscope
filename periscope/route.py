"""Account routing without the server, for the Raycast companion.

`python -m periscope.route [--account ID] [--model M] [--effort E]` prints where a new Claude should start,
with each account's plan usage.

Accounts are the ~/.claude and ~/.claude-* config directories, as the Raycast extension finds them, not
state.json's registry; the header pins are not read. Usage is fetched here, not read from the server's
cache, and has no projections (those come from the server's sample history), so the session-pressure
rule never fires: routing is earliest-reset only.
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

from periscope import config, launch_policy, usage

CACHE = Path.home() / ".cache" / "periscope" / "route-usage.json"


def accounts(home: Path) -> dict[str, str]:
    """Account id -> CLAUDE_CONFIG_DIR, "" for the default login. `~/.claude-b` is id `b`, as in the registry."""
    found = {"default": ""}
    for d in sorted(home.glob(".claude-*")):
        if (d / ".claude.json").exists():
            found[d.name.removeprefix(".claude-")] = str(d)
    return found


def plan_usage(accts: dict[str, str], now: float, cache: Path = CACHE, fetch=usage.fetch_plan_usage) -> dict:
    """Each account's usage, refetched at the server's cadence: the endpoint 429s readily, and the menu bar
    asks every minute. A failed fetch keeps the last good usage and retries sooner."""
    try:
        entries = json.loads(cache.read_text())
    except (OSError, ValueError):
        entries = {}
    fetched = False
    for aid, config_dir in accts.items():
        entry = entries.get(aid) or {}
        ttl = usage.PLAN_USAGE_REFRESH_S if entry.get("ok") else usage.PLAN_USAGE_RETRY_S
        if now - entry.get("checked_at", 0) < ttl:
            continue
        got = fetch(config_dir)
        if got:
            got["fetched_at"] = int(now)
        entries[aid] = {"checked_at": now, "ok": bool(got), "usage": got or entry.get("usage")}
        fetched = True
    if fetched:
        # Atomic: a concurrent run reading a half-written file would drop every account's last good usage.
        cache.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(entries))
        os.replace(tmp, cache)
    return {aid: e["usage"] for aid, e in entries.items() if aid in accts and e.get("usage")}


def route(argv: list[str], home: Path, now: float, **usage_kw) -> dict:
    p = argparse.ArgumentParser(prog="python -m periscope.route")
    p.add_argument("--account")
    p.add_argument("--model")
    p.add_argument("--effort")
    args = p.parse_args(argv)
    accts = accounts(home)
    plan = plan_usage(accts, now, **usage_kw)
    inputs = launch_policy.LaunchInputs(
        accounts=tuple(accts),
        usage=plan,
        account_arg=args.account if args.account in accts else None,
        model_arg=args.model,
        account_pin=None,
        model_pin=None,
        now=now,
    )
    launch = launch_policy.choose(inputs)
    return {
        "account": launch.account,
        "config_dir": accts.get(launch.account, ""),
        "model": launch.model,
        "effort": config.effort_level(args.effort) or None,
        "reason": launch.reason,
        "usage": plan,
    }


if __name__ == "__main__":
    json.dump(route(sys.argv[1:], Path.home(), time.time()), sys.stdout)
