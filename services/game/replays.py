"""Viewer-safe replay frames, bounded recording, and stable player identities."""
from __future__ import annotations

import json

from .target_refs import target_refs_snapshot

REPLAY_MAX_FRAMES = 400

REPLAY_MAX_BYTES = 8 * 1024 * 1024

REPLAY_STATE_FIELDS = frozenset(("id", "mode", "revision", "status", "winner", "end_reason", "turn", "phase", "phase_code", "log", "initial_lp", "turn_player", "players", "board", "events", "chains", "target_refs", "attached_effects", "prompt", "academy_id", "puzzle_id", "settings"))

REPLAY_PRIVATE_FIELDS = frozenset(("sk", "base_url", "api_key", "authorization", "credentials", "password", "password_hash", "salt", "session_token", "ai_context", "ai_persona", "ai_profile_id", "ai_name", "ai_note", "persona", "profile", "profiles", "private_hand"))

def replay_frame(state):
    """Copy only viewer-safe board data; a replay never carries decision inputs."""
    def clean(value):
        if isinstance(value, dict):
            return {key: clean(item) for key, item in value.items()
                    if str(key).lower() not in REPLAY_PRIVATE_FIELDS and not str(key).startswith("_")}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value
    frame = clean({key: value for key, value in state.items() if key in REPLAY_STATE_FIELDS})
    if 'target_refs' in frame:
        frame['target_refs'] = target_refs_snapshot(frame['target_refs'],[player.get('zones',{}) for player in frame.get('players',[])])
    if isinstance(frame.get("prompt"), dict):
        # Prompt cards can belong to a controlled AI, whose private hand is not
        # part of the owner's spectator board. Playback requires no legal actions.
        frame["prompt"] = {key: value for key, value in frame["prompt"].items()
                           if key not in ("actions", "default_actions", "mandatory")}
        frame["prompt"]["actions"] = []
    return frame

def capture_replay(meta, owner, state):
    history = meta.setdefault("replay", {}).setdefault(owner, {
        "frames": [], "sizes": [], "bytes": 0, "last_revision": None,
        "truncated": False, "recorded_revision": None,
    })
    # A public AI-control revision can still change after game end (for
    # example during logout). The already saved terminal recording must
    # never be replaced by a new one-frame history after releasing RAM.
    if history["recorded_revision"] is not None:
        return history
    revision = state.get("revision")
    if history["last_revision"] == revision:
        return history
    history["last_revision"] = revision
    frame = replay_frame(state)
    restore_replay_identity(meta, frame)
    encoded = json.dumps(frame, ensure_ascii=False).encode("utf-8")
    # Native scenes are small, but an adapter may return an oversized frame.
    # This reserve guarantees the initial and latest frames fit together.
    if len(encoded) > REPLAY_MAX_BYTES // 2:
        history["truncated"] = True
        return history
    history["frames"].append(json.loads(encoded))
    history["sizes"].append(len(encoded))
    history["bytes"] += len(encoded)
    while len(history["frames"]) > REPLAY_MAX_FRAMES or history["bytes"] > REPLAY_MAX_BYTES:
        history["frames"].pop(1)
        history["bytes"] -= history["sizes"].pop(1)
        history["truncated"] = True
    return history

def restore_replay_identity(meta, frame):
    # Playback has its own Replay slots, so recording a viewer's temporary
    # Duel/Watch cosmetics or aliases would collapse the native contexts.
    for player in frame.get("players", []):
        if player["id"] in meta.get("identity_names", {}):
            player["name"] = meta["identity_names"][player["id"]]
        if player["id"] in meta.get("appearances", {}):
            player["appearance"] = json.loads(json.dumps(meta["appearances"][player["id"]]))
