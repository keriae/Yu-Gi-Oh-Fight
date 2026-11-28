"""Golden counts produced by compiling the real Mac PromptTokenCounter.cs."""
import json
import hashlib
from pathlib import Path
import unittest

from services.game.prompt_tokens import ENCODING_NAME, count_tokens, TOKENIZER_PATH
from shared.paths import ROOT


class PromptTokenTests(unittest.TestCase):
    def test_matches_native_mac_golden_counts(self):
        fixture = json.loads((Path(__file__).parents[1] / "fixtures/prompt-tokens.json").read_text())
        self.assertEqual(fixture["encoding"], ENCODING_NAME)
        self.assertEqual(hashlib.sha256((ROOT / fixture["source"]).read_bytes()).hexdigest(), fixture["source_sha256"])
        self.assertEqual(hashlib.sha256(TOKENIZER_PATH.read_bytes()).hexdigest(), fixture["ranks_sha256"])
        for case in fixture["cases"]:
            with self.subTest(case=case["name"]):
                self.assertEqual(count_tokens(case["text"]), case["tokens"])

    def test_invalid_utf16_replacement_matches_mac_and_browser(self):
        self.assertEqual(count_tokens("\ud800"), count_tokens("\ufffd"))
        self.assertEqual(count_tokens("\ud83d\ude42"), count_tokens("🙂"))


if __name__ == "__main__":
    unittest.main()
