"""Export installed wallpaper SkeletonGraphic bindings without guessing clips.

Consumes the original wallpaper inventory/PNG audit; writes a separate metadata
file for the catalog merger, never edits a running appearance manifest.
"""
import argparse
import hashlib
import json
from pathlib import Path, PureWindowsPath

import UnityPy


def export(inventory, output):
    report = json.loads(inventory.read_text())
    records, failures = [], []
    for item in report['records']:
        if not item.get('spine_atlas'):
            continue
        try:
            env = UnityPy.load(*item['resource_files'])
            objects = {obj.path_id: obj for obj in env.objects}
            def resolve(pointer):
                if pointer['m_FileID'] != 0:
                    raise ValueError('external binding requires explicit resolution')
                return objects[pointer['m_PathID']]
            trees = {obj.path_id: obj.read_typetree() for obj in env.objects
                     if obj.type.name in ('MonoBehaviour', 'RectTransform', 'GameObject')}
            transforms = {tree['m_GameObject']['m_PathID']: (path, tree)
                          for path, tree in trees.items() if 'm_AnchorMin' in tree}
            folder = output / str(item['id'])
            folder.mkdir(parents=True, exist_ok=True)
            files, layers = [], []
            def save(name, content):
                path = folder / name
                path.write_bytes(content)
                files.append({'name':name, 'path':str(path), 'bytes':len(content),
                              'sha256':hashlib.sha256(content).hexdigest()})
                return str(path)
            def text(obj):
                value = obj.read().m_Script
                return value if isinstance(value, bytes) else value.encode('utf-8')
            for path, graphic in trees.items():
                if 'startingAnimation' not in graphic or not graphic.get('m_Enabled'):
                    continue
                data_object = resolve(graphic['skeletonDataAsset'])
                data = trees[data_object.path_id]
                skeleton_object = resolve(data['skeletonJSON'])
                skeleton_bytes = text(skeleton_object)
                skeleton = json.loads(skeleton_bytes)
                # Editor-only paths are not needed by the browser runtime.
                # Keep original clips and atlas bindings, without publishing
                # a contributor's local filesystem layout.
                for key in ('audio', 'images'):
                    value = skeleton.get('skeleton', {}).get(key)
                    if isinstance(value, str) and (Path(value).is_absolute() or PureWindowsPath(value).is_absolute()):
                        skeleton['skeleton'].pop(key)
                skeleton_bytes = json.dumps(skeleton, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
                version = skeleton['skeleton']['spine']
                if not version.startswith('4.2.'):
                    raise ValueError('wallpaper requires a different Spine runtime: ' + version)
                animation = graphic['startingAnimation']
                if animation not in skeleton['animations']:
                    raise ValueError('native starting animation missing: ' + animation)
                atlases, pages = [], []
                for atlas_pointer in data['atlasAssets']:
                    atlas_object = resolve(atlas_pointer)
                    atlas = trees[atlas_object.path_id]
                    atlas_text = text(resolve(atlas['atlasFile']))
                    page_names = [line.strip() for line in atlas_text.decode('utf-8').splitlines()
                                  if line.strip().endswith('.png')]
                    if len(page_names) != len(atlas['materials']):
                        raise ValueError('atlas page/material count differs')
                    for page_name, material_pointer in zip(page_names, atlas['materials']):
                        if Path(page_name).name != page_name:
                            raise ValueError('unsafe atlas page name')
                        material_object = resolve(material_pointer)
                        material = material_object.read_typetree()
                        environments = dict(material['m_SavedProperties']['m_TexEnvs'])
                        texture_object = resolve(environments['_MainTex']['m_Texture'])
                        if texture_object.read().m_Name != Path(page_name).stem:
                            raise ValueError('atlas page differs from its original material texture')
                        image = next(image for image in item['images']
                                     if image.get('object_path_id') == texture_object.path_id
                                     and image.get('kind') == 'texture')
                        png = Path(image['path']).read_bytes()
                        if hashlib.sha256(png).hexdigest() != image['sha256']:
                            raise ValueError('native texture changed since its pixel audit')
                        png_path = save(page_name, png)
                        pages.append({'name':page_name, 'path':png_path, 'width':image['width'],
                                      'height':image['height'], 'source_texture_object':texture_object.path_id})
                    atlas_path = save(str(path) + '.atlas', atlas_text)
                    atlases.append({'path':atlas_path, 'native_atlas_object':atlas_object.path_id})
                chain, order, active = [], [], True
                transform_path, transform = transforms[graphic['m_GameObject']['m_PathID']]
                while True:
                    go = trees[transform['m_GameObject']['m_PathID']]
                    active = active and bool(go['m_IsActive'])
                    chain.insert(0, {'name':go['m_Name'], 'path_id':transform_path,
                                     'rect_transform':transform})
                    parent = transform['m_Father']['m_PathID']
                    if not parent:
                        break
                    parent_tree = trees[parent]
                    order.insert(0, [child['m_PathID'] for child in parent_tree['m_Children']].index(transform_path))
                    transform_path, transform = parent, parent_tree
                skeleton_path = save(str(path) + '.json', skeleton_bytes)
                layers.append({'native_graphic_object':path, 'transform_chain':chain,
                    'hierarchy_order':order, 'active_in_hierarchy':active,
                    'json':skeleton_path, 'atlases':atlases, 'atlas_pages':pages,
                    'spine_version':version, 'animation':animation,
                    'skeleton_scale':data['scale'], 'native_graphic':graphic,
                    'native_skeleton_data':data,
                    'source_bundle':item['resource_files'][0]})
            if not layers:
                raise ValueError('no enabled original SkeletonGraphic binding')
            records.append({'id':str(item['id']), 'native_spine_layers':layers, 'files':files})
        except Exception as error:
            failures.append({'id':item['id'], 'error':str(error)})
    result = {'items':records, 'failures':failures,
              'summary':{'items':len(records), 'layers':sum(len(r['native_spine_layers']) for r in records),
                         'files':sum(len(r['files']) for r in records),
                         'bytes':sum(f['bytes'] for r in records for f in r['files'])}}
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--metadata', type=Path, required=True)
    args = parser.parse_args()
    result = export(args.inventory, args.output)
    args.metadata.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps({'summary':result['summary'], 'failures':result['failures']}))
    raise SystemExit(bool(result['failures']))
