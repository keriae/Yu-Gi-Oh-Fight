#!/usr/bin/env python3
"""Export MDPro3's XYZTrailFieldCard01 without a replacement card trajectory.

The Built-in/duel prefab retains its card meshes, short activation track,
stationary CardHL burst and two deterministic single-particle trail emitters.
Run with PYTHONPATH=. .tools/client-ui-resources/bin/python.
"""
from __future__ import annotations
import hashlib
import json
import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import UnityPy
import lz4.block
from UnityPy.helpers.MeshHelper import MeshHandler
from shared.paths import ROOT, WEB_CLIENT
from tools.web.export_native_summon_landings import curve, gradient

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Built-in/duel'
SOUND_SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MDPro3/sound_assets_se_summon_xyz_material.bundle'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
NAME = 'XYZTrailFieldCard01'
RATE = 60


def number(value):
    if not math.isfinite(value):
        raise ValueError('Nonfinite XYZ material value')
    return round(float(value), 6)


def vector(value, axes):
    return [number(value[c]) for c in axes]


def pointer(value):
    return value.get('m_PathID', 0)


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


def export_variant(textures):
    env = UnityPy.load(str(SOURCE))
    prefab = next(value for path, value in env.container.items()
                  if path.endswith('/xyztrailfieldcard01.prefab'))
    objects = prefab.assetsfile.objects
    # Retain the local object map: external shaders can share local path IDs.
    for dependency in ('materials', 'shaders', 'textures'):
        env.load_file(str(SOURCE.parent / dependency))
    trees = {}

    def read(key):
        if key not in trees:
            trees[key] = objects[key].read_typetree()
        return trees[key]

    transform_ids, components, paths = [], {}, {}

    def visit(go, parent_path=''):
        game_object = read(go)
        ids = [pointer(item['component']) for item in game_object['m_Component']]
        transform = next(key for key in ids if objects[key].type.name == 'Transform')
        paths[transform] = parent_path + '/' + game_object['m_Name'] if parent_path else game_object['m_Name']
        transform_ids.append(transform)
        components[go] = ids
        for child in read(transform)['m_Children']:
            visit(pointer(read(pointer(child))['m_GameObject']), paths[transform])

    visit(prefab.path_id)
    indices = {key: index for index, key in enumerate(transform_ids)}
    go_nodes = {pointer(read(key)['m_GameObject']): index for key, index in indices.items()}
    nodes = []
    for key in transform_ids:
        transform = read(key)
        go = read(pointer(transform['m_GameObject']))
        parent = pointer(transform['m_Father'])
        nodes.append(dict(name=go['m_Name'], path=paths[key], parent=indices.get(parent),
                          position=vector(transform['m_LocalPosition'], 'xyz'),
                          rotation=vector(transform['m_LocalRotation'], 'xyzw'),
                          scale=vector(transform['m_LocalScale'], 'xyz'), active=bool(go['m_IsActive'])))

    director = next(read(key) for key in components[prefab.path_id]
                    if objects[key].type.name == 'PlayableDirector')
    playable = read(pointer(director['m_PlayableAsset']))
    native_tracks = [read(pointer(item)) for item in playable['m_Tracks']]
    duration = max(clip['m_Start'] + clip['m_Duration'] for track in native_tracks for clip in track.get('m_Clips', []))
    references = dict(director['m_ExposedReferences']['m_References'])
    controls, tracks = {}, []
    for track in native_tracks:
        if track.get('m_Muted'):
            continue
        for clip in track.get('m_Clips', []):
            asset = read(pointer(clip['m_Asset']))
            exposed = asset.get('sourceGameObject', {}).get('exposedName')
            if exposed in references:
                go = pointer(references[exposed])
                controls[go] = dict(start=number(clip['m_Start'] * 1000),
                                    end=number((clip['m_Start'] + clip['m_Duration']) * 1000),
                                    active=bool(asset['active']))
    for binding in director['m_SceneBindings']:
        track = read(pointer(binding['key']))
        go = pointer(binding['value'])
        if go not in go_nodes or 'm_PostPlaybackState' not in track:
            raise ValueError('Unmapped XYZ material Timeline binding')
        tracks.append(dict(node=go_nodes[go], property='active', post=track['m_PostPlaybackState'],
                           intervals=[[number(c['m_Start'] * 1000), number((c['m_Start'] + c['m_Duration']) * 1000)]
                                      for c in track['m_Clips']]))

    def texture(key):
        native = objects[key].read()
        image = native.image.convert('RGBA')
        filename = 'xyz-material-' + re.sub('[^a-z0-9]+', '-', native.m_Name.lower()).strip('-') + '-' + digest(image.tobytes())[:12] + '.png'
        target = OUT / filename
        image.save(target, optimize=True)
        url = '/assets/mac-duel-effects/' + filename
        textures[filename] = dict(path=url, name=native.m_Name, source_bundle=str(SOURCE.relative_to(ROOT)),
                                  object_id=str(key), width=image.width, height=image.height,
                                  native_color_space=native.m_ColorSpace, sha256=digest(target.read_bytes()))
        return url

    def material(key, particle=False):
        tree = read(key)
        native = objects[key].read()
        shader = native.m_Shader.read()
        shader_tree = shader.object_reader.read_typetree()
        properties = tree['m_SavedProperties']
        floats, colors = dict(properties['m_Floats']), dict(properties['m_Colors'])
        state = shader.m_ParsedForm.m_SubShaders[0].m_Passes[0].m_State

        def value(item):
            return floats.get(item.name, item.val)

        main = dict(properties['m_TexEnvs']).get('_MainTex') or dict(properties['m_TexEnvs']).get('_Texture2D', {})
        tint = vector(colors.get('_TintColor', dict(r=1, g=1, b=1, a=1)), 'rgba')
        export_texture = particle or tree['m_Name'] == 'DummyCardHandSideForTL'
        result = dict(name=tree['m_Name'], texture=texture(pointer(main['m_Texture'])) if export_texture and pointer(main.get('m_Texture', {})) else None,
                      textureST=vector(main.get('m_Scale', dict(x=1, y=1)), 'xy') + vector(main.get('m_Offset', dict(x=0, y=0)), 'xy'),
                      tint=tint, renderState=dict(cull=int(value(state.culling)), depthWrite=bool(value(state.zWrite)),
                                                 depthTest=int(value(state.zTest)), srcBlend=int(value(state.rtBlend0.srcBlend)),
                                                 dstBlend=int(value(state.rtBlend0.destBlend)),
                                                 srcBlendAlpha=int(value(state.rtBlend0.srcBlendAlpha)),
                                                 dstBlendAlpha=int(value(state.rtBlend0.destBlendAlpha))))
        if not particle:
            return result
        blob = bytes(shader_tree['compressedBlob'])
        decoded = lz4.block.decompress(blob, uncompressed_size=shader_tree['decompressedLengths'][0][0])
        fragment = next(part for part in re.findall(rb'#[^\0]+', decoded) if b'fragment Mtl_FragmentOut' in part)
        result['shader'] = dict(kind='xyz-core' if shader.m_ParsedForm.m_Name.endswith('/XYZInMesh01') else 'particle-add',
                                name=shader.m_ParsedForm.m_Name, compressedSha256=digest(blob), decodedSha256=digest(decoded),
                                fragmentSha256=digest(fragment),
                                floats={name: number(v) for name, v in floats.items()},
                                colors={name: vector(v, 'rgba') for name, v in colors.items()})
        return result

    geometries, renderers, layers, trails = {}, [], [], []
    for go, ids in components.items():
        for key in ids:
            kind = objects[key].type.name
            if kind == 'MeshRenderer':
                renderer = read(key)
                mesh_filter = next(read(item) for item in ids if objects[item].type.name == 'MeshFilter')
                mesh = objects[pointer(mesh_filter['m_Mesh'])].read()
                if mesh.m_Name not in geometries:
                    handler = MeshHandler(mesh)
                    handler.process()
                    geometries[mesh.m_Name] = dict(positions=[number(v) for row in handler.m_Vertices for v in row[:3]],
                                                  uv=[number(v) for row in handler.m_UV0 for v in row[:2]],
                                                  indices=[int(v) for sub in handler.get_triangles() for tri in sub for v in tri])
                mat = material(pointer(renderer['m_Materials'][0]))
                face = 'front' if mat['name'] == 'DummyCardHandFrontForTL' else 'back' if mat['name'] == 'DummyCardHandBackForTL' else 'static'
                renderers.append(dict(node=go_nodes[go], kind=face, geometry=mesh.m_Name, texture=mat['texture'] if face == 'static' else None,
                                      color=mat['tint'], enabled=bool(renderer['m_Enabled']), renderState=mat['renderState']))
            elif kind == 'ParticleSystem':
                particle = read(key)
                emission = particle['EmissionModule']
                if not emission['enabled']:
                    continue  # CardHLSet is an invisible emitter/container.
                if particle['ShapeModule']['enabled'] or curve(emission['rateOverTime'], 0) or curve(emission['rateOverDistance'], 0):
                    raise ValueError('XYZ material emitter is no longer a fixed single burst')
                burst = emission['m_Bursts'][0]
                if emission['m_BurstCount'] != 1 or curve(burst['countCurve'], 0) != 1 or burst['probability'] != 1:
                    raise ValueError('XYZ material burst is nondeterministic')
                renderer = next(read(item) for item in ids if objects[item].type.name == 'ParticleSystemRenderer')
                is_trail = particle['TrailModule']['enabled']
                mat = material(pointer(renderer['m_Materials'][1 if is_trail else 0]), particle=True)
                initial, size, color = (particle[n] for n in ('InitialModule', 'SizeModule', 'ColorModule'))
                life = curve(initial['startLifetime'], 0)
                control = controls[go]
                start_color = gradient(initial['startColor'], 0)
                multiplier = 2 if mat['shader']['kind'] == 'particle-add' else 1
                base_color = [a * b * multiplier for a, b in zip(start_color, mat['tint'])]
                delay = control['start'] + (curve(particle['startDelay'], 0) + burst['time']) * 1000
                common = dict(node=go_nodes[go], name=read(go)['m_Name'], control=control,
                              delay=number(delay), lifetime=number(life * 1000), texture=mat['texture'],
                              textureST=mat['textureST'], renderState=mat['renderState'], shader=mat['shader'])
                if is_trail:
                    trail, velocity = particle['TrailModule'], particle['VelocityModule']
                    base_speed = curve(initial['startSpeed'], 0)
                    radial = curve(velocity['radial'], 0) if velocity['enabled'] else 0
                    widths, colors, life_colors = [], [], []
                    for step in range(33):
                        time = step / 32
                        widths.append(number(curve(trail['widthOverTrail'], time) * curve(initial['startSize'], 0)))
                        colors.append([number(a * b) for a, b in zip(base_color, gradient(trail['colorOverTrail'], time))])
                        life_colors.append([number(a * b) for a, b in zip(gradient(trail['colorOverLifetime'], time),
                                                                      gradient(color['gradient'], time) if color['enabled'] else [1] * 4)])
                    trails.append(dict(**common, speed=number(base_speed + radial), baseSpeed=number(base_speed), radialSpeed=number(radial),
                                       births=[number(burst['time'] * 1000)], widths=widths, colors=colors, lifeColors=life_colors,
                                       trailLifetime=number(curve(trail['lifetime'], 0) * life * 1000),
                                       nativeLifetimeMultiplier=number(curve(trail['lifetime'], 0)),
                                       dieWithParticles=bool(trail['dieWithParticles']), textureMode=trail['textureMode'],
                                       minVertexDistance=number(trail['minVertexDistance']), ratio=number(trail['ratio']),
                                       widthMultiplier=number(trail['widthOverTrail']['scalar']),
                                       alignment=renderer['m_RenderAlignment']))
                else:
                    scales, colors = [], []
                    for step in range(33):
                        time = step / 32
                        axes = [curve(initial[name], 0) for name in ('startSize', 'startSizeY', 'startSizeZ')]
                        if not initial['size3D']:
                            axes = [axes[0]] * 3
                        if size['enabled']:
                            axes = [v * curve(size[('curve', 'y', 'z')[axis] if size['separateAxes'] else 'curve'], time) for axis, v in enumerate(axes)]
                        scales.append([number(v) for v in axes])
                        colors.append([number(a * b) for a, b in zip(base_color, gradient(color['gradient'], time) if color['enabled'] else [1] * 4)])
                    layers.append(dict(**common, scales=scales, colors=colors,
                                       billboard=renderer['m_RenderMode'] == 0 and renderer['m_RenderAlignment'] == 0))
    return dict(duration=number(duration * 1000), nodes=nodes, renderers=renderers, geometries=geometries,
                tracks=tracks, layers=layers, trails=trails,
                source_bundle=str(SOURCE.relative_to(ROOT)), source_sha256=digest(SOURCE.read_bytes()))


def export_sound():
    from imageio_ffmpeg import get_ffmpeg_exe
    clip = next(obj.read() for obj in UnityPy.load(str(SOUND_SOURCE)).objects if obj.type.name == 'AudioClip')
    sample_name, payload = next(iter(clip.samples.items()))
    target = OUT / 'xyz-material-se-summon-xyz-material.ogg'
    copied = payload.startswith(b'OggS')
    if copied:
        target.write_bytes(payload)
    else:
        with tempfile.TemporaryDirectory(prefix='.xyz-material-audio-', dir=OUT) as directory:
            sample = Path(directory) / Path(sample_name).name
            staged = Path(directory) / target.name
            sample.write_bytes(payload)
            subprocess.run([shutil.which('ffmpeg') or get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-y', '-i', str(sample),
                            '-c:a', 'libvorbis', '-q:a', '5', '-fflags', '+bitexact', '-flags:a', '+bitexact', str(staged)], check=True)
            staged.replace(target)
    return dict(path='/assets/mac-duel-effects/' + target.name, object_name=clip.m_Name,
                source_bundle=str(SOUND_SOURCE.relative_to(ROOT)), duration=number(clip.m_Length * 1000),
                frequency=clip.m_Frequency, channels=clip.m_Channels,
                native_sample_sha256=digest(payload), sha256=digest(target.read_bytes()),
                conversion='native-ogg-copy' if copied else 'native-audio-vorbis')


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    textures = {}
    variant = export_variant(textures)
    audio = export_sound()
    # Preserve all installed sound aliases; the web audio bus looks up the
    # original uppercase name emitted by the scene's MDPro3 material path.
    from tools.web.export_native_duel_audio import existing_records, write_manifest
    records = existing_records()
    records['SE_SUMMON_XYZ_MATERIAL'] = dict(event='SE_SUMMON_XYZ_MATERIAL', **audio)
    records['SE_SUMMON_XYZ_MATERIAL']['path'] = audio['path'].lstrip('/')
    records['SE_SUMMON_XYZ_MATERIAL']['duration'] = audio['duration'] / 1000
    write_manifest(list(records.values()))
    data = dict(schema=1, rate=RATE, coordinate_system='unity-left-handed', variants={NAME: variant}, sound=audio['path'])
    (OUT / 'xyz-material-data.js').write_text('/** Generated from MDPro3 Built-in/duel XYZTrailFieldCard01 by export_native_xyz_material.py. */\nexport const NATIVE_XYZ_MATERIAL = ' + json.dumps(data, separators=(',', ':')) + ';\n')
    manifest = dict(schema=1, source='MDPro3 publisher XYZTrailFieldCard01',
                    implementation_source='GameCard.UpdateMove Xyz Material, MonsterZone to Extra|Overlay',
                    subset='Original card meshes and activation track, CardHL burst and two fixed single-particle ribbons. Card fake lighting uses unlit materials; trail shaders retain the original Metal fragment equations.',
                    variant=dict(name=NAME, duration=variant['duration'], source_bundle=variant['source_bundle'], source_sha256=variant['source_sha256']),
                    items=list(textures.values()), audio=audio)
    (OUT / 'xyz-material-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    print(f'Exported XYZ material: {len(variant["renderers"])} card meshes, {len(variant["layers"])} burst and {len(variant["trails"])} ribbons')


if __name__ == '__main__':
    main()
