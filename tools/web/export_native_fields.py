#!/usr/bin/env python3
"""Export the installed Mac field/grave/stand meshes, native anchors and pixels.

Run with .tools/client-ui-resources/bin/python. IDs are resolved by Items, not
guessed from bundle names. Each selected ID exports both authored sides; the
field records its corresponding native grave/stand for the 8888 preference.
Compressed Unity animator/shader programs remain explicitly static.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import UnityPy
from tools.web.export_native_mates import ROOT, ASSETS, CLIENT, export_mate, write_json

def inventory():
    env=UnityPy.load(str(CLIENT/'MDPro3/prefab_assets_scriptableobjects.bundle'))
    for obj in env.objects:
        if obj.type.name!='MonoBehaviour':continue
        data=obj.read_typetree()
        if 'mates' in data:return {category:[item for item in data[key] if not item.get('notReady')] for category,key in [('field','mats'),('grave','graves'),('stand','stands')]}
    raise ValueError('Native Items inventory not found')

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--id',type=int,action='append')
    parser.add_argument('--all',action='store_true')
    parser.add_argument('--category',choices=['field','grave','stand','all'],default='field')
    parser.add_argument('--icons',type=Path,help='Native icon metadata to merge before exporting')
    parser.add_argument('--max-bytes',type=int,default=500*1024*1024,help='Bound referenced field/grave/stand geometry and shared PNG bytes')
    args=parser.parse_args()
    if not args.all and not args.id: parser.error('Choose --all or one or more --id')
    records=inventory();manifest=ASSETS/'manifest.json';data=json.loads(manifest.read_text())
    entries={(item['category'],str(item['id'])):item for item in data['items']}
    if args.icons:
        for icon in json.loads(args.icons.read_text()):
            key=(icon['category'],str(icon['id']))
            if key in entries: entries[key].update(icon)
            else: data['items'].append(icon);entries[key]=icon
        write_json(manifest,data)
    failed=[];exported={};textures=set();model_paths=set()
    def referenced_bytes():
        return sum((ASSETS/path).stat().st_size for path in textures|model_paths)
    def export(category,record):
        key=(category,str(record['id']))
        if key in exported: return exported[key]
        variants={}
        for side in ('near','far'):
            path=CLIENT/'MasterDuel'/(record['path']+'_'+side)
            if not path.is_file():raise ValueError('Native bundle unavailable: '+str(path))
            result=export_mate({'id':record['id'],'path':str(path.relative_to(ROOT))},category,side,shared_textures=True)
            variants[side]=result;model_paths.add(result['model_path'])
            model=json.loads((ASSETS/result['model_path']).read_text())
            for material in model['materials']:
                for texture in material.get('textures',{}).values(): textures.add(texture['path'])
            print(f'Exported {category} {record["id"]} {side}: {result["model_meshes"]} meshes, {result["model_vertices"]} vertices',flush=True)
        if referenced_bytes()>args.max_bytes:raise ValueError('Native appearance export exceeds configured resource bound')
        exported[key]=variants
        entry=entries.get(key)
        if entry is not None:entry['side_models']=variants
        return variants
    categories=list(records) if args.category=='all' else [args.category]
    for category in categories:
        for record in records[category]:
            if not args.all and record['id'] not in args.id:continue
            try:
                key=(category,str(record['id']));entry=entries.get(key)
                if entry is None:raise ValueError('Appearance icon entry unavailable: '+str(key))
                entry['side_models']=export(category,record)
                if category=='field':
                    attachments={}
                    # GetSameCode matches actual resource suffixes, including
                    # limited/u variants, rather than an invented numeric ID.
                    suffix=Path(record['path']).name.removeprefix('Mat_')
                    for child_category,prefix in [('grave','Grave_'),('stand','AvatarStand_')]:
                        child=next((item for item in records[child_category] if Path(item['path']).name==prefix+suffix),None)
                        if child:attachments[child_category]={'id':str(child['id']),'side_models':export(child_category,child)}
                    entry['field_attachments']=attachments
                write_json(manifest,data)
            except Exception as error:
                failed.append({'category':category,'id':record['id'],'error':str(error)})
                print(f'Failed {category} {record["id"]}: {error}',flush=True)
                if referenced_bytes()>args.max_bytes:
                    print('Resource bound reached; remaining exports were not attempted',flush=True);break
        if referenced_bytes()>args.max_bytes:break
    report={'exported_items':len(exported),'models':len(model_paths),'shared_textures':len(textures),
            'referenced_bytes':referenced_bytes(),'failed':failed}
    print(json.dumps(report,ensure_ascii=False),flush=True)
    return 1 if failed else 0

if __name__=='__main__':raise SystemExit(main())
