"""Offline replay migrations run only against generated, temporary SQLite files."""
from contextlib import contextmanager
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from services.game.migrate_storage import TABLE_COLUMNS, migrate_sqlite
from services.game.storage import SCHEMA_VERSION, SqliteStorage, StorageBusy


class ReplayRetentionMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.source_path = Path(self.temp.name) / "source.sqlite3"
        self.target_path = Path(self.temp.name) / "destination.sqlite3"

    @staticmethod
    def snapshot(path):
        """Read source content directly without opening a writable adapter."""
        db = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)
        try:
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
            rows = {table: sorted(db.execute('SELECT * FROM "' + table + '"').fetchall(), key=repr) for table in tables}
            schema = db.execute("SELECT type,name,sql FROM sqlite_master ORDER BY type,name").fetchall()
            return {"schema": schema, "rows": rows}
        finally:
            db.close()

    @staticmethod
    def replay(user, did, index):
        return {"id": did, "name": f"Game {index}", "mode": "match", "status": "finished",
                "winner": user["id"], "turn": index,
                "players": [{"id": user["id"], "name": user["username"], "lp": 8000}],
                "frames": [{"revision": index + 1, "status": "finished", "prompt": None}], "log": []}

    def build_current_source(self):
        source = SqliteStorage(self.source_path)
        user = source.create_user("current-player", "password123")
        token = source.create_session(user["id"])
        source.put_item("decks", user["id"], {"id": "personal-deck", "name": "Personal deck", "main": [1]})
        source.put_preferences(user["id"], {"theme": "light"})
        records = []
        for index in range(24):
            record = self.replay(user, f"current-{index:02d}", index)
            records.append(record)
            source.record_duel(record["id"], user["id"], record)
            source.settle_duel(record["id"], [{"user_id": user["id"], "result": "win", "mode": "match"}])
            if index in (0, 1, 22):
                source.update_replay(user["id"], record["id"], pinned=True)
        source.update_replay(user["id"], records[0]["id"], name="Saved opening")
        self.assertTrue(source.delete_replay(user["id"], records[21]["id"]))
        return source, user, token, records

    def assert_empty_target(self):
        contents = self.snapshot(self.target_path)["rows"]
        for table in TABLE_COLUMNS:
            self.assertEqual(contents[table], [], table + " must roll back with the copied player data")
        self.assertEqual(max(row[0] for row in contents["schema_version"]), SCHEMA_VERSION)

    def test_current_schema_preserves_fixed_replays_order_and_removed_payload_tombstones(self):
        source, user, token, records = self.build_current_source()
        before = self.snapshot(self.source_path)
        directory = source.list_replays(user["id"])
        history = before["rows"]["replay_history"]
        counts = migrate_sqlite(self.source_path, SqliteStorage(self.target_path, initialize=False))
        target = SqliteStorage(self.target_path)
        self.assertEqual(counts["replay_history"], 24)
        self.assertEqual(counts["replays"], 11)
        self.assertEqual(counts["settled_duels"], 24)
        self.assertEqual(target.list_replays(user["id"]), directory)
        self.assertEqual(self.snapshot(self.target_path)["rows"]["replay_history"], history)
        self.assertEqual(target.authenticate(user["username"], "password123"), user)
        self.assertEqual(target.session_user(token), user)
        self.assertEqual(target.get_item("decks", user["id"], "personal-deck")["name"], "Personal deck")
        self.assertEqual(target.get_preferences(user["id"]), {"theme": "light"})
        self.assertEqual(target.player_state(user["id"])["stats"]["wins"], 24)
        self.assertEqual({item["id"] for item in directory if item["pinned"]}, {records[index]["id"] for index in (0, 1, 22)})
        # Both automatic eviction and a user's deletion stay deleted after copying.
        for index in (2, 21):
            target.record_duel(records[index]["id"], user["id"], records[index])
            self.assertIsNone(target.replay(user["id"], records[index]["id"]))
            self.assertFalse(target.settle_duel(records[index]["id"], [{"user_id": user["id"], "result": "win", "mode": "match"}]))
        removed = target.update_replay(user["id"], records[0]["id"], pinned=False)
        self.assertEqual(removed, {"id": records[0]["id"], "pinned": False, "deleted": True})
        target.record_duel(records[0]["id"], user["id"], records[0])
        self.assertIsNone(target.replay(user["id"], records[0]["id"]))
        self.assertEqual(target.player_state(user["id"])["stats"]["wins"], 24)
        self.assertEqual(self.snapshot(self.source_path), before)

    def test_copy_failure_rolls_back_every_imported_table(self):
        self.build_current_source()
        before = self.snapshot(self.source_path)
        destination = SqliteStorage(self.target_path, initialize=False)
        connection = destination.connection

        class FailingCopy:
            def __init__(self, db):
                self.db = db

            def __getattr__(self, name):
                return getattr(self.db, name)

            def execute(self, sql, parameters=()):
                result = self.db.execute(sql, parameters)
                if sql.startswith("INSERT INTO replay_history "):
                    raise RuntimeError("isolated copy failure after replay metadata insertion")
                return result

        @contextmanager
        def failing_connection():
            with connection() as db:
                yield FailingCopy(db)

        with patch.object(destination, "connection", failing_connection):
            with self.assertRaisesRegex(RuntimeError, "isolated copy failure"):
                migrate_sqlite(self.source_path, destination)
        self.assert_empty_target()
        self.assertEqual(self.snapshot(self.source_path), before)

    def test_transfer_requires_complete_current_schema(self):
        source, _, _, _ = self.build_current_source()
        destination = SqliteStorage(self.target_path, initialize=False)
        with source.connection() as db:
            db.execute("UPDATE schema_version SET version=?", (SCHEMA_VERSION + 1,))
        before = self.snapshot(self.source_path)
        with self.assertRaisesRegex(ValueError, "Source schema does not match"):
            migrate_sqlite(self.source_path, destination)
        self.assert_empty_target()
        self.assertEqual(self.snapshot(self.source_path), before)
        with source.connection() as db:
            db.execute("UPDATE schema_version SET version=?", (SCHEMA_VERSION,))
            db.execute("DROP TABLE online_sessions")
        before = self.snapshot(self.source_path)
        with self.assertRaisesRegex(ValueError, "Source is not a supported player database"):
            migrate_sqlite(self.source_path, SqliteStorage(self.target_path, initialize=False))
        self.assert_empty_target()
        self.assertEqual(self.snapshot(self.source_path), before)

    def test_nonempty_target_is_rejected_without_overwriting_player_data(self):
        self.build_current_source()
        source_before = self.snapshot(self.source_path)
        destination = SqliteStorage(self.target_path)
        user = destination.create_user("existing-player", "password123")
        destination.record_duel("existing-game", user["id"], self.replay(user, "existing-game", 1))
        destination.update_replay(user["id"], "existing-game", pinned=True)
        destination.settle_duel("existing-game", [{"user_id": user["id"], "result": "win", "mode": "match"}])
        target_before = self.snapshot(self.target_path)
        with self.assertRaisesRegex(ValueError, "Destination contains player data"):
            migrate_sqlite(self.source_path, SqliteStorage(self.target_path, initialize=False))
        self.assertEqual(self.snapshot(self.target_path), target_before)
        self.assertEqual(self.snapshot(self.source_path), source_before)

    def test_running_source_is_rejected_before_destination_initialization(self):
        source, _, _, _ = self.build_current_source()
        before = self.snapshot(self.source_path)
        destination = SqliteStorage(self.target_path, initialize=False)
        with source.service_lock():
            with patch.object(destination, "initialize_schema", side_effect=AssertionError("locked migration initialized destination")):
                with self.assertRaisesRegex(StorageBusy, "Source server must be stopped"):
                    migrate_sqlite(self.source_path, destination)
        self.assertFalse(self.target_path.exists())
        self.assertEqual(self.snapshot(self.source_path), before)

    def test_running_destination_is_rejected_before_schema_or_data_changes(self):
        self.build_current_source()
        source_before = self.snapshot(self.source_path)
        holder = SqliteStorage(self.target_path)
        target_before = self.snapshot(self.target_path)
        destination = SqliteStorage(self.target_path, initialize=False)
        with holder.service_lock():
            with patch.object(destination, "initialize_schema", side_effect=AssertionError("locked migration initialized destination")):
                with self.assertRaises(StorageBusy):
                    migrate_sqlite(self.source_path, destination)
        self.assertEqual(self.snapshot(self.target_path), target_before)
        self.assertEqual(self.snapshot(self.source_path), source_before)


if __name__ == "__main__":
    unittest.main()
