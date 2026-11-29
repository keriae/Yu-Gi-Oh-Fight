#!/usr/bin/env python3
"""Export shipped field BGM clips, native item mappings and loop markers."""
from __future__ import annotations
import argparse
import gc
import hashlib
import json
import re

from shared.paths import ROOT, UNITY_CLIENT, WEB_CLIENT
SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MDPro3'
OUTPUT = WEB_CLIENT / 'assets/mac-field-bgm'
AUDIO_SOURCE = UNITY_CLIENT / 'Assets/Scripts/YuGiOhFight/Client/Runtime/AudioManager.cs'


def native_metadata():
    source = AUDIO_SOURCE.read_text()
    section = source.split('Dictionary<int, List<int>> fieldBGMs', 1)[1].split('Dictionary<int, List<string>> fieldColBGMs', 1)[0]
    groups = {int(group): [int(value) for value in re.findall(r'\d+', values)]
              for group, values in re.findall(r'\{(\d+), new List<int>\{([^}]*)\}', section)}
    loops = {}
    for name, start, end in re.findall(r'new BgmLoop\{name = "([^"]+)", startTime = ([0-9.f +]+), endTime = ([0-9.f +]+)\s*\}', source):
        seconds = lambda value: sum(float(part.strip().rstrip('f')) for part in value.split('+'))
        loops[name] = {'loop_start': seconds(start), 'loop_end': seconds(end)}
    return groups, loops


def field_inventory():
    import UnityPy
    persisted = WEB_CLIENT / 'assets/mac-duel-effects/native-fields.json'
    if persisted.is_file():
        value = json.loads(persisted.read_text())
        if isinstance(value, dict) and isinstance(value.get('mats'), list): return value['mats']
    # Items is a small ScriptableObject bundle. No texture/model bundle is read.
    env = UnityPy.load(str(SOURCE / 'prefab_assets_scriptableobjects.bundle'))
    for obj in env.objects:
        if obj.type.name != 'MonoBehaviour': continue
        tree = obj.read_typetree()
        if isinstance(tree.get('mats'), list):
            records = [record for record in tree['mats'] if not record.get('notReady')]
            del env; gc.collect()
            return records
    raise ValueError('Native Items.mats metadata missing')


def write_manifest(records, fields, groups):
    tracks = {item['name']: {key: value for key, value in item.items() if key in ('name', 'url', 'duration', 'loop_start', 'loop_end')}
              for item in records}
    field_map = {}
    for item in fields:
        match = re.search(r'Mat_(\d{3})', str(item.get('path', '')))
        if not match: continue
        mat = int(match[1])
        group = next((key for key, values in groups.items() if mat in values), None)
        if group is None: continue
        names = [f'BGM_DUEL_{phase}_{group:02d}' for phase in ('NORMAL', 'KEYCARD', 'CLIMAX')]
        available = [tracks[name] for name in names if name in tracks]
        if available: field_map[str(item['id'])] = {'mat_id': mat, 'native_path': item['path'], 'group': group, 'tracks': available}
    manifest = {'schema': 1, 'source': str(AUDIO_SOURCE.relative_to(ROOT)), 'tracks': tracks, 'fields': field_map,
                'default_tracks': [tracks[name] for name in ('BGM_DUEL_NORMAL_01', 'BGM_DUEL_KEYCARD_01', 'BGM_DUEL_CLIMAX_01') if name in tracks],
                'items': records}
    (OUTPUT.parent / 'mac-field-bgm.manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')


def main():
    print('Starting native field music export.', flush=True)
    import UnityPy
    parser = argparse.ArgumentParser()
    parser.add_argument('--groups', nargs='+', type=int, default=list(range(1, 17)))
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    groups, loops = native_metadata(); fields = field_inventory(); records = []
    print(f'Resolved {len(fields)} native field items.', flush=True)
    existing = OUTPUT.parent / 'mac-field-bgm.manifest.json'
    if existing.is_file():
        records = [record for record in json.loads(existing.read_text()).get('items', [])
                   if (WEB_CLIENT / record.get('url', '').lstrip('/')).is_file()]
    for group in args.groups:
        if group not in groups: raise ValueError('Unknown native BGM group')
        for phase in ('NORMAL', 'KEYCARD', 'CLIMAX'):
            name = f'BGM_DUEL_{phase}_{group:02d}'
            if any(record.get('name') == name for record in records): continue
            bundle = SOURCE / f'sound_assets_{name.lower()}.bundle'
            env = UnityPy.load(str(bundle))
            clip = next(obj.read() for obj in env.objects if obj.type.name == 'AudioClip')
            samples = clip.samples
            sample_name, payload = next(iter(samples.items()))
            copied = payload.startswith(b'OggS')
            wav = payload.startswith(b'RIFF') and payload[8:12] == b'WAVE'
            if not copied and not wav: raise ValueError('AudioClip decoder returned an unsupported audio container')
            target = OUTPUT / (name.lower() + ('.ogg' if copied else '.wav'))
            if not target.is_file():
                target.write_bytes(payload)
            records.append({'name': name, 'url': '/' + str(target.relative_to(OUTPUT.parents[1])), 'duration': clip.m_Length,
                            **loops.get(name, {'loop_start': 0, 'loop_end': max(0, clip.m_Length - 1)}),
                            'source_bundle': str(bundle.relative_to(ROOT)), 'object_name': clip.m_Name,
                            'native_sample_sha256': hashlib.sha256(payload).hexdigest(), 'sha256': hashlib.sha256(target.read_bytes()).hexdigest(),
                            'conversion': 'native-ogg-copy' if copied else 'native-decoded-wav-copy'})
            write_manifest(records, fields, groups)
            print(f'Exported {name} ({clip.m_Length:.2f}s)', flush=True)
            del samples, clip, env, payload; gc.collect()
    print(f'Exported {len(records)} native field BGM tracks.', flush=True)


if __name__ == '__main__': main()
