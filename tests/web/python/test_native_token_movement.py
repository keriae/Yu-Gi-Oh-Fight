"""Real token creation/removal messages use the native unknown-location boundary."""
import unittest

from . import test_native_board_state as native_board


class NativeTokenMovementTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond

    def test_created_and_destroyed_token_keeps_exact_native_boundaries_in_live_and_replay(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 if e:GetLabel()==0 then
  local token=Duel.CreateToken(tp,73915052)
  Duel.SpecialSummon(token,0,tp,tp,false,false,POS_FACEUP_DEFENSE)
  e:SetLabel(1)
 else
  local g=Duel.GetMatchingGroup(function(c) return c:IsType(TYPE_TOKEN) end,tp,LOCATION_MZONE,0,nil)
  Duel.Destroy(g,REASON_EFFECT)
 end
end)
c:RegisterEffect(e)'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            self.assertEqual(state['prompt']['kind'], 18)
            prompt = self.engine.duels[room]['prompt']
            state = self.engine.respond(room, 'player', prompt.id, prompt.default_ids())
            created = next(event for event in state['events'] if event['type'] == 'move')
            self.assertEqual(created['from']['location'], 0)
            self.assertEqual((created['to']['location'], created['to']['sequence'], created['to_position']), (4, 1, 4))
            self.assertEqual(created['card']['code'], 73915052)
            self.assertTrue(created['card']['type'] & 0x4000)
            self.assertEqual(state['players'][0]['zones']['monster'][1]['code'], 73915052)
            state = self.respond(room, state, kind='activate', code=89631139)
            destroyed = [event for event in state['events'] if event['type'] == 'move'][-1]
            self.assertEqual(destroyed['from'], created['to'])
            self.assertEqual(destroyed['to']['location'], 0)
            self.assertEqual(destroyed['card']['code'], 73915052)
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['monster']], [89631139])
            replay = self.replay_native(recorded)
            native_moves = [event for event in replay['events'] if event['type'] == 'move']
            for actual, expected in zip(native_moves, (created, destroyed)):
                self.assertEqual({key: value for key, value in actual.items() if key != 'id'},
                                 {key: value for key, value in expected.items() if key != 'id'})
            self.assertEqual(len(native_moves), 2)
            self.assertEqual([card['code'] for card in replay['players'][0]['zones']['monster']], [89631139])


if __name__ == '__main__':
    unittest.main()
