"""Smoke test: pytest infrastructure is wired up."""


def test_periscope_package_importable():
    import periscope
    import periscope.routes

    assert periscope is not None
    assert periscope.routes is not None


def test_pyproject_testpaths_includes_tests():
    import tomllib
    from pathlib import Path

    pyproject = Path(__file__).parent.parent / "pyproject.toml"
    data = tomllib.loads(pyproject.read_text())
    assert "tests" in data["tool"]["pytest"]["ini_options"]["testpaths"]


def test_server_py_pins_the_same_dependencies_as_pyproject():
    # `uv run server.py` resolves from server.py's PEP-723 header, with no
    # lockfile: a pin bumped in one place only runs another claude-history.
    import re
    import tomllib
    from pathlib import Path

    root = Path(__file__).parent.parent
    header = re.search(r"^# /// script\n(.*?)^# ///$", (root / "server.py").read_text(), re.M | re.S)
    assert header
    script = tomllib.loads("".join(line.removeprefix("#").removeprefix(" ") for line in header[1].splitlines(True)))
    project = tomllib.loads((root / "pyproject.toml").read_text())["project"]

    def pins(deps):
        return sorted(d for d in deps if "@" in d)

    assert pins(script["dependencies"]) == pins(project["dependencies"]) != []
