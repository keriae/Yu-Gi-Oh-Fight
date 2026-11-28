#!/usr/bin/env python3
"""Compare native libraries in isolated processes using installed card resources.

No player database or server configuration is opened. Compare every CardData
field, raw process/query output and both player/public snapshots, rather than
accepting visually similar final fields.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import random
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from shared.rules.abi import CardData

PAIRS = [('ryzeal', 'blue-eyes'), ('maliss', 'dracotail'),
         ('swordsoul', 'branded'), ('sky-striker', 'cyber-dragon')]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':')).encode()).hexdigest()


def worker(library, resources, limit):
    catalog = Catalog({'resources_dir': resources} if resources else {})
    engine = DuelEngine({'native_library': library, 'enforce_regulation': False}, catalog)
    if not engine.available:
        raise ValueError(engine.error)
    records = []
    for code, raw in sorted(engine.core.card_records.items()):
        card = CardData.from_buffer_copy(raw)
        records.append({name: list(card.setcodes) if name == 'setcodes' else getattr(card, name)
                        for name, _ in CardData._fields_})
    wire = []
    original = engine.core.step

    def step(pointer):
        state, data = original(pointer)
        wire.append([state, data.hex(), [[kind, payload.hex()]
                                       for kind, payload in engine.core.query_packets(pointer)]])
        return state, data

    engine.core.step = step
    scenarios = []
    try:
        for left, right in PAIRS:
            for seed in (3, 17, 42):
                choices = random.Random(seed)
                wire.clear()
                players = [{'id': 'one', 'name': 'One', 'deck': catalog.deck(left)},
                           {'id': 'two', 'name': 'Two', 'deck': catalog.deck(right)}]
                engine.create(players, _seed=seed, _duel_id='audit')
                trace = []
                responses = 0
                for index in range(limit + 1):
                    views = [engine.snapshot('audit', uid) for uid in ('one', 'two')]
                    views.append(engine.spectator_snapshot('audit'))
                    duel = engine.duels['audit']
                    prompt = duel['prompt']
                    trace.append({'wire': digest(wire), 'views': digest(views),
                                  'kind': prompt.kind if prompt else None})
                    if duel['status'] != 'playing' or index == limit:
                        break
                    if prompt.kind in (10, 11):
                        actions = [a for a in prompt.actions if a.get('kind') == 'activate']
                        actions = actions or [a for a in prompt.actions
                                              if a.get('kind') in ('summon', 'special', 'attack')]
                        if choices.random() < .18 or not actions:
                            actions = prompt.actions
                        selected = [choices.choice(actions)['id']]
                    elif prompt.kind in (12, 13, 14, 19) and prompt.actions:
                        selected = [choices.choice(prompt.actions)['id']]
                    else:
                        selected = prompt.default_ids()
                    trace[-1]['selected'] = selected
                    wire.clear()
                    engine.respond('audit', duel['players'][prompt.player]['id'], prompt.id, selected)
                    responses += 1
                if engine.core.errors:
                    raise ValueError('Native script error: ' + str(engine.core.errors))
                scenarios.append({'decks': [left, right], 'seed': seed,
                                  'responses': responses, 'trace': trace})
                engine.close('audit')
        return {'card_count': len(records), 'cards': digest(records), 'scenarios': scenarios}
    finally:
        engine.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native-library', required=True)
    parser.add_argument('--reference-library')
    parser.add_argument('--resources')
    parser.add_argument('--responses', type=int, default=180)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--worker', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not 1 <= args.responses <= 10000:
        parser.error('--responses must be between 1 and 10000')
    if args.worker:
        print(json.dumps(worker(args.native_library, args.resources, args.responses)))
        return 0
    if not args.reference_library:
        parser.error('--reference-library is required')
    results = []
    hashes = []
    for library in (args.native_library, args.reference_library):
        path = Path(library).resolve(strict=True)
        command = [sys.executable, str(Path(__file__).resolve()), '--worker', '--native-library',
                   str(path), '--responses', str(args.responses)]
        if args.resources:
            command += ['--resources', str(Path(args.resources).resolve())]
        completed = subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
        results.append(json.loads(completed.stdout))
        hashes.append(hashlib.sha256(path.read_bytes()).hexdigest())
    difference = None
    if results[0]['cards'] != results[1]['cards']:
        difference = {'field': 'card_records'}
    for left, right in zip(results[0]['scenarios'], results[1]['scenarios']):
        if difference:
            break
        if left != right:
            index = next((i for i, pair in enumerate(zip(left['trace'], right['trace']))
                          if pair[0] != pair[1]), min(len(left['trace']), len(right['trace'])))
            difference = {'decks': left['decks'], 'seed': left['seed'], 'step': index}
    kinds = collections.Counter(step['kind'] for scenario in results[0]['scenarios']
                                for step in scenario['trace'] if 'selected' in step)
    report = {'equal': results[0] == results[1], 'library_sha256': hashes,
              'card_records': results[0]['card_count'], 'rooms': len(results[0]['scenarios']),
              'responses': sum(s['responses'] for s in results[0]['scenarios']),
              'prompt_counts': dict(sorted(kinds.items())), 'first_difference': difference}
    encoded = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
    print(encoded, end='')
    return 0 if report['equal'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
