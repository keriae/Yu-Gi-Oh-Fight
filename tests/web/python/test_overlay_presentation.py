"""A real OCG material cost must remain a separate public moving instance."""
import unittest

from . import test_native_board_state as native_board


class NativeOverlayPresentationTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond

    def test_live_and_replay_detach_cost_preserve_the_host_and_material_gps(self):
        cards = '''local c=Debug.AddCard(84013237,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(74677422,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return e:GetHandler():CheckRemoveOverlayCard(tp,1,REASON_COST) end
 e:GetHandler():RemoveOverlayCard(tp,1,1,REASON_COST)
end)
e:SetOperation(function(e,tp) Duel.Damage(1-tp,100,REASON_EFFECT) end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            self.assertEqual(state['players'][0]['zones']['monster'][0]['materials'], [74677422])
            state = self.respond(room, state, kind='activate', code=84013237)
            self.assertEqual(state['players'][0]['zones']['monster'][0]['code'], 84013237)
            self.assertEqual(state['players'][0]['zones']['monster'][0]['materials'], [])
            self.assertEqual(state['players'][1]['lp'], 7900)
            live = next(event for event in state['events'] if event['type'] == 'move' and event['from_overlay'])
            self.assertEqual(live['from'], {'player': 0, 'location': 4, 'sequence': 0})
            self.assertEqual(live['from_position'], 0)
            self.assertEqual(live['to'], {'player': 0, 'location': 16, 'sequence': 0})
            self.assertFalse(live['to_overlay'])
            self.assertEqual(live['reason'] & 0x80, 0x80)
            self.assertEqual(live['reason'] & 0x400, 0)
            self.assertEqual(live['card']['code'], 74677422)
            activation = next(event for event in state['events'] if event['type'] == 'chain')
            chained = next(event for event in state['events'] if event['type'] == 'chain_chained')
            self.assertLess(activation['id'], live['id'])
            self.assertLess(live['id'], chained['id'])
            self.assertEqual(chained['at'], activation['at'])

            replay = self.replay_native(recorded)
            events = [event for frame in replay['frames'] for event in frame['events']]
            replay_move = next(event for event in events if event['type'] == 'move' and event['from_overlay'])
            for key in ('from', 'to', 'from_position', 'to_position', 'from_overlay', 'to_overlay', 'reason'):
                self.assertEqual(replay_move[key], live[key])
            self.assertEqual(replay_move['card']['code'], 74677422)

    def test_live_attachment_uses_material_index_four_instead_of_a_defense_position(self):
        cards = '''local c=Debug.AddCard(84013237,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
for i=1,4 do Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK) end
Debug.AddCard(74677422,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,e:GetHandler())
 Duel.Overlay(e:GetHandler(),g)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=84013237)
            host = state['players'][0]['zones']['monster'][0]
            self.assertEqual(host['materials'], [89631139] * 4 + [74677422])
            self.assertEqual(host['position'], 1)
            attached = next(event for event in state['events'] if event['type'] == 'move' and event['to_overlay'])
            self.assertEqual(attached['from_position'], 1)
            self.assertEqual(attached['to_position'], 4)
            self.assertEqual(attached['card']['code'], 74677422)
            self.assertEqual(attached['from'], {'player': 0, 'location': 4, 'sequence': 1})
            self.assertEqual(attached['to'], {'player': 0, 'location': 4, 'sequence': 0})
            replay = self.replay_native(recorded)
            replay_move = next(event for frame in replay['frames'] for event in frame['events'] if event['type'] == 'move' and event['to_overlay'])
            self.assertEqual(replay_move['to_position'], 4)
            self.assertEqual(replay_move['card']['code'], 74677422)


if __name__ == '__main__':
    unittest.main()
