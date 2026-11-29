#!/usr/bin/env python3
"""Build a supported client target using its platform adapter."""
from __future__ import annotations

import argparse
import subprocess
import sys

from shared.paths import ROOT
from shared.project import target_config, tool_path, targets


def build_commands(target: str, *, code_only=False, package=None, output=None, root=ROOT, host=None):
    config = target_config(target, root, host)
    if code_only and package:
        raise ValueError("Packaging requires a complete build; omit --code-only")
    tool = config["compile" if code_only else "build"]
    command = [sys.executable, str(tool_path(tool, root))]
    if output is not None:
        if code_only:
            raise ValueError("--output requires a complete distribution build")
        command.extend(["--output", str(output)])
    if code_only:
        command.extend(config.get("compile_args", []))
    commands = [command]
    if package:
        packages = config.get("packages", {})
        if package not in packages:
            raise ValueError(f"Target {target} does not support the {package} package adapter")
        package_command = [sys.executable, str(tool_path(packages[package], root))]
        if output is not None:
            package_command.extend(["--app", str(output)])
        commands.append(package_command)
    return commands


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=tuple(targets()), default="macos")
    parser.add_argument("--code-only", action="store_true", help="Validate/compile without producing a distribution")
    parser.add_argument("--output", help="Write a Web ZIP or a new isolated macOS app under artifacts/")
    parser.add_argument("--package", choices=("zip", "dmg"), help="Create a macOS release package after building")
    parser.add_argument("--open", action="store_true", help="Open the successfully built macOS app")
    args = parser.parse_args(argv)
    if args.open and (args.code_only or args.target != "macos"):
        parser.error("--open requires a complete macOS application build")
    try:
        commands = build_commands(args.target, code_only=args.code_only, package=args.package, output=args.output)
    except ValueError as error:
        parser.error(str(error))
    for command in commands:
        subprocess.run(command, cwd=ROOT, check=True)
    if args.open:
        subprocess.run(["open", str(args.output or ROOT / "dist/Yu-Gi-Oh! Fight.app")], check=True)


if __name__ == "__main__":
    main()
