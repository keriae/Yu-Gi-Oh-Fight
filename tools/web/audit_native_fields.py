#!/usr/bin/env python3
"""Verify all installed field/grave/stand exports against native Items.

Run with the client-ui-resources Python runtime after export_native_fields.py.
This only reads source bundles and exported resources; it never opens user data.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path
import time

from tools.web.export_native_fields import inventory
from tools.web.export_native_mates import ROOT, ASSETS
from shared.paths import WEB_CLIENT
from services.game.appearance import AppearanceCatalog


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', type=Path)
    parser.add_argument('--max-bytes', type=int, help='Optional bound including icons, geometry and shared textures')
    args = parser.parse_args()
    started = time.monotonic()
    checks = 0
    failures = []
    models, textures, icons = set(), set(), set()
    hashes, parsed = {}, {}
    meshes = vertices = indices = 0
    default_pose_errors = []
    default_pose_warnings = []

    def check(condition, message):
        nonlocal checks
        checks += 1
        if not condition:
            failures.append(message)

    def path(value):
        candidate = WEB_CLIENT / value
        return candidate if candidate.is_file() else ASSETS / value

    def digest(value):
        if value not in hashes:
            hashes[value] = hashlib.sha256(value.read_bytes()).hexdigest()
        return hashes[value]

    def numeric(values, count=None):
        return isinstance(values, list) and (count is None or len(values) == count) and all(type(v) in (int, float) and math.isfinite(v) for v in values)

    def transforms(values, label):
        check(isinstance(values, list) and bool(values), label + ': transform chain')
        for transform in values or []:
            for key, size in [('position', 3), ('rotation', 4), ('scale', 3)]:
                check(numeric(transform.get(key), size), label + ': ' + key)

    native = inventory()
    manifest = json.loads((ASSETS / 'manifest.json').read_text())
    entries = {(item['category'], str(item['id'])): item for item in manifest['items'] if item['category'] in native}
    adapter = AppearanceCatalog()
    public = {category['id']: category['items'] for category in adapter.public()['categories']}
    for category, records in native.items():
        ids = {str(record['id']) for record in records}
        check({identifier for key, identifier in entries if key == category} == ids, category + ': installed-ready manifest IDs')
        check({item['id'] for item in public[category]} == ids, category + ': public catalog IDs')
        for record in records:
            identifier = str(record['id'])
            label = category + '/' + identifier
            entry = entries.get((category, identifier), {})
            check(entry.get('native_resource_path', record['path']) == record['path'], label + ': native resource path')
            for name, checksum in [('path', 'sha256'), ('preview_path', 'preview_sha256')]:
                if name not in entry:
                    continue
                image = path(entry[name]);icons.add(image)
                check(image.is_file(), label + ': installed icon ' + name)
                check(image.is_file() and digest(image) == entry.get(checksum), label + ': icon SHA-256 ' + name)
            sides = entry.get('side_models', {})
            check(set(sides) == {'near', 'far'}, label + ': both authored sides')
            registered = adapter.resolve({category: identifier}).get(category, {})
            for side, descriptor in sides.items():
                side_label = label + '/' + side
                file = path(descriptor['model_path']);models.add(file)
                check(file.is_file() and file.stat().st_size <= 20_000_000, side_label + ': bounded model file')
                check(digest(file) == descriptor.get('model_sha256'), side_label + ': model SHA-256')
                model = parsed.setdefault(file, json.loads(file.read_text()))
                if model.get('native_default_pose_error'):
                    default_pose_errors.append({'category': category, 'id': identifier, 'side': side, 'error': model['native_default_pose_error']})
                if model.get('native_default_pose_warnings'):
                    default_pose_warnings.append({'category': category, 'id': identifier, 'side': side, 'warnings': model['native_default_pose_warnings']})
                check(model.get('schema') == 1 and str(model.get('id')) == identifier and model.get('side') == side, side_label + ': schema and authored identity')
                expected_source = str(Path('vendor/MDPro3-mac/StandaloneOSX/MasterDuel') / (record['path'] + '_' + side))
                check(model.get('source_bundle') == expected_source and (ROOT / expected_source).is_file(), side_label + ': exact native source bundle')
                resolved = registered.get('side_models', {}).get(side, {})
                check(resolved.get('model_revision') == digest(file), side_label + ': catalog model revision')
                check(adapter.asset(resolved.get('model')) == file.resolve(), side_label + ': registered model route')
                materials = model.get('materials', [])
                for material in materials:
                    check(numeric(material.get('color'), 4), side_label + ': finite material color')
                    native_material = material.get('native', {})
                    check(bool(native_material.get('shader')) and isinstance(native_material.get('tags'), dict), side_label + ': original forward shader metadata')
                    if material.get('textures', {}).get('color'):
                        check(material['textures']['color'].get('property') == native_material.get('texture_property'), side_label + ': shader-declared diffuse texture property')
                    for texture in material.get('textures', {}).values():
                        image = path(texture['path']);textures.add(image)
                        check(image.is_file() and digest(image) == texture.get('sha256'), side_label + ': texture pixels SHA-256')
                        route = resolved.get('model_textures', {}).get(texture['path'])
                        check(route is not None and adapter.asset(route) == image.resolve(), side_label + ': registered texture route')
                for mesh in model.get('meshes', []):
                    meshes += 1
                    positions = mesh.get('positions', [])
                    vertex_count = len(positions) // 3
                    vertices += vertex_count
                    triangles = mesh.get('indices', [])
                    indices += len(triangles)
                    mesh_label = side_label + ':' + mesh.get('name', '?')
                    check(mesh.get('name') != 'GetLightDummy' and not mesh.get('name', '').startswith('POS_'), mesh_label + ': lighting helpers excluded from visible geometry')
                    check(numeric(positions) and bool(positions) and len(positions) % 3 == 0, mesh_label + ': finite positions')
                    check(numeric(mesh.get('normals', [])) and len(mesh.get('normals', [])) in (0, vertex_count * 3), mesh_label + ': finite normals')
                    check(numeric(mesh.get('uv', [])) and len(mesh.get('uv', [])) in (0, vertex_count * 2), mesh_label + ': finite UVs')
                    check(numeric(mesh.get('colors', [])) and len(mesh.get('colors', [])) in (0, vertex_count * 4), mesh_label + ': GPU-normalized finite vertex colors')
                    check(len(triangles) % 3 == 0 and all(type(index) is int and 0 <= index < vertex_count for index in triangles), mesh_label + ': triangle index bounds')
                    transforms(mesh.get('transforms'), mesh_label)
                    for group in mesh.get('groups', []):
                        check(type(group.get('start')) is int and type(group.get('count')) is int and 0 <= group['start'] <= len(triangles) and 0 <= group['count'] <= len(triangles) - group['start'], mesh_label + ': submesh bounds')
                        check(type(group.get('material')) is int and 0 <= group['material'] < len(materials), mesh_label + ': material index')
                anchors = model.get('anchors', {})
                required = ['POS_Avatar_', 'POS_AvatarStand_', 'POS_Grave_'] if category == 'field' else ['POS_Avatar_'] if category == 'stand' else []
                for prefix in required:
                    name = prefix + side
                    check(name in anchors, side_label + ': original ' + name)
                    transforms(anchors.get(name), side_label + ':' + name)
            if category == 'field':
                suffix = Path(record['path']).name.removeprefix('Mat_')
                expected = {}
                for child, prefix in [('grave', 'Grave_'), ('stand', 'AvatarStand_')]:
                    match = next((item for item in native[child] if Path(item['path']).name == prefix + suffix), None)
                    if match:
                        expected[child] = str(match['id'])
                attachments = entry.get('field_attachments', {})
                check({child: str(item['id']) for child, item in attachments.items()} == expected, label + ': exact native 8888 attachment suffix')
                for child, item in attachments.items():
                    check(item['side_models'] == entries[(child, str(item['id']))]['side_models'], label + ': shared attachment descriptor ' + child)

    for category in ('field', 'grave', 'stand', 'mate'):
        check(adapter.valid(category, '0'), category + ': accepted existing zero preference')
    defaults = adapter.resolve({'field': '0', 'grave': '0', 'stand': '0', 'mate': '0'})
    check({category: item['id'] for category, item in defaults.items()} == {'field': str(native['field'][0]['id']), 'grave': str(native['grave'][0]['id'])}, 'zero defaults agree with original installed Items order')
    paths = models | textures | icons
    total = sum(file.stat().st_size for file in paths)
    if args.max_bytes is not None:
        check(total <= args.max_bytes, 'total resource bound including icons')
    report = {'categories': {category: len(records) for category, records in native.items()},
              'models': len(models), 'shared_textures': len(textures), 'icon_files': len(icons),
              'meshes': meshes, 'vertices': vertices, 'triangle_indices': indices,
              'model_bytes': sum(file.stat().st_size for file in models),
              'shared_texture_bytes': sum(file.stat().st_size for file in textures),
              'icon_bytes': sum(file.stat().st_size for file in icons),
              'total_referenced_bytes': total, 'total_mib': round(total / 2**20, 3),
              'checks': checks, 'failures': failures, 'native_default_pose_errors': default_pose_errors,
              'native_default_pose_warnings': default_pose_warnings, 'elapsed_seconds': round(time.monotonic() - started, 3)}
    if args.report:
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
    return 1 if failures else 0


if __name__ == '__main__':
    raise SystemExit(main())
