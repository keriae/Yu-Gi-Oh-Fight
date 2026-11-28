"""Player persistence boundary shared by SQLite and MySQL/MariaDB adapters."""
from __future__ import annotations

from abc import ABC, abstractmethod
from contextlib import contextmanager
import copy
from pathlib import Path
import hashlib
import json
import secrets
import sqlite3
import threading
import time

from .ai_quota import QuotaStorageMixin, quota_schema
from .replay_storage import REPLAY_RECENT_LIMIT, ReplayStorageMixin
from .friend_storage import FriendStorageMixin, friend_schema


SCHEMA_VERSION = 1


class StorageBusy(RuntimeError):
    """A different game server owns this player database."""


class StorageConflict(sqlite3.IntegrityError):
    """An identity already exists, independent of the database driver."""


def default_player_state(username=""):
    return {"profile": {"display_name": username, "bio": "", "avatar": ""},
            "stats": {"duels": 0, "wins": 0, "losses": 0, "draws": 0,
                      "aborted": 0, "by_mode": {}},
            "progress": {"academy": {}, "puzzles": {}}, "updated_at": 0}


def merge_player_state(state, profile=None, progress=None):
    # Only trusted server code supplies progress. HTTP callers cannot set wins.
    if profile:
        state["profile"].update(profile)
    if progress:
        for kind, entries in progress.items():
            state["progress"].setdefault(kind, {}).update(entries)
    state["updated_at"] = int(time.time())
    return state


def apply_outcome(state, outcome):
    result = outcome["result"]
    if result not in ("win", "loss", "draw", "aborted"):
        raise ValueError("Invalid duel outcome")
    stats = state["stats"]
    mode = outcome.get("mode", "duel")
    per_mode = stats.setdefault("by_mode", {}).setdefault(mode,
        {"duels": 0, "wins": 0, "losses": 0, "draws": 0, "aborted": 0})
    counter = {"win": "wins", "loss": "losses", "draw": "draws", "aborted": "aborted"}[result]
    for group in (stats, per_mode):
        group[counter] = group.get(counter, 0) + 1
        if result != "aborted":
            group["duels"] = group.get("duels", 0) + 1
    for key, bucket in (("academy_id", "academy"), ("puzzle_id", "puzzles")):
        if not outcome.get(key):
            continue
        progress = state["progress"].setdefault(bucket, {}).setdefault(outcome[key],
            {"attempts": 0, "wins": 0, "completed": False})
        # An attempt means a settled run, including an interrupted run.
        progress["attempts"] += 1
        if result == "win":
            progress["wins"] += 1
            progress["completed"] = True
        progress["last_result"] = result
        progress["updated_at"] = int(time.time())
    state["updated_at"] = int(time.time())
    return state


class Storage(FriendStorageMixin, ReplayStorageMixin, QuotaStorageMixin, ABC):
    def user_for_username(self, username):
        # Resolve the same unique identity key used by authentication and quota
        # administration. MySQL supplies its matching ASCII-folded adapter.
        return self.quota_identity_for_username(username)

    @abstractmethod
    def _online_transaction(self): ...
    @abstractmethod
    def _friend_transaction(self, user_id, peer_id): ...
    @abstractmethod
    def _store_online_session(self, db, token_hash, expires_at): ...

    @staticmethod
    def _online_session(db, token_hash, now):
        return db.execute("SELECT user_id,expires_at FROM sessions WHERE token_hash=? AND expires_at>?",
                          (token_hash, now)).fetchone()

    @staticmethod
    def _prune_online_sessions(db, now):
        db.execute("""DELETE FROM online_sessions WHERE expires_at<=? OR token_hash NOT IN
                   (SELECT token_hash FROM sessions WHERE expires_at>?)""", (now, now))

    @staticmethod
    def _count_online_users(db, now):
        row = db.execute("""SELECT COUNT(DISTINCT sessions.user_id) AS online_users
                          FROM online_sessions JOIN sessions USING(token_hash)
                          WHERE online_sessions.expires_at>? AND sessions.expires_at>?""", (now, now)).fetchone()
        return int(row["online_users"])

    def try_online_session(self, token, max_users, ttl_seconds=120, now=None):
        """Atomically admit or renew a valid session; distinct accounts own seats."""
        if type(max_users) is not int or max_users < 1 or type(ttl_seconds) is not int or ttl_seconds < 1:
            raise ValueError("Online capacity and lease duration must be positive integers")
        if not token:
            return False
        now = int(time.time() if now is None else now)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with self._online_transaction() as db:
            # MySQL locks this session before pruning. This keeps logout's
            # cascading deletion and lease admission in a consistent order.
            session = self._online_session(db, token_hash, now)
            self._prune_online_sessions(db, now)
            if not session:
                return False
            existing = db.execute("""SELECT 1 FROM online_sessions JOIN sessions USING(token_hash)
                                     WHERE sessions.user_id=? AND online_sessions.expires_at>?
                                       AND sessions.expires_at>? LIMIT 1""",
                                  (session["user_id"], now, now)).fetchone()
            if not existing and self._count_online_users(db, now) >= max_users:
                return False
            self._store_online_session(db, token_hash, min(now + ttl_seconds, session["expires_at"]))
        return True

    def release_online_session(self, token):
        """Release this device only; other live sessions keep their user's seat."""
        if not token:
            return
        with self._online_transaction() as db:
            db.execute("DELETE FROM online_sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))

    def online_user_count(self, now=None):
        now = int(time.time() if now is None else now)
        with self._online_transaction() as db:
            self._prune_online_sessions(db, now)
            return self._count_online_users(db, now)

    @abstractmethod
    def _quota_transaction(self, user_id): ...
    @abstractmethod
    def _quota_code(self, db, field, value): ...
    @abstractmethod
    def initialize_schema(self) -> None: ...
    @abstractmethod
    def player_state(self, user_id: str) -> dict: ...
    @abstractmethod
    def patch_player_state(self, user_id: str, profile=None, progress=None) -> dict: ...
    @abstractmethod
    def save_active_duel(self, duel_id: str, data: dict) -> None: ...
    @abstractmethod
    def active_duels(self) -> list: ...
    @abstractmethod
    def delete_active_duel(self, duel_id: str) -> None: ...
    @abstractmethod
    def save_lobby(self, room_id: str, data: dict) -> None: ...
    @abstractmethod
    def lobbies(self) -> list: ...
    @abstractmethod
    def delete_lobby(self, room_id: str) -> None: ...
    @abstractmethod
    def settle_duel(self, duel_id: str, outcomes: list) -> bool: ...
    @abstractmethod
    def create_user(self, username: str, password: str) -> dict: ...
    @abstractmethod
    def authenticate(self, username: str, password: str) -> dict | None: ...
    @abstractmethod
    def create_session(self, user_id: str) -> str: ...
    @abstractmethod
    def session_user(self, token: str) -> dict | None: ...
    @abstractmethod
    def delete_session(self, token: str) -> None: ...
    @abstractmethod
    def list_items(self, kind: str, user_id: str) -> list: ...
    @abstractmethod
    def get_item(self, kind: str, user_id: str, item_id: str) -> dict | None: ...
    @abstractmethod
    def put_item(self, kind: str, user_id: str, item: dict) -> dict: ...
    @abstractmethod
    def delete_item(self, kind: str, user_id: str, item_id: str) -> bool: ...
    @abstractmethod
    def batch_items(self, user_id: str, puts: list, deletes: list) -> None: ...
    @abstractmethod
    def get_preferences(self, user_id: str) -> dict: ...
    @abstractmethod
    def put_preferences(self, user_id: str, preferences: dict) -> dict: ...
    @abstractmethod
    def list_replays(self, user_id: str) -> list: ...


class SqliteStorage(Storage):
    def __init__(self, path, initialize=True):
        self.path = str(path)
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self._lease_file = None
        self._lease_required = False
        if initialize:
            self.initialize_schema()

    def initialize_schema(self):
        """Initialize the current schema after taking the server's service lock."""
        with self.connection() as db:
            db.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)")
            versions = [row[0] for row in db.execute("SELECT version FROM schema_version").fetchall()]
            if versions and versions != [SCHEMA_VERSION]:
                raise ValueError("Player database schema does not match this server")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                    salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
                    expires_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS online_sessions (
                    token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS items (
                    kind TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
                    id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
                    PRIMARY KEY(kind,user_id,id));
                CREATE TABLE IF NOT EXISTS replays (
                    duel_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
                    data TEXT NOT NULL, updated_at INTEGER NOT NULL,
                    PRIMARY KEY(duel_id,user_id));
                CREATE TABLE IF NOT EXISTS replay_history (
                    duel_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
                    recorded_at INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(duel_id,user_id));
                CREATE TABLE IF NOT EXISTS preferences (
                    user_id TEXT PRIMARY KEY REFERENCES users(id),
                    data TEXT NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS player_states (
                    user_id TEXT PRIMARY KEY REFERENCES users(id),
                    data TEXT NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS active_duels (
                    duel_id TEXT PRIMARY KEY, data TEXT NOT NULL,
                    updated_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS settled_duels (
                    duel_id TEXT PRIMARY KEY, data TEXT NOT NULL,
                    created_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS custom_lobbies (
                    room_id TEXT PRIMARY KEY, data TEXT NOT NULL,
                    updated_at INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
                CREATE INDEX IF NOT EXISTS online_sessions_expiry ON online_sessions(expires_at);
                CREATE INDEX IF NOT EXISTS items_owner ON items(user_id,kind,updated_at);
                CREATE INDEX IF NOT EXISTS replays_owner ON replays(user_id,updated_at);
                CREATE INDEX IF NOT EXISTS replay_history_owner ON replay_history(user_id,recorded_at);
                CREATE INDEX IF NOT EXISTS replay_history_pinned ON replay_history(user_id,pinned);
            """)
            for statement in quota_schema():
                db.execute(statement)
            for statement in friend_schema():
                db.execute(statement)
            db.execute("CREATE INDEX IF NOT EXISTS ai_reservations_expiry ON ai_reservations(user_id,status,expires_at)")
            db.execute("CREATE INDEX IF NOT EXISTS ai_redemption_created ON ai_redemption_codes(created_at)")
            db.execute("INSERT OR IGNORE INTO schema_version VALUES (?,?)", (SCHEMA_VERSION, int(time.time())))
        try:
            Path(self.path).chmod(0o600)
        except OSError:
            pass

    @contextmanager
    def service_lock(self):
        import fcntl
        import os
        with self.lock:
            if self._lease_required:
                raise StorageBusy("Server already holds a database lease")
            path = Path(self.path).resolve().with_suffix(Path(self.path).suffix + ".server.lock")
            descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
            lease_file = os.fdopen(descriptor, "w")
            try:
                fcntl.flock(lease_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                lease_file.close()
                raise StorageBusy("Another server is already using this player database") from error
            self._lease_file = lease_file
            self._lease_required = True
        try:
            yield self
        finally:
            with self.lock:
                fcntl.flock(lease_file.fileno(), fcntl.LOCK_UN)
                lease_file.close()
                self._lease_file = None

    def service_lock_alive(self):
        return not self._lease_required or self._lease_file is not None and not self._lease_file.closed

    @contextmanager
    def connection(self):
        with self.lock:
            if not self.service_lock_alive():
                raise StorageBusy("Database service ownership lost")
            db = sqlite3.connect(self.path, timeout=15)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA journal_mode=WAL")
            try:
                yield db
                if not self.service_lock_alive():
                    raise StorageBusy("Database service ownership lost during transaction")
                db.commit()
            except Exception:
                db.rollback()
                raise
            finally:
                db.close()

    @contextmanager
    def _quota_transaction(self, user_id):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
                from .validation import ApiError
                raise ApiError("登录已过期，请重新登录", 401)
            yield db

    @contextmanager
    def _online_transaction(self):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @contextmanager
    def _friend_transaction(self, user_id, peer_id):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            self._friend_check_users(db, user_id, peer_id)
            pair = self._friend_pair(user_id, peer_id)
            db.execute("""INSERT INTO friend_relationships (user_low,user_high,active,created_at)
                       VALUES (?,?,0,0) ON CONFLICT(user_low,user_high) DO NOTHING""", pair)
            yield db

    @staticmethod
    def _store_online_session(db, token_hash, expires_at):
        db.execute("""INSERT INTO online_sessions VALUES (?,?) ON CONFLICT(token_hash)
                   DO UPDATE SET expires_at=excluded.expires_at""", (token_hash, expires_at))

    @staticmethod
    def _quota_code(db, field, value):
        if field not in ("id", "code_hash"):
            raise ValueError("Unknown quota code key")
        return db.execute("SELECT * FROM ai_redemption_codes WHERE " + field + "=?", (value,)).fetchone()

    @staticmethod
    def password_digest(password, salt):
        return hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()

    @staticmethod
    def public_user(row):
        return {"id": row["id"], "username": row["username"]}

    def create_user(self, username, password):
        salt = secrets.token_hex(16)
        uid = secrets.token_hex(16)
        digest = self.password_digest(password, salt)
        try:
            with self.connection() as db:
                db.execute("INSERT INTO users VALUES (?,?,?,?,?)", (uid, username, salt, digest, int(time.time())))
        except sqlite3.IntegrityError as error:
            raise StorageConflict("Username already exists") from error
        return {"id": uid, "username": username}

    def authenticate(self, username, password):
        with self.connection() as db:
            row = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        # Similar work for unknown usernames prevents a cheap username timing oracle.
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
            row = db.execute("SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?", (hashlib.sha256(token.encode()).hexdigest(), int(time.time()))).fetchone()
        return self.public_user(row) if row else None

    def delete_session(self, token):
        with self.connection() as db:
            db.execute("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))

    def list_items(self, kind, user_id):
        with self.connection() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT data FROM items WHERE kind=? AND user_id=? ORDER BY updated_at DESC, id", (kind, user_id))]

    def get_item(self, kind, user_id, item_id):
        with self.connection() as db:
            row = db.execute("SELECT data FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id)).fetchone()
        return json.loads(row[0]) if row else None

    def put_item(self, kind, user_id, item):
        item = dict(item)
        item.setdefault("id", secrets.token_hex(12))
        with self.connection() as db:
            db.execute("INSERT INTO items VALUES (?,?,?,?,?) ON CONFLICT(kind,user_id,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at", (kind, user_id, item["id"], json.dumps(item, ensure_ascii=False), int(time.time())))
        return item

    def delete_item(self, kind, user_id, item_id):
        with self.connection() as db:
            return db.execute("DELETE FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id)).rowcount > 0

    def batch_items(self, user_id, puts, deletes):
        """Atomically maintain groups, decks and profile references for one user."""
        with self.connection() as db:
            for kind, item_id in deletes:
                db.execute("DELETE FROM items WHERE kind=? AND user_id=? AND id=?", (kind, user_id, item_id))
            for kind, item in puts:
                db.execute("INSERT INTO items VALUES (?,?,?,?,?) ON CONFLICT(kind,user_id,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
                           (kind, user_id, item["id"], json.dumps(item, ensure_ascii=False), int(time.time())))

    def get_preferences(self, user_id):
        with self.connection() as db:
            row = db.execute("SELECT data FROM preferences WHERE user_id=?", (user_id,)).fetchone()
        return json.loads(row[0]) if row else {}

    def put_preferences(self, user_id, preferences):
        preferences = dict(preferences)
        with self.connection() as db:
            db.execute("INSERT INTO preferences VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at", (user_id, json.dumps(preferences, ensure_ascii=False), int(time.time())))
        return preferences

    def list_replays(self, user_id):
        with self.connection() as db:
            # The directory does not need to read hundreds of complete scene
            # histories into Python merely to display names and frame counts.
            rows = db.execute("""SELECT r.duel_id,r.updated_at,h.recorded_at,h.pinned,
                CASE WHEN recent_replays.duel_id IS NULL THEN 0 ELSE 1 END AS recent,
                json_extract(data,'$.players') AS players,
                json_extract(data,'$.status') AS status,
                json_extract(data,'$.end_reason') AS end_reason,
                json_extract(data,'$.winner') AS winner,
                json_extract(data,'$.name') AS name,
                json_extract(data,'$.mode') AS mode,
                json_extract(data,'$.turn') AS turns,
                coalesce(json_array_length(data,'$.frames'),0) AS frame_count
                FROM replays r JOIN replay_history h ON h.user_id=r.user_id AND h.duel_id=r.duel_id
                LEFT JOIN (SELECT duel_id FROM replay_history WHERE user_id=?
                           ORDER BY recorded_at DESC,duel_id DESC LIMIT ?) recent_replays
                    ON recent_replays.duel_id=r.duel_id
                WHERE r.user_id=? ORDER BY h.recorded_at DESC,r.duel_id DESC""",
                              (user_id, REPLAY_RECENT_LIMIT, user_id)).fetchall()
        items = []
        for row in rows:
            players = [{"id": p.get("id"), "name": p.get("name", ""), "lp": p.get("lp", 0)} for p in json.loads(row["players"] or "[]")]
            winner = row["winner"]
            winner_name = next((p["name"] for p in players if p["id"] == winner), None)
            items.append({"id": row["duel_id"], "players": players, "status": row["status"], "end_reason": row["end_reason"], "winner": winner, "winner_name": winner_name, "updated_at": row["updated_at"],
                          "name": row["name"] or "", "mode": row["mode"], "turns": row["turns"] or 0, "frame_count": row["frame_count"],
                          "pinned": bool(row["pinned"]), "recorded_at": row["recorded_at"] / 1_000_000, "recent": bool(row["recent"])})
        return items


    @staticmethod
    def _player_state(db, user_id):
        row = db.execute("SELECT data FROM player_states WHERE user_id=?", (user_id,)).fetchone()
        if row:
            return json.loads(row[0])
        user = db.execute("SELECT username FROM users WHERE id=?", (user_id,)).fetchone()
        if not user:
            raise ValueError("Unknown player")
        return default_player_state(user[0])

    @staticmethod
    def _put_player_state(db, user_id, state):
        db.execute("INSERT INTO player_states VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
                   (user_id, json.dumps(state, ensure_ascii=False), int(time.time())))

    def player_state(self, user_id):
        with self.connection() as db:
            return self._player_state(db, user_id)

    def patch_player_state(self, user_id, profile=None, progress=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            state = merge_player_state(self._player_state(db, user_id), profile, progress)
            self._put_player_state(db, user_id, state)
        return state

    def save_active_duel(self, duel_id, data):
        data = dict(data, id=duel_id)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM settled_duels WHERE duel_id=?", (duel_id,)).fetchone():
                return
            db.execute("INSERT INTO active_duels VALUES (?,?,?) ON CONFLICT(duel_id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
                       (duel_id, json.dumps(data, ensure_ascii=False), int(time.time())))

    def active_duels(self):
        with self.connection() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT data FROM active_duels ORDER BY updated_at,duel_id")]

    def delete_active_duel(self, duel_id):
        with self.connection() as db:
            db.execute("DELETE FROM active_duels WHERE duel_id=?", (duel_id,))

    def save_lobby(self, room_id, data):
        with self.connection() as db:
            db.execute("INSERT INTO custom_lobbies VALUES (?,?,?) ON CONFLICT(room_id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
                       (room_id, json.dumps(dict(data, id=room_id), ensure_ascii=False), int(time.time())))

    def lobbies(self):
        with self.connection() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT data FROM custom_lobbies ORDER BY updated_at,room_id")]

    def delete_lobby(self, room_id):
        with self.connection() as db:
            db.execute('DELETE FROM custom_lobbies WHERE room_id=?', (room_id,))

    def settle_duel(self, duel_id, outcomes):
        # Serialize the idempotency marker and all players' counters together.
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM settled_duels WHERE duel_id=?", (duel_id,)).fetchone():
                return False
            if len({item["user_id"] for item in outcomes}) != len(outcomes):
                raise ValueError("Duplicate player outcome")
            db.execute("INSERT INTO settled_duels VALUES (?,?,?)", (duel_id, json.dumps(outcomes, ensure_ascii=False), int(time.time())))
            for outcome in sorted(outcomes, key=lambda item: item["user_id"]):
                state = apply_outcome(self._player_state(db, outcome["user_id"]), outcome)
                self._put_player_state(db, outcome["user_id"], state)
            db.execute("DELETE FROM active_duels WHERE duel_id=?", (duel_id,))
        return True


def create_storage(config, initialize=True):
    # Raw programmatic configurations follow the same MySQL default as CLI
    # startup. SQLite always requires an explicit driver choice.
    from .config import DEFAULTS
    database = copy.deepcopy(DEFAULTS["database"])
    supplied = config.get("database", {})
    if not isinstance(supplied, dict):
        raise ValueError("database must be a configuration object")
    for key, value in supplied.items():
        if isinstance(database.get(key), dict) and isinstance(value, dict):
            database[key].update(value)
        else:
            database[key] = value
    driver = database["driver"]
    if driver == "sqlite":
        data_dir = config.get("data_dir", DEFAULTS["data_dir"])
        return SqliteStorage(database.get("sqlite_path") or Path(data_dir) / "players.sqlite3", initialize=initialize)
    if driver in ("mysql", "mariadb"):
        from .mysql_storage import MySqlStorage
        return MySqlStorage(database, initialize=initialize)
    raise ValueError("database.driver must be mysql, mariadb or sqlite")
