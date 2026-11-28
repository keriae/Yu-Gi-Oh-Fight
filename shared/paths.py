"""Repository boundaries shared by runtimes, build tools and regressions.

Publisher dependencies and generated/user data stay outside source directories.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT
UNITY_CLIENT = ROOT / "clients/unity"
WEB_CLIENT = ROOT / "clients/web"
GAME_SERVICE = ROOT / "services/game"
CONTENT = ROOT / "shared/content"
CLIENT_TOOLS = ROOT / "tools/client"
WEB_TOOLS = ROOT / "tools/web"
MACOS = ROOT / "platforms/macos"
WEB_TESTS = ROOT / "tests/web"
WEB_DEPLOY = ROOT / "deploy/web"
