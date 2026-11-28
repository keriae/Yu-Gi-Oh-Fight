"""The native cutin camera must survive reproducible asset exports."""
import json
from pathlib import Path
import runpy
import sys
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]


class NativeCutinProjectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # UnityPy is only needed to read actual bundles, not to verify binding
        # traversal. Keep this regression runnable without an exporter venv.
        with patch.dict(sys.modules, {"UnityPy": types.SimpleNamespace()}):
            cls.exporter = runpy.run_path(str(ROOT / "tools/web/export_summon_assets.py"))

    def test_bound_skeleton_scale_uses_complete_transform_parent_chain_and_native_camera(self):
        class Object:
            def __init__(self, identifier, kind, tree):
                self.path_id = identifier
                self.type = types.SimpleNamespace(name=kind)
                self.tree = tree

            def read_typetree(self):
                return self.tree

        def transform(parent, scale, position):
            return {"m_Father": {"m_PathID": parent},
                    "m_LocalScale": dict(zip("xyz", scale)),
                    "m_LocalPosition": dict(zip("xyz", position)),
                    "m_LocalRotation": {"x": 0, "y": 0, "z": 0, "w": 1}}

        camera = {"cameraViewType": 1, "cameraPosition": {"x": 0, "y": 0, "z": -10}, "camera2DSize": 5}
        environment = types.SimpleNamespace(objects=[
            Object(1, "MonoBehaviour", {"m_GameObject": {"m_PathID": 2}}),
            Object(2, "GameObject", {"m_Component": [{"component": {"m_PathID": 3}}]}),
            Object(3, "Transform", transform(4, [.2, .3, 1], [1, 2, 0])),
            Object(4, "Transform", transform(0, [2, 4, 1], [3, 5, 0])),
            Object(5, "MonoBehaviour", camera),
        ])
        view = self.exporter["native_cutin_view"](environment, 1, .01)
        self.assertAlmostEqual(view["scale"][0], .004)
        self.assertAlmostEqual(view["scale"][1], .012)
        self.assertEqual(view["position"], [5, 13])
        self.assertEqual(view["camera_position"], camera["cameraPosition"])
        self.assertFalse(view["orthographic"])
        self.assertEqual(view["field_of_view"], 30)
        camera["cameraViewType"] = 0
        self.assertTrue(self.exporter["native_cutin_view"](environment, 1, .01)["orthographic"])

    def test_all_committed_cutins_share_exported_projection_and_original_card_metadata(self):
        detailed = json.loads((ROOT / "clients/web/assets/mac-cutins/manifest.json").read_text())["items"]
        public = json.loads((ROOT / "clients/web/assets/mac-summon/manifest.json").read_text())["items"]
        self.assertEqual(len(detailed), 16)
        self.assertEqual({item["code"] for item in public}, set(self.exporter["DEFAULT_CODES"]))
        for native, served in zip(detailed, public):
            self.assertEqual(native["code"], served["code"])
            self.assertEqual(native["native_view"], served["native_view"])
            self.assertEqual(native["native_card"], served["native_card"])
            self.assertEqual(native["native_view"]["field_of_view"], 30)
            self.assertFalse(native["native_view"]["orthographic"])
            self.assertEqual(native["native_view"]["camera_position"], {"x": 0, "y": 0, "z": -10})
            self.assertTrue(all(.001 <= scale <= .003 for scale in native["native_view"]["scale"]))
            self.assertTrue((ROOT / native["source_bundle_directory"]).is_dir())
        blue_eyes = next(item for item in public if item["code"] == 89631139)
        self.assertAlmostEqual(blue_eyes["native_view"]["scale"][0], .002)
        self.assertEqual(blue_eyes["native_card"]["atk"], 3000)
        for name in ("tex_NameBg_near", "tex_NameBg_far", "tex_StatusBg_near", "tex_StatusBg_far", "tex_IconLv", "tex_IconRank"):
            self.assertTrue((ROOT / f"clients/web/assets/mac-cutins/common/{name}.png").is_file())
        for attribute in (1, 2, 4, 8, 16, 32, 64):
            self.assertTrue((ROOT / f"clients/web/assets/mac-cutins/common/attribute-{attribute}.png").is_file())
        backgrounds = json.loads((ROOT / "clients/web/assets/mac-cutins/common/composition.json").read_text())["items"]
        self.assertEqual({item["attribute"] for item in backgrounds}, {1, 2, 4, 8, 16, 32, 64})
        self.assertTrue(all(item["sprite_scaler_fit_mode"] == 5 for item in backgrounds))
