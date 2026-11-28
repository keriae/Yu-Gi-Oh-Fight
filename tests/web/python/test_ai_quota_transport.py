"""Model billing across real HTTP transport, including unusable successful replies."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import unittest
from unittest.mock import patch
from urllib.error import URLError

from services.game.ai import model_decision, model_text
from services.game.validation import ApiError


class RecordingQuota:
    """Inspect the facade contract; storage concurrency is tested separately."""

    def __init__(self):
        self.calls = []
        self.exhausted = False

    def reserve(self, user_id, tokens, request_id=None, timeout=None):
        if self.exhausted:
            raise ApiError("今日 AI 额度已用完", 429)
        self.calls.append(("reserve", user_id, tokens, timeout))
        return "1" * 32

    def settle(self, reservation_id, tokens):
        self.calls.append(("settle", reservation_id, tokens))
        return {}

    def release(self, reservation_id):
        self.calls.append(("release", reservation_id))
        return {}


class ModelQuotaTransportTests(unittest.TestCase):
    def setUp(self):
        self.quota = RecordingQuota()
        self.requests = []
        self.response = {"output_text": "建议"}
        self.status = 200
        test = self

        class Provider(BaseHTTPRequestHandler):
            def do_POST(self):
                # Reservation must already exist before even the request body
                # reaches the upstream provider.
                length = int(self.headers["Content-Length"])
                test.requests.append((self.path, json.loads(self.rfile.read(length)),
                                      list(test.quota.calls)))
                body = test.response if isinstance(test.response, bytes) else json.dumps(test.response).encode()
                self.send_response(test.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.config = {"base_url": f"http://127.0.0.1:{self.server.server_port}/v1",
                       "sk": "", "model": "test-model", "api": "responses",
                       "max_output_tokens": 512, "timeout": 30}

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(5)

    def text(self):
        return model_text(self.config, "system", "中文建议", history=[{"role": "user", "content": "old"}],
                          quota=self.quota, user_id="owner")

    def test_responses_and_chat_charge_provider_totals_and_limit_output(self):
        for api in ("responses", "chat_completions"):
            with self.subTest(api=api):
                self.config["api"] = api
                self.quota.calls.clear()
                if api == "responses":
                    self.response = {"output_text": "建议", "usage": {
                        "input_tokens": 80, "output_tokens": 30,
                        "input_tokens_details": {"cached_tokens": 50},
                        "output_tokens_details": {"reasoning_tokens": 20}}}
                    cap = "max_output_tokens"
                else:
                    self.response = {"choices": [{"message": {"content": "建议"}}], "usage": {
                        "prompt_tokens": 80, "completion_tokens": 30,
                        "prompt_tokens_details": {"cached_tokens": 50},
                        "completion_tokens_details": {"reasoning_tokens": 20}}}
                    cap = "max_completion_tokens"
                self.assertEqual(self.text(), "建议")
                path, payload, when_received = self.requests[-1]
                self.assertTrue(path.endswith("/responses" if api == "responses" else "/chat/completions"))
                self.assertEqual(payload[cap], 512)
                self.assertEqual(when_received[0][:2], ("reserve", "owner"))
                self.assertGreater(when_received[0][2], 512)
                self.assertEqual(self.quota.calls[-1], ("settle", "1" * 32, 110))

    def test_absent_or_invalid_usage_is_charged_conservatively(self):
        for usage in (None, {}, {"input_tokens": -1, "output_tokens": 0},
                      {"input_tokens": True, "output_tokens": 10}, {"total_tokens": "20"}):
            with self.subTest(usage=usage):
                self.quota.calls.clear()
                self.response = {"output_text": "建议", "usage": usage}
                self.text()
                self.assertEqual(self.quota.calls[-1][2], self.quota.calls[0][2])
                self.assertFalse(any(call[0] == "release" for call in self.quota.calls))

    def test_reported_usage_is_never_clipped_to_reservation(self):
        self.response = {"output_text": "建议", "usage": {"input_tokens": 100000, "output_tokens": 30000}}
        self.text()
        self.assertLess(self.quota.calls[0][2], 130000)
        self.assertEqual(self.quota.calls[-1][2], 130000)

    def test_bad_successful_responses_still_charge_consumed_tokens(self):
        for response, actual in ((b"invalid JSON", None),
                                 ({"usage": {"input_tokens": 7, "output_tokens": 3}}, 10)):
            with self.subTest(response=response):
                self.response = response
                self.quota.calls.clear()
                with self.assertRaises(ApiError) as error:
                    self.text()
                self.assertEqual(error.exception.status, 502)
                self.assertEqual(self.quota.calls[-1][0], "settle")
                self.assertEqual(self.quota.calls[-1][2], actual or self.quota.calls[0][2])

    def test_invalid_legal_action_is_charged_after_upstream_success(self):
        self.response = {"output_text": '{"choice":999}',
                         "usage": {"input_tokens": 30, "output_tokens": 15}}
        state = {"mac_state": {}, "prompt": {"kind": 11, "actions": [{"id": "legal"}, {"id": "other"}], "min": 1, "max": 1}}
        with self.assertRaises(ApiError):
            model_decision(self.config, state, {}, quota=self.quota, user_id="owner")
        self.assertEqual(self.quota.calls[-1], ("settle", "1" * 32, 45))
        self.assertEqual([call[0] for call in self.quota.calls], ["reserve", "settle"] * 3)

    def test_upstream_and_network_failures_release_reserved_allowance(self):
        self.status = 503
        with self.assertRaises(ApiError) as error:
            self.text()
        self.assertEqual(error.exception.status, 502)
        self.assertEqual(self.quota.calls[-1], ("release", "1" * 32))
        self.quota.calls.clear()
        with patch("services.game.ai.urlopen", side_effect=URLError("network unavailable")):
            with self.assertRaises(ApiError):
                self.text()
        self.assertEqual(self.quota.calls[-1], ("release", "1" * 32))

    def test_exhausted_allowance_and_virtual_identity_never_contact_provider(self):
        self.quota.exhausted = True
        with self.assertRaises(ApiError) as error:
            self.text()
        self.assertEqual(error.exception.status, 429)
        self.assertEqual(self.requests, [])
        self.quota.exhausted = False
        for user_id in (None, "", "ai:avatar"):
            with self.assertRaises(ApiError):
                model_text(self.config, "system", "content", quota=self.quota, user_id=user_id)
        self.assertEqual(self.requests, [])
        self.assertEqual(self.quota.calls, [])


if __name__ == "__main__":
    unittest.main()
