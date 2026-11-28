"""Mutual friendships, private conversations and durable unread cursors.

An inactive relationship row remains as a conversation archive and stable
transaction lock. Removing a friend hides that conversation from both people;
accepting a later request restores their history and previous read positions.
"""
from __future__ import annotations

import json
import re
import secrets
import time

from .validation import ApiError, safe_text


def friend_schema(mysql=False):
    if mysql:
        identity = "VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin"
        return [
            f"""CREATE TABLE IF NOT EXISTS friend_relationships (
                user_low {identity} NOT NULL, user_high {identity} NOT NULL,
                active INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL,
                low_read_id BIGINT NOT NULL DEFAULT 0, high_read_id BIGINT NOT NULL DEFAULT 0,
                PRIMARY KEY(user_low,user_high), INDEX friend_relationships_high(user_high,active),
                FOREIGN KEY(user_low) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY(user_high) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB""",
            f"""CREATE TABLE IF NOT EXISTS friend_requests (
                id {identity} NOT NULL UNIQUE, user_low {identity} NOT NULL,
                user_high {identity} NOT NULL, sender_id {identity} NOT NULL,
                created_at BIGINT NOT NULL, PRIMARY KEY(user_low,user_high),
                INDEX friend_requests_high(user_high),
                FOREIGN KEY(user_low,user_high) REFERENCES friend_relationships(user_low,user_high)
                    ON DELETE CASCADE) ENGINE=InnoDB""",
            f"""CREATE TABLE IF NOT EXISTS friend_messages (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                user_low {identity} NOT NULL, user_high {identity} NOT NULL,
                sender_id {identity} NOT NULL, text TEXT NOT NULL,
                client_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                created_at BIGINT NOT NULL,
                UNIQUE KEY friend_message_retry(user_low,user_high,sender_id,client_id),
                INDEX friend_messages_pair(user_low,user_high,id),
                FOREIGN KEY(user_low,user_high) REFERENCES friend_relationships(user_low,user_high)
                    ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
        ]
    return [
        """CREATE TABLE IF NOT EXISTS friend_relationships (
            user_low TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            user_high TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            active INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
            low_read_id INTEGER NOT NULL DEFAULT 0, high_read_id INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(user_low,user_high))""",
        "CREATE INDEX IF NOT EXISTS friend_relationships_high ON friend_relationships(user_high,active)",
        """CREATE TABLE IF NOT EXISTS friend_requests (
            id TEXT NOT NULL UNIQUE, user_low TEXT NOT NULL, user_high TEXT NOT NULL,
            sender_id TEXT NOT NULL, created_at INTEGER NOT NULL,
            PRIMARY KEY(user_low,user_high),
            FOREIGN KEY(user_low,user_high) REFERENCES friend_relationships(user_low,user_high)
                ON DELETE CASCADE)""",
        "CREATE INDEX IF NOT EXISTS friend_requests_high ON friend_requests(user_high)",
        """CREATE TABLE IF NOT EXISTS friend_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_low TEXT NOT NULL, user_high TEXT NOT NULL,
            sender_id TEXT NOT NULL, text TEXT NOT NULL, client_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(user_low,user_high,sender_id,client_id),
            FOREIGN KEY(user_low,user_high) REFERENCES friend_relationships(user_low,user_high)
                ON DELETE CASCADE)""",
        "CREATE INDEX IF NOT EXISTS friend_messages_pair ON friend_messages(user_low,user_high,id)",
    ]


class FriendStorageMixin:
    @staticmethod
    def _friend_pair(user_id, peer_id):
        if user_id == peer_id:
            raise ApiError("不能添加自己为好友", 409)
        return tuple(sorted((user_id, peer_id)))

    @staticmethod
    def _friend_check_users(db, user_id, peer_id=None):
        if not db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
            raise ApiError("登录已过期，请重新登录", 401)
        if peer_id is not None and not db.execute("SELECT 1 FROM users WHERE id=?", (peer_id,)).fetchone():
            raise ApiError("玩家不存在", 404)

    @staticmethod
    def _friend_public_person(row):
        profile = json.loads(row["data"]).get("profile", {}) if row["data"] else {}
        preferences = json.loads(row["preference_data"]) if row["preference_data"] else {}
        appearance = preferences.get("appearance") or {}
        face = appearance.get("face") if isinstance(appearance, dict) else None
        slots = preferences.get("appearance_slots")
        duel = slots.get("Duel") if isinstance(slots, dict) else None
        personal = duel.get("0") if isinstance(duel, dict) else None
        # The appearance editor stores this account's portrait in Duel slot 0.
        # Viewing overrides describe other players, not the account's identity.
        if isinstance(personal, dict):
            face = personal.get("face", face)
        return {"id": row["id"], "username": row["username"],
                "display_name": preferences.get("display_name") or profile.get("display_name") or row["username"],
                "avatar": face or profile.get("avatar") or "", "online": bool(row["online"])}

    @classmethod
    def _friend_person(cls, db, user_id, now):
        row = db.execute("""SELECT u.id,u.username,p.data,q.data AS preference_data,
            CASE WHEN EXISTS (SELECT 1 FROM sessions s JOIN online_sessions o USING(token_hash)
                WHERE s.user_id=u.id AND s.expires_at>? AND o.expires_at>?)
                THEN 1 ELSE 0 END AS online
            FROM users u LEFT JOIN player_states p ON p.user_id=u.id
            LEFT JOIN preferences q ON q.user_id=u.id WHERE u.id=?""",
                         (now, now, user_id)).fetchone()
        return cls._friend_public_person(row) if row else None

    @staticmethod
    def _friend_active(db, pair):
        row = db.execute("SELECT * FROM friend_relationships WHERE user_low=? AND user_high=?", pair).fetchone()
        if not row or not row["active"]:
            raise ApiError("好友关系不存在，请刷新好友列表", 404)
        return row

    @staticmethod
    def _friend_message(row):
        return {field: row[field] for field in ("id", "sender_id", "text", "created_at", "client_id")}

    def friends_snapshot(self, user_id):
        now = int(time.time())
        with self.connection() as db:
            self._friend_check_users(db, user_id)
            # Both lists are bulk queries. Heartbeats must not open a query
            # for every friend just to refresh presence and unread badges.
            relationships = db.execute("""SELECT u.id,u.username,p.data,q.data AS preference_data,
                CASE WHEN EXISTS (SELECT 1 FROM sessions s JOIN online_sessions o USING(token_hash)
                    WHERE s.user_id=u.id AND s.expires_at>? AND o.expires_at>?) THEN 1 ELSE 0 END AS online,
                (SELECT count(*) FROM friend_messages unread WHERE unread.user_low=r.user_low
                    AND unread.user_high=r.user_high AND unread.sender_id=u.id
                    AND unread.id>CASE WHEN r.user_low=? THEN r.low_read_id ELSE r.high_read_id END) AS unread_count,
                m.id AS last_id,m.sender_id AS last_sender_id,m.text AS last_text,m.created_at AS last_created_at
                FROM friend_relationships r
                JOIN users u ON u.id=CASE WHEN r.user_low=? THEN r.user_high ELSE r.user_low END
                LEFT JOIN player_states p ON p.user_id=u.id LEFT JOIN preferences q ON q.user_id=u.id
                LEFT JOIN friend_messages m ON m.id=(SELECT max(latest.id) FROM friend_messages latest
                    WHERE latest.user_low=r.user_low AND latest.user_high=r.user_high)
                WHERE r.active=1 AND (r.user_low=? OR r.user_high=?)""",
                                       (now, now, user_id, user_id, user_id, user_id)).fetchall()
            items = []
            for relation in relationships:
                person = self._friend_public_person(relation)
                person["unread_count"] = int(relation["unread_count"])
                person["last_message"] = ({field: relation["last_" + field] for field in ("id", "sender_id", "text", "created_at")}
                                          if relation["last_id"] else None)
                items.append(person)
            items.sort(key=lambda item: (not item["online"], -(item["last_message"] or {}).get("id", 0), item["username"].lower(), item["id"]))
            requests = {"incoming": [], "outgoing": []}
            rows = db.execute("""SELECT r.id AS request_id,r.sender_id,r.created_at,
                u.id,u.username,p.data,q.data AS preference_data,
                CASE WHEN EXISTS (SELECT 1 FROM sessions s JOIN online_sessions o USING(token_hash)
                    WHERE s.user_id=u.id AND s.expires_at>? AND o.expires_at>?) THEN 1 ELSE 0 END AS online
                FROM friend_requests r
                JOIN users u ON u.id=CASE WHEN r.user_low=? THEN r.user_high ELSE r.user_low END
                LEFT JOIN player_states p ON p.user_id=u.id LEFT JOIN preferences q ON q.user_id=u.id
                WHERE r.user_low=? OR r.user_high=? ORDER BY r.created_at DESC,r.id DESC""",
                              (now, now, user_id, user_id, user_id)).fetchall()
            for row in rows:
                bucket = "outgoing" if row["sender_id"] == user_id else "incoming"
                requests[bucket].append({"id": row["request_id"], "user": self._friend_public_person(row), "created_at": row["created_at"]})
            return {"items": items, "requests": requests}

    def friend_search(self, user_id, username):
        username = safe_text(username, "用户名", 32)
        if not username:
            raise ApiError("请输入完整用户名")
        found = self.user_for_username(username)
        with self.connection() as db:
            self._friend_check_users(db, user_id)
            if not found:
                return None
            person = self._friend_person(db, found["id"], int(time.time()))
            if person is None:
                return None
            relationship = "self" if found["id"] == user_id else "none"
            if relationship != "self":
                pair = self._friend_pair(user_id, found["id"])
                row = db.execute("SELECT active FROM friend_relationships WHERE user_low=? AND user_high=?", pair).fetchone()
                request = db.execute("SELECT id,sender_id FROM friend_requests WHERE user_low=? AND user_high=?", pair).fetchone()
                if row and row["active"]:
                    relationship = "friend"
                elif request:
                    relationship = "outgoing" if request["sender_id"] == user_id else "incoming"
                    person["request_id"] = request["id"]
            person["relationship"] = relationship
            return person

    def friend_request(self, user_id, username):
        username = safe_text(username, "用户名", 32)
        if not username:
            raise ApiError("请输入完整用户名")
        peer = self.user_for_username(username)
        if not peer:
            raise ApiError("未找到该用户名的玩家", 404)
        pair = self._friend_pair(user_id, peer["id"])
        with self._friend_transaction(user_id, peer["id"]) as db:
            relation = db.execute("SELECT active FROM friend_relationships WHERE user_low=? AND user_high=?", pair).fetchone()
            if relation["active"]:
                raise ApiError("你们已经是好友", 409)
            pending = db.execute("SELECT sender_id FROM friend_requests WHERE user_low=? AND user_high=?", pair).fetchone()
            if pending and pending["sender_id"] != user_id:
                raise ApiError("对方已发送好友申请，请接受申请", 409)
            if not pending:
                db.execute("INSERT INTO friend_requests (id,user_low,user_high,sender_id,created_at) VALUES (?,?,?,?,?)",
                           (secrets.token_hex(16), *pair, user_id, int(time.time())))
        return self.friends_snapshot(user_id)

    def _friend_request_action(self, user_id, request_id, action):
        with self.connection() as db:
            found = db.execute("SELECT * FROM friend_requests WHERE id=?", (request_id,)).fetchone()
            if not found or user_id not in (found["user_low"], found["user_high"]):
                raise ApiError("好友申请不存在或已处理", 404)
            peer = found["user_high"] if found["user_low"] == user_id else found["user_low"]
        pair = self._friend_pair(user_id, peer)
        with self._friend_transaction(user_id, peer) as db:
            request = db.execute("SELECT * FROM friend_requests WHERE id=? AND user_low=? AND user_high=?", (request_id, *pair)).fetchone()
            if not request or (request["sender_id"] == user_id) != (action == "cancel"):
                raise ApiError("好友申请不存在或已处理", 404)
            if action == "accept":
                db.execute("UPDATE friend_relationships SET active=1,created_at=? WHERE user_low=? AND user_high=?",
                           (int(time.time()), *pair))
            db.execute("DELETE FROM friend_requests WHERE id=?", (request_id,))
        return self.friends_snapshot(user_id)

    def friend_accept(self, user_id, request_id):
        return self._friend_request_action(user_id, request_id, "accept")

    def friend_reject(self, user_id, request_id):
        return self._friend_request_action(user_id, request_id, "reject")

    def friend_cancel(self, user_id, request_id):
        return self._friend_request_action(user_id, request_id, "cancel")

    def friend_remove(self, user_id, peer_id):
        pair = self._friend_pair(user_id, peer_id)
        with self._friend_transaction(user_id, peer_id) as db:
            self._friend_active(db, pair)
            db.execute("UPDATE friend_relationships SET active=0 WHERE user_low=? AND user_high=?", pair)
            db.execute("DELETE FROM friend_requests WHERE user_low=? AND user_high=?", pair)
        return self.friends_snapshot(user_id)

    def friend_messages(self, user_id, peer_id, before=None, limit=50, after=None):
        pair = self._friend_pair(user_id, peer_id)
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ApiError("每页消息数需为 1 至 100")
        if before is not None and (type(before) is not int or before < 1):
            raise ApiError("消息游标格式不正确")
        if after is not None and (type(after) is not int or after < 0):
            raise ApiError("消息游标格式不正确")
        if before is not None and after is not None:
            raise ApiError("before 和 after 不能同时使用")
        with self._friend_transaction(user_id, peer_id) as db:
            self._friend_active(db, pair)
            if after is not None:
                rows = db.execute("""SELECT * FROM friend_messages WHERE user_low=? AND user_high=?
                    AND id>? ORDER BY id ASC LIMIT ?""", (*pair, after, limit + 1)).fetchall()
                return {"items": [self._friend_message(row) for row in rows[:limit]], "has_more": len(rows) > limit}
            rows = db.execute("SELECT * FROM friend_messages WHERE user_low=? AND user_high=?"
                              + (" AND id<?" if before is not None else "") + " ORDER BY id DESC LIMIT ?",
                              (*pair, *((before,) if before is not None else ()), limit + 1)).fetchall()
            return {"items": [self._friend_message(row) for row in reversed(rows[:limit])], "has_more": len(rows) > limit}

    def friend_send(self, user_id, peer_id, text, client_id):
        pair = self._friend_pair(user_id, peer_id)
        text = safe_text(text, "消息内容", 2000)
        if not text:
            raise ApiError("消息不能为空")
        if not isinstance(client_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", client_id):
            raise ApiError("消息请求标识格式不正确")
        with self._friend_transaction(user_id, peer_id) as db:
            self._friend_active(db, pair)
            previous = db.execute("""SELECT * FROM friend_messages WHERE user_low=? AND user_high=?
                AND sender_id=? AND client_id=?""", (*pair, user_id, client_id)).fetchone()
            if previous:
                if previous["text"] != text:
                    raise ApiError("该消息请求标识已用于其他内容", 409)
                return self._friend_message(previous)
            db.execute("""INSERT INTO friend_messages (user_low,user_high,sender_id,text,client_id,created_at)
                VALUES (?,?,?,?,?,?)""", (*pair, user_id, text, client_id, int(time.time())))
            row = db.execute("""SELECT * FROM friend_messages WHERE user_low=? AND user_high=?
                AND sender_id=? AND client_id=?""", (*pair, user_id, client_id)).fetchone()
            return self._friend_message(row)

    def friend_read(self, user_id, peer_id, through_id):
        pair = self._friend_pair(user_id, peer_id)
        if type(through_id) is not int or through_id < 0:
            raise ApiError("已读消息标识格式不正确")
        with self._friend_transaction(user_id, peer_id) as db:
            relation = self._friend_active(db, pair)
            if through_id and not db.execute("SELECT 1 FROM friend_messages WHERE user_low=? AND user_high=? AND id=?", (*pair, through_id)).fetchone():
                raise ApiError("消息不存在", 404)
            column = "low_read_id" if pair[0] == user_id else "high_read_id"
            if through_id > relation[column]:
                db.execute(f"UPDATE friend_relationships SET {column}=? WHERE user_low=? AND user_high=?", (through_id, *pair))
        return self.friends_snapshot(user_id)
