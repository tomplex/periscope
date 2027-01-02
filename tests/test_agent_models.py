import json
import os
import subprocess

import pytest

from periscope import agent_models

# `agy models` stdout, trimmed (agy 2026-12-18). "Fetching available models..." goes to stderr.
AGY_MODELS = """gemini-4-neon-high\tGemini Neon (High)
gemini-4-neon-xhigh\tGemini Neon (XHigh)
gemini-4-neon-medium\tGemini Neon (Medium)
gemini-4-neon-low\tGemini Neon (Low)
gemini-4-carbon-medium\tGemini Carbon (Medium)
gemini-4-carbon-high\tGemini Carbon (High)
gemini-4-carbon-low\tGemini Carbon (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
"""


def test_parse_groups_each_model_with_its_levels_in_order():
    assert agent_models.parse_antigravity_models(AGY_MODELS) == [
        {"id": "gemini-4-neon", "label": "Gemini Neon", "efforts": ["low", "medium", "high", "xhigh"]},
        {"id": "gemini-4-carbon", "label": "Gemini Carbon", "efforts": ["low", "medium", "high"]},
        # "neon" is not a level: the whole id is the model, and its label keeps its parentheses.
        {"id": "gemini-pro-orchestrator-neon", "label": "Orchestrator (Neon)", "efforts": []},
        {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "efforts": ["low", "high"]},
    ]


def test_parse_skips_lines_that_are_not_models():
    assert agent_models.parse_antigravity_models("Fetching available models...\n\n") == []


def test_no_agy_means_no_models(monkeypatch):
    monkeypatch.setattr(agent_models.session_status, "pane_which", lambda _name: None)
    assert agent_models.antigravity_models() == []


def test_the_models_come_from_agy_models(monkeypatch):
    calls = []

    def run(argv, **kw):
        calls.append((argv, kw["executable"]))
        return subprocess.CompletedProcess(argv, 0, stdout=AGY_MODELS, stderr="")

    monkeypatch.setattr(agent_models.session_status, "pane_which", lambda _name: "/bin/agy")
    monkeypatch.setattr(subprocess, "run", run)
    assert agent_models.antigravity_models()[0]["id"] == "gemini-4-neon"
    # No log file, and no process named `agy`, which a pane's card would count.
    assert calls == [(["periscope-agy", "--log-file", os.devnull, "models"], "/bin/agy")]


def test_a_failed_call_raises_agys_last_stderr_line(monkeypatch):
    # The toast then says why, not only that the call failed.
    stderr = "Fetching available models...\nError: not signed in\n"
    monkeypatch.setattr(agent_models.session_status, "pane_which", lambda _name: "/bin/agy")
    monkeypatch.setattr(
        subprocess, "run", lambda argv, **_kw: subprocess.CompletedProcess(argv, 1, stdout="", stderr=stderr)
    )
    with pytest.raises(subprocess.SubprocessError, match="^Error: not signed in$"):
        agent_models.antigravity_models()


# `codex debug models` stdout, trimmed to the fields periscope reads: three
# entries of the catalog codex 0.179.0 bundles (codex-rs/models-manager/models.json).
CODEX_MODELS = json.dumps(
    {
        "models": [
            {
                "slug": "gpt-6.2-sol",
                "display_name": "GPT-6.2-Sol",
                "visibility": "list",
                "priority": 2,
                "supported_reasoning_levels": [
                    {"effort": e, "description": "…"} for e in ("low", "medium", "high", "xhigh", "max", "ultra")
                ],
            },
            {
                "slug": "gpt-daybreak-blue-latest",
                "display_name": "Daybreak Blue",
                "visibility": "hide",
                "priority": 12,
                "supported_reasoning_levels": [{"effort": "low", "description": "…"}],
            },
            {
                "slug": "gpt-6.3-astra",
                "display_name": "GPT-6.3-Astra",
                "visibility": "list",
                "priority": 1,
                "supported_reasoning_levels": [{"effort": e, "description": "…"} for e in ("low", "persistent")],
            },
        ]
    }
)


def test_parse_codex_keeps_the_listed_models_in_priority_order():
    assert agent_models.parse_codex_models(CODEX_MODELS) == [
        {"id": "gpt-6.3-astra", "label": "GPT-6.3-Astra", "efforts": ["low", "persistent"]},
        {"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol", "efforts": ["low", "medium", "high", "xhigh", "max", "ultra"]},
    ]


def test_no_codex_means_no_models(monkeypatch):
    monkeypatch.setattr(agent_models.session_status, "pane_which", lambda _name: None)
    assert agent_models.codex_models() == []


def test_the_codex_models_come_from_codex_debug_models(monkeypatch):
    calls = []

    def run(argv, **kw):
        calls.append((argv, kw["executable"]))
        return subprocess.CompletedProcess(argv, 0, stdout=CODEX_MODELS + "\n", stderr="")

    monkeypatch.setattr(agent_models.session_status, "pane_which", lambda _name: "/opt/bin/codex")
    monkeypatch.setattr(agent_models.subprocess, "run", run)
    assert agent_models.codex_models()[0]["id"] == "gpt-6.3-astra"
    # Not argv[0] `codex`: a server in a pane would turn its card into a Codex one.
    assert calls == [(["periscope-codex", "debug", "models"], "/opt/bin/codex")]
