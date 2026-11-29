"""Compact audio builds preserve originals and invalidate changed copies."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools.web.optimize_audio import optimize_audio


class WebAudioTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        folder = self.root / "assets/mac-field-bgm"
        folder.mkdir(parents=True)
        self.source = folder / "bgm_duel_normal_01.wav"
        self.source.write_bytes(b"native WAV" * 100)
        self.manifest = self.root / "assets/mac-field-bgm.manifest.json"
        self.manifest.write_text(json.dumps({"tracks": {"music": {
            "url": "/assets/mac-field-bgm/bgm_duel_normal_01.wav",
            "loop_start": 9.6, "loop_end": 115.2}}}))

    def tearDown(self):
        self.temporary.cleanup()

    @staticmethod
    def encode(command, **options):
        Path(command[-1]).write_bytes(b"OggS" + Path(command[command.index("-i") + 1]).read_bytes()[:32])

    def test_reuses_verified_outputs_and_rebuilds_changed_source_or_output(self):
        source_bytes, native_metadata = self.source.read_bytes(), self.manifest.read_bytes()
        with patch("tools.web.optimize_audio.subprocess.run", side_effect=self.encode) as encoder:
            first = optimize_audio(self.root, ffmpeg="test-ffmpeg")
            second = optimize_audio(self.root, ffmpeg="test-ffmpeg")
            self.assertEqual(first, second)
            self.assertEqual(encoder.call_count, 1)
            self.assertEqual(self.source.read_bytes(), source_bytes)
            self.assertEqual(self.manifest.read_bytes(), native_metadata)
            self.source.write_bytes(b"changed WAV" * 100)
            changed = optimize_audio(self.root, ffmpeg="test-ffmpeg")
            self.assertNotEqual(first["tracks"]["music"]["source_sha256"], changed["tracks"]["music"]["source_sha256"])
            self.assertEqual(encoder.call_count, 2)
            self.source.with_suffix(".ogg").write_bytes(b"corrupted browser copy")
            optimize_audio(self.root, ffmpeg="test-ffmpeg")
            self.assertEqual(encoder.call_count, 3)

    def test_failed_encoder_preserves_previous_copy_and_removes_partial_file(self):
        with patch("tools.web.optimize_audio.subprocess.run", side_effect=self.encode):
            optimize_audio(self.root, ffmpeg="test-ffmpeg")
        target = self.source.with_suffix(".ogg")
        original = target.read_bytes()
        self.source.write_bytes(b"updated WAV" * 100)
        with patch("tools.web.optimize_audio.subprocess.run", side_effect=subprocess.CalledProcessError(1, "ffmpeg")):
            with self.assertRaises(subprocess.CalledProcessError):
                optimize_audio(self.root, ffmpeg="test-ffmpeg")
        self.assertEqual(target.read_bytes(), original)
        self.assertEqual(sorted(path.name for path in target.parent.iterdir()),
                         ["bgm_duel_normal_01.ogg", "bgm_duel_normal_01.wav", "optimization.manifest.json"])

    def test_linked_output_is_rejected_without_writing_its_target(self):
        outside = self.root / "original.ogg"
        outside.write_bytes(b"original")
        self.source.with_suffix(".ogg").symlink_to(outside)
        with self.assertRaises(ValueError):
            optimize_audio(self.root, ffmpeg="test-ffmpeg")
        self.assertEqual(outside.read_bytes(), b"original")


if __name__ == "__main__":
    unittest.main()
