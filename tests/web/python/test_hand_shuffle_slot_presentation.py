"""MSG33 intermediate slots follow native wire order and viewer privacy."""
import json
import struct
import unittest
from unittest.mock import patch

from services.game.presentation import presentation_snapshot, public_presentation
from services.game.protocol import frames
from . import test_chain_presentation as chain_presentation
from . import test_native_board_state as native_board


A, B = 89631139, 55144522


def row(code, sequence, position=10, player=1):
    return {'code': code, 'player': player, 'location': 2,
            'sequence': sequence, 'position': position}


def shuffle_cards(event, viewers=(), **kwargs):
    return presentation_snapshot([event], viewers, **kwargs)[0]['cards']


class HandShuffleSlotWireTests(unittest.TestCase):
    def test_only_a_complete_immediate_query_can_publish_public_hand_slots(self):
        payload = bytes([1, 2]) + struct.pack('<II', A, B)
        queried = [row(B, 1, 5), row(A, 0)]
        event = public_presentation(33, payload, [], hand_identity=True, shuffle_hand=queried)[0]
        public = [row(0, 0), row(B, 1, 5)]
        self.assertEqual(shuffle_cards(event, [1]), [row(A, 0, 1), row(B, 1, 5)])
        for viewers in ([0], []):
            self.assertEqual(shuffle_cards(event, viewers), public)
        self.assertEqual(shuffle_cards(event, [1], hand_identity=False), public)
        self.assertEqual(shuffle_cards(event, omniscient=True), [row(A, 0, 1), row(B, 1, 5)])
        self.assertNotIn(str(A), json.dumps(presentation_snapshot([event], [])))
        queried[0]['position'] = 10
        queried[1]['position'] = 5
        self.assertEqual(shuffle_cards(event), public, 'a later public effect cannot rewrite the earlier event')

    def test_missing_partial_mismatched_or_private_queries_do_not_reveal_wire_codes(self):
        payload = bytes([1, 2]) + struct.pack('<II', A | 0x80000000, B)
        cases = [None, [], [row(A, 0, 5)], [row(A, 0, 5), row(B, 0, 5)],
                 [row(B, 0, 5), row(A, 1, 5)], [row(A, 0, 5, 0), row(B, 1, 5, 0)],
                 [row(A, 0, 1), row(B, 1, 10)], [row(A, None, 5), row(B, 1, 5)]]
        for queried in cases:
            with self.subTest(queried=queried):
                event = public_presentation(33, payload, [], hand_identity=True, shuffle_hand=queried)[0]
                self.assertEqual(shuffle_cards(event), [row(0, 0), row(0, 1)])
                self.assertEqual(shuffle_cards(event, [1]), [row(A, 0, 1), row(B, 1, 1)])

    def test_owner_opt_out_and_duplicate_slots_do_not_invent_card_instances(self):
        payload = bytes([1, 2]) + struct.pack('<II', A, A)
        event = public_presentation(33, payload, [], shuffle_hand=[row(A, 0), row(A, 1)])[0]
        for kwargs in ({'viewers': [1]}, {'omniscient': True}):
            self.assertEqual(presentation_snapshot([event], **kwargs)[0]['cards'], [row(0, 0), row(0, 1)])
        opted_in = public_presentation(33, payload, [], hand_identity=True)[0]
        self.assertEqual(shuffle_cards(opted_in, [1]), [row(A, 0, 1), row(A, 1, 1)])

    def test_live_same_step_later_message_cannot_supply_an_earlier_shuffle_public_mask(self):
        shuffle = bytes([33, 0, 2]) + struct.pack('<II', A, B)
        option = bytes([14, 0, 2]) + struct.pack('<II', 1, 2)
        engine, duel = chain_presentation.NativeChainPumpTests().fixture([shuffle + option])
        engine.core.zones = lambda pointer, player: {'hand': [row(A, 0, 5, 0), row(B, 1, 5, 0)]} if player == 0 else {}
        engine._advance(duel)
        event = next(event for event in duel['events'] if event['type'] == 'shuffle_hand')
        self.assertEqual(shuffle_cards(event), [row(0, 0, player=0), row(0, 1, player=0)])
        self.assertEqual(shuffle_cards(event, [0]), [row(A, 0, 1, 0), row(B, 1, 1, 0)])


class NativeHandShuffleSlotTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond
    pass_chains = native_board.NativeBoardStateTests.pass_chains

    def test_actual_draw_shuffle_move_keeps_the_intermediate_replacement_order(self):
        cards = '''local c=Debug.AddCard(74677422,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 Duel.Draw(tp,1,REASON_EFFECT)
 local b=Duel.GetMatchingGroup(function(c) return c:IsCode(55144522) end,tp,LOCATION_HAND,0,nil):GetFirst()
 Duel.ShuffleHand(tp)
 Duel.MoveToField(b,tp,tp,LOCATION_SZONE,POS_FACEUP_ATTACK,true,1)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)'''
        create = self.engine.create_puzzle
        with patch.object(self.engine, 'create_puzzle', side_effect=lambda player, key, **kwargs: create(player, key, _seed=1)):
            with self.record_native() as recorded, self.scenario(cards, deck_codes=[B] * 10) as (room, state):
                state = self.respond(room, state, kind='activate', code=74677422)
                actual = [(kind, payload) for kind, payload in recorded if kind in (90, 33, 50)]
                self.assertEqual([kind for kind, _ in actual], [90, 33, 50])
                self.assertEqual(struct.unpack('<II', actual[1][1][2:]), (B, A))
                self.assertEqual(actual[2][1][4:7], bytes([0, 2, 0]))
                self.assertEqual([(card['code'], card['sequence']) for card in state['players'][0]['zones']['hand']], [(A, 0)])
                event = next(event for event in state['events'] if event['type'] == 'shuffle_hand')
                expected = [row(B, 0, 1, 0), row(A, 1, 1, 0)]
                self.assertEqual(event['cards'], expected)
                data = self.engine.duels[room]
                opponent = data['players'][1]['id']
                for view in (self.engine.snapshot(room, opponent), self.engine.spectator_snapshot(room),
                             self.engine.snapshot(room, 'player', _hand_presentation=False)):
                    hidden = next(event for event in view['events'] if event['type'] == 'shuffle_hand')
                    self.assertEqual(hidden['cards'], [row(0, 0, player=0), row(0, 1, player=0)])
                    self.assertNotIn(str(A), json.dumps(hidden))
                replay = self.replay_native(recorded)
                self.assertEqual(next(event for event in replay['events'] if event['type'] == 'shuffle_hand')['cards'], expected)

    def public_changes(self):
        return '''local c=Debug.AddCard(74677422,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(55144522,0,0,LOCATION_HAND,1,POS_FACEDOWN)
local function reveal(code)
 local public=Effect.GlobalEffect()
 public:SetType(EFFECT_TYPE_FIELD)
 public:SetCode(EFFECT_PUBLIC)
 public:SetTargetRange(LOCATION_HAND,LOCATION_HAND)
 public:SetTarget(function(e,c) return c:IsCode(code) end)
 Duel.RegisterEffect(public,0)
 return public
end
local public=reveal(55144522)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 Duel.ShuffleHand(tp)
 if e:GetLabel()==0 then
  public:Reset()
  e:SetLabelObject(reveal(89631139))
  e:SetLabel(1)
 else
  e:GetLabelObject():Reset()
 end
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)'''

    def finish_public_changes(self, room, state):
        for _ in range(2):
            state = self.respond(room, state, kind='activate', code=74677422)
            self.assertEqual(state['prompt']['kind'], 14)
            state = self.engine.respond(room, 'player', state['prompt']['id'], ['0'])
            state = self.pass_chains(room, state)
        return state

    def test_actual_packed_double_shuffle_preserves_both_owner_orders(self):
        cards = self.public_changes().replace(''' if e:GetLabel()==0 then
  public:Reset()
  e:SetLabelObject(reveal(89631139))
  e:SetLabel(1)
 else
  e:GetLabelObject():Reset()
 end''', ' Duel.ShuffleHand(tp)')
        groups = []
        with self.record_native() as recorded:
            step = self.engine.core.step
            def trace(pointer):
                status, data = step(pointer)
                groups.append([kind for kind, _ in frames(data)])
                return status, data
            with patch.object(self.engine.core, 'step', side_effect=trace), self.scenario(cards) as (room, state):
                state = self.respond(room, state, kind='activate', code=74677422)
                self.assertIn([33, 33], groups)
                wire = [payload for kind, payload in recorded if kind == 33]
                events = [event for event in state['events'] if event['type'] == 'shuffle_hand']
                self.assertEqual(len(events), 2)
                self.assertEqual([[card['code'] for card in event['cards']] for event in events],
                                 [list(struct.unpack('<II', payload[2:])) for payload in wire])
                public = [event for event in self.engine.spectator_snapshot(room)['events'] if event['type'] == 'shuffle_hand']
                self.assertEqual([card['code'] for card in public[0]['cards']], [0, 0])
                self.assertEqual([card['code'] for card in public[1]['cards'] if card['code']], [B])
                replay = self.replay_native(recorded)
                self.assertEqual([event['cards'] for event in replay['events'] if event['type'] == 'shuffle_hand'],
                                 [event['cards'] for event in events])

    def test_actual_public_mask_belongs_to_each_shuffle_before_later_effect_changes(self):
        with self.record_native() as recorded, self.scenario(self.public_changes()) as (room, state):
            state = self.finish_public_changes(room, state)
            shuffles = [payload for kind, payload in recorded if kind == 33]
            self.assertEqual(len(shuffles), 4, 'the core also shuffles when EFFECT_PUBLIC changes')
            self.assertTrue(all(not code & 0x80000000 for payload in shuffles for code in struct.unpack('<II', payload[2:])),
                            'MSG33 does not carry DRAW\'s EFFECT_PUBLIC high bit')
            public = self.engine.spectator_snapshot(room)
            self.assertTrue(all(card['code'] == 0 for card in public['players'][0]['zones']['hand']))
            public_events = [event for event in public['events'] if event['type'] == 'shuffle_hand']
            self.assertEqual([[card['code'] for card in event['cards'] if card['code']] for event in public_events],
                             [[B], [A], [A], []])
            for event in public_events:
                self.assertTrue(all(card['position'] == (5 if card['code'] else 10) for card in event['cards']))
            replay = self.replay_native(recorded)
            replay_events = [event for event in replay['events'] if event['type'] == 'shuffle_hand']
            live_events = [event for event in state['events'] if event['type'] == 'shuffle_hand']
            self.assertEqual([event['cards'] for event in replay_events], [event['cards'] for event in live_events])
            full = replay['omniscient_frames'][-1]
            self.assertEqual([event['cards'] for event in full['events'] if event['type'] == 'shuffle_hand'],
                             [event['cards'] for event in live_events])

    def test_replay_without_immediate_queries_cannot_use_later_public_queries(self):
        cards = self.public_changes().replace('89631139,0,0,LOCATION_HAND', '89631139,1,1,LOCATION_HAND')
        cards = cards.replace('55144522,0,0,LOCATION_HAND', '55144522,1,1,LOCATION_HAND')
        cards = cards.replace('Duel.ShuffleHand(tp)', 'Duel.ShuffleHand(1)')
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            self.finish_public_changes(room, state)
            filtered, skip_queries = [], False
            for kind, payload in recorded:
                if kind == 33:
                    skip_queries = True
                elif kind in (6, 7) and skip_queries:
                    continue
                else:
                    skip_queries = False
                filtered.append((kind, payload))
            replay = self.replay_native(filtered)
            events = [event for event in replay['events'] if event['type'] == 'shuffle_hand']
            self.assertEqual(len(events), 4)
            self.assertTrue(all(event['cards'] == [row(0, 0), row(0, 1)] for event in events))
            # Omniscient playback still has each bare native replacement
            # order, without inventing public markers from the later field.
            full = replay['omniscient_frames'][-1]
            full_events = [event for event in full['events'] if event['type'] == 'shuffle_hand']
            self.assertTrue(all(card['position'] == 1 for event in full_events for card in event['cards']))
            self.assertTrue(all(sorted(card['code'] for card in event['cards']) == sorted([A, B]) for event in full_events))


if __name__ == '__main__':
    unittest.main()
