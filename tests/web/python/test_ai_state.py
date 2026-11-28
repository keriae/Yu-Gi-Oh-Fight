"""Native AI view preserves the mac decision evidence and hidden information."""
import unittest
from types import SimpleNamespace

from services.game.ai_state import card_view, build_context, linked_zones, prompt_context
from services.game.ai_decision import prepare_decision
from services.game.catalog import Catalog
from services.game.protocol import Prompt
from .resources import resource_config
from . import test_dracotail_operations as dracotail
from .test_dracotail_operations import MULULU, ARTHALION, TAURUS


class AiCardViewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def test_queried_values_override_printed_values(self):
        card = card_view({"code": 89631139, "player": 1, "location": 4, "sequence": 2,
                          "position": 1, "type": 17, "atk": 2500, "def": 1200,
                          "level": 3, "race": 1, "attribute": 32, "status": 1}, self.catalog, 1)
        self.assertEqual((card["controller"], card["attack"], card["defense"], card["level"]), (0, 2500, 1200, 3))
        self.assertEqual((card["race"], card["attribute"], card["disabled"]), ("Warrior", "Dark", True))
        self.assertEqual(card["text"], self.catalog.card(89631139)["desc"])

    def test_opponent_hidden_codes_do_not_enter_model_even_if_cached(self):
        for location, position in ((1, 8), (2, 8), (4, 8), (8, 8), (32, 8), (64, 8)):
            with self.subTest(location=location):
                card = card_view({"code": 89631139, "player": 0, "location": location,
                                  "sequence": 0, "position": position}, self.catalog, 1)
                self.assertTrue(card["hidden"])
                self.assertNotIn("id", card)
                self.assertNotIn("text", card)
        own = card_view({"code": 89631139, "player": 1, "location": 2, "position": 8}, self.catalog, 1)
        self.assertEqual(own["id"], 89631139)

    def test_type_zero_temporary_card_uses_mac_catalog_fallback(self):
        code = 89631139
        base = self.catalog.card(code)
        card = card_view({"code": code, "player": 0, "location": 0, "sequence": -1,
                          "type": 0, "atk": 0, "def": 0, "level": 0, "race": 0,
                          "attribute": 0, "status": 1}, self.catalog)
        self.assertEqual((card["attack"], card["defense"], card["level"]),
                         (base["atk"], base["def"], base["level"]))
        self.assertEqual((card["location"], card["sequence"], card["disabled"]), ("0", -1, True))

    def test_yes_no_keeps_exact_question_and_raw_id(self):
        prompt = Prompt(13, bytes([1]) + (30).to_bytes(4, 'little'), self.catalog)
        context = prompt_context({"zones": [{}, {}]}, prompt,
                                 {"title": "客户端问题", "actions": [{"id": "0"}, {"id": "1"}]},
                                 self.catalog, 1)
        self.assertEqual(context["ai_kind"], "继续攻击")
        self.assertEqual(context["ai_details"]["question_id"], 30)
        self.assertNotEqual(context["ai_details"]["question"], "客户端问题")

    def test_placement_uses_hint_owner_and_never_interprets_card_id_as_effect(self):
        prompt = SimpleNamespace(kind=18, player=1, meta={"ai_hint": 89631139, "ai_hint_player": 0},
                                 actions=[{"player": 0, "location": 4, "sequence": 0}])
        context = prompt_context({"zones": [{}, {}]}, prompt,
                                 {"actions": [{"id": "0"}]}, self.catalog, 1)
        details = context["ai_details"]
        self.assertEqual((details["hint_id"], details["hint"], details["placing_player"]), (0, "effect", 1))
        self.assertEqual((details["placing_card"]["controller"], details["placing_card"]["location"],
                          details["placing_card"]["sequence"]), (1, "0", -1))

    def test_mandatory_sum_identity_comes_from_packet_even_when_query_differs(self):
        for packet_code, queried_code in ((0, 89631139), (89631139, 0)):
            with self.subTest(packet_code=packet_code):
                mandatory = {"code": packet_code, "player": 0, "location": 4, "sequence": 0,
                             "position": 1, "values": [4, 0]}
                data = {"zones": [{"monster": [{**mandatory, "code": queried_code}]}, {}]}
                prompt = SimpleNamespace(kind=23, player=0, actions=[], meta={"mandatory": [mandatory]})
                context = prompt_context(data, prompt, {"actions": []}, self.catalog, 0)
                card = context["ai_details"]["mandatory"][0]["card"]
                if packet_code:
                    self.assertEqual(card["id"], packet_code)
                else:
                    self.assertTrue(card["hidden"])
                    self.assertNotIn("id", card)

    def test_link_arrows_use_current_instance_and_canonical_shared_zone(self):
        code = next(c["code"] for c in self.catalog.cards.values() if c["type"] & 0x4000000)
        card = card_view({"code": code, "player": 0, "location": 4, "sequence": 1,
                          "position": 1, "type": 0x4000021, "level": 0, "link": 2,
                          "link_marker": 128}, self.catalog, 1)
        self.assertEqual((card["level"], card["link"], card["link_arrows"]), (0, 2, ["Top"]))
        self.assertEqual(card["linked_zones"], [{"controller": 0, "location": "MonsterZone", "sequence": 6,
                                                 "shared_with": {"controller": 1, "location": "MonsterZone", "sequence": 5}}])
        self.assertEqual(linked_zones(5, 1 | 2 | 4 | 64 | 128 | 256, 0),
                         [{"controller": side, "location": "MonsterZone", "sequence": seq}
                          for side, seq in ((0, 0), (0, 1), (0, 2), (1, 2), (1, 3), (1, 4))])

    def test_original_construction_is_counted_and_not_remaining_deck_order(self):
        prompt = Prompt(11, bytes([1, 0, 0, 0, 0, 0, 0, 0, 1, 0]), self.catalog)
        data = {"prompt": prompt, "turn": 4, "turn_player": 0, "phase_code": 4, "lp": [6000, 7000],
                "zones": [{"hand": [{"code": 89631139, "player": 0, "location": 2, "position": 8}]},
                          {"hand": [{"code": 89631139, "player": 1, "location": 2, "position": 8}]}],
                "initialization": {"players": [{"deck": {}}, {"deck": {"main": [89631139, 89631139], "extra": []}}]}}
        context = build_context(data, {"prompt": {"actions": [{"id": "0", "kind": "end"}]}}, self.catalog, {})
        state = context["mac_state"]
        self.assertEqual((state["you"], state["turn_player"], state["players"][0]["lp"]), (0, 1, 7000))
        self.assertNotIn("hand", state["players"][1])
        self.assertEqual(state["own_deck_main"][0]["copies"], 2)
        self.assertNotIn("sequence", state["own_deck_main"][0])


class NativeAiEvidenceTests(unittest.TestCase):
    setUpClass = classmethod(dracotail.DracotailOperations.setUpClass.__func__)
    setUp = dracotail.DracotailOperations.setUp
    tearDown = dracotail.DracotailOperations.tearDown
    scenario = dracotail.DracotailOperations.scenario

    def choose(self, room, state, **options):
        state = dracotail.DracotailOperations.choose(self, room, state, **options)
        return self.settle_automatic(room, state)

    def settle_automatic(self, room, state):
        for _ in range(30):
            prompt = self.engine.duels[room]["prompt"]
            if not prompt or not self.engine.duels[room]["players"][prompt.player].get("ai"):
                return state
            contract = prepare_decision(self.ai_view(room))
            automatic = contract.get("automatic")
            if automatic is None:
                return state
            state = self.engine.respond(room, "player", state["prompt"]["id"], automatic["action_ids"])
        self.fail("automatic AI choices did not reach a decision")

    def ai_view(self, room):
        data = self.engine.duels[room]
        data["mode"] = "ai"
        data["players"][0].update(ai=True, controller="player")
        return self.engine.ai_context(room, "player")

    def test_fusion_followups_keep_initiating_effect_and_iterative_materials(self):
        with self.scenario() as (room, state):
            before = self.ai_view(room)
            offered = next(a for a in before["prompt"]["actions"] if a.get("kind") == "activate" and a.get("card", {}).get("code") == MULULU)
            self.assertIsInstance(offered["effect_id"], int)
            self.assertEqual(offered["ai_card"]["text"], self.catalog.card(MULULU)["desc"])
            state = self.choose(room, state, code=MULULU, kind="activate")
            followup = self.ai_view(room)
            memory = followup["mac_state"]
            activation = next(entry for entry in reversed(memory["recent_decisions"])
                              if entry["native_kind"] == 11)
            self.assertEqual(activation["selected_choices"][0]["effect_id"], offered["effect_id"])
            automatic_pass = next(entry for entry in memory["recent_decisions"] if entry["native_kind"] == 16)
            self.assertEqual(automatic_pass["selected_choices"][0]["operation"], "pass")
            self.assertEqual(memory["chain_effects"][0]["effect_id"], offered["effect_id"])
            self.assertEqual(followup["prompt"]["ai_details"]["purpose"], "special_summon")
            state = self.choose(room, state, code=ARTHALION)
            state = self.choose(room, state, code=TAURUS)
            context = self.ai_view(room)
            self.assertEqual(context["prompt"]["ai_details"]["purpose"], "fusion_material")
            selected = [a for a in context["prompt"]["actions"] if a.get("selected")]
            self.assertEqual([a["ai_card"]["id"] for a in selected], [TAURUS])
            self.assertEqual(context["prompt"]["ai_details"]["listed_selected_count"], 1)
            self.assertNotIn("ai_details", self.engine.snapshot(room, "player")["prompt"])
            self.assertNotIn("mac_state", self.engine.snapshot(room, "player"))

    def test_cancelable_sole_card_remains_an_ai_decision_and_cancel_is_recorded(self):
        source = '''
local c=Duel.GetFieldCard(0,LOCATION_MZONE,0)
local e=Effect.CreateEffect(c)
e:SetDescription(123)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
    Duel.Hint(HINT_SELECTMSG,tp,HINTMSG_TOGRAVE)
    local g=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_HAND,0,nil,14558127)
    local sg=g:CancelableSelect(tp,1,1,nil)
    if sg then Duel.SendtoGrave(sg,REASON_EFFECT) end
end)
c:RegisterEffect(e)
'''
        with self.scenario(source) as (room, state):
            self.ai_view(room)
            native = self.engine.duels[room]["prompt"]
            selected = next(action for action in native.actions if action.get("_effect_id") == 123)
            state = self.engine.respond(room, "player", state["prompt"]["id"], [selected["id"]])
            state = self.settle_automatic(room, state)
            for _ in range(5):
                if state["prompt"]["kind"] != 16:
                    break
                state = self.choose(room, state, kind="pass")
            self.assertEqual(state["prompt"]["kind"], 15)
            self.assertTrue(state["prompt"]["cancelable"])
            context = self.ai_view(room)
            contract = prepare_decision(context)
            self.assertNotIn("automatic", contract)
            self.assertEqual(len(contract["input"]["prompt"]["choices"]), 1)
            self.assertEqual(contract["input"]["state"]["decision_context"]["resolving_effect"]["effect_id"], 123)
            self.engine.respond(room, "player", state["prompt"]["id"],
                                [next(a["id"] for a in state["prompt"]["actions"] if a.get("kind") == "cancel")])
            memory = self.engine.duels[room]["ai_memory"]["views"]["0"]["recent_decisions"]
            cancellation = next(entry for entry in reversed(memory) if entry["native_kind"] == 15)
            self.assertEqual(cancellation["answer"], {"selected": []})
            self.assertIn(14558127, [card["code"] for card in self.engine.duels[room]["zones"][0]["hand"]])
