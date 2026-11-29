#!/usr/bin/env python3
"""Export individual shipped duel AudioClips; never loads a texture/model pack."""
from __future__ import annotations
import hashlib
import json
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import shutil
import UnityPy

from shared.paths import ROOT, WEB_CLIENT
SOURCE=ROOT/'vendor/MDPro3-mac/StandaloneOSX/MDPro3'
OUTPUT=WEB_CLIENT/'assets'
SOUNDS={
    **{f'shuffle-{index}':f'se_card_move_{index:02}' for index in range(1,5)},
    'draw':'se_card_draw_01', 'move':'se_card_move_01', 'set':'se_eff_cardset',
    'chain':'se_duelchain_01', 'activate':'se_cardview_01', 'attack':'se_eff_attack',
    **{f'attack-a-{attribute}-{strength}-{stage}':f'se_attack_a_{attribute}_{strength}_{stage}'
       for attribute in ('dark','earth','fire','light','water','wind','divine')
       for strength in ('default','special') for stage in ('01','02')},
    'attack-guard':'se_attack_guard', 'direct-attack-player':'se_direct_attack_player',
    'direct-attack-rival':'se_direct_attack_rival', 'da-text':'se_da_text',
    'damage':'se_lp_count_player', 'damage-rival':'se_lp_count_rival',
    'recover':'se_lp_recovery_player', 'recover-rival':'se_lp_recovery_rival',
    'cost':'se_cost_damage', 'dice':'se_dice_roll', 'dice-result':'se_dice_decide',
    'coin':'se_coin_throw', 'coin-result':'se_coin_decide',
    'confirm':'se_cardview_02', 'select':'se_menu_select_01',
    'decide':'se_duel_decide', 'cancel':'se_duel_cancel',
    'field-hide':'se_menu_slide_04', 'field-show':'se_menu_slide_03',
    'land-normal':'se_land_normal',
    'land-mt-set':'se_land_mt_set',
    **{f'land-{family}-{level}':f'se_land_{family}_{level}'
       for family in ('normal','advance','fusion','ritual','synchro','xyz','pendulum','link')
       for level in ('middle','high')},
}
def digest(data): return hashlib.sha256(data).hexdigest()
def write_manifest(records):
    mapping={item['event']:'/'+item['path'] for item in records}
    manifest={'schema':1,'sounds':mapping,'mapping':mapping,'items':records}
    payload=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode()
    # Stage both complete manifests before replacing either existing file;
    # interrupted extraction never publishes a partly exported sound list.
    with tempfile.TemporaryDirectory(prefix='.duel-audio-manifest-',dir=OUTPUT) as directory:
        staged=[]
        for filename in ('mac-duel-audio.manifest.json','mac-duel-sounds.manifest.json'):
            target=OUTPUT/filename
            if target.is_file() and target.read_bytes()==payload: continue
            path=Path(directory)/filename
            with path.open('wb') as stream:
                stream.write(payload);stream.flush();os.fsync(stream.fileno())
            staged.append((path,target))
        for path,target in staged:path.replace(target)
def existing_records():
    manifest=OUTPUT/'mac-duel-audio.manifest.json'
    if not manifest.is_file():return {}
    return {item['event']:item for item in json.loads(manifest.read_text())['items']}
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--events',nargs='+',choices=SOUNDS,help='Export only these aliases; preserve all other installed clips.')
    args=parser.parse_args()
    from imageio_ffmpeg import get_ffmpeg_exe
    encoder=shutil.which('ffmpeg') or get_ffmpeg_exe()
    OUTPUT.mkdir(parents=True,exist_ok=True)
    records=existing_records()
    for event,native in SOUNDS.items():
        if args.events and event not in args.events:continue
        bundle=SOURCE/f'sound_assets_{native}.bundle'
        path=OUTPUT/f'mac-duel-{event}.ogg'
        previous=records.get(event)
        if previous and previous.get('source_bundle')==str(bundle.relative_to(ROOT)) and path.is_file():
            installed=path.read_bytes()
            if installed.startswith(b'OggS') and digest(installed)==previous.get('sha256'):
                print(f'Keeping {event}: verified installed native audio',flush=True)
                continue
            raise ValueError(f'Installed audio differs from its recorded hash: {path}')
        print(f'Loading {event}: {bundle.name}',flush=True)
        env=UnityPy.load(str(bundle))
        clip=next(obj.read() for obj in env.objects if obj.type.name=='AudioClip')
        samples=clip.samples
        if not samples: raise ValueError(f'AudioClip samples missing: {bundle}')
        sample_name,payload=next(iter(samples.items()))
        copied=payload.startswith(b'OggS')
        with tempfile.TemporaryDirectory(prefix='fight-duel-audio-',dir=OUTPUT) as directory:
            exported=Path(directory)/path.name
            if copied:exported.write_bytes(payload)
            else:
                sample=Path(directory)/Path(sample_name).name
                sample.write_bytes(payload)
                subprocess.run([encoder,'-nostdin','-v','error','-y','-i',str(sample),'-c:a','libvorbis','-q:a','5',str(exported)],check=True)
            if not exported.read_bytes().startswith(b'OggS'):raise ValueError(f'Export is not a valid Ogg stream: {bundle}')
            if path.is_file():
                if digest(path.read_bytes())!=digest(exported.read_bytes()):raise ValueError(f'Existing audio differs from the native export: {path}')
            else:exported.replace(path)
        records[event]={'event':event,'path':str(path.relative_to(OUTPUT.parent)),
                        'source_bundle':str(bundle.relative_to(ROOT)),'object_name':clip.m_Name,
                        'duration':clip.m_Length,'frequency':clip.m_Frequency,'channels':clip.m_Channels,
                        'native_sample_sha256':digest(payload),'sha256':digest(path.read_bytes()),
                        'conversion':'native-ogg-copy' if copied else 'native-audio-vorbis'}
        print(f'Exported {event}: {clip.m_Name} ({clip.m_Length:.2f}s)',flush=True)
        del clip,samples,env
    write_manifest(list(records.values()))
    print(f'Exported {len(records)} original duel sounds.',flush=True)
if __name__=='__main__':main()
