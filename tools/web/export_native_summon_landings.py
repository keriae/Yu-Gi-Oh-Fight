#!/usr/bin/env python3
"""Export the native summon landing's principal mesh/impact particle layers.

Uses the installed MDPro3 publisher bundles, including S1/S2 variants. This is
the web particle subset, not an export of Unity's ShaderGraph/particle runtime.
Run with .tools/client-ui-resources/bin/python and PYTHONPATH=.
"""
import hashlib
import json
import math
import argparse

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from shared.paths import ROOT, WEB_CLIENT

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects/Summon/fxp_somldg'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
PRIMARY = {
    'Set': {'fxp_som_mgctrpfld_001', 'Particle_afterglow_02', 'smoke_01', 'smoke_02'},
    'Hand': {'Main_01', 'Main_02'},
    'Advance': {'RING', 'impact_01', 'impact_02', 'impact_03', 'impact_04'},
    'Special': {'RING', 'impact_01', 'impact_02', 'impact_03', 'impact_04', 'card_impact'},
    'Fusion': {'BK_impact_01', 'BK_impact_02', 'BK_impact_03', 'BK_impact_04', 'BK_impact_05', 'BK_BIGimpact_01'},
    'Ritual': {'RING', 'BK_Magic_01'},
    'Synchro': {'Circle_synchro_G', 'Circle_synchro_B', 'Circle_synchro_G_small', 'card_impact'},
    'Xyz': {'ring_light01', 'ring_light02', 'ring_dot_small', 'ring_dot_big', 'Star_01', 'Star_02', 'card_impact'},
    'Pendulum': {'Rainbow', 'Spirograph', 'BK'},
    'Link': {'BK_honeycomb_01', 'card_impact', 'card_impact (1)'},
}


def finite(value):
    return round(float(value), 6) if math.isfinite(value) else 0


def vec(value, axes):
    return [finite(value[axis]) for axis in axes]


def curve(curve_data, time):
    scalar = curve_data.get('scalar', 1)
    if curve_data.get('minMaxState') not in (1, 3):
        return scalar
    keys = curve_data['maxCurve']['m_Curve']
    if not keys:
        return scalar
    if time <= keys[0]['time']:
        return keys[0]['value'] * scalar
    if time >= keys[-1]['time']:
        return keys[-1]['value'] * scalar
    a, b = next((a, b) for a, b in zip(keys, keys[1:]) if a['time'] <= time <= b['time'])
    duration = b['time'] - a['time']
    if not math.isfinite(a['outSlope']) or not math.isfinite(b['inSlope']):
        return a['value'] * scalar
    # Unity weighted curves are cubic Beziers; unweighted is Hermite (1/3).
    wa = a['outWeight'] if a.get('weightedMode', 0) & 2 else 1 / 3
    wb = b['inWeight'] if b.get('weightedMode', 0) & 1 else 1 / 3
    x = (time - a['time']) / duration
    lo, hi = 0., 1.
    for _ in range(24):
        t = (lo + hi) / 2
        position = 3 * (1 - t) ** 2 * t * wa + 3 * (1 - t) * t * t * (1 - wb) + t ** 3
        if position < x:
            lo = t
        else:
            hi = t
    t = (lo + hi) / 2
    v1 = a['value'] + a['outSlope'] * wa * duration
    v2 = b['value'] - b['inSlope'] * wb * duration
    return ((1 - t) ** 3 * a['value'] + 3 * (1 - t) ** 2 * t * v1 + 3 * (1 - t) * t * t * v2 + t ** 3 * b['value']) * scalar


def gradient(data, time):
    if data.get('minMaxState') not in (1, 3):
        return vec(data.get('maxColor', {'r': 1, 'g': 1, 'b': 1, 'a': 1}), 'rgba')
    data = data['maxGradient']
    def channel(axis, prefix, count):
        keys = [(data[f'{prefix}{i}'] / 65535, data[f'key{i}'][axis]) for i in range(count)]
        if time <= keys[0][0]: return keys[0][1]
        if time >= keys[-1][0]: return keys[-1][1]
        a, b = next((a, b) for a, b in zip(keys, keys[1:]) if a[0] <= time <= b[0])
        t = 0 if data.get('m_Mode') == 1 or b[0] == a[0] else (time - a[0]) / (b[0] - a[0])
        return a[1] + (b[1] - a[1]) * t
    return [channel(axis, 'ctime', data['m_NumColorKeys']) for axis in 'rgb'] + [channel('a', 'atime', data['m_NumAlphaKeys'])]


def native_material_metadata(material, trees, texture_env, texture_metadata, tint, uv):
    """Retain publisher state; only explicitly mapped shader families render.

    The original Metal fragment for C_ParticleAdd doubles particle RGBA,
    multiplies _TintColor, then samples _MainTex. The simple URP particle
    variant multiplies _BaseMap, _BaseColor and particle RGBA. The unmasked
    ParticleColorTexture variant samples _Texture and its declared alpha
    channel; its saved _TintColor is unused by the original Metal program.
    Renderers use the separately exported particle_colors, never reverse a
    material tint from the legacy colors samples (zero channels lose data).
    Procedural ShaderGraph materials need their own original shader port.
    """
    saved = material['m_SavedProperties']
    floats = dict(saved.get('m_Floats', []))
    colors = dict(saved.get('m_Colors', []))
    shader_id = material.get('m_Shader', {}).get('m_PathID')
    shader_tree = trees.get(shader_id, {})
    parsed = shader_tree.get('m_ParsedForm', {})
    shader_name = parsed.get('m_Name') or shader_tree.get('m_Name') or None
    passes = [entry.get('m_State', {}) for subshader in parsed.get('m_SubShaders', [])
              for entry in subshader.get('m_Passes', []) if entry.get('m_Type') == 0]
    state = next((entry for entry in passes
                  if not any(word in entry.get('m_Name', '').lower()
                             for word in ('depth', 'shadow', 'motion'))), {})
    blend = state.get('rtBlend0', {})
    texture_color_space = texture_metadata.get('native_color_space') if texture_metadata else None

    def number(value):
        return finite(value) if isinstance(value, (int, float)) and math.isfinite(value) else None

    def resolve(token, property_name):
        if isinstance(token, dict):
            name = token.get('name')
            # Fixed ShaderGraph pass values take precedence over unused saved
            # properties. A bracketed ShaderLab property resolves on material.
            if name and name != '<noninit>':
                return number(floats.get(name.strip('[]')))
            return number(token.get('val'))
        return number(floats.get(property_name))

    native_properties = {
        'floats': {name: number(value) for name, value in floats.items()},
        'colors': {name: [number(value.get(axis)) for axis in 'rgba'] for name, value in colors.items()},
        'texture_slots': {name: {'object_id': str(value.get('m_Texture', {}).get('m_PathID', 0)),
                                'file_id': value.get('m_Texture', {}).get('m_FileID', 0),
                                'scale': vec(value.get('m_Scale', {'x': 1, 'y': 1}), 'xy'),
                                'offset': vec(value.get('m_Offset', {'x': 0, 'y': 0}), 'xy')}
                          for name, value in saved.get('m_TexEnvs', [])},
        'keywords': list(material.get('m_ValidKeywords', [])) or material.get('m_ShaderKeywords', '').split(),
        'shader_defaults': {entry['m_Name']: [number(entry.get(f'm_DefValue[{axis}]')) for axis in range(4)]
                            if entry.get('m_Type') in (0, 1) else number(entry.get('m_DefValue[0]'))
                            for entry in parsed.get('m_PropInfo', {}).get('m_Props', [])
                            if entry.get('m_Type') != 4},
    }
    texture_id = texture_env.get('m_Texture', {}).get('m_PathID') if texture_env else None
    native_properties['textures'] = {
        name: {**value, **((texture_metadata or {}) if value['object_id'] == str(texture_id) else {}),
               'texture': texture_metadata.get('texture') if texture_metadata and value['object_id'] == str(texture_id) else None}
        for name, value in native_properties['texture_slots'].items()
    }
    def parameter(name):
        value = floats[name] if name in floats else native_properties['shader_defaults'].get(name)
        return number(value)
    alpha_channel = next((vec(colors[name], 'rgba') for name in ('_Alpha_Channel', '_Texture_Cgannel_Selection')
                          if name in colors), None)
    simple_shaders = ('Ygom/Effect/C_ParticleAdd', 'Universal Render Pipeline/Particles/Unlit')
    if alpha_channel is None and shader_name in simple_shaders:
        alpha_channel = [0, 0, 0, 1]
    material_state = {
        'shader': shader_name,
        'src_blend': resolve(blend.get('srcBlend'), '_SrcBlend'),
        'dst_blend': resolve(blend.get('destBlend'), '_DstBlend'),
        'src_blend_alpha': resolve(blend.get('srcBlendAlpha'), '_SrcBlendAlpha'),
        'dst_blend_alpha': resolve(blend.get('destBlendAlpha'), '_DstBlendAlpha'),
        'blend_op': resolve(blend.get('blendOp'), '_BlendOp'),
        'blend_op_alpha': resolve(blend.get('blendOpAlpha'), '_BlendOpAlpha'),
        'cull': resolve(state.get('culling'), '_Cull'),
        'zwrite': resolve(state.get('zWrite'), '_ZWrite'),
        'ztest': resolve(state.get('zTest'), '_ZTest'),
        'alpha': number(floats.get('_Alpha')),
        'alpha_channel': alpha_channel,
        'texture_scale': vec(texture_env.get('m_Scale', {'x': 1, 'y': 1}), 'xy') if texture_env else None,
        'texture_offset': vec(texture_env.get('m_Offset', {'x': 0, 'y': 0}), 'xy') if texture_env else None,
        'texture_color_space': 'linear' if texture_color_space == 0 else 'srgb' if texture_color_space == 1 else None,
        'native_texture_color_space': texture_color_space,
        'color_multiplier': [1, 1, 1],
    }
    ready = all(material_state[name] is not None for name in ('src_blend', 'dst_blend', 'cull', 'zwrite', 'ztest'))
    ready = ready and material_state['blend_op'] == 0 and material_state['blend_op_alpha'] == 0
    animated_uv = uv.get('enabled') and uv.get('tilesX', 1) * uv.get('tilesY', 1) > 1
    if shader_name == 'VFX_Shader/Particle/fxs_ParticleRing_01_v14_b' and ready and \
            parameter('_Soft_Particle') == 0 and parameter('_Camera_Offset') == 0:
        mode, reason = 'native-ring', None
    elif not texture_env or not ready or animated_uv:
        mode, reason = 'unsupported', 'Native shader or render state has no supported mapping.'
    elif shader_name == 'Ygom/Effect/C_ParticleAdd' and 'SOFTPARTICLES_ON' not in native_properties['keywords']:
        material_state['color_multiplier'] = [finite(2 * tint[axis]) for axis in 'rgb']
        material_state['alpha'] = finite(2 * tint.get('a', 1))
        mode, reason = 'texture', None
    elif shader_name == 'Universal Render Pipeline/Particles/Unlit' and all(
            parameter(name) == 0 for name in ('_AlphaClip', '_DistortionEnabled', '_CameraFadingEnabled',
                                             '_SoftParticlesEnabled', '_FlipbookBlending', '_ColorMode')) and \
            not any('EMISSION' in name for name in native_properties['keywords']):
        base_color = colors.get('_BaseColor', {'r': 1, 'g': 1, 'b': 1, 'a': 1})
        material_state['color_multiplier'] = vec(base_color, 'rgb')
        material_state['alpha'] = finite(base_color.get('a', 1))
        mode, reason = 'texture', None
    elif shader_name == 'VFX_Shader/Particle/fxs_ParticleColorTexture_01_v14_k' and all(
            parameter(name) == 0 for name in ('_use_MASK_Texture', '_Soft_Particle', '_Rotat', '_Texture_Clamp')) and \
            vec(colors.get('_Tiling', {'r': 1, 'g': 1, 'b': 0, 'a': 0}), 'rg') == [1, 1] and \
            vec(colors.get('_Offset', {'r': 0, 'g': 0, 'b': 0, 'a': 0}), 'rg') == [0, 0]:
        mode, reason = 'texture', None
    else:
        mode, reason = 'unsupported', ('Native AlphaStep custom vertex input activation is not confirmed.'
                                      if shader_name == 'VFX_Shader/fxs_AlphaStep_TC_01_b'
                                      else 'Native procedural, mask, noise or step shader is not ported.')
    return dict(native_shader=shader_name, native_shader_object_id=str(shader_id),
                native_shader_blob_sha256=hashlib.sha256(bytes(shader_tree.get('compressedBlob', []))).hexdigest(),
                native_properties=native_properties, material_state=material_state,
                shader=mode, unsupported_reason=reason)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--families',nargs='+',choices=PRIMARY,help='Export these native families; preserve other installed layers.')
    args=parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    items, geometries, categories, sources = {}, {}, {}, []
    if args.families and (OUT/'summon-landing-data.js').is_file():
        installed=json.loads((OUT/'summon-landing-data.js').read_text().split(' = ',1)[1].rstrip().removesuffix(';'))
        categories,geometries=installed['categories'],installed['geometries']
        manifest=json.loads((OUT/'summon-landing-manifest.json').read_text())
        items={item['name']:item for item in manifest['items']};sources=manifest['categories']
    for family, names in PRIMARY.items():
        if args.families and family not in args.families:continue
        variants = [family] if family in ('Hand','Set') else [family + '_s1', family + '_s2']
        for variant in variants:
            bundle=SOURCE.parent/'fxp_som_mgctrpfld_001' if family=='Set' else SOURCE/variant
            environment = UnityPy.load(str(bundle))
            objects = {obj.path_id: obj for obj in environment.objects}
            trees = {key: obj.read_typetree() for key, obj in objects.items()
                     if obj.type.name in ('Transform', 'GameObject', 'Material', 'Shader', 'ParticleSystem', 'ParticleSystemRenderer')}
            renderers = {value['m_GameObject']['m_PathID']: value for key, value in trees.items()
                         if objects[key].type.name == 'ParticleSystemRenderer'}
            transforms = {value['m_GameObject']['m_PathID']: value for key, value in trees.items()
                          if objects[key].type.name == 'Transform'}
            layers = []
            for key, particle in trees.items():
                if objects[key].type.name != 'ParticleSystem': continue
                go = particle['m_GameObject']['m_PathID']
                name = trees[go]['m_Name']
                if name not in names or go not in renderers: continue
                renderer = renderers[go]
                material_id = renderer['m_Materials'][0]['m_PathID'] if renderer['m_Materials'] else 0
                if not material_id or material_id not in trees: continue
                material = trees[material_id]
                properties = material['m_SavedProperties']
                colors = dict(properties.get('m_Colors', []))
                tint = next((colors[k] for k in ('_TintColor', '_Color', '_Color_01') if k in colors), {'r': 1, 'g': 1, 'b': 1, 'a': 1})
                # HDR tint stays linear; alpha=0 in ShaderGraph's colour slots
                # is unrelated to opacity, which comes from the particle curve.
                rgb = vec(tint, 'rgb')
                texture, texture_env, texture_metadata = None, None, None
                for slot, value in properties.get('m_TexEnvs', []):
                    texture_id = value.get('m_Texture', {}).get('m_PathID')
                    if not texture_id or texture_id not in objects: continue
                    if slot not in ('_MainTex', '_Main_Texture', '_BaseMap', '_Texture', '_Alpha_Texture', '_MASK'): continue
                    obj = objects[texture_id]
                    if obj.type.name != 'Texture2D': continue
                    native = obj.read()
                    texture_env = value
                    image = native.image.convert('RGBA')
                    pixel_hash = hashlib.sha256(image.tobytes()).hexdigest()[:12]
                    texture = 'summon-' + native.m_Name.lower().replace('_', '-') + '-' + pixel_hash
                    native_color_space = int(native.m_ColorSpace)
                    settings = native.m_TextureSettings
                    texture_metadata = dict(texture='/assets/mac-duel-effects/' + texture + '.png',
                                            object_name=native.m_Name,native_color_space=native_color_space,
                                            color_space='linear' if native_color_space==0 else 'srgb' if native_color_space==1 else None,
                                            filter_mode=settings.m_FilterMode,mip_count=int(native.m_MipCount),wrap_u=settings.m_WrapU,
                                            wrap_v=settings.m_WrapV,wrap_w=settings.m_WrapW)
                    if texture not in items:
                        path = OUT / (texture + '.png'); image.save(path, optimize=True)
                        items[texture] = dict(name=texture, path=path.name, object_name=native.m_Name,
                                             object_id=str(texture_id), source_bundle=str(bundle.relative_to(ROOT)),
                                             width=image.width, height=image.height,
                                             sha256=hashlib.sha256(path.read_bytes()).hexdigest())
                    break
                mesh_id = renderer.get('m_Mesh', {}).get('m_PathID') if renderer['m_RenderMode'] == 4 else 0
                geometry = None
                if mesh_id and mesh_id in objects:
                    native_mesh = objects[mesh_id].read(); geometry = native_mesh.m_Name
                    if geometry not in geometries:
                        handler = MeshHandler(native_mesh); handler.process()
                        flatten = lambda array, size: [finite(v) for row in (array or []) for v in row[:size]]
                        geometries[geometry] = dict(positions=flatten(handler.m_Vertices, 3), uv=flatten(handler.m_UV0, 2),
                                                   indices=[int(v) for submesh in handler.get_triangles() for triangle in submesh for v in triangle])
                chain = []
                transform = transforms[go]
                while transform:
                    chain.insert(0, dict(position=vec(transform['m_LocalPosition'], 'xyz'),
                                         quaternion=vec(transform['m_LocalRotation'], 'xyzw'), scale=vec(transform['m_LocalScale'], 'xyz'),
                                         name=trees[transform['m_GameObject']['m_PathID']]['m_Name']))
                    transform = trees.get(transform['m_Father']['m_PathID'])
                initial, size, color, rotation, uv = (particle[key] for key in ('InitialModule', 'SizeModule', 'ColorModule', 'RotationModule', 'UVModule'))
                lifetime = curve(initial['startLifetime'], 0)
                scales, rgba, particle_rgba, angles = [], [], [], []
                start_color = gradient(initial['startColor'], 0)
                for step in range(33):
                    t = step / 32
                    axis = [curve(initial['startSize'], 0), curve(initial['startSizeY'], 0), curve(initial['startSizeZ'], 0)]
                    if not initial['size3D']: axis = [axis[0]] * 3
                    if size['enabled']:
                        axis = [value * curve(size[('curve', 'y', 'z')[i] if size.get('separateAxes') else 'curve'], t) for i, value in enumerate(axis)]
                    scales.append([finite(v) for v in axis])
                    life_color = gradient(color['gradient'], t) if color['enabled'] else [1, 1, 1, 1]
                    particle_rgba.append([finite(start_color[i] * life_color[i]) for i in range(4)])
                    rgba.append([finite(start_color[i] * life_color[i] * (rgb[i] if i < 3 else 1)) for i in range(4)])
                    angles.append([finite(curve(rotation[('x', 'y', 'curve')[i] if rotation.get('separateAxes') else 'curve'], t)) if rotation['enabled'] and (rotation.get('separateAxes') or i == 2) else 0 for i in range(3)])
                start_rotation = [curve(initial['startRotationX'], 0), curve(initial['startRotationY'], 0), curve(initial['startRotation'], 0)]
                if not initial.get('rotation3D'): start_rotation = [0, 0, start_rotation[2]]
                custom = particle.get('CustomDataModule', {})
                custom_data = dict(enabled=bool(custom.get('enabled')),
                                   modes=[custom.get('mode0'), custom.get('mode1')],
                                   vertex_streams=list(renderer.get('m_VertexStreams', [])),
                                   use_custom_vertex_streams=bool(renderer.get('m_UseCustomVertexStreams')),
                                   vectors0=[[finite(curve(custom.get(f'vector0_{axis}', {}), step / 32))
                                              for axis in range(4)] for step in range(33)],
                                   vectors1=[[finite(curve(custom.get(f'vector1_{axis}', {}), step / 32))
                                              for axis in range(4)] for step in range(33)])
                layers.append(dict(name=name, object_id=str(key), material=material['m_Name'], transforms=chain,
                                   geometry=geometry, texture=texture, billboard=renderer['m_RenderMode'] != 4,
                                   alignment=renderer.get('m_RenderAlignment', 0), lifetime=finite(lifetime * 1000),
                                   delay=finite(curve(particle.get('startDelay', {}), 0) * 1000),
                                   scales=scales, colors=rgba, particle_colors=particle_rgba, custom_data=custom_data,
                                   angular_velocity=angles, rotation=[finite(v) for v in start_rotation],
                                   tiles=[uv['tilesX'], uv['tilesY']] if uv['enabled'] else [1, 1],
                                   start_frame=finite(curve(uv.get('startFrame', {}), 0)) if uv['enabled'] else 0,
                                   **native_material_metadata(material, trees, texture_env, texture_metadata, tint, uv)))
            if not layers: raise ValueError('Missing primary native landing layers: ' + variant)
            categories[variant] = layers
            sources=[source for source in sources if source['category']!=variant]
            sources.append(dict(category=variant, particle_layers=len(layers), source_bundle=str(bundle.relative_to(ROOT))))
            print(variant, len(layers), flush=True)
    data = dict(schema=1, geometries=geometries, categories=categories)
    (OUT / 'summon-landing-data.js').write_text('/** Generated by tools/web/export_native_summon_landings.py; Unity native coordinates. */\nexport const NATIVE_SUMMON_LANDING = ' + json.dumps(data, separators=(',', ':')) + ';\n')
    manifest = dict(schema=1, source='MDPro3 publisher MasterDuel summon landing bundles',
                    implementation_source='DuelMessage.GameMessage_Summoning / GameMessage_SpSummoning / GameMessage_Set; GameCard.AnimationLandShake',
                    subset='Publisher meshes, textures and sampled particle curves with explicit native shader/material metadata. Only mapped texture shaders and the original ParticleRing shader port render; unsupported procedural, mask, noise and step layers retain metadata without substitute effects. Fog, random particle emission and material summon Timeline still require separate Unity runtime ports.',
                    pendulum_boundary='Native UpdateData clears inPendulumSummon. The web uses authoritative revision boundaries. Public targets currently omit the 81/83 discriminator, so implicit pendulum inference additionally requires Main1/Main2, no chain, and two public face-up same-controller pendulum-zone cards.',
                    categories=sources, items=list(items.values()))
    (OUT / 'summon-landing-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()
