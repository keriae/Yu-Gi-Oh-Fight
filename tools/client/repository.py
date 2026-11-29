"""Bootstrap direct maintenance tools and expose the canonical repository layout."""
from pathlib import Path
import sys

_checkout = Path(__file__).resolve().parents[2]
if str(_checkout) not in sys.path:
    sys.path.insert(0, str(_checkout))
from shared.paths import (ROOT, REPO_ROOT, UNITY_CLIENT, WEB_CLIENT, GAME_SERVICE,
                          CONTENT, CLIENT_TOOLS, WEB_TOOLS, MACOS, WEB_TESTS,
                          WEB_DEPLOY)
