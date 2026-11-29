#!/usr/bin/env python3
"""Decode the Mac picker prefab's own status sprites and location symbols."""
import hashlib
import json
import UnityPy
from PIL import Image

from shared.paths import ROOT, CONTENT, WEB_CLIENT
BUNDLES = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MDPro3'
OUT = WEB_CLIENT / 'assets/mac-duel-popup'

def main():
    env = UnityPy.load(*(str(BUNDLES / name) for name in (
        'prefab_assets_ui.bundle', 'prefab_assets_scriptableobjects.bundle',
        'texture_assets_all.bundle')))
    objects = {obj.path_id: obj for obj in env.objects}
    container = next(obj.read_typetree() for obj in env.objects
        if obj.type.name == 'MonoBehaviour'
        and obj.read_typetree().get('m_Name') == 'TextureContainer')
    item = next(obj.read_typetree() for obj in env.objects
        if obj.type.name == 'MonoBehaviour' and 'cardFace' in obj.read_typetree())
    OUT.mkdir(parents=True, exist_ok=True)
    records = []
    def save(name, sprite, source):
        data = sprite.read(); image = data.image.convert('RGBA')
        path = OUT / (name + '.png'); image.save(path, optimize=True)
        records.append(dict(name=name, object_name=data.m_Name, path=path.name,
            source=source, object_id=str(sprite.path_id), width=image.width,
            height=image.height, sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
        print(f'Exported {name}: {image.width}x{image.height}', flush=True)
    for name in ('locationHand', 'locationDeck', 'locationExtra', 'locationGrave',
        'locationRemoved', 'locationOverlay', 'locationMyField', 'locationOpField',
        'locationSearch', 'typeLevel', 'typeRank', 'typeLink', 'typePendulum'):
        save(name, objects[container[name]['m_PathID']], 'TextureContainer.' + name)
    for name, key in (('cardBack', 'cardBack'), ('tuner', 'tunerIcon'),
        ('checkOn', 'checkOn'), ('orderBase', 'orderBase'), ('chain', 'chain'),
        ('target', 'target')):
        obj = objects[item[key]['m_PathID']]
        data = obj.read_typetree()
        if obj.type.name == 'GameObject':
            data = next(objects[entry['component']['m_PathID']].read_typetree()
                for entry in data['m_Component']
                if 'm_Sprite' in objects[entry['component']['m_PathID']].read_typetree())
        save(name, objects[data['m_Sprite']['m_PathID']], 'PopupDuelSelectCardItem.' + key)
    # The classic rule popups retain the publisher's transparent frame and
    # faint tiled line material when the 3D scene composition is inactive.
    for name, object_name in (
        ('classicWindowFrame', 'GUI_Global_Window_Frame2'),
        ('classicWindowLine', 'GUI_Global_Window_Line')):
        sprite = next(obj for obj in env.objects if obj.type.name == 'Sprite'
            and obj.read_typetree().get('m_Name') == object_name)
        save(name, sprite, 'PopupDuel classic background.' + object_name)
    atlas = CONTENT / 'client-ui/duel-scenes/action-glyphs-v2.png'
    image = Image.open(atlas).convert('RGBA')
    for name, (x, y, width, height) in (
        ('decide', (109, 323, 71, 25)), ('cancel', (203, 319, 75, 29))):
        cropped = image.crop((x, 384-y-height, x+width, 384-y))
        path = OUT / (name + '.png'); cropped.save(path, optimize=True)
        records.append(dict(name=name, path=path.name, source=str(atlas.relative_to(ROOT)),
            crop=[x,y,width,height], width=width, height=height,
            sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
    (OUT / 'manifest.json').write_text(json.dumps(dict(schema=1,
        source_bundle=str((BUNDLES / 'texture_assets_all.bundle').relative_to(ROOT)),
        picker_geometry=dict(step=150, card=[110,160], group_end_width=145,
            group_width=180, head=[80,40], location=[30,30], check=[50,50],
            chain=[120,120], target=[60,60], status_font=14), items=records),
        ensure_ascii=False, separators=(',', ':')) + '\n')

if __name__ == '__main__': main()
