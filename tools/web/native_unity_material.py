"""Read the shader-declared texture and actual forward-pass render state.

Saved Unity materials may retain properties from a previously used shader;
those stale fields must not choose the current material's base texture.
"""
from __future__ import annotations


def native_vertex_colors(mesh, handler, finite):
    rows = getattr(handler, 'm_Colors', None)
    if not rows:
        return []
    channels = mesh.m_VertexData.m_Channels
    format_id = channels[3].format if len(channels) > 3 else 0
    # MeshHandler exposes UNorm integer storage as raw integers. GPU vertex
    # fetch normalizes these formats before the original shader receives them.
    divisor = {2: 255.0, 3: 127.0, 4: 65535.0, 5: 32767.0}.get(format_id, 1.0)
    return [finite(max(-1.0, v / divisor) if format_id in (3, 5) else v / divisor) for row in rows for v in row[:4]]


def native_material_metadata(material, floats, colors):
    shader = material.m_Shader.read().m_ParsedForm
    properties = {prop.m_Name: prop for prop in shader.m_PropInfo.m_Props}
    subshader = shader.m_SubShaders[0]
    tags = dict(subshader.m_Tags.tags)
    passes = subshader.m_Passes
    forward = next((p for p in passes if p.m_State.m_Name in ('Universal Forward', 'FORWARD', 'ForwardLit', 'Unlit')), passes[0])
    state = forward.m_State

    def value(item):
        return float(floats.get(item.name, item.val))

    blend = state.rtBlend0
    keywords = list(getattr(material, 'm_ValidKeywords', None) or [])
    if not keywords:
        keywords = str(getattr(material, 'm_ShaderKeywords', '') or '').split()
    texture_names = [name for name, prop in properties.items() if prop.m_Type == 4 and not name.startswith('unity_')]
    primary = next((name for name in ('_Texture2D', '_BaseMap', '_MainTex', '_Texture', '_DiffuseTex') if name in texture_names), None)
    if primary is None:
        candidates = [name for name in texture_names if properties[name].m_Description.lower().replace(' ', '') in ('texture', 'texture2d', 'maintexture', 'basemap', 'basecolor', 'diffuse', 'diffusetexture')]
        if len(candidates) == 1:
            primary = candidates[0]
        elif len(texture_names) == 1 and not any(word in (texture_names[0] + properties[texture_names[0]].m_Description).lower() for word in ('normal', 'bump', 'mask', 'specular', 'environment')):
            primary = texture_names[0]
    color_property = next((name for name in ('_BaseColor', '_Color', '_TintColor') if name in properties and name in colors), None)
    source, destination = value(blend.srcBlend), value(blend.destBlend)
    transparent = tags.get('RenderType') == 'Transparent' or floats.get('_Surface') == 1 or (source, destination) != (1, 0)
    normal_property = next((name for name in ('_Normal2D', '_BumpMap', '_NormalMap') if name in texture_names), None)
    return {'shader': shader.m_Name, 'tags': tags, 'texture_property': primary, 'normal_property': normal_property, 'color_property': color_property,
            'unlit': tags.get('UniversalMaterialType') == 'Unlit' or tags.get('ShaderGraphTargetId') == 'UniversalUnlitSubTarget' or '/Unlit' in shader.m_Name or shader.m_Name.startswith('Unlit/'),
            'transparent': bool(transparent), 'cull': int(value(state.culling)), 'depth_write': bool(value(state.zWrite)),
            'src_blend': int(source), 'dst_blend': int(destination),
            'src_blend_alpha': int(value(blend.srcBlendAlpha)), 'dst_blend_alpha': int(value(blend.destBlendAlpha)),
            'blend_op': int(value(blend.blendOp)), 'blend_op_alpha': int(value(blend.blendOpAlpha)),
            'color_mask': int(value(blend.colMask)),
            'valid_keywords': keywords, 'premultiplied_alpha': '_ALPHAPREMULTIPLY_ON' in keywords,
            'alpha_to_mask': bool(value(state.alphaToMask)) if hasattr(state, 'alphaToMask') else False,
            # AvatarShader1's compiled fragment explicitly discards below .5,
            # independent of any saved _AlphaClip property (MSL 435-451).
            'alpha_clip': bool(floats.get('_AlphaClip') or '_ALPHATEST_ON' in keywords or tags.get('RenderType') == 'TransparentCutout' or shader.m_Name == 'Shader Graphs/AvatarShader1'),
            'cutoff': .5 if shader.m_Name == 'Shader Graphs/AvatarShader1' else float(floats.get('_Cutoff', floats.get('_AlphaClipThreshold', .5))),
            'hidden': bool(shader.m_Name == 'Shader Graphs/AvatarShader1' and floats.get('_Hide')),
            'floats': {name: float(v) for name, v in floats.items() if name in properties},
            'colors': {name: [float(getattr(v, component)) for component in 'rgba'] for name, v in colors.items() if name in properties}}
