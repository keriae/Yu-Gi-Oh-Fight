"""Play Blue-Eyes actions through the shipping core and public response API."""
from contextlib import contextmanager
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.duel_feedback import augment_duel_log
from .resources import native_config, resource_config


ALTERNATIVE = 38517737
BLUE_EYES = 89631139
DARK_MAGICIAN = 46986414
VEILER = 97268402


class BlueEyesOperations(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    @contextmanager
    def scenario(self, cards):
        # Do not call aux.BeginPuzzle: its single-turn win condition would
        # prevent verifying that the real attack oath expires at turn end.
        source = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
''' + cards + '''
for p=0,1 do
    for i=0,9 do Debug.AddCard(89631139,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
'''
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'blue-eyes-operations.lua'
            path.write_text(source)
            key = 'test-blue-eyes-operations'
            self.catalog._puzzle_sources[key] = path
            try:
                room = self.engine.create_puzzle({'id': 'player', 'name': '玩家'}, key, _seed=42)
                yield room, self.engine.snapshot(room, 'player')
            finally:
                self.catalog._puzzle_sources.pop(key, None)

    def respond(self, room, state, *, kind=None, code=None, sequence=None, position=None):
        actions = [action for action in state['prompt']['actions']
                   if (kind is None or action.get('kind') == kind)
                   and (code is None or action.get('card', {}).get('code') == code)
                   and (sequence is None or action.get('sequence', action.get('card', {}).get('sequence')) == sequence)
                   and (position is None or action.get('position') == position)]
        self.assertEqual(len(actions), 1, [(action['id'], action['label']) for action in actions])
        return self.engine.respond(room, 'player', state['prompt']['id'], [actions[0]['id']])

    def pass_chains(self, room, state):
        for _ in range(10):
            if state['prompt']['kind'] != 16:
                return state
            state = self.respond(room, state, kind='pass')
        self.fail('Native chain did not finish after both players passed')

    def test_legal_special_summon_destroy_then_direct_attack_and_oath_expiry(self):
        cards = '''Debug.AddCard(38517737,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_HAND,1,POS_FACEDOWN)
Debug.AddCard(97268402,0,0,LOCATION_HAND,2,POS_FACEDOWN)
Debug.AddCard(14558127,0,0,LOCATION_HAND,3,POS_FACEDOWN)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
'''
        errors = len(self.engine.core.errors)
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='special', code=ALTERNATIVE)
            self.assertEqual(state['prompt']['kind'], 26)
            state = self.respond(room, state, code=BLUE_EYES)
            self.assertEqual(state['prompt']['kind'], 18)
            state = self.respond(room, state, sequence=0)
            self.assertEqual(state['prompt']['kind'], 19)
            state = self.respond(room, state, position=1)
            self.assertEqual(state['players'][0]['special_summon_count'], 1)

            state = self.respond(room, state, kind='activate', code=ALTERNATIVE)
            state = self.pass_chains(room, state)
            # The desktop automatically chooses the sole destruction target.
            self.assertEqual(state['prompt']['kind'], 11)
            self.assertEqual(state['players'][1]['zones']['monster'], [])
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['grave']], [BLUE_EYES])
            destruction = next(event for event in state['events'] if event['type'] == 'move'
                               and event['from']['player'] == 1 and event['from']['location'] == 4)
            self.assertEqual(destruction['to'], {'player': 1, 'location': 16, 'sequence': 0})
            self.assertEqual(destruction['reason'] & 0x41, 0x41)  # destruction and effect

            state = self.respond(room, state, kind='phase')
            attacks = [action for action in state['prompt']['actions'] if action.get('kind') == 'attack']
            self.assertEqual([(action['card']['code'], action['direct']) for action in attacks], [(DARK_MAGICIAN, True)])
            state = self.respond(room, state, kind='attack', code=DARK_MAGICIAN)
            state = self.pass_chains(room, state)
            self.assertEqual(state['players'][1]['lp'], 5500)
            declaration = next(event for event in reversed(state['events']) if event['type'] == 'attack')
            self.assertIsNone(declaration['to'])
            self.assertEqual(declaration['from'], {'player': 0, 'location': 4, 'sequence': 1})

            state = self.respond(room, state, kind='end')
            state = self.respond(room, state, kind='end')
            self.assertEqual(state['turn'], 3)
            state = self.respond(room, state, kind='phase')
            alternative = next(action for action in state['prompt']['actions']
                               if action.get('kind') == 'attack' and action['card']['code'] == ALTERNATIVE)
            self.assertTrue(alternative['direct'])
            state = self.respond(room, state, kind='attack', code=ALTERNATIVE)
            state = self.pass_chains(room, state)
            self.assertEqual(state['players'][1]['lp'], 2500)
            self.assertEqual(len(self.engine.core.errors), errors)

    def test_multiple_destruction_targets_preserve_the_selected_physical_card(self):
        cards = '''local alternative=Debug.AddCard(38517737,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
alternative:CompleteProcedure()
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=ALTERNATIVE)
            self.assertEqual((state['prompt']['kind'], state['prompt']['title']), (15, '请选择要破坏的卡'))
            self.assertEqual(len(state['prompt']['actions']), 2)
            state = self.respond(room, state, code=BLUE_EYES, sequence=1)
            state = self.pass_chains(room, state)
            self.assertEqual([(card['code'], card['sequence']) for card in state['players'][1]['zones']['monster']], [(BLUE_EYES, 0)])
            destruction = next(event for event in state['events'] if event['type'] == 'move'
                               and event['from']['player'] == 1 and event['from']['location'] == 4)
            self.assertEqual(destruction['from']['sequence'], 1)
            opponent = self.engine.snapshot(room, state['players'][1]['id'])
            self.assertEqual(opponent['players'][1]['zones']['monster'], state['players'][1]['zones']['monster'])

    def test_veiler_chain_negates_destruction_but_keeps_the_attack_oath(self):
        cards = '''local alternative=Debug.AddCard(38517737,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
alternative:CompleteProcedure()
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(97268402,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(14558127,1,1,LOCATION_HAND,1,POS_FACEDOWN)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=ALTERNATIVE)
            self.assertEqual(state['prompt']['kind'], 16)
            state = self.respond(room, state, kind='activate', code=VEILER)
            state = self.pass_chains(room, state)
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['monster']], [BLUE_EYES])
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['grave']], [VEILER])
            self.assertTrue(any(event['type'] == 'chain_negated' and event['number'] == 1 for event in state['events']))
            checkpoint = self.engine.export_duel(room)
            augment_duel_log(state, {})
            self.assertIn('连锁 1 · 「青眼亚白龙」已被无效', state['log'])
            self.assertEqual(self.engine.export_duel(room), checkpoint)
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['hand']], [0])
            self.assertNotIn(self.catalog.card(14558127)['name'], '\n'.join(state['log']))
            state = self.respond(room, state, kind='phase')
            attacks = [action for action in state['prompt']['actions'] if action.get('kind') == 'attack']
            self.assertEqual([action['card']['code'] for action in attacks], [DARK_MAGICIAN])
            self.assertFalse(attacks[0]['direct'])

    def test_strike_chain_negates_activation_and_preserves_the_opponents_monster(self):
        cards = '''local alternative=Debug.AddCard(38517737,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
alternative:CompleteProcedure()
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(40605147,1,1,LOCATION_SZONE,0,POS_FACEDOWN)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=ALTERNATIVE)
            self.assertEqual(state['prompt']['kind'], 16)
            state = self.respond(room, state, kind='activate', code=40605147)
            state = self.pass_chains(room, state)
            augment_duel_log(state, {})
            self.assertIn('连锁 1 · 「青眼亚白龙」已被无效', state['log'])
            self.assertEqual(state['players'][0]['zones']['monster'], [])
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['monster']], [BLUE_EYES])
            self.assertEqual(state['players'][1]['lp'], 6500)
