"""Public wire events survive changes before the next native field query."""
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from . import test_blue_eyes_operations as operations
from .resources import native_config, resource_config


class NativePublicEventsTests(unittest.TestCase):
    scenario = operations.BlueEyesOperations.scenario
    respond = operations.BlueEyesOperations.respond
    pass_chains = operations.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    def test_confirm_decktop_keeps_public_order_while_actual_deck_stays_hidden(self):
        # A fixture ignition effect exercises the actual native reveal opcode;
        # no manually manufactured message reaches the service interpreter.
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.ConfirmDecktop(1,2) end)
c:RegisterEffect(e)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            event = next(event for event in state['events'] if event.get('native_message') == 30)
            self.assertEqual([entry['at']['sequence'] for entry in event['cards']], [9, 8])
            self.assertEqual([entry['card']['code'] for entry in event['cards']], [89631139, 89631139])
            self.assertFalse(event['list_only'])
            self.assertTrue(all(card['code'] == 0 for card in state['players'][1]['zones']['deck']))
            spectator = self.engine.snapshot(room, state['players'][1]['id'])
            revealed = next(event for event in spectator['events'] if event.get('native_message') == 30)
            self.assertEqual(revealed['cards'], event['cards'])

    def test_battle_flip_keeps_revealed_identity_after_card_moves_to_grave(self):
        cards = '''Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(40640057,1,1,LOCATION_MZONE,0,POS_FACEDOWN_DEFENSE)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='phase')
            state = self.respond(room, state, kind='attack', code=89631139)
            state = self.pass_chains(room, state)
            flip = next(event for event in state['events'] if event['type'] == 'position')
            self.assertEqual(flip['card']['code'], 40640057)
            self.assertEqual((flip['from_position'], flip['position']), (8, 4))
            self.assertEqual(flip['at'], {'player': 1, 'location': 4, 'sequence': 0})
            self.assertEqual(state['players'][1]['zones']['monster'], [])
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['grave']], [40640057])

    def test_question_blocks_only_opponents_grave_list_and_restores_after_guess(self):
        cards = '''Debug.AddCard(38723936,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(46986414,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=38723936)
            if state['prompt']['kind'] == 18:
                state = self.respond(room, state, sequence=0)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 142)
            opponent_id = state['players'][1]['id']
            opponent = self.engine.snapshot(room, opponent_id)
            self.assertTrue(opponent['board']['cannot_check_grave'])
            self.assertNotIn('cannot_check_grave', state['board'])
            # The desktop prohibits reopening the grave list; it retains
            # public pile faces and the AI's already-visible field/history.
            self.assertEqual([card['code'] for card in opponent['players'][0]['zones']['grave']],
                             [46986414, 89631139])
            ai_state = self.engine.ai_context(room, 'player')['mac_state']
            self.assertEqual([card['id'] for card in ai_state['players'][1]['graveyard']],
                             [46986414, 89631139])
            guess = next(action for action in opponent['prompt']['actions']
                         if action.get('card', {}).get('code') == 46986414)
            self.engine.respond(room, 'player', opponent['prompt']['id'], [guess['id']])
            for viewer in ('player', opponent_id):
                finished = self.engine.snapshot(room, viewer)
                self.assertNotIn('cannot_check_grave', finished['board'])
                self.assertEqual([card['code'] for card in finished['players'][0]['zones']['banished']],
                                 [46986414])


if __name__ == '__main__':
    unittest.main()
