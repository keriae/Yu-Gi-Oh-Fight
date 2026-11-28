#!/usr/bin/env python3
"""Export the ten original TextureContainer chain digit sprites and ring.

Only the Mac UI bundle's authored sprites are decoded; this command does not
convert the full texture inventory or fabricate an approximation of a digit.
"""
import hashlib
import json
import re
import UnityPy
from PIL import Image

from shared.paths import ROOT, WEB_CLIENT
BUNDLES=ROOT/'vendor/MDPro3-mac/StandaloneOSX/MDPro3'
OUT=WEB_CLIENT/'assets/mac-duel-effects'

def main():
    env=UnityPy.load(str(BUNDLES/'prefab_assets_scriptableobjects.bundle'),str(BUNDLES/'texture_assets_all.bundle'))
    objects={obj.path_id:obj for obj in env.objects}
    container=next(obj.read_typetree() for obj in env.objects if obj.type.name=='MonoBehaviour' and obj.read_typetree().get('m_Name')=='TextureContainer')
    OUT.mkdir(parents=True,exist_ok=True);records=[];digits={}
    for name,pointer in container.items():
        if not re.fullmatch('chainCircleNum[0-9]',name) or not isinstance(pointer,dict):continue
        obj=objects.get(pointer.get('m_PathID'))
        if obj is None:raise ValueError('Native chain sprite not found: '+name)
        data=obj.read();image=data.image.convert('RGBA');path=OUT/(name+'.png');image.save(path,optimize=True);digits[int(name[-1])]=image
        records.append({'name':name,'object_name':data.m_Name,'path':path.name,'width':image.width,'height':image.height,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
        print(f'Exported {name}: {image.width}x{image.height}',flush=True)
    if len(digits)!=10:raise ValueError('Native chain digit inventory incomplete')
    for obj in env.objects:
        if obj.type.name!='Sprite':continue
        data=obj.read()
        if data.m_Name not in ('chain_circle_s_base','_images_chain_01'):continue
        image=data.image;path=OUT/(data.m_Name+'.png');image.save(path,optimize=True)
        records.append({'name':data.m_Name,'path':path.name,'width':image.width,'height':image.height,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
        print(f'Exported {data.m_Name}: {image.width}x{image.height}',flush=True)
    width=max(image.width for image in digits.values());height=max(image.height for image in digits.values());atlas=Image.new('RGBA',(width*4,height*3))
    for number,image in digits.items():atlas.alpha_composite(image,(number%4*width+(width-image.width)//2,number//4*height+(height-image.height)//2))
    atlas.save(OUT/'chain-digits.png',optimize=True)
    (OUT/'chain-manifest.json').write_text(json.dumps({'schema':1,'source_bundle':str((BUNDLES/'texture_assets_all.bundle').relative_to(ROOT)),'items':records,'atlas':{'path':'chain-digits.png','columns':4,'rows':3,'cell_width':width,'cell_height':height}},separators=(',',':'))+'\n')

if __name__=='__main__':main()
