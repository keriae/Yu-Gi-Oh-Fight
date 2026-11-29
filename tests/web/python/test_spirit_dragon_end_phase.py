"""Spirit Dragon's delayed destruction uses the native non-chain hint path."""
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.native_replay import load_academy_replay
from services.game.presentation import public_presentation, presentation_snapshot
from .resources import native_config, resource_config
from . import test_blue_eyes_operations as blue_eyes


SPIRIT = 59822133
FAIRY = 25862681
AZURE = 40908371


class AppliedEffectPresentationTests(unittest.TestCase):
    def test_card_hint_reveals_only_its_public_source_without_inventing_chain_or_target(self):
        class Cards:
            source = {'code': SPIRIT, 'name': '青眼精灵龙'}

            def card(self, code):
                return self.source

        catalog = Cards()
        for player in (0, 1):
            events = public_presentation(2, struct.pack('<BBI', 10, player, SPIRIT), [], catalog=catalog)
            self.assertEqual(len(events), 1)
            event = {'id': 7, **events[0]}
            self.assertEqual(event, {'id': 7, 'type': 'effect_applied', 'native_message': 2,
                                     'hint_type': 10, 'player': player, 'card': catalog.source})
            self.assertIsNot(event['card'], catalog.source)
            for viewer in ([], [0], [1]):
                self.assertEqual(presentation_snapshot([event], viewer), [event])
        for hint in (1, 3, 4, 8, 9):
            self.assertEqual(public_presentation(2, struct.pack('<BBI', hint, 0, SPIRIT), [], catalog=catalog), [])
        self.assertEqual(public_presentation(2, struct.pack('<BBI', 10, 0, 0), [], catalog=catalog), [])
        self.assertEqual(public_presentation(2, struct.pack('<BBI', 10, 0, SPIRIT), []), [])

    def test_native_replay_keeps_applied_effect_hint_before_the_following_end_phase(self):
        def packet(kind, payload):
            return bytes([kind]) + struct.pack('<I', len(payload)) + payload

        lp = struct.pack('<I', 8000) + bytes(7 + 8 + 6)
        data = packet(162, b'\x05' + lp * 2)
        for player in (0, 1):
            for location in (1, 2, 4, 8, 16, 32, 64):
                data += packet(6, bytes([player, location]) + struct.pack('<I', 4))
        data += packet(41, struct.pack('<H', 512))
        data += packet(2, struct.pack('<BBI', 10, 0, SPIRIT))
        data += packet(11, b'')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'spirit-hint.yrp3d'
            path.write_bytes(data)

            class Cards:
                def replay_source(self, identifier):
                    return path, None

                def card(self, code):
                    return {'code': code, 'name': '青眼精灵龙'}

            replay = load_academy_replay(Cards(), {'id': 'spirit-hint', 'name': 'Spirit hint'})
        hint = next(event for event in replay['events'] if event['type'] == 'effect_applied')
        self.assertEqual(hint['card']['code'], SPIRIT)
        self.assertIn('效果适用 · 青眼精灵龙', replay['log'])
        self.assertFalse(any(event['type'] == 'chain' for event in replay['events']))
        self.assertTrue(any(hint in frame['events'] for frame in replay['frames']))


class SpiritDragonEndPhaseTests(unittest.TestCase):
    scenario = blue_eyes.BlueEyesOperations.scenario
    respond = blue_eyes.BlueEyesOperations.respond
    pass_chains = blue_eyes.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    def finish_summon(self, room, state):
        for _ in range(12):
            if state['prompt']['kind'] in (10, 11):
                return state
            if state['prompt']['kind'] == 16:
                state = self.pass_chains(room, state)
            else:
                state = self.engine.respond(room, 'player', state['prompt']['id'],
                                            state['prompt']['default_actions'])
        self.fail('Native summon did not finish')

    def test_actual_spirit_summon_destroys_its_monster_automatically_without_an_activation_choice(self):
        # Synchro Summon through the real procedure so Spirit's IsSummonType
        # condition is met. Fairy has no End Phase destruction protection.
        cards = '''Debug.AddCard(8240199,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(59822133,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
Debug.AddCard(25862681,0,0,LOCATION_EXTRA,1,POS_FACEDOWN)
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='special', code=SPIRIT)
            state = self.finish_summon(room, state)
            state = self.respond(room, state, kind='activate', code=SPIRIT)
            state = self.finish_summon(room, state)
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['monster']], [FAIRY])
            boundary = max(event['id'] for event in state['events'])
            state = self.respond(room, state, kind='end')
            self.assertEqual(state['turn'], 2)
            self.assertEqual(state['players'][0]['zones']['monster'], [])
            self.assertIn(FAIRY, [card['code'] for card in state['players'][0]['zones']['grave']])
            events = [event for event in state['events'] if event['id'] > boundary]
            applied = next(event for event in events if event['type'] == 'effect_applied')
            destroyed = next(event for event in events if event['type'] == 'move' and event['card']['code'] == FAIRY)
            self.assertEqual(applied['card']['code'], SPIRIT)
            self.assertLess(applied['id'], destroyed['id'])
            self.assertEqual((destroyed['from']['location'], destroyed['to']['location']), (4, 16))
            self.assertEqual(destroyed['reason'] & 0x41, 0x41)
            self.assertFalse(any(event['type'] == 'chain' for event in events))
            self.assertIn('效果适用 · ' + self.catalog.card(SPIRIT)['name'], state['log'])
            other = self.engine.snapshot(room, state['players'][1]['id'])
            self.assertIn(applied, other['events'])
            self.assertEqual(len(self.engine.core.errors), errors)

    def test_azure_eyes_mandatory_protection_keeps_it_alive_when_spirits_delayed_destruction_applies(self):
        # The screenshot's Level 9 / 2500 / 3000 Synchro is Azure-Eyes.
        # Its mandatory Special Summon trigger protects every current Dragon
        # from effect destruction until the following turn's End Phase.
        cards = '''Debug.AddCard(8240199,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(59822133,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
Debug.AddCard(40908371,0,0,LOCATION_EXTRA,1,POS_FACEDOWN)
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='special', code=SPIRIT)
            state = self.finish_summon(room, state)
            state = self.respond(room, state, kind='activate', code=SPIRIT)
            self.assertEqual(state['prompt']['kind'], 18)
            state = self.engine.respond(room, 'player', state['prompt']['id'], state['prompt']['default_actions'])
            # A sole mandatory trigger is already placed and resolved by the
            # core here. It does not issue an optional activation prompt.
            self.assertEqual(state['prompt']['kind'], 11)
            azure = next(card for card in state['players'][0]['zones']['monster'] if card['code'] == AZURE)
            self.assertEqual(azure['position'], 4)
            self.assertTrue(any(event['type'] == 'chain' and event['card']['code'] == AZURE for event in state['events']))
            boundary = max(event['id'] for event in state['events'])
            state = self.respond(room, state, kind='end')
            self.assertEqual(state['turn'], 2)
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['monster']], [AZURE])
            self.assertNotIn(AZURE, [card['code'] for card in state['players'][0]['zones']['grave']])
            events = [event for event in state['events'] if event['id'] > boundary]
            applied = next(event for event in events if event['type'] == 'effect_applied')
            self.assertEqual(applied['card']['code'], SPIRIT)
            self.assertEqual([event['card']['code'] for event in events if event['type'] == 'effect_applied'], [SPIRIT, AZURE])
            self.assertFalse(any(event['type'] == 'chain' for event in events))
            self.assertFalse(any(event['type'] == 'move' and event.get('card', {}).get('code') == AZURE for event in events))
            self.assertIn('效果适用 · ' + self.catalog.card(SPIRIT)['name'], state['log'])
            self.assertEqual(len(self.engine.core.errors), errors)


if __name__ == '__main__':
    unittest.main()
