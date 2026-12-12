#!/usr/bin/env python3
"""Check every exercise with the same harness the browser uses (src/py/labkit.py).

    python tests/check_exercises.py

For each content/exercises/<chapter>/*.toml: the solution must pass every test, and the starter code
must fail at least one (an exercise that is already solved is a broken exercise). Exits non-zero on
any problem. Run it with CPython 3.14, the version the site ships in the browser.
"""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src" / "py"))

import labkit  # noqa: E402


def run(code: str, tests: str) -> dict:
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        return json.loads(labkit.run_tests(code, tests))


def main() -> int:
    problems = 0
    count = 0
    for path in sorted((ROOT / "content" / "exercises").glob("*/*.toml")):
        with path.open("rb") as f:
            ex = tomllib.load(f)
        name = f"{path.parent.name}/{path.stem}"
        count += 1
        good = run(ex["solution"], ex["tests"])
        if not good["ok"]:
            problems += 1
            print(f"FAIL {name}: the solution does not pass")
            if good.get("error"):
                print("   ", good["error"]["traceback"].replace("\n", "\n    "))
            for r in good["results"]:
                if not r["ok"]:
                    print(f"    {r['name']}: {r['message']}")
        bad = run(ex["starter"], ex["tests"])
        if bad["ok"]:
            problems += 1
            print(f"FAIL {name}: the starter already passes every test")
        n = len(good["results"])
        if n < 3:
            print(f"warn {name}: only {n} tests")
    print(f"{count} exercises checked, {problems} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
