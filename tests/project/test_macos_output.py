"""Isolated application outputs cannot bypass default locks or replace apps."""
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from shared.paths import CLIENT_TOOLS


def macos_builder():
    spec = importlib.util.spec_from_file_location("test_macos_builder", CLIENT_TOOLS / "build_macos.py")
    module = importlib.util.module_from_spec(spec)
    with patch.object(sys, "path", [str(CLIENT_TOOLS), *sys.path]):
        spec.loader.exec_module(module)
    return module


class MacosOutputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.builder = macos_builder()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve() / "checkout"
        self.root.mkdir()

    def test_only_new_applications_inside_artifacts_are_valid_independent_outputs(self):
        builder = self.builder
        valid = self.root / "artifacts/audit/New.app"
        self.assertEqual(builder.validate_artifact_output("artifacts/audit/New.app", root=self.root), valid)
        self.assertFalse(valid.parent.exists(), "read-only validation does not create output directories")
        existing = self.root / "artifacts/Existing.app"
        existing.mkdir(parents=True)
        outside = self.root.parent / "outside"
        outside.mkdir()
        (self.root / "artifacts/link").symlink_to(outside)
        for output in ("dist/Other.app", "artifacts/output.zip", "artifacts/../dist/New.app", existing,
                       "artifacts/link/New.app", self.root.parent / "External.app"):
            with self.subTest(output=output), self.assertRaises(ValueError):
                builder.validate_artifact_output(output, root=self.root)
        self.assertTrue(existing.is_dir())
        self.assertEqual(list(outside.iterdir()), [])

    def test_default_and_explicit_default_keep_game_lock_while_artifacts_use_output_lock(self):
        builder = self.builder
        support = self.root / "test-player-support"
        default = self.root / "dist" / (builder.NAME + ".app")
        with patch.object(builder, "application_lock") as game_lock, patch.object(builder, "artifact_application_lock") as artifact_lock:
            for output in (None, default):
                with builder.build_output_lock(output, root=self.root, support=support) as destination:
                    self.assertEqual(destination, default)
            self.assertEqual(game_lock.call_count, 2)
            artifact_lock.assert_not_called()
        with patch.object(builder, "application_lock") as game_lock, patch.object(builder, "artifact_application_lock") as artifact_lock:
            with builder.build_output_lock("artifacts/Audit.app", root=self.root, support=support) as destination:
                self.assertEqual(destination, self.root / "artifacts/Audit.app")
            game_lock.assert_not_called()
            artifact_lock.assert_called_once_with(destination, root=self.root)

    def test_a_held_running_game_lock_still_blocks_the_default_build(self):
        builder = self.builder
        support = self.root / "test-player-support"
        with builder.application_lock(support):
            with self.assertRaises(SystemExit):
                with builder.build_output_lock(root=self.root, support=support):
                    self.fail("default build entered while its game lock was held")

    def test_atomic_independent_publication_never_replaces_even_an_empty_app(self):
        builder = self.builder
        source, destination = self.root / "Staged.app", self.root / "Existing.app"
        source.mkdir(); destination.mkdir()
        (source / "bundle-content").write_text("new fixture")
        with self.assertRaises(OSError):
            builder.publish_new_application(source, destination)
        self.assertEqual(list(destination.iterdir()), [])
        self.assertEqual((source / "bundle-content").read_text(), "new fixture")
        destination.rmdir()
        builder.publish_new_application(source, destination)
        self.assertFalse(source.exists())
        self.assertEqual((destination / "bundle-content").read_text(), "new fixture")
