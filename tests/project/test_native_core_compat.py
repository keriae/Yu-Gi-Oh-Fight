"""The portable core patch applies only to the independently pinned source."""
import hashlib
import gzip
import json
from pathlib import Path
import tempfile
import unittest

from shared.paths import ROOT
from tools.web import build_core


class NativeCoreCompatibilitySource(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = ROOT / 'tests/fixtures/native-core-compat'
        manifest = json.loads((folder / 'manifest.json').read_text())
        if manifest['commit'] != build_core.CORE_COMMIT or manifest['archive_sha256'] != build_core.CORE_SHA256:
            raise AssertionError('Source fixture provenance differs from the independently pinned archive')
        packed = (folder / manifest['fixture_file']).read_bytes()
        license = (folder / manifest['license_file']).read_bytes()
        if hashlib.sha256(packed).hexdigest() != manifest['fixture_sha256']:
            raise AssertionError('Compressed source fixture differs from its recorded hash')
        if hashlib.sha256(license).hexdigest() != manifest['license_sha256']:
            raise AssertionError('Upstream source fixture license differs from its recorded hash')
        cls.card_source = gzip.decompress(packed)
        if hashlib.sha256(cls.card_source).hexdigest() != manifest['source_sha256'] or manifest['source_sha256'] != build_core.CARD_SOURCE_SHA256:
            raise AssertionError('Source fixture differs from the exact reviewed upstream card.cpp')

    def test_reviewed_patch_preserves_the_upstream_source_and_records_both_hashes(self):
        with tempfile.TemporaryDirectory() as folder:
            core = Path(folder)
            path = core / 'card.cpp'
            path.write_bytes(self.card_source)
            record = build_core.apply_native_compatibility(core)
            expected = self.card_source.replace(build_core.CARD_PATCH_ANCHOR,
                                                build_core.CARD_NATIVE_PATCH + build_core.CARD_PATCH_ANCHOR, 1)
            self.assertEqual(path.read_bytes(), expected)
            self.assertEqual(hashlib.sha256(self.card_source).hexdigest(), build_core.CARD_SOURCE_SHA256)
            self.assertEqual(hashlib.sha256(expected).hexdigest(), build_core.CARD_PATCHED_SHA256)
            self.assertEqual(record['source_before_sha256'], build_core.CARD_SOURCE_SHA256)
            self.assertEqual(record['source_after_sha256'], build_core.CARD_PATCHED_SHA256)
            self.assertEqual(record['patch_sha256'], hashlib.sha256(build_core.CARD_NATIVE_PATCH).hexdigest())
            self.assertEqual(record['reference']['condition'], 'QUICK_O and FREE_CHAIN and both hint timings zero')
            self.assertEqual(expected.count(b'peffect->hint_timing[1] = TIMING_END_PHASE;'), 1)

    def test_changed_source_or_repeated_application_fails_without_mutating_it(self):
        with tempfile.TemporaryDirectory() as folder:
            core = Path(folder)
            path = core / 'card.cpp'
            altered = self.card_source + b'\n// unreviewed source change\n'
            path.write_bytes(altered)
            with self.assertRaisesRegex(RuntimeError, 'exact pinned'):
                build_core.apply_native_compatibility(core)
            self.assertEqual(path.read_bytes(), altered)
            path.write_bytes(self.card_source)
            build_core.apply_native_compatibility(core)
            patched = path.read_bytes()
            with self.assertRaisesRegex(RuntimeError, 'exact pinned'):
                build_core.apply_native_compatibility(core)
            self.assertEqual(path.read_bytes(), patched)


if __name__ == '__main__':
    unittest.main()
