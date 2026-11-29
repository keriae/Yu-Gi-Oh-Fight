"""Shared persistence contract. MySQL tests require an explicitly isolated DB.

YGO_TEST_MYSQL_CONFIG='{"host":"127.0.0.1","port":3307,"name":"ygo_test_storage","user":"root","password":"..."}' python -m unittest tests.web.python.test_storage
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from services.game.storage import SqliteStorage, StorageConflict, StorageBusy, SCHEMA_VERSION, create_storage
from services.game.migrate_storage import migrate_sqlite
from services.game.validation import ApiError
from .helpers import clear_mysql_players


class StorageContract:
    def test_credentials_and_hashed_sessions_survive_reopen(self):
        user = self.storage.create_user("玩家One", "password123")
        token = self.storage.create_session(user["id"])
        self.assertEqual(self.reopen().authenticate("玩家one", "password123"), user)
        self.assertIsNone(self.storage.authenticate("unknown", "password123"))
        self.assertIsNone(self.storage.authenticate("玩家One", "wrongpassword"))
        self.assertEqual(self.reopen().session_user(token), user)
        with self.storage.connection() as db:
            row = db.execute("SELECT token_hash FROM sessions").fetchone()
            self.assertNotIn(token, str(tuple(row.values()) if isinstance(row, dict) else tuple(row)))
        self.storage.delete_session(token)
        self.assertIsNone(self.reopen().session_user(token))
        with self.assertRaises(StorageConflict):
            self.storage.create_user("玩家one", "password456")

    def test_unicode_usernames_keep_distinct_identities_with_ascii_case_folding(self):
        plain = self.storage.create_user("ecole", "password123")
        accented = self.storage.create_user("école", "password123")
        self.assertNotEqual(plain["id"], accented["id"])
        self.assertEqual(self.storage.authenticate("ECOLE", "password123"), plain)
        self.assertEqual(self.storage.authenticate("éCOLE", "password123"), accented)

    def test_user_isolation_across_all_resources(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        for kind in ("decks", "profiles", "collection", "groups"):
            self.storage.put_item(kind, a, {"id": "shared", "name": "A"})
            self.storage.put_item(kind, b, {"id": "shared", "name": "B"})
            self.assertEqual(self.storage.get_item(kind, a, "shared")["name"], "A")
            self.assertEqual(self.storage.list_items(kind, b)[0]["name"], "B")
            self.assertTrue(self.storage.delete_item(kind, a, "shared"))
            self.assertEqual(self.storage.list_items(kind, a), [])
        self.storage.put_preferences(a, {"theme": "light"})
        self.assertEqual(self.reopen().get_preferences(a), {"theme": "light"})
        self.assertEqual(self.storage.get_preferences(b), {})

    def test_batch_is_transactional(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        self.storage.put_item("decks", uid, {"id": "original"})
        with self.assertRaises(KeyError):
            self.storage.batch_items(uid, [("decks", {"id": "inserted"}), ("decks", {})], [("decks", "original")])
        self.assertIsNotNone(self.storage.get_item("decks", uid, "original"))
        self.assertIsNone(self.storage.get_item("decks", uid, "inserted"))

    def test_replays_are_private_and_metadata_is_consistent(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        replay = {"id": "room", "name": "对战", "mode": "match", "status": "ended", "winner": a,
                  "players": [{"id": a, "name": "Alice", "lp": 8000}], "turn": 4, "frames": [{}, {}]}
        self.storage.record_duel("room", a, replay)
        saved = self.reopen().replay(a, "room")
        self.assertEqual({key: value for key, value in saved.items() if key not in ("pinned", "recent", "recorded_at")}, replay)
        self.assertEqual((saved["pinned"], saved["recent"]), (False, True))
        self.assertGreater(saved["recorded_at"], 0)
        self.assertIsNone(self.storage.replay(b, "room"))
        self.assertEqual(self.storage.list_replays(b), [])
        item = self.storage.list_replays(a)[0]
        self.assertEqual((item["winner_name"], item["turns"], item["frame_count"]), ("Alice", 4, 2))
        self.assertFalse(self.storage.delete_replay(b, "room"))
        self.assertTrue(self.storage.delete_replay(a, "room"))

    def test_replay_directory_preserves_end_reason_without_exposing_scene_data(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        reasons = {"timeout": "timeout", "native": "native", "spectator_stop": "spectator_stop",
                   "legacy": None, "explicit_null": None}
        records = {}
        for duel_id, reason in reasons.items():
            record = {"status": "finished", "players": [{"id": a, "name": "Alice", "lp": 8000,
                       "zones": {"hand": [{"code": 123}]}, "private_note": "private"}],
                      "frames": [{"private_scene": "private"}], "ai_context": {"private_note": "private"}}
            if duel_id != "legacy":
                record["end_reason"] = reason
            self.storage.record_duel(duel_id, a, record)
            records[duel_id] = record
        directory = {item["id"]: item for item in self.reopen().list_replays(a)}
        self.assertEqual({duel_id: item["end_reason"] for duel_id, item in directory.items()}, reasons)
        self.assertEqual(self.storage.list_replays(b), [])
        fields = {"id", "players", "status", "end_reason", "winner", "winner_name", "updated_at",
                  "name", "mode", "turns", "frame_count", "pinned", "recent", "recorded_at"}
        for duel_id, item in directory.items():
            with self.subTest(duel_id=duel_id):
                self.assertEqual(set(item), fields)
                self.assertEqual(item["players"], [{"id": a, "name": "Alice", "lp": 8000}])
                self.assertEqual((item["mode"], item["name"], item["turns"], item["frame_count"]), (None, "", 0, 1))
                saved = self.storage.replay(a, duel_id)
                self.assertEqual({key: value for key, value in saved.items() if key not in ("pinned", "recent", "recorded_at")}, records[duel_id])
                self.assertEqual((saved["pinned"], saved["recent"], saved["recorded_at"]),
                                 (False, True, item["recorded_at"]))

    def test_replay_retention_keeps_latest_ten_without_changing_permanent_records(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        for index in range(25):
            duel_id = "game-" + str(index)
            self.storage.settle_duel(duel_id, [{"user_id": uid, "result": "win", "mode": "match"}])
            self.storage.record_duel(duel_id, uid, {"status": "finished", "frames": [{"index": index}]})
        records = self.reopen().list_replays(uid)
        self.assertEqual([record["id"] for record in records], ["game-" + str(index) for index in range(24, 14, -1)])
        self.assertTrue(all(record["recent"] and not record["pinned"] for record in records))
        self.assertIsNone(self.storage.replay(uid, "game-14"))
        self.assertEqual(self.storage.replay(uid, "game-15")["frames"], [{"index": 15}])
        self.assertEqual(self.reopen().player_state(uid)["stats"]["by_mode"]["match"]["wins"], 25)
        with self.storage.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) AS total FROM settled_duels").fetchone()["total"], 25)
            self.assertEqual(db.execute("SELECT count(*) AS total FROM replay_history WHERE user_id=?", (uid,)).fetchone()["total"], 25)

    def test_pinned_replays_are_separate_from_recent_limit_and_pin_quota_is_atomic(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        for index in range(30):
            duel_id = "game-" + str(index)
            self.storage.record_duel(duel_id, uid, {"name": "Game", "status": "finished"})
            if index < 10:
                saved = self.storage.update_replay(uid, duel_id, pinned=True)
                self.assertTrue(saved["pinned"] and saved["recent"])
        records = self.reopen().list_replays(uid)
        self.assertEqual(len(records), 20)
        self.assertEqual({record["id"] for record in records if record["pinned"]}, {"game-" + str(index) for index in range(10)})
        self.assertEqual({record["id"] for record in records if record["recent"]}, {"game-" + str(index) for index in range(20, 30)})
        with self.assertRaises(ApiError) as caught:
            self.storage.update_replay(uid, "game-29", name="Should roll back", pinned=True)
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(self.storage.replay(uid, "game-29")["name"], "Game")
        self.assertFalse(self.storage.replay(uid, "game-29")["pinned"])
        self.assertTrue(self.storage.update_replay(uid, "game-0", pinned=True)["pinned"])
        self.assertEqual(self.storage.update_replay(uid, "game-0", pinned=False),
                         {"id": "game-0", "pinned": False, "deleted": True})
        self.assertIsNone(self.reopen().replay(uid, "game-0"))
        self.storage.update_replay(uid, "game-29", pinned=True)
        self.assertTrue(self.storage.update_replay(uid, "game-29", pinned=False)["recent"])
        self.assertIsNotNone(self.storage.replay(uid, "game-29"))

    def test_replay_rename_and_room_retry_preserve_first_order_with_equal_or_backward_clock(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        with patch("services.game.replay_storage.time.time", return_value=2_000_000_000):
            self.storage.record_duel("z-first", uid, {"name": "Original", "pinned": True, "recent": False, "recorded_at": 1})
            first = self.storage.replay(uid, "z-first")
            self.assertEqual((first["pinned"], first["recent"]), (False, True))
            for index in range(9):
                self.storage.record_duel("game-" + str(index), uid, {"status": "finished"})
        self.storage.update_replay(uid, "z-first", name="Renamed", pinned=True)
        self.storage.record_duel("z-first", uid, {"name": "Room title", "status": "finished"})
        saved = self.reopen().replay(uid, "z-first")
        self.assertEqual((saved["name"], saved["recorded_at"], saved["pinned"]), ("Renamed", first["recorded_at"], True))
        with patch("services.game.replay_storage.time.time", return_value=1_000_000_000):
            self.storage.record_duel("a-last", uid, {"status": "finished"})
        records = self.storage.list_replays(uid)
        self.assertEqual([record["id"] for record in records], ["a-last", *["game-" + str(index) for index in range(8, -1, -1)], "z-first"])
        self.assertFalse(records[-1]["recent"])
        self.assertGreater(records[0]["recorded_at"], records[1]["recorded_at"])

    def test_replay_deletion_never_backfills_or_allows_late_retry_to_resurrect_payload(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        for index in range(12):
            self.storage.record_duel("game-" + str(index), uid, {"status": "finished"})
            if index == 0:
                self.storage.update_replay(uid, "game-0", pinned=True)
        self.assertTrue(self.storage.delete_replay(uid, "game-11"))
        self.assertTrue(self.storage.delete_replay(uid, "game-0"))
        for duel_id in ("game-0", "game-1", "game-11"):
            self.storage.record_duel(duel_id, uid, {"name": "Delayed checkpoint"})
            self.assertIsNone(self.storage.replay(uid, duel_id))
        records = self.reopen().list_replays(uid)
        self.assertEqual({record["id"] for record in records}, {"game-" + str(index) for index in range(2, 11)})
        self.assertTrue(all(record["recent"] and not record["pinned"] for record in records))
        with self.storage.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) AS total FROM replay_history WHERE user_id=?", (uid,)).fetchone()["total"], 12)
            self.assertEqual(db.execute("SELECT pinned FROM replay_history WHERE user_id=? AND duel_id=?", (uid, "game-0")).fetchone()["pinned"], 0)

    def test_replay_pinning_and_payload_retention_are_per_user(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        self.storage.record_duel("shared", a, {"name": "Alice"})
        self.storage.record_duel("shared", b, {"name": "Bob"})
        self.storage.update_replay(a, "shared", pinned=True)
        self.assertFalse(self.storage.replay(b, "shared")["pinned"])
        self.assertIsNone(self.storage.update_replay(b, "private", pinned=True))
        for index in range(10):
            self.storage.record_duel("game-" + str(index), b, {"status": "finished"})
        self.assertIsNone(self.storage.replay(b, "shared"))
        self.assertEqual(self.storage.replay(a, "shared")["name"], "Alice")
        self.assertFalse(self.storage.delete_replay(b, "shared"))
        self.assertTrue(self.storage.replay(a, "shared")["pinned"])

    def test_concurrent_pins_from_independent_adapters_cannot_exceed_ten(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        for index in range(9):
            self.storage.record_duel("pinned-" + str(index), uid, {"status": "finished"})
            self.storage.update_replay(uid, "pinned-" + str(index), pinned=True)
        for index in range(10):
            self.storage.record_duel("candidate-" + str(index), uid, {"status": "finished"})
        adapters = [self.reopen(initialize=False) for _ in range(10)]
        def pin(index):
            try:
                adapters[index].update_replay(uid, "candidate-" + str(index), pinned=True)
                return True
            except ApiError as error:
                self.assertEqual(error.status, 409)
                return False
        with ThreadPoolExecutor(max_workers=10) as workers:
            pinned = list(workers.map(pin, range(10)))
        self.assertEqual(sum(pinned), 1)
        self.assertEqual(sum(record["pinned"] for record in self.reopen().list_replays(uid)), 10)

    def test_replay_directory_and_detail_use_one_snapshot_when_a_new_game_finishes(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        writer = self.reopen(initialize=False)
        for index in range(10):
            writer.record_duel("game-" + str(index), uid, {"status": "finished"})
        original_connection = self.storage.connection

        def connection_with_new_completion(index):
            # Publish another completion immediately after the payload query
            # returns. A separate recent query under READ COMMITTED would
            # describe the new game while the payload still describes the old.
            @contextmanager
            def connection():
                with original_connection() as db:
                    class Cursor:
                        def __init__(self, cursor):
                            self.cursor = cursor
                        def complete(self):
                            writer.record_duel("game-" + str(index), uid, {"status": "finished"})
                        def fetchall(self):
                            rows = self.cursor.fetchall()
                            self.complete()
                            return rows
                        def fetchone(self):
                            row = self.cursor.fetchone()
                            self.cursor.fetchall()
                            self.complete()
                            return row
                    class Database:
                        def __init__(self):
                            self.injected = False
                        def execute(self, sql, parameters=()):
                            cursor = db.execute(sql, parameters)
                            if not self.injected and "FROM replays r" in sql:
                                self.injected = True
                                return Cursor(cursor)
                            return cursor
                    yield Database()
            return connection

        with patch.object(self.storage, "connection", connection_with_new_completion(10)):
            directory = self.storage.list_replays(uid)
        self.assertEqual([item["id"] for item in directory], ["game-" + str(index) for index in range(9, -1, -1)])
        self.assertTrue(all(item["recent"] for item in directory))
        self.assertIsNone(writer.replay(uid, "game-0"))
        with patch.object(self.storage, "connection", connection_with_new_completion(11)):
            replay = self.storage.replay(uid, "game-1")
        self.assertIsNotNone(replay)
        self.assertTrue(replay["recent"])
        self.assertIsNone(writer.replay(uid, "game-1"))

    def test_pin_lookup_is_indexed_and_schema_initialization_is_idempotent(self):
        def pinned_index_columns():
            with self.storage.connection() as db:
                if isinstance(self.storage, SqliteStorage):
                    return [row["name"] for row in db.execute("PRAGMA index_info('replay_history_pinned')").fetchall()]
                return [row["column_name"] for row in db.execute("""SELECT COLUMN_NAME AS column_name
                        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
                        AND TABLE_NAME='replay_history' AND INDEX_NAME='replay_history_pinned'
                        ORDER BY SEQ_IN_INDEX""").fetchall()]

        self.assertEqual(pinned_index_columns(), ["user_id", "pinned"])
        uid = self.storage.create_user("alice", "password123")["id"]
        self.storage.record_duel("indexed", uid, {"status": "finished", "frames": [{}]})
        saved = self.storage.update_replay(uid, "indexed", pinned=True)
        self.storage.initialize_schema()
        self.storage.initialize_schema()
        with self.storage.connection() as db:
            self.assertEqual([row["version"] for row in db.execute("SELECT version FROM schema_version").fetchall()], [SCHEMA_VERSION])
        self.assertEqual(pinned_index_columns(), ["user_id", "pinned"])
        self.assertEqual(self.storage.replay(uid, "indexed"), saved)
        self.assertEqual(len(self.storage.list_replays(uid)), 1)

    def test_profile_and_progress_reopen_without_sharing(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        self.storage.patch_player_state(a, profile={"display_name": "Alice", "bio": "玩家"})
        self.storage.patch_player_state(a, profile={"avatar": "icon"})
        state = self.reopen().player_state(a)
        self.assertEqual(state["profile"], {"display_name": "Alice", "bio": "玩家", "avatar": "icon"})
        self.assertEqual(self.storage.player_state(b)["profile"]["display_name"], "bob")
        self.assertEqual(state["progress"], {"academy": {}, "puzzles": {}})

    def test_custom_lobby_snapshot_survives_reopen_and_can_be_updated_or_deleted(self):
        room = {'name': '好友房', 'players': [{'id': 'owner', 'deck': {'main': [1, 2]}}], 'status': 'waiting'}
        self.storage.save_lobby('room-code', room)
        self.assertEqual(self.reopen().lobbies(), [{**room, 'id': 'room-code'}])
        changed = {**room, 'id': 'untrusted-id', 'status': 'playing', 'duel_id': 'native-room'}
        self.storage.save_lobby('room-code', changed)
        self.assertEqual(self.reopen().lobbies(), [{**changed, 'id': 'room-code'}])
        self.storage.delete_lobby('room-code')
        self.storage.delete_lobby('room-code')
        self.assertEqual(self.reopen().lobbies(), [])

    def test_settlement_is_idempotent_and_cleans_active_room(self):
        a = self.storage.create_user("alice", "password123")["id"]
        b = self.storage.create_user("bob", "password123")["id"]
        self.storage.save_active_duel("room", {"users": [a, b], "checkpoint": "seed"})
        self.assertEqual(self.reopen().active_duels()[0]["id"], "room")
        outcomes = [{"user_id": a, "result": "win", "mode": "match", "academy_id": "lesson"},
                    {"user_id": b, "result": "loss", "mode": "match"}]
        self.assertTrue(self.storage.settle_duel("room", outcomes))
        self.assertFalse(self.reopen().settle_duel("room", outcomes))
        self.assertEqual(self.storage.active_duels(), [])
        self.storage.save_active_duel("room", {"checkpoint": "stale"})
        self.assertEqual(self.storage.active_duels(), [])
        state = self.reopen().player_state(a)
        self.assertEqual((state["stats"]["duels"], state["stats"]["wins"]), (1, 1))
        self.assertTrue(state["progress"]["academy"]["lesson"]["completed"])
        self.assertEqual(state["progress"]["academy"]["lesson"]["attempts"], 1)
        self.assertEqual(self.storage.player_state(b)["stats"]["losses"], 1)

    def test_failed_settlement_rolls_back_every_player_and_marker(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        self.storage.save_active_duel("room", {"users": [uid]})
        with self.assertRaises(ValueError):
            self.storage.settle_duel("room", [{"user_id": uid, "result": "win"}, {"user_id": "missing", "result": "loss"}])
        self.assertEqual(self.storage.player_state(uid)["stats"]["wins"], 0)
        self.assertEqual(len(self.storage.active_duels()), 1)
        self.assertTrue(self.storage.settle_duel("room", [{"user_id": uid, "result": "draw"}]))
        self.assertEqual(self.storage.player_state(uid)["stats"]["draws"], 1)

    def test_interrupted_games_do_not_count_as_losses(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        self.storage.settle_duel("abort", [{"user_id": uid, "result": "aborted", "mode": "puzzle", "puzzle_id": "p1"}])
        state = self.reopen().player_state(uid)
        self.assertEqual((state["stats"]["duels"], state["stats"]["losses"], state["stats"]["aborted"]), (0, 0, 1))
        self.assertFalse(state["progress"]["puzzles"]["p1"]["completed"])
        self.assertEqual(state["progress"]["puzzles"]["p1"]["attempts"], 1)

    def test_match_statistics_are_durable_independent_of_practice_and_replay_deletion(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        other = self.storage.create_user("bob", "password123")["id"]
        for result in ("win", "loss", "draw", "aborted"):
            outcomes = [{"user_id": uid, "mode": "match", "result": result}]
            self.assertTrue(self.storage.settle_duel("match-" + result, outcomes))
            self.assertFalse(self.reopen().settle_duel("match-" + result, outcomes))
        for mode in ("cpu", "practice", "ai", "ai-vs-ai", "puzzle"):
            self.storage.settle_duel(mode + "-win", [{"user_id": uid, "mode": mode, "result": "win"}])
        match_stats = {"duels": 3, "wins": 1, "losses": 1, "draws": 1, "aborted": 1}
        stats = self.reopen().player_state(uid)["stats"]
        self.assertEqual(stats["by_mode"]["match"], match_stats)
        self.assertEqual((stats["duels"], stats["wins"]), (8, 6))
        self.storage.record_duel("match-win", uid, {"mode": "match", "status": "finished", "winner": uid})
        self.assertTrue(self.storage.delete_replay(uid, "match-win"))
        self.assertEqual(self.reopen().player_state(uid)["stats"]["by_mode"]["match"], match_stats)
        self.assertNotIn("match", self.storage.player_state(other)["stats"]["by_mode"])
        with self.storage.connection() as db:
            record = db.execute("SELECT data FROM settled_duels WHERE duel_id=?", ("match-win",)).fetchone()
        saved = json.loads(record["data"] if isinstance(record, dict) else record[0])
        self.assertEqual(saved, [{"user_id": uid, "mode": "match", "result": "win"}])

    def test_concurrent_accounts_and_sessions_do_not_block_other_players(self):
        def register(index):
            storage = self.reopen()
            user = storage.create_user("player" + str(index), "password123")
            token = storage.create_session(user["id"])
            storage.patch_player_state(user["id"], profile={"bio": str(index)})
            return user, token, index
        with ThreadPoolExecutor(max_workers=8) as workers:
            players = list(workers.map(register, range(16)))
        self.assertEqual(len({user["id"] for user, _, _ in players}), 16)
        for user, token, index in players:
            self.assertEqual(self.storage.session_user(token), user)
            self.assertEqual(self.storage.player_state(user["id"])["profile"]["bio"], str(index))

    def test_concurrent_repeated_and_independent_settlements(self):
        uid = self.storage.create_user("alice", "password123")["id"]
        def settle(index):
            # Independent storage instances exercise database transactions.
            return self.reopen().settle_duel("duel-" + str(index // 2), [{"user_id": uid, "result": "win", "mode": "match"}])
        with ThreadPoolExecutor(max_workers=8) as workers:
            outcomes = list(workers.map(settle, range(24)))
        self.assertEqual(sum(outcomes), 12)
        self.assertEqual(self.reopen().player_state(uid)["stats"]["wins"], 12)
        self.assertEqual(self.reopen().player_state(uid)["stats"]["by_mode"]["match"]["duels"], 12)

    def test_deferred_adapter_never_initializes_another_servers_live_schema(self):
        user = self.storage.create_user("original", "password123")
        with self.storage.service_lock():
            competitor = self.reopen(initialize=False)
            with self.assertRaises(StorageBusy):
                with competitor.service_lock():
                    competitor.initialize_schema()
            self.assertEqual(self.storage.active_duels(), [])
            self.assertEqual(self.storage.authenticate("original", "password123"), user)
            with self.storage.connection() as db:
                self.assertEqual(db.execute("SELECT max(version) AS version FROM schema_version").fetchone()["version"], SCHEMA_VERSION)

    def test_different_schema_version_is_rejected(self):
        for version in (0, SCHEMA_VERSION + 1):
            with self.subTest(version=version):
                with self.storage.connection() as db:
                    db.execute("UPDATE schema_version SET version=?", (version,))
                try:
                    with self.assertRaises(ValueError):
                        self.reopen()
                finally:
                    with self.storage.connection() as db:
                        db.execute("UPDATE schema_version SET version=?", (SCHEMA_VERSION,))

    def test_service_lock_rejects_a_second_owner_and_detects_release(self):
        second = self.reopen()
        with self.storage.service_lock():
            self.assertTrue(self.storage.service_lock_alive())
            with self.assertRaises(StorageBusy):
                with second.service_lock():
                    pass
        self.assertFalse(self.storage.service_lock_alive())
        with self.assertRaises(StorageBusy):
            self.storage.active_duels()
        with second.service_lock():
            self.assertTrue(second.service_lock_alive())


class SqliteStorageTests(StorageContract, unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "players.sqlite3"
        self.storage = SqliteStorage(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def reopen(self, initialize=True):
        return SqliteStorage(self.path, initialize=initialize)

    def test_deferred_sqlite_schema_creates_database_only_under_lock(self):
        path = Path(self.temp.name) / "deferred.sqlite3"
        deferred = create_storage({"data_dir": self.temp.name,
                                   "database": {"driver": "sqlite", "sqlite_path": str(path)}}, initialize=False)
        self.assertFalse(path.exists())
        with deferred.service_lock():
            self.assertFalse(path.exists())
            deferred.initialize_schema()
            self.assertTrue(path.exists())
            user = deferred.create_user("deferred", "password123")
            self.assertEqual(deferred.authenticate("deferred", "password123"), user)

    def test_factory_defaults_to_complete_mysql_configuration(self):
        with patch("services.game.mysql_storage.MySqlStorage") as adapter:
            self.assertIs(create_storage({"data_dir": self.temp.name}), adapter.return_value)
            database = adapter.call_args.args[0]
            self.assertEqual(database["driver"], "mysql")
            self.assertEqual(database["name"], "ygo_fight")
            self.assertEqual(database["host"], "127.0.0.1")
            self.assertEqual(database["connect_timeout"], 10)
            self.assertEqual(database["tls"], {"enabled": False, "ca": "", "cert": "", "key": "", "verify_identity": True})

    def test_factory_merges_partial_database_and_nested_tls_overrides(self):
        with patch("services.game.mysql_storage.MySqlStorage") as adapter:
            create_storage({"database": {"port": 3310, "name": "custom", "tls": {"enabled": True}}})
            database = adapter.call_args.args[0]
            self.assertEqual(database["driver"], "mysql")
            self.assertEqual((database["port"], database["name"]), (3310, "custom"))
            self.assertTrue(database["tls"]["enabled"])
            self.assertTrue(database["tls"]["verify_identity"])
            self.assertEqual(database["tls"]["ca"], "")

    def test_factory_explicit_sqlite_uses_data_directory_fallback(self):
        storage = create_storage({"data_dir": self.temp.name, "database": {"driver": "sqlite"}})
        self.assertIsInstance(storage, SqliteStorage)
        self.assertEqual(storage.path, str(self.path))

    def test_factory_rejects_unknown_driver(self):
        with self.assertRaises(ValueError):
            create_storage({"data_dir": self.temp.name, "database": {"driver": "unknown"}})

    def test_offline_migration_preserves_every_resource_and_rejects_overwrite(self):
        user = self.storage.create_user("alice", "password123")
        uid = user["id"]
        token = self.storage.create_session(uid)
        self.storage.put_item("decks", uid, {"id": "deck", "name": "卡组"})
        self.storage.put_preferences(uid, {"theme": "light"})
        self.storage.patch_player_state(uid, profile={"bio": "玩家"})
        self.storage.record_duel("completed", uid, {"status": "ended"})
        self.storage.save_active_duel("room", {"checkpoint": "seed"})
        self.storage.save_lobby('invite-code', {'status': 'waiting', 'host_id': uid})
        target_path = Path(self.temp.name) / "destination.sqlite3"
        counts = migrate_sqlite(self.path, SqliteStorage(target_path))
        target = SqliteStorage(target_path)
        self.assertEqual(counts["users"], 1)
        self.assertEqual(target.authenticate("alice", "password123"), user)
        self.assertEqual(target.session_user(token), user)
        self.assertEqual(target.get_item("decks", uid, "deck")["name"], "卡组")
        self.assertEqual(target.player_state(uid)["profile"]["bio"], "玩家")
        self.assertEqual(len(target.active_duels()), 1)
        self.assertEqual(counts['custom_lobbies'], 1)
        self.assertEqual(target.lobbies()[0]['host_id'], uid)
        with self.assertRaises(ValueError):
            migrate_sqlite(self.path, SqliteStorage(target_path))
        with self.storage.service_lock():
            with self.assertRaises(StorageBusy):
                migrate_sqlite(self.path, SqliteStorage(Path(self.temp.name) / "other.sqlite3"))


@unittest.skipUnless(os.environ.get("YGO_TEST_MYSQL_CONFIG"), "No isolated MySQL configuration supplied")
class MySqlStorageTests(StorageContract, unittest.TestCase):
    def setUp(self):
        from services.game.mysql_storage import MySqlStorage
        self.config = json.loads(os.environ["YGO_TEST_MYSQL_CONFIG"])
        if not self.config["name"].startswith("ygo_test_"):
            raise RuntimeError("MySQL tests require a database named ygo_test_*; they clear its player tables")
        self.storage = MySqlStorage(self.config)
        clear_mysql_players(self.storage)

    def reopen(self, initialize=True):
        from services.game.mysql_storage import MySqlStorage
        return MySqlStorage(self.config, initialize=initialize)

    def test_deferred_mysql_constructor_does_not_contact_database(self):
        from services.game.mysql_storage import MySqlStorage
        with patch.object(MySqlStorage, "_connect", side_effect=AssertionError("Deferred constructor contacted DB")):
            deferred = create_storage({"database": {**self.config, "driver": "mysql"}}, initialize=False)
        with deferred.service_lock():
            deferred.initialize_schema()
            with deferred.connection() as db:
                self.assertEqual(db.execute("SELECT max(version) AS version FROM schema_version").fetchone()["version"], SCHEMA_VERSION)

    def test_lost_mysql_lease_fails_closed(self):
        with self.storage.service_lock():
            self.storage._lease_connection.close()
            self.assertFalse(self.storage.service_lock_alive())
            with self.assertRaises(StorageBusy):
                self.storage.create_user("alice", "password123")

    def test_lost_lease_rolls_back_an_in_flight_transaction(self):
        with self.storage.service_lock():
            with self.assertRaises(StorageBusy):
                with self.storage.connection() as db:
                    db.execute("INSERT INTO users (id,username,salt,password_hash,created_at) VALUES (?,?,?,?,?)",
                               ("pending", "pending", "0" * 32, "invalid", 0))
                    self.storage._lease_connection.close()
            with self.reopen().connection() as db:
                self.assertIsNone(db.execute("SELECT 1 FROM users WHERE id=?", ("pending",)).fetchone())

    def test_sqlite_migration_into_real_mysql_preserves_login_and_state(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "players.sqlite3"
            source = SqliteStorage(path)
            user = source.create_user("migrated", "password123")
            token = source.create_session(user["id"])
            source.patch_player_state(user["id"], profile={"bio": "迁移"})
            source.save_active_duel("room", {"users": [user["id"]]})
            counts = migrate_sqlite(path, self.storage)
            target = self.reopen()
            self.assertEqual(counts["users"], 1)
            self.assertEqual(target.authenticate("migrated", "password123"), user)
            self.assertEqual(target.session_user(token), user)
            self.assertEqual(target.player_state(user["id"])["profile"]["bio"], "迁移")
            self.assertEqual(target.active_duels()[0]["id"], "room")


if __name__ == "__main__":
    unittest.main()
