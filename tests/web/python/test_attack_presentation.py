"""Public combat packets and the shipping core's actual message boundaries."""
from .resources import resource_config, native_config
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.presentation import public_presentation
from services.game.protocol import frames
from services.game.native_replay import load_academy_replay


FIXTURE = json.loads((Path(__file__).resolve().parents[1] / 'fixtures/native-attack-wire.json').read_text())


class NativeAttackPackets(unittest.TestCase):
    def decoded(self, scenario):
        chains = []
        result = []
        for packet in FIXTURE['scenarios'][scenario]['wire']:
            wire = bytes([packet['kind']]) + bytes.fromhex(packet['payload'])
            kind, payload = list(frames(wire))[0]
            # Fixture packets are filtered; their adjacency is not evidence
            # of the original immediate successor, so no next_kind is inferred.
            result.extend(public_presentation(kind, payload, chains))
        return result

    def test_actual_attack_chain_waits_for_battle_with_calculated_stats(self):
        events = self.decoded('qa-attack-chain')
        self.assertEqual([event['type'] for event in events],
                         ['attack', 'chain', 'chain_chained', 'chain_resolving', 'chain_solved', 'chain_end', 'battle', 'damage'])
        declaration, battle = events[0], events[-2]
        self.assertEqual(declaration['native_message'], 110)
        self.assertEqual(declaration['from'], {'player': 0, 'location': 4, 'sequence': 2})
        self.assertIsNone(declaration['to'])
        self.assertNotIn('attacker', declaration)
        self.assertEqual(battle['native_message'], 111)
        self.assertEqual(battle['attacker'], {'position': 1, 'atk': 3700, 'def': 2500, 'destroyed': False})
        self.assertIsNone(battle['to'])
        self.assertEqual(events[-1], {'type': 'damage', 'player': 1, 'value': 3700})

    def test_actual_negate_attack_clears_declaration_without_battle_or_damage(self):
        events = self.decoded('qa-attack-negated')
        self.assertEqual([event['type'] for event in events],
                         ['attack', 'chain', 'chain_chained', 'chain_resolving', 'chain_solved', 'chain_end', 'attack_disabled'])
        self.assertEqual(events[-1], {'type': 'attack_disabled', 'native_message': 112})
        self.assertNotIn('14315573', json.dumps(events))
        self.assertTrue(all('card' not in event for event in events))

    def test_battle_keeps_both_signed_stat_records_and_exact_raw_next_message(self):
        payload = bytes([1, 4, 2, 1]) + struct.pack('<iiB', -2, 500, 1)
        payload += bytes([0, 4, 3, 4]) + struct.pack('<iiB', 200, 1700, 0)
        for next_kind in (None, 91, 2, 70, 100, 92):
            event = public_presentation(111, payload, [], next_kind=next_kind)[0]
            self.assertEqual(event['attacker'], {'position': 1, 'atk': -2, 'def': 500, 'destroyed': True})
            self.assertEqual(event['defender'], {'position': 4, 'atk': 200, 'def': 1700, 'destroyed': False})
            self.assertEqual(event['to'], {'player': 0, 'location': 4, 'sequence': 3})
            self.assertEqual(event['damage_next'], next_kind == 91)
            self.assertNotIn('code', event)

    def test_native_win_and_battle_command_clear_without_private_prompt_payload(self):
        for kind, payload in ((5, b'\x02\x00'), (10, b'private candidates are not read')):
            self.assertEqual(public_presentation(kind, payload, []), [{'type': 'attack_end', 'native_message': kind}])

    def test_native_replay_decoder_uses_one_declaration_and_retains_battle_and_negation(self):
        from services.game.duel import ZONES
        queries = [(6, bytes((player, location))) for player in (0, 1) for location in ZONES.values()]
        with tempfile.TemporaryDirectory() as directory:
            source_path = Path(directory) / 'combat.yrp3d'
            source_path.write_bytes(b'fixture packets supplied by test')

            class Cards:
                def replay_source(self, identifier):
                    return source_path, None

                def card(self, code):
                    return {'code': code, 'name': 'Public card', 'image': '/card-art/' + str(code)}

            for scenario in ('qa-attack-chain', 'qa-attack-negated'):
                wire = [(packet['kind'], bytes.fromhex(packet['payload']))
                        for packet in FIXTURE['scenarios'][scenario]['wire']]
                source = queries + wire + queries + [(11, b'')]
                with self.subTest(scenario=scenario), patch('services.game.native_replay.packets', return_value=source), \
                     patch('services.game.native_replay.query_rows', return_value=[]):
                    replay = load_academy_replay(Cards(), {'id': 'combat-fixture', 'name': 'Combat'})
                declarations = [event for event in replay['events'] if event['type'] == 'attack']
                self.assertEqual(len(declarations), 1)
                self.assertEqual(declarations[0]['native_message'], 110)
                if scenario == 'qa-attack-chain':
                    battles = [event for event in replay['events'] if event['type'] == 'battle']
                    self.assertEqual(len(battles), 1)
                    self.assertEqual(battles[0]['attacker']['atk'], 3700)
                    self.assertTrue(battles[0]['damage_next'])
                else:
                    self.assertEqual(sum(event['type'] == 'attack_disabled' for event in replay['events']), 1)
                    self.assertFalse(any(event['type'] in ('battle', 'damage') for event in replay['events']))


class NativeAttackStepBoundaries(unittest.TestCase):
    def test_actual_core_battle_next_kind_survives_separate_step_returns(self):
        catalog = Catalog(resource_config())
        config = native_config({'enforce_regulation': False})
        engine = DuelEngine(config, catalog)
        if not engine.available:
            self.skipTest(engine.error)
        normals = [card['code'] for card in catalog.cards.values()
                   if card['type'] == 0x11 and card['level'] == 4 and card['atk'] >= 1700 and not card['alias']][:14]
        deck = {'main': [code for code in normals for _ in range(3)][:40], 'extra': [], 'side': []}
        packets = []
        all_events = {}
        native_step = engine.core.step
        step_count = 0

        def trace(pointer):
            nonlocal step_count
            result = native_step(pointer)
            step_count += 1
            packets.extend((step_count, kind, payload) for kind, payload in frames(result[1]))
            return result

        engine.core.step = trace
        try:
            room = engine.create([{'id': 'a', 'name': 'A', 'deck': deck},
                                  {'id': 'b', 'name': 'B', 'deck': deck}], 'match', {'seed': 42})
            for _ in range(240):
                native = engine.duels[room]
                all_events.update((event['id'], dict(event)) for event in native['step_events'])
                if native['status'] != 'playing':
                    break
                prompt = native['prompt']
                engine.respond(room, native['players'][prompt.player]['id'], prompt.id, prompt.default_ids())
            self.assertEqual(engine.duels[room]['status'], 'finished')
            battles = [event for event in all_events.values() if event['type'] == 'battle']
            wire_battles = [(step, packets[index + 1][0], packets[index + 1][1])
                            for index, (step, kind, payload) in enumerate(packets[:-1]) if kind == 111]
            self.assertGreater(len(battles), 1)
            self.assertEqual(len(battles), len(wire_battles))
            self.assertTrue(any(step != next_step and kind == 91 for step, next_step, kind in wire_battles))
            self.assertEqual([event['damage_next'] for event in battles], [kind == 91 for _, _, kind in wire_battles])
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
