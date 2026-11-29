"""Sleeve exports follow the native material and preserve merged catalogs."""
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

from PIL import Image


def exporter():
    path = Path(__file__).resolve().parents[3] / 'tools/web/export_client_assets.py'
    spec = importlib.util.spec_from_file_location('_appearance_export_test', path)
    module = importlib.util.module_from_spec(spec)
    # Native bundles are represented below; loading this test never requires
    # UnityPy or the installed game client.
    with patch.dict('sys.modules', {'UnityPy': NS(load=Mock())}):
        spec.loader.exec_module(module)
    return module


def native_scene(directory, textures, materials):
    files, readers, by_name = {}, [], {}
    for index, (name, image) in enumerate(textures, 1):
        bundle = NS(name=name)
        files[str(directory / name)] = bundle
        reader = NS(type=NS(name='Texture2D'), path_id=index,
                    assets_file=NS(parent=bundle))
        texture = NS(m_Name=name, m_Width=image.width, m_Height=image.height,
                     image=image, object_reader=reader)
        reader.read = lambda texture=texture: texture
        by_name[name] = texture
        readers.append(reader)
    for name, bindings in materials:
        properties = []
        for key, target in bindings:
            if isinstance(target, Exception):
                def read(error=target):
                    raise error
                reference = NS(m_PathID=1, read=read)
            elif target is None:
                reference = NS(m_PathID=0)
            else:
                texture = by_name[target]
                reference = NS(m_PathID=texture.object_reader.path_id,
                               read=lambda texture=texture: texture)
            properties.append((key, NS(m_Texture=reference)))
        material = NS(m_Name=name, m_SavedProperties=NS(m_TexEnvs=properties))
        readers.append(NS(type=NS(name='Material'), read=lambda material=material: material))
    return NS(objects=readers, files=files)


class AppearanceExportTests(unittest.TestCase):
    def setUp(self):
        self.tool = exporter()
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.assets = self.root / 'web/assets'
        self.master = self.root / 'native'
        self.bundles = self.root / 'native-icons'
        self.bundles.mkdir()
        (self.master / 'Protector').mkdir(parents=True)
        self.patches = [patch.object(self.tool, name, value) for name, value in
                        [('ROOT', self.root), ('MASTER', self.master),
                         ('BUNDLES', self.bundles), ('ASSETS', self.assets)]]
        for override in self.patches:
            override.start()
        self.addCleanup(self.temp.cleanup)
        for override in self.patches:
            self.addCleanup(override.stop)

    def scene(self, code, textures, materials):
        directory = self.master / 'Protector' / str(code)
        directory.mkdir(exist_ok=True)
        env = native_scene(directory, textures, materials)
        self.tool.UnityPy.load.return_value = env
        return directory

    def manifest(self, items):
        path = self.assets / 'mac-appearance/manifest.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({'schema': 1, 'items': items}))
        return path

    def test_main_texture_wins_over_larger_mask_and_name_order(self):
        main = Image.new('RGBA', (16, 32), (21, 94, 170, 255))
        directory = self.scene(1070101,
            [('ProtectorIcon1070101_1', main),
             ('ProtectorIcon1070101_2', Image.new('RGBA', (64, 64), 'gray')),
             ('ProtectorIcon1070101_mask', Image.new('RGBA', (128, 128), 'black'))],
            [('PMat', [('_MainTex', 'ProtectorIcon1070101_1'),
                       ('_MaskTex', 'ProtectorIcon1070101_2')])])
        bundle, name, image = self.tool.native_sleeve_image(directory)
        self.assertEqual(bundle, directory / 'ProtectorIcon1070101_1')
        self.assertEqual(name, 'ProtectorIcon1070101_1')
        self.assertEqual(image.size, main.size)
        self.assertEqual(image.getpixel((0, 0)), main.getpixel((0, 0)))

    def test_ordinary_texture_and_duplicate_native_references_keep_one_main_image(self):
        name = 'ProtectorIcon1070001'
        directory = self.scene(1070001, [(name, Image.new('RGBA', (8, 16), 'blue'))],
            [('PMat', [('_MainTex', name)]), ('PMat', [('_MainTex', name)])])
        bundle, actual_name, image = self.tool.native_sleeve_image(directory)
        self.assertEqual((bundle, actual_name, image.size), (directory / name, name, (8, 16)))

    def test_missing_ambiguous_and_unreadable_main_texture_never_fall_back_to_mask(self):
        textures = [('first', Image.new('RGBA', (8, 16), 'red')),
                    ('mask', Image.new('RGBA', (64, 64), 'gray'))]
        cases = [
            [('PMat', [('_MaskTex', 'mask')])],
            [('PMat', [('_MainTex', None), ('_MaskTex', 'mask')])],
            [('UnrelatedMaterial', [('_MainTex', 'first')])],
            [('PMat', [('_MainTex', 'first')]), ('PMat', [('_MainTex', 'mask')])],
            [('PMat', [('_MainTex', ValueError('broken external texture')), ('_MaskTex', 'mask')])],
        ]
        for index, materials in enumerate(cases):
            with self.subTest(materials=materials):
                directory = self.scene(1079000 + index, textures, materials)
                with self.assertRaises(ValueError):
                    self.tool.native_sleeve_image(directory)

    def test_targeted_export_preserves_other_entries_and_merged_metadata(self):
        target = {'category': 'sleeve', 'id': 1070068, 'name': 'old',
                  'path': 'assets/mac-appearance/sleeve/thumb/1070068.png',
                  'preview_path': 'assets/mac-appearance/sleeve/old.png',
                  'preview_sha256': 'obsolete', 'object_name': 'old mask',
                  'preview_unavailable': True, 'preview_unavailable_reason': 'old placeholder',
                  'model_path': 'sleeve/native.json', 'native_material': {'shader': 'PMat'},
                  'custom_future_field': {'keep': [1, 2]}}
        other = {'category': 'wallpaper', 'id': 1, 'path': 'wallpaper/1.png',
                 'rendering_kind': 'native-ui-sprite-layers', 'native_ui_layers': [{'enabled': True}]}
        sibling = {'category': 'sleeve', 'id': 1070001, 'path': 'sleeve/1070001.png', 'sha256': 'untouched'}
        manifest = self.manifest([other, target, sibling])
        name = 'ProtectorIcon1070068'
        main = Image.new('RGBA', (16, 32), (1, 90, 220, 255))
        directory = self.scene(1070068, [(name, main)], [('PMat', [('_MainTex', name)])])
        with patch.object(self.tool, 'item_text', return_value={1070068: 'native text'}):
            self.tool.export_appearance(appearance_ids={1070068})
        items = json.loads(manifest.read_text())['items']
        by_key = {(item['category'], item['id']): item for item in items}
        self.assertEqual(by_key[('wallpaper', 1)], other)
        self.assertEqual(by_key[('sleeve', 1070001)], sibling)
        updated = by_key[('sleeve', 1070068)]
        for key in ['model_path', 'native_material', 'custom_future_field']:
            self.assertEqual(updated[key], target[key])
        self.assertNotIn('preview_path', updated)
        self.assertNotIn('preview_sha256', updated)
        self.assertNotIn('preview_unavailable', updated)
        self.assertNotIn('preview_unavailable_reason', updated)
        self.assertEqual(updated['object_name'], name)
        self.assertEqual(updated['source_bundle'], str((directory / name).relative_to(self.root)))
        output = self.assets.parent / updated['path']
        self.assertEqual(updated['sha256'], self.tool.sha(output))
        with Image.open(output) as image:
            self.assertEqual(image.size, main.size)
            self.assertEqual(image.getpixel((0, 0)), main.getpixel((0, 0)))

    def test_native_placeholder_retains_compatible_resource_with_unavailable_preview_metadata(self):
        manifest = self.manifest([{'category': 'sleeve', 'id': 1075007,
                                  'path': 'sleeve/1075007.png',
                                  'model_path': 'sleeve/native.json'}])
        name = 'ProtectorIcon1075007'
        original = Image.new('RGBA', (4, 4), (0, 0, 0, 255))
        self.scene(1075007, [(name, original)], [('PMat', [('_MainTex', name)])])
        with patch.object(self.tool, 'item_text', return_value={1075007: 'native placeholder'}):
            self.tool.export_appearance(appearance_ids={1075007})
        items = json.loads(manifest.read_text())['items']
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual((item['category'], item['id']), ('sleeve', 1075007))
        self.assertEqual(item['model_path'], 'sleeve/native.json')
        self.assertTrue(item['preview_unavailable'])
        self.assertEqual(item['preview_unavailable_reason'], '原生卡套图像尚未提供，暂不能预览或选用。')
        resource = self.assets.parent / item['path']
        self.assertEqual(item['sha256'], self.tool.sha(resource))
        with Image.open(resource) as image:
            self.assertEqual(image.size, (4, 4))
            self.assertEqual(image.tobytes(), original.tobytes())

    def test_targeted_thumbnails_refresh_native_preview_without_rewriting_other_items(self):
        original = self.assets / 'mac-appearance/sleeve/1070068.png'
        original.parent.mkdir(parents=True)
        Image.new('RGBA', (512, 1024), (5, 90, 185, 255)).save(original)
        target = {'category': 'sleeve', 'id': 1070068, 'path': str(original.relative_to(self.assets.parent)),
                  'sha256': self.tool.sha(original), 'model_path': 'sleeve/native.json',
                  'native_material': {'shader': 'PMat'}}
        # This unrelated image is deliberately absent: targeted work must not
        # read or rewrite entries owned by another export stage.
        other = {'category': 'mate', 'id': 1003001, 'path': 'mate/unavailable.png',
                 'model_path': 'mate/native.json', 'native_transform': {'scale': 0.1}}
        manifest = self.manifest([target, other])
        self.tool.appearance_thumbnails(appearance_ids={1070068})
        items = json.loads(manifest.read_text())['items']
        updated = next(item for item in items if item['category'] == 'sleeve')
        self.assertEqual(next(item for item in items if item['category'] == 'mate'), other)
        self.assertEqual(updated['model_path'], target['model_path'])
        self.assertEqual(updated['native_material'], target['native_material'])
        self.assertEqual(updated['preview_path'], target['path'])
        self.assertEqual(updated['preview_sha256'], self.tool.sha(original))
        thumbnail = self.assets.parent / updated['path']
        self.assertEqual(thumbnail, self.assets / 'mac-appearance/sleeve/thumb/1070068.png')
        self.assertEqual(updated['sha256'], self.tool.sha(thumbnail))
        self.assertEqual((updated['width'], updated['height']), (128, 256))
        with Image.open(thumbnail) as image:
            self.assertEqual(image.size, (128, 256))


if __name__ == '__main__':
    unittest.main()
