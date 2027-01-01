"""Constants and paths: STATIC + MCP_SOCKET_PATH.

These tests are written against `server` for Peel 1's first half;
Task 1.5 re-points them at `periscope.config` after the move.
"""

from pathlib import Path

from periscope.config import MCP_SOCKET_PATH, STATIC


def test_STATIC_points_to_repo_static_dir():
    assert STATIC.name == "static"
    assert STATIC.is_absolute()
    assert STATIC.is_dir(), f"{STATIC} should exist"
    assert (STATIC / "index.html").is_file()


def test_MCP_SOCKET_PATH_is_unix_socket_path():
    assert MCP_SOCKET_PATH == "/tmp/periscope-mcp.sock"


def test_PORT_defaults_to_PROD_PORT(monkeypatch):
    monkeypatch.delenv("PERISCOPE_PORT", raising=False)
    import importlib

    import periscope.config

    importlib.reload(periscope.config)
    assert periscope.config.PORT == periscope.config.PROD_PORT


def test_port_literals_outside_python_agree_with_config():
    """config.py is the one home of the port numbers, but the Tauri shell,
    the CLI, dev.sh and vite can't import it and carry literals. Editing
    PROD_PORT alone would pass every other test while the .app silently
    loaded a dead port."""
    import periscope.config as cfg

    root = Path(__file__).resolve().parents[1]
    prod = [
        "src-tauri/tauri.conf.json",
        "src-tauri/capabilities/default.json",
        "src-tauri/dist/index.html",
        "src-tauri/src/recycle.rs",
        "bin/periscope",
    ]
    dev = ["dev.sh", "vite.config.js"]
    for rel, port in [(f, cfg.PROD_PORT) for f in prod] + [(f, cfg.DEV_PORT) for f in dev]:
        text = (root / rel).read_text()
        assert re.search(rf"\b{port}\b", text), f"{rel} does not name port {port}"
        assert not re.search(r"\b876[56]\b", text), f"{rel} still names the old port"


def test_PORT_reads_PERISCOPE_PORT_env(monkeypatch):
    monkeypatch.setenv("PERISCOPE_PORT", "9999")
    import importlib

    import periscope.config

    importlib.reload(periscope.config)
    assert periscope.config.PORT == 9999


def test_is_prod_only_true_on_prod_port_and_not_dev(monkeypatch):
    """is_prod() gates all Claude-spending / singleton-owning work. It must be
    true ONLY for the real launchd prod instance: PROD_PORT AND not a dev
    process. dev.sh historically left PERISCOPE_PORT unset and so landed on
    the prod port; that case must read False so a developer's instance never
    spends Haiku."""
    import periscope.config as cfg

    cases = {
        (cfg.PROD_PORT, False): True,  # prod
        (cfg.PROD_PORT, True): False,  # dev that landed on the prod port — the bug
        (cfg.DEV_PORT, False): False,  # stray non-dev on a dev port
        (cfg.DEV_PORT, True): False,  # normal dev worktree / dev.sh
    }
    for (port, dev), expected in cases.items():
        monkeypatch.setattr(cfg, "PORT", port)
        monkeypatch.setattr(cfg, "DEV", dev)
        assert cfg.is_prod() is expected, f"PORT={port} DEV={dev}"


import os
import re
import shlex

import pytest

from periscope import config


def test_build_codex_command_is_typed_and_shell_safe(monkeypatch):
    monkeypatch.setenv("PERISCOPE_CODEX_EXEC", "/opt/Codex CLI/codex")
    cwd = "/tmp/repo with spaces; echo nope"
    argv = config.build_agent_command("codex", cwd=cwd)
    assert argv == ["/opt/Codex CLI/codex", "-C", cwd]
    assert shlex.split(shlex.join(argv)) == argv
    assert not any("bypass" in part or "sandbox" in part for part in argv)


def test_build_codex_resume_command(monkeypatch):
    monkeypatch.setenv("PERISCOPE_CODEX_EXEC", "codex")
    sid = "019fb027-5e13-74c3-9ed9-0c69e1914367"
    assert config.build_agent_command("codex", cwd="/repo", resume_id=sid) == [
        "codex",
        "resume",
        sid,
        "-C",
        "/repo",
    ]


def test_build_agent_command_rejects_unknown():
    with pytest.raises(ValueError):
        config.build_agent_command("other", cwd="/repo")  # type: ignore[arg-type]


def test_model_env_keeps_the_extended_context_suffix():
    # 'opus[1m]' is the whole point of the picker's opus chip. A charset that
    # rejected brackets would fail OPEN to the default — the pane would run the
    # account's settings.json model with nothing anywhere saying so.
    assert config.model_env("opus[1m]") == "opus[1m]"
    assert config.model_env("claude-opus-5[1m]") == "claude-opus-5[1m]"


def test_model_env_rejects_shell_metacharacters():
    for bad in ("opus; rm -rf /", "opus $(id)", "opus`id`", "opus\nsonnet"):
        assert config.model_env(bad) == ""


def test_model_env_swallows_auto_like_default():
    # "auto" passes the character-set check, so without this a raw pin that
    # reached model_env would launch a pane with ANTHROPIC_MODEL=auto.
    assert config.model_env("auto") == ""
    assert config.model_env("default") == ""
    assert config.model_env("fable") == "fable"
    assert config.model_env("opus[1m]") == "opus[1m]"


def test_claude_subprocess_env_strips_api_credit_auth_and_binds_the_account(monkeypatch):
    # Both are spend-leak guards: an inherited API key outranks the
    # subscription login (bills API credits), and an inherited
    # CLAUDE_CONFIG_DIR is an account nobody chose.
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-leak")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "tok-leak")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/leaked")
    env = config.claude_subprocess_env(config_dir="")
    assert "ANTHROPIC_API_KEY" not in env
    assert "ANTHROPIC_AUTH_TOKEN" not in env
    assert "CLAUDE_CONFIG_DIR" not in env
    env = config.claude_subprocess_env(config_dir="/Users/x/.claude-b")
    assert env["CLAUDE_CONFIG_DIR"] == "/Users/x/.claude-b"
    assert env["PATH"] == os.environ["PATH"]  # the rest of the environment is inherited


def test_effort_level_passes_the_levels_claude_accepts():
    for level in ("low", "medium", "high", "xhigh", "max"):
        assert config.effort_level(level) == level


def test_effort_level_fails_open_to_default():
    # "default" is the pin's "leave it to Claude" value, and anything unknown
    # (a stale level, a typo, shell metacharacters) must not reach the argv.
    for v in (None, "", "default", "auto", "ultracode", "HIGH", "high; rm -rf"):
        assert config.effort_level(v) == ""


def test_build_agent_command_carries_effort_as_a_flag():
    # A flag, not CLAUDE_CODE_EFFORT_LEVEL: the env var makes Claude refuse
    # /effort for the whole session, which would leave the per-pane effort
    # control dead on every pane periscope launched.
    argv = config.build_agent_command("claude", cwd="/x", effort="high")
    assert argv[-2:] == ["--effort", "high"]
    assert "--effort" not in config.build_agent_command("claude", cwd="/x", effort="default")
    assert "--effort" not in config.build_agent_command("claude", cwd="/x")


def test_build_antigravity_command_carries_the_launchers_model_and_effort():
    sid = "0a451c69-bcf4-4df3-ba9a-2c8d02c7c348"
    assert config.build_agent_command("antigravity", cwd="/repo", session_id=sid) == ["agy"]
    assert config.build_agent_command("antigravity", cwd="/repo", model="gemini-4-neon", effort="none") == [
        "agy",
        "--model",
        "gemini-4-neon",
        "--effort",
        "none",
    ]
    # "default" leaves the choice to agy; a level agy doesn't know would stop it at launch.
    assert config.build_agent_command("antigravity", cwd="/repo", model="default", effort="ultra") == ["agy"]
    # A resumed conversation keeps its own model.
    assert config.build_agent_command("antigravity", cwd="/repo", resume_id=sid, model="gemini-4-neon") == [
        "agy",
        "--conversation",
        sid,
    ]


def test_build_codex_command_takes_the_launchers_model_and_effort(monkeypatch):
    monkeypatch.setenv("PERISCOPE_CODEX_EXEC", "codex")
    assert config.build_agent_command("codex", cwd="/x", model="gpt-6.2-sol", effort="xhigh") == [
        "codex",
        "-C",
        "/x",
        "-m",
        "gpt-6.2-sol",
        "-c",
        "model_reasoning_effort=xhigh",
    ]
    # "default" leaves both to Codex's own config.toml.
    assert config.build_agent_command("codex", cwd="/x", model="default", effort="default") == ["codex", "-C", "/x"]


def test_build_agent_command_names_a_new_claude_session():
    sid = "3f2a9c1e-5b7d-4e2a-9f10-2c4d6e8a0b1c"
    assert config.build_agent_command("claude", cwd="/x", session_id=sid)[-2:] == ["--session-id", sid]
    assert "--session-id" not in config.build_agent_command("claude", cwd="/x")
    assert "--session-id" not in config.build_agent_command("codex", cwd="/x", session_id=sid)
