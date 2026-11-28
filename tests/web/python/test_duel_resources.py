"""Resource readiness pauses game progress without exposing opponent decks."""
import copy
from concurrent.futures import ThreadPoolExecutor
import threading
import unittest
from unittest.mock import Mock, patch

from services.game.application import Application
from services.game.duel_clock import DuelClock
from services.game.matchmaking import Matchmaker
from services.game.validation import ApiError
from .helpers import Client, FakeCatalog
from . import test_server as fixture
from .test_custom_rooms import DurableLobbyEngine
from .test_match_clock import FakeTime, native_state


class DuelResourceTests(unittest.TestCase):
    setUp = fixture.ServerTests.setUp
    tearDown = fixture.ServerTests.tearDown
    register = fixture.ServerTests.register

    def create(self, *, mode="match", loading=True, custom=None):
        self.players = [{"id": self.user_a["id"], "name": "Alice", "deck": {"name": "Alice deck", "main": [1, 2], "extra": [3], "side": [4]}},
                        {"id": self.user_b["id"], "name": "Bob", "deck": {"name": "Bob deck", "main": [21, 22], "extra": [23], "side": [24]}}]
        return self.app.create_duel(self.players, mode, loading_resources=loading, custom_room=custom)

    def response_body(self, state):
        return {"prompt_id": state["prompt"]["id"], "revision": state["revision"], "action_ids": ["summon"]}

    def test_both_players_must_finish_loading_before_commands_and_clock_resume(self):
        duel = self.create()
        timer = FakeTime()
        meta = self.app.duel_meta[duel]
        meta["_clock"] = DuelClock([p["id"] for p in self.players], 10, now=timer.now, wall=timer.wall)
        before = self.app.state(duel, self.user_b["id"])
        self.assertTrue(before["resource_loading"]["pending"])
        self.assertEqual(before["resource_loading"]["waiting_for"], [self.user_a["id"], self.user_b["id"]])
        self.assertEqual(before["clock"]["pause_reason"], "resources")
        for command in (lambda: self.app.respond(duel, self.user_b["id"], self.response_body(before)),
                        lambda: self.app.durable_command(duel, self.user_b["id"], "respond", before["prompt"]["id"], ["summon"]),
                        lambda: self.app.ai(duel, self.user_a["id"], {})):
            with self.assertRaises(ApiError) as error: command()
            self.assertEqual(error.exception.status, 409)
        first = self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        self.assertTrue(first["resource_loading"]["pending"])
        self.assertTrue(first["resource_loading"]["ready"])
        self.assertFalse(self.app.state(duel, self.user_b["id"])["resource_loading"]["ready"])
        timer.advance(1000)
        waiting = self.app.state(duel, self.user_b["id"])
        self.assertEqual(waiting["status"], "playing")
        self.assertEqual(waiting["clock"]["remaining_ms"], {p["id"]: 10000 for p in self.players})
        complete = self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        self.assertFalse(complete["resource_loading"]["pending"])
        self.assertEqual(complete["resource_loading"]["waiting_for"], [])
        self.assertEqual(complete["clock"]["active_player"], self.user_b["id"])
        posted = self.app.respond(duel, self.user_b["id"], self.response_body(complete))
        self.assertGreater(posted["revision"], complete["revision"])

    def test_ready_is_idempotent_and_does_not_grant_a_new_turn_budget(self):
        duel = self.create()
        self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        ready = self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        again = self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        self.assertEqual(ready["revision"], again["revision"])
        self.assertLessEqual(again["clock"]["remaining_ms"][self.user_b["id"]], ready["clock"]["remaining_ms"][self.user_b["id"]])
        for body in ({}, {"ready": False}, {"ready": 1}, {"ready": "true"}, {"ready": True, "user_id": self.user_a["id"]}):
            with self.subTest(body=body), self.assertRaises(ApiError):
                self.app.resources_ready(duel, self.user_a["id"], body)

    def test_failed_readiness_save_keeps_the_barrier_and_clock_paused(self):
        duel = self.create()
        self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        with patch.object(self.app.storage, "save_active_duel", side_effect=RuntimeError("storage unavailable")):
            with self.assertRaises(ApiError) as error:
                self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        self.assertEqual(error.exception.status, 503)
        state = self.app.state(duel, self.user_b["id"])
        self.assertTrue(state["resource_loading"]["pending"])
        self.assertFalse(state["resource_loading"]["ready"])
        self.assertEqual(state["clock"]["pause_reason"], "resources")
        saved = self.app.storage.active_duels()[0]["meta"]["resource_loading"]
        self.assertEqual(saved["ready"], [self.user_a["id"]])

    def test_pending_restore_requires_fresh_acks_and_completed_barriers_stay_released(self):
        duel = self.create()
        self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        saved = copy.deepcopy(self.app.storage.active_duels()[0]["meta"])
        self.app.restore_resource_loading(saved)
        self.assertEqual(saved["resource_loading"]["ready"], [])
        self.assertTrue(self.app.resources_pending(saved))
        self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        saved = copy.deepcopy(self.app.storage.active_duels()[0]["meta"])
        self.app.restore_resource_loading(saved)
        self.assertFalse(self.app.resources_pending(saved))
        self.assertEqual(set(saved["resource_loading"]["ready"]), {self.user_a["id"], self.user_b["id"]})

    def test_actual_room_restart_preserves_a_paused_clock_and_resets_only_pending_acks(self):
        self.app.engine = DurableLobbyEngine()
        duel = self.create()
        self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=DurableLobbyEngine())
        state = self.app.state(duel, self.user_a["id"])
        self.assertTrue(state["resource_loading"]["pending"])
        self.assertFalse(state["resource_loading"]["ready"])
        self.assertEqual(state["clock"]["pause_reason"], "resources")
        self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        self.app.resources_ready(duel, self.user_b["id"], {"ready": True})
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=DurableLobbyEngine())
        self.assertFalse(self.app.state(duel, self.user_a["id"])["resource_loading"]["pending"])

    def test_legacy_and_mixed_client_rooms_do_not_wait_for_an_unaware_browser(self):
        duel = self.create(loading=[self.user_a["id"]])
        before = self.app.state(duel, self.user_b["id"])
        self.assertTrue(before["resource_loading"]["ready"])
        after = self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
        self.assertFalse(after["resource_loading"]["pending"])
        self.app.durable_command(duel, self.user_b["id"], "surrender")
        legacy = self.create(loading=False)
        state = self.app.state(legacy, self.user_b["id"])
        self.assertNotIn("resource_loading", state)
        self.assertNotIn("resource_loading", self.app.resources_ready(legacy, self.user_a["id"], {"ready": True}))

    def test_resources_include_owned_deck_snapshots_and_visible_cards_without_opponent_deck(self):
        duel = self.create()
        original = self.app.engine.snapshot
        def snapshot(did, uid):
            state = original(did, uid)
            for player in state["players"]:
                player["zones"] = {"hand": [{"code": 5 if player["id"] == uid else 0}], "field": [{"code": 31}]}
            return state
        with patch.object(self.app.engine, "snapshot", side_effect=snapshot):
            first = self.app.duel_resources(duel, self.user_a["id"])
            second = self.app.duel_resources(duel, self.user_b["id"])
        self.assertEqual(first["preload_codes"], [1, 2, 3, 4, 5, 31])
        self.assertEqual(second["preload_codes"], [5, 21, 22, 23, 24, 31])
        self.players[0]["deck"]["main"] = [60]
        self.assertNotIn(60, self.app.duel_resources(duel, self.user_a["id"])["preload_codes"])

    def test_spectators_only_load_public_cards_and_cannot_release_a_player_barrier(self):
        watcher = Client(self.base)
        user = self.register(watcher, "resource-watcher")
        duel = self.create(mode="custom", custom={"id": "resource-room", "allow_spectators": True, "spectators": [user["id"]]})
        public = copy.deepcopy(self.app.engine.states[duel])
        public["players"][0]["zones"] = {"hand": [{"code": 0}], "field": [{"code": 31}]}
        with patch.object(self.app.engine, "spectator_snapshot", create=True, return_value=public):
            self.assertEqual(self.app.duel_resources(duel, user["id"])["preload_codes"], [31])
            with self.assertRaises(ApiError) as error: self.app.resources_ready(duel, user["id"], {"ready": True})
            self.assertEqual(error.exception.status, 403)
            self.app.duel_meta[duel]["allow_spectators"] = False
            with self.assertRaises(ApiError) as error: self.app.duel_resources(duel, user["id"])
            self.assertEqual(error.exception.status, 404)
        with self.assertRaises(ApiError) as error: self.app.resources_ready(duel, "outsider", {"ready": True})
        self.assertEqual(error.exception.status, 404)

    def test_loading_players_can_surrender_without_having_to_download_resources(self):
        duel = self.create()
        self.app.durable_command(duel, self.user_a["id"], "surrender")
        state = self.app.state(duel, self.user_a["id"])
        self.assertEqual(state["status"], "finished")
        self.assertFalse(state["resource_loading"]["pending"])
        self.assertEqual(state["resource_loading"]["waiting_for"], [])

    def test_ai_is_not_started_before_its_controlling_browser_finishes_preloading(self):
        players = [{"id": self.user_a["id"], "name": "Alice", "deck": {"main": [1], "extra": [], "side": []}},
                   {"id": "ai-resource", "name": "AI", "ai": True, "controller": self.user_a["id"],
                    "deck": {"main": [21], "extra": [23], "side": []}}]
        self.app.config["ai_autoplay"] = True
        self.app.config["ai"]["base_url"] = "https://model.invalid/v1"
        requested = threading.Event()
        responded = threading.Event()
        def respond(did, *args):
            self.app.engine.states[did].update(status="finished", prompt=None)
            responded.set()
        with patch("services.game.rooms.model_decision", side_effect=lambda *args, **kw: (requested.set(), (['summon'], 'ready'))[1]), \
             patch.object(self.app.engine, "respond", side_effect=respond):
            duel = self.app.create_duel(players, "ai", loading_resources=True)
            before = self.app.state(duel, self.user_a["id"])
            self.assertFalse(before["ai_status"]["running"])
            self.assertFalse(requested.is_set())
            self.assertEqual(self.app.duel_resources(duel, self.user_a["id"])["preload_codes"], [1, 21, 23])
            self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
            self.assertTrue(requested.wait(3))
            self.assertTrue(responded.wait(3))

    def test_cpu_is_automatically_ready_but_cannot_decide_before_the_human_is_ready(self):
        players = [{"id": self.user_a["id"], "name": "Alice", "deck": {"main": [1], "extra": [], "side": []}},
                   {"id": "cpu-resource", "name": "CPU", "ai": True, "cpu": True, "controller": self.user_a["id"],
                    "deck": {"main": [21], "extra": [23], "side": []}}]
        responded = threading.Event()
        def respond(did, *args):
            self.app.engine.states[did].update(status="finished", prompt=None)
            responded.set()
        with patch("services.game.cpu.cpu_decision", return_value=(["summon"], "cpu ready")) as decision, \
             patch.object(self.app.engine, "cpu_context", create=True, side_effect=self.app.engine.snapshot), \
             patch.object(self.app.engine, "respond", side_effect=respond):
            duel = self.app.create_duel(players, "cpu", loading_resources=True)
            state = self.app.state(duel, self.user_a["id"])
            self.assertEqual(state["resource_loading"]["waiting_for"], [self.user_a["id"]])
            self.assertEqual(state["clock"]["pause_reason"], "resources")
            decision.assert_not_called()
            self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
            self.assertTrue(responded.wait(3))
            decision.assert_called_once()

    def test_custom_room_passes_the_readiness_requirement_for_both_enabled_clients(self):
        room = self.app.lobbies.create(self.user_a, {"name": "Resource room", "deck_id": "starter", "loading_resources": True})
        self.app.lobbies.join(room["id"], self.user_b, {"deck_id": "starter", "loading_resources": True})
        for user in (self.user_a, self.user_b):
            self.app.lobbies.ready(room["id"], user, {"ready": True})
        started = self.app.lobbies.start(room["id"], self.user_a, {})
        state = self.app.state(started["duel_id"], self.user_a["id"])
        self.assertEqual(state["resource_loading"]["waiting_for"], [self.user_a["id"], self.user_b["id"]])

    def test_loading_progress_wakes_the_other_players_subscription(self):
        duel = self.create()
        state = self.app.state(duel, self.user_b["id"])
        entered = threading.Event()
        condition = self.app.duel_meta[duel]["changed"]
        original = condition.wait
        def wait(timeout):
            entered.set()
            return original(timeout)
        with patch.object(condition, "wait", side_effect=wait), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.app.wait_state, duel, self.user_b["id"], state["revision"], 10)
            self.assertTrue(entered.wait(3))
            self.app.resources_ready(duel, self.user_a["id"], {"ready": True})
            result = pending.result(timeout=3)
        self.assertGreater(result["revision"], state["revision"])
        self.assertEqual(result["resource_loading"]["waiting_for"], [self.user_b["id"]])

    def test_http_match_waits_for_both_ready_and_resources_are_private_responses(self):
        self.assertEqual(self.a.request("/api/match", "POST", {"deck_id": "starter", "loading_resources": True})[1]["status"], "queued")
        status, matched, _ = self.b.request("/api/match", "POST", {"deck_id": "starter", "loading_resources": True})
        self.assertEqual(status, 200)
        duel = matched["duel_id"]
        url = "/api/duels/" + duel
        state = self.a.request(url)[1]
        self.assertTrue(state["resource_loading"]["pending"])
        self.assertEqual(self.b.request(url + "/respond", "POST", self.response_body(state))[0], 409)
        self.assertEqual(self.a.request(url + "/ai-context")[0], 409)
        status, resources, headers = self.a.request(url + "/resources")
        self.assertEqual(status, 200)
        self.assertEqual(resources["preload_codes"], list(range(1, 41)))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers.get("ETag"))
        first = self.a.request(url + "/resources-ready", "POST", {"ready": True})[1]
        self.assertTrue(first["resource_loading"]["pending"])
        status, second, headers = self.b.request(url + "/resources-ready", "POST", {"ready": True})
        self.assertEqual(status, 200)
        self.assertFalse(second["resource_loading"]["pending"])
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(self.b.request(url + "/resources-ready", "POST", {"ready": True})[0], 200)

    def test_a_logged_out_loader_cannot_ack_and_other_player_stays_waiting_until_relogin(self):
        duel = self.create()
        url = "/api/duels/" + duel
        self.assertEqual(self.a.request(url + "/resources")[0], 200)
        self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
        self.assertEqual(self.a.request(url + "/resources-ready", "POST", {"ready": True})[0], 401)
        self.assertEqual(Client(self.base).request(url + "/resources")[0], 401)
        ready = self.b.request(url + "/resources-ready", "POST", {"ready": True})[1]
        self.assertTrue(ready["resource_loading"]["pending"])
        self.assertEqual(ready["resource_loading"]["waiting_for"], [self.user_a["id"]])
        self.assertEqual(self.a.request("/api/auth/login", "POST", {"username": "alice", "password": "password123"})[0], 200)
        done = self.a.request(url + "/resources-ready", "POST", {"ready": True})[1]
        self.assertFalse(done["resource_loading"]["pending"])

    def test_http_practice_opts_in_and_invalid_flags_or_acks_are_rejected(self):
        for value in (1, "true", None):
            with self.subTest(value=value):
                self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "practice", "academy_id": "starter", "loading_resources": value})[0], 400)
                self.assertEqual(self.a.request("/api/match", "POST", {"deck_id": "starter", "loading_resources": value})[0], 400)
                self.assertEqual(self.a.request("/api/rooms", "POST", {"name": "Invalid", "deck_id": "starter", "loading_resources": value})[0], 400)
        status, created, _ = self.a.request("/api/academy/starter/practice", "POST", {"loading_resources": True})
        self.assertEqual(status, 201)
        self.assertTrue(created["state"]["resource_loading"]["pending"])
        url = "/api/duels/" + created["duel_id"]
        self.assertEqual(self.a.request(url + "/resources")[1]["preload_codes"], list(range(1, 41)))
        self.assertEqual(self.a.request(url + "/resources-ready", "POST", {"ready": 1})[0], 400)
        self.assertEqual(self.a.request(url + "/resources-ready", "POST", {"ready": True, "user_id": self.user_b["id"]})[0], 400)

    def test_http_ready_endpoint_rejects_spectators_and_revoked_views(self):
        watcher = Client(self.base)
        user = self.register(watcher, "http-resource-watcher")
        duel = self.create(mode="custom", custom={"id": "http-resource-room", "allow_spectators": True, "spectators": [user["id"]]})
        url = "/api/duels/" + duel
        with patch.object(self.app.engine, "spectator_snapshot", create=True,
                          return_value=copy.deepcopy(self.app.engine.states[duel])):
            self.assertEqual(watcher.request(url + "/resources")[1]["preload_codes"], [])
            self.assertEqual(watcher.request(url + "/resources-ready", "POST", {"ready": True})[0], 403)
            self.app.duel_meta[duel]["allow_spectators"] = False
            self.assertEqual(watcher.request(url + "/resources")[0], 404)
            self.assertEqual(watcher.request(url + "/resources-ready", "POST", {"ready": True})[0], 403)


class ResourceQueueTests(unittest.TestCase):
    def test_queue_carries_per_player_opt_in_and_rejoining_upgrades_it(self):
        create = Mock(return_value="resource-duel")
        queue = Matchmaker(create)
        alice, bob = {"id": "alice", "username": "Alice"}, {"id": "bob", "username": "Bob"}
        queue.join(alice, {})
        queue.join(alice, {}, loading_resources=True)
        queue.join(bob, {}, loading_resources=True)
        self.assertEqual(create.call_args.kwargs["loading_resources"], ["alice", "bob"])
        queue = Matchmaker(create)
        queue.join(alice, {})
        queue.join(bob, {}, loading_resources=True)
        self.assertEqual(create.call_args.kwargs["loading_resources"], ["bob"])

    def test_resource_pause_checkpoint_never_debits_loading_or_offline_time(self):
        timer = FakeTime()
        clock = DuelClock(["alice", "bob"], 3, now=timer.now, wall=timer.wall)
        clock.update(native_state(), ready=False, pause_reason="resources")
        saved = clock.checkpoint()
        timer.advance(1000)
        restored = DuelClock(["alice", "bob"], 3, checkpoint=saved, now=timer.now, wall=timer.wall)
        self.assertEqual(restored.snapshot()["pause_reason"], "resources")
        self.assertEqual(restored.snapshot()["remaining_ms"]["alice"], 3000)
        restored.update(native_state())
        timer.advance(1)
        self.assertEqual(restored.snapshot()["remaining_ms"]["alice"], 2000)


if __name__ == "__main__":
    unittest.main()
