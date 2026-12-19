"""The models the launcher offers for Antigravity, read from `agy models`.

agy lists one line per model AND effort level (`gemini-4-neon-high<TAB>Gemini
Neon (High)`), but takes the pair as `agy --model gemini-4-neon --effort high`.
So the lines are grouped into one entry per model, carrying its levels.
"""

import re
import subprocess

from periscope import config, usage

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
    OSError / SubprocessError when the call fails, with agy's last stderr line
    (its "Fetching…" line comes first) as the message."""
    proc = usage.run_agy("models")
    if proc is None:
        return []
    if proc.returncode:
        lines = proc.stderr.strip().splitlines()
        raise subprocess.SubprocessError(lines[-1][:200] if lines else f"agy exited {proc.returncode}")
    return parse_antigravity_models(proc.stdout)
