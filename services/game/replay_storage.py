"""Shared replay retention, independent of permanent duel settlements.

Replay history stores small immutable ordering/tombstone records. Removing a
large replay must not let a delayed room checkpoint recreate it later.
"""
from __future__ import annotations

import json
import time

from .validation import ApiError

REPLAY_RECENT_LIMIT = 10
REPLAY_PINNED_LIMIT = 10


class ReplayStorageMixin:
    @staticmethod
    def _replay_metadata(record, row, recent):
        return dict(record, pinned=bool(row["pinned"]), recorded_at=row["recorded_at"] / 1_000_000, recent=recent)

    @staticmethod
    def _recent_replay_ids(db, user_id):
        return {row["duel_id"] for row in db.execute("""SELECT duel_id FROM replay_history WHERE user_id=?
                      ORDER BY recorded_at DESC,duel_id DESC LIMIT ?""", (user_id, REPLAY_RECENT_LIMIT)).fetchall()}

    def _prune_replays(self, db, user_id):
        recent = self._recent_replay_ids(db, user_id)
        pinned = db.execute("SELECT duel_id FROM replay_history WHERE user_id=? AND pinned=1", (user_id,)).fetchall()
        keep = sorted(recent | {row["duel_id"] for row in pinned})
        if not keep:
            return
        db.execute("DELETE FROM replays WHERE user_id=? AND duel_id NOT IN (" + ",".join("?" for _ in keep) + ")",
                   (user_id, *keep))

    def record_duel(self, duel_id, user_id, state):
        with self._quota_transaction(user_id) as db:
            history = db.execute("SELECT recorded_at,pinned FROM replay_history WHERE user_id=? AND duel_id=?",
                                 (user_id, duel_id)).fetchone()
            current = db.execute("SELECT data FROM replays WHERE user_id=? AND duel_id=?", (user_id, duel_id)).fetchone()
            if history and not current:
                return
            if not history:
                latest = db.execute("SELECT max(recorded_at) AS latest FROM replay_history WHERE user_id=?", (user_id,)).fetchone()
                recorded_at = max(int(time.time() * 1_000_000), int(latest["latest"] or 0) + 1)
                db.execute("INSERT INTO replay_history (duel_id,user_id,recorded_at,pinned) VALUES (?,?,?,0)",
                           (duel_id, user_id, recorded_at))
            record = dict(state)
            # Pin state belongs to the metadata table, never to a room or
            # imported/renamed JSON. A room retry preserves the user's title.
            record.pop("pinned", None)
            record.pop("recorded_at", None)
            record.pop("recent", None)
            if current:
                previous = json.loads(current["data"])
                if "name" in previous:
                    record["name"] = previous["name"]
                db.execute("UPDATE replays SET data=?,updated_at=? WHERE user_id=? AND duel_id=?",
                           (json.dumps(record, ensure_ascii=False), int(time.time()), user_id, duel_id))
            else:
                db.execute("INSERT INTO replays (duel_id,user_id,data,updated_at) VALUES (?,?,?,?)",
                           (duel_id, user_id, json.dumps(record, ensure_ascii=False), int(time.time())))
            self._prune_replays(db, user_id)

    def update_replay(self, user_id, duel_id, *, name=None, pinned=None):
        if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 80):
            raise ApiError("回放名称需为 1 至 80 个字符")
        if pinned is not None and type(pinned) is not bool:
            raise ApiError("固定回放需为布尔值")
        with self._quota_transaction(user_id) as db:
            row = db.execute("""SELECT r.data,h.recorded_at,h.pinned FROM replays r
                                JOIN replay_history h ON h.user_id=r.user_id AND h.duel_id=r.duel_id
                                WHERE r.user_id=? AND r.duel_id=?""", (user_id, duel_id)).fetchone()
            if not row:
                return None
            if pinned and not row["pinned"]:
                count = db.execute("SELECT count(*) AS total FROM replay_history WHERE user_id=? AND pinned=1", (user_id,)).fetchone()["total"]
                if count >= REPLAY_PINNED_LIMIT:
                    raise ApiError("最多可固定 10 场回放，请先取消其他回放的固定", 409)
            record = json.loads(row["data"])
            if name is not None:
                record["name"] = name.strip()
                db.execute("UPDATE replays SET data=?,updated_at=? WHERE user_id=? AND duel_id=?",
                           (json.dumps(record, ensure_ascii=False), int(time.time()), user_id, duel_id))
            value = bool(row["pinned"]) if pinned is None else pinned
            if pinned is not None:
                db.execute("UPDATE replay_history SET pinned=? WHERE user_id=? AND duel_id=?", (int(value), user_id, duel_id))
            self._prune_replays(db, user_id)
            recent = duel_id in self._recent_replay_ids(db, user_id)
            if not recent and not value:
                return {"id": duel_id, "pinned": False, "deleted": True}
            return self._replay_metadata(record, {"recorded_at": row["recorded_at"], "pinned": value}, recent)

    def delete_replay(self, user_id, duel_id):
        with self._quota_transaction(user_id) as db:
            deleted = db.execute("DELETE FROM replays WHERE user_id=? AND duel_id=?", (user_id, duel_id)).rowcount > 0
            if deleted:
                db.execute("UPDATE replay_history SET pinned=0 WHERE user_id=? AND duel_id=?", (user_id, duel_id))
            return deleted

    def replay(self, user_id, duel_id):
        with self.connection() as db:
            # One statement sees one snapshot under MySQL READ COMMITTED;
            # separate payload/recent reads could otherwise span a new game.
            row = db.execute("""SELECT r.data,h.recorded_at,h.pinned,
                                CASE WHEN recent_replays.duel_id IS NULL THEN 0 ELSE 1 END AS recent
                                FROM replays r
                                JOIN replay_history h ON h.user_id=r.user_id AND h.duel_id=r.duel_id
                                LEFT JOIN (SELECT duel_id FROM replay_history WHERE user_id=?
                                           ORDER BY recorded_at DESC,duel_id DESC LIMIT ?) recent_replays
                                    ON recent_replays.duel_id=r.duel_id
                                WHERE r.user_id=? AND r.duel_id=?""",
                             (user_id, REPLAY_RECENT_LIMIT, user_id, duel_id)).fetchone()
        return self._replay_metadata(json.loads(row["data"]), row, bool(row["recent"])) if row else None
