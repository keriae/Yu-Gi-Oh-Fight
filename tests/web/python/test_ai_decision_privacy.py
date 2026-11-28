"""HTTP board views exclude the other seat's AI input and diagnostics."""
import json
import unittest
from unittest.mock import patch

from services.game.validation import ApiError
from . import test_server as server_fixture


class AiDecisionPrivacyTests(unittest.TestCase):
    setUp = server_fixture.ServerTests.setUp
    tearDown = server_fixture.ServerTests.tearDown
    register = server_fixture.ServerTests.register

    def create(self, mode="ai-vs-ai", browser=True):
        status, result, _ = self.a.request("/api/duels", "POST", {
            "mode": mode, "deck_id": "starter", "ai_local": browser,
            **({"ai_local_a": browser} if mode == "ai-vs-ai" else {}),
        })
        self.assertEqual(status, 201, result)
        room = result["duel_id"]
        native = self.app.engine.states[room]
        native["prompt"].update(kind=11, title="PRIVATE_AI_SELECTION", caption="PRIVATE_AI_CAPTION",
            default_actions=["summon"], mandatory=[{"code": 987654321}], target=8, exact=True,
            actions=[{"id": "summon", "kind": "summon", "label": "PRIVATE_AI_CARD",
                      "card": {"code": 987654321, "player": 1, "location": 2, "sequence": 0}}])
        return room, native

    def get(self, room, suffix=""):
        status, result, _ = self.a.request(f"/api/duels/{room}" + suffix)
        self.assertEqual(status, 200, result)
        return result

    def assert_public_opponent(self, state):
        self.assertEqual(state["prompt"]["actions"], [])
        self.assertEqual(state["prompt"]["title"], "等待对手操作")
        for key in ("caption", "default_actions", "mandatory", "target", "exact", "ai_details"):
            self.assertNotIn(key, state["prompt"])
        for key in ("ai_note", "ai_note_player", "ai_note_prompt_id", "mac_state", "ai_decision"):
            self.assertNotIn(key, state)
        encoded = json.dumps(state)
        for private in ("PRIVATE_AI_SELECTION", "PRIVATE_AI_CAPTION", "PRIVATE_AI_CARD", "PRIVATE_AI_REASON"):
            self.assertNotIn(private, encoded)

    def test_shared_controller_keeps_opponent_candidates_in_model_context_only(self):
        room, native = self.create()
        opponent = native["players"][1]["id"]
        public = self.get(room)
        self.assertEqual(public["prompt"]["player"], opponent)
        self.assertEqual(public["prompt"]["controller"], self.user_a["id"])
        self.assert_public_opponent(public)
        self.assert_public_opponent(self.get(room, f'?since={public["revision"]}&wait=0'))
        # Browser execution still receives the exact same live native prompt.
        context = self.get(room, "/ai-context")
        self.assertEqual(context["prompt"]["id"], public["prompt"]["id"])
        self.assertEqual(context["prompt"]["actions"][0]["card"]["code"], 987654321)
        self.assertEqual(context["prompt"]["default_actions"], ["summon"])
        self.assertEqual(context["prompt"]["caption"], "PRIVATE_AI_CAPTION")
        self.assertIn("ai_decision", context)
        self.assertEqual(self.b.request(f"/api/duels/{room}/ai-context")[0], 404)
        status, state, _ = self.a.request(f"/api/duels/{room}/respond", "POST", {
            "prompt_id": public["prompt"]["id"], "revision": public["revision"],
            "action_ids": context["prompt"]["default_actions"], "browser_ai": True,
        })
        self.assertEqual(status, 200, state)
        self.assert_public_opponent(state)

    def test_notes_require_the_watched_seat_and_exact_live_prompt(self):
        room, native = self.create()
        own, opponent = [player["id"] for player in native["players"]]
        meta = self.app.duel_meta[room]
        meta.update(ai_note="PRIVATE_AI_REASON", ai_note_player=opponent, ai_note_prompt_id="first")
        self.assert_public_opponent(self.get(room))
        native["prompt"].update(player=own)
        # A shared controller is not ownership of the other seat's last note.
        self.assertNotIn("ai_note", self.get(room))
        meta.update(ai_note_player=own)
        own_state = self.get(room)
        self.assertEqual(own_state["ai_note"], "PRIVATE_AI_REASON")
        self.assertEqual((own_state["ai_note_player"], own_state["ai_note_prompt_id"]), (own, "first"))
        self.assertTrue(own_state["prompt"]["actions"])
        native["revision"] += 1
        native["prompt"]["id"] = "next"
        self.assertNotIn("ai_note", self.get(room))
        meta.pop("ai_note_player")
        meta.pop("ai_note_prompt_id")
        self.assertNotIn("ai_note", self.get(room))

    def test_human_side_never_receives_controlled_opponent_note_or_raw_error(self):
        room, native = self.create(mode="ai")
        opponent = native["players"][1]["id"]
        meta = self.app.duel_meta[room]
        meta.update(ai_note="PRIVATE_AI_REASON", ai_note_player=opponent, ai_note_prompt_id="first",
                    ai_paused=True, ai_error="PRIVATE_AI_RESPONSE_FAILURE", ai_error_player=opponent)
        public = self.get(room)
        self.assert_public_opponent(public)
        self.assertTrue(public["ai_status"]["paused"])
        self.assertEqual(public["ai_status"]["error"], "AI 操作失败，请重试。")
        self.assertNotIn("PRIVATE_AI_RESPONSE_FAILURE", json.dumps(public))

    def test_diagnostics_follow_viewer_side_instead_of_controller(self):
        room, native = self.create()
        own, opponent = [player["id"] for player in native["players"]]
        meta = self.app.duel_meta[room]
        meta.update(ai_paused=True, ai_error="PRIVATE_AI_RESPONSE_FAILURE", ai_error_player=opponent)
        self.assertEqual(self.get(room)["ai_status"]["error"], "AI 操作失败，请重试。")
        native["prompt"].update(player=own)
        self.assertEqual(self.get(room)["ai_status"]["error"], "AI 操作失败，请重试。")
        meta["ai_error_player"] = own
        self.assertEqual(self.get(room)["ai_status"]["error"], "PRIVATE_AI_RESPONSE_FAILURE")
        meta.pop("ai_error_player")
        self.assertEqual(self.get(room)["ai_status"]["error"], "AI 操作失败，请重试。")

    def test_separate_participants_receive_only_their_current_ai_input_and_note(self):
        room = self.app.create_duel([
            {"id": user["id"], "name": user["username"], "controller": user["id"],
             "ai": True, "ai_local": True, "deck": {"name": "test", "main": list(range(1, 41)), "extra": [], "side": []}}
            for user in (self.user_a, self.user_b)
        ], "match")
        native = self.app.engine.states[room]
        native["prompt"]["kind"] = 11
        own = self.user_b["id"]
        meta = self.app.duel_meta[room]
        meta.update(ai_note="PRIVATE_AI_REASON", ai_note_player=own, ai_note_prompt_id="first",
                    ai_error="PRIVATE_AI_RESPONSE_FAILURE", ai_error_player=own)
        self.assert_public_opponent(self.get(room))
        status, own_state, _ = self.b.request(f"/api/duels/{room}")
        self.assertEqual(status, 200, own_state)
        self.assertTrue(own_state["prompt"]["actions"])
        self.assertEqual(own_state["ai_note"], "PRIVATE_AI_REASON")
        self.assertEqual(own_state["ai_status"]["error"], "PRIVATE_AI_RESPONSE_FAILURE")
        self.assertEqual(self.a.request(f"/api/duels/{room}/ai-context")[0], 409)
        self.assertEqual(self.b.request(f"/api/duels/{room}/ai-context")[0], 200)

    def test_legacy_server_request_uses_private_candidates_without_returning_reason(self):
        room, native = self.create(browser=False)
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        # The already admitted route remains builtin unless changed explicitly.
        self.app.duel_meta[room]["ai_routes"][native["prompt"]["player"]] = "server"
        with patch("services.game.rooms.model_decision", return_value=(["summon"], "PRIVATE_AI_REASON")) as model:
            status, public, _ = self.a.request(f"/api/duels/{room}/ai", "POST", {"prompt_id": "first"})
        self.assertEqual(status, 200, public)
        self.assertEqual(model.call_args.args[1]["prompt"]["actions"][0]["card"]["code"], 987654321)
        self.assert_public_opponent(public)
        self.assert_public_opponent(self.get(room))
        self.a.request(f"/api/duels/{room}/surrender", "POST", {})
        status, replay, _ = self.a.request(f"/api/replays/{room}")
        self.assertEqual(status, 200, replay)
        self.assertNotIn("PRIVATE_AI_REASON", json.dumps(replay))
        self.assertTrue(all(not (frame.get("prompt") or {}).get("actions") for frame in replay["frames"]))

    def test_server_worker_failure_publishes_only_generic_opponent_diagnostic(self):
        room, native = self.create(browser=False)
        meta = self.app.duel_meta[room]
        meta.update(autoplay=True, ai_worker=1, ai_generation=1)
        meta["ai_routes"][native["prompt"]["player"]] = "server"
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        with patch("services.game.rooms.model_decision", side_effect=ApiError("PRIVATE_AI_RESPONSE_FAILURE")):
            self.app.run_ai(room, 1)
        self.assertEqual(meta["ai_error_player"], native["prompt"]["player"])
        public = self.get(room)
        self.assert_public_opponent(public)
        self.assertEqual(public["ai_status"]["error"], "AI 操作失败，请重试。")
        self.assertNotIn("PRIVATE_AI_RESPONSE_FAILURE", json.dumps(public))

    def test_legacy_model_error_is_generic_for_opponent_and_private_to_own_ai(self):
        room, native = self.create(browser=False)
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        meta = self.app.duel_meta[room]
        meta["ai_routes"] = {player["id"]: "server" for player in native["players"]}
        path = f"/api/duels/{room}/ai"
        with patch("services.game.rooms.model_decision", side_effect=ApiError("PRIVATE_AI_RESPONSE_FAILURE", 502)):
            status, result, _ = self.a.request(path, "POST", {"prompt_id": "first"})
            self.assertEqual(status, 502, result)
            self.assertEqual(result["error"], "AI 操作失败，请重试。")
            native["prompt"]["player"] = native["players"][0]["id"]
            status, result, _ = self.a.request(path, "POST", {"prompt_id": "first"})
            self.assertEqual(status, 502, result)
            self.assertEqual(result["error"], "PRIVATE_AI_RESPONSE_FAILURE")
