"""Public digests stay fresh without exposing mutable appearance metadata."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from . import test_appearance_models as appearance_fixture


class PublicAppearanceCopyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.catalog = appearance_fixture.AppearanceModelTests.adapter(self, self.temp.name)

    def item(self, result):
        return next(category for category in result["categories"] if category["id"] == "mate")["items"][0]

    def test_mutating_nested_public_layouts_never_changes_the_registered_catalog(self):
        layout = {"position": [1, 2.5, True, None], "text": {"label": "伙伴😀"}, "indices": {1: "one"}}
        source = self.catalog._items["mate"]["1"]
        source["native_layout"] = layout
        source["native_shared_layout"] = layout
        digest = self.catalog.public_digest()
        result = self.item(self.catalog.public())
        self.assertIs(result["native_layout"], result["native_shared_layout"])
        self.assertIsNot(result["native_layout"], layout)
        result["native_layout"]["position"][0] = 99
        result["native_layout"]["text"]["label"] = "caller mutation"
        result["native_layout"]["indices"][1] = "replaced"
        self.assertEqual(layout, {"position": [1, 2.5, True, None], "text": {"label": "伙伴😀"}, "indices": {1: "one"}})
        self.assertEqual(self.item(self.catalog.public())["native_layout"], layout)
        self.assertEqual(self.catalog.public_digest(), digest)

    def test_native_tuple_extensions_keep_types_and_shared_children_without_sharing_source_data(self):
        child = {"nodes": [1, {"visible": False}]}
        source = self.catalog._items["mate"]["1"]
        source["native_child"] = child
        source["native_extension"] = (child, ["extension"])
        copied = self.item(self.catalog.public())
        self.assertIsInstance(copied["native_extension"], tuple)
        self.assertIs(copied["native_extension"][0], copied["native_child"])
        copied["native_extension"][0]["nodes"][1]["visible"] = True
        copied["native_extension"][1].append("changed")
        self.assertEqual(child, {"nodes": [1, {"visible": False}]})
        self.assertEqual(source["native_extension"][1], ["extension"])

    def assert_public_digest(self):
        payload = json.dumps(self.catalog.public(), ensure_ascii=False, separators=(",", ":")).encode()
        self.assertEqual(self.catalog.public_digest(), hashlib.sha256(payload).hexdigest())

    def test_digest_matches_exact_public_json_and_does_not_copy_model_layouts(self):
        source = self.catalog._items["mate"]["1"]
        source["native_layout"] = {"matrix": [[1, 0, 0], [0, 1, 0]], "scale": 1.0, "enabled": True}
        source["native_extension"] = ({1: "中文😀"}, [False, None])
        expected = hashlib.sha256(json.dumps(self.catalog.public(), ensure_ascii=False,
            separators=(",", ":")).encode()).hexdigest()
        with patch("services.game.catalog.copy.deepcopy", side_effect=AssertionError("Digest copied metadata")):
            self.assertEqual(self.catalog.public_digest(), expected)
        self.assert_public_digest()

    def test_digest_refreshes_texture_and_model_changes_with_preserved_file_mtime(self):
        model = {"schema": 1, "id": "1", "meshes": [],
            "materials": [{"textures": {"color": {"path": "mate/texture.png"}}}]}
        self.catalog = appearance_fixture.AppearanceModelTests.adapter(self, self.temp.name, model)
        before = self.catalog.public_digest()
        texture = Path(self.temp.name) / "mate/texture.png"
        stamp = texture.stat()
        texture.write_bytes(b"replaced texture")
        os.utime(texture, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        texture_digest = self.catalog.public_digest()
        self.assertNotEqual(before, texture_digest)
        self.assert_public_digest()
        path = Path(self.temp.name) / "mate/model.json"
        stamp = path.stat()
        model["meshes"] = [{"positions": [0, 0, 0], "indices": [0]}]
        path.write_text(json.dumps(model))
        os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertNotEqual(texture_digest, self.catalog.public_digest())
        self.assert_public_digest()

    def test_digest_tracks_registered_metadata_mutation_and_additions(self):
        before = self.catalog.public_digest()
        self.catalog._items["mate"]["1"]["name"] = "新的公开名称"
        changed = self.catalog.public_digest()
        self.assertNotEqual(before, changed)
        self.assert_public_digest()
        image = Path(self.temp.name) / "mate/2.png"
        image.write_bytes(b"second preview")
        self.catalog.add_entry({"category": "mate", "id": "2", "path": "mate/2.png"})
        self.assertNotEqual(changed, self.catalog.public_digest())
        self.assert_public_digest()

    def test_add_entry_cannot_change_the_reference_view_during_digest_encoding(self):
        image = Path(self.temp.name) / "mate/2.png"
        image.write_bytes(b"second preview")
        old_digest = self.catalog.public_digest()
        encoding, release, adding, added = (threading.Event() for _ in range(4))
        results, errors = [], []
        original_dumps = json.dumps

        def blocked_dumps(*args, **kwargs):
            encoding.set()
            if not release.wait(5):
                raise AssertionError("Digest encoder was not released")
            return original_dumps(*args, **kwargs)

        def digest():
            try:
                results.append(self.catalog.public_digest())
            except BaseException as error:
                errors.append(error)

        def add():
            adding.set()
            try:
                self.catalog.add_entry({"category": "mate", "id": "2", "path": "mate/2.png"})
                added.set()
            except BaseException as error:
                errors.append(error)

        digest_thread = threading.Thread(target=digest, daemon=True)
        add_thread = threading.Thread(target=add, daemon=True)
        with patch("services.game.appearance.json.dumps", side_effect=blocked_dumps):
            try:
                digest_thread.start()
                self.assertTrue(encoding.wait(5))
                add_thread.start()
                self.assertTrue(adding.wait(5))
                self.assertFalse(added.wait(0.05), "Catalog changed while its reference view was being encoded")
            finally:
                release.set()
                digest_thread.join(5)
                if add_thread.ident is not None:
                    add_thread.join(5)
        self.assertFalse(digest_thread.is_alive())
        self.assertFalse(add_thread.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(results, [old_digest])
        self.assertTrue(added.is_set())
        self.assertNotEqual(self.catalog.public_digest(), old_digest)
        self.assert_public_digest()


if __name__ == "__main__":
    unittest.main()
