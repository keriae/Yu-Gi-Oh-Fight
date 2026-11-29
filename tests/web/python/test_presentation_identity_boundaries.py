"""Publish native identity boundaries without publishing replacement codes."""
import json
import struct
import unittest

from services.game.presentation import presentation_snapshot, public_presentation
from . import test_native_board_state as native_board


class PresentationIdentityBoundaryWireTests(unittest.TestCase):
    def test_private_shuffle_codes_are_not_part_of_public_boundary_events(self):
        private_code = 99999999
        for kind in (32, 34, 39):
            with self.subTest(kind=kind):
                payload = b'\x01' if kind != 39 else bytes([1, 1]) + struct.pack('<I', private_code)
                event = public_presentation(kind, payload, [])[0]
                self.assertEqual(event, {'type': 'shuffle_extra' if kind == 39 else 'shuffle_deck',
                                         'native_message': kind, 'player': 1,
                                         **({'count': 1} if kind == 39 else {})})
                self.assertNotIn(str(private_code), json.dumps(presentation_snapshot([event], omniscient=True)))

    def test_set_shuffle_keeps_public_destinations_and_marks_hidden_destinations_unknown(self):
        payload = bytes([4, 2, 0, 4, 0, 8, 0, 4, 1, 8, 0, 4, 3, 8, 0, 0, 0, 0])
        event = public_presentation(36, payload, [])[0]
        self.assertEqual(event, {'type': 'shuffle_set', 'native_message': 36, 'moves': [
            {'from': {'player': 0, 'location': 4, 'sequence': 0},
             'to': {'player': 0, 'location': 4, 'sequence': 3}},
            {'from': {'player': 0, 'location': 4, 'sequence': 1}, 'to': None},
        ]})
        self.assertEqual(public_presentation(35, b'\x01', []),
                         [{'type': 'swap_deck_grave', 'native_message': 35, 'player': 1}])


class NativePresentationIdentityBoundaryTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond
    pass_chains = native_board.NativeBoardStateTests.pass_chains

    def test_effect_handler_attached_as_cost_resolves_and_negates_at_its_material_gps(self):
        cards = '''local c=Debug.AddCard(84013237,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local m=Debug.AddCard(74677422,0,0,LOCATION_HAND,0,POS_FACEDOWN)
local e=Effect.CreateEffect(m)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_HAND)
e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return true end
 Duel.Overlay(c,Group.FromCards(e:GetHandler()))
end)
e:SetOperation(function() Duel.NegateEffect(Duel.GetCurrentChain()) end)
m:RegisterEffect(e)'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=74677422)
            host = state['players'][0]['zones']['monster'][0]
            self.assertEqual((host['code'], host['materials']), (84013237, [74677422]))
            replay = self.replay_native(recorded)
            expected = {'player': 0, 'location': 0x84, 'sequence': 0, 'material_index': 0}
            for view in (state, replay):
                for kind in ('chain_chained', 'chain_resolving', 'chain_negated'):
                    event = next(event for event in view['events'] if event['type'] == kind)
                    self.assertEqual(event['at'], expected)
                    self.assertEqual(event['card']['code'], 74677422)
                self.assertTrue(next(event for event in view['events'] if event['type'] == 'chain_resolving')['resolving_negation'])

    def test_actual_core_shuffles_and_zone_swap_have_matching_live_and_replay_boundaries(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEDOWN_DEFENSE)
Debug.AddCard(74677422,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 Duel.ChangePosition(g,POS_FACEDOWN_DEFENSE)
 Duel.ShuffleSetCard(g)
 Duel.ShuffleDeck(tp)
 Duel.SwapDeckAndGrave(tp)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            kinds = {kind for kind, _ in recorded}
            self.assertTrue({32, 35, 36}.issubset(kinds))
            boundary_types = {'shuffle_deck', 'shuffle_extra', 'shuffle_set', 'swap_deck_grave'}
            expected = [event for event in state['events'] if event['type'] in boundary_types]
            self.assertTrue(expected)
            hidden = next(event for event in expected if event['type'] == 'shuffle_set')
            self.assertEqual([move['to'] for move in hidden['moves']], [None, None])
            spectator = self.engine.spectator_snapshot(room)
            self.assertEqual([event for event in spectator['events'] if event['type'] in boundary_types], expected)
            replay = self.replay_native(recorded)
            self.assertEqual([{key: value for key, value in event.items() if key != 'id'}
                              for event in replay['events'] if event['type'] in boundary_types],
                             [{key: value for key, value in event.items() if key != 'id'} for event in expected])
            self.assertNotIn('74677422', json.dumps(expected))


if __name__ == '__main__':
    unittest.main()
