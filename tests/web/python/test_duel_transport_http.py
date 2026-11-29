"""Isolated HTTP long polls preserve authorization while omitting repeated views."""
import copy
from concurrent.futures import ThreadPoolExecutor
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from .helpers import Client
from . import test_server as fixture


class CompactDuelHTTPTests(unittest.TestCase):
    register = fixture.ServerTests.register

    def setUp(self):
        fixture.ServerTests.setUp(self)
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        matched = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]
        self.duel = matched["duel_id"]
        self.url = "/api/duels/" + self.duel

    tearDown = fixture.ServerTests.tearDown

    def full(self, client=None):
        status, state, headers = (client or self.a).request(self.url + "?compact=1")
        self.assertEqual(status, 200)
        self.assertEqual(state["transport"]["version"], 1)
        self.assertEqual(state["transport"]["kind"], "full")
        self.assertRegex(state["transport"]["state_token"], r"^[a-f0-9]{64}$")
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers.get("ETag"))
        return state

    def poll_url(self, state, *, wait=0, token=None):
        return self.url + "?" + urlencode({"compact": 1, "since": state["revision"], "wait": wait,
            "since_clock_version": state["clock"]["version"],
            "state_token": state["transport"]["state_token"] if token is None else token})

    def test_legacy_requests_keep_the_complete_original_protocol(self):
        status, state, headers = self.a.request(self.url)
        self.assertEqual(status, 200)
        self.assertNotIn("transport", state)
        self.assertEqual(headers["Cache-Control"], "no-store")
        status, polled, _ = self.a.request(self.url + "?since=" + str(state["revision"]) + "&wait=0")
        self.assertEqual(status, 200)
        self.assertIn("players", polled)
        self.assertNotIn("transport", polled)

    def test_unchanged_clock_only_response_stays_private_and_can_be_rehydrated(self):
        full = self.full()
        status, reply, headers = self.a.request(self.poll_url(full))
        self.assertEqual(status, 200)
        self.assertEqual(set(reply), {"id", "revision", "clock", "transport"})
        self.assertEqual(reply["transport"]["kind"], "unchanged")
        self.assertEqual(reply["transport"]["base_revision"], full["revision"])
        self.assertEqual(reply["transport"]["state_token"], full["transport"]["state_token"])
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers.get("ETag"))
        recovered = {**full, "clock": reply["clock"]}
        latest = self.full()
        self.assertEqual({key: value for key, value in recovered.items() if key != "clock"},
                         {key: value for key, value in latest.items() if key != "clock"})

    def test_missing_or_mismatched_baseline_falls_back_to_full(self):
        full = self.full()
        for suffix in ("?compact=1&since=" + str(full["revision"]) + "&wait=0",
                       self.poll_url(full, token="0" * 64), self.poll_url(full, token="f" * 64)):
            status, reply, _ = self.a.request(self.url + suffix if suffix.startswith("?") else suffix)
            self.assertEqual(status, 200)
            self.assertEqual(reply["transport"]["kind"], "full")
            self.assertIn("players", reply)

    def test_a_positive_wait_can_return_a_new_clock_sample_without_the_board(self):
        full = self.full()
        started = time.monotonic()
        status, reply, headers = self.a.request(self.poll_url(full, wait=.1))
        self.assertEqual(status, 200)
        self.assertGreaterEqual(time.monotonic() - started, .08)
        self.assertEqual(reply["transport"]["kind"], "unchanged")
        self.assertNotEqual(reply["clock"]["sampled_at"], full["clock"]["sampled_at"])
        self.assertEqual(reply["transport"]["state_token"], full["transport"]["state_token"])
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_a_different_viewer_cannot_reuse_another_players_token(self):
        first = self.full()
        status, second, _ = self.b.request(self.poll_url(first))
        self.assertEqual(status, 200)
        self.assertEqual(second["transport"]["kind"], "full")
        self.assertNotEqual(second["transport"]["state_token"], first["transport"]["state_token"])
        self.assertEqual(Client(self.base).request(self.poll_url(first))[0], 401)

    def test_native_changes_and_terminal_states_always_send_full(self):
        full = self.full()
        actor = self.a if full["prompt"]["controller"] == self.user_a["id"] else self.b
        status, responded, _ = actor.request(self.url + "/respond", "POST", {
            "prompt_id": full["prompt"]["id"], "revision": full["revision"], "action_ids": ["summon"]})
        self.assertEqual(status, 200)
        self.assertNotIn("transport", responded)
        status, changed, _ = self.a.request(self.poll_url(full))
        self.assertEqual(status, 200)
        self.assertEqual(changed["transport"]["kind"], "full")
        self.assertNotEqual(changed["revision"], full["revision"])
        self.assertEqual(self.a.request(self.url + "/surrender", "POST", {})[0], 200)
        terminal = self.full()
        status, reply, _ = self.a.request(self.poll_url(terminal))
        self.assertEqual(status, 200)
        self.assertEqual(reply["transport"]["kind"], "full")
        self.assertEqual(reply["status"], "finished")

    def test_viewer_preference_changes_wake_a_poll_with_the_same_game_revision(self):
        full = self.full()
        waiting = threading.Event()
        condition = self.app.duel_meta[self.duel]["changed"]
        original = condition.wait
        def wait(timeout):
            waiting.set()
            return original(timeout)
        with patch.object(condition, "wait", side_effect=wait), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.a.request, self.poll_url(full, wait=10))
            self.assertTrue(waiting.wait(5))
            status, _, _ = self.a.request("/api/preferences", "PUT",
                                         {"player_names": {"Duel": {"0": "新的显示名称"}}})
            self.assertEqual(status, 200)
            status, changed, _ = pending.result(timeout=5)
        self.assertEqual(status, 200)
        self.assertEqual(changed["revision"], full["revision"])
        self.assertEqual(changed["transport"]["kind"], "full")
        self.assertNotEqual(changed["transport"]["state_token"], full["transport"]["state_token"])
        self.assertEqual(next(player for player in changed["players"] if player["id"] == self.user_a["id"])["name"],
                         "新的显示名称")

    def test_expired_sessions_are_rechecked_before_a_compact_poll_returns(self):
        full = self.full()
        waiting = threading.Event()
        condition = self.app.duel_meta[self.duel]["changed"]
        original = condition.wait
        def wait(timeout):
            waiting.set()
            return original(timeout)
        with patch.object(condition, "wait", side_effect=wait), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.a.request, self.poll_url(full, wait=10))
            self.assertTrue(waiting.wait(5))
            self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
            self.app.notify_viewer_state(self.user_a["id"])
            status, _, headers = pending.result(timeout=5)
        self.assertEqual(status, 401)
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_revoked_spectator_permissions_do_not_return_an_old_view(self):
        watcher = Client(self.base)
        user = self.register(watcher, "watcher")
        meta = self.app.duel_meta[self.duel]
        meta.update(custom_room_id="watch-room", allow_spectators=True, spectators=[user["id"]])
        with patch.object(self.app.engine, "spectator_snapshot", create=True,
                          side_effect=lambda duel: copy.deepcopy(self.app.engine.states[duel])):
            full = self.full(watcher)
            self.assertTrue(full["spectator"])
            meta["allow_spectators"] = False
            self.assertEqual(watcher.request(self.poll_url(full))[0], 404)

    def test_transport_parameters_reject_ambiguous_or_invalid_values(self):
        for suffix in ("compact=", "compact=0", "compact=2", "compact=1&compact=1",
                       "state_token=" + "a" * 64, "compact=1&state_token=" + "a" * 64,
                       "compact=1&since=1&state_token=", "compact=1&since=1&state_token=" + "A" * 64,
                       "compact=1&since=1&state_token=short", "compact=1&since=1&since=1",
                       "compact=1&since=1&wait=0&wait=1", "compact=1&since=-1",
                       "compact=1&since=1&wait=nan", "compact=1&since=1&since_clock_version=-1",
                       "delta=1", "compact=1&delta=0", "compact=1&delta=1&delta=1"):
            status, _, headers = self.a.request(self.url + "?" + suffix)
            self.assertEqual(status, 400, suffix)
            self.assertEqual(headers["Cache-Control"], "no-store")

    def delta_baseline(self, client=None):
        status, state, headers = (client or self.a).request(self.url + "?compact=1&delta=1")
        self.assertEqual(status, 200)
        self.assertEqual(state["transport"]["kind"], "full")
        self.assertEqual(headers["Cache-Control"], "no-store")
        return state

    def test_delta_subscription_sends_appended_logs_and_preserves_legacy_mutation_responses(self):
        with self.app.duel_lock:
            self.app.engine.states[self.duel]["log"] = [f"native step {index}: effect {index * 7919}" for index in range(400)]
        full = self.delta_baseline()
        actor = self.a if full["prompt"]["controller"] == self.user_a["id"] else self.b
        status, posted, _ = actor.request(self.url + "/respond", "POST", {
            "prompt_id": full["prompt"]["id"], "revision": full["revision"], "action_ids": ["summon"]})
        self.assertEqual(status, 200)
        self.assertNotIn("transport", posted)
        with self.app.duel_lock:
            self.app.engine.states[self.duel]["log"].append("new native step")
        status, reply, headers = self.a.request(self.poll_url(full) + "&delta=1")
        self.assertEqual(status, 200)
        self.assertEqual(reply["transport"]["kind"], "delta")
        self.assertEqual(reply["transport"]["base_token"], full["transport"]["state_token"])
        self.assertIn(["shift", ["log"], 1, ["new native step"]], reply["changes"])
        self.assertNotIn("players", reply)
        self.assertNotIn("log", reply)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers.get("ETag"))
        status, latest, _ = self.a.request(self.poll_url(reply) + "&delta=1")
        self.assertEqual(status, 200)
        self.assertEqual(latest["transport"]["kind"], "unchanged")

    def test_delta_baselines_never_replace_current_authorization_or_another_viewer(self):
        with self.app.duel_lock:
            self.app.engine.states[self.duel]["log"] = ["existing log " * 100] * 100
        full = self.delta_baseline()
        with self.app.duel_lock:
            self.app.engine.states[self.duel]["revision"] += 1
        status, reply, _ = self.b.request(self.poll_url(full) + "&delta=1")
        self.assertEqual(status, 200)
        self.assertEqual(reply["transport"]["kind"], "full")
        self.assertNotEqual(reply["transport"]["state_token"], full["transport"]["state_token"])
        self.assertEqual(Client(self.base).request(self.poll_url(full) + "&delta=1")[0], 401)
        watcher = Client(self.base)
        user = self.register(watcher, "delta-watcher")
        meta = self.app.duel_meta[self.duel]
        meta.update(custom_room_id="watch-room", allow_spectators=True, spectators=[user["id"]])
        with patch.object(self.app.engine, "spectator_snapshot", create=True,
                          side_effect=lambda duel: copy.deepcopy(self.app.engine.states[duel])):
            spectator = self.delta_baseline(watcher)
            meta["allow_spectators"] = False
            self.assertEqual(watcher.request(self.poll_url(spectator) + "&delta=1")[0], 404)

    def test_expired_delta_cache_falls_back_to_full_with_current_view(self):
        full = self.delta_baseline()
        cache = self.app._transport_cache
        with cache.lock:
            for key in list(cache.entries):
                cache._drop(key)
        with self.app.duel_lock:
            self.app.engine.states[self.duel]["revision"] += 1
        status, reply, _ = self.a.request(self.poll_url(full) + "&delta=1")
        self.assertEqual(status, 200)
        self.assertEqual(reply["transport"]["kind"], "full")
        self.assertGreater(reply["revision"], full["revision"])


if __name__ == "__main__":
    unittest.main()
