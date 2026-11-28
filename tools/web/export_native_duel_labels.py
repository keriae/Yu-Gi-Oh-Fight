#!/usr/bin/env python3
"""Export the Mac DuelCardModel's exact power-point background and typography.

The existing AtkDef web font is reused; the card illustration is never edited.
"""
import hashlib
import json

import UnityPy

from shared.paths import ROOT, WEB_CLIENT
SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Built-in/duel'
OUT = WEB_CLIENT / 'assets/mac-duel-labels'


def main():
    env = UnityPy.load(str(SOURCE))
    objects = {obj.path_id: obj for obj in env.objects}
    names = {key: obj.read_typetree().get('m_Name') for key, obj in objects.items()
             if obj.type.name == 'GameObject'}
    transforms = {key: obj.read_typetree() for key, obj in objects.items()
                  if obj.type.name in ('Transform', 'RectTransform')}

    def hierarchy(key):
        value = transforms.get(key)
        if not value:
            return []
        return hierarchy(value['m_Father']['m_PathID']) + [names[value['m_GameObject']['m_PathID']]]

    def components(transform):
        game_object = objects[transform['m_GameObject']['m_PathID']].read_typetree()
        return [objects[entry['component']['m_PathID']] for entry in game_object['m_Component']]

    rows = {}
    for key, transform in transforms.items():
        path = hierarchy(key)
        if path[:1] != ['DuelCardModel']:
            continue
        if path[-1] in ('CardPowerPoint', 'CardLevel', 'MonsterMaterialsRoot', 'PowerPointText'):
            rows[path[-1]] = {key: transform[key] for key in ('m_LocalPosition', 'm_LocalRotation', 'm_LocalScale')}
        if path[-2:] == ['CardPowerPoint', 'PowerPointText']:
            text = next(obj.read_typetree() for obj in components(transform)
                        if obj.type.name == 'MonoBehaviour' and 'm_text' in obj.read_typetree())
            font = objects[text['m_fontAsset']['m_PathID']].read_typetree()
            rows['font'] = {'name': font['m_Name'], 'path': '/assets/mac-card-atkdef.woff2',
                            'font_size': text['m_fontSize'], 'font_style': text['m_fontStyle'],
                            'bounds': transform['m_SizeDelta']}
        if path[-2:] == ['CardPowerPoint', 'Bg']:
            renderer = next(obj.read_typetree() for obj in components(transform)
                            if obj.type.name == 'SpriteRenderer')
            sprite = objects[renderer['m_Sprite']['m_PathID']]
            image = sprite.read().image.convert('RGBA')
            OUT.mkdir(parents=True, exist_ok=True)
            output = OUT / 'power-point-background.png'
            image.save(output, optimize=True)
            rows['background'] = {'name': sprite.read_typetree()['m_Name'],
                                  'path': '/assets/mac-duel-labels/' + output.name,
                                  'color': renderer['m_Color'], 'scale': transform['m_LocalScale'],
                                  'size': renderer['m_Size'], 'width': image.width, 'height': image.height,
                                  'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}
        if path[-1] in ('IconLevel', 'IconLink', 'MonsterMaterialsIcon'):
            renderer = next(obj.read_typetree() for obj in components(transform)
                            if obj.type.name == 'SpriteRenderer')
            sprite = objects[renderer['m_Sprite']['m_PathID']]
            image = sprite.read().image.convert('RGBA')
            OUT.mkdir(parents=True, exist_ok=True)
            output = OUT / (path[-1] + '.png')
            image.save(output, optimize=True)
            rows[path[-1]] = {'path': '/assets/mac-duel-labels/' + output.name,
                             'name': sprite.read_typetree()['m_Name'], 'size': renderer['m_Size'],
                             'scale': transform['m_LocalScale'], 'position': transform['m_LocalPosition'],
                             'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}
    if not {'font', 'background', 'CardPowerPoint', 'CardLevel', 'MonsterMaterialsRoot'} <= rows.keys():
        raise ValueError('The native DuelCardModel label inventory is incomplete')
    (OUT / 'manifest.json').write_text(json.dumps({'schema': 1, 'source_bundle': str(SOURCE.relative_to(ROOT)),
                                                   'items': rows}, indent=2) + '\n')
    print('Exported native power-point background and AtkDef label geometry')


if __name__ == '__main__':
    main()
