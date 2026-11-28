"""The beginner Millennium list wins through the real native battle core.

These are actual card effects from the installed scripts, not simulated
attack arithmetic: paid starters must still reveal all five pieces, grant
the cannon's equipment effect, and accept Exodia's damage-calculation boost.
"""
from collections import Counter
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from tests.web.python.resources import native_config, resource_config


PARTS = (33396948, 70903634, 7902349, 8124921, 44519536)
CROSS, CANNON, EXODIA = 37613663, 402416, 83257450
SHIELD, GOLEM, STONE, BLUE = 1164211, 38775407, 74169516, 54475145
FIELD, INFERNO, FIRE = 63017368, 93946239, 23617756


class ExodiaOtkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())
        cls.deck = cls.catalog.deck('exodia-otk')

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)
        self.addCleanup(self.engine.close)
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def test_beginner_list_has_all_five_pieces_and_obeys_the_installed_regulation(self):
        self.assertEqual(len(self.deck['main']), 40)
        result = self.catalog.validate_deck(self.deck)
        self.assertEqual(result['extra'], [EXODIA] * 3)
        self.assertTrue(all(Counter(result['main'])[code] == 1 for code in PARTS))
        self.assertNotIn(70368879, result['main'], 'Upstart must not raise the opponent LP beyond the low-LP OTK threshold')
        self.assertNotIn(33782437, result['main'], 'One Day of Peace prevents the requested battle OTK')

    def _setup_room(self, starter, defense=False):
        hand = [starter, CANNON, PARTS[1], INFERNO, FIRE]
        remaining = list(self.deck['main'])
        for code in hand:
            remaining.remove(code)
        lines = [
            'Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)',
            'Debug.SetPlayerInfo(0,8000,0,0)',
            'Debug.SetPlayerInfo(1,8000,0,0)',
        ]
        for index, code in enumerate(hand):
            lines.append(f'Debug.AddCard({code},0,0,LOCATION_HAND,{index},POS_FACEUP_ATTACK)')
        for index, code in enumerate(remaining):
            lines.append(f'Debug.AddCard({code},0,0,LOCATION_DECK,{index},POS_FACEDOWN)')
        for index in range(3):
            lines.append(f'Debug.AddCard({EXODIA},0,0,LOCATION_EXTRA,{index},POS_FACEDOWN)')
        defender, position = (32012841, 'POS_FACEUP_DEFENSE') if defense else (89631139, 'POS_FACEUP_ATTACK')
        lines.append(f'Debug.AddCard({defender},1,1,LOCATION_MZONE,0,{position})')
        for index in range(40):
            lines.append(f'Debug.AddCard(46986414,1,1,LOCATION_DECK,{index},POS_FACEDOWN)')
        lines.append('Debug.ReloadFieldEnd()')
        source = Path(self.folder.name) / 'exodia-otk.lua'
        source.write_text('\n'.join(lines))
        key = 'test-agent-exodia-otk'
        self.catalog._puzzle_sources[key] = source
        self.addCleanup(self.catalog._puzzle_sources.pop, key, None)
        self.room = self.engine.create_puzzle({'id': 'player', 'name': 'Player'}, key, _seed=42)
        return self.engine.snapshot(self.room, 'player')

    def _respond(self, state, choices):
        return self.engine.respond(self.room, 'player', state['prompt']['id'], choices)

    def _resolve(self, state, preferred=(), boost=False):
        for _ in range(50):
            if state['status'] != 'playing' or state['prompt']['kind'] in (10, 11):
                return state
            prompt = state['prompt']
            actions = prompt['actions']
            passes = [action for action in actions if action.get('kind') == 'pass']
            activate = [action for action in actions if action.get('kind') == 'activate' and action.get('card', {}).get('code') == EXODIA]
            if boost and activate:
                choices = [activate[0]['id']]
            elif passes:
                choices = [passes[0]['id']]
            elif prompt['kind'] == 19:
                choices = [next(action['id'] for action in actions if action.get('position') == 1)]
            elif prompt['kind'] == 15:
                chosen = [action for code in preferred for action in actions if action.get('card', {}).get('code') == code]
                choices = [action['id'] for action in (chosen or actions)[:prompt['max']]]
            else:
                choices = prompt.get('default_actions') or [actions[0]['id']]
            state = self._respond(state, choices)
        self.fail('Unexpected prompt loop: ' + str(state['prompt']))

    def _activate(self, state, code, preferred=()):
        action = next((action for action in state['prompt']['actions']
                       if action.get('kind') == 'activate' and action.get('card', {}).get('code') == code), None)
        available = [(item.get('kind'), item.get('card', {}).get('code'), item.get('description'))
                     for item in state['prompt']['actions']]
        self.assertIsNotNone(action, f'{code} cannot activate: {available}')
        return self._resolve(self._respond(state, [action['id']]), preferred)

    def _make_exodia(self, state, starter):
        if starter == BLUE:
            state = self._activate(state, BLUE, (CROSS,))
        elif starter != CROSS:
            state = self._activate(state, starter)
            state = self._activate(state, starter, (FIELD if starter == STONE else SHIELD if starter == GOLEM else CROSS,))
            if starter == STONE:
                state = self._activate(state, FIELD)
                state = self._activate(state, FIELD, (PARTS[1], SHIELD))
            if starter == GOLEM:
                state = self._activate(state, SHIELD)
            if starter in (GOLEM, STONE):
                state = self._activate(state, SHIELD, (CROSS,))
        return self._activate(state, CROSS, PARTS)

    def test_cross_five_piece_confirmation_preserves_the_following_exodia_selection(self):
        state = self._setup_room(CROSS)
        activate = next(action for action in state['prompt']['actions']
                        if action.get('kind') == 'activate' and action.get('card', {}).get('code') == CROSS)
        state = self._respond(state, [activate['id']])
        self.assertEqual(state['prompt']['kind'], 18)
        state = self._respond(state, state['prompt']['default_actions'])
        self.assertEqual(state['prompt']['kind'], 15)
        self.assertEqual({action['card']['code'] for action in state['prompt']['actions']}, set(PARTS))
        state = self._respond(state, [action['id'] for action in state['prompt']['actions']])

        # ConfirmCards is a presentation event. The core already waits for the
        # subsequent fusion choice, so finishing the list must not answer it.
        prompt = state['prompt']
        self.assertEqual(prompt['kind'], 15)
        self.assertEqual([action['card']['code'] for action in prompt['actions']], [EXODIA] * 3)
        confirmations = [event for event in state['events'] if event['type'] == 'confirm']
        self.assertEqual(len(confirmations), 2)
        self.assertEqual(len({event['id'] for event in confirmations}), 2)
        self.assertTrue(all(event['native_message'] == 31 and event['count'] == 5 and event['list_only']
                            for event in confirmations))
        self.assertEqual({entry['card']['code'] for entry in confirmations[0]['cards']}, set(PARTS))
        self.assertEqual(confirmations[1]['cards'], [], 'The other recipient must not open a second local list')

        journal_length = len(self.engine.duels[self.room]['journal'])
        refreshed = self.engine.snapshot(self.room, 'player')
        self.assertEqual(refreshed['prompt'], prompt)
        self.assertEqual(len(self.engine.duels[self.room]['journal']), journal_length)
        state = self._resolve(self._respond(refreshed, [prompt['actions'][0]['id']]))
        self.assertIn(EXODIA, [card['code'] for card in state['players'][0]['zones']['monster']])
        self.assertIn(PARTS[1], [card['code'] for card in state['players'][0]['zones']['hand']],
                      'Revealing the five pieces must not consume them')
        self.assertEqual(len(state['players'][0]['zones']['extra']), 2)
        self.assertEqual(self.engine.core.errors, [])

    def test_paid_millennium_starters_and_direct_access_deliver_at_least_8000_battle_damage(self):
        for starter in (CROSS, BLUE, SHIELD, GOLEM, STONE):
            for defense in (False, True):
                with self.subTest(starter=starter, defense=defense):
                    state = self._setup_room(starter, defense)
                    state = self._make_exodia(state, starter)
                    expected_lp = 8000 if starter in (CROSS, BLUE) else 6000 if starter == SHIELD else 4000
                    self.assertEqual(state['players'][0]['lp'], expected_lp)
                    # Cannon's granted ignition effect must actually destroy
                    # a spell/trap before it can equip the five pieces.
                    set_card = next(action for action in state['prompt']['actions']
                                    if action.get('kind') == 'set_spell' and action.get('card', {}).get('code') == FIRE)
                    state = self._resolve(self._respond(state, [set_card['id']]))
                    state = self._activate(state, CANNON, (EXODIA,))
                    state = self._activate(state, EXODIA, PARTS)
                    self.assertEqual(state['players'][0]['lp'], expected_lp // 2)
                    equips = [card for card in state['players'][0]['zones']['spell'] if card['sequence'] < 5]
                    self.assertEqual(set(card['code'] for card in equips), set(PARTS))
                    phase = next(action for action in state['prompt']['actions'] if action.get('kind') == 'phase')
                    state = self._resolve(self._respond(state, [phase['id']]))
                    attack = next(action for action in state['prompt']['actions'] if action.get('kind') == 'attack' and action.get('card', {}).get('code') == EXODIA)
                    state = self._resolve(self._respond(state, [attack['id']]), boost=True)
                    self.assertEqual((state['status'], state['winner']), ('finished', 'player'))
                    self.assertEqual(state['players'][1]['lp'], 0)
                    damage = [event['value'] for event in state['events'] if event['type'] == 'damage' and event.get('player') == 1]
                    self.assertTrue(damage and damage[-1] >= 8000)
                    self.assertEqual(self.engine.core.errors, [])


if __name__ == '__main__':
    unittest.main()
