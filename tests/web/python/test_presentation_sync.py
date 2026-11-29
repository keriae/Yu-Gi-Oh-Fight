"""Presentation leases use temporary accounts, a fake core and fake model.

The only HTTP server binds an ephemeral loopback port. No native card/player
database, provider credential, or existing application server is accessed.
"""
from __future__ import annotations

import copy
from http.cookiejar import CookieJar
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPCookieProcessor, Request

from services.game.application import Application
from services.game.config import DEFAULTS
from services.game.server import WebServer
from .helpers import FakeCatalog, FakeEngine


class PresentationClient:
    def __init__(self, base):
        self.base = base
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def request(self, path, method="GET", body=None):
        request = Request(self.base + path, method=method,
                          data=json.dumps(body).encode() if body is not None else None,
                          headers={"Content-Type": "application/json"})
        try:
            response = self.opener.open(request, timeout=60)
        except HTTPError as error:
            response = error
        with response:
            return response.status, json.load(response)


class PresentationEngine(FakeEngine):
    def __init__(self):
        super().__init__()
        self.responses = []
        self.response_changed = threading.Condition()
        self.finish_after = None

    def create_practice(self, user, puzzle_id):
        return self.create([{"id": user["id"], "name": user["name"], "deck": {}},
                            {"id": "practice-opponent", "name": "Practice", "deck": {}}], "practice")

    def respond(self, did, uid, prompt_id, ids):
        super().respond(did, uid, prompt_id, ids)
        state = self.states[did]
        # Every response has a distinct native prompt, so an old decision can
        # never appear valid for the following presentation revision.
        state["prompt"]["id"] = "next-" + str(state["revision"])
        with self.response_changed:
            self.responses.append({"duel_id": did, "uid": uid,
                                   "prompt_id": prompt_id, "action_ids": list(ids)})
            if self.finish_after is not None and len(self.responses) >= self.finish_after:
                state["status"] = "finished"
                state["prompt"] = None
            self.response_changed.notify_all()


class PresentationModel:
    def __init__(self):
        self.contexts = []
        self.changed = threading.Condition()

    def decide(self, config, context, profile, **kwargs):
        with self.changed:
            self.contexts.append(copy.deepcopy(context))
            self.changed.notify_all()
        return ["summon"], "Test model decision"


class PresentationCatalog(FakeCatalog):
    def starter_decks(self):
        return [{**deck, "practice_available": True} for deck in super().starter_decks()]


class PresentationSyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        config = {**copy.deepcopy(DEFAULTS), "data_dir": str(root / "data"),
                  "client_dir": str(root), "appearance_dir": str(root / "appearance"),
                  "ai_autoplay": False, "ai_tick_seconds": 0.01}
        # This address is never contacted: every model_decision is replaced.
        config["ai"] = {**config["ai"], "base_url": "https://model.invalid",
                        "sk": "TEST_ONLY_FAKE_PROVIDER_KEY"}
        self.engine = PresentationEngine()
        self.model = PresentationModel()
        self.model_patch = patch("services.game.rooms.model_decision", side_effect=self.model.decide)
        self.model_patch.start()
        config["database"] = {"driver": "sqlite"}
        self.app = Application(config, catalog=PresentationCatalog(), engine=self.engine)
        self.worker_finished = threading.Event()
        original_run = self.app.run_ai

        def run(*args):
            try:
                return original_run(*args)
            finally:
                self.worker_finished.set()

        self.worker_patch = patch.object(self.app, "run_ai", side_effect=run)
        self.worker_patch.start()
        self.server = WebServer(("127.0.0.1", 0), self.app)
        self.server_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.server_thread.start()
        self.base = "http://127.0.0.1:" + str(self.server.server_address[1])
        self.owner = PresentationClient(self.base)
        self.other = PresentationClient(self.base)
        self.owner_user = self.register(self.owner, "presentation-owner")
        self.other_user = self.register(self.other, "presentation-other")

    def tearDown(self):
        # Invalidate a waiting worker before unpatching its model or deleting
        # the temporary storage it may still be using.
        self.app.close()
        self.server.shutdown()
        self.server.server_close()
        self.server_thread.join(timeout=10)
        self.worker_patch.stop()
        self.model_patch.stop()
        self.temp.cleanup()

    def register(self, client, username):
        status, result = client.request("/api/auth/register", "POST",
                                        {"username": username, "password": "test-only-password-2026"})
        self.assertEqual(status, 200, result)
        return result["user"]

    def create_duel(self, sync=True, autoplay=False):
        self.app.config["ai_autoplay"] = autoplay
        body = {"mode": "ai", "deck_id": "starter"}
        if sync is not None:
            body["presentation_sync"] = sync
        status, result = self.owner.request("/api/duels", "POST", body)
        self.assertEqual(status, 201, result)
        return result["duel_id"], result["state"]

    def state(self, did):
        status, result = self.owner.request("/api/duels/" + did)
        self.assertEqual(status, 200, result)
        return result

    def presentation(self, did, client_id, completed_revision=-1, client=None, paused=None):
        body = {"client_id": client_id, "completed_revision": completed_revision}
        if paused is not None:
            body["paused"] = paused
        return (client or self.owner).request("/api/duels/" + did + "/presentation", "POST",
                                              body)

    def release(self, did, client_id, client=None):
        return (client or self.owner).request("/api/duels/" + did + "/presentation", "DELETE",
                                              {"client_id": client_id})

    def wait_prefetch(self, count):
        with self.model.changed:
            self.assertTrue(self.model.changed.wait_for(lambda: len(self.model.contexts) >= count, 15),
                            "model did not prefetch the next legal decision")

    def wait_responses(self, count):
        with self.engine.response_changed:
            self.assertTrue(self.engine.response_changed.wait_for(
                lambda: len(self.engine.responses) >= count, 15), "AI did not submit its released decision")
            self.assertEqual(len(self.engine.responses), count, "AI advanced past the acknowledged revision")

    def assert_responses_stay(self, count):
        with self.engine.response_changed:
            self.assertEqual(len(self.engine.responses), count)
            advanced = self.engine.response_changed.wait_for(lambda: len(self.engine.responses) != count, 0.25)
            self.assertFalse(advanced, "AI submitted while a presentation was incomplete")

    def expire_lease(self, did, client_id, client_user=None):
        uid = (client_user or self.owner_user)["id"]
        with self.app.duel_lock:
            meta = self.app.duel_meta[did]
            meta["presentation_leases"][(uid, client_id)]["expires"] = time.monotonic() - 1
            meta["changed"].notify_all()

    def test_http_optin_permissions_validation_and_monotone_ack(self):
        did, state = self.create_duel()
        self.assertTrue(state["presentation_sync"])
        route = "/api/duels/" + did + "/presentation"
        anonymous = PresentationClient(self.base)
        for method, body in (("POST", {"client_id": "tab", "completed_revision": -1}),
                             ("DELETE", {"client_id": "tab"})):
            self.assertEqual(anonymous.request(route, method, body)[0], 401)
            self.assertEqual(self.other.request(route, method, body)[0], 404)
        self.assertEqual(self.owner.request("/api/duels/missing/presentation", "POST",
                                            {"client_id": "tab", "completed_revision": -1})[0], 404)
        invalid = [{"client_id": value, "completed_revision": -1}
                   for value in ("", "x" * 81, "with space", "with.dot", "with/slash", None, 1)]
        invalid += [{"client_id": "tab", "completed_revision": value}
                    for value in (-2, True, 1.5, "1", None)]
        invalid += [{"completed_revision": -1},
                    {"client_id": "tab", "completed_revision": -1, "sk": "not-allowed"}]
        invalid += [{"client_id": "tab", "completed_revision": -1, "paused": value}
                    for value in (0, 1, "true", None, [], {})]
        for body in invalid:
            with self.subTest(body=body):
                self.assertEqual(self.owner.request(route, "POST", body)[0], 400)
        for body in ({}, {"client_id": "bad id"}, {"client_id": "tab", "completed_revision": 0}):
            with self.subTest(delete=body):
                self.assertEqual(self.owner.request(route, "DELETE", body)[0], 400)
        status, default_ack = self.owner.request(route, "POST", {"client_id": "default-tab"})
        self.assertEqual(status, 200, default_ack)
        self.assertEqual(default_ack["completed_revision"], -1)
        self.assertEqual(self.release(did, "default-tab")[0], 200)
        status, lease = self.presentation(did, "tab_A-1", -1)
        self.assertEqual(status, 200, lease)
        self.assertEqual(lease["completed_revision"], -1)
        self.assertEqual(lease["lease_seconds"], 30)
        self.assertTrue(lease["presentation_sync"])
        status, lease = self.presentation(did, "tab_A-1", 10 ** 12)
        self.assertEqual(status, 200, lease)
        self.assertEqual(lease["completed_revision"], lease["revision"])
        acknowledged = lease["completed_revision"]
        status, lease = self.presentation(did, "tab_A-1", -1)
        self.assertEqual(status, 200, lease)
        self.assertEqual(lease["completed_revision"], acknowledged)
        for _ in range(2):
            status, released = self.release(did, "tab_A-1")
            self.assertEqual(status, 200, released)
            self.assertTrue(released["released"])

    def test_creation_type_validation_and_explicit_registration_optin(self):
        for value in (0, 1, "true", None, []):
            with self.subTest(value=value):
                status, result = self.owner.request("/api/duels", "POST",
                                                    {"mode": "ai", "deck_id": "starter", "presentation_sync": value})
                self.assertEqual(status, 400, result)
        did, state = self.create_duel(sync=None)
        self.assertFalse(state["presentation_sync"])
        before = time.monotonic()
        status, lease = self.presentation(did, "registered-later", -1)
        after = time.monotonic()
        self.assertEqual(status, 200, lease)
        self.assertTrue(self.state(did)["presentation_sync"])
        key = (self.owner_user["id"], "registered-later")
        with self.app.duel_lock:
            expires = self.app.duel_meta[did]["presentation_leases"][key]["expires"]
        self.assertLessEqual(before + 30, expires)
        self.assertLessEqual(expires, after + 30)
        self.expire_lease(did, "registered-later")
        status, renewed = self.presentation(did, "registered-later", -1)
        self.assertEqual(status, 200, renewed)
        with self.app.duel_lock:
            self.assertGreater(self.app.duel_meta[did]["presentation_leases"][key]["expires"], after)

    def test_leases_are_owned_per_user_capped_and_released_independently(self):
        self.assertEqual(self.owner.request("/api/match", "POST", {"deck_id": "starter", "presentation_sync": 1})[0], 400)
        self.assertEqual(self.owner.request("/api/match", "POST", {"deck_id": "starter", "presentation_sync": True})[1]["status"], "queued")
        # A legacy heartbeat cannot drop the older waiter's opt-in.
        self.assertEqual(self.owner.request("/api/match", "POST", {"deck_id": "starter"})[1]["status"], "queued")
        status, matched = self.other.request("/api/match", "POST", {"deck_id": "starter"})
        self.assertEqual(status, 200, matched)
        did = matched["duel_id"]
        self.assertTrue(self.state(did)["presentation_sync"])
        self.assertTrue(self.other.request("/api/duels/" + did)[1]["presentation_sync"])
        for client in (self.owner, self.other):
            status, result = self.presentation(did, "same-tab", -1, client)
            self.assertEqual(status, 200, result)
        self.assertEqual(self.release(did, "same-tab")[0], 200)
        with self.app.duel_lock:
            leases = self.app.duel_meta[did]["presentation_leases"]
            self.assertNotIn((self.owner_user["id"], "same-tab"), leases)
            self.assertIn((self.other_user["id"], "same-tab"), leases)
        for index in range(16):
            self.assertEqual(self.presentation(did, "owner-" + str(index))[0], 200)
            # Capacity is defined over active leases. Keep this synthetic set
            # active even when a heavily loaded host takes over 30 seconds to
            # issue sixteen HTTP requests; expiry itself is tested separately.
            with self.app.duel_lock:
                for (uid, _), lease in self.app.duel_meta[did]["presentation_leases"].items():
                    if uid == self.owner_user["id"]:
                        lease["expires"] = time.monotonic() + 3600
        self.assertEqual(self.presentation(did, "owner-overflow")[0], 409)
        self.assertEqual(self.presentation(did, "owner-0")[0], 200, "renewal must not consume another slot")
        self.assertEqual(self.presentation(did, "other-extra", client=self.other)[0], 200,
                         "another room member must have its own lease capacity")
        self.assertEqual(self.release(did, "owner-0")[0], 200)
        self.assertEqual(self.presentation(did, "owner-overflow")[0], 200)
        self.expire_lease(did, "owner-1")
        self.assertEqual(self.presentation(did, "after-expiry")[0], 200)

    def test_academy_and_practice_entry_points_preserve_sync_flag(self):
        for route, body in (("/api/academy/starter/practice", {}),
                            ("/api/duels", {"mode": "practice", "academy_id": "starter"})):
            with self.subTest(route=route):
                status, result = self.owner.request(route, "POST", {**body, "presentation_sync": 1})
                self.assertEqual(status, 400, result)
                status, result = self.owner.request(route, "POST", {**body, "presentation_sync": True})
                self.assertEqual(status, 201, result)
                did = result["duel_id"]
                self.assertTrue(result["state"]["presentation_sync"])
                self.assertTrue(self.state(did)["presentation_sync"])
                self.assertEqual(self.owner.request("/api/duels/" + did + "/surrender", "POST", {})[0], 200)

    def test_two_leases_gate_prefetched_model_and_each_new_revision(self):
        did, first = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        # Opted-in creation holds the very first decision even before a tab
        # registers. Model latency can overlap the client's opening animation.
        self.assert_responses_stay(0)
        for tab in ("tab-a", "tab-b"):
            self.assertEqual(self.presentation(did, tab)[0], 200)
        revision = self.state(did)["revision"]
        self.assertEqual(self.presentation(did, "tab-a", revision)[0], 200)
        self.assert_responses_stay(0)
        self.assertEqual(self.presentation(did, "tab-b", revision)[0], 200)
        self.wait_responses(1)
        self.wait_prefetch(2)
        second = self.state(did)
        self.assertGreater(second["revision"], revision)
        self.assert_responses_stay(1)
        # A delayed heartbeat acknowledging the previous scene must not allow
        # either the cached next decision or a second native response through.
        self.assertEqual(self.presentation(did, "tab-a", revision)[0], 200)
        self.assertEqual(self.presentation(did, "tab-b", revision)[0], 200)
        self.assert_responses_stay(1)
        self.assertEqual(self.presentation(did, "tab-b", second["revision"])[0], 200)
        self.assert_responses_stay(1)
        self.assertEqual(self.presentation(did, "tab-a", second["revision"])[0], 200)
        self.wait_responses(2)
        self.wait_prefetch(3)
        self.assert_responses_stay(2)
        self.assertNotEqual(self.engine.responses[0]["prompt_id"], self.engine.responses[1]["prompt_id"])
        self.assertEqual(self.model.contexts[0]["revision"], first["revision"])

    def test_expired_unacknowledged_lease_wakes_prefetched_response(self):
        self.engine.finish_after = 1
        did, _ = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        self.assertEqual(self.presentation(did, "expired-tab")[0], 200)
        self.assertEqual(self.presentation(did, "ready-tab")[0], 200)
        revision = self.state(did)["revision"]
        self.assertEqual(self.presentation(did, "ready-tab", revision)[0], 200)
        self.assert_responses_stay(0)
        self.expire_lease(did, "expired-tab")
        self.wait_responses(1)
        self.assertEqual(self.state(did)["status"], "finished")

    def test_presentation_pause_holds_prefetched_ai_even_with_completed_ack(self):
        self.engine.finish_after = 1
        did, _ = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        revision = self.state(did)["revision"]
        status, lease = self.presentation(did, "paused-tab", revision, paused=True)
        self.assertEqual(status, 200, lease)
        self.assertTrue(lease["paused"])
        self.assertEqual(lease["completed_revision"], revision)
        self.assertEqual(self.presentation(did, "ready-tab", revision, paused=False)[0], 200)
        self.assert_responses_stay(0)
        # Heartbeat ACKs remain monotone while this tab's explicit Stop still
        # gates the next decision, even if every other tab is already ready.
        status, heartbeat = self.presentation(did, "paused-tab", -1, paused=True)
        self.assertEqual(status, 200, heartbeat)
        self.assertTrue(heartbeat["paused"])
        self.assertEqual(heartbeat["completed_revision"], revision)
        self.assert_responses_stay(0)
        status, resumed = self.presentation(did, "paused-tab", revision, paused=False)
        self.assertEqual(status, 200, resumed)
        self.assertFalse(resumed["paused"])
        self.wait_responses(1)

    def test_paused_completed_lease_expiry_cannot_freeze_ai_permanently(self):
        self.engine.finish_after = 1
        did, _ = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        revision = self.state(did)["revision"]
        self.assertEqual(self.presentation(did, "disconnected-paused", revision, paused=True)[0], 200)
        self.assert_responses_stay(0)
        self.expire_lease(did, "disconnected-paused")
        self.wait_responses(1)
        self.assertEqual(self.state(did)["status"], "finished")

    def test_browser_ai_pause_lease_does_not_change_human_rule_permissions(self):
        status, created = self.owner.request("/api/duels", "POST",
                                             {"mode": "ai", "deck_id": "starter", "ai_local": True,
                                              "presentation_sync": True})
        self.assertEqual(status, 201, created)
        did, state = created["duel_id"], created["state"]
        self.assertEqual(self.presentation(did, "browser-model", state["revision"], paused=True)[0], 200)
        route = "/api/duels/" + did + "/respond"
        response = {"prompt_id": state["prompt"]["id"], "revision": state["revision"],
                    "action_ids": ["summon"]}
        self.assertEqual(self.owner.request(route, "POST", response)[0], 409)
        self.assertEqual(len(self.engine.responses), 0)
        with self.app.duel_lock:
            native = self.engine.states[did]
            native["revision"] += 1
            native["prompt"].update(player=self.owner_user["id"], controller=self.owner_user["id"])
        state = self.state(did)
        response.update(prompt_id=state["prompt"]["id"], revision=state["revision"])
        self.assertEqual(self.owner.request(route, "POST", response)[0], 200)
        self.assertEqual(len(self.engine.responses), 1)
        self.assertEqual(len(self.model.contexts), 0)

    def test_initial_hold_expires_without_any_registered_client(self):
        self.engine.finish_after = 1
        did, _ = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        self.assert_responses_stay(0)
        with self.app.duel_lock:
            meta = self.app.duel_meta[did]
            self.assertEqual(meta["presentation_leases"], {})
            meta["presentation_initial_until"] = time.monotonic() - 1
            meta["changed"].notify_all()
        self.wait_responses(1)
        self.assertEqual(self.state(did)["status"], "finished")

    def test_browser_ai_respond_requires_ack_but_human_respond_does_not(self):
        status, created = self.owner.request("/api/duels", "POST",
                                             {"mode": "ai", "deck_id": "starter", "ai_local": True, "presentation_sync": True})
        self.assertEqual(status, 201, created)
        did, state = created["duel_id"], created["state"]
        route = "/api/duels/" + did + "/respond"
        response = {"prompt_id": state["prompt"]["id"], "revision": state["revision"],
                    "action_ids": ["summon"]}
        self.assertEqual(self.owner.request(route, "POST", response)[0], 409)
        self.assert_responses_stay(0)
        self.assertEqual(self.presentation(did, "browser-model", state["revision"])[0], 200)
        status, state = self.owner.request(route, "POST", response)
        self.assertEqual(status, 200, state)
        self.assertEqual(len(self.engine.responses), 1)
        # The fake core enters the human player's next turn while the browser
        # still holds the previous scene ACK. Human choices must stay usable.
        with self.app.duel_lock:
            native = self.engine.states[did]
            native["revision"] += 1
            native["prompt"].update(player=self.owner_user["id"], controller=self.owner_user["id"])
        state = self.state(did)
        response.update(prompt_id=state["prompt"]["id"], revision=state["revision"])
        status, result = self.owner.request(route, "POST", response)
        self.assertEqual(status, 200, result)
        self.assertEqual(len(self.engine.responses), 2)
        self.assertEqual(len(self.model.contexts), 0)

    def test_release_wakes_only_after_every_remaining_lease_is_ready(self):
        self.engine.finish_after = 1
        did, _ = self.create_duel(autoplay=True)
        self.wait_prefetch(1)
        for tab in ("tab-a", "tab-b"):
            self.assertEqual(self.presentation(did, tab)[0], 200)
        self.assertEqual(self.release(did, "tab-a")[0], 200)
        self.assert_responses_stay(0)
        self.assertEqual(self.release(did, "tab-b")[0], 200)
        self.wait_responses(1)
        self.assertEqual(self.state(did)["status"], "finished")

    def test_pause_cancels_presentation_wait_and_discards_prefetched_response(self):
        did, _ = self.create_duel(autoplay=True)
        self.assertEqual(self.presentation(did, "waiting-tab")[0], 200)
        self.wait_prefetch(1)
        self.assert_responses_stay(0)
        status, paused = self.owner.request("/api/duels/" + did + "/ai-control", "POST", {"paused": True})
        self.assertEqual(status, 200, paused)
        self.assertTrue(paused["ai_status"]["paused"])
        self.assertTrue(self.worker_finished.wait(15), "pause did not cancel the presentation waiter")
        self.assertEqual(self.release(did, "waiting-tab")[0], 200)
        self.assert_responses_stay(0)

    def test_logout_cancels_wait_and_removes_only_that_users_leases(self):
        did, _ = self.create_duel(autoplay=True)
        self.assertEqual(self.presentation(did, "logout-tab")[0], 200)
        self.wait_prefetch(1)
        self.assert_responses_stay(0)
        status, result = self.owner.request("/api/auth/logout", "POST", {})
        self.assertEqual(status, 200, result)
        self.assertTrue(self.worker_finished.wait(15), "logout did not cancel the presentation waiter")
        self.assertEqual(self.owner.request("/api/duels/" + did)[0], 401)
        with self.app.duel_lock:
            meta = self.app.duel_meta[did]
            self.assertTrue(meta["ai_paused"])
            self.assertFalse(any(uid == self.owner_user["id"] for uid, _ in meta["presentation_leases"]))
        self.assert_responses_stay(0)

    def test_legacy_autoplay_without_optin_advances_without_ack(self):
        self.engine.finish_after = 3
        did, created = self.create_duel(sync=None, autoplay=True)
        self.assertFalse(created["presentation_sync"])
        self.wait_responses(3)
        self.assertEqual(self.state(did)["status"], "finished")
        self.assertFalse(self.state(did)["presentation_sync"])
        with self.model.changed:
            self.assertEqual(len(self.model.contexts), 3)


class PresentationBatchTests(unittest.TestCase):
    def test_opted_in_snapshot_keeps_complete_step_and_original_public_events(self):
        import struct
        from services.game.duel import DuelEngine
        from services.game.presentation import public_presentation

        class Cards:
            def card(self, code):
                return {"code": code, "name": "Public card " + str(code), "image": "/card-art/" + str(code),
                        "type": 1, "atk": 1000, "def": 1000}

        engine = DuelEngine.__new__(DuelEngine)
        engine.catalog = Cards()
        did = "synthetic-public-step"
        duel = {"id": did, "mode": "ai", "revision": 7, "status": "playing", "winner": None,
                "turn": 1, "phase": "Main1", "phase_code": 4, "turn_player": 0,
                "log": [], "event_log": [], "initial_lp": [8000, 8000], "lp": [8000, 8000],
                "players": [{"id": "owner", "name": "Owner"}, {"id": "other", "name": "Other"}],
                "zones": [{"hand": [{"code": 1, "position": 0, "sequence": 0}], "deck": []},
                          {"hand": [{"code": 2, "position": 0, "sequence": 0, "type": 1, "atk": 2000,
                                     "materials": [{"code": 2}], "counters": {1: 3}}], "deck": []}],
                "chains": [], "attached_effects": {}, "summon_counts": [0, 0],
                "special_summon_counts": [0, 0], "prompt": None, "event_seq": 0,
                "events": [], "step_events": []}
        engine.duels = {did: duel}
        # Both native move payloads use the real public-presentation adapter.
        # The second move has two private endpoints and must retain no code.
        visible = public_presentation(50, struct.pack("<I", 1) + bytes((0, 2, 0, 1, 0, 4, 0, 1))
                                      + struct.pack("<I", 0), [], catalog=engine.catalog)[0]
        hidden = public_presentation(50, struct.pack("<I", 2) + bytes((1, 2, 0, 1, 1, 1, 0, 8))
                                     + struct.pack("<I", 0), [], catalog=engine.catalog)[0]
        expected = []
        for index in range(160):
            event = copy.deepcopy(visible if index % 2 == 0 else hidden)
            event_type = event.pop("type")
            engine._scene_event(duel, event_type, **event)
            expected.append({"id": index + 1, "type": event_type, **event})
        legacy = engine.snapshot(did, "owner")
        self.assertIsNone(legacy['end_reason'])
        self.assertEqual(len(legacy["events"]), 64)
        self.assertEqual(legacy["events"], expected[-64:])
        engine.set_presentation_sync(did, True)
        synchronized = engine.snapshot(did, "owner")
        self.assertEqual(len(synchronized["events"]), 160)
        self.assertEqual(synchronized["events"], expected)
        self.assertEqual(synchronized["events"][-64:], legacy["events"])
        for snapshot in (legacy, synchronized):
            hand = snapshot["players"][1]["zones"]["hand"][0]
            self.assertEqual(hand["code"], 0)
            for field in ("type", "atk", "materials", "counters"):
                self.assertNotIn(field, hand)
        self.assertNotIn("card", synchronized["events"][1])
        self.assertEqual(synchronized["events"][0]["card"], visible["card"])
        synchronized["events"][0]["card"]["name"] = "Caller mutation"
        self.assertEqual(engine.snapshot(did, "owner")["events"], expected)
        engine.set_presentation_sync(did, False)
        self.assertEqual(engine.snapshot(did, "owner")["events"], legacy["events"])


if __name__ == "__main__":
    unittest.main()
