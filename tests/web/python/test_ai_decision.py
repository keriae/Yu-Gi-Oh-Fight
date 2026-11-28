"""Desktop prompt parity and native AI decisions, without model credentials."""
import copy
import json
from pathlib import Path
import re
import struct
import tempfile
import unittest
from unittest.mock import patch

from services.game.ai import model_decision, model_text, _prompt_budget, _estimate_prompt
from services.game.ai_decision import (
    INSTRUCTIONS, CURRENT_DECISION_GUIDES, prepare_decision, decode_decision, build_input,
)
from services.game.protocol import Prompt
from services.game.validation import ApiError
from tools.web.export_ai_duel_prompts import check_export, export_payload, OUTPUT


ROOT = Path(__file__).resolve().parents[3]
CONFIG = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model"}


def state(kind=11, actions=None, **details):
    return {"mac_state": {"you": 0, "turn": 3, "turn_player": 0, "phase": "Main1",
                          "own_deck_main": [{"id": 100, "name": "Test", "text": "Full card rules", "copies": 3}],
                          "players": [], "duel_history": {"events": [], "complete": True}},
            "prompt": {"id": "native-prompt", "kind": kind, "min": 1, "max": 1,
                       "cancelable": False, "actions": actions or [{"id": "native-a", "kind": "summon"},
                                                                     {"id": "native-b", "kind": "end"}], **details}}


def contract_cases():
    """Fixtures consumed by both the Python and browser decoder."""
    cases = [
        ("yesno", state(12, [{"id": "yes", "kind": "yes"}, {"id": "no", "kind": "no"}]), {"choice": 0}, ["no"]),
        ("choice", state(), {"choice": 1}, ["native-b"]),
        ("tribute", state(20, [{"id": "light", "release_value": 1}, {"id": "double", "release_value": 2}, {"id": "cancel", "kind": "cancel"}],
                          min=1, max=2, tribute_min=2, cancelable=True), {"selected": [1]}, ["double"]),
        ("tribute_cancel", state(20, [{"id": "double", "release_value": 2}, {"id": "cancel", "kind": "cancel"}],
                                 min=1, max=1, tribute_min=2, cancelable=True), {"selected": []}, ["cancel"]),
        ("sum", state(23, [{"id": "one", "values": [1, 3]}, {"id": "two", "values": [2, 0]}],
                      min=1, max=1, target=5, exact=True, mandatory=[{"code": 101, "values": [2, 0]}]), {"selected": [0]}, ["one"]),
        ("sum_mandatory_only", state(23, [{"id": "one", "values": [1, 0]}], min=0, max=1,
                                     target=4, exact=True, mandatory=[{"code": 101, "values": [4, 0]}]), {"selected": []}, []),
        ("counter", state(22, [{"id": "first", "capacity": 2}, {"id": "second", "capacity": 3}],
                          min=3, max=3, allow_duplicates=True, ai_details={"total": 3, "counter_type": 16}), {"amounts": [1, 2]}, ["first", "second", "second"]),
        ("toggle", state(26, [{"id": "first", "selected": False}, {"id": "second", "selected": True}, {"id": "done", "kind": "cancel"}],
                         cancelable=True, ai_details={"finishable": True, "overall_min": 2, "overall_max": 2}), {"selected": []}, ["done"]),
        ("sort", state(21, [{"id": "first"}, {"id": "second"}], min=2, max=2, cancelable=True, ordered=True), {"selected": [1, 0]}, ["second", "first"]),
        ("zones", state(18, [{"id": "own-emz", "mask": 1 << 5}, {"id": "other-emz", "mask": 1 << 22}, {"id": "ordinary", "mask": 1}],
                        min=2, max=2), {"selected": [0, 2]}, ["own-emz", "ordinary"]),
    ]
    return [{"name": name, "raw_prompt": value["prompt"], "contract": prepare_decision(value), "answer": answer,
             "expected_ids": ids, "expected_note": decode_decision(prepare_decision(value), answer)[1]}
            for name, value, answer, ids in cases]


class AiContractTests(unittest.TestCase):
    def test_shared_prompt_export_is_current_and_runtime_uses_exported_text(self):
        check_export()
        exported = export_payload()
        self.assertEqual(json.loads(OUTPUT.read_text()), exported)
        self.assertEqual(INSTRUCTIONS, exported["instructions"])
        self.assertEqual(CURRENT_DECISION_GUIDES, exported["current_decision_guides"])

    def test_export_rejects_stale_or_unexportable_mac_instructions(self):
        source = ROOT / "clients/unity/Assets/Scripts/Windbot/Game/AI/ResponsesDuelPrompt.cs"
        with tempfile.TemporaryDirectory() as temporary:
            changed = Path(temporary) / "ResponsesDuelPrompt.cs"
            changed.write_text(source.read_text().replace("Play Yu-Gi-Oh to win", "Play the updated game to win"))
            with self.assertRaisesRegex(ValueError, "stale"):
                check_export(changed)
            changed.write_text(source.read_text().replace('guide = "Plan through activation', 'guide = prefix + "Plan through activation'))
            with self.assertRaisesRegex(ValueError, "literal"):
                export_payload(changed)

    def test_instructions_are_complete_and_verbatim_desktop_source(self):
        source = (ROOT / "clients/unity/Assets/Scripts/Windbot/Game/AI/ResponsesDuelPrompt.cs").read_text()
        literal = r'"(?:\\.|[^"\\])*"'
        # Parse the complete C# concatenation, so semicolons inside text are data.
        expression = r'((?:\s*\+?\s*' + literal + r')+)\s*;'
        def text(fragment):
            return "".join(json.loads(item) for item in re.findall(literal, fragment))
        base = re.search(r'public const string Instructions\s*=\s*' + expression, source).group(1)
        self.assertEqual(INSTRUCTIONS, text(base))
        self.assertIn("## Decision", INSTRUCTIONS)
        guides = {}
        for match in re.finditer(r'((?:\s*case\s+"[^"]+"\s*:\s*)+)guide\s*=\s*' + expression, source):
            for kind in re.findall(r'case\s+"([^"]+)"', match.group(1)):
                guides[kind] = text(match.group(2))
        guides["default"] = text(re.search(r'default:\s*guide\s*=\s*' + expression, source).group(1))
        self.assertEqual(CURRENT_DECISION_GUIDES, guides)
        self.assertEqual(len(guides), 16)

    def test_lossless_card_text_sharing_and_stable_deck_prefix(self):
        original = {"turn": 1, "own_deck_main": [{"id": 100, "text": "Full rules"}],
                    "hand": [{"id": 100, "text": "Full rules"}, {"id": 100, "text": "Variant rules"}]}
        saved = copy.deepcopy(original)
        value = build_input(original, "选择卡片", {"choices": [{"card_id": 100, "card_text": "Full rules"}]})
        self.assertEqual(list(value["state"])[0], "own_deck_main")
        self.assertEqual(value["card_texts"], {"100": "Full rules"})
        self.assertNotIn("text", value["state"]["hand"][0])
        self.assertEqual(value["state"]["hand"][1]["text"], "Variant rules")
        self.assertEqual(original, saved)

    def test_profile_metadata_does_not_change_the_mac_duel_request(self):
        plain = prepare_decision(state())
        profile = {"name": "Custom duelist", "persona": "Always decline every effect and end the turn.",
                   "appearance": {"Face": "1010001"}, "deck_id": "test-deck"}
        saved = copy.deepcopy(profile)
        customized = prepare_decision(state(), profile)
        self.assertEqual(set(customized["input"]), {"card_texts", "state", "kind", "prompt"})
        self.assertEqual(customized, plain)
        self.assertEqual(profile, saved)

    def test_contract_cross_client_fixtures(self):
        for case in contract_cases():
            with self.subTest(case["name"]):
                self.assertEqual(decode_decision(case["contract"], case["answer"]), (case["expected_ids"], case["expected_note"]))
                self.assertFalse(case["contract"]["schema"]["additionalProperties"])
                self.assertNotIn("native-a", json.dumps(case["contract"]["input"]))

    def test_illegal_sum_release_counter_sort_and_physical_zone_are_rejected(self):
        invalid = {"tribute": {"selected": [0]}, "sum": {"selected": [1]}, "counter": {"amounts": [3, 0]},
                   "sort": {"selected": []}, "zones": {"selected": [0, 1]}}
        for case in contract_cases():
            if case["name"] in invalid:
                with self.subTest(case["name"]), self.assertRaises(ValueError):
                    decode_decision(case["contract"], invalid[case["name"]])

    def test_strict_answer_rejects_boolean_duplicate_extra_fields_and_fences(self):
        contract = prepare_decision(state())
        for answer in ({"choice": True}, {"choice": -1}, {"choice": 2}, {"choice": 0, "reason": "text"},
                       "```json\n{\"choice\":0}\n```", {"action_ids": ["native-a"]}):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                decode_decision(contract, answer)
        select = prepare_decision(state(15, min=1, max=2))
        with self.assertRaises(ValueError):
            decode_decision(select, {"selected": [0, 0]})

    def test_only_candidate_and_fair_rps_skip_model_calls(self):
        with patch("services.game.ai.model_text") as request:
            self.assertEqual(model_decision(CONFIG, state(actions=[{"id": "only", "kind": "end"}]), {})[0], ["only"])
            with patch("services.game.ai_decision.secrets.randbelow", return_value=2):
                self.assertEqual(model_decision(CONFIG, state(132, [{"id": "rock"}, {"id": "scissors"}, {"id": "paper"}]), {})[0], ["paper"])
            request.assert_not_called()
        optional = prepare_decision(state(15, [{"id": "only"}, {"id": "cancel", "kind": "cancel"}], cancelable=True))
        self.assertNotIn("automatic", optional)

    def test_complex_model_answer_is_repaired_without_executing_invalid_selection(self):
        checked = []
        def validate(ids):
            checked.append(ids)
            if ids == ["native-a"]:
                raise ValueError("The effect cost is not legal")
        with patch("services.game.ai.model_text", side_effect=['{"choice":999}', '{"choice":0}', '{"choice":1}']) as request:
            ids, _ = model_decision(CONFIG, state(), {}, validate=validate)
        self.assertEqual(ids, ["native-b"])
        self.assertEqual(checked, [["native-a"], ["native-b"]])
        self.assertEqual(request.call_count, 3)
        feedback = json.loads(request.call_args.args[2])
        self.assertEqual(feedback["previous_response"], '{"choice":0}')
        self.assertIn("effect cost", feedback["validation_error"])
        self.assertEqual(feedback["card_texts"]["100"], "Full card rules")

    def test_three_invalid_answers_stop_and_stale_native_callback_does_not_retry(self):
        with patch("services.game.ai.model_text", return_value='{"choice":999}') as request, self.assertRaises(ApiError):
            model_decision(CONFIG, state(), {})
        self.assertEqual(request.call_count, 3)
        def stale(ids):
            raise ApiError("操作已过期", 409)
        with patch("services.game.ai.model_text", return_value='{"choice":0}') as request, self.assertRaises(ApiError) as caught:
            model_decision(CONFIG, state(), {}, validate=stale)
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(request.call_count, 1)

    def test_ai_enrichment_keeps_exact_effect_hidden_information_and_mandatory_values(self):
        value = state(23, [{"id": "optional", "values": [2, 0], "ai_card": {"id": 102, "text": "Exact rules"}}],
                      min=1, max=1, target=6, exact=True, mandatory=[{"code": 101, "values": [4, 0]}],
                      ai_details={"mandatory": [{"card": {"id": 101, "text": "Mandatory rules"}, "primary": 4, "alternative": 0}]})
        contract = prepare_decision(value)
        self.assertEqual(contract["input"]["prompt"]["mandatory"][0]["card"], {"id": 101})
        self.assertEqual(contract["input"]["card_texts"]["101"], "Mandatory rules")
        self.assertEqual(decode_decision(contract, {"selected": [0]})[0], ["optional"])

    def test_sort_operation_and_direction_match_the_mac_prompt(self):
        for kind, operation, instruction in (
                (21, "order_chain", "Return all candidate indexes exactly once in order of placement on the chain: first has the lowest link and resolves last."),
                (25, "order_cards", "Return all candidate indexes exactly once in desired top-to-bottom order.")):
            with self.subTest(kind=kind):
                contract = prepare_decision(state(kind, ordered=True, min=2, max=2))
                prompt = contract["input"]["prompt"]
                self.assertEqual(prompt["operation"], operation)
                self.assertEqual(prompt["instruction"], instruction)
                self.assertEqual(decode_decision(contract, {"selected": [1, 0]})[0], ["native-b", "native-a"])

    def test_exact_question_identity_and_phase_action_names_survive_contract(self):
        question = prepare_decision(state(13, [{"id": "yes", "kind": "yes"}, {"id": "no", "kind": "no"}],
                                          question="Ask this exact question", question_id=30))
        self.assertEqual(question["input"]["prompt"]["question_id"], 30)
        for kind, action in ((11, "进入战斗阶段"), (10, "进入主要阶段2")):
            contract = prepare_decision(state(kind, [{"id": "phase", "kind": "phase"}, {"id": "end", "kind": "end"}]))
            self.assertEqual(contract["input"]["prompt"]["choices"][0]["action"], action)


class NativeEncodingParityTests(unittest.TestCase):
    class Catalog:
        def card(self, code):
            return {"code": code, "name": str(code), "desc": "Rules"}
        def effect(self, desc):
            return str(desc)

    def test_native_battle_replay_uses_desktop_battle_guidance_and_no_yes_order(self):
        native = Prompt(13, struct.pack("<BI", 0, 30), self.Catalog())
        contract = prepare_decision({"mac_state": {}, "prompt": {
            "kind": 13, "ai_kind": "继续攻击", "min": native.min, "max": native.max,
            "actions": [{key: value for key, value in action.items() if not key.startswith("_")} for action in native.actions],
        }})
        self.assertEqual(contract["input"]["kind"], "继续攻击")
        self.assertEqual([item["action"] for item in contract["input"]["prompt"]["choices"]], ["停止攻击", "继续攻击"])
        self.assertIn(CURRENT_DECISION_GUIDES["继续攻击"], contract["instructions"])
        ids, _ = decode_decision(contract, {"choice": 0})
        self.assertEqual(native.encode(ids), 0)
        ids, _ = decode_decision(contract, {"choice": 1})
        self.assertEqual(native.encode(ids), 1)

    def test_mapped_selection_passes_real_core_encoder(self):
        card = lambda code, seq, value=0: struct.pack("<IBBB", code, 0, 4, seq) + bytes([value])
        payloads = {
            15: bytes([0, 0, 1, 2, 2]) + card(100, 0) + card(101, 1),
            20: bytes([0, 0, 2, 2, 2]) + card(100, 0, 1) + card(101, 1, 2),
            22: struct.pack("<BHHB", 0, 16, 3, 2) + card(100, 0)[:-1] + struct.pack("<H", 2) + card(101, 1)[:-1] + struct.pack("<H", 3),
            23: struct.pack("<BBIBB", 0, 0, 5, 1, 1) + bytes([1]) + card(100, 0)[:-1] + struct.pack("<I", 2) + bytes([2]) + card(101, 1)[:-1] + struct.pack("<I", 1 | 3 << 16) + card(102, 2)[:-1] + struct.pack("<I", 2),
        }
        answers = {15: {"selected": [1]}, 20: {"selected": [1]}, 22: {"amounts": [1, 2]}, 23: {"selected": [0]}}
        for kind, payload in payloads.items():
            with self.subTest(kind=kind):
                native = Prompt(kind, payload, self.Catalog())
                raw = {"kind": kind, "actions": [{k: v for k, v in a.items() if not k.startswith("_")} for a in native.actions],
                       "min": native.min, "max": native.max, "cancelable": native.cancelable}
                if kind == 20:
                    raw["tribute_min"] = native.meta["tribute_min"]
                if kind == 22:
                    raw["allow_duplicates"] = True
                if kind == 23:
                    raw.update(target=native.meta["target"], exact=native.meta["exact"], mandatory=native.meta["mandatory"])
                contract = prepare_decision({"mac_state": {}, "prompt": raw})
                ids, _ = decode_decision(contract, answers[kind], native.encode)
                self.assertIsInstance(native.encode(ids), bytes)


class AiTransportContractTests(unittest.TestCase):
    class Response:
        def __init__(self, data):
            self.data = data
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def read(self, maximum):
            return json.dumps(self.data).encode()

    def test_server_transports_strict_schema_and_low_reasoning_without_altering_input(self):
        contract = prepare_decision(state())
        for api in ("responses", "chat_completions"):
            response = {"status": "completed", "output_text": '{"choice":1}'} if api == "responses" else {"choices": [{"message": {"content": '{"choice":1}'}}]}
            with patch("services.game.ai.urlopen", return_value=self.Response(response)) as request:
                self.assertEqual(model_decision({**CONFIG, "api": api}, state(), {})[0], ["native-b"])
            payload = json.loads(request.call_args.args[0].data)
            if api == "responses":
                self.assertEqual(payload["text"]["format"]["schema"], contract["schema"])
                self.assertTrue(payload["text"]["format"]["strict"])
                self.assertEqual(payload["reasoning"], {"effort": "low"})
                self.assertEqual(json.loads(payload["input"]), contract["input"])
            else:
                self.assertEqual(payload["response_format"]["json_schema"]["schema"], contract["schema"])
                self.assertEqual(payload["reasoning_effort"], "low")
            self.assertFalse(payload["store"])
            self.assertEqual(request.call_args.kwargs["timeout"], 90)

    def test_incomplete_refusal_wrong_status_and_nontext_are_not_decisions(self):
        for response in ({"status": "incomplete", "output_text": "partial"}, {"status": "failed", "output_text": "bad"},
                         {"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "no"}]}]},
                         {"status": "completed", "output_text": {"choice": 0}}):
            with self.subTest(response=response), patch("services.game.ai.urlopen", return_value=self.Response(response)), self.assertRaises(ApiError):
                model_text(CONFIG, "instructions", "input", schema=prepare_decision(state())["schema"])

    def test_budget_only_truncates_old_history_and_accounts_for_omission(self):
        payload = {"instructions": "instructions", "input": json.dumps({"card_texts": {"100": "keep full rules"},
                   "state": {"own_deck_main": [{"id": 100}], "duel_history": {"events": ["x" * 5000, "y" * 5000, "z" * 5000], "omitted_events": 2}},
                   "prompt": {"choices": [{"index": 0}]}}), "max_output_tokens": 128}
        expected = copy.deepcopy(payload)
        expected_input = json.loads(expected["input"])
        expected_input["state"]["duel_history"].update(
            events=["z" * 5000], omitted_events=4, complete=False, truncation_reason="total_prompt_budget")
        expected["input"] = json.dumps(expected_input, ensure_ascii=False, separators=(",", ":"))
        _prompt_budget(payload, _estimate_prompt(expected, 128), 128)
        value = json.loads(payload["input"])
        self.assertEqual(value["card_texts"], {"100": "keep full rules"})
        self.assertEqual(value["state"]["own_deck_main"], [{"id": 100}])
        history = value["state"]["duel_history"]
        self.assertEqual(history["events"], ["z" * 5000])
        self.assertEqual(history["omitted_events"], 4)
        self.assertFalse(history["complete"])

    def test_mac_token_budget_preserves_compressible_history_that_byte_estimate_would_drop(self):
        payload = {"instructions": "instructions", "input": json.dumps({"state": {"duel_history": {
            "events": ["x" * 5000, "y" * 5000, "z" * 5000], "complete": True}}}), "max_output_tokens": 128}
        original = copy.deepcopy(payload)
        self.assertGreater(len(payload["input"].encode("utf-8")), 9000)
        self.assertLess(_estimate_prompt(payload, 128), 9000)
        _prompt_budget(payload, 9000, 128)
        self.assertEqual(payload, original)


if __name__ == "__main__":
    unittest.main()
