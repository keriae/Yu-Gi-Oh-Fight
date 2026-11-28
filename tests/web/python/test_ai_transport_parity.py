"""Request parameters/budget semantics shared with the proven Mac client."""
import json
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.request import urlopen

from services.game.ai import model_decision, _estimate_prompt
from services.game.config import load_config
from services.game.prompt_tokens import count_tokens, TOKENIZER_PATH
from services.game.validation import ApiError
from .test_ai_decision import CONFIG, state
from . import test_server as server_fixture


class Response:
    def __init__(self, data):
        self.data = data
    def read(self, _limit):
        return json.dumps(self.data).encode()
    def __enter__(self):
        return self
    def __exit__(self, *_args):
        pass


class AiTransportParityTests(unittest.TestCase):
    def test_extra_reasoning_preserves_default_effort_and_actual_output_budget(self):
        value = state()
        config = {**CONFIG, "extra_body": {"reasoning": {"summary": "auto"}, "max_output_tokens": 8192}}
        with patch("services.game.ai.urlopen", return_value=Response({"status":"completed","output_text":'{"choice":1}'})) as request:
            model_decision(config, value, {})
        body = json.loads(request.call_args.args[0].data)
        self.assertEqual(body["reasoning"], {"effort":"low", "summary":"auto"})
        self.assertEqual(body["max_output_tokens"], 8192)
        self.assertFalse(body["store"])
        self.assertFalse(body["stream"])
        remainder = {key:value for key,value in body.items() if key not in ("input","instructions")}
        tokens = sum(count_tokens(text) for text in [body["input"],body["instructions"],json.dumps(remainder,ensure_ascii=False,separators=(",",":"))])
        self.assertEqual(_estimate_prompt(body,8192),tokens+(tokens+19)//20+1024+8192)

    def test_both_routes_keep_history_that_fits_native_budget(self):
        value = state()
        events = [{"event":"Move", "detail":"这张卡作为发动代价从手卡送去墓地。"*20} for _ in range(30)]
        value["mac_state"]["duel_history"]["events"] = events
        for api in ("responses", "chat_completions"):
            response = {"status":"completed","output_text":'{"choice":1}'} if api == "responses" else {"choices":[{"finish_reason":"stop","message":{"content":'{"choice":1}'}}]}
            with patch("services.game.ai.urlopen",return_value=Response(response)) as request:
                model_decision({**CONFIG,"api":api,"prompt_budget_tokens":16000},value,{})
            body=json.loads(request.call_args.args[0].data)
            model_input=body["input"] if api == "responses" else body["messages"][-1]["content"]
            self.assertEqual(json.loads(model_input)["state"]["duel_history"]["events"],events)

    def test_chat_truncates_only_old_typed_history_before_io(self):
        value = state()
        value["mac_state"]["duel_history"]["events"] = [{"event":"Move", "detail":"从手卡送去墓地作为发动代价。"*1000} for _ in range(10)]
        response={"choices":[{"finish_reason":"stop","message":{"content":'{"choice":1}'}}]}
        with patch("services.game.ai.urlopen",return_value=Response(response)) as request:
            model_decision({**CONFIG,"api":"chat_completions","prompt_budget_tokens":8192,"max_output_tokens":128},value,{})
        body=json.loads(request.call_args.args[0].data)
        model_input=json.loads(body["messages"][-1]["content"])
        self.assertLess(len(model_input["state"]["duel_history"]["events"]),10)
        self.assertEqual(model_input["card_texts"]["100"],"Full card rules")
        self.assertGreater(model_input["state"]["duel_history"]["omitted_events"],0)
        self.assertEqual(len(value["mac_state"]["duel_history"]["events"]),10)

    def test_incomplete_chat_or_refusal_is_never_submitted(self):
        for choice in ({"finish_reason":"length","message":{"content":'{"choice":1}'}},
                       {"finish_reason":"content_filter","message":{"content":'{"choice":1}'}},
                       {"finish_reason":"stop","message":{"refusal":"refused","content":'{"choice":1}'}},
                       {"finish_reason":"stop","message":{"content":[{"type":"refusal"},{"type":"text","text":'{"choice":1}'}]}}):
            with patch("services.game.ai.urlopen",return_value=Response({"choices":[choice]})), self.assertRaises(ApiError):
                model_decision({**CONFIG,"api":"chat_completions"},state(),{},validate=lambda ids:self.fail("incomplete decision submitted"))

    def test_server_config_accepts_native_output_range_and_checks_effective_output(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            target=Path(folder)/"config.json"
            for output in (128,128000):
                target.write_text(json.dumps({"ai":{"max_output_tokens":output}}))
                self.assertEqual(load_config(target)["ai"]["max_output_tokens"],output)
            target.write_text(json.dumps({"ai":{"extra_body":{"reasoning":{"summary":"auto"},"max_output_tokens":8192}}}))
            self.assertEqual(load_config(target)["ai"]["extra_body"]["reasoning"],{"summary":"auto"})
            for extra in ({"input":"private"},{"max_output_tokens":8192}):
                target.write_text(json.dumps({"ai":{"extra_body":extra,"prompt_budget_tokens":8192}}))
                with self.assertRaises(ValueError): load_config(target)


class TokenizerResourceTests(unittest.TestCase):
    setUp = server_fixture.ServerTests.setUp
    tearDown = server_fixture.ServerTests.tearDown
    register = server_fixture.ServerTests.register

    def test_public_tokenizer_is_exact_mac_resource(self):
        with urlopen(self.base+"/api/ai/tokenizer") as response:
            self.assertEqual(response.read(),TOKENIZER_PATH.read_bytes())
            self.assertEqual(response.headers["Cache-Control"],"public, max-age=300, must-revalidate")


if __name__ == "__main__":
    unittest.main()
