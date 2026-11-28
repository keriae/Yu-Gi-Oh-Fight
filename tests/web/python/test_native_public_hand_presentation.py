"""Native EFFECT_PUBLIC identities survive movement and replay presentation."""
import unittest

from . import test_native_board_state as native_board


class NativePublicHandPresentationTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond
    pass_chains = native_board.NativeBoardStateTests.pass_chains

    def test_public_draw_replay_preserves_native_high_bit_and_only_public_opponent_cards(self):
        for draw_side in (0, 1):
            with self.subTest(draw_side=draw_side):
                cards = '''local draw_side=%d
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local public=Effect.GlobalEffect()
public:SetType(EFFECT_TYPE_FIELD)
public:SetCode(EFFECT_PUBLIC)
public:SetTargetRange(LOCATION_HAND,LOCATION_HAND)
public:SetTarget(function(e,c) return c:GetControler()==draw_side and c:IsCode(46986414) end)
Duel.RegisterEffect(public,0)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.Draw(draw_side,2,REASON_EFFECT) end)
c:RegisterEffect(e)''' % draw_side
                with self.record_native() as recorded, self.scenario(cards, deck_codes=[46986414, 89631139, 46986414]) as (room, state):
                    state = self.respond(room, state, kind='activate', code=89631139)
                    state = self.pass_chains(room, state)
                    live = next(event for event in state['events'] if event['type'] == 'draw')
                    replay = self.replay_native(recorded)
                    actual = next(event for event in replay['events'] if event['type'] == 'draw')
                    self.assertEqual(actual['cards'], live['cards'])
                    self.assertEqual(actual['cards'][0], {'code': 46986414, 'position': 5})
                    self.assertEqual(actual['cards'][1], {'code': 89631139} if draw_side == 0 else {'code': 0})
                    self.assertEqual([card['code'] for card in replay['players'][draw_side]['zones']['hand']],
                                     [46986414, 89631139 if draw_side == 0 else 0])

    def test_public_hand_return_has_public_source_and_a_concealed_deck_destination(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local m=Debug.AddCard(46986414,1,1,LOCATION_HAND,0,POS_FACEDOWN)
local public=Effect.GlobalEffect()
public:SetType(EFFECT_TYPE_FIELD)
public:SetCode(EFFECT_PUBLIC)
public:SetTargetRange(LOCATION_HAND,LOCATION_HAND)
Duel.RegisterEffect(public,0)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.SendtoDeck(m,nil,SEQ_DECKBOTTOM,REASON_EFFECT) end)
c:RegisterEffect(e)'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            self.assertEqual(state['players'][1]['zones']['hand'][0]['position'], 5)
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            event = next(event for event in state['events'] if event['type'] == 'move')
            self.assertEqual((event['from']['location'], event['from_position'], event['to']['location']), (2, 5, 1))
            self.assertTrue(event['from_public_hand'])
            self.assertNotIn('to_public_hand', event)
            self.assertEqual(event['card']['code'], 46986414)
            self.assertTrue(all(card['code'] == 0 for card in self.engine.spectator_snapshot(room)['players'][1]['zones']['deck']))
            replay = self.replay_native(recorded)
            actual = next(event for event in replay['events'] if event['type'] == 'move')
            self.assertEqual({key: value for key, value in actual.items() if key != 'id'},
                             {key: value for key, value in event.items() if key != 'id'})


if __name__ == '__main__':
    unittest.main()
