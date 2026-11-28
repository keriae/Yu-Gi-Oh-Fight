"""Dracotail material choices through the shipping core and public API."""
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from .resources import native_config, resource_config


MULULU = 7375867
TAURUS = 84477320
PAN = 44482554
ASH = 14558127
GULAMEL = 79755671
ARTHALION = 33760966


class DracotailOperations(unittest.TestCase):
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
    def scenario(self, extra_cards=''):
        source = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(7375867,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(84477320,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(14558127,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(44482554,0,0,LOCATION_HAND,1,POS_FACEDOWN)
Debug.AddCard(33760966,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
Debug.AddCard(79755671,0,0,LOCATION_EXTRA,1,POS_FACEDOWN)
for p=0,1 do
    for i=0,9 do Debug.AddCard(89631139,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
''' + extra_cards + '\nDebug.ReloadFieldEnd()\n'
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'dracotail-operations.lua'
            path.write_text(source)
            key = 'test-dracotail-operations'
            self.catalog._puzzle_sources[key] = path
            try:
                room = self.engine.create_puzzle({'id': 'player', 'name': '玩家'}, key, _seed=42)
                yield room, self.engine.snapshot(room, 'player')
            finally:
                self.catalog._puzzle_sources.pop(key, None)

    def choose(self, room, state, *, code=None, kind=None, selected=None, position=None):
        actions = [action for action in state['prompt']['actions']
                   if (code is None or action.get('card', {}).get('code') == code)
                   and (kind is None or action.get('kind') == kind)
                   and (selected is None or action.get('selected') is selected)
                   and (position is None or action.get('position') == position)]
        self.assertEqual(len(actions), 1, [(action['id'], action['label']) for action in actions])
        return self.engine.respond(room, 'player', state['prompt']['id'], [actions[0]['id']])

    def begin_fusion(self, room, state, code):
        state = self.choose(room, state, code=MULULU, kind='activate')
        self.assertEqual(state['prompt']['kind'], 15)
        self.assertNotIn('finishable', state['prompt'])
        state = self.choose(room, state, code=code)
        self.assertEqual(state['prompt']['kind'], 26)
        self.assertEqual((state['prompt']['min'], state['prompt']['max']), (1, 1))
        self.assertIs(state['prompt']['finishable'], False)
        self.assertIs(state['prompt']['can_cancel'], False)
        self.assertIs(state['prompt']['cancelable'], False)
        return state

    def finish_summon(self, room, state, code):
        self.assertEqual(state['prompt']['kind'], 18)
        self.assertNotIn('finishable', state['prompt'])
        state = self.engine.respond(room, 'player', state['prompt']['id'], state['prompt']['default_actions'])
        if state['prompt']['kind'] == 19:
            state = self.choose(room, state, position=1)
        self.assertIn(code, [card['code'] for card in state['players'][0]['zones']['monster']])
        self.assertEqual(self.engine.core.errors, [])
        return state

    def test_second_material_candidates_are_reissued_by_the_core_and_exclude_two_field_cards(self):
        with self.scenario() as (room, state):
            state = self.begin_fusion(room, state, GULAMEL)
            self.assertEqual((state['prompt']['overall_min'], state['prompt']['overall_max']), (2, 2))
            old_prompt = state['prompt']
            state = self.choose(room, state, code=TAURUS, selected=False)
            self.assertEqual(state['prompt']['kind'], 26)
            self.assertNotEqual(state['prompt']['id'], old_prompt['id'])
            candidates = [action for action in state['prompt']['actions'] if not action.get('selected')]
            self.assertEqual({action['card']['code'] for action in candidates}, {ASH, PAN})
            self.assertEqual([action['card']['code'] for action in state['prompt']['actions']
                              if action.get('selected')], [TAURUS])
            reconnected = self.engine.snapshot(room, 'player')['prompt']
            self.assertEqual(reconnected['id'], state['prompt']['id'])
            for key in ('overall_min', 'overall_max', 'finishable', 'can_cancel'):
                self.assertEqual(reconnected[key], state['prompt'][key])
            self.assertEqual([action['card']['code'] for action in reconnected['actions']
                              if action.get('selected')], [TAURUS])
            # IDs are prompt-local and may now refer to a different card.
            with self.assertRaisesRegex(ValueError, '过期'):
                self.engine.validate_response(room, 'player', old_prompt['id'], ['0'])
            state = self.choose(room, state, code=ASH, selected=False)
            state = self.finish_summon(room, state, GULAMEL)
            self.assertEqual(Counter(card['code'] for card in state['players'][0]['zones']['grave']),
                             Counter([TAURUS, ASH]))
            self.assertIn(MULULU, [card['code'] for card in state['players'][0]['zones']['monster']])

    def test_variable_material_selection_can_unselect_then_finish_without_looping(self):
        with self.scenario() as (room, state):
            state = self.begin_fusion(room, state, ARTHALION)
            self.assertEqual((state['prompt']['overall_min'], state['prompt']['overall_max']), (2, 128))
            state = self.choose(room, state, code=TAURUS, selected=False)
            state = self.choose(room, state, code=PAN, selected=False)
            native = self.engine.duels[room]['prompt']
            self.assertTrue(native.meta['finish'])
            self.assertIs(state['prompt']['finishable'], True)
            self.assertIs(state['prompt']['can_cancel'], False)
            self.assertIs(state['prompt']['cancelable'], True)
            self.assertEqual(native.encode(state['prompt']['default_actions']), -1)
            self.assertEqual({action['card']['code'] for action in state['prompt']['actions']
                              if action.get('selected')}, {TAURUS, PAN})
            opponent = self.engine.duels[room]['players'][1]['id']
            waiting = self.engine.snapshot(room, opponent)['prompt']
            self.assertEqual(waiting['actions'], [])
            for key in ('overall_min', 'overall_max', 'finishable', 'can_cancel'):
                self.assertNotIn(key, waiting)
            self.assertNotIn('default_actions', waiting)
            spectator = self.engine.spectator_snapshot(room)['prompt']
            self.assertEqual(spectator['actions'], [])
            for key in ('overall_min', 'overall_max', 'finishable', 'can_cancel'):
                self.assertNotIn(key, spectator)

            state = self.choose(room, state, code=TAURUS, selected=True)
            self.assertFalse(self.engine.duels[room]['prompt'].meta['finish'])
            self.assertIs(state['prompt']['finishable'], False)
            self.assertFalse(any(action.get('kind') == 'cancel' for action in state['prompt']['actions']))
            state = self.choose(room, state, code=TAURUS, selected=False)
            self.assertIs(state['prompt']['finishable'], True)
            finish_ids = state['prompt']['default_actions']
            self.assertEqual(self.engine.duels[room]['prompt'].encode(finish_ids), -1)
            state = self.engine.respond(room, 'player', state['prompt']['id'], finish_ids)
            state = self.finish_summon(room, state, ARTHALION)
            self.assertEqual(Counter(card['code'] for card in state['players'][0]['zones']['grave']),
                             Counter([TAURUS, PAN]))
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['hand']], [ASH])

    def test_aquarius_hand_activation_cost_relocates_chain_spot_before_material_choices(self):
        with self.scenario('Debug.AddCard(1498449,0,0,LOCATION_HAND,2,POS_FACEDOWN)') as (room, state):
            state = self.choose(room, state, code=1498449, kind='activate')
            for _ in range(10):
                if state['prompt']['kind'] != 16:
                    break
                state = self.choose(room, state, kind='pass')
            self.assertEqual(state['prompt']['kind'], 15)
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['grave']], [1498449])
            chain = next(entry for entry in state['chains'] if entry['card']['code'] == 1498449)
            self.assertIs(chain['chained'], True)
            self.assertEqual(chain['at'], {'player': 0, 'location': 16, 'sequence': 0})
            self.assertEqual(chain['card']['location'], 16)
            activation = next(event for event in state['events'] if event['type'] == 'chain')
            self.assertEqual(activation['at'], {'player': 0, 'location': 2, 'sequence': 2})
            committed = next(event for event in state['events'] if event['type'] == 'chain_chained')
            resolving = next(event for event in state['events'] if event['type'] == 'chain_resolving')
            self.assertEqual(committed['at'], chain['at'])
            self.assertEqual(resolving['at'], chain['at'])
            event_types = [event['type'] for event in state['events']]
            self.assertLess(event_types.index('chain'), event_types.index('move'))
            self.assertLess(event_types.index('move'), event_types.index('chain_chained'))
            self.assertEqual(self.engine.core.errors, [])
            state = self.choose(room, state, code=GULAMEL)
            self.assertEqual(state['prompt']['kind'], 26)
            state = self.choose(room, state, code=TAURUS, selected=False)
            self.assertEqual({action['card']['code'] for action in state['prompt']['actions']
                              if not action.get('selected')}, {ASH, PAN})
            state = self.choose(room, state, code=ASH, selected=False)
            state = self.finish_summon(room, state, GULAMEL)
            self.assertEqual(Counter(card['code'] for card in state['players'][0]['zones']['grave']),
                             Counter([1498449, TAURUS, ASH]))
            self.assertEqual(state['chains'], [])

    def test_reconnecting_during_activation_cost_keeps_chain_uncommitted(self):
        extra = '''Debug.AddCard(43898403,0,0,LOCATION_HAND,2,POS_FACEDOWN)
Debug.AddCard(44095762,1,1,LOCATION_SZONE,0,POS_FACEDOWN)'''
        with self.scenario(extra) as (room, state):
            state = self.choose(room, state, code=43898403, kind='activate')
            self.assertEqual(state['prompt']['kind'], 18)
            state = self.engine.respond(room, 'player', state['prompt']['id'], state['prompt']['default_actions'])
            self.assertEqual(state['prompt']['kind'], 15)
            reconnected = self.engine.snapshot(room, 'player')
            self.assertEqual(reconnected['prompt']['id'], state['prompt']['id'])
            self.assertIs(reconnected['chains'][0]['chained'], False)
            self.assertEqual(reconnected['chains'][0]['at'], {'player': 0, 'location': 8, 'sequence': 0})
            self.assertNotIn('chain_chained', [event['type'] for event in reconnected['events']])
            state = self.choose(room, state, code=ASH)
            self.assertIn('chain_chained', [event['type'] for event in state['events']])
            self.assertEqual(state['players'][1]['zones']['spell'], [])
            self.assertEqual(state['chains'], [])
            self.assertIs(reconnected['chains'][0]['chained'], False)
            self.assertEqual(self.engine.core.errors, [])
