#!/usr/bin/env python3
"""Export the shipped fxp_bff_active_001 fixed card invocation mesh particle.

The native external mesh 10210 is Unity's unit Quad. Random background bursts
remain owned by Unity; no substitute rings or authored web motion are added.
"""
import hashlib
import json
import re
import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler
from shared.paths import ROOT, WEB_CLIENT
from tools.web.export_native_chain_timelines import number, vector, pointer, digest
OUT = WEB_CLIENT / 'assets/mac-duel-effects'

def export_activation(textures, source=None, names=('card_invction',), prefix='card-activation-'):
    from tools.web.export_native_summon_landings import curve, gradient
    source = source or ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects/Buff/fxp_bff_active_001'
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
        if name not in names: continue
        renderer = renderers[go]; material = trees[pointer(renderer['m_Materials'][0])]
        texture = None
        for _, value in material['m_SavedProperties']['m_TexEnvs']:
            texture_id = pointer(value['m_Texture'])
            if not texture_id: continue
            native = objects[texture_id].read(); image = native.image.convert('RGBA')
            filename = prefix + re.sub('[^a-z0-9]+', '-', native.m_Name.lower()).strip('-') + '-' + hashlib.sha256(image.tobytes()).hexdigest()[:12] + '.png'
            target = OUT / filename
            if not target.exists(): image.save(target, optimize=True)
            texture = '/assets/mac-duel-effects/' + filename
            textures[filename] = dict(path=texture, name=native.m_Name, source_bundle=str(source.relative_to(ROOT)),
                                     object_id=str(texture_id), width=image.width, height=image.height, sha256=digest(target))
            break
        geometry = None; mesh_id = pointer(renderer.get('m_Mesh', {})) if renderer['m_RenderMode'] == 4 else 0
        if mesh_id and mesh_id in objects:
            native = objects[mesh_id].read(); geometry = native.m_Name
            handler = MeshHandler(native); handler.process()
            geometries[geometry] = dict(positions=[number(v) for row in handler.m_Vertices for v in row[:3]],
                uv=[number(v) for row in handler.m_UV0 for v in row[:2]],
                indices=[int(v) for submesh in handler.get_triangles() for triangle in submesh for v in triangle])
        if mesh_id and mesh_id not in objects and not (renderer['m_Mesh']['m_FileID'] == 1 and mesh_id == 10210):
            raise ValueError('Unsupported external native activation mesh')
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
    textures = {}
    data = export_activation(textures)
    if len(data['layers']) != 1: raise ValueError('Native activation principal particle is missing')
    data['deckTop'] = export_activation(textures, ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects/Other/fxp_card_decide_deck_001', ('flash',), 'deck-confirm-')
    data['schema'] = 1
    data['prefab'] = 'fxp_bff_active_001'
    (OUT / 'card-activation-data.js').write_text('/** Generated by tools/web/export_native_card_activation.py; native card invocation particle. */\nexport const NATIVE_CARD_ACTIVATION = ' + json.dumps(data, separators=(',', ':')) + ';\n')
    manifest = dict(schema=1, source_bundle=data['source_bundle'], source_sha256=data['source_sha256'],
                    layers=[layer['name'] for layer in data['layers']], deckTop=dict(source_bundle=data['deckTop']['source_bundle'], source_sha256=data['deckTop']['source_sha256'], layers=[layer['name'] for layer in data['deckTop']['layers']]), items=list(textures.values()),
                    subset='Original unit Quad, local transforms, scale/colour/rotation curves and emissive texture. Random background particle bursts are omitted.')
    (OUT / 'card-activation-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print('Exported original card invocation particle:', len(textures), 'textures')

if __name__ == '__main__': main()
