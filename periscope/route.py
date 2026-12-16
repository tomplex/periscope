"""Account routing without the server, for the Raycast companion.

`python -m periscope.route [--account ID] [--model M] [--effort E]` prints where a new Claude should start,
with each account's plan usage.

Accounts are the ~/.claude and ~/.claude-* config directories, as the Raycast extension finds them, not
state.json's registry; the header pins are not read. Usage is Headroom's, read once per run as the server
reads it (periscope.usage), so the same rules apply. An account Headroom does not list, or every account
while Headroom is not running, reads as no data.
"""

import argparse
import json
import sys
import time
from pathlib import Path

from periscope import config, launch_policy, usage


def accounts(home: Path) -> dict[str, str]:
    """Account id -> CLAUDE_CONFIG_DIR, "" for the default login. `~/.claude-b` is id `b`, as in the registry."""
    found = {"default": ""}
    for d in sorted(home.glob(".claude-*")):
        if (d / ".claude.json").exists():
            found[d.name.removeprefix(".claude-")] = str(d)
    return found


def plan_usage(accts: dict[str, str], now: float) -> dict:
    """Each account's usage from Headroom; no data for any account when it does not answer."""
    try:
        claude = usage.read_headroom()["claude"]
    except Exception:
        claude = {}
    return usage.readings(claude, accts, now)


def route(argv: list[str], home: Path, now: float) -> dict:
    p = argparse.ArgumentParser(prog="python -m periscope.route")
    p.add_argument("--account")
    p.add_argument("--model")
    p.add_argument("--effort")
    args = p.parse_args(argv)
    accts = accounts(home)
    plan = plan_usage(accts, now)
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
