#!/usr/bin/env python3
"""Export original Unity mate meshes and textures for the browser preview.

The Items scriptable object is the ID-to-resource authority. This exporter
preserves mesh coordinates, submeshes, renderer transforms and native pixels.
Real generic Animator default clips are decoded and their first pose is
skinned into the schema-1 geometry, with raw skin data and real tracks added
for animated viewers. Missing/unsupported clips are explicitly recorded.
Run with .tools/client-ui-resources/bin/python. The default exports the mates
already in the appearance manifest; --all exports every installed ready mate.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import zlib
import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from tools.web.native_unity_animation import NativeIdle, NativeStaticIdle
from tools.web.native_unity_material import native_material_metadata, native_vertex_colors

from shared.paths import ROOT, WEB_CLIENT
ASSETS = WEB_CLIENT / 'assets/mac-appearance'
CLIENT = ROOT / 'vendor/MDPro3-mac/StandaloneOSX'

def finite(value):
    value = float(value)
    return round(value, 7) if math.isfinite(value) else 0.0

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    temporary.replace(path)

def inventory():
    source = CLIENT / 'MDPro3/prefab_assets_scriptableobjects.bundle'
    env = UnityPy.load(str(source))
    result = []
    for obj in env.objects:
        if obj.type.name != 'MonoBehaviour': continue
        data = obj.read_typetree()
        if 'mates' not in data: continue
        for mate in data['mates']:
            if mate.get('notReady'): continue
            path = CLIENT / str(mate['path']).replace('Assets/AssetBundle/', '').replace('MasterDuel/', 'MasterDuel/', 1)
            if not path.exists():
                path = CLIENT / 'MasterDuel' / str(mate['path']).split('MasterDuel/')[-1]
            if path.exists():
                result.append({'id': mate['id'], 'path': str(path.relative_to(ROOT)), 'folder': path.is_dir(),
                               'native_name': mate.get('m_name') or '',
                               'native_description': mate.get('m_description') or ''})
        break
    return result

def transform_of(game_object):
    for component in game_object.m_Component:
        if component.component.type.name in ('Transform', 'RectTransform'):
            return component.component.read()
    return None

def transform_chain(transform):
    result, seen = [], set()
    while transform is not None and transform.object_reader.path_id not in seen:
        seen.add(transform.object_reader.path_id)
        go = transform.m_GameObject.read()
        if not go.m_IsActive: return None
        result.append({'name': go.m_Name,
                       'position': [finite(getattr(transform.m_LocalPosition, key)) for key in 'xyz'],
                       'rotation': [finite(getattr(transform.m_LocalRotation, key)) for key in 'xyzw'],
                       'scale': [finite(getattr(transform.m_LocalScale, key)) for key in 'xyz']})
        transform = transform.m_Father.read() if transform.m_Father else None
    return list(reversed(result))

def export_mate(record, category='mate', side=None, shared_textures=False):
    item_id = str(record['id'])
    source = ROOT / record['path']
    native_resources=ROOT/'vendor/MDPro3-mac/MDPro3.app/Contents/Resources/Data/Resources'
    dependencies=[native_resources/name for name in ('unity default resources','unity_builtin_extra')]
    env = UnityPy.load(str(source),*(str(path) for path in dependencies if path.is_file()))
    idle, animation_error, static_clip = None, None, None
    try: idle = NativeIdle(env,allow_partial=category!='mate')
    except NativeStaticIdle as empty: static_clip=empty.clip_name
    except Exception as error: animation_error = str(error)
    directory = ASSETS / category / 'models' / item_id
    if side: directory = directory / side
    materials, material_ids, textures, meshes, morph_tracks = [], {}, {}, [], []
    def material(pointer,node=None):
        overrides=idle.material_values.get(node,{}) if idle else {}
        key = (pointer.m_FileID, pointer.m_PathID, node if overrides else None)
        if key in material_ids: return material_ids[key]
        data = pointer.read()
        saved = data.m_SavedProperties
        floats = dict(saved.m_Floats)
        colors = dict(saved.m_Colors)
        for name,value in list(floats.items()):
            override=overrides.get(zlib.crc32(name.encode())&0x0fffffff,{})
            if 8 in override: floats[name]=override[8]
        for name,color_value in list(colors.items()):
            override=overrides.get(zlib.crc32(name.encode())&0x0fffffff,{})
            for index,c in enumerate('rgba'):
                if index+4 in override: setattr(color_value,c,override[index+4])
        native = native_material_metadata(data, floats, colors)
        color = colors.get(native['color_property']) if native and native['color_property'] else colors.get('_BaseColor') or colors.get('_Color')
        result = {'name': data.m_Name, 'color': [finite(getattr(color, c)) for c in 'rgba'] if color else [1,1,1,1],
                  'metalness': finite(floats.get('_Metalic', floats.get('_Metallic', 0))),
                  'roughness': finite(1-floats.get('_Glossiness', .45)), 'textures': {}}
        if '_Alpha' in floats: result['color'][3]=finite(result['color'][3]*floats['_Alpha'])
        if native: result['native']=native
        texture_properties = dict(saved.m_TexEnvs)
        for purpose, names in [('color', (native['texture_property'],)), ('normal', (native['normal_property'],))]:
            for name in names:
                slot = texture_properties.get(name)
                if slot is None or not slot.m_Texture: continue
                texture = slot.m_Texture.read()
                tex_key = (slot.m_Texture.m_FileID, slot.m_Texture.m_PathID)
                if tex_key not in textures:
                    native_image=texture.image
                    if shared_textures:
                        pixel_key=hashlib.sha256((native_image.mode+str(native_image.size)).encode()+native_image.tobytes()).hexdigest()
                        path=ASSETS/'native-textures'/(pixel_key+'.png')
                    else:
                        filename = re.sub(r'[^a-zA-Z0-9_.-]', '_', texture.m_Name) + '-' + str(slot.m_Texture.m_PathID) + '.png'
                        path = directory / filename
                    path.parent.mkdir(parents=True, exist_ok=True)
                    if not shared_textures or not path.is_file(): native_image.save(path, optimize=True)
                    native_color_space=int(texture.m_ColorSpace)
                    textures[tex_key] = {'path': str(path.relative_to(ASSETS)), 'name': texture.m_Name, 'sha256': sha(path),
                                         'native_color_space':native_color_space,'color_space':'linear' if native_color_space==0 else 'srgb'}
                result['textures'][purpose] = {**textures[tex_key], 'property': name,
                                               'scale': [finite(slot.m_Scale.x), finite(slot.m_Scale.y)],
                                               'offset': [finite(slot.m_Offset.x), finite(slot.m_Offset.y)]}
                break
        material_ids[key] = len(materials)
        materials.append(result)
        return len(materials)-1
    for obj in env.objects:
        if obj.type.name not in ('SkinnedMeshRenderer', 'MeshRenderer'): continue
        renderer = obj.read()
        if not renderer.m_Enabled: continue
        game_object = renderer.m_GameObject.read()
        # Native DuelSceneEnvironment treats POS_ markers and GetLightDummy
        # as controller/lighting helpers, never visible floor geometry.
        if category != 'mate' and (game_object.m_Name == 'GetLightDummy' or game_object.m_Name.startswith('POS_')): continue
        if getattr(renderer, 'm_CastShadows', 1) == 3: continue
        transform = transform_of(game_object)
        if idle and not idle.renderer_enabled.get(transform.object_reader.path_id,True): continue
        chain = idle.chain(transform) if idle else transform_chain(transform)
        if chain is None: continue
        mesh_pointer = getattr(renderer, 'm_Mesh', None)
        if not mesh_pointer:
            for component in game_object.m_Component:
                if component.component.type.name == 'MeshFilter': mesh_pointer = component.component.read().m_Mesh
        if not mesh_pointer: continue
        mesh = mesh_pointer.read()
        handler = MeshHandler(mesh)
        handler.process()
        triangles = handler.get_triangles()
        indices, groups = [], []
        renderer_materials = [material(pointer,transform.object_reader.path_id) for pointer in renderer.m_Materials if pointer]
        for index, submesh in enumerate(triangles):
            start = len(indices)
            indices.extend(int(v) for triangle in submesh for v in triangle)
            groups.append({'start': start, 'count': len(indices)-start, 'material': renderer_materials[min(index,len(renderer_materials)-1)] if renderer_materials else 0})
        if not indices: continue
        values = lambda arr, count: [finite(v) for row in (arr or []) for v in row[:count]]
        positions, normals, skin = idle.bake(renderer,handler,mesh,finite) if idle else (handler.m_Vertices,handler.m_Normals,None)
        entry = {'name': game_object.m_Name, 'mesh_name': mesh.m_Name, 'transforms': chain,
                 'positions': values(positions,3), 'normals': values(normals,3),
                 'uv': values(handler.m_UV0,2), 'indices': indices, 'groups': groups}
        if category != 'mate' and getattr(handler,'m_Colors',None): entry['colors']=native_vertex_colors(mesh,handler,finite)
        if idle and category == 'mate': entry['node'] = idle.node_ids[transform.object_reader.path_id]
        if skin and category == 'mate': entry['skin'] = skin
        if idle and category == 'mate':
            morphs,weights,tracks=idle.morphs(renderer,handler,mesh,finite,len(meshes))
            if morphs: entry.update({'morphs':morphs,'morph_weights':weights})
            morph_tracks.extend(tracks)
        meshes.append(entry)
    if not meshes: raise ValueError('No active mesh renderers: ' + str(source))
    path = directory / 'model.json'
    anchors = {}
    if category != 'mate':
        for obj in env.objects:
            if obj.type.name != 'Transform': continue
            transform=obj.read(); name=transform.m_GameObject.read().m_Name
            if name.startswith('POS_'):
                chain=transform_chain(transform)
                if chain: anchors[name]=chain
    model = {'schema': 1, 'id': item_id, 'source_bundle': record['path'], 'coordinate_system': 'unity-left-handed',
             'animation_support': 'native-idle' if idle and category == 'mate' else 'static', 'materials': materials, 'meshes': meshes}
    if idle and category == 'mate':
        model['animation'] = idle.export(finite)
        model['animation']['morph_tracks']=morph_tracks
    elif idle:
        model['native_default_pose']=idle.sources
        if idle.warnings: model['native_default_pose_warnings']=idle.warnings
    if animation_error and category == 'mate': model['animation_error'] = animation_error
    elif animation_error and animation_error != 'No native Animator default clip': model['native_default_pose_error'] = animation_error
    if static_clip and category == 'mate': model.update({'animation_note':'native-idle-has-no-curves','animation_clip':static_clip})
    if anchors: model['anchors']=anchors
    if side: model['side']=side
    write_json(path, model)
    return {'model_path': str(path.relative_to(ASSETS)), 'model_sha256': sha(path), 'model_source_bundle': record['path'],
            'model_meshes': len(meshes), 'model_vertices': sum(len(mesh['positions'])//3 for mesh in meshes),
            'animation_support': model['animation_support'],
            **({'animation_clip': model['animation']['name'], 'animation_duration': model['animation']['duration']} if idle and category == 'mate' else {}),
            **({'animation_note':model['animation_note'],'animation_clip':static_clip} if static_clip and category == 'mate' else {}),
            **({'animation_error': animation_error} if animation_error and category == 'mate' else {})}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', type=Path)
    parser.add_argument('--all', action='store_true')
    parser.add_argument('--id', type=int, action='append')
    options = parser.parse_args()
    records = json.loads(options.inventory.read_text()) if options.inventory else inventory()
    manifest = ASSETS / 'manifest.json'
    data = json.loads(manifest.read_text())
    items = {str(item['id']): item for item in data['items'] if item['category'] == 'mate'}
    requested = set(map(str,options.id or [])) or (set(str(record['id']) for record in records) if options.all else set(items))
    failed = []
    for record in records:
        item_id = str(record['id'])
        if item_id not in requested: continue
        try:
            result = export_mate(record)
            if item_id in items:
                for key in ('animation_error','animation_note','animation_clip','animation_duration'):
                    items[item_id].pop(key,None)
                items[item_id].update(result)
            print(f"Exported mate {item_id}: {result['model_meshes']} meshes, {result['model_vertices']} vertices", flush=True)
        except Exception as error:
            failed.append({'id': item_id, 'error': str(error)})
            print(f"Failed mate {item_id}: {error}", flush=True)
        write_json(manifest,data)
    if failed: print(json.dumps({'failed': failed},ensure_ascii=False), flush=True)
    return 1 if failed else 0

if __name__ == '__main__': raise SystemExit(main())
