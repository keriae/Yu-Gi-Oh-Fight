"""Portable friend contracts using temporary SQLite or an isolated MySQL DB."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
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
from services.game.validation import ApiError
from .helpers import clear_mysql_players


class FriendStorageContract:
    def setUp(self):
        self.prepare_storage()
        self.a = self.storage.create_user("Alice", "password123")["id"]
        self.b = self.storage.create_user("Bob", "password123")["id"]
        self.c = self.storage.create_user("Carol", "password123")["id"]

    def connect(self, sender=None, username="Bob", receiver=None):
        sender, receiver = sender or self.a, receiver or self.b
        self.storage.friend_request(sender, username)
        request = self.storage.friends_snapshot(receiver)["requests"]["incoming"][0]
        self.storage.friend_accept(receiver, request["id"])
        return request["id"]

    def error(self, status, action):
        with self.assertRaises(ApiError) as caught:
            action()
        self.assertEqual(caught.exception.status, status)

    def test_requests_require_receiver_consent_and_expose_only_public_profiles(self):
        self.storage.patch_player_state(self.b, profile={"display_name": "Old Bob", "avatar": "hero", "bio": "private"})
        self.storage.put_preferences(self.b, {"display_name": "New Bob", "model_key": "private-key"})
        self.storage.friend_request(self.a, "bOB")
        sent = self.storage.friends_snapshot(self.a)["requests"]["outgoing"][0]
        self.assertEqual(sent["user"]["display_name"], "New Bob")
        self.assertEqual(sent["user"]["avatar"], "hero")
        self.assertEqual(set(sent["user"]), {"id", "username", "display_name", "avatar", "online"})
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"], [])
        self.assertEqual(self.storage.friends_snapshot(self.c), {"items": [], "requests": {"incoming": [], "outgoing": []}})
        self.error(404, lambda: self.storage.friend_accept(self.a, sent["id"]))
        self.error(404, lambda: self.storage.friend_accept(self.c, sent["id"]))
        self.error(404, lambda: self.storage.friend_reject(self.a, sent["id"]))
        self.error(404, lambda: self.storage.friend_cancel(self.b, sent["id"]))
        self.error(404, lambda: self.storage.friend_messages(self.a, self.b))
        received = self.reopen().friend_accept(self.b, sent["id"])
        self.assertEqual(received["items"][0]["id"], self.a)
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"][0]["id"], self.b)
        self.assertEqual(self.storage.friends_snapshot(self.a)["requests"]["outgoing"], [])

    def test_search_tracks_each_relationship_and_preserves_username_identity(self):
        self.assertIsNone(self.storage.friend_search(self.a, "Unknown"))
        self.assertEqual(self.storage.friend_search(self.a, "ALICE")["relationship"], "self")
        self.assertEqual(self.storage.friend_search(self.a, "bOB")["relationship"], "none")
        self.storage.friend_request(self.a, "Bob")
        self.assertEqual(self.storage.friend_search(self.a, "Bob")["relationship"], "outgoing")
        incoming = self.storage.friend_search(self.b, "ALICE")
        self.assertEqual(incoming["relationship"], "incoming")
        self.storage.friend_accept(self.b, incoming["request_id"])
        self.assertEqual(self.storage.friend_search(self.a, "Bob")["relationship"], "friend")
        plain = self.storage.create_user("ecole", "password123")["id"]
        accented = self.storage.create_user("école", "password123")["id"]
        self.assertEqual(self.storage.friend_search(self.a, "ECOLE")["id"], plain)
        self.assertEqual(self.storage.friend_search(self.a, "éCOLE")["id"], accented)

    def test_friends_use_saved_public_portrait_without_exposing_other_preferences(self):
        self.storage.put_preferences(self.b, {"appearance": {"face": "1010002"},
                                              "custom_background": "private-background", "model_key": "private-key"})
        self.connect()
        friend = self.storage.friends_snapshot(self.a)["items"][0]
        found = self.storage.friend_search(self.a, "Bob")
        self.assertEqual(friend["avatar"], "1010002")
        self.assertEqual(found["avatar"], "1010002")
        self.assertNotIn("private", json.dumps(friend))
        self.assertNotIn("private", json.dumps(found))

    def test_personal_duel_portrait_is_public_while_viewing_slots_do_not_change_identity(self):
        preferences = {"appearance": {"face": "1010002"}, "appearance_slots": {
            "Duel": {"0": {"face": "1010001"}, "1": {"face": "other-player"}},
            "Watch": {"0": {"face": "watch-player"}},
            "Replay": {"0": {"face": "replay-player"}},
        }}
        self.storage.put_preferences(self.b, preferences)
        self.storage.friend_request(self.a, "Bob")
        request = self.storage.friends_snapshot(self.a)["requests"]["outgoing"][0]
        self.assertEqual(request["user"]["avatar"], "1010001")
        self.storage.friend_accept(self.b, request["id"])
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"][0]["avatar"], "1010001")
        self.assertEqual(self.storage.friend_search(self.a, "Bob")["avatar"], "1010001")
        del preferences["appearance_slots"]["Duel"]["0"]
        self.storage.put_preferences(self.b, preferences)
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"][0]["avatar"], "1010002")
        self.assertEqual(self.storage.friend_search(self.a, "Bob")["avatar"], "1010002")

    def test_self_missing_duplicates_crossed_rejection_and_cancellation(self):
        self.error(409, lambda: self.storage.friend_request(self.a, "Alice"))
        self.error(404, lambda: self.storage.friend_request(self.a, "Unknown"))
        original = self.storage.friend_request(self.a, "Bob")["requests"]["outgoing"][0]
        repeat = self.storage.friend_request(self.a, "BOB")["requests"]["outgoing"][0]
        self.assertEqual(original["id"], repeat["id"])
        self.error(409, lambda: self.storage.friend_request(self.b, "Alice"))
        self.storage.friend_reject(self.b, original["id"])
        self.assertEqual(self.storage.friends_snapshot(self.a)["requests"]["outgoing"], [])
        new = self.storage.friend_request(self.a, "Bob")["requests"]["outgoing"][0]
        self.assertNotEqual(new["id"], original["id"])
        self.error(404, lambda: self.storage.friend_accept(self.b, original["id"]))
        self.storage.friend_cancel(self.a, new["id"])
        self.assertEqual(self.storage.friends_snapshot(self.b)["requests"]["incoming"], [])
        self.connect()
        self.error(409, lambda: self.storage.friend_request(self.a, "Bob"))

    def test_presence_uses_expiring_account_leases_and_multiple_devices(self):
        self.connect()
        token1 = self.storage.create_session(self.b)
        token2 = self.storage.create_session(self.b)
        self.assertFalse(self.storage.friends_snapshot(self.a)["items"][0]["online"])
        now = int(time.time())
        self.storage.try_online_session(token1, 10, now=now)
        self.storage.try_online_session(token2, 10, now=now)
        self.assertTrue(self.storage.friends_snapshot(self.a)["items"][0]["online"])
        self.storage.delete_session(token1)
        self.assertTrue(self.storage.friends_snapshot(self.a)["items"][0]["online"])
        with patch("services.game.friend_storage.time.time", return_value=now + 120):
            self.assertFalse(self.reopen().friends_snapshot(self.a)["items"][0]["online"])
        self.storage.try_online_session(token2, 10, now=now)
        self.storage.delete_session(token2)
        self.assertFalse(self.storage.friends_snapshot(self.a)["items"][0]["online"])

    def test_private_offline_messages_retry_and_unread_survive_reopen(self):
        self.connect()
        first = self.storage.friend_send(self.a, self.b, "  你好\n朋友  ", "retry-first")
        self.assertEqual(first["text"], "你好\n朋友")
        self.assertEqual(self.reopen().friend_send(self.a, self.b, first["text"], "retry-first"), first)
        self.error(409, lambda: self.storage.friend_send(self.a, self.b, "other", "retry-first"))
        reply = self.storage.friend_send(self.b, self.a, "欢迎", "reply")
        self.assertEqual(self.reopen().friend_messages(self.a, self.b)["items"], [first, reply])
        self.assertEqual(self.reopen().friends_snapshot(self.b)["items"][0]["unread_count"], 1)
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"][0]["unread_count"], 1)
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"][0]["last_message"]["text"], "欢迎")
        self.error(404, lambda: self.storage.friend_messages(self.c, self.a))
        self.error(404, lambda: self.storage.friend_send(self.a, self.c, "private", "not-friend"))
        self.error(404, lambda: self.storage.friend_read(self.c, self.a, first["id"]))

    def test_read_cursor_is_monotonic_and_cannot_acknowledge_future_or_other_conversations(self):
        self.connect()
        first = self.storage.friend_send(self.a, self.b, "1", "one")
        second = self.storage.friend_send(self.a, self.b, "2", "two")
        self.storage.friend_read(self.b, self.a, first["id"])
        self.assertEqual(self.storage.friends_snapshot(self.b)["items"][0]["unread_count"], 1)
        self.storage.friend_read(self.b, self.a, second["id"])
        self.reopen().friend_read(self.b, self.a, first["id"])
        self.storage.friend_read(self.b, self.a, 0)
        third = self.storage.friend_send(self.a, self.b, "3", "three")
        self.assertEqual(self.storage.friends_snapshot(self.b)["items"][0]["unread_count"], 1)
        self.error(404, lambda: self.storage.friend_read(self.b, self.a, third["id"] + 100))
        self.connect(self.a, "Carol", self.c)
        other = self.storage.friend_send(self.a, self.c, "other conversation", "other")
        self.error(404, lambda: self.storage.friend_read(self.b, self.a, other["id"]))
        self.assertEqual(self.reopen().friends_snapshot(self.b)["items"][0]["unread_count"], 1)

    def test_cursor_pagination_is_chronological_and_bounded(self):
        self.connect()
        sent = [self.storage.friend_send(self.a, self.b, str(i), "page-" + str(i)) for i in range(7)]
        newest = self.storage.friend_messages(self.b, self.a, limit=3)
        self.assertEqual(newest, {"items": sent[-3:], "has_more": True})
        older = self.storage.friend_messages(self.b, self.a, before=newest["items"][0]["id"], limit=3)
        self.assertEqual(older, {"items": sent[1:4], "has_more": True})
        oldest = self.storage.friend_messages(self.b, self.a, before=older["items"][0]["id"], limit=3)
        self.assertEqual(oldest, {"items": sent[:1], "has_more": False})
        self.assertEqual(self.storage.friend_messages(self.b, self.a, before=sent[0]["id"]), {"items": [], "has_more": False})
        self.error(400, lambda: self.storage.friend_messages(self.a, self.b, limit=101))
        self.error(400, lambda: self.storage.friend_messages(self.a, self.b, before=True))

    def test_incremental_pages_retrieve_every_message_after_a_long_absence(self):
        self.connect()
        sent = [self.storage.friend_send(self.a, self.b, str(i), "incremental-" + str(i)) for i in range(127)]
        first = self.storage.friend_messages(self.b, self.a, after=0)
        second = self.storage.friend_messages(self.b, self.a, after=first["items"][-1]["id"])
        third = self.storage.friend_messages(self.b, self.a, after=second["items"][-1]["id"])
        self.assertEqual(first, {"items": sent[:50], "has_more": True})
        self.assertEqual(second, {"items": sent[50:100], "has_more": True})
        self.assertEqual(third, {"items": sent[100:], "has_more": False})
        self.assertEqual(first["items"] + second["items"] + third["items"], sent)
        self.assertEqual(self.reopen().friend_messages(self.b, self.a, after=sent[-1]["id"]), {"items": [], "has_more": False})
        self.assertEqual(self.storage.friend_messages(self.b, self.a)["items"], sent[-50:])
        self.error(400, lambda: self.storage.friend_messages(self.a, self.b, before=sent[-1]["id"], after=0))
        self.error(400, lambda: self.storage.friend_messages(self.a, self.b, after=-1))
        self.error(400, lambda: self.storage.friend_messages(self.a, self.b, after=True))

    def test_removal_is_bilateral_blocks_sends_and_reads_and_preserves_archive(self):
        self.connect()
        old = self.storage.friend_send(self.a, self.b, "history", "old")
        self.storage.friend_read(self.b, self.a, old["id"])
        self.storage.friend_remove(self.b, self.a)
        self.assertEqual(self.storage.friends_snapshot(self.a)["items"], [])
        self.assertEqual(self.storage.friends_snapshot(self.b)["items"], [])
        self.error(404, lambda: self.storage.friend_send(self.a, self.b, "late", "late"))
        self.error(404, lambda: self.storage.friend_messages(self.b, self.a))
        self.error(404, lambda: self.storage.friend_read(self.b, self.a, old["id"]))
        self.connect()
        self.assertEqual(self.reopen().friend_messages(self.a, self.b)["items"], [old])
        self.assertEqual(self.storage.friends_snapshot(self.b)["items"][0]["unread_count"], 0)
        self.assertGreater(self.storage.friend_send(self.a, self.b, "new", "new")["id"], old["id"])

    def test_parallel_duplicate_requests_and_retries_across_storage_instances(self):
        barrier = threading.Barrier(6)

        def request(_):
            storage = self.reopen()
            barrier.wait(timeout=10)
            return storage.friend_request(self.a, "Bob")["requests"]["outgoing"][0]["id"]

        with ThreadPoolExecutor(max_workers=6) as pool:
            ids = list(pool.map(request, range(6)))
        self.assertEqual(len(set(ids)), 1)
        self.storage.friend_accept(self.b, ids[0])
        barrier = threading.Barrier(6)

        def send(_):
            storage = self.reopen()
            barrier.wait(timeout=10)
            return storage.friend_send(self.a, self.b, "single message", "same-retry")["id"]

        with ThreadPoolExecutor(max_workers=6) as pool:
            messages = list(pool.map(send, range(6)))
        self.assertEqual(len(set(messages)), 1)
        self.assertEqual(len(self.storage.friend_messages(self.a, self.b)["items"]), 1)

    def test_parallel_crossed_requests_never_create_two_requests_or_auto_accept(self):
        barrier = threading.Barrier(2)

        def request(pair):
            storage = self.reopen()
            barrier.wait(timeout=10)
            try:
                storage.friend_request(*pair)
                return 200
            except ApiError as error:
                return error.status

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(request, [(self.a, "Bob"), (self.b, "Alice")]))
        self.assertEqual(sorted(statuses), [200, 409])
        snapshot = self.storage.friends_snapshot(self.a)
        self.assertEqual(snapshot["items"], [])
        self.assertEqual(sum(len(v) for v in snapshot["requests"].values()), 1)

    def test_removal_waits_for_message_relationship_check_and_commit(self):
        self.connect()
        validated, release, removal_started = threading.Event(), threading.Event(), threading.Event()
        sender, remover = self.reopen(), self.reopen()
        original = sender._friend_active

        def pause_after_validation(db, pair):
            relation = original(db, pair)
            validated.set()
            if not release.wait(timeout=5):
                raise RuntimeError("Test failed to release message transaction")
            return relation

        def remove():
            removal_started.set()
            return remover.friend_remove(self.b, self.a)

        with patch.object(sender, "_friend_active", side_effect=pause_after_validation), ThreadPoolExecutor(max_workers=2) as pool:
            message = pool.submit(sender.friend_send, self.a, self.b, "committed before removal", "ordered")
            self.assertTrue(validated.wait(timeout=5))
            deletion = pool.submit(remove)
            try:
                self.assertTrue(removal_started.wait(timeout=5))
                with self.assertRaises(TimeoutError):
                    deletion.result(timeout=0.1)
            finally:
                release.set()
            sent = message.result(timeout=5)
            deletion.result(timeout=5)
        self.error(404, lambda: self.storage.friend_messages(self.a, self.b))
        self.connect()
        self.assertEqual(self.storage.friend_messages(self.a, self.b)["items"], [sent])

    def test_empty_oversized_or_invalid_messages_are_rejected_without_writes(self):
        self.connect()
        for text in ("", "   ", "x" * 2001, "nul\x00text"):
            self.error(400, lambda value=text: self.storage.friend_send(self.a, self.b, value, "invalid-text"))
        for client_id in ("", "has space", "中文", "x" * 129, None):
            self.error(400, lambda value=client_id: self.storage.friend_send(self.a, self.b, "text", value))
        self.assertEqual(self.storage.friend_messages(self.a, self.b)["items"], [])


class SqliteFriendStorageTests(FriendStorageContract, unittest.TestCase):
    def prepare_storage(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "players.sqlite3"
        self.storage = SqliteStorage(self.path)

    def reopen(self):
        return SqliteStorage(self.path)

    def test_migration_preserves_pending_requests_history_cursors_and_message_sequence(self):
        self.connect()
        first = self.storage.friend_send(self.a, self.b, "saved history", "saved")
        self.storage.friend_read(self.b, self.a, first["id"])
        self.storage.friend_request(self.a, "Carol")
        destination = SqliteStorage(Path(self.directory.name) / "destination.sqlite3")
        counts = migrate_sqlite(self.path, destination)
        destination = SqliteStorage(destination.path)
        self.assertEqual(counts["friend_relationships"], 2)
        self.assertEqual(counts["friend_requests"], 1)
        self.assertEqual(counts["friend_messages"], 1)
        self.assertEqual(destination.friends_snapshot(self.a), self.storage.friends_snapshot(self.a))
        self.assertEqual(destination.friends_snapshot(self.b)["items"][0]["unread_count"], 0)
        self.assertEqual(destination.friend_messages(self.a, self.b)["items"], [first])
        self.assertGreater(destination.friend_send(self.a, self.b, "next", "next")["id"], first["id"])


@unittest.skipUnless(os.environ.get("YGO_TEST_MYSQL_CONFIG"), "No isolated MySQL configuration supplied")
class MySqlFriendStorageTests(FriendStorageContract, unittest.TestCase):
    def prepare_storage(self):
        from services.game.mysql_storage import MySqlStorage
        self.config = json.loads(os.environ["YGO_TEST_MYSQL_CONFIG"])
        if not self.config["name"].startswith("ygo_test_"):
            raise RuntimeError("Friend tests require a database named ygo_test_*")
        self.storage = MySqlStorage(self.config)
        clear_mysql_players(self.storage)

    def reopen(self):
        from services.game.mysql_storage import MySqlStorage
        return MySqlStorage(self.config)


if __name__ == "__main__":
    unittest.main()
