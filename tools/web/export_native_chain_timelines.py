#!/usr/bin/env python3
"""Export shipped MDPro3 chain stack/resolve Timeline sprites and generic curves.

Run with PYTHONPATH=. .tools/client-ui-resources/bin/python. Native local
coordinates, hierarchy and the director's clip offsets remain intact. The
web subset contains the card faces, numbered sprites, chain ribbons and
RESOLVE lettering; Unity particle emitters and distortion shaders are omitted.
"""
from __future__ import annotations
import hashlib
import json
import math
import re
import shutil
import subprocess
import tempfile
import zlib
from pathlib import Path

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from shared.paths import ROOT, WEB_CLIENT
from tools.web.native_unity_animation import NativeClip, euler_quaternion, quaternion

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Timeline/DuelChain'
SOUND_SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MDPro3'
BUILTIN_SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Built-in'
BUILTIN_EXTRA = ROOT / 'vendor/MDPro3-mac/MDPro3.app/Contents/Resources/Data/Resources/unity_builtin_extra'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
RATE = 60

def number(value):
    if not math.isfinite(value): raise ValueError('Nonfinite native chain curve')
    return round(float(value), 6)

def vector(value, axes): return [number(value[c]) for c in axes]
def pointer(value): return value.get('m_PathID', 0)
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def material_render_state(material):
    """Resolve each renderer's actual material, including Sprites-Default.

    Background ValueMode materials differ from the ordinary sprite shader:
    the source disables their depth test and uses a custom render queue.
    """
    tree = material.object_reader.read_typetree()
    shader = material.m_Shader.read().m_ParsedForm
    subshader = shader.m_SubShaders[0]
    state = subshader.m_Passes[0].m_State
    floats = dict(tree['m_SavedProperties']['m_Floats'])
    def value(item): return floats.get(item.name, item.val)
    queue = tree.get('m_CustomRenderQueue', -1)
    if queue < 0:
        label = dict(subshader.m_Tags.tags).get('QUEUE', 'Geometry')
        match = re.fullmatch(r'(Background|Geometry|AlphaTest|Transparent|Overlay)(?:([+-])(\d+))?', label)
        if not match: raise ValueError(f'Unsupported native render queue: {shader.m_Name}: {label}')
        queue = {'Background': 1000, 'Geometry': 2000, 'AlphaTest': 2450, 'Transparent': 3000, 'Overlay': 4000}[match[1]]
        if match[2]: queue += int(match[3]) * (1 if match[2] == '+' else -1)
    return dict(cull=int(value(state.culling)), depthWrite=bool(value(state.zWrite)),
                depthTest=int(value(state.zTest)), srcBlend=int(value(state.rtBlend0.srcBlend)),
                dstBlend=int(value(state.rtBlend0.destBlend)), renderQueue=int(queue))

def export_variant(name, textures, audio, track_overrides=None):
    source = SOURCE / name
    env = UnityPy.load(str(source))
    objects = {obj.path_id: obj for obj in env.objects}
    trees = {key: obj.read_typetree() for key, obj in objects.items()
             if obj.type.name not in ('Texture2D', 'Mesh', 'Shader')}
    # Keep the timeline's object map separate: external material IDs can
    # overlap local IDs. PPtr resolves dependencies through this environment.
    for dependency in (BUILTIN_EXTRA, BUILTIN_SOURCE / 'materials', BUILTIN_SOURCE / 'shaders'):
        env.load_file(str(dependency))
    transform_ids = [key for key in trees if objects[key].type.name in ('Transform', 'RectTransform')]
    indices = {key: index for index, key in enumerate(transform_ids)}
    go_transforms = {pointer(trees[key]['m_GameObject']): key for key in transform_ids}
    nodes = []
    def path(key):
        transform = trees[key]; parent = pointer(transform['m_Father'])
        return (path(parent) + '/' if parent else '') + trees[pointer(transform['m_GameObject'])]['m_Name']
    for key in transform_ids:
        tree = trees[key]; go = trees[pointer(tree['m_GameObject'])]; parent = pointer(tree['m_Father'])
        nodes.append(dict(name=go['m_Name'], path=path(key), parent=indices[parent] if parent else None,
                          position=vector(tree['m_LocalPosition'], 'xyz'), rotation=vector(tree['m_LocalRotation'], 'xyzw'),
                          scale=vector(tree['m_LocalScale'], 'xyz'), active=bool(go['m_IsActive'])))
    director = next(tree for key, tree in trees.items() if objects[key].type.name == 'PlayableDirector')
    tracks = []
    track_overrides = track_overrides or {}
    def track_enabled(track):
        while track:
            if track_overrides.get(track.get('m_Name'), bool(track.get('m_Muted'))): return False
            track = trees.get(pointer(track.get('m_Parent', {})))
        return True
    durations = [clip['m_Start'] + clip['m_Duration'] for tree in trees.values() for clip in tree.get('m_Clips', [])]
    duration = max(durations)
    times = [min(duration, step / RATE) for step in range(math.ceil(duration * RATE) + 1)]
    color_attributes = {zlib.crc32(('m_Color.' + c).encode()): i for i, c in enumerate('rgba')}
    renderers, geometries = [], {}
    def export_sprite(key):
        sprite = objects[key].read(); tree = trees[key]
        image = sprite.image.convert('RGBA')
        data_hash = hashlib.sha256(image.tobytes()).hexdigest()[:12]
        filename = 'chain-resolve-' + re.sub(r'[^a-z0-9]+', '-', sprite.m_Name.lower()).strip('-') + '-' + data_hash + '.png'
        target = OUT / filename
        if not target.exists(): image.save(target, optimize=True)
        record = dict(path='/assets/mac-duel-effects/' + filename, name=sprite.m_Name,
                      source_bundle=str(source.relative_to(ROOT)), object_id=str(key),
                      width=image.width, height=image.height, sha256=digest(target))
        textures[filename] = record
        return record['path'], [number(tree['m_Rect'][axis] / tree['m_PixelsToUnits']) for axis in ('width', 'height')], vector(tree['m_Pivot'], 'xy')
    for key, tree in trees.items():
        kind = objects[key].type.name
        if kind not in ('SpriteRenderer', 'MeshRenderer'): continue
        node = indices[go_transforms[pointer(tree['m_GameObject'])]]; node_path = nodes[node]['path']
        record = dict(node=node, color=vector(tree.get('m_Color', dict(r=1, g=1, b=1, a=1)), 'rgba'),
                      enabled=bool(tree['m_Enabled']), sorting_order=tree.get('m_SortingOrder', 0))
        slot = re.search(r'(?:DummyChainCard|ChainCardSet)([ABCD][LR])(?:/|$)', node_path)
        if slot: record['cardSlot'] = slot.group(1)
        if kind == 'SpriteRenderer':
            record.update(kind='sprite')
            material = objects[key].read().m_Materials[0].read()
            record['renderState'] = material_render_state(material)
            record['sprite'], record['size'], record['pivot'] = export_sprite(pointer(tree['m_Sprite']))
            digit = re.search(r'ChainNum[ABCD][LR]_(Digit|Ones|Tens)$', nodes[node]['name'])
            if digit: record.update(kind='digit', digit={'Digit': 'single', 'Ones': 'ones', 'Tens': 'tens'}[digit.group(1)])
            if nodes[node]['name'] in ('DummyNum01', 'DummyNum02_01', 'DummyNum02_02'):
                record.update(kind='digit', digit={'DummyNum01': 'single', 'DummyNum02_01': 'tens', 'DummyNum02_02': 'ones'}[nodes[node]['name']])
            record['flip'] = [bool(tree.get('m_FlipX')), bool(tree.get('m_FlipY'))]
            go = trees[pointer(tree['m_GameObject'])]
            for component in go['m_Component']:
                behaviour = trees.get(pointer(component['component']), {})
                script = trees.get(pointer(behaviour.get('m_Script', {})), {})
                if script.get('m_ClassName') != 'SpriteScaler': continue
                record['spriteScaler'] = dict(
                    applyOnUpdate=bool(behaviour['applyOnUpdate']), fitMode=behaviour['fitMode'],
                    offsetScale=vector(behaviour['offsetScale'], 'xyz'),
                    useDirectSizeSetting=bool(behaviour['_useDirectSizeSetting']),
                    directSizeSetting=vector(behaviour['_directSizeSetting'], 'xy'),
                    changePosition=bool(behaviour['_changePosition']),
                    useFixedDepth=bool(behaviour['_isUseFixedDepth']), fixedDepth=number(behaviour['_fixedDepth']))
        else:
            if nodes[node]['name'] != 'CardModel_front': continue
            record.update(kind='card', face='front')
            go = trees[pointer(tree['m_GameObject'])]
            mesh_filter = next(trees[pointer(item['component'])] for item in go['m_Component']
                               if objects[pointer(item['component'])].type.name == 'MeshFilter')
            mesh_id = pointer(mesh_filter['m_Mesh']); mesh = objects[mesh_id].read()
            geometry = mesh.m_Name
            if geometry not in geometries:
                handler = MeshHandler(mesh); handler.process()
                geometries[geometry] = dict(positions=[number(v) for row in handler.m_Vertices for v in row[:3]],
                    uv=[number(v) for row in handler.m_UV0 for v in row[:2]],
                    indices=[int(v) for submesh in handler.get_triangles() for triangle in submesh for v in triangle])
            record['geometry'] = geometry
            material = objects[key].read().m_Materials[0].read()
            record['renderState'] = material_render_state(material)
        renderers.append(record)
    render_by_node = {r['node']: r for r in renderers}
    grouped = {}
    for scene_binding in director['m_SceneBindings']:
        track = trees.get(pointer(scene_binding['key']))
        target = trees.get(pointer(scene_binding['value']))
        if not track or not target or not track_enabled(track): continue
        go = pointer(target['m_GameObject']) if 'm_GameObject' in target else pointer(scene_binding['value'])
        root = go_transforms.get(go)
        if root is None: continue
        node = indices[root]
        clips = track.get('m_Clips', [])
        if 'm_PostPlaybackState' in track:
            intervals = [[number(c['m_Start'] * 1000), number((c['m_Start'] + c['m_Duration']) * 1000)] for c in clips]
            tracks.append(dict(node=node, property='active', intervals=intervals, post=track['m_PostPlaybackState']))
            continue
        paths = {}
        def visit(key, local=''):
            paths[zlib.crc32(local.encode())] = indices[key]
            for child_pointer in trees[key]['m_Children']:
                child = pointer(child_pointer); label = nodes[indices[child]]['name']
                visit(child, local + '/' + label if local else label)
        visit(root)
        for clip_info in clips:
            asset = trees[pointer(clip_info['m_Asset'])]
            if 'm_Clip' not in asset: continue
            clip = NativeClip(trees[pointer(asset['m_Clip'])])
            for binding, offset, size in clip.bindings:
                child = paths.get(binding['path'])
                if child is None: raise ValueError(f'Unresolved Timeline binding: {name} {clip.name} {binding["path"]}')
                kind, attribute = binding['typeID'], binding['attribute']
                prop, channel = None, None
                if kind == 4: prop = {1: 'position', 2: 'rotation', 3: 'scale', 4: 'euler'}.get(attribute)
                elif kind == 1: prop = 'active-value'
                elif attribute in color_attributes: prop, channel = 'color', color_attributes[attribute]
                elif binding.get('customType') == 22 and 4 <= attribute >> 28 <= 7: prop, channel = 'color', (attribute >> 28) - 4
                elif attribute == zlib.crc32(b'm_Enabled'): prop = 'enabled'
                if prop is None: continue
                grouped.setdefault((child, 'rotation' if prop == 'euler' else prop), []).append((clip_info, clip, offset, size, prop, channel))
    for (child, prop), bindings in grouped.items():
        base = nodes[child].get(prop, render_by_node.get(child, {}).get(prop))
        if base is None: base = [1, 1, 1, 1] if prop == 'color' else [1]
        if not isinstance(base, list): base = [int(base)]
        rows = []
        for time in times:
            value = list(base)
            current = {}
            for binding in bindings:
                clip_info, clip, offset, size, raw_prop, channel = binding
                if time + 1e-7 < clip_info['m_Start']: continue
                channel_key = channel if channel is not None else 'all'
                if channel_key not in current or clip_info['m_Start'] >= current[channel_key][0]['m_Start']:
                    current[channel_key] = binding
            for clip_info, clip, offset, size, raw_prop, channel in current.values():
                local = max(0, min(clip_info['m_Duration'], time - clip_info['m_Start']))
                source_time = clip_info['m_ClipIn'] + local * clip_info['m_TimeScale']
                sample = clip.sample(offset, size, source_time)
                if raw_prop == 'euler': sample = euler_quaternion(sample)
                elif raw_prop == 'rotation': sample = quaternion(sample)
                if channel is not None: value[channel] = sample[0]
                else: value = sample
            rows.append([number(v) for v in value])
        if all(row == rows[0] for row in rows):
            if prop in ('position', 'rotation', 'scale'): nodes[child][prop] = rows[0]
            elif child in render_by_node: render_by_node[child][prop] = rows[0] if prop == 'color' else bool(rows[0][0])
        else:
            tracks.append(dict(node=child, property=prop, times=[number(t * 1000) for t in times], values=rows))
    sounds = []
    for tree in trees.values():
        if not track_enabled(tree): continue
        for clip_info in tree.get('m_Clips', []):
            asset = trees[pointer(clip_info['m_Asset'])]
            if asset.get('startLabel'):
                label = asset['startLabel']; sounds.append(dict(time=number(clip_info['m_Start'] * 1000), label=label))
                audio.add(label)
    labels = {clip['m_DisplayName']: [number(clip['m_Start'] * 1000), number((clip['m_Start'] + clip['m_Duration']) * 1000)]
              for tree in trees.values() if tree.get('m_Name') == 'Label Track' for clip in tree.get('m_Clips', [])}
    camera = next((tree for tree in trees.values() if 'cameraPosition' in tree), None)
    return dict(duration=number(duration * 1000), sample_rate=RATE, coordinate_system='unity-left-handed',
                camera=dict(position=vector(camera['cameraPosition'], 'xyz'), rotation=euler_quaternion(vector(camera['cameraAngle'], 'xyz')),
                            orthographic=camera['cameraViewType'] == 0, orthographic_size=camera['camera2DSize'],
                            fov=30, near=.3, far=1000, ultrawide_fov=33, aspect_range=[16 / 9, 32 / 9]) if camera else None,
                labels=labels,
                nodes=nodes, tracks=tracks, renderers=renderers, geometries=geometries, sounds=sounds,
                source_bundle=str(source.relative_to(ROOT)), source_sha256=digest(source))

def export_sound(label):
    from imageio_ffmpeg import get_ffmpeg_exe
    bundle = SOUND_SOURCE / ('sound_assets_' + label.lower() + '.bundle')
    clip = next(obj.read() for obj in UnityPy.load(str(bundle)).objects if obj.type.name == 'AudioClip')
    sample_name, data = next(iter(clip.samples.items()))
    filename = 'chain-resolve-' + label.lower().replace('_', '-') + '.ogg'; target = OUT / filename
    if not target.exists():
        with tempfile.TemporaryDirectory(prefix='chain-audio-') as directory:
            sample = Path(directory) / Path(sample_name).name; sample.write_bytes(data)
            if data.startswith(b'OggS'): target.write_bytes(data)
            else: subprocess.run([shutil.which('ffmpeg') or get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-y', '-i', str(sample), '-c:a', 'libvorbis', '-q:a', '5', str(target)], check=True)
    return dict(label=label, path='/assets/mac-duel-effects/' + filename, object_name=clip.m_Name,
                source_bundle=str(bundle.relative_to(ROOT)), native_sample_sha256=hashlib.sha256(data).hexdigest(), sha256=digest(target))

def export_digits(textures, prefix='chainNumSet'):
    env = UnityPy.load(str(SOUND_SOURCE / 'prefab_assets_scriptableobjects.bundle'), str(SOUND_SOURCE / 'texture_assets_all.bundle'))
    objects = {obj.path_id: obj for obj in env.objects}
    container = next(obj.read_typetree() for obj in env.objects if obj.type.name == 'MonoBehaviour' and obj.read_typetree().get('m_Name') == 'TextureContainer')
    digits = []
    for digit in range(10):
        key = pointer(container[prefix + str(digit)]); sprite = objects[key].read(); tree = objects[key].read_typetree(); image = sprite.image.convert('RGBA')
        filename = 'chain-resolve-' + prefix.lower() + str(digit) + '-' + hashlib.sha256(image.tobytes()).hexdigest()[:12] + '.png'; target = OUT / filename
        if not target.exists(): image.save(target, optimize=True)
        sprite_path = '/assets/mac-duel-effects/' + filename
        textures[filename] = dict(path=sprite_path, name=sprite.m_Name, source_bundle=str((SOUND_SOURCE / 'texture_assets_all.bundle').relative_to(ROOT)), object_id=str(key), width=image.width, height=image.height, sha256=digest(target))
        digits.append(dict(sprite=sprite_path, size=[number(tree['m_Rect'][axis] / tree['m_PixelsToUnits']) for axis in ('width', 'height')], pivot=vector(tree['m_Pivot'], 'xy')))
    return digits

def export_negation(textures):
    from tools.web.export_native_summon_landings import curve, gradient
    source = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects/Buff/fxp_bff_disable_001'
    env = UnityPy.load(str(source)); objects = {obj.path_id: obj for obj in env.objects}
    trees = {key: obj.read_typetree() for key, obj in objects.items() if obj.type.name not in ('Texture2D', 'Mesh', 'Shader')}
    renderers = {pointer(tree['m_GameObject']): tree for key, tree in trees.items() if objects[key].type.name == 'ParticleSystemRenderer'}
    transforms = {pointer(tree['m_GameObject']): tree for key, tree in trees.items() if objects[key].type.name == 'Transform'}
    layers, geometries = [], {}
    for key, particle in trees.items():
        if objects[key].type.name != 'ParticleSystem': continue
        go = pointer(particle['m_GameObject']); name = trees[go]['m_Name']
        # Exactly one authored burst at a fixed position. Other layers use
        # random shape emission and require Unity's particle runtime.
        if name not in ('PS_spak_SQanimation', 'wakuhikari'): continue
        renderer = renderers[go]; material = trees[pointer(renderer['m_Materials'][0])]
        texture = None
        for _, value in material['m_SavedProperties']['m_TexEnvs']:
            texture_id = pointer(value['m_Texture'])
            if not texture_id: continue
            native = objects[texture_id].read(); image = native.image.convert('RGBA')
            filename = 'chain-negate-' + re.sub('[^a-z0-9]+', '-', native.m_Name.lower()).strip('-') + '-' + hashlib.sha256(image.tobytes()).hexdigest()[:12] + '.png'
            target = OUT / filename
            if not target.exists(): image.save(target, optimize=True)
            texture = '/assets/mac-duel-effects/' + filename
            textures[filename] = dict(path=texture, name=native.m_Name, source_bundle=str(source.relative_to(ROOT)),
                                     object_id=str(texture_id), width=image.width, height=image.height, sha256=digest(target))
            break
        geometry = None; mesh_id = pointer(renderer.get('m_Mesh', {})) if renderer['m_RenderMode'] == 4 else 0
        if mesh_id:
            native = objects[mesh_id].read(); geometry = native.m_Name
            handler = MeshHandler(native); handler.process()
            geometries[geometry] = dict(positions=[number(v) for row in handler.m_Vertices for v in row[:3]],
                uv=[number(v) for row in handler.m_UV0 for v in row[:2]],
                indices=[int(v) for submesh in handler.get_triangles() for triangle in submesh for v in triangle])
        hierarchy = []; transform = transforms[go]
        while transform:
            hierarchy.insert(0, dict(name=trees[pointer(transform['m_GameObject'])]['m_Name'], position=vector(transform['m_LocalPosition'], 'xyz'),
                                    quaternion=vector(transform['m_LocalRotation'], 'xyzw'), scale=vector(transform['m_LocalScale'], 'xyz')))
            transform = trees.get(pointer(transform['m_Father']))
        initial, size, color, rotation, uv = (particle[k] for k in ('InitialModule', 'SizeModule', 'ColorModule', 'RotationModule', 'UVModule'))
        lifetime = curve(initial['startLifetime'], 0); base_color = gradient(initial['startColor'], 0)
        scales, colors, angles = [], [], []
        for step in range(33):
            time = step / 32
            axis = [curve(initial[k], 0) for k in ('startSize', 'startSizeY', 'startSizeZ')]
            if not initial['size3D']: axis = [axis[0]] * 3
            if size['enabled']: axis = [value * curve(size[('curve', 'y', 'z')[i] if size.get('separateAxes') else 'curve'], time) for i, value in enumerate(axis)]
            life_color = gradient(color['gradient'], time) if color['enabled'] else [1, 1, 1, 1]
            scales.append([number(v) for v in axis]); colors.append([number(a * b) for a, b in zip(base_color, life_color)])
            angles.append([number(curve(rotation[('x', 'y', 'curve')[i] if rotation.get('separateAxes') else 'curve'], time)) if rotation['enabled'] and (rotation.get('separateAxes') or i == 2) else 0 for i in range(3)])
        initial_rotation = [number(curve(initial[k], 0)) for k in ('startRotationX', 'startRotationY', 'startRotation')]
        if not initial.get('rotation3D'): initial_rotation = [0, 0, initial_rotation[2]]
        layers.append(dict(name=name, texture=texture, geometry=geometry, transforms=hierarchy, billboard=renderer['m_RenderMode'] != 4,
                           lifetime=number(lifetime * 1000), delay=number(curve(particle['startDelay'], 0) * 1000),
                           scales=scales, colors=colors, angular_velocity=angles,
                           rotation=initial_rotation,
                           tiles=[uv['tilesX'], uv['tilesY']] if uv['enabled'] else [1, 1],
                           cycles=number(uv['cycles']) if uv['enabled'] else 1,
                           start_frame=number(curve(uv['startFrame'], 0)) if uv['enabled'] else 0))
    return dict(layers=layers, geometries=geometries, source_bundle=str(source.relative_to(ROOT)), source_sha256=digest(source))

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    textures, audio = {}, {'SE_EFFECT_INVALID'}
    variants = {name: export_variant(name, textures, audio) for name in ('DuelChainResolve01', 'DuelChainResolve02', 'DuelChainResolve03')}
    stacks = {name: export_variant(name, textures, audio) for name in ('DuelChainStack01', 'DuelChainStack02')}
    stacks['DuelChainStack02']['fourPlus'] = export_variant('DuelChainStack02', textures, audio,
        {f'{side}CardLightSetScaleC03': True for side in ('L', 'R')} | {f'{side}CardLightSetScaleC04': False for side in ('L', 'R')})
    audio.update(('SE_DUELCHAIN_STACK02', 'SE_DUEL_CHAIN_NUMEFF_01', 'SE_DUEL_CHAIN_NUMEFF_02', 'SE_DUEL_CHAIN_NUMEFF_03'))
    spot = export_variant('ChainSpot', textures, audio)
    negation = export_negation(textures)
    digits = export_digits(textures)
    for variant in variants.values(): variant['digits'] = digits
    for stack in stacks.values(): stack['digits'] = digits
    stacks['DuelChainStack02']['fourPlus']['digits'] = digits
    spot['digits'] = export_digits(textures, 'chainCircleNum')
    sounds = {label: export_sound(label) for label in sorted(audio)}
    data = dict(schema=1, rate=RATE, variants=variants, stacks=stacks, chainSpot=spot, negation=negation, sounds={key: value['path'] for key, value in sounds.items()})
    (OUT / 'chain-resolve-data.js').write_text('/** Generated from shipped MDPro3 Timeline bundles by export_native_chain_timelines.py. */\nexport const NATIVE_CHAIN_RESOLVE = ' + json.dumps(data, separators=(',', ':')) + ';\n')
    manifest = dict(schema=1, source='MDPro3 publisher MasterDuel chain resolve Timeline bundles',
                    implementation_source='DuelBGManager.ShowChainStack/ShowChainResolve; DuelMessage.GameMessage_Chained/GameMessage_ChainSolving; GameCard.AnimationNegate',
                    subset='Original card front meshes, sprites and per-material cull/depth/blend/renderQueue metadata, hierarchy, SpriteScaler viewport fitting, generic Timeline animation and activation curves, including muted-track branches for the fourth chain. Negation includes two fixed single-particle layers with sampled size/color curves; card backs/sides, rollover flares, random shape emission and distortion shaders are omitted.',
                    chain_spot=dict(source_bundle=spot['source_bundle'], source_sha256=spot['source_sha256'], labels=spot['labels']),
                    negation=dict(source_bundle=negation['source_bundle'], source_sha256=negation['source_sha256'], layers=[layer['name'] for layer in negation['layers']]),
                    variants=[dict(name=name, duration=value['duration'], source_bundle=value['source_bundle'], source_sha256=value['source_sha256'],
                                   sprite_scalers=[value['nodes'][renderer['node']]['name'] for renderer in value['renderers'] if 'spriteScaler' in renderer])
                              for name, value in variants.items()],
                    stacks=[dict(name=name, duration=value['duration'], source_bundle=value['source_bundle'], source_sha256=value['source_sha256'],
                                 four_plus_scale_tracks=name == 'DuelChainStack02') for name, value in stacks.items()],
                    items=list(textures.values()), sounds=list(sounds.values()))
    (OUT / 'chain-resolve-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(json.dumps({name: dict(duration=data['duration'], nodes=len(data['nodes']), tracks=len(data['tracks']), renderers=len(data['renderers'])) for name, data in variants.items()}))

if __name__ == '__main__': main()
