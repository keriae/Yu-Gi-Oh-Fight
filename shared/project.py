"""Read build targets without mixing platform-specific implementation into callers."""
from __future__ import annotations

import json
from pathlib import Path
import platform

from .paths import ROOT


def targets(root: Path = ROOT) -> dict:
    data = json.loads((root / "project.json").read_text(encoding="utf-8"))
    if data.get("schema_version") != 1 or not isinstance(data.get("targets"), dict):
        raise ValueError("Unsupported project target manifest")
    return data["targets"]


def target_config(name: str, root: Path = ROOT, host: str | None = None) -> dict:
    config = targets(root).get(name)
    if config is None:
        raise ValueError(f"Unknown build target: {name}")
    if config.get("status") != "supported":
        raise ValueError(f"Target {name} is planned; its platform adapter is not implemented")
    if config.get("host") and config["host"] != (host or platform.system()):
        raise ValueError(f"Target {name} requires a {config['host']} build host")
    return config


def tool_path(value: str, root: Path = ROOT) -> Path:
    path = (root / value).resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        raise ValueError("Build target references a missing or external tool")
    return path
