"""Select read-only test resources without loading player/server configuration."""
import os
from pathlib import Path

from shared.paths import ROOT

RESOURCE_ENVIRONMENT = {
    "YGO_TEST_CLIENT_DIR": "client_dir",
    "YGO_TEST_CARD_DATABASE": "card_database",
    "YGO_TEST_SCRIPT_ARCHIVE": "script_archive",
    "FIGHT_NATIVE_LIBRARY": "native_library",
}


def resource_config():
    return {
        field: str(Path(os.environ[name]).expanduser().resolve())
        for name, field in RESOURCE_ENVIRONMENT.items()
        if os.environ.get(name)
    }


def native_config(config=None):
    return {**(config or {}), **resource_config()}


def card_database():
    config = resource_config()
    return Path(config.get("card_database") or
                Path(config.get("client_dir") or ROOT / "vendor/MDPro3-mac") /
                "Data/locales/zh-CN/cards.cdb")
