"""Offline, all-or-nothing player migration: python -m services.game.migrate_storage --help."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import sqlite3

from .storage import SCHEMA_VERSION, StorageBusy, create_storage

TABLE_COLUMNS = {
    "users": ("id", "username", "salt", "password_hash", "created_at"),
    "sessions": ("token_hash", "user_id", "expires_at"),
    "online_sessions": ("token_hash", "expires_at"),
    "friend_relationships": ("user_low", "user_high", "active", "created_at", "low_read_id", "high_read_id"),
    "friend_requests": ("id", "user_low", "user_high", "sender_id", "created_at"),
    "friend_messages": ("id", "user_low", "user_high", "sender_id", "text", "client_id", "created_at"),
    "items": ("kind", "user_id", "id", "data", "updated_at"),
    "preferences": ("user_id", "data", "updated_at"),
    "replays": ("duel_id", "user_id", "data", "updated_at"),
    "replay_history": ("duel_id", "user_id", "recorded_at", "pinned"),
    "player_states": ("user_id", "data", "updated_at"),
    "active_duels": ("duel_id", "data", "updated_at"),
    "settled_duels": ("duel_id", "data", "created_at"),
    "custom_lobbies": ("room_id", "data", "updated_at"),
    "ai_accounts": ("user_id", "balance_tokens", "total_used_tokens", "updated_at"),
    "ai_daily_usage": ("user_id", "day", "used_tokens", "reserved_tokens"),
    "ai_reservations": ("id", "user_id", "request_key", "day", "daily_limit_tokens", "reserved_tokens",
                        "free_tokens", "balance_tokens", "actual_tokens", "status", "created_at", "expires_at"),
    "ai_redemption_codes": ("id", "code_hash", "hint", "tokens", "created_by", "created_at", "expires_at",
                            "revoked_at", "revoked_by", "redeemed_by", "redeemed_at"),
}


@contextmanager
def _source_lock(path):
    descriptor = os.open(str(path) + ".server.lock", os.O_CREAT | os.O_RDWR, 0o600)
    handle = os.fdopen(descriptor, "w")
    try:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise StorageBusy("Source server must be stopped before migrating players") from error
        yield
    finally:
        handle.close()


def migrate_sqlite(source_path, destination):
    """Preserve identities/password hashes/session tokens without touching source rows.

    Both game servers must be stopped. No merge or overwrite is performed.
    The destination's existing schema is reused, while all player inserts form
    one transaction. This also copies replay and interrupted-duel journals.
    """
    source_path = Path(source_path).resolve(strict=True)
    if hasattr(destination, "path") and str(source_path) == str(Path(destination.path).resolve()):
        raise ValueError("Source and destination must be different databases")
    counts = {}
    with _source_lock(source_path), destination.service_lock():
        destination.initialize_schema()
        source = sqlite3.connect(source_path.as_uri() + "?mode=ro", uri=True)
        snapshot = sqlite3.connect(":memory:")
        try:
            source.backup(snapshot)
            tables = {row[0] for row in snapshot.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not (set(TABLE_COLUMNS) | {"schema_version"}).issubset(tables):
                raise ValueError("Source is not a supported player database")
            versions = snapshot.execute("SELECT version FROM schema_version").fetchall()
            if versions != [(SCHEMA_VERSION,)]:
                raise ValueError("Source schema does not match this migration tool")
            with destination.connection() as db:
                for table in TABLE_COLUMNS:
                    if db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone():
                        raise ValueError("Destination contains player data; migration never overwrites it")
                for table, columns in TABLE_COLUMNS.items():
                    count = 0
                    column_sql = ','.join(columns)
                    placeholders = ','.join('?' for _ in columns)
                    for row in snapshot.execute(f"SELECT {column_sql} FROM {table}"):
                        db.execute(f"INSERT INTO {table} ({column_sql}) VALUES ({placeholders})", tuple(row))
                        count += 1
                    counts[table] = count
        finally:
            snapshot.close()
            source.close()
    return counts


def main():
    parser = argparse.ArgumentParser(description="Copy stopped SQLite player data into an empty configured MySQL/MariaDB database")
    parser.add_argument("--source", required=True, help="Existing players.sqlite3 file (kept intact)")
    parser.add_argument("--config", required=True, help="Destination server JSON configuration")
    args = parser.parse_args()
    from .config import load_config
    config = load_config(args.config)
    if config["database"]["driver"] not in ("mysql", "mariadb"):
        parser.error("Destination database.driver must be mysql or mariadb")
    try:
        counts = migrate_sqlite(args.source, create_storage(config, initialize=False))
    except Exception as error:
        # Do not print driver exceptions: they may embed database credentials.
        print("Migration failed:", type(error).__name__, "— check database availability, schema, permissions and stopped servers")
        raise SystemExit(1) from None
    print("Migration completed:", ', '.join(f"{table}={count}" for table, count in counts.items()))


if __name__ == "__main__":
    main()
