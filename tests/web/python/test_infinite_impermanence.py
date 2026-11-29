"""Impermanence targeting and negation through the shipping native core.

The pictured 3400/2900 fusion is Blue-Eyes Tyrant Dragon, whose trap immunity
must survive a legal Impermanence target. No browser rule may override it.
"""
import unittest

from . import test_blue_eyes_operations as blue_eyes


IMPERMANENCE = 10045474
JET = 30576089
TYRANT = 11443677
SPIRIT = 59822133

# Shared with the browser's native-snapshot bridge: two legal effect-monster
# targets and one ordinary Blue-Eyes. The trap-immune target is still selectable.
PICTURE_CARDS = '''Debug.AddCard(10045474,0,0,LOCATION_SZONE,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(30576089,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local tyrant=Debug.AddCard(11443677,1,1,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
tyrant:CompleteProcedure()
Debug.AddCard(89631139,1,1,LOCATION_MZONE,2,POS_FACEUP_ATTACK)
'''


class InfiniteImpermanenceOperations(unittest.TestCase):
    setUpClass = classmethod(blue_eyes.BlueEyesOperations.setUpClass.__func__)
    setUp = blue_eyes.BlueEyesOperations.setUp
    tearDown = blue_eyes.BlueEyesOperations.tearDown
    scenario = blue_eyes.BlueEyesOperations.scenario
    respond = blue_eyes.BlueEyesOperations.respond
    pass_chains = blue_eyes.BlueEyesOperations.pass_chains

    def target_event(self, state):
        return next(event for event in reversed(state['events']) if event['type'] == 'targets')

    def test_pictured_multiple_targets_require_an_explicit_native_choice_and_disable_jet(self):
        with self.scenario(PICTURE_CARDS) as (room, state):
            self.assertEqual(state['prompt']['kind'], 16)
            state = self.respond(room, state, kind='activate', code=IMPERMANENCE)
            self.assertEqual((state['prompt']['kind'], state['prompt']['title']),
                             (15, '请选择要无效的卡'))
            self.assertEqual([(action['card']['code'], action['card']['sequence'])
                              for action in state['prompt']['actions']], [(JET, 0), (TYRANT, 1)])
            self.assertFalse(any(event['type'] == 'targets' for event in state['events']))

            state = self.respond(room, state, code=JET, sequence=0)
            state = self.pass_chains(room, state)
            field = {card['code']: card for card in state['players'][1]['zones']['monster']}
            self.assertTrue(field[JET]['status'] & 1, 'the native query marks the selected monster disabled')
            self.assertFalse(field[TYRANT]['status'] & 1)
            self.assertEqual(self.target_event(state)['targets'], [{'player': 1, 'location': 4, 'sequence': 0}])
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['grave']], [IMPERMANENCE])
            self.assertEqual(self.engine.core.errors, [])

    def test_pictured_tyrant_can_be_targeted_but_retains_its_native_trap_immunity(self):
        with self.scenario(PICTURE_CARDS) as (room, state):
            state = self.respond(room, state, kind='activate', code=IMPERMANENCE)
            self.assertEqual(state['prompt']['kind'], 15)
            state = self.respond(room, state, code=TYRANT, sequence=1)
            state = self.pass_chains(room, state)
            tyrant = next(card for card in state['players'][1]['zones']['monster'] if card['code'] == TYRANT)
            self.assertFalse(tyrant['status'] & 1, 'trap immunity is native card behavior, not a failed response')
            self.assertEqual(self.target_event(state)['targets'], [{'player': 1, 'location': 4, 'sequence': 1}])
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['grave']], [IMPERMANENCE])
            self.assertEqual(self.engine.core.errors, [])

    def test_sole_spirit_target_is_selected_automatically_and_negation_expires_at_turn_end(self):
        cards = '''Debug.AddCard(10045474,0,0,LOCATION_SZONE,0,POS_FACEDOWN)
local spirit=Debug.AddCard(59822133,1,1,LOCATION_MZONE,0,POS_FACEUP_DEFENSE)
spirit:CompleteProcedure()
Debug.AddCard(89631139,1,1,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=IMPERMANENCE)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 11, 'MDPro3 skips a sole SelectCard candidate')
            spirit = next(card for card in state['players'][1]['zones']['monster'] if card['code'] == SPIRIT)
            self.assertTrue(spirit['status'] & 1)
            self.assertEqual(self.target_event(state)['targets'], [{'player': 1, 'location': 4, 'sequence': 0}])
            state = self.respond(room, state, kind='end')
            state = self.pass_chains(room, state)
            spirit = next(card for card in state['players'][1]['zones']['monster'] if card['code'] == SPIRIT)
            self.assertFalse(spirit['status'] & 1, 'Impermanence resets at the end of the original turn')
            self.assertEqual(self.engine.core.errors, [])

    def test_a_single_target_chain_really_negates_alternatives_destruction(self):
        cards = '''local alternative=Debug.AddCard(38517737,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
alternative:CompleteProcedure()
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(10045474,1,1,LOCATION_SZONE,0,POS_FACEDOWN)
'''
        with self.scenario(cards) as (room, state):
            state = self.pass_chains(room, state)
            state = self.respond(room, state, kind='activate', code=blue_eyes.ALTERNATIVE)
            self.assertEqual(state['prompt']['kind'], 16)
            state = self.respond(room, state, kind='activate', code=IMPERMANENCE)
            state = self.pass_chains(room, state)
            self.assertEqual([card['code'] for card in state['players'][1]['zones']['monster']], [blue_eyes.BLUE_EYES])
            self.assertTrue(any(event['type'] == 'chain_negated' and event['number'] == 1 for event in state['events']))
            self.assertEqual(self.target_event(state)['targets'], [{'player': 0, 'location': 4, 'sequence': 0}])
            self.assertEqual(self.engine.core.errors, [])

    def test_battle_phase_activation_keeps_the_explicit_target_prompt(self):
        with self.scenario(PICTURE_CARDS) as (room, state):
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 11)
            state = self.respond(room, state, kind='phase')
            self.assertEqual(state['prompt']['kind'], 16)
            self.assertIn('战斗', state['prompt']['title'])
            state = self.respond(room, state, kind='activate', code=IMPERMANENCE)
            self.assertEqual(state['prompt']['kind'], 15)
            self.assertEqual([action['card']['code'] for action in state['prompt']['actions']], [JET, TYRANT])
            state = self.respond(room, state, code=JET, sequence=0)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 10)
            jet = next(card for card in state['players'][1]['zones']['monster'] if card['code'] == JET)
            self.assertTrue(jet['status'] & 1)
            self.assertEqual(self.engine.core.errors, [])


if __name__ == '__main__':
    unittest.main()
