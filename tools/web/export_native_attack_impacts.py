#!/usr/bin/env python3
"""Export the principal authored layers of MDPro3's attribute/guard/direct hits.

Keeps native mesh geometry, hierarchy, particle curves and emissive masks.
Stochastic dust/trails and ShaderGraph distortion are outside this web subset.
Run with .tools/client-ui-resources/bin/python and PYTHONPATH=.
"""
import hashlib
import json

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler

from shared.paths import ROOT, WEB_CLIENT
from tools.web.export_native_summon_landings import curve, finite, gradient, vec, native_material_metadata

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
ATTRIBUTES = {'dark': 'dak', 'earth': 'eah', 'fire': 'fie', 'light': 'lit',
              'water': 'wtr', 'wind': 'wid', 'divine': 'dve'}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    variants = {f'{attribute}-s{level}': f'fxp_hit{suffix}_S{level}_001'
                for attribute, suffix in ATTRIBUTES.items() for level in (1, 2)}
    variants.update(guard='fxp_hit_guard_001', near='fxp_dithit_near_001', far='fxp_dithit_far_001')
    categories, geometries, items, sources = {}, {}, {}, []
    for variant, prefab in variants.items():
        bundle = SOURCE / 'Hit' / prefab
        env = UnityPy.load(str(bundle))
        objects = {obj.path_id: obj for obj in env.objects}
        trees = {key: obj.read_typetree() for key, obj in objects.items()
                 if obj.type.name in ('GameObject', 'Transform', 'Material', 'Shader', 'ParticleSystem', 'ParticleSystemRenderer')}
        transforms = {tree['m_GameObject']['m_PathID']: tree for key, tree in trees.items()
                      if objects[key].type.name == 'Transform'}
        renderers = {tree['m_GameObject']['m_PathID']: tree for key, tree in trees.items()
                     if objects[key].type.name == 'ParticleSystemRenderer'}
        layers = []
        for key, particle in trees.items():
            if objects[key].type.name != 'ParticleSystem' or not particle['EmissionModule']['enabled']:
                continue
            go = particle['m_GameObject']['m_PathID']
            name = trees[go]['m_Name']
            renderer = renderers.get(go)
            if not renderer or renderer['m_RenderMode'] not in (0, 4):
                continue
            # Principal mesh shells/rings and central flashes. Random dust,
            # directional line particles and smoke require a particle simulator.
            if renderer['m_RenderMode'] == 0 and not any(word in name.lower() for word in ('flare', 'star', 'rainbow', 'sphere')):
                continue
            material_id = renderer['m_Materials'][0]['m_PathID'] if renderer['m_Materials'] else 0
            if material_id not in trees:
                continue
            material = trees[material_id]
            properties = material['m_SavedProperties']
            colors = dict(properties.get('m_Colors', []))
            tint = next((colors[name] for name in ('_Emission', '_Emissive', '_TintColor', '_Color_01', '_Color', '_BaseColor') if name in colors),
                        {'r': 1, 'g': 1, 'b': 1, 'a': 1})
            rgb = vec(tint, 'rgb')
            metadata = native_material_metadata(material, trees, {}, None, tint, {})
            state = metadata['material_state']
            # Hit prefabs mix alpha-blended backgrounds with additive flashes.
            # Black backgrounds disappear entirely if every layer is additive.
            material_state = {name: state[name] for name in (
                'src_blend', 'dst_blend', 'src_blend_alpha', 'dst_blend_alpha',
                'blend_op', 'blend_op_alpha', 'cull', 'zwrite', 'ztest')}
            ring_profile = metadata['native_properties'] if metadata['native_shader'] == \
                'VFX_Shader/Particle/fxs_ParticleRing_01_v14_b' else None
            texture, channel = None, [1, 1, 1, 0]
            slots = dict(properties.get('m_TexEnvs', []))
            for slot in ('_Main_Texture', '_Texture', '_MainTex', '_BaseMap', '_MASK_Texture', '_MASK'):
                texture_id = slots.get(slot, {}).get('m_Texture', {}).get('m_PathID')
                if texture_id not in objects or objects[texture_id].type.name != 'Texture2D':
                    continue
                native = objects[texture_id].read()
                image = native.image.convert('RGBA')
                token = hashlib.sha256(image.tobytes()).hexdigest()[:12]
                texture = 'hit-' + native.m_Name.lower().replace('_', '-') + '-' + token
                if texture not in items:
                    path = OUT / (texture + '.png')
                    image.save(path, optimize=True)
                    items[texture] = dict(name=texture, path=path.name, object_name=native.m_Name,
                                         object_id=str(texture_id), source_bundle=str(bundle.relative_to(ROOT)),
                                         width=image.width, height=image.height,
                                         sha256=hashlib.sha256(path.read_bytes()).hexdigest())
                selector = '_Main_Texture_Channel_Select' if slot == '_Main_Texture' else '_Channel_Selection'
                if selector in colors:
                    channel = vec(colors[selector], 'rgba')
                break
            mesh_id = renderer.get('m_Mesh', {}).get('m_PathID') if renderer['m_RenderMode'] == 4 else 0
            geometry = None
            if mesh_id in objects and objects[mesh_id].type.name == 'Mesh':
                native = objects[mesh_id].read()
                handler = MeshHandler(native)
                handler.process()
                flatten = lambda array, size: [finite(value) for row in (array or []) for value in row[:size]]
                data = dict(positions=flatten(handler.m_Vertices, 3), uv=flatten(handler.m_UV0, 2),
                            indices=[int(value) for submesh in handler.get_triangles() for triangle in submesh for value in triangle])
                geometry = native.m_Name + '-' + hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:12]
                geometries[geometry] = data
            chain, transform = [], transforms.get(go)
            while transform:
                chain.insert(0, dict(name=trees[transform['m_GameObject']['m_PathID']]['m_Name'],
                                     position=vec(transform['m_LocalPosition'], 'xyz'),
                                     quaternion=vec(transform['m_LocalRotation'], 'xyzw'), scale=vec(transform['m_LocalScale'], 'xyz')))
                transform = trees.get(transform['m_Father']['m_PathID'])
            initial, size, color, rotation = (particle[name] for name in ('InitialModule', 'SizeModule', 'ColorModule', 'RotationModule'))
            scales, rgba, particle_rgba, angles = [], [], [], []
            start_color = gradient(initial['startColor'], 0)
            for step in range(33):
                time = step / 32
                axis = [curve(initial[name], 0) for name in ('startSize', 'startSizeY', 'startSizeZ')]
                if not initial['size3D']:
                    axis = [axis[0]] * 3
                if size['enabled']:
                    axis = [value * curve(size[('curve', 'y', 'z')[i] if size.get('separateAxes') else 'curve'], time) for i, value in enumerate(axis)]
                scales.append([finite(value) for value in axis])
                life_color = gradient(color['gradient'], time) if color['enabled'] else [1, 1, 1, 1]
                particle_rgba.append([finite(start_color[i] * life_color[i]) for i in range(4)])
                rgba.append([finite(start_color[i] * life_color[i] * (rgb[i] if i < 3 else 1)) for i in range(4)])
                angles.append([finite(curve(rotation[('x', 'y', 'curve')[i] if rotation.get('separateAxes') else 'curve'], time))
                               if rotation['enabled'] and (rotation.get('separateAxes') or i == 2) else 0 for i in range(3)])
            start_rotation = [curve(initial[name], 0) for name in ('startRotationX', 'startRotationY', 'startRotation')]
            if not initial.get('rotation3D'):
                start_rotation = [0, 0, start_rotation[2]]
            layers.append(dict(name=name, material=material['m_Name'], object_id=str(key), transforms=chain,
                               geometry=geometry, texture=texture, channel=channel, billboard=renderer['m_RenderMode'] == 0,
                               material_state=material_state, ring_profile=ring_profile,
                               lifetime=finite(curve(initial['startLifetime'], 0) * 1000),
                               delay=finite(curve(particle.get('startDelay', {}), 0) * 1000), scales=scales, colors=rgba,
                               particle_colors=particle_rgba,
                               angular_velocity=angles, rotation=[finite(value) for value in start_rotation]))
        if not layers:
            raise ValueError('Missing native hit layers: ' + prefab)
        categories[variant] = layers
        sources.append(dict(category=variant, prefab=prefab, source_bundle=str(bundle.relative_to(ROOT)),
                            layers=len(layers)))
        print(variant, len(layers), flush=True)
    # Divine's original trail was missing from the first texture subset.
    bundle = SOURCE / 'Attack/fxp_atkdve_S2_001'
    env = UnityPy.load(str(bundle))
    native = next(obj.read() for obj in env.objects if obj.type.name == 'Texture2D' and 'Trail' in obj.read().m_Name)
    path = OUT / 'attack-divine.png'
    native.image.convert('RGBA').save(path, optimize=True)
    items['attack-divine'] = dict(name='attack-divine', path=path.name, object_name=native.m_Name,
                                 source_bundle=str(bundle.relative_to(ROOT)), sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    data = dict(categories=categories, geometries=geometries)
    (OUT / 'attack-impact-data.js').write_text('export const NATIVE_ATTACK_IMPACT = ' + json.dumps(data, separators=(',', ':'), allow_nan=False) + ';\n')
    manifest = dict(schema=1, source='MDPro3 release 72fb92ad DuelMessage.GameMessage_Battle and publisher Hit prefabs',
                    subset='principal deterministic mesh and central flash layers; native hierarchy/curves/masks/blend state/radial profile; depth soft particles and stochastic emitters omitted',
                    categories=sources, items=list(items.values()))
    (OUT / 'attack-impact-manifest.json').write_text(json.dumps(manifest, separators=(',', ':'), allow_nan=False) + '\n')


if __name__ == '__main__':
    main()
