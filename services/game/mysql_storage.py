"""MySQL 8 / MariaDB player database. OCG card catalogs remain read-only SQLite."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import secrets
import ssl
import threading
import time

from .storage import (Storage, StorageConflict, StorageBusy, SCHEMA_VERSION,
                      SqliteStorage, default_player_state, merge_player_state, apply_outcome, REPLAY_RECENT_LIMIT)
from .ai_quota import quota_schema
from .friend_storage import friend_schema


class _Database:
    """Keep parameter binding and result shape identical across the adapters."""
    def __init__(self, connection):
        self.connection = connection
        self.cursors = []

    def execute(self, sql, parameters=()):
        cursor = self.connection.cursor()
        self.cursors.append(cursor)
        cursor.execute(sql.replace("?", "%s"), parameters)
        return cursor

    def close(self):
        for cursor in self.cursors:
            cursor.close()


class MySqlStorage(Storage):
    password_digest = staticmethod(SqliteStorage.password_digest)
    public_user = staticmethod(SqliteStorage.public_user)

    def __init__(self, config, initialize=True):
        try:
            import pymysql
        except ImportError as error:
            raise RuntimeError("MySQL driver missing. Install services/game/requirements.txt") from error
        self.driver = pymysql
        self.config = dict(config)
        self.path = f"{config.get('host', '127.0.0.1')}:{config.get('port', 3306)}/{config['name']}"
        self._lease_connection = None
        self._lease_guard = threading.RLock()
        self._lease_required = False
        self._lock_name = "ygo_fight:" + hashlib.sha256(config["name"].encode()).hexdigest()[:48]
        if initialize:
            self.initialize_schema()

    def initialize_schema(self):
        """Initialize the current schema after taking the server's service lock."""
        with self.connection() as db:
            db.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL) ENGINE=InnoDB")
            versions = [row["version"] for row in db.execute("SELECT version FROM schema_version").fetchall()]
            if versions and versions != [SCHEMA_VERSION]:
                raise ValueError("Player database schema does not match this server")
            for statement in self.schema():
                db.execute(statement)
            db.execute("INSERT IGNORE INTO online_capacity_lock VALUES (1)")
            db.execute("INSERT IGNORE INTO schema_version VALUES (?,?)", (SCHEMA_VERSION, int(time.time())))

    @staticmethod
    def schema():
        # Match SQLite NOCASE, which folds ASCII without conflating accented
        # or other Unicode usernames.
        username_key = "username"
        for upper, lower in zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"):
            username_key = f"REPLACE({username_key},'{upper}','{lower}')"
        return [
            f"""CREATE TABLE IF NOT EXISTS users (
                id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                username VARCHAR(32) COLLATE utf8mb4_bin NOT NULL,
                salt CHAR(32) CHARACTER SET ascii NOT NULL,
                password_hash VARCHAR(128) CHARACTER SET ascii NOT NULL,
                created_at BIGINT NOT NULL,
                username_key VARCHAR(32) COLLATE utf8mb4_bin
                    GENERATED ALWAYS AS ({username_key}) STORED UNIQUE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS sessions (
                token_hash CHAR(64) CHARACTER SET ascii PRIMARY KEY,
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                expires_at BIGINT NOT NULL, INDEX sessions_expiry(expires_at),
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB""",
            """CREATE TABLE IF NOT EXISTS online_sessions (
                token_hash CHAR(64) CHARACTER SET ascii PRIMARY KEY,
                expires_at BIGINT NOT NULL, INDEX online_sessions_expiry(expires_at),
                FOREIGN KEY(token_hash) REFERENCES sessions(token_hash) ON DELETE CASCADE) ENGINE=InnoDB""",
            """CREATE TABLE IF NOT EXISTS online_capacity_lock (
                id INTEGER PRIMARY KEY) ENGINE=InnoDB""",
            """CREATE TABLE IF NOT EXISTS items (
                kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL, data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(kind,user_id,id), INDEX items_owner(user_id,kind,updated_at),
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS preferences (
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS replays (
                duel_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL,
                PRIMARY KEY(duel_id,user_id), INDEX replays_owner(user_id,updated_at),
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS replay_history (
                duel_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                recorded_at BIGINT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(duel_id,user_id), INDEX replay_history_owner(user_id,recorded_at),
                INDEX replay_history_pinned(user_id,pinned),
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB""",
            """CREATE TABLE IF NOT EXISTS player_states (
                user_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS active_duels (
                duel_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS settled_duels (
                duel_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                data LONGTEXT NOT NULL, created_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
            """CREATE TABLE IF NOT EXISTS custom_lobbies (
                room_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                data LONGTEXT NOT NULL, updated_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
        ] + quota_schema(mysql=True) + friend_schema(mysql=True)

    def _connect(self):
        tls = self.config.get("tls", {})
        context = None
        if tls.get("enabled"):
            context = ssl.create_default_context(cafile=tls.get("ca") or None)
            context.check_hostname = tls.get("verify_identity", True)
            if tls.get("cert"):
                context.load_cert_chain(tls["cert"], tls.get("key") or None)
        return self.driver.connect(
            host=self.config.get("host", "127.0.0.1"), port=int(self.config.get("port", 3306)),
            user=self.config.get("user", "ygo_fight"), password=self.config.get("password", ""),
            database=self.config["name"], charset=self.config.get("charset", "utf8mb4"),
            connect_timeout=int(self.config.get("connect_timeout", 10)),
            read_timeout=int(self.config.get("read_timeout", 30)),
            write_timeout=int(self.config.get("write_timeout", 30)),
            cursorclass=self.driver.cursors.DictCursor, autocommit=False, ssl=context,
            # Expired-session cleanup must not gap-lock concurrent logins.
            init_command="SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED")

    @contextmanager
    def connection(self):
        if self._lease_required and not self.service_lock_alive():
            raise StorageBusy("Database service ownership lost; stop this server before restarting")
        connection = self._connect()
        db = _Database(connection)
        try:
            yield db
            if self._lease_required and not self.service_lock_alive():
                raise StorageBusy("Database service ownership lost during transaction")
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            db.close()
            connection.close()

    @contextmanager
    def _quota_transaction(self, user_id):
        with self.connection() as db:
            if not db.execute("SELECT 1 FROM users WHERE id=? FOR UPDATE", (user_id,)).fetchone():
                from .validation import ApiError
                raise ApiError("登录已过期，请重新登录", 401)
            yield db

    @contextmanager
    def _online_transaction(self):
        # All admission and cleanup transactions lock one stable row. Checking
        # COUNT before inserting without this lock would admit parallel users
        # past the limit, including from different storage adapter instances.
        with self.connection() as db:
            if not db.execute("SELECT id FROM online_capacity_lock WHERE id=1 FOR UPDATE").fetchone():
                raise RuntimeError("Online capacity schema has not been initialized")
            yield db

    @contextmanager
    def _friend_transaction(self, user_id, peer_id):
        # A durable row serializes only this pair, including their first
        # concurrent requests. Keeping it inactive on removal also prevents
        # late message/read requests from racing a replacement friendship.
        with self.connection() as db:
            self._friend_check_users(db, user_id, peer_id)
            pair = self._friend_pair(user_id, peer_id)
            # A duplicate-key UPDATE obtains an exclusive lock directly.
            # INSERT IGNORE would let two callers hold shared duplicate-key
            # locks and deadlock when both upgrade to SELECT FOR UPDATE.
            db.execute("""INSERT INTO friend_relationships (user_low,user_high,active,created_at)
                       VALUES (?,?,0,0) ON DUPLICATE KEY UPDATE user_low=VALUES(user_low)""", pair)
            db.execute("SELECT user_low FROM friend_relationships WHERE user_low=? AND user_high=? FOR UPDATE", pair).fetchone()
            yield db

    @staticmethod
    def _online_session(db, token_hash, now):
        return db.execute("SELECT user_id,expires_at FROM sessions WHERE token_hash=? AND expires_at>? FOR UPDATE",
                          (token_hash, now)).fetchone()

    def _store_online_session(self, db, token_hash, expires_at):
        self._upsert(db, "online_sessions", ("token_hash", "expires_at"),
                     (token_hash, expires_at), ("expires_at",))

    @staticmethod
    def _quota_code(db, field, value):
        if field not in ("id", "code_hash"):
            raise ValueError("Unknown quota code key")
        return db.execute("SELECT * FROM ai_redemption_codes WHERE " + field + "=? FOR UPDATE", (value,)).fetchone()

    def quota_identity_for_username(self, username):
        key = username.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
        with self.connection() as db:
            row = db.execute("SELECT id,username FROM users WHERE username_key=?", (key,)).fetchone()
            return dict(row) if row else None

    @contextmanager
    def service_lock(self):
        with self._lease_guard:
            if self._lease_required:
                raise StorageBusy("Server already holds a database lease")
            connection = self._connect()
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT GET_LOCK(%s,0) AS acquired", (self._lock_name,))
                    if cursor.fetchone()["acquired"] != 1:
                        raise StorageBusy("Another server is already using this player database")
                self._lease_connection = connection
                self._lease_required = True
            except Exception:
                connection.close()
                raise
        try:
            yield self
        finally:
            with self._lease_guard:
                try:
                    with connection.cursor() as cursor:
                        cursor.execute("SELECT RELEASE_LOCK(%s)", (self._lock_name,))
                except Exception:
                    pass
                if connection.open:
                    connection.close()
                self._lease_connection = None
                # Keep failure closed after releasing the lease.

    def service_lock_alive(self):
        with self._lease_guard:
            if not self._lease_required:
                return True
            connection = self._lease_connection
            if connection is None:
                return False
            try:
                connection.ping(reconnect=False)
                with connection.cursor() as cursor:
                    cursor.execute("SELECT IS_USED_LOCK(%s)=CONNECTION_ID() AS owned", (self._lock_name,))
                    return cursor.fetchone()["owned"] == 1
            except Exception:
                return False

    @staticmethod
    def _upsert(db, table, columns, values, updates):
        column_sql = ','.join(columns)
        db.execute(f"INSERT INTO {table} ({column_sql}) VALUES ({','.join('?' for _ in columns)}) ON DUPLICATE KEY UPDATE " +
                   ','.join(f"{key}=VALUES({key})" for key in updates), values)

    def create_user(self, username, password):
        uid, salt = secrets.token_hex(16), secrets.token_hex(16)
        digest = self.password_digest(password, salt)
        try:
            with self.connection() as db:
                db.execute("INSERT INTO users (id,username,salt,password_hash,created_at) VALUES (?,?,?,?,?)", (uid, username, salt, digest, int(time.time())))
        except self.driver.IntegrityError as error:
            if error.args[0] == 1062:
                raise StorageConflict("Username already exists") from error
            raise
        return {"id": uid, "username": username}

    def authenticate(self, username, password):
        username_key = username.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
        with self.connection() as db:
            row = db.execute("SELECT * FROM users WHERE username_key=?", (username_key,)).fetchone()
        digest = self.password_digest(password, row["salt"] if row else "0" * 32)
        if row and secrets.compare_digest(digest, row["password_hash"]):
            return self.public_user(row)
        return None

    def create_session(self, user_id):
        token = secrets.token_urlsafe(32)
        with self.connection() as db:
            db.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))
            db.execute("INSERT INTO sessions VALUES (?,?,?)", (hashlib.sha256(token.encode()).hexdigest(), user_id, int(time.time()) + 7 * 86400))
        return token

    def session_user(self, token):
        if not token:
            return None
        with self.connection() as db:
            row = db.execute("SELECT users.* FROM users JOIN sessions ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?",
                             (hashlib.sha256(token.encode()).hexdigest(), int(time.time()))).fetchone()
        return self.public_user(row) if row else None

    def delete_session(self, token):
        with self.connection() as db:
            db.execute("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))

    def list_items(self, kind, user_id):
        with self.connection() as db:
            return [json.loads(row["data"]) for row in db.execute("SELECT data FROM items WHERE kind=? AND user_id=? ORDER BY updated_at DESC,id", (kind, user_id)).fetchall()]

    def get_item(self, kind, user_id, item_id):
        with self.connection() as db:
            row = db.execute("SELECT data FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id)).fetchone()
        return json.loads(row["data"]) if row else None

    def put_item(self, kind, user_id, item):
        item = dict(item)
        item.setdefault("id", secrets.token_hex(12))
        with self.connection() as db:
            self._put_item(db, kind, user_id, item)
        return item

    def _put_item(self, db, kind, user_id, item):
        self._upsert(db, "items", ("kind", "user_id", "id", "data", "updated_at"),
                     (kind, user_id, item["id"], json.dumps(item, ensure_ascii=False), int(time.time())), ("data", "updated_at"))

    def delete_item(self, kind, user_id, item_id):
        with self.connection() as db:
            return db.execute("DELETE FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id)).rowcount > 0

    def batch_items(self, user_id, puts, deletes):
        with self.connection() as db:
            for kind, item_id in deletes:
                db.execute("DELETE FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id))
            for kind, item in puts:
                self._put_item(db, kind, user_id, item)

    def get_preferences(self, user_id):
        with self.connection() as db:
            row = db.execute("SELECT data FROM preferences WHERE user_id=?", (user_id,)).fetchone()
        return json.loads(row["data"]) if row else {}

    def put_preferences(self, user_id, preferences):
        preferences = dict(preferences)
        with self.connection() as db:
            self._upsert(db, "preferences", ("user_id", "data", "updated_at"),
                         (user_id, json.dumps(preferences, ensure_ascii=False), int(time.time())), ("data", "updated_at"))
        return preferences

    def list_replays(self, user_id):
        with self.connection() as db:
            rows = db.execute("""SELECT r.duel_id,r.updated_at,h.recorded_at,h.pinned,
                CASE WHEN recent_replays.duel_id IS NULL THEN 0 ELSE 1 END AS recent,
                JSON_EXTRACT(data,'$.players') AS players,
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.status')) AS status,
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.end_reason')) AS end_reason,
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.winner')) AS winner,
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.name')) AS name,
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.mode')) AS mode,
                JSON_EXTRACT(data,'$.turn') AS turns,
                coalesce(JSON_LENGTH(JSON_EXTRACT(data,'$.frames')),0) AS frame_count
                FROM replays r JOIN replay_history h ON h.user_id=r.user_id AND h.duel_id=r.duel_id
                LEFT JOIN (SELECT duel_id FROM replay_history WHERE user_id=?
                           ORDER BY recorded_at DESC,duel_id DESC LIMIT ?) recent_replays
                    ON recent_replays.duel_id=r.duel_id
                WHERE r.user_id=? ORDER BY h.recorded_at DESC,r.duel_id DESC""",
                              (user_id, REPLAY_RECENT_LIMIT, user_id)).fetchall()
        result = []
        for row in rows:
            players = [{"id": p.get("id"), "name": p.get("name", ""), "lp": p.get("lp", 0)} for p in json.loads(row["players"] or "[]")]
            winner = None if row["winner"] in (None, "null") else row["winner"]
            end_reason = None if row["end_reason"] in (None, "null") else row["end_reason"]
            result.append({"id": row["duel_id"], "players": players, "status": row["status"], "end_reason": end_reason, "winner": winner,
                           "winner_name": next((p["name"] for p in players if p["id"] == winner), None),
                           "updated_at": row["updated_at"], "name": row["name"] or "", "mode": row["mode"],
                           "turns": int(row["turns"] or 0), "frame_count": int(row["frame_count"]),
                           "pinned": bool(row["pinned"]), "recorded_at": row["recorded_at"] / 1_000_000, "recent": bool(row["recent"])})
        return result

    @staticmethod
    def _player_state(db, user_id, lock=False):
        # Lock the stable account row even before its optional state row exists.
        user = db.execute("SELECT username FROM users WHERE id=?" + (" FOR UPDATE" if lock else ""), (user_id,)).fetchone()
        if not user:
            raise ValueError("Unknown player")
        row = db.execute("SELECT data FROM player_states WHERE user_id=?", (user_id,)).fetchone()
        return json.loads(row["data"]) if row else default_player_state(user["username"])

    def _put_player_state(self, db, user_id, state):
        self._upsert(db, "player_states", ("user_id", "data", "updated_at"),
                     (user_id, json.dumps(state, ensure_ascii=False), int(time.time())), ("data", "updated_at"))

    def player_state(self, user_id):
        with self.connection() as db:
            return self._player_state(db, user_id)

    def patch_player_state(self, user_id, profile=None, progress=None):
        with self.connection() as db:
            state = merge_player_state(self._player_state(db, user_id, lock=True), profile, progress)
            self._put_player_state(db, user_id, state)
        return state

    def save_active_duel(self, duel_id, data):
        with self.connection() as db:
            if db.execute("SELECT 1 FROM settled_duels WHERE duel_id=?", (duel_id,)).fetchone():
                return
            self._upsert(db, "active_duels", ("duel_id", "data", "updated_at"),
                         (duel_id, json.dumps(dict(data, id=duel_id), ensure_ascii=False), int(time.time())), ("data", "updated_at"))

    def active_duels(self):
        with self.connection() as db:
            return [json.loads(row["data"]) for row in db.execute("SELECT data FROM active_duels ORDER BY updated_at,duel_id").fetchall()]

    def delete_active_duel(self, duel_id):
        with self.connection() as db:
            db.execute("DELETE FROM active_duels WHERE duel_id=?", (duel_id,))

    def save_lobby(self, room_id, data):
        with self.connection() as db:
            self._upsert(db, "custom_lobbies", ("room_id", "data", "updated_at"),
                         (room_id, json.dumps(dict(data, id=room_id), ensure_ascii=False), int(time.time())), ("data", "updated_at"))

    def lobbies(self):
        with self.connection() as db:
            return [json.loads(row["data"]) for row in db.execute("SELECT data FROM custom_lobbies ORDER BY updated_at,room_id").fetchall()]

    def delete_lobby(self, room_id):
        with self.connection() as db:
            db.execute('DELETE FROM custom_lobbies WHERE room_id=?', (room_id,))

    def settle_duel(self, duel_id, outcomes):
        if len({item["user_id"] for item in outcomes}) != len(outcomes):
            raise ValueError("Duplicate player outcome")
        try:
            with self.connection() as db:
                db.execute("INSERT INTO settled_duels VALUES (?,?,?)", (duel_id, json.dumps(outcomes, ensure_ascii=False), int(time.time())))
                for outcome in sorted(outcomes, key=lambda item: item["user_id"]):
                    state = apply_outcome(self._player_state(db, outcome["user_id"], lock=True), outcome)
                    self._put_player_state(db, outcome["user_id"], state)
                db.execute("DELETE FROM active_duels WHERE duel_id=?", (duel_id,))
        except self.driver.IntegrityError as error:
            if error.args[0] == 1062:
                return False
            raise
        return True
