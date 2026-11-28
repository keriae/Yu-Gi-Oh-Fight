"""Native replay turns and resolution state match live core messages."""
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.duel import ZONES
from services.game.native_replay import load_academy_replay
from . import test_native_board_state as native_board


def packet(kind, payload):
    return bytes([kind]) + struct.pack('<I', len(payload)) + payload


class NativeReplayLifecycleTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native

    def load(self, source):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'lifecycle.yrp3d'
            path.write_bytes(source)
            catalog = self.catalog

            class Cards:
                def replay_source(self, identifier): return path, None
                def card(self, code): return catalog.card(code)

            return load_academy_replay(Cards(), {'id': 'lifecycle', 'name': '原生生命周期'})

    def queries(self, code=89631139, status=0):
        result = b''
        for player in (0, 1):
            for location in ZONES.values():
                row = (struct.pack('<IIIII', 20, 3 | 0x80000, code, 4 << 8 | 1 << 24, status)
                       if (player, location) == (0, 4) else b'')
                result += packet(6, bytes([player, location]) + row)
        return result

    def initial(self, **kwargs):
        player = struct.pack('<I', 8000) + bytes(7 + 8 + 6)
        return packet(162, b'\x05' + player * 2) + self.queries(**kwargs)

    def activation(self):
        gps = bytes([0, 4, 0, 1])
        return packet(70, struct.pack('<I', 89631139) + gps + gps[:3] + struct.pack('<I', 0) + b'\x01')

    def test_full_native_initialization_counts_first_turn_once(self):
        with self.record_native() as recorded:
            with self.scenario('Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)') as (_, live):
                self.assertEqual(live['turn'], 1)
                self.assertEqual([payload for kind, payload in recorded if kind == 40], [b'\x00'])
                replay = self.replay_native(recorded)
        self.assertEqual(replay['turn'], live['turn'])
        self.assertTrue(all(frame['turn'] == live['turn'] for frame in replay['frames']
                            if frame['native_kind'] in (40, 41, 11)))

    def test_cropped_first_turn_recording_keeps_one_and_later_turn_advances(self):
        source = self.initial() + packet(41, struct.pack('<H', 4)) + packet(11, b'')
        replay = self.load(source)
        self.assertEqual(replay['turn'], 1)
        source += packet(40, b'\x01') + packet(41, struct.pack('<H', 4)) + packet(11, b'')
        replay = self.load(source)
        self.assertEqual(replay['turn'], 2)
        self.assertEqual(replay['turn_player'], 'academy-opponent')

    def test_core_disable_after_resolving_is_looked_ahead_before_first_replay_frame(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.NegateEffect(Duel.GetCurrentChain()) end)
c:RegisterEffect(e)'''
        with self.record_native() as recorded:
            with self.scenario(cards) as (room, live):
                action = next(a for a in live['prompt']['actions'] if a.get('kind') == 'activate')
                live = self.engine.respond(room, 'player', live['prompt']['id'], [action['id']])
                for _ in range(8):
                    if live['prompt']['kind'] != 16: break
                    prompt = self.engine.duels[room]['prompt']
                    live = self.engine.respond(room, 'player', prompt.id, prompt.default_ids())
                self.assertEqual([kind for kind, _ in recorded if kind in (71, 72, 73, 74, 76)], [71, 72, 76, 73, 74])
                replay = self.replay_native(recorded)
        expected = next(e for e in live['events'] if e['type'] == 'chain_resolving')
        first = next(e for frame in replay['frames'] for e in frame['events'] if e['type'] == 'chain_resolving')
        self.assertEqual(first['resolving_negation'], expected['resolving_negation'])
        self.assertTrue(first['resolving_negation'])
        self.assertTrue(next(e for e in replay['events'] if e['type'] == 'chain_negated')['repeated'])

    def test_native_field_queries_do_not_hide_the_immediate_battle_damage(self):
        with self.record_native() as recorded:
            with self.scenario('Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)') as (room, live):
                battle = next(a for a in live['prompt']['actions'] if a.get('kind') == 'phase')
                live = self.engine.respond(room, 'player', live['prompt']['id'], [battle['id']])
                attack = next(a for a in live['prompt']['actions'] if a.get('kind') == 'attack')
                live = self.engine.respond(room, 'player', live['prompt']['id'], [attack['id']])
                replay = self.replay_native(recorded)
        expected = next(e for e in live['events'] if e['type'] == 'battle')
        self.assertTrue(expected['damage_next'])
        self.assertTrue(next(e for e in replay['events'] if e['type'] == 'battle')['damage_next'])

    def test_queries_preserve_disabled_activation_and_changed_code_at_resolution(self):
        for changed in (False, True):
            with self.subTest(changed=changed):
                source = self.initial(status=1) + self.activation() + packet(71, b'\x01')
                if changed: source += self.queries(code=46986414, status=1)
                source += packet(72, b'\x01') + packet(73, b'\x01') + packet(74, b'') + packet(11, b'')
                replay = self.load(source)
                event = next(e for e in replay['events'] if e['type'] == 'chain_resolving')
                self.assertTrue(event['effect_disabled'])
                self.assertEqual(event['card_changed'], changed)
                self.assertEqual(event['resolving_negation'], not changed)

    def test_negation_lookahead_does_not_cross_an_interactive_prompt(self):
        source = self.initial() + self.activation() + packet(71, b'\x01') + packet(72, b'\x01')
        source += packet(14, bytes([0, 2]) + struct.pack('<II', 1, 2))
        source += packet(76, b'\x01') + packet(73, b'\x01') + packet(74, b'') + packet(11, b'')
        replay = self.load(source)
        self.assertFalse(next(e for e in replay['events'] if e['type'] == 'chain_resolving')['resolving_negation'])
        self.assertFalse(next(e for e in replay['events'] if e['type'] == 'chain_negated')['repeated'])

    def test_battle_lookahead_stops_at_a_nonquery_message(self):
        battle = bytes([0, 4, 0, 1]) + struct.pack('<iiB', 3000, 2500, 0)
        battle += bytes([1, 0, 0, 0]) + struct.pack('<iiB', 0, 0, 0)
        source = self.initial() + packet(111, battle) + self.queries()
        source += packet(2, struct.pack('<BBI', 1, 0, 23)) + packet(91, b'\x01' + struct.pack('<I', 3000))
        replay = self.load(source + packet(11, b''))
        self.assertFalse(next(e for e in replay['events'] if e['type'] == 'battle')['damage_next'])
