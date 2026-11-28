"""Atomic matchmaking queue for a single game-server process."""
from __future__ import annotations

import threading
import time

class Matchmaker:
    """One-process queue boundary, replaceable by a shared queue for multiple hosts."""
    def __init__(self, create_duel, timeout=90):
        self.create_duel = create_duel
        self.timeout = max(15, int(timeout))
        self.entries = {}
        self.matches = {}
        self.lock = threading.RLock()

    def expire(self):
        cutoff = time.monotonic() - self.timeout
        self.entries = {uid: entry for uid, entry in self.entries.items() if entry["heartbeat"] > cutoff}

    def status(self, uid):
        with self.lock:
            self.expire()
            if uid in self.matches:
                return {"status": "matched", "duel_id": self.matches[uid]}
            if uid in self.entries:
                entry = self.entries[uid]
                entry["heartbeat"] = time.monotonic()
                return {"status": "queued", "queued_at": entry["queued_at"]}
            return {"status": "idle"}

    def join(self, user, deck, presentation_sync=False, loading_resources=False):
        with self.lock:
            self.expire()
            uid = user["id"]
            if uid in self.matches:
                return self.status(uid)
            # Joining twice preserves position and cannot match an account with itself.
            if uid in self.entries:
                self.entries[uid]["presentation_sync"] = self.entries[uid].get("presentation_sync", False) or presentation_sync
                self.entries[uid]["loading_resources"] = self.entries[uid].get("loading_resources", False) or loading_resources
                return self.status(uid)
            if self.entries:
                other_uid = next(iter(self.entries))
                other = self.entries[other_uid]
                # Keep the older waiter if native creation fails.
                players = [other["player"], {"id": uid, "name": user["username"], "deck": deck}]
                options = {}
                if presentation_sync or other.get("presentation_sync"):
                    options["presentation_sync"] = True
                loading = [owner for owner, enabled in ((other_uid, other.get("loading_resources", False)),
                                                        (uid, loading_resources)) if enabled]
                if loading:
                    options["loading_resources"] = loading
                duel_id = self.create_duel(players, "match", **options)
                self.entries.pop(other_uid)
                self.matches[uid] = self.matches[other_uid] = duel_id
                return {"status": "matched", "duel_id": duel_id}
            self.entries[uid] = {"player": {"id": uid, "name": user["username"], "deck": deck}, "heartbeat": time.monotonic(), "queued_at": int(time.time()), "presentation_sync": presentation_sync,
                                 "loading_resources": loading_resources}
            return {"status": "queued", "queued_at": self.entries[uid]["queued_at"]}

    def cancel(self, uid):
        with self.lock:
            self.entries.pop(uid, None)
            return self.status(uid)

    def finish(self, duel_id):
        with self.lock:
            self.matches = {uid: match for uid, match in self.matches.items() if match != duel_id}
