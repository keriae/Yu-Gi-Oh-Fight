"""Run isolated Web regressions: python -m tests.web.run."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unittest

from shared.paths import ROOT, WEB_TESTS

TESTS = WEB_TESTS
OPTIONAL_MYSQL_CLASSES = {"MySqlStorageTests", "MySqlMultiplayerPersistenceTests", "MySqlQuotaTests",
                          "MySqlOnlinePresenceTests", "MySqlFriendStorageTests"}
OPTIONAL_MYSQL_REASON = "No isolated MySQL configuration supplied"


def test_environment(*, native_library=None, resources=None):
    environment = dict(os.environ, YGO_TEST_PYTHON=sys.executable, PYTHONDONTWRITEBYTECODE="1")
    supplied = environment.get("YGO_TEST_MYSQL_CONFIG")
    if supplied:
        try:
            config = json.loads(supplied)
        except json.JSONDecodeError:
            raise ValueError("YGO_TEST_MYSQL_CONFIG must be valid JSON") from None
        if not isinstance(config, dict) or not isinstance(config.get("name"), str) or not config["name"].startswith("ygo_test_"):
            raise ValueError("MySQL regressions require a dedicated ygo_test_* database")
    if native_library is not None:
        path = Path(native_library).expanduser().resolve()
        if not path.is_file():
            raise ValueError("The requested test native library is not a file")
        environment["FIGHT_NATIVE_LIBRARY"] = str(path)
    if resources is not None:
        path = Path(resources).expanduser().resolve()
        if not path.is_dir():
            raise ValueError("The requested test resource directory is not installed")
        environment["YGO_TEST_CLIENT_DIR"] = str(path)
    return environment


def run(command, environment, *, reject_skips=False):
    process = subprocess.Popen(command, cwd=ROOT, env=environment,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               text=True, errors="replace")
    skipped = 0
    try:
        for line in process.stdout:
            if reject_skips and (match := re.fullmatch(r"# skipped (\d+)\s*", line)):
                skipped = int(match[1])
            line = line.replace(str(ROOT), ".").replace(str(Path.home()), "<home>")
            print(line, end="", flush=True)
        status = process.wait()
        if reject_skips and skipped:
            print(f"Strict validation rejected {skipped} skipped JavaScript regressions", flush=True)
            return 1
        return status
    except KeyboardInterrupt:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        raise
    finally:
        process.stdout.close()


def unexpected_skips(skipped, environment):
    return [(test, reason) for test, reason in skipped if not (
        not environment.get("YGO_TEST_MYSQL_CONFIG") and
        type(test).__name__ in OPTIONAL_MYSQL_CLASSES and reason == OPTIONAL_MYSQL_REASON
    )]


def run_python_tests(*, strict=False, verbosity=1, suite=None, stream=None, environment=None):
    if suite is None:
        suite = unittest.defaultTestLoader.discover(str(TESTS / "python"), top_level_dir=str(ROOT))
    result = unittest.TextTestRunner(verbosity=verbosity, stream=stream).run(suite)
    rejected = unexpected_skips(result.skipped, environment if environment is not None else os.environ) if strict else []
    if rejected:
        target = stream or sys.stderr
        print("Strict validation rejected unexpected skipped regressions:", file=target)
        for test, reason in rejected:
            print(f"  {test.id()}: {reason}", file=target)
    return int(not result.wasSuccessful() or bool(rejected))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--python", action="store_true", help="Run backend and exporter tests only")
    group.add_argument("--js", action="store_true", help="Run browser and layout tests only")
    parser.add_argument("--strict", action="store_true", help="Reject missing native resources and other unexpected skipped regressions")
    parser.add_argument("--native-library", type=Path, help="Use an installed portable OCG library for every native regression")
    parser.add_argument("--resources", type=Path, help="Read card/script resources from an independent installed directory")
    parser.add_argument("--verbose", action="store_true", help="Show individual Python test names")
    parser.add_argument("--python-worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        environment = test_environment(native_library=args.native_library, resources=args.resources)
    except ValueError as error:
        parser.error(str(error))
    if args.python_worker:
        return run_python_tests(strict=args.strict, verbosity=2 if args.verbose else 1, environment=environment)
    if not args.python and not shutil.which("node"):
        parser.error("Node.js is required for browser tests; use --python for backend-only validation")
    commands = []
    if not args.js:
        command = [sys.executable, "-m", "tests.web.run", "--python-worker"]
        if args.strict:
            command.append("--strict")
        if args.verbose:
            command.append("--verbose")
        commands.append(("Python", command, False))
    if not args.python:
        files = sorted(str(path.relative_to(ROOT)) for path in (TESTS / "js").glob("test_*.mjs"))
        # Native headless windows need a stable focus owner for :focus-visible
        # checks. Keep test files isolated while preserving every assertion.
        command = ["node", "--test", "--test-concurrency=1"]
        if args.strict:
            command.append("--test-reporter=tap")
        commands.append(("JavaScript", [*command, *files], args.strict))
    failed = False
    for name, command, reject_skips in commands:
        print(f"Running {name} Web regressions", flush=True)
        failed = run(command, environment, reject_skips=reject_skips) != 0 or failed
    return int(failed)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130) from None
