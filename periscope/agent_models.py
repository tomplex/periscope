"""The models the launcher offers for Antigravity, read from `agy models`.

agy lists one line per model AND effort level (`gemini-4-neon-high<TAB>Gemini
Neon (High)`), but takes the pair as `agy --model gemini-4-neon --effort high`.
So the lines are grouped into one entry per model, carrying its levels.
"""

import os
import re
import shutil
import subprocess

from periscope import config

# argv[0] of the call's child. Not `agy`: agent_processes reads a process of that
# name under a pane as an Antigravity agent (see usage._AGY_USAGE_ARGV0).
_AGY_MODELS_ARGV0 = "periscope-agy-models"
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


def antigravity_models() -> list[dict]:
    """The models of `agy models`; [] when agy is not installed. Raises
    OSError / SubprocessError when the call fails. `--log-file` keeps each call
    from leaving a log under ~/.gemini/antigravity-cli/log."""
    agy = shutil.which("agy")
    if not agy:
        return []
    proc = subprocess.run(
        [_AGY_MODELS_ARGV0, "--log-file", os.devnull, "models"],
        executable=agy,
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    return parse_antigravity_models(proc.stdout)
