"""`bin/periscope serve`, what launchd runs."""

import os
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def test_serve_empties_only_the_launchd_logs_over_the_limit(tmp_path):
    config = tmp_path / ".config" / "periscope"
    config.mkdir(parents=True)
    big, small, other = (config / n for n in ("launchd-stderr.log", "launchd-stdout.log", "periscope-17374.log"))
    for path in (big, other):
        with path.open("wb") as f:
            f.truncate(51_000_000)
    small.write_text("kept\n")
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    (fake_bin / "uv").write_text('#!/bin/sh\necho "uv $*"\n')
    (fake_bin / "uv").chmod(0o755)

    r = subprocess.run(
        ["sh", str(REPO / "bin" / "periscope"), "serve"],
        text=True,
        capture_output=True,
        env={**os.environ, "HOME": str(tmp_path), "PATH": f"{fake_bin}:{os.environ['PATH']}"},
        timeout=60,
    )

    assert r.stdout == "uv run server.py\n", r.stderr
    assert big.stat().st_size == 0
    assert small.read_text() == "kept\n"
    assert other.stat().st_size == 51_000_000
