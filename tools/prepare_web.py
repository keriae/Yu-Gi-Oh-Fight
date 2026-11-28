"""Prepare/check an isolated Web Python runtime without changing client import tools."""
from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys
import venv

from shared.paths import ROOT, GAME_SERVICE

ENVIRONMENT = ROOT / ".tools/web-python"


def environment_python(directory: Path = ENVIRONMENT):
    return directory / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    if sys.version_info < (3, 12):
        parser.error("Web runtime requires Python 3.12 or later")
    executable = environment_python()
    if args.check:
        if not executable.is_file():
            parser.error("Missing Web runtime; run python3 prepare-dependencies.py --target web")
    else:
        if not executable.is_file():
            venv.EnvBuilder(with_pip=True).create(ENVIRONMENT)
        subprocess.run([str(executable), "-m", "pip", "install", "-r", str(GAME_SERVICE / "requirements.txt")], cwd=ROOT, check=True)
    subprocess.run([str(executable), "-c", "import sys, PIL, pymysql; assert sys.version_info >= (3, 12); print('Web Python runtime ready')"], cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
