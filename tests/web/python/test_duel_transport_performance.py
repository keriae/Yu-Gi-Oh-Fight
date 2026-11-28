"""Behavior boundaries of transport allocation and snapshot reuse optimizations."""
import copy
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import threading
import unittest
from unittest.mock import patch

from services.game.duel_clock import DuelClock
from services.game.duel_transport import DuelStateCache, compact_state, viewer_state_token
from services.game.validation import ApiError
from tools.web.benchmark_duel_transport import representative_state
from . import test_server as fixture
from .test_match_clock import FakeTime


def wire(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


class TransportEncodingTests(unittest.TestCase):
    def test_reused_encoders_keep_canonical_tokens_identical_and_thread_safe(self):
        states = [representative_state(), representative_state(long_game=True)]
        states += [{"id": "特殊\"\\\n", "revision": index, "status": "playing", "clock": {"sampled_at": 123},
                    "flags": {"bool": True, "integer": 1, "float": 1.0, "nested": [{"雪": "😀", "null": None}]}}
                   for index in range(20)]
        expected = [hashlib.sha256(json.dumps({"viewer": "alice", "state": {key: value for key, value in state.items()
                    if key not in ("clock", "transport")}}, ensure_ascii=False, sort_keys=True,
                    separators=(",", ":")).encode()).hexdigest() for state in states]
        with ThreadPoolExecutor(max_workers=8) as pool:
            actual = list(pool.map(lambda state: viewer_state_token("alice", state), states * 10))
        self.assertEqual(actual, expected * 10)

    def test_delta_size_decisions_and_clock_samples_match_full_json_even_when_reusing_a_cached_target(self):
        for length in range(0, 360, 9):
            for clock in ({"version": 7, "remaining_ms": {"alice": 999999999}, "sampled_at": 123456789}, None, "absent"):
                with self.subTest(length=length, clock=clock):
                    state = {"id": "room", "revision": 4, "status": "playing", "text": "卡" * length, "clock": {"v": 1}}
                    changed = {**state, "revision": 5, "flag": True}
                    cache = DuelStateCache()
                    token = cache.response(state, "alice", delta=True)["transport"]["state_token"]
                    cache.response(changed, "alice", since=4, state_token=token, delta=True)
                    if clock == "absent": changed.pop("clock")
                    else: changed["clock"] = clock
                    candidate = {"id": "room", "revision": 5, "clock": changed.get("clock"),
                                 "changes": [["set", ["flag"], True]],
                                 "transport": {"version": 1, "kind": "delta", "base_revision": 4,
                                  "base_token": token, "state_token": viewer_state_token("alice", changed)}}
                    expected = "delta" if len(wire(candidate)) + 64 < len(wire(compact_state(changed, "alice"))) else "full"
                    result = cache.response(changed, "alice", since=4, state_token=token, delta=True)
                    self.assertEqual(result["transport"]["kind"], expected)
                    if expected == "delta": self.assertEqual(result["clock"], changed.get("clock"))
                    elif clock != "absent": self.assertEqual(result["clock"], clock)

    def test_nested_json_type_changes_are_not_lost_by_the_faster_comparator(self):
        base = representative_state(long_game=True)
        base["flags"] = {"enabled": True, "numbers": [1, {"value": 0}]}
        cache = DuelStateCache()
        token = cache.response(base, "alice", delta=True)["transport"]["state_token"]
        changed = copy.deepcopy(base)
        changed["revision"] += 1
        changed["flags"] = {"enabled": 1, "numbers": [1.0, {"value": False}]}
        reply = cache.response(changed, "alice", since=base["revision"], state_token=token, delta=True)
        self.assertEqual(reply["transport"]["kind"], "delta")
        self.assertIn(["set", ["flags", "enabled"], 1], reply["changes"])
        self.assertIn(["set", ["flags", "numbers", 0], 1.0], reply["changes"])
        self.assertIn(["set", ["flags", "numbers", 1, "value"], False], reply["changes"])


class RoomSnapshotReuseTests(unittest.TestCase):
    setUp = fixture.ServerTests.setUp
    tearDown = fixture.ServerTests.tearDown
    register = fixture.ServerTests.register

    def create(self):
        return self.app.create_duel([{"id": self.user_a["id"], "name": "Alice", "deck": self.app.catalog.deck("starter")},
                                     {"id": self.user_b["id"], "name": "Bob", "deck": self.app.catalog.deck("starter")}], "match")

    def test_immediate_wait_builds_each_private_projection_once_and_never_reuses_it_for_another_viewer(self):
        duel = self.create()
        original = self.app.engine.snapshot
        def snapshot(did, uid):
            state = original(did, uid)
            for player in state["players"]:
                player["zones"] = {"hand": [{"code": 11 if player["id"] == uid else 0}]}
            return state
        with patch.object(self.app.engine, "snapshot", side_effect=snapshot) as samples:
            state = self.app.wait_state(duel, self.user_a["id"], 0, 0)
        self.assertEqual(samples.call_count, 2, "one clock sample also supplies its own viewer projection")
        self.assertEqual(state["players"][0]["zones"]["hand"][0]["code"], 11)
        self.assertEqual(state["players"][1]["zones"]["hand"][0]["code"], 0)
        self.assertEqual(self.app.duel_meta[duel]["replay"][self.user_b["id"]]["frames"][-1]["players"][0]["zones"]["hand"][0]["code"], 0)

    def test_wait_rebuilds_after_releasing_the_lock_and_observes_new_rule_events(self):
        duel = self.create()
        state = self.app.state(duel, self.user_a["id"])
        entered = threading.Event()
        condition = self.app.duel_meta[duel]["changed"]
        original_wait = condition.wait
        def wait(seconds):
            entered.set();return original_wait(seconds)
        with patch.object(condition, "wait", side_effect=wait), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.app.wait_state, duel, self.user_a["id"], state["revision"], 10)
            self.assertTrue(entered.wait(3))
            with self.app.duel_lock:
                native = self.app.engine.states[duel]
                native["revision"] += 1;native["log"].append("new rule event")
                condition.notify_all()
            reply = pending.result(timeout=3)
        self.assertGreater(reply["revision"], state["revision"])
        self.assertIn("new rule event", reply["log"])

    def test_expired_session_is_rechecked_before_building_a_post_wakeup_view(self):
        duel = self.create()
        state = self.app.state(duel, self.user_a["id"])
        entered = threading.Event();condition = self.app.duel_meta[duel]["changed"]
        original_wait, original_state = condition.wait, self.app.state
        def wait(seconds): entered.set();return original_wait(seconds)
        with patch.object(condition, "wait", side_effect=wait), \
             patch.object(self.app.storage, "session_user", side_effect=[self.user_a, None]), \
             patch.object(self.app, "state", side_effect=original_state) as states, ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.app.wait_state, duel, self.user_a["id"], state["revision"], 10, "session")
            self.assertTrue(entered.wait(3))
            with self.app.duel_lock: condition.notify_all()
            with self.assertRaises(ApiError) as error: pending.result(timeout=3)
            self.assertEqual(error.exception.status, 401)
            self.assertEqual(states.call_count, 1)

    def test_clock_forfeit_discards_the_pre_timeout_snapshot_and_returns_the_native_terminal_state(self):
        duel = self.create()
        timer = FakeTime()
        clock = DuelClock([self.user_a["id"], self.user_b["id"]], 2, now=timer.now, wall=timer.wall)
        self.app.duel_meta[duel]["_clock"] = clock
        clock.update(self.app.engine.snapshot(duel, self.user_a["id"]))
        timer.advance(3)
        state = self.app.state(duel, self.user_a["id"])
        self.assertEqual(state["status"], "finished")
        self.assertIsNone(state["prompt"])
        self.assertEqual(self.app.duel_meta[duel]["clock_forfeit"]["loser"], self.user_b["id"])

    def test_a_deadline_crossed_during_session_validation_cannot_return_the_reused_playing_snapshot(self):
        duel = self.create()
        timer = FakeTime()
        clock = DuelClock([self.user_a["id"], self.user_b["id"]], 2, now=timer.now, wall=timer.wall)
        self.app.duel_meta[duel]["_clock"] = clock
        def session(_token): timer.advance(3);return self.user_a
        with patch.object(self.app.storage, "session_user", side_effect=session):
            state = self.app.wait_state(duel, self.user_a["id"], 0, 0, "session")
        self.assertEqual(state["status"], "finished")
        self.assertIsNone(state["prompt"])
        self.assertEqual(self.app.duel_meta[duel]["clock_forfeit"]["loser"], self.user_b["id"])


if __name__ == "__main__":
    unittest.main()
