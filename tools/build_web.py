#!/usr/bin/env python3
"""Validate or package the Web runtime and its explicit deployment inputs."""
from __future__ import annotations

import argparse
import ast
from contextlib import suppress
import hashlib
import json
from pathlib import Path
import os
import sys
import tempfile
import zipfile

# The root build dispatcher also supports this maintenance tool as a direct script.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from shared.paths import ROOT

DIRECTORIES = ("services/game", "clients/web", "shared/content/client-ui",
               "shared/content/deck-academy", "shared/content/cpu-opponents", "shared/content/ai", "tools/web/windbot-host",
               "shared/rules", "deploy/web", "docs/web")
FILES = ("services/__init__.py", "shared/__init__.py", "shared/paths.py",
         "tools/client/native_core.py", "tools/web/build_core.py",
         "tools/web/verify_native_core_parity.py",
         "tools/web/build_windbot.py", "tools/web/export_ai_duel_prompts.py", "vendor/MDPro3-release-source/Assets-Scripts.tar.gz",
         "tools/web/optimize_audio.py", "tools/web/optimize_images.py", "tools/web/subset_ui_fonts.py",
         "vendor/MDPro3-release-source/manifest.json",
         ".dockerignore", "README.md", "COPYRIGHT.md", "THIRD_PARTY_NOTICES.md")


EXCLUDED_PARTS = {"data", "cache", ".cache", "logs", "tmp", "node_modules", "__pycache__"}
EXCLUDED_NAMES = {"credentials.json", "secrets.json", "config.json", "server.json"}


def inputs(root: Path = ROOT):
    result = []
    for entry in DIRECTORIES:
        directory = root / entry
        if not directory.is_dir() or directory.is_symlink():
            raise ValueError(f"Missing or linked Web deployment input: {entry}")
        for path in sorted(directory.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Linked Web deployment input: {path.relative_to(root)}")
            relative = path.relative_to(root)
            if not path.is_file() or EXCLUDED_PARTS.intersection(relative.parts) or path.suffix == ".pyc":
                continue
            if ".local." in path.name or path.name.startswith(".env") or path.name in EXCLUDED_NAMES:
                continue
            if entry == "services/game" and path.parent != directory:
                continue
            if entry == "services/game" and path.suffix != ".py" and path.name not in {"requirements.txt", "README.md"}:
                continue
            if entry == 'tools/web/windbot-host' and (set(relative.parts)&{'bin','obj'} or path.suffix not in {'.cs','.csproj','.md'}):
                continue
            result.append(path)
    for entry in FILES:
        path = root / entry
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Missing or linked Web deployment input: {entry}")
        result.append(path)
    return sorted(set(result))


def validate(root: Path = ROOT):
    paths = inputs(root)
    for path in paths:
        if path.suffix == ".py":
            ast.parse(path.read_text(encoding="utf-8"), filename=path.relative_to(root).as_posix())
        elif path.suffix == ".json":
            json.loads(path.read_text(encoding="utf-8"))
    from tools.web.export_ai_duel_prompts import check_export, SOURCE
    mac_source = root / SOURCE.relative_to(ROOT)
    if mac_source.is_file():
        check_export(mac_source, root / "shared/content/ai/duel-prompts.json")
    return paths


def package(output: Path, root: Path = ROOT):
    output = output.absolute()
    for path in (output, *output.parents):
        if path.is_symlink():
            raise ValueError("Web distribution output must not use a symbolic link")
    if any(output.resolve().is_relative_to((root / entry).resolve()) for entry in DIRECTORIES):
        raise ValueError("Web distribution output must stay outside deployment source directories")
    paths = validate(root)
    output.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=output.name + ".", suffix=".tmp", dir=output.parent)
    os.close(descriptor)
    temporary = Path(temporary)
    try:
        hashes = {}
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3, allowZip64=True) as archive:
            for path in paths:
                name = path.relative_to(root).as_posix()
                info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                info.external_attr = 0o100644 << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                digest = hashlib.sha256()
                with path.open("rb") as source, archive.open(info, "w", force_zip64=True) as target:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(chunk)
                        target.write(chunk)
                hashes[name] = digest.hexdigest()
            archive.writestr("web-distribution.json", json.dumps({"schema_version": 1, "files": hashes}, indent=2) + "\n")
        with zipfile.ZipFile(temporary) as archive:
            if archive.testzip() is not None:
                raise ValueError("Web distribution ZIP checksum verification failed")
        # A verified archive must describe one source inventory, even if a
        # developer edits code while large assets are being compressed.
        if inputs(root) != paths:
            raise ValueError("Web deployment input inventory changed during packaging")
        for path in paths:
            digest = hashlib.sha256()
            with path.open("rb") as source:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != hashes[path.relative_to(root).as_posix()]:
                raise ValueError("Web deployment input changed during packaging")
        os.replace(temporary, output)
        return hashes
    finally:
        with suppress(FileNotFoundError):
            temporary.unlink()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Validate sources without writing an archive")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/yu-gi-oh-fight-web.zip")
    args = parser.parse_args(argv)
    if args.check:
        print("Web deployment inputs validated:", len(validate()))
    else:
        files = package(args.output)
        print("Web distribution created:", args.output.name, "files:", len(files))


if __name__ == "__main__":
    main()
