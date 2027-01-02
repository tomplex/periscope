"""The models the launcher offers for Antigravity and Codex, read from their CLIs.

agy lists one line per model AND effort level (`gemini-4-neon-high<TAB>Gemini
Neon (High)`), but takes the pair as `agy --model gemini-4-neon --effort high`.
So the lines are grouped into one entry per model, carrying its levels.
"""

import json
import os
import re
import subprocess

from periscope import config, session_status

_LEVEL_SUFFIX = re.compile(rf"^(?P<model>.+)-(?P<level>{'|'.join(config.AGY_EFFORT_LEVELS)})$")


def parse_antigravity_models(text: str) -> list[dict]:
    """`agy models` output → `[{"id", "label", "efforts"}]`, in agy's order. A
    model with no level suffix (the orchestrators) has no efforts."""
    models: dict[str, dict] = {}
    for line in text.splitlines():
        model_id, tab, label = line.strip().partition("\t")
        if not tab:
            continue
        m = _LEVEL_SUFFIX.match(model_id)
        if not m:
            models.setdefault(model_id, {"id": model_id, "label": label, "efforts": []})
            continue
        entry = models.setdefault(m["model"], {"id": m["model"], "label": label.rsplit(" (", 1)[0], "efforts": []})
        entry["efforts"].append(m["level"])
    for entry in models.values():
        entry["efforts"].sort(key=config.AGY_EFFORT_LEVELS.index)
    return list(models.values())


# argv[0] of the catalog call. Not `agy`: agent_processes takes a process of
# that name under a pane for an Antigravity agent, and a server started in a
# pane (the dev loop) would turn its own pane's card into one on every call.
_AGY_ARGV0 = "periscope-agy"


def antigravity_models() -> list[dict]:
    """The models of `agy models`; [] when agy is not installed. Raises
    OSError / SubprocessError when the call fails."""
    agy = session_status.pane_which("agy")
    if not agy:
        return []
    # `--log-file` goes before the subcommand (agy rejects it after) and keeps
    # each call from leaving a ~13 KB log under ~/.gemini/antigravity-cli/log.
    proc = subprocess.run(
        [_AGY_ARGV0, "--log-file", os.devnull, "models"], executable=agy, capture_output=True, text=True, timeout=20
    )
    _check(proc, "agy")
    return parse_antigravity_models(proc.stdout)


def parse_codex_models(text: str) -> list[dict]:
    """`codex debug models` JSON → `[{"id", "label", "efforts"}]`: the models
    Codex lists in its own picker (visibility "list"), in its priority order."""
    listed = sorted((m for m in json.loads(text)["models"] if m["visibility"] == "list"), key=lambda m: m["priority"])
    return [
        {"id": m["slug"], "label": m["display_name"], "efforts": [p["effort"] for p in m["supported_reasoning_levels"]]}
        for m in listed
    ]


# argv[0] of the catalog call. Not `codex`, for the reason of _AGY_ARGV0.
# shortcut: an npm install's JS shim starts a native child named `codex`, which
# still shows for the call's length; skip the server's own children in
# agent_processes if a dev pane's card flickers to Codex.
_CODEX_ARGV0 = "periscope-codex"


def codex_models() -> list[dict]:
    """The models of `codex debug models`; [] when Codex is not installed.
    Raises OSError / SubprocessError when the call fails."""
    codex = session_status.pane_which(config.codex_exec())
    if not codex:
        return []
    proc = subprocess.run(
        [_CODEX_ARGV0, "debug", "models"], executable=codex, capture_output=True, text=True, timeout=20
    )
    _check(proc, "codex")
    return parse_codex_models(proc.stdout)


def _check(proc: subprocess.CompletedProcess, cli: str) -> None:
    """Raise with the CLI's last stderr line (agy's "Fetching…" line comes first)."""
    if proc.returncode:
        lines = proc.stderr.strip().splitlines()
        raise subprocess.SubprocessError(lines[-1][:200] if lines else f"{cli} exited {proc.returncode}")
