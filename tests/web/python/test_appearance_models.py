"""The appearance adapter exports only genuine, local, ID-matched previews."""
import json
import hashlib
import os
import time
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit
from services.game.appearance import AppearanceCatalog

class AppearanceModelTests(unittest.TestCase):
    def adapter(self, directory, model=None, model_path='mate/model.json'):
        root=Path(directory)
        (root/'mate').mkdir(exist_ok=True)
        (root/'mate/1.png').write_bytes(b'original pixels')
        (root/'mate/texture.png').write_bytes(b'original texture')
        if model is not None: (root/'mate/model.json').write_text(json.dumps(model))
        (root/'manifest.json').write_text(json.dumps({'items':[{'category':'mate','id':'1','path':'mate/1.png','model_path':model_path}]}))
        return AppearanceCatalog({'appearance_dir':str(root),'client_dir':str(root/'none')})

    def test_public_refreshes_in_place_texture_versions_without_reloading_the_catalog(self):
        with tempfile.TemporaryDirectory() as directory:
            adapter = self.adapter(directory, {'schema': 1, 'id': '1', 'meshes': [],
                'materials': [{'textures': {'color': {'path': 'mate/texture.png'}}}]})
            first = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            texture = Path(directory) / 'mate/texture.png'
            before = texture.stat()
            updated = b'replaced texture'
            self.assertEqual(len(updated), before.st_size)
            texture.write_bytes(updated)
            os.utime(texture, ns=(before.st_atime_ns, before.st_mtime_ns))
            second = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            old_url = first['model_textures']['mate/texture.png']
            new_url = second['model_textures']['mate/texture.png']
            self.assertNotEqual(old_url, new_url)
            self.assertEqual(urlsplit(new_url).query, 'v=' + hashlib.sha256(updated).hexdigest())
            self.assertNotIn(old_url, adapter._assets)
            self.assertEqual(adapter.asset(new_url), texture.resolve())
            # Certify the stable write window once, then keep large resources
            # from being re-read on subsequent unchanged public GETs.
            with patch('time.time_ns', return_value=time.time_ns() + 3_000_000_000):
                adapter.public()
                with patch.object(Path, 'open', side_effect=AssertionError('Unchanged asset was rehashed')):
                    self.assertEqual(adapter.public()['categories'], adapter.public()['categories'])

    def test_same_stat_write_is_detected_by_a_public_refresh_after_the_write_window(self):
        with tempfile.TemporaryDirectory() as directory:
            adapter = self.adapter(directory, {'schema': 1, 'id': '1', 'meshes': [],
                'materials': [{'textures': {'color': {'path': 'mate/texture.png'}}}]})
            first = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            texture = (Path(directory) / 'mate/texture.png').resolve()
            frozen = texture.stat()
            original_stat = Path.stat
            def stat(target, *args, **kwargs):
                return frozen if target == texture else original_stat(target, *args, **kwargs)
            replacement = b'replaced texture'
            self.assertEqual(len(replacement), frozen.st_size)
            texture.write_bytes(replacement)
            with patch.object(Path, 'stat', new=stat), \
                    patch('time.time_ns', return_value=frozen.st_ctime_ns + 3_000_000_000):
                second = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            old_url = first['model_textures']['mate/texture.png']
            new_url = second['model_textures']['mate/texture.png']
            self.assertNotEqual(old_url, new_url)
            self.assertEqual(urlsplit(new_url).query, 'v=' + hashlib.sha256(replacement).hexdigest())

    def test_public_refreshes_existing_model_revision_from_registered_replacement_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            model = {'schema': 1, 'id': '1', 'meshes': []}
            adapter = self.adapter(directory, model)
            first = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            model['meshes'] = [{'positions': [0, 0, 0], 'indices': [0]}]
            path = Path(directory) / 'mate/model.json'
            path.write_text(json.dumps(model))
            second = next(category for category in adapter.public()['categories'] if category['id'] == 'mate')['items'][0]
            self.assertEqual(set(first), set(second))
            self.assertEqual(first['model'], second['model'])
            self.assertNotEqual(first['model_revision'], second['model_revision'])
            self.assertEqual(second['model_revision'], hashlib.sha256(path.read_bytes()).hexdigest())

    def test_model_and_texture_urls_resolve_within_custom_adapter_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            adapter=self.adapter(directory,{'schema':1,'id':'1','meshes':[{}],'animation_support':'static','materials':[{'textures':{'color':{'path':'mate/texture.png'},'normal':{'path':'../escaped.png'}}}]})
            mate=next(c for c in adapter.public()['categories'] if c['id']=='mate')['items'][0]
            self.assertEqual(mate['model'],'/appearance/mate/1-model.json')
            self.assertEqual(mate['animation_support'],'static')
            self.assertEqual(mate['model_revision'],hashlib.sha256((Path(directory)/'mate/model.json').read_bytes()).hexdigest())
            self.assertEqual(mate['model_textures'],{'mate/texture.png':'/appearance/mate/1-texture-0.png?v='+hashlib.sha256(b'original texture').hexdigest()})
            self.assertEqual(adapter.asset(mate['model']),(Path(directory)/'mate/model.json').resolve())
            self.assertEqual(adapter.asset(mate['model_textures']['mate/texture.png']),(Path(directory)/'mate/texture.png').resolve())
            self.assertIsNone(adapter.asset('/appearance/mate/1-texture-1.png'))

    def test_cache_versions_follow_actual_media_bytes_even_with_stale_manifest_hashes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'protector').mkdir()
            files={'path':('protector/1.png',b'old thumbnail'),
                   'preview_path':('protector/preview.png',b'old preview'),
                   'audio_path':('protector/voice.ogg',b'old voice')}
            for path,content in files.values(): (root/path).write_bytes(content)
            (root/'manifest.json').write_text(json.dumps({'items':[{'category':'protector','id':1,
                **{key:path for key,(path,_) in files.items()},'sha256':'stale','preview_sha256':'stale'}]}))
            config={'appearance_dir':directory,'client_dir':str(root/'none')}
            adapter=AppearanceCatalog(config);first=adapter.resolve({'protector':'1'})['protector']
            stable=AppearanceCatalog(config).resolve({'protector':'1'})['protector']
            self.assertEqual(first,stable)
            for key,file_key in [('image','path'),('preview','preview_path'),('audio','audio_path')]:
                path,content=files[file_key]
                self.assertEqual(urlsplit(first[key]).query,'v='+hashlib.sha256(content).hexdigest())
                self.assertEqual(adapter.asset(first[key]),(root/path).resolve())
                self.assertEqual(adapter.asset(urlsplit(first[key]).path),(root/path).resolve())
                (root/path).write_bytes(content.replace(b'old',b'new'))
            upgraded=AppearanceCatalog(config);second=upgraded.resolve({'protector':'1'})['protector']
            for key,file_key in [('image','path'),('preview','preview_path'),('audio','audio_path')]:
                path,content=files[file_key]
                self.assertNotEqual(first[key],second[key])
                self.assertEqual(urlsplit(first[key]).path,urlsplit(second[key]).path)
                self.assertEqual(urlsplit(second[key]).query,'v='+hashlib.sha256(content.replace(b'old',b'new')).hexdigest())
                self.assertEqual(upgraded.asset(second[key]),(root/path).resolve())
            self.assertNotIn(directory,json.dumps(upgraded.public()))
            for route in ['/appearance/../private.png?v=123','/appearance/protector/2.png?v=123',
                          'https://example.com'+second['image'],'//example.com'+second['image']]:
                self.assertIsNone(upgraded.asset(route))

    def test_dynamic_additions_are_versioned_and_invalid_duplicates_cannot_change_availability(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'protector').mkdir()
            path=root/'protector/1.png';path.write_bytes(b'original pixels')
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            before=adapter.resolve({'protector':'1'})['protector']
            adapter.add_entry({'category':'sleeve','id':1,'path':'../private.png','preview_unavailable':True})
            self.assertEqual(adapter.resolve({'protector':'1'})['protector'],before)
            preview=root/'protector/preview.png';preview.write_bytes(b'new preview')
            adapter.add_entry({'category':'sleeve','id':1,'path':'protector/1.png','preview_path':'protector/preview.png','preview_unavailable':True})
            item=adapter.resolve({'protector':'1'})['protector']
            self.assertTrue(item['preview_unavailable']);self.assertEqual(adapter.defaults()['protector'],'0')
            self.assertEqual(urlsplit(item['preview']).query,'v='+hashlib.sha256(b'new preview').hexdigest())
            self.assertEqual(adapter.asset(item['preview']),preview.resolve())

    def test_model_revision_changes_with_the_actual_registered_file_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            model={'schema':1,'id':'1','meshes':[{}],'materials':[]}
            first=self.adapter(directory,model).resolve({'mate':'1'})['mate']['model_revision']
            path=Path(directory)/'mate/model.json'
            path.write_text(json.dumps(model)+'\n')
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(Path(directory)/'none')})
            second=adapter.resolve({'mate':'1'})['mate']['model_revision']
            self.assertNotEqual(first,second)
            self.assertEqual(second,hashlib.sha256(path.read_bytes()).hexdigest())

    def test_wrong_identity_broken_and_escaped_models_do_not_remove_the_item(self):
        for model,path in [({'schema':1,'id':'2','meshes':[]},'mate/model.json'),({'schema':2,'id':'1','meshes':[]},'mate/model.json'),(None,'../model.json')]:
            with tempfile.TemporaryDirectory() as directory:
                mate=next(c for c in self.adapter(directory,model,path).public()['categories'] if c['id']=='mate')['items'][0]
                self.assertEqual(mate['id'],'1');self.assertNotIn('model',mate)

    def test_same_as_field_is_native_only_for_grave_and_stand(self):
        with tempfile.TemporaryDirectory() as directory:
            adapter=self.adapter(directory)
            self.assertTrue(adapter.valid('grave','8888'));self.assertTrue(adapter.valid('stand','8888'))
            for category in ('mate','face','wallpaper','field'): self.assertFalse(adapter.valid(category,'8888'))

    def test_unready_sleeves_remain_public_and_valid_without_becoming_the_default(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'sleeve').mkdir()
            entries = []
            for item_id in ('1', '2'):
                (root / 'sleeve' / f'{item_id}.png').write_bytes(b'native pixels')
                entries.append({'category': 'sleeve', 'id': item_id, 'path': f'sleeve/{item_id}.png'})
            entries[0].update(preview_unavailable=True,
                              preview_unavailable_reason='原生卡套图像尚未提供，暂不能预览或选用。')
            (root / 'manifest.json').write_text(json.dumps({'items': entries}))
            adapter = AppearanceCatalog({'appearance_dir': directory, 'client_dir': str(root / 'none')})
            public = next(category for category in adapter.public()['categories'] if category['id'] == 'protector')
            self.assertEqual([item['id'] for item in public['items']], ['1', '2'])
            self.assertTrue(public['items'][0]['preview_unavailable'])
            self.assertIn('图像尚未提供', public['items'][0]['preview_unavailable_reason'])
            self.assertTrue(adapter.valid('protector', '1'))
            self.assertTrue(adapter.resolve({'protector': '1'})['protector']['preview_unavailable'])
            self.assertEqual(adapter.defaults()['protector'], '2')
            self.assertEqual(adapter.resolve({'protector': '0'})['protector']['id'], '2')
            self.assertEqual(adapter.asset(public['items'][0]['image']), (root / 'sleeve/1.png').resolve())
            public['items'][0]['preview_unavailable'] = False
            self.assertTrue(adapter.resolve({'protector': '1'})['protector']['preview_unavailable'])

    def test_zero_field_and_grave_keep_default_meaning_after_their_catalogs_are_populated(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);entries=[]
            for category,identifiers in [('field',[1090002,1090001]),('grave',[1100002,1100001]),('stand',[1110001]),('mate',[1003003])]:
                (root/category).mkdir()
                for identifier in identifiers:
                    path=root/category/f'{identifier}.png';path.write_bytes(b'original icon')
                    entries.append({'category':category,'id':identifier,'path':str(path.relative_to(root))})
            (root/'manifest.json').write_text(json.dumps({'items':entries}))
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            for category in ('field','grave','stand','mate'): self.assertTrue(adapter.valid(category,'0'))
            resolved=adapter.resolve({'field':'0','grave':'0','stand':'0','mate':'0'})
            self.assertEqual({category:item['id'] for category,item in resolved.items()},{'field':'1090001','grave':'1100001'})
            self.assertEqual(adapter.resolve({'field':'1090002','grave':'0'})['grave']['id'],'1100001')
            self.assertNotIn('grave',adapter.resolve({'field':'1090002','grave':'8888'}))
            resolved['field']['name']='changed preview'
            self.assertNotEqual(adapter.resolve({'field':'0'})['field']['name'],'changed preview')

    def test_registering_case_icons_keeps_existing_zero_as_default_instead_of_invalid(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'case').mkdir();entries=[]
            for identifier in (1080002,1080001):
                path=root/'case'/f'{identifier}.png';path.write_bytes(b'original case icon')
                entries.append({'category':'case','id':identifier,'path':str(path.relative_to(root))})
            (root/'manifest.json').write_text(json.dumps({'items':entries}))
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            self.assertTrue(adapter.valid('case','0'))
            self.assertEqual(adapter.resolve({'case':'0'})['case']['id'],'1080001')
            self.assertFalse(adapter.valid('case','8888'))

    def test_mates_keep_native_interleaved_order_and_other_categories_keep_numeric_order(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            entries=[]
            for category,identifiers in [('mate',[1003001,1003101,1003002]),('avatar',[1010009,1010002])]:
                (root/category).mkdir()
                for identifier in identifiers:
                    path=root/category/f'{identifier}.png'
                    path.write_bytes(b'original icon')
                    entries.append({'category':category,'id':identifier,'path':str(path.relative_to(root))})
            (root/'manifest.json').write_text(json.dumps({'items':entries}))
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            public=adapter.public()
            categories={entry['id']:entry['items'] for entry in public['categories']}
            self.assertEqual([item['id'] for item in categories['mate']],['1003001','1003101','1003002'])
            self.assertEqual([item['id'] for item in categories['face']],['1010002','1010009'])
            self.assertEqual(public['defaults']['mate'],'1003001')

    def test_premium_forms_are_separate_but_still_resolve_and_serve_native_assets(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'mate').mkdir()
            entries=[]
            for identifier,base_id in [(1003001,None),(1003101,1003001),(1003002,None),(1003102,1003002)]:
                path=root/'mate'/f'{identifier}.png';path.write_bytes(b'original icon')
                entry={'category':'mate','id':identifier,'path':str(path.relative_to(root))}
                if base_id is not None: entry.update(premium_variant=True,premium_base_id=base_id)
                entries.append(entry)
            model=root/'mate/1003101.json'
            model.write_text(json.dumps({'schema':1,'id':1003101,'meshes':[{}],'materials':[],'animation_support':'static'}))
            entries[1]['model_path']='mate/1003101.json'
            (root/'manifest.json').write_text(json.dumps({'items':entries}))
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            public=adapter.public()
            mate=next(entry for entry in public['categories'] if entry['id']=='mate')
            self.assertEqual([item['id'] for item in mate['items']],['1003001','1003002'])
            self.assertEqual([item['id'] for item in mate['variants']],['1003101','1003102'])
            for other in public['categories']:
                if other['id']!='mate': self.assertNotIn('variants',other)
            self.assertTrue(adapter.valid('mate','1003101'))
            resolved=adapter.resolve({'mate':'1003101'})['mate']
            self.assertTrue(resolved['premium_variant'])
            self.assertEqual(resolved['premium_base_id'],1003001)
            self.assertEqual(adapter.asset(resolved['image']),(root/'mate/1003101.png').resolve())
            self.assertEqual(adapter.asset(resolved['model']),model.resolve())
            mate['variants'][0]['premium_base_id']=0
            self.assertEqual(adapter.resolve({'mate':'1003101'})['mate']['premium_base_id'],1003001)

    def test_mate_manifest_prevents_stale_unavailable_icons_from_being_registered(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            adapter=self.adapter(directory)
            (root/'mate/1000004.png').write_bytes(b'old not-ready export')
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
            mate=next(entry for entry in adapter.public()['categories'] if entry['id']=='mate')
            self.assertEqual([item['id'] for item in mate['items']],['1'])
            self.assertFalse(adapter.valid('mate','1000004'))
            self.assertEqual(adapter.resolve({'mate':'1000004'}),{})
            self.assertIsNone(adapter.asset('/appearance/mate/1000004.png'))

    def test_flat_mate_export_remains_available_without_a_mate_manifest(self):
        for with_manifest in (False,True):
            with tempfile.TemporaryDirectory() as directory:
                root=Path(directory);(root/'mate').mkdir()
                for identifier in (1000001,1000002): (root/'mate'/f'{identifier}.png').write_bytes(b'flat icon')
                if with_manifest: (root/'manifest.json').write_text(json.dumps({'items':[]}))
                adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
                mate=next(entry for entry in adapter.public()['categories'] if entry['id']=='mate')
                self.assertEqual([item['id'] for item in mate['items']],['1000001','1000002'])
                self.assertEqual(mate['variants'],[])
                self.assertTrue(adapter.valid('mate','1000002'))

    def test_invalid_premium_metadata_does_not_hide_an_ordinary_mate(self):
        for metadata in [{'premium_variant':'true','premium_base_id':2},
                         {'premium_variant':True,'premium_base_id':True},
                         {'premium_variant':True,'premium_base_id':'2'},
                         {'premium_variant':True,'premium_base_id':1},
                         {'premium_variant':True,'premium_base_id':0}]:
            with tempfile.TemporaryDirectory() as directory:
                root=Path(directory);adapter=self.adapter(directory)
                manifest=json.loads((root/'manifest.json').read_text())
                manifest['items'][0].update(metadata)
                (root/'manifest.json').write_text(json.dumps(manifest))
                adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')})
                mate=next(entry for entry in adapter.public()['categories'] if entry['id']=='mate')
                self.assertEqual([item['id'] for item in mate['items']],['1'])
                self.assertEqual(mate['variants'],[])
                self.assertNotIn('premium_variant',mate['items'][0])

    def test_authored_field_sides_and_inherited_attachments_have_distinct_local_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'field').mkdir();(root/'field/1.png').write_bytes(b'original preview')
            for name,identifier in [('near',1),('far',1),('grave',2)]:
                (root/f'field/{name}.json').write_text(json.dumps({'schema':1,'id':identifier,'meshes':[{}],'materials':[]}))
            (root/'manifest.json').write_text(json.dumps({'items':[{'category':'field','id':1,'path':'field/1.png','side_models':{'near':{'model_path':'field/near.json'},'far':{'model_path':'field/far.json'}},'field_attachments':{'grave':{'id':2,'side_models':{'near':{'model_path':'field/grave.json'}}}}}]}))
            adapter=AppearanceCatalog({'appearance_dir':directory,'client_dir':str(root/'none')});field=adapter.resolve({'field':'1'})['field']
            self.assertEqual(field['side_models']['near']['model'],'/appearance/field/1-near-model.json')
            self.assertEqual(field['side_models']['far']['model'],'/appearance/field/1-far-model.json')
            inherited=field['field_attachments']['grave']['side_models']['near']['model']
            self.assertEqual(inherited,'/appearance/field/1-grave-near-model.json')
            self.assertEqual(adapter.asset(inherited),(root/'field/grave.json').resolve())

if __name__=='__main__': unittest.main()
