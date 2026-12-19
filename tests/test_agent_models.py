import subprocess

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
    monkeypatch.setattr(agent_models.shutil, "which", lambda _name: None)
    assert agent_models.antigravity_models() == []


def test_the_call_is_not_named_agy(monkeypatch):
    # A process named `agy` under a pane makes that pane's card an Antigravity agent.
    calls = []

    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs))
        return subprocess.CompletedProcess(argv, 0, stdout=AGY_MODELS, stderr="")

    monkeypatch.setattr(agent_models.shutil, "which", lambda _name: "/usr/local/bin/agy")
    monkeypatch.setattr(agent_models.subprocess, "run", fake_run)

    assert agent_models.antigravity_models()[0]["id"] == "gemini-4-neon"
    argv, kwargs = calls[0]
    assert argv[0] != "agy" and kwargs["executable"] == "/usr/local/bin/agy"
    assert argv[1:] == ["--log-file", "/dev/null", "models"]
