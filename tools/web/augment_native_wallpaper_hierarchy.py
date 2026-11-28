"""Attach original RectTransform ancestry and sibling order to an image audit.

This reads installed Unity bundles only; it neither composites nor re-exports
pixels. The separate output can be merged with the original image audit.
"""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time

import UnityPy

from shared.paths import ROOT


def hierarchy(transform):
    chain, seen = [], set()
    while transform is not None:
        reader = transform.object_reader
        key = (reader.assets_file.name, reader.path_id)
        if key in seen:
            raise ValueError('RectTransform hierarchy contains a cycle')
        seen.add(key)
        tree = reader.read_typetree()
        go = transform.m_GameObject.read()
        parent = transform.m_Father.read() if transform.m_Father.m_PathID else None
        sibling = 0
        if parent is not None:
            sibling = next((index for index, child in enumerate(parent.m_Children)
                            if child.read().object_reader.path_id == reader.path_id
                            and child.read().object_reader.assets_file.name == reader.assets_file.name), None)
            if sibling is None:
                raise ValueError('RectTransform is absent from its parent children')
        chain.append({'game_object': go.m_Name, 'active': bool(go.m_IsActive),
                      'transform_path_id': reader.path_id, 'source_asset_file': reader.assets_file.name,
                      'sibling_index': sibling, 'rect_transform': tree})
        transform = parent
    return list(reversed(chain))


def augment(record):
    result = {'id': record['id'], 'ui_layers': [], 'errors': []}
    if not record.get('ui_layers'):
        return result
    try:
        env = UnityPy.load(record['installed_path'])
        source_layers = {}
        for obj in env.objects:
            if obj.type.name != 'MonoBehaviour':
                continue
            tree = obj.read_typetree()
            if not tree.get('m_Sprite', {}).get('m_PathID'):
                continue
            data = obj.read()
            go = data.m_GameObject.read()
            sprite = data.m_Sprite.read()
            sprite_tree = sprite.object_reader.read_typetree()
            sprite_data = sprite_tree.get('m_RD', {})
            transform = next((component.component.read() for component in go.m_Component
                              if component.component.type.name == 'RectTransform'), None)
            chain = hierarchy(transform)
            if not chain:
                raise ValueError('UI image has no original RectTransform')
            source_layers[(go.m_Name, sprite.object_reader.path_id)] = {
                'transform_chain': chain,
                'hierarchy_order': [node['sibling_index'] for node in chain],
                'active_in_hierarchy': all(node['active'] for node in chain),
                'native_sprite': {'rect': [sprite_tree['m_Rect']['width'], sprite_tree['m_Rect']['height']],
                                  'texture_rect_offset': [sprite_data['textureRectOffset']['x'], sprite_data['textureRectOffset']['y']],
                                  'texture_rect': sprite_data['textureRect'],
                                  'pivot': sprite_tree.get('m_Pivot'), 'packing_settings': sprite_data.get('settingsRaw')}}
            # UIManager.KeepWallpaperStationary uses the Show alpha target,
            # even though the original TweenAlpha component is disabled.
            for component in go.m_Component:
                if component.component.type.name != 'MonoBehaviour':
                    continue
                tween = component.component.read_typetree()
                if tween.get('label') != 'Show' or not isinstance(tween.get('to'), (int, float)):
                    continue
                script = component.component.read().m_Script.read()
                if script.m_ClassName != 'TweenAlpha':
                    continue
                source_layers[(go.m_Name, sprite.object_reader.path_id)].update(
                    native_show_alpha={'to': tween['to'], 'source_path_id': component.component.m_PathID,
                                       'label': 'Show', 'class_name': script.m_ClassName})
        for layer in record['ui_layers']:
            metadata = source_layers[(layer['game_object'], layer['sprite_path_id'])]
            image = next((image for image in record['images'] if image['path'] == layer.get('sprite_export')), None)
            if image:
                metadata['native_sprite']['raw_size'] = [image['width'], image['height']]
            if 'native_show_alpha' in metadata and isinstance(layer.get('native_color'), dict):
                metadata['native_original_color'] = layer['native_color']
                metadata['native_color'] = {**layer['native_color'], 'a': metadata['native_show_alpha']['to']}
            result['ui_layers'].append({**layer, **metadata})
        result['ui_layers'].sort(key=lambda layer: layer['hierarchy_order'])
    except Exception as error:
        result['errors'].append(str(error))
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=ROOT / 'artifacts/web-assets/wallpaper-hierarchy.json')
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    started = time.monotonic()
    report = json.loads(args.audit.read_text())
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        records = list(pool.map(augment, report['records']))
    result = {'schema': 1, 'source_audit': str(args.audit), 'records': records,
              'summary': {'records': len(records), 'layers': sum(len(item['ui_layers']) for item in records),
                          'errors': sum(len(item['errors']) for item in records),
                          'elapsed_seconds': round(time.monotonic() - started, 2)}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(result['summary']))
    if result['summary']['errors']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
