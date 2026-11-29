#!/usr/bin/env python3
"""Export publisher DuelCardMove grave/remove meshes and Timeline curves.

Run with PYTHONPATH=. .tools/client-ui-resources/bin/python. The original
front/back/side meshes, hierarchy, clips, activation tracks and fixed flash
particle are retained. No replacement motion or particle shape is authored.
"""
from __future__ import annotations
import hashlib
import json
import math
import re
import zlib

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from shared.paths import ROOT, WEB_CLIENT
from tools.web.native_unity_animation import NativeClip, euler_quaternion, quaternion
from tools.web.export_native_summon_landings import curve, gradient

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Timeline/DuelCardMove'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
RATE = 60


def number(value):
    if not math.isfinite(value):
        raise ValueError('Nonfinite native pile curve')
    return round(float(value), 6)


def vector(value, axes):
    return [number(value[c]) for c in axes]


def pointer(value):
    return value.get('m_PathID', 0)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def export_variant(name, textures):
    source = SOURCE / name
    env = UnityPy.load(str(source))
    objects = {obj.path_id: obj for obj in env.objects}
    trees = {key: obj.read_typetree() for key, obj in objects.items()
             if obj.type.name not in ('Texture2D', 'Mesh', 'Shader')}
    transform_ids = [key for key in trees if objects[key].type.name in ('Transform', 'RectTransform')]
    indices = {key: index for index, key in enumerate(transform_ids)}
    go_transforms = {pointer(trees[key]['m_GameObject']): key for key in transform_ids}

    def path(key):
        transform = trees[key]
        parent = pointer(transform['m_Father'])
        return (path(parent) + '/' if parent else '') + trees[pointer(transform['m_GameObject'])]['m_Name']

    nodes = []
    for key in transform_ids:
        tree = trees[key]
        parent = pointer(tree['m_Father'])
        go = trees[pointer(tree['m_GameObject'])]
        nodes.append(dict(name=go['m_Name'], path=path(key), parent=indices[parent] if parent else None,
                          position=vector(tree['m_LocalPosition'], 'xyz'), rotation=vector(tree['m_LocalRotation'], 'xyzw'),
                          scale=vector(tree['m_LocalScale'], 'xyz'), active=bool(go['m_IsActive'])))

    def texture(key):
        native = objects[key].read()
        image = native.image.convert('RGBA')
        filename = 'pile-' + re.sub('[^a-z0-9]+', '-', native.m_Name.lower()).strip('-') + '-' + hashlib.sha256(image.tobytes()).hexdigest()[:12] + '.png'
        target = OUT / filename
        if not target.exists():
            image.save(target, optimize=True)
        result = '/assets/mac-duel-effects/' + filename
        textures[filename] = dict(path=result, name=native.m_Name, source_bundle=str(source.relative_to(ROOT)),
                                  object_id=str(key), width=image.width, height=image.height, sha256=digest(target))
        return result

    def state(material_id):
        material = objects[material_id].read()
        native = material.m_Shader.read().m_ParsedForm.m_SubShaders[0].m_Passes[0].m_State
        floats = dict(trees[material_id]['m_SavedProperties']['m_Floats'])

        def value(item):
            return floats.get(item.name, item.val)

        return dict(cull=int(value(native.culling)), depthWrite=bool(value(native.zWrite)), depthTest=int(value(native.zTest)),
                    srcBlend=int(value(native.rtBlend0.srcBlend)), dstBlend=int(value(native.rtBlend0.destBlend)))

    geometries, renderers = {}, []
    for key, tree in trees.items():
        if objects[key].type.name != 'MeshRenderer':
            continue
        go = pointer(tree['m_GameObject'])
        node = indices[go_transforms[go]]
        mesh_filter = next(trees[pointer(item['component'])] for item in trees[go]['m_Component']
                           if objects[pointer(item['component'])].type.name == 'MeshFilter')
        mesh = objects[pointer(mesh_filter['m_Mesh'])].read()
        if mesh.m_Name not in geometries:
            handler = MeshHandler(mesh)
            handler.process()
            geometries[mesh.m_Name] = dict(positions=[number(v) for row in handler.m_Vertices for v in row[:3]],
                                          uv=[number(v) for row in handler.m_UV0 for v in row[:2]],
                                          indices=[int(v) for submesh in handler.get_triangles() for triangle in submesh for v in triangle])
        material_id = pointer(tree['m_Materials'][0])
        material = trees[material_id]
        properties = material['m_SavedProperties']
        colors = dict(properties['m_Colors'])
        main = dict(properties['m_TexEnvs']).get('_MainTex', {})
        main_id = pointer(main.get('m_Texture', {}))
        kind = 'front' if material['m_Name'] == 'DummyCardHandFrontForTL' else 'back' if material['m_Name'] == 'DummyCardHandBackForTL' else 'static'
        renderers.append(dict(node=node, kind=kind, geometry=mesh.m_Name,
                              texture=texture(main_id) if main_id and kind == 'static' else None,
                              color=vector(colors.get('_TintColor', dict(r=1, g=1, b=1, a=1)), 'rgba'),
                              enabled=bool(tree['m_Enabled']), renderState=state(material_id)))

    director = next(tree for key, tree in trees.items() if objects[key].type.name == 'PlayableDirector')
    durations = [clip['m_Start'] + clip['m_Duration'] for tree in trees.values() for clip in tree.get('m_Clips', [])]
    duration = max(durations)
    times = [min(duration, step / RATE) for step in range(math.ceil(duration * RATE) + 1)]
    tracks, grouped = [], {}
    render_by_node = {item['node']: item for item in renderers}

    def enabled(track):
        while track:
            if track.get('m_Muted'):
                return False
            track = trees.get(pointer(track.get('m_Parent', {})))
        return True

    for binding in director['m_SceneBindings']:
        track = trees.get(pointer(binding['key']))
        target = trees.get(pointer(binding['value']))
        if not track or not target or not enabled(track):
            continue
        go = pointer(target['m_GameObject']) if 'm_GameObject' in target else pointer(binding['value'])
        root = go_transforms.get(go)
        if root is None:
            continue
        node = indices[root]
        if 'm_PostPlaybackState' in track:
            tracks.append(dict(node=node, property='active', post=track['m_PostPlaybackState'],
                               intervals=[[number(c['m_Start'] * 1000), number((c['m_Start'] + c['m_Duration']) * 1000)] for c in track['m_Clips']]))
            continue
        paths = {}

        def visit(key, local=''):
            paths[zlib.crc32(local.encode())] = indices[key]
            for child_pointer in trees[key]['m_Children']:
                child = pointer(child_pointer)
                label = nodes[indices[child]]['name']
                visit(child, local + '/' + label if local else label)

        visit(root)
        for clip_info in track.get('m_Clips', []):
            asset = trees[pointer(clip_info['m_Asset'])]
            if 'm_Clip' not in asset:
                continue
            clip = NativeClip(trees[pointer(asset['m_Clip'])])
            for binding, offset, size in clip.bindings:
                child = paths.get(binding['path'])
                if child is None:
                    raise ValueError(f'Unresolved pile Timeline binding: {name} {clip.name}')
                attribute = binding['attribute']
                prop, channel = None, None
                if binding['typeID'] == 4:
                    prop = {1: 'position', 2: 'rotation', 3: 'scale', 4: 'euler'}.get(attribute)
                elif binding['typeID'] == 1:
                    prop = 'active-value'
                elif binding.get('customType') == 22 and 4 <= attribute >> 28 <= 7:
                    prop, channel = 'color', (attribute >> 28) - 4
                if prop:
                    grouped.setdefault((child, 'rotation' if prop == 'euler' else prop), []).append((clip_info, clip, offset, size, prop, channel))
    for (child, prop), bindings in grouped.items():
        base = nodes[child].get(prop, render_by_node.get(child, {}).get(prop))
        if base is None:
            base = [1]
        rows = []
        for time in times:
            value, current = list(base), {}
            for binding in bindings:
                info, _, _, _, _, channel = binding
                if time + 1e-7 < info['m_Start']:
                    continue
                channel_key = channel if channel is not None else 'all'
                if channel_key not in current or info['m_Start'] >= current[channel_key][0]['m_Start']:
                    current[channel_key] = binding
            for info, clip, offset, size, raw_prop, channel in current.values():
                local = max(0, min(info['m_Duration'], time - info['m_Start']))
                sample = clip.sample(offset, size, info['m_ClipIn'] + local * info['m_TimeScale'])
                if raw_prop == 'euler':
                    sample = euler_quaternion(sample)
                elif raw_prop == 'rotation':
                    sample = quaternion(sample)
                if channel is None:
                    value = sample
                else:
                    value[channel] = sample[0]
            rows.append([number(v) for v in value])
        tracks.append(dict(node=child, property=prop, times=[number(time * 1000) for time in times], values=rows))

    # The publisher's flash is one deterministic stationary burst. Control
    # tracks supply simulation start; its parent activation remains above.
    references = dict(director.get('m_ExposedReferences', {}).get('m_References', []))
    starts = {}
    for track in trees.values():
        if not enabled(track):
            continue
        for info in track.get('m_Clips', []):
            asset = trees[pointer(info['m_Asset'])]
            reference = asset.get('sourceGameObject', {}).get('exposedName')
            if reference in references:
                target = pointer(references[reference])
                go = pointer(trees[target].get('m_GameObject', {})) or target
                starts[go] = dict(start=number(info['m_Start']*1000),end=number((info['m_Start']+info['m_Duration'])*1000),active=bool(asset.get('active')))
    layers = []
    for key, particle in trees.items():
        if objects[key].type.name != 'ParticleSystem':
            continue
        go = pointer(particle['m_GameObject'])
        initial, size, color = (particle[k] for k in ('InitialModule', 'SizeModule', 'ColorModule'))
        emission = particle['EmissionModule']
        if particle['ShapeModule']['enabled'] or curve(initial['startSpeed'], 0) or curve(emission['rateOverTime'], 0):
            raise ValueError('Pile particle requires a nondeterministic emitter')
        burst = emission['m_Bursts'][0]
        if emission['m_BurstCount'] != 1 or curve(burst['countCurve'], 0) != 1:
            raise ValueError('Pile particle is not a single original burst')
        renderer = next(tree for key, tree in trees.items() if objects[key].type.name == 'ParticleSystemRenderer' and pointer(tree['m_GameObject']) == go)
        material_id = pointer(renderer['m_Materials'][0])
        material = trees[material_id]
        main_id = pointer(dict(material['m_SavedProperties']['m_TexEnvs'])['_MainTex']['m_Texture'])
        tint = vector(dict(material['m_SavedProperties']['m_Colors'])['_TintColor'], 'rgba')
        life, base_color = curve(initial['startLifetime'], 0), gradient(initial['startColor'], 0)
        scales, colors = [], []
        for step in range(33):
            time = step / 32
            axis = [curve(initial[k], 0) for k in ('startSize', 'startSizeY', 'startSizeZ')]
            if not initial['size3D']:
                axis = [axis[0]] * 3
            if size['enabled']:
                axis = [value * curve(size[('curve', 'y', 'z')[i] if size.get('separateAxes') else 'curve'], time) for i, value in enumerate(axis)]
            life_color = gradient(color['gradient'], time) if color['enabled'] else [1, 1, 1, 1]
            scales.append([number(v) for v in axis])
            colors.append([number(a * b * c) for a, b, c in zip(base_color, life_color, tint)])
        control=starts.get(go)
        layers.append(dict(node=indices[go_transforms[go]], name=trees[go]['m_Name'], texture=texture(main_id),control=control,
                           renderState=state(material_id), lifetime=number(life * 1000),
                           delay=number((control['start'] if control else 0) + (curve(particle['startDelay'], 0) + burst['time']) * 1000),
                           scales=scales, colors=colors, billboard=renderer['m_RenderMode'] == 0))
    return dict(duration=number(duration * 1000), nodes=nodes, renderers=renderers, geometries=geometries, tracks=tracks, layers=layers,
                source_bundle=str(source.relative_to(ROOT)), source_sha256=digest(source))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    textures = {}
    names = ['DuelFromGrave01', 'DuelFromExclude01'] + [f'DuelTo{family}0{index}' for family in ('Grave', 'Exclude') for index in range(1, 6)]
    variants = {name: export_variant(name, textures) for name in names}
    data = dict(schema=1, rate=RATE, coordinate_system='unity-left-handed', variants=variants)
    (OUT / 'pile-timeline-data.js').write_text('/** Generated from original MDPro3 DuelCardMove bundles by export_native_pile_timelines.py. */\nexport const NATIVE_PILE_TIMELINE = ' + json.dumps(data, separators=(',', ':')) + ';\n')
    manifest = dict(schema=1, source='MDPro3 publisher DuelCardMove Timeline bundles',
                    implementation_source='GameCard.SequenceFromGrave; GameCard.SequenceToGrave; GameCard.SequenceToExclude',
                    subset='Original front/back/side meshes, hierarchy, position/rotation/scale, material RGBA, activation tracks and the original single stationary flash burst. Unity fake lighting is rendered with unlit card materials.',
                    variants=[dict(name=name, duration=data['duration'], source_bundle=data['source_bundle'], source_sha256=data['source_sha256'],
                                   mesh_count=len(data['renderers']), particle_count=len(data['layers'])) for name, data in variants.items()],
                    items=list(textures.values()))
    (OUT / 'pile-timeline-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    print(f'Exported {len(variants)} native pile timelines and {len(textures)} textures')


if __name__ == '__main__':
    main()
