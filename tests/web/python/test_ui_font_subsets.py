"""Installed font shards preserve glyph coverage and reduce first-page transfer."""
import hashlib
import json
from pathlib import Path
import re
import struct
import unittest

from shared.paths import WEB_CLIENT
from tools.web.subset_ui_fonts import FACES, unicode_ranges


def parse_ranges(value):
    points = set()
    for item in value.split(","):
        match = re.fullmatch(r"U\+([0-9A-F]+)(?:-([0-9A-F]+))?", item)
        if not match:
            raise AssertionError("Invalid CSS Unicode range")
        start = int(match[1], 16)
        end = int(match[2], 16) if match[2] else start
        points.update(range(start, end + 1))
    return points


class UIFontSubsetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assets = WEB_CLIENT / "assets"
        cls.manifest = json.loads((cls.assets / "ui-font-subsets.manifest.json").read_text())

    def test_unicode_ranges_do_not_claim_unassigned_gaps(self):
        self.assertEqual(unicode_ranges({0x20, 0x21, 0x22, 0x4E00, 0x4E02}), "U+20-22,U+4E00,U+4E02")

    def test_shards_cover_every_source_character_once_and_use_verified_font_bytes(self):
        for name, record in self.manifest["fonts"].items():
            with self.subTest(font=name):
                source = self.assets / (name + ".woff2")
                self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), record["source_sha256"])
                covered = set()
                for item in record["items"]:
                    path = self.assets / item["path"].removeprefix("/assets/")
                    payload = path.read_bytes()
                    self.assertEqual(hashlib.sha256(payload).hexdigest(), item["sha256"])
                    self.assertIn(item["sha256"][:16], path.name)
                    self.assertEqual(payload[:4], b"wOF2")
                    self.assertEqual(struct.unpack(">I", payload[8:12])[0], len(payload))
                    declared = parse_ranges(item["unicode_range"])
                    self.assertEqual(len(declared), item["characters"])
                    self.assertFalse(covered & declared, "A glyph must not download overlapping shards")
                    covered.update(declared)
                self.assertEqual(covered, parse_ranges(record["unicode_range"]), "Uncommon names retain the source font's full coverage")
                self.assertEqual(len(covered), record["characters"])

    def test_initial_ui_faces_and_single_supplemental_shards_have_bounded_transfer(self):
        for name, record in self.manifest["fonts"].items():
            with self.subTest(font=name):
                common = next(item for item in record["items"] if item["kind"] == "ui")
                self.assertLess(common["bytes"], record["source_bytes"] / 4)
                self.assertIn(ord("登"), parse_ranges(common["unicode_range"]))
                for item in record["items"]:
                    if item["kind"] == "shard":
                        self.assertLessEqual(item["characters"], self.manifest["shard_size"])
                        self.assertLess(item["bytes"], 192 * 1024)

    def test_css_families_use_exact_ranges_without_requesting_the_full_font(self):
        for filename, faces in FACES.items():
            text = (WEB_CLIENT / filename).read_text()
            for family, source, _ in faces:
                self.assertNotIn(f'/assets/{source}.woff2', text)
                for item in self.manifest["fonts"][source]["items"]:
                    self.assertIn(item["path"], text)
                    self.assertIn("unicode-range: " + item["unicode_range"] + ";", text)
                self.assertIn("font-family: " + family + ";", text)


if __name__ == "__main__":
    unittest.main()
