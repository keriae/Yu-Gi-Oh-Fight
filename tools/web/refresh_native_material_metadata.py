#!/usr/bin/env python3
"""Refresh source shader state/texture color space without changing geometry.

This is useful when material conversion evolves after expensive Idle exports.
It reads only installed bundles and exported assets, never account storage.
"""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
import time
from types import SimpleNamespace
import UnityPy
from tools.web.export_native_mates import ASSETS, ROOT, sha, write_json
from tools.web.native_unity_material import native_material_metadata


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--report',type=Path)
    args=parser.parse_args()
    manifest=ASSETS/'manifest.json';catalog=json.loads(manifest.read_text())
    model_paths=set()
    for entry in catalog['items']:
        if entry['category'] not in ('mate','field','grave','stand'):continue
        if entry.get('model_path'):model_paths.add(entry['model_path'])
        model_paths.update(descriptor['model_path'] for descriptor in entry.get('side_models',{}).values())
    report={'models':0,'materials':0,'premultiplied_materials':0,'alpha_clip_materials':0,'texture_color_spaces':Counter(),'failures':[]}
    started=time.monotonic();hashes={}
    resources=ROOT/'vendor/MDPro3-mac/MDPro3.app/Contents/Resources/Data/Resources'
    dependencies=[resources/name for name in ('unity default resources','unity_builtin_extra')]
    for relative in sorted(model_paths):
        path=ASSETS/relative;model=json.loads(path.read_text())
        try:
            env=UnityPy.load(str(ROOT/model['source_bundle']),*(str(path) for path in dependencies if path.is_file()))
            materials={}
            for obj in env.objects:
                if obj.type.name=='Material':
                    material=obj.read();materials.setdefault(material.m_Name,[]).append(material)
            for exported in model['materials']:
                candidates=materials.get(exported['name'],[])
                def matches(candidate):
                    slots=dict(candidate.m_SavedProperties.m_TexEnvs)
                    for texture in exported.get('textures',{}).values():
                        slot=slots.get(texture['property'])
                        if slot is None or not slot.m_Texture or slot.m_Texture.read().m_Name!=texture['name']:return False
                    return candidate.m_Shader.read().m_ParsedForm.m_Name==exported['native']['shader']
                candidate=next((candidate for candidate in candidates if matches(candidate)),None)
                if candidate is None:raise ValueError('Original material identity not found: '+exported['name'])
                native=exported['native']
                colors={name:SimpleNamespace(**dict(zip('rgba',values))) for name,values in native.get('colors',{}).items()}
                exported['native']=native_material_metadata(candidate,native.get('floats',{}),colors)
                report['materials']+=1
                report['premultiplied_materials']+=int(exported['native']['premultiplied_alpha'])
                report['alpha_clip_materials']+=int(exported['native']['alpha_clip'])
                slots=dict(candidate.m_SavedProperties.m_TexEnvs)
                for texture in exported.get('textures',{}).values():
                    original=slots[texture['property']].m_Texture.read()
                    color_space=int(original.m_ColorSpace)
                    if color_space not in (0,1):raise ValueError('Unknown native texture color space: '+str(color_space))
                    texture.update(native_color_space=color_space,color_space='linear' if color_space==0 else 'srgb')
                    report['texture_color_spaces'][texture['color_space']]+=1
            write_json(path,model);hashes[relative]=sha(path);report['models']+=1
            print('Refreshed native material metadata '+model['id']+('/'+model['side'] if model.get('side') else ''),flush=True)
        except Exception as error:
            report['failures'].append({'model':relative,'error':str(error)})
            print('Failed '+relative+': '+str(error),flush=True)
    def update(descriptor):
        if descriptor.get('model_path') in hashes:descriptor['model_sha256']=hashes[descriptor['model_path']]
    for entry in catalog['items']:
        update(entry)
        for descriptor in entry.get('side_models',{}).values():update(descriptor)
        for attachment in entry.get('field_attachments',{}).values():
            for descriptor in attachment.get('side_models',{}).values():update(descriptor)
    write_json(manifest,catalog)
    report['texture_color_spaces']=dict(report['texture_color_spaces']);report['elapsed_seconds']=round(time.monotonic()-started,3)
    if args.report:write_json(args.report,report)
    print(json.dumps(report,ensure_ascii=False),flush=True)
    return 1 if report['failures'] else 0


if __name__=='__main__':raise SystemExit(main())
