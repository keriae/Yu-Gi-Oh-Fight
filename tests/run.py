"""Run repository regressions: python -m tests.run [--suite project|web|macos|all]."""
from __future__ import annotations

import argparse
import platform
import sys

from shared.paths import ROOT, CLIENT_TOOLS
from tests.web.run import run, test_environment


def suite_commands(suite="web", *, strict=False, verbose=False, native_library=None, resources=None, host=None):
    if suite not in {"project", "web", "macos", "all"}:
        raise ValueError("Unknown regression suite")
    if suite in {"macos", "all"} and (host or platform.system()) != "Darwin":
        raise ValueError("The macOS regression suite requires a Darwin host")
    project = [sys.executable, "-m", "unittest", "discover", "-s", "tests/project", "-t", "."]
    if verbose:
        project.append("-v")
    commands = [("Project", project)]
    if suite in {"web", "all"}:
        command = [sys.executable, "-m", "tests.web.run"]
        for enabled, flag in ((strict, "--strict"), (verbose, "--verbose")):
            if enabled:
                command.append(flag)
        if native_library is not None:
            command.extend(["--native-library", str(native_library)])
        if resources is not None:
            command.extend(["--resources", str(resources)])
        commands.append(("Web", command))
    if suite in {"macos", "all"}:
        commands.extend([
            ("macOS source compilation", [sys.executable, str(ROOT / "build.py"), "--target", "macos", "--code-only"]),
            ("macOS publisher resources", [sys.executable, str(CLIENT_TOOLS / "verify-native-client.py")]),
            ("Academy resources", [sys.executable, str(CLIENT_TOOLS / "validate-deck-academy.py")]),
            ("macOS prompt parity", [sys.executable, str(CLIENT_TOOLS / "verify-mdpro3-rule-copy.py")]),
            ("macOS source runtime", [sys.executable, str(CLIENT_TOOLS / "verify-source-runtime.py"),
                                      "--client", str(ROOT / "vendor/MDPro3-mac"),
                                      "--assembly", str(ROOT / "build/mdpro3-source/Assembly-CSharp.dll")]),
        ])
    return commands


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=("project", "web", "macos", "all"), default="web")
    parser.add_argument("--strict", action="store_true", help="Reject unexpected skipped Web regressions")
    parser.add_argument("--native-library", help="Use an installed portable OCG library for Web regressions")
    parser.add_argument("--resources", help="Use independent installed card/script resources for Web regressions")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)
    try:
        commands = suite_commands(args.suite, strict=args.strict, verbose=args.verbose,
                                  native_library=args.native_library, resources=args.resources)
        environment = test_environment(native_library=args.native_library, resources=args.resources)
    except ValueError as error:
        parser.error(str(error))
    for name, command in commands:
        print(f"Running {name} validation", flush=True)
        status = run(command, environment)
        if status:
            return status
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130) from None
