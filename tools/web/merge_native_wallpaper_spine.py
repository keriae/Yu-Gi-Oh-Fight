"""Deploy verified native Spine wallpapers after the static 2D manifest merge."""
from __future__ import annotations
import argparse
import copy
import hashlib
import json
from pathlib import Path
import re
import shutil

from shared.paths import ROOT, WEB_CLIENT
STATIC = WEB_CLIENT


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--metadata', type=Path, required=True)
    parser.add_argument('--export-root', type=Path, required=True)
    parser.add_argument('--report', type=Path, default=ROOT / 'artifacts/web-assets/wallpaper-spine-deployed.json')
    args = parser.parse_args()
    report = json.loads(args.metadata.read_text())
    assert not report['failures']
    manifest_path = STATIC / 'assets/mac-appearance/manifest.json'
    manifest = json.loads(manifest_path.read_text())
    items = {str(item['id']): item for item in manifest['items'] if item['category'] == 'wallpaper'}
    original = items['1130002']
    backdrop = [copy.deepcopy(layer) for layer in original['native_ui_layers'] if layer['hierarchy_order'][1] == 0]
    assert len(backdrop) == 1 and backdrop[0]['game_object'] == 'Front0002_2'
    front_chain = copy.deepcopy(backdrop[0]['transform_chain'][:1])
    checks, deployed = 0, {}
    for record in report['items']:
        item = items[record['id']]
        paths = {}
        for file in record['files']:
            source = Path(file['path']).resolve()
            assert source.is_relative_to(args.export_root.resolve())
            assert source.is_file() and source.stat().st_size == file['bytes']
            assert hashlib.sha256(source.read_bytes()).hexdigest() == file['sha256']
            relative = Path('assets/mac-appearance/wallpaper/spine') / record['id'] / file['name']
            target = (STATIC / relative).resolve()
            assert target.is_relative_to(STATIC / 'assets/mac-appearance/wallpaper/spine')
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            assert hashlib.sha256(target.read_bytes()).hexdigest() == file['sha256']
            paths[file['path']] = relative.as_posix()
            deployed[relative.as_posix()] = target.stat().st_size
            checks += 4
        layers = []
        for original_layer in record['native_spine_layers']:
            layer = copy.deepcopy(original_layer)
            assert len(layer['atlases']) == 1
            layer['json_path'] = paths[layer.pop('json')]
            layer['atlas_path'] = paths[layer['atlases'][0]['path']]
            for atlas in layer['atlases']:
                atlas['path'] = paths[atlas['path']]
            atlas_text = (STATIC / layer['atlas_path']).read_text()
            lines = atlas_text.splitlines()
            for page in layer['atlas_pages']:
                page['path'] = paths[page['path']]
                page_line = next(index for index, line in enumerate(lines) if line.strip() == page['name'])
                size = next((re.fullmatch(r'\s*size:\s*(\d+)\s*,\s*(\d+)\s*', line) for line in lines[page_line + 1:page_line + 4]
                             if line.strip().startswith('size:')), None)
                if size:
                    page['atlas_size'] = [int(size[1]), int(size[2])]
            layer['transform_chain'] = copy.deepcopy(front_chain) + layer['transform_chain']
            # UIManager deletes Front0002 child 1, then parents the Spine root
            # after the retained child 0. Preserve that actual runtime order.
            layer['hierarchy_order'] = [0, 1, *layer['hierarchy_order']]
            layer['renderer_scale'] = item['native_reference_canvas']['reference_pixels_per_unit']
            layer['native_runtime'] = {'time_scale': 0, 'animation_time': 0, 'stationary': True,
                                       'backdrop_wallpaper': '1130002', 'retained_child_index': 0,
                                       'source': 'UIManager.KeepWallpaperStationary and BackgroundManager.SetWallpaperStationary'}
            layer['time_scale'], layer['animation_time'] = 0, 0
            source = Path(layer['source_bundle'])
            if source.is_relative_to(ROOT):
                layer['source_bundle'] = source.relative_to(ROOT).as_posix()
            layers.append(layer)
        assert layers
        item.update(rendering_kind='native-spine-layers', background_supported=True,
                    native_ui_layers=copy.deepcopy(backdrop), native_spine_layers=layers)
        item.pop('background_note', None)
    temporary = manifest_path.with_suffix('.spine.tmp')
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(manifest_path)
    result = {'items': len(report['items']), 'layers': sum(len(record['native_spine_layers']) for record in report['items']),
              'files': len(deployed), 'bytes': sum(deployed.values()), 'checks': checks,
              'backdrop': {'wallpaper': '1130002', 'retained_child_index': 0, 'game_object': backdrop[0]['game_object']},
              'failures': []}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
