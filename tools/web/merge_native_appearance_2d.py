"""Verify and deploy separately exported native cases and wallpaper layers.

Only ID-matched main icons enter the collection. Original layer/atlas pixels
remain distinct resources, and a texture-only Spine atlas has no background
capability. This tool never resizes or composites the source pixels.
"""
from __future__ import annotations
import argparse
import copy
import hashlib
import json
from pathlib import Path
import shutil

from PIL import Image

from shared.paths import ROOT, WEB_CLIENT
STATIC = WEB_CLIENT


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cases', type=Path, required=True)
    parser.add_argument('--wallpapers', type=Path, required=True)
    parser.add_argument('--hierarchy', type=Path, required=True)
    parser.add_argument('--canvas', type=Path, required=True)
    parser.add_argument('--report', type=Path, default=ROOT / 'artifacts/web-assets/appearance-2d-deployed.json')
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text())
    wallpapers = json.loads(args.wallpapers.read_text())
    hierarchy = {str(record['id']): record for record in json.loads(args.hierarchy.read_text())['records']}
    canvas = json.loads(args.canvas.read_text())
    scaler = next(item['tree'] for item in canvas['canvas_scalers'] if item['game_object'] == 'UI')
    container = canvas['wallpaper_objects'][0]['chain'][-1]
    reference = {'reference_resolution': [scaler['m_ReferenceResolution']['x'], scaler['m_ReferenceResolution']['y']],
                 'match_width_or_height': scaler['m_MatchWidthOrHeight'],
                 'reference_pixels_per_unit': scaler['m_ReferencePixelsPerUnit'],
                 'scale_mode': 'scale-with-screen-size', 'screen_match_mode': 'match-width-or-height',
                 'native_container_transform': container['transform'],
                 'native_container_parent_chain': canvas['wallpaper_objects'][0]['chain'],
                 'source_bundle': canvas['source']}
    files, checks = {}, 0

    def deploy(source, relative, digest, dimensions):
        nonlocal checks
        source, relative = Path(source).resolve(), Path(relative)
        target = (STATIC / relative).resolve()
        assert not relative.is_absolute() and target.is_relative_to(STATIC / 'assets/mac-appearance')
        assert source.is_file() and hashlib.sha256(source.read_bytes()).hexdigest() == digest, str(source)
        with Image.open(source) as image:
            assert list(image.size) == list(dimensions), str(source)
        if str(relative) not in files:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            assert hashlib.sha256(target.read_bytes()).hexdigest() == digest
            files[str(relative)] = target.stat().st_size
        checks += 3
        return relative.as_posix()

    def case_paths(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key in ('path', 'preview_path') and isinstance(value, str) and value.startswith('assets/mac-appearance/'):
                    prefix = 'preview_' if key == 'preview_path' else ''
                    deploy(Path(cases['export_root']) / value, value, node[prefix + 'sha256'],
                           [node[prefix + 'width'], node[prefix + 'height']])
                elif isinstance(value, (dict, list)):
                    case_paths(value)
        elif isinstance(node, list):
            for value in node:
                case_paths(value)

    additions = []
    for original in cases['items']:
        assert original['available'] and not original['notReady']
        item = copy.deepcopy(original)
        case_paths(item)
        item.pop('export_root', None)
        additions.append(item)
    wallpaper_source = Path(wallpapers['export_directory']).resolve()
    image_mapping = {}
    for record in wallpapers['records']:
        assert record['installed'] and not record['notReady'] and not record['errors']
        for image in [*record['images'], *record['icons'], *(icon['raw_image'] for icon in record['icons'])]:
            source = Path(image['path']).resolve()
            assert source.is_relative_to(wallpaper_source)
            relative = Path('assets/mac-appearance/wallpaper') / source.relative_to(wallpaper_source)
            image_mapping[image['path']] = deploy(source, relative, image['sha256'], [image['width'], image['height']])

    def deployed_metadata(value):
        if isinstance(value, dict):
            return {key: deployed_metadata(child) for key, child in value.items()}
        if isinstance(value, list):
            return [deployed_metadata(child) for child in value]
        if isinstance(value, str):
            if value in image_mapping:
                return image_mapping[value]
            if value.startswith(str(ROOT) + '/'):
                return Path(value).relative_to(ROOT).as_posix()
        return value

    for record in wallpapers['records']:
        augmented = hierarchy[str(record['id'])]
        assert not augmented['errors'] and len(augmented['ui_layers']) == len(record['ui_layers'])
        layers = deployed_metadata(augmented['ui_layers'])
        for layer in layers:
            layer['sprite_path'] = layer.pop('sprite_export')
        icon = record['icons'][0]
        supported = record['rendering_kind'] == 'native-ui-sprite-layers' and bool(layers)
        item = {'category': 'wallpaper', 'id': record['id'], 'name': record['name'], 'description': record['description'],
                'native_order': record['index'], 'native_item_path': record['path'], 'notReady': False, 'installed': True,
                'path': image_mapping[icon['path']], 'sha256': icon['sha256'], 'width': icon['width'], 'height': icon['height'],
                'rendering_kind': record['rendering_kind'], 'background_supported': supported,
                'native_ui_layers': layers, 'native_reference_canvas': reference,
                'native_images': deployed_metadata(record['images']), 'native_icon': deployed_metadata(icon),
                'native_text_assets': record['text_assets'], 'source_bundle': deployed_metadata(record['installed_path'])}
        if not supported:
            item['background_note'] = '此壁纸需要原生 Spine 图集和骨骼组合，浏览器暂不支持显示完整背景。'
        if record['name'].casefold() == 'coming soon':
            item.update(native_resolved_name=record['name'], native_display_name=f'名称未提供（{record["id"]}）')
        additions.append(item)

    manifest = STATIC / 'assets/mac-appearance/manifest.json'
    data = json.loads(manifest.read_text())
    before = len(data['items'])
    # Replace these installed native directories atomically, preserving the
    # independently exported field/mate descriptors and their insertion order.
    data['items'] = [item for item in data['items'] if item['category'] not in {'case', 'wallpaper'}] + additions
    temporary = manifest.with_suffix('.2d.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(manifest)
    result = {'cases': len(cases['items']), 'wallpapers': len(wallpapers['records']),
              'static_wallpapers': sum(item['background_supported'] for item in additions if item['category'] == 'wallpaper'),
              'spine_atlas_wallpapers': sum(item['rendering_kind'] == 'spine-atlas' for item in additions if item['category'] == 'wallpaper'),
              'wallpaper_layers': sum(len(item.get('native_ui_layers', [])) for item in additions),
              'unique_pngs': len(files), 'bytes': sum(files.values()), 'checks': checks,
              'case_bytes': sum(size for path, size in files.items() if path.startswith('assets/mac-appearance/case/')),
              'wallpaper_bytes': sum(size for path, size in files.items() if path.startswith('assets/mac-appearance/wallpaper/')),
              'manifest_before': before, 'manifest_after': len(data['items']), 'failures': []}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
