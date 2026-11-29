"""HTTP checks that AI vs AI manual takeover is limited to the viewer's seat."""
import unittest
from unittest.mock import patch

from . import test_server as server_fixture


class AiTakeoverTests(unittest.TestCase):
    setUp = server_fixture.ServerTests.setUp
    tearDown = server_fixture.ServerTests.tearDown
    register = server_fixture.ServerTests.register

    def create(self, browser=True):
        body = {"mode": "ai-vs-ai", "deck_id": "starter", "profile_id": "default",
                "profile_a_id": "default", "ai_local": browser, "ai_local_a": browser}
        status, created, _ = self.a.request("/api/duels", "POST", body)
        self.assertEqual(status, 201, created)
        return created["duel_id"], created["state"]

    def test_opponent_rejects_manual_takeover_but_browser_ai_can_advance(self):
        room, state = self.create()
        own, opponent = [player["id"] for player in state["players"]]
        self.assertEqual(state["prompt"]["player"], opponent)
        path = f"/api/duels/{room}"
        self.assertEqual(self.a.request(path + "/ai-control", "POST", {"paused": True})[0], 403)
        response = {"prompt_id": state["prompt"]["id"], "action_ids": ["summon"]}
        self.assertEqual(self.a.request(path + "/respond", "POST", response)[0], 403)
        self.assertEqual(self.a.request(path + "/respond", "POST", {**response, "browser_ai": True})[0], 200)
        self.assertEqual(self.a.request(path + "/respond", "POST", {**response, "browser_ai": "true"})[0], 400)

    def test_our_manual_pause_does_not_pause_opponent_and_is_restored_on_our_next_prompt(self):
        room, state = self.create()
        own, opponent = [player["id"] for player in state["players"]]
        native = self.app.engine.states[room]
        native["prompt"].update(player=own)
        path = f"/api/duels/{room}"
        status, paused, _ = self.a.request(path + "/ai-control", "POST", {"paused": True})
        self.assertEqual(status, 200, paused)
        self.assertTrue(paused["ai_status"]["paused"])
        self.assertEqual(self.app.duel_meta[room]["ai_paused_player"], own)
        native["revision"] += 1
        native["prompt"].update(player=opponent)
        opposing = self.a.request(path)[1]
        self.assertFalse(opposing["ai_status"]["paused"])
        self.assertEqual(self.a.request(path + "/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"]})[0], 403)
        self.assertEqual(self.a.request(path + "/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"], "browser_ai": True})[0], 200)
        native["prompt"].update(player=own)
        our_turn = self.a.request(path)[1]
        self.assertTrue(our_turn["ai_status"]["paused"])
        self.assertEqual(self.a.request(path + "/respond", "POST", {"prompt_id": "next", "action_ids": ["summon"]})[0], 200)
        self.assertEqual(self.a.request(path + "/ai-control", "POST", {"paused": False})[0], 200)
        self.assertNotIn("ai_paused_player", self.app.duel_meta[room])

    def test_server_opponent_worker_can_start_while_our_seat_is_manually_paused(self):
        room, state = self.create(browser=False)
        own = state["players"][0]["id"]
        meta = self.app.duel_meta[room]
        meta.update(ai_paused=True, ai_paused_player=own, autoplay=True)
        with patch.object(self.app, "run_ai") as worker:
            current = self.app.state(room, self.user_a["id"])
            self.assertFalse(current["ai_status"]["paused"])
            # schedule_ai dispatches to a daemon, but records ownership first.
            self.assertIsNotNone(meta.get("ai_worker"))
            with self.assertRaises(Exception) as rejected:
                self.app.respond(room, self.user_a["id"], {"prompt_id": "first", "action_ids": ["summon"], "browser_ai": True})
            self.assertIn("浏览器 AI", str(rejected.exception))

    def test_ai_a_in_second_core_seat_keeps_view_privacy_and_manual_takeover(self):
        room, state = self.create()
        own, opponent = [player["id"] for player in state["players"]]
        native = self.app.engine.states[room]
        native["players"].reverse()
        native["primary_player"] = own
        native["prompt"].update(player=opponent)
        original = self.app.engine.snapshot

        def perspective(identifier, uid):
            view = original(identifier, uid)
            side = next((index for index, player in enumerate(view["players"]) if player["id"] == uid), 0)
            view["board"] = {"viewer_side": side}
            for player in view["players"]:
                player["zones"] = {"hand": [{"code": 10 if player["id"] == uid else 0}]}
            return view

        path = f"/api/duels/{room}"
        with patch.object(self.app.engine, "snapshot", side_effect=perspective):
            status, viewed, _ = self.a.request(path)
            self.assertEqual(status, 200, viewed)
            self.assertEqual(viewed["board"]["viewer_side"], 1)
            self.assertEqual([player["zones"]["hand"][0]["code"] for player in viewed["players"]], [0, 10])
            self.assertEqual(viewed["prompt"]["actions"], [])
            self.assertEqual(self.a.request(path + "/ai-control", "POST", {"paused": True})[0], 403)
            self.assertEqual(self.a.request(path + "/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"]})[0], 403)
            native["prompt"].update(player=own)
            status, viewed, _ = self.a.request(path + "/ai-control", "POST", {"paused": True})
            self.assertEqual(status, 200, viewed)
            self.assertEqual(self.app.duel_meta[room]["ai_paused_player"], own)
            self.assertTrue(viewed["prompt"]["actions"])
            self.assertEqual(self.a.request(path + "/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"]})[0], 200)

    def test_reordered_core_seats_keep_submitted_and_replay_decks_with_their_players(self):
        decks = []
        for name, code in (("Deck A", 1), ("Deck B", 2)):
            status, deck, _ = self.a.request("/api/decks", "POST", {
                "name": name, "main": list(range(code, code + 40)), "extra": [], "side": [],
            })
            self.assertEqual(status, 201, deck)
            decks.append(deck)
        original = self.app.engine.create

        def reordered(players, mode, settings=None):
            identifier = original(players, mode, settings)
            self.app.engine.states[identifier]["players"].reverse()
            self.app.engine.states[identifier]["primary_player"] = players[0]["id"]
            return identifier

        with patch.object(self.app.engine, "create", side_effect=reordered):
            status, created, _ = self.a.request("/api/duels", "POST", {
                "mode": "ai-vs-ai", "deck_a_id": decks[0]["id"], "deck_b_id": decks[1]["id"],
                "deck_id": decks[0]["id"], "ai_local": True, "ai_local_a": True,
            })
        self.assertEqual(status, 201, created)
        room = created["duel_id"]
        opponent, own = [player["id"] for player in created["state"]["players"]]
        path = f"/api/duels/{room}/deck"
        self.assertEqual(self.a.request(path)[1]["player"], own)
        self.assertEqual(self.a.request(path)[1]["main"], list(range(1, 41)))
        self.assertEqual(self.a.request(path + f"?player={opponent}")[1]["main"], list(range(2, 42)))
        aligned = self.app.duel_meta[room]["owner_decks"][self.user_a["id"]]
        self.assertEqual([deck["name"] for deck in aligned], ["Deck B", "Deck A"])
