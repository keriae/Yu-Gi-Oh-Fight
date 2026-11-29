"""Bind current duel checkpoints to their native resources and interpreter."""
from __future__ import annotations

import hashlib

from shared.paths import GAME_SERVICE, ROOT

RULE_MODULES = ("duel.py", "protocol.py", "presentation.py",
                "native_prompt_text.py", "target_refs.py", "card_hints.py", "catalog.py")
GUARD_SOURCES = ("shared/rules/abi.py", "services/game/engine_fingerprint.py")


def interpreter_fingerprint(resources: str, options: int) -> str:
    """Require exact current rules, reply interpretation and binary ABI."""
    digest = hashlib.sha256(resources.encode())
    for name in RULE_MODULES:
        digest.update((GAME_SERVICE / name).read_bytes())
    for name in GUARD_SOURCES:
        digest.update((ROOT / name).read_bytes())
    digest.update(str(options).encode())
    return digest.hexdigest()
