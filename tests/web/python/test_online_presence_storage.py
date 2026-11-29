"""Online seats follow live sessions, not the seven-day login cookie lifetime."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from services.game.migrate_storage import migrate_sqlite
from services.game.storage import SqliteStorage
from .helpers import clear_mysql_players


class OnlinePresenceContract:
    def setUp(self):
        self.prepare_storage()
        self.now = int(time.time())
        self.users = [self.storage.create_user("online-player-" + str(index), "password123")
                      for index in range(3)]
        self.tokens = [self.storage.create_session(user["id"]) for user in self.users]

    def test_seven_day_sessions_are_offline_until_admitted_and_only_hashes_are_stored(self):
        self.assertEqual(self.storage.online_user_count(self.now), 0)
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        self.assertEqual(self.reopen().online_user_count(self.now), 1)
        with self.storage.connection() as db:
            row = db.execute("SELECT token_hash,expires_at FROM online_sessions").fetchone()
            self.assertEqual(row["token_hash"], hashlib.sha256(self.tokens[0].encode()).hexdigest())
            self.assertEqual(row["expires_at"], self.now + 120)
        self.assertFalse(self.storage.try_online_session(self.tokens[1], 1, now=self.now))
        self.assertEqual(self.storage.session_user(self.tokens[1]), self.users[1])
        self.assertEqual(self.storage.online_user_count(self.now), 1)

    def test_devices_of_one_account_share_a_seat_and_last_device_releases_it(self):
        second_device = self.storage.create_session(self.users[0]["id"])
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        self.assertTrue(self.storage.try_online_session(second_device, 1, now=self.now + 1))
        self.assertEqual(self.storage.online_user_count(self.now + 1), 1)
        self.storage.release_online_session(self.tokens[0])
        self.assertFalse(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 2))
        self.storage.delete_session(second_device)
        self.assertTrue(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 3))
        self.assertEqual(self.storage.online_user_count(self.now + 3), 1)
        self.assertIsNone(self.storage.session_user(second_device))
        self.assertEqual(self.storage.session_user(self.tokens[0]), self.users[0])

    def test_idle_expiry_renews_live_users_and_frees_the_seat_at_the_exact_deadline(self):
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now + 100))
        self.assertFalse(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 120))
        self.assertTrue(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 220))
        self.assertEqual(self.storage.online_user_count(self.now + 220), 1)
        self.assertEqual(self.storage.session_user(self.tokens[0]), self.users[0])
        self.assertEqual(self.storage.online_user_count(self.now + 340), 0)
        with self.storage.connection() as db:
            self.assertIsNone(db.execute("SELECT 1 FROM online_sessions").fetchone())

    def test_invalid_deleted_and_expired_login_sessions_never_hold_seats(self):
        self.assertFalse(self.storage.try_online_session("", 1, now=self.now))
        self.assertFalse(self.storage.try_online_session("not-a-login-token", 1, now=self.now))
        first_hash = hashlib.sha256(self.tokens[0].encode()).hexdigest()
        with self.storage.connection() as db:
            db.execute("UPDATE sessions SET expires_at=? WHERE token_hash=?", (self.now + 20, first_hash))
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        with self.storage.connection() as db:
            self.assertEqual(db.execute("SELECT expires_at FROM online_sessions WHERE token_hash=?",
                                        (first_hash,)).fetchone()["expires_at"], self.now + 20)
        self.assertFalse(self.storage.try_online_session(self.tokens[0], 1, now=self.now + 20))
        self.assertEqual(self.storage.online_user_count(self.now + 20), 0)
        self.assertTrue(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 20))
        self.storage.delete_session(self.tokens[1])
        self.assertEqual(self.storage.online_user_count(self.now + 20), 0)
        self.assertFalse(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 20))

    def test_lowered_limit_keeps_admitted_users_without_admitting_new_accounts(self):
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 2, now=self.now))
        self.assertTrue(self.storage.try_online_session(self.tokens[1], 2, now=self.now))
        self.assertTrue(self.reopen().try_online_session(self.tokens[0], 1, now=self.now + 1))
        self.assertTrue(self.reopen().try_online_session(self.tokens[1], 1, now=self.now + 1))
        self.assertFalse(self.storage.try_online_session(self.tokens[2], 1, now=self.now + 1))
        self.assertEqual(self.storage.online_user_count(self.now + 1), 2)

    def test_parallel_admission_across_adapter_instances_cannot_cross_the_limit(self):
        barrier = threading.Barrier(len(self.tokens))

        def enter(token):
            storage = self.reopen()
            barrier.wait(timeout=5)
            return storage.try_online_session(token, 1, now=self.now)

        with ThreadPoolExecutor(max_workers=len(self.tokens)) as pool:
            accepted = list(pool.map(enter, self.tokens))
        self.assertEqual(sum(accepted), 1)
        self.assertEqual(self.storage.online_user_count(self.now), 1)

    def test_failed_lease_write_neither_admits_an_account_nor_extends_its_old_seat(self):
        with patch.object(self.storage, "_store_online_session", side_effect=RuntimeError("isolated lease write failure")):
            with self.assertRaises(RuntimeError):
                self.storage.try_online_session(self.tokens[0], 1, now=self.now)
        self.assertEqual(self.storage.online_user_count(self.now), 0)
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        with patch.object(self.storage, "_store_online_session", side_effect=RuntimeError("isolated lease write failure")):
            with self.assertRaises(RuntimeError):
                self.storage.try_online_session(self.tokens[0], 1, now=self.now + 100)
        self.assertTrue(self.storage.try_online_session(self.tokens[1], 1, now=self.now + 120))


class SqliteOnlinePresenceTests(OnlinePresenceContract, unittest.TestCase):
    def prepare_storage(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "players.sqlite3"
        self.storage = SqliteStorage(self.path)

    def reopen(self):
        return SqliteStorage(self.path)

    def test_offline_migration_preserves_live_leases_without_copying_plain_tokens(self):
        self.assertTrue(self.storage.try_online_session(self.tokens[0], 1, now=self.now))
        destination = SqliteStorage(Path(self.directory.name) / "migrated.sqlite3")
        counts = migrate_sqlite(self.path, destination)
        destination = SqliteStorage(destination.path)
        self.assertEqual(counts["online_sessions"], 1)
        self.assertEqual(destination.session_user(self.tokens[0]), self.users[0])
        self.assertEqual(destination.online_user_count(self.now), 1)
        self.assertFalse(destination.try_online_session(self.tokens[1], 1, now=self.now))
        self.assertTrue(destination.try_online_session(self.tokens[1], 1, now=self.now + 120))


@unittest.skipUnless(os.environ.get("YGO_TEST_MYSQL_CONFIG"), "No isolated MySQL configuration supplied")
class MySqlOnlinePresenceTests(OnlinePresenceContract, unittest.TestCase):
    def prepare_storage(self):
        from services.game.mysql_storage import MySqlStorage
        self.config = json.loads(os.environ["YGO_TEST_MYSQL_CONFIG"])
        if not self.config["name"].startswith("ygo_test_"):
            raise RuntimeError("Online presence tests require a database named ygo_test_*")
        self.storage = MySqlStorage(self.config)
        clear_mysql_players(self.storage)

    def reopen(self):
        from services.game.mysql_storage import MySqlStorage
        return MySqlStorage(self.config)


if __name__ == "__main__":
    unittest.main()
