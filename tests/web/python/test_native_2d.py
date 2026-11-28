"""Native wallpaper capability and safe layer routes, independent of pixels."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from services.game.appearance import AppearanceCatalog
from services.game.client_settings import SettingsResources


class Native2dTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'wallpaper').mkdir()
        for name in ('1.png', '2.png', 'sprite.png'):
            (self.root / 'wallpaper' / name).write_bytes(b'native pixels')
        reference = {'reference_resolution': [1920, 1080], 'match_width_or_height': 1,
                     'native_container_transform': {'m_SizeDelta': {'x': 1920, 'y': 1080}}}
        self.layer = {'sprite_path': 'wallpaper/sprite.png', 'enabled': True, 'active_in_hierarchy': True,
                      'native_color': {'r': 1, 'g': 1, 'b': 1, 'a': .75}, 'hierarchy_order': [0, 1],
                      'native_sprite': {'rect': [2048, 1304], 'raw_size': [2018, 1302], 'texture_rect_offset': [0, 2]},
                      'transform_chain': [{'rect_transform': {'m_AnchoredPosition': {'x': -170, 'y': 80}}}]}
        self.entries = [
            {'category': 'wallpaper', 'id': 1, 'name': 'Original', 'path': 'wallpaper/1.png',
             'rendering_kind': 'native-ui-sprite-layers', 'background_supported': True,
             'native_ui_layers': [self.layer], 'native_reference_canvas': reference},
            {'category': 'wallpaper', 'id': 2, 'name': 'coming soon', 'path': 'wallpaper/2.png',
             'rendering_kind': 'spine-atlas', 'background_supported': False,
             'native_ui_layers': [self.layer], 'native_reference_canvas': reference}]
        self.reload()

    def tearDown(self):
        self.temp.cleanup()

    def reload(self):
        (self.root / 'manifest.json').write_text(json.dumps({'schema': 1, 'items': self.entries}))
        self.catalog = AppearanceCatalog({'appearance_dir': str(self.root), 'client_dir': str(self.root / 'none')})
        self.settings = SettingsResources({'client_dir': str(self.root), 'locale': 'zh-CN'}, object(), self.catalog)

    def test_registered_original_layers_keep_geometry_color_and_safe_routes(self):
        static = self.catalog.resolve({'wallpaper': '1'})['wallpaper']
        self.assertTrue(static['background_supported'])
        layer = static['native_ui_layers'][0]
        self.assertEqual(layer['color']['a'], .75)
        self.assertEqual(layer['native_sprite']['raw_size'], [2018, 1302])
        self.assertEqual(layer['transform_chain'], self.layer['transform_chain'])
        self.assertEqual(self.catalog.asset(layer['image']), (self.root / 'wallpaper/sprite.png').resolve())
        self.assertNotIn('sprite_path', layer)
        layer['transform_chain'].clear()
        self.assertTrue(self.catalog.resolve({'wallpaper': '1'})['wallpaper']['native_ui_layers'][0]['transform_chain'])
        self.assertEqual(self.catalog.resolve({'wallpaper': '0'}), {})

    def test_spine_atlas_is_available_as_icon_but_not_as_layer_or_new_background(self):
        spine = self.catalog.resolve({'wallpaper': '2'})['wallpaper']
        self.assertFalse(spine['background_supported'])
        self.assertEqual(spine['native_ui_layers'], [])
        self.assertEqual(spine['name'], '名称未提供（2）')
        self.assertIsNotNone(self.catalog.asset(spine['image']))
        self.assertEqual([item['id'] for item in self.settings.public()['backgrounds']], ['0', 'custom'])
        with self.assertRaisesRegex(ValueError, '找不到此背景资源'):
            self.settings.validate({'Background': 'wallpaper:2'})
        with self.assertRaisesRegex(ValueError, '不支持'):
            self.settings.validate_global({'wallpaper': '2'})
        self.assertEqual(self.settings.clean_saved({'Background': 'wallpaper:2'})['Background'], '0')
        self.assertEqual(self.settings.validate_global({'wallpaper': '0'}), {'wallpaper': '0'})

    def test_missing_or_escaped_optional_layer_disables_the_whole_background(self):
        for path in ('../private.png', '/private.png', 'wallpaper/missing.png'):
            self.entries[0]['native_ui_layers'] = [copy.deepcopy(self.layer), {**self.layer, 'sprite_path': path}]
            self.reload()
            static = self.catalog.resolve({'wallpaper': '1'})['wallpaper']
            self.assertFalse(static['background_supported'])
            self.assertEqual(len(static['native_ui_layers']), 1)
            self.assertIsNone(self.catalog.asset('/appearance/wallpaper/1-layer-1.png'))

    def test_complete_spine_binding_exposes_original_json_atlas_pages_and_frozen_pose(self):
        (self.root / 'wallpaper/source.json').write_text(json.dumps({'skeleton': {'spine': '4.2.40'}, 'animations': {'idle': {}}}))
        (self.root / 'wallpaper/source.atlas').write_text('native-page.png\nsize: 4096,4096\n')
        entry = self.entries[1]
        entry.update(rendering_kind='native-spine-layers', background_supported=True,
            native_spine_layers=[{'json_path': 'wallpaper/source.json', 'atlas_path': 'wallpaper/source.atlas',
                'atlas_pages': [{'name': 'native-page.png', 'path': 'wallpaper/sprite.png', 'width': 2048, 'height': 2048, 'atlas_size': [4096,4096]}],
                'transform_chain': self.layer['transform_chain'], 'spine_version': '4.2.40', 'animation': 'idle',
                'skeleton_scale': .01, 'renderer_scale': 100, 'time_scale': 0, 'animation_time': 0}])
        self.reload()
        wallpaper = self.catalog.resolve({'wallpaper': '2'})['wallpaper']
        self.assertTrue(wallpaper['background_supported'])
        spine = wallpaper['native_spine_layers'][0]
        self.assertEqual(spine['time_scale'], 0)
        self.assertEqual(spine['animation_time'], 0)
        self.assertEqual(spine['atlas_pages'][0]['atlas_size'], [4096,4096])
        self.assertEqual(spine['atlas_pages'][0]['width'], 2048)
        for key in ('json', 'atlas'):
            self.assertIsNotNone(self.catalog.asset(spine[key]))
        self.assertIsNotNone(self.catalog.asset(spine['atlas_pages'][0]['image']))
        self.assertNotIn('json_path', spine)
        entry['native_spine_layers'][0]['atlas_pages'][0]['path'] = '../private.png'
        self.reload()
        self.assertFalse(self.catalog.resolve({'wallpaper': '2'})['wallpaper']['background_supported'])


if __name__ == '__main__':
    unittest.main()
