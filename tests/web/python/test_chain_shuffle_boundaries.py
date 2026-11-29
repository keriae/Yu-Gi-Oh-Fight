"""Opaque native shuffles cannot bind an old activation to a new slot occupant."""
import json
import struct
import unittest

from services.game.presentation import chains_snapshot, public_presentation, update_chain_card_states
from .test_chain_presentation import activate, move
from . import test_native_board_state as native_board


class ChainShuffleIdentityTests(unittest.TestCase):
    def test_an_opaque_shuffle_cannot_share_negation_with_a_new_occupant(self):
        for kind, location in ((32, 1), (33, 2), (34, 1), (39, 64)):
            with self.subTest(kind=kind):
                chains = []
                activate(chains, 1, code=100, gps=(0, location, 0, 8))
                shuffle = bytes([0]) if kind in (32, 34) else bytes([0, 1]) + struct.pack('<I', 99999999)
                public_presentation(kind, shuffle, chains)
                activate(chains, 2, code=200, gps=(0, location, 0, 8))
                public_presentation(75, b'\x01', chains)
                resolved = public_presentation(72, b'\x02', chains)[0]
                self.assertNotEqual(chains[0]['_instance_id'], chains[1]['_instance_id'])
                self.assertFalse(resolved['effect_disabled'])
                self.assertFalse(resolved['resolving_negation'])
                self.assertNotIn('_identity_unbound', json.dumps(chains_snapshot(chains)))
                self.assertNotIn('_current_position', json.dumps(chains_snapshot(chains)))
                self.assertNotIn('99999999', json.dumps(chains_snapshot(chains)))

    def test_hidden_set_shuffle_never_reidentifies_an_activation_from_later_moves_or_queries(self):
        chains = []
        activate(chains, gps=(0, 4, 0, 1))
        payload = bytes([4, 2, 0, 4, 0, 8, 0, 4, 1, 8]) + bytes(8)
        public_presentation(36, payload, chains)
        move(chains, (0, 4, 0, 8), (0, 16, 0, 5), code=200)
        public_presentation(53, struct.pack('<I', 100) + bytes([0, 4, 0, 8, 1]), chains)
        update_chain_card_states(chains, [{'monster': [{'code': 100, 'location': 4, 'sequence': 0, 'position': 1, 'status': 1}]}, {}])
        self.assertEqual(chains[0]['at'], {'player': 0, 'location': 4, 'sequence': 0})
        self.assertEqual(chains[0]['_current_code'], 0)
        resolved = public_presentation(72, b'\x01', chains)[0]
        self.assertTrue(resolved['card_changed'])
        self.assertFalse(resolved['effect_disabled'])

    def test_public_set_shuffle_destinations_still_follow_each_exact_instance(self):
        chains = []
        activate(chains, gps=(0, 4, 0, 8))
        payload = bytes([4, 1, 0, 4, 0, 8, 0, 4, 3, 8])
        public_presentation(36, payload, chains)
        self.assertEqual(chains[0]['at'], {'player': 0, 'location': 4, 'sequence': 3})
        self.assertFalse(chains[0]['_identity_unbound'])
        update_chain_card_states(chains, [{'monster': [{'code': 100, 'location': 4, 'sequence': 3, 'position': 1, 'status': 0}]}, {}])
        self.assertFalse(public_presentation(72, b'\x01', chains)[0]['card_changed'])


class NativeChainShuffleBoundaryTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    replay_native = native_board.NativeBoardStateTests.replay_native
    respond = native_board.NativeBoardStateTests.respond

    def test_shuffle_cost_cannot_negate_the_next_different_hand_card(self):
        cards = '''for i,code in ipairs({89631139,74677422,46986414}) do
 local c=Debug.AddCard(code,0,0,LOCATION_HAND,i-1,POS_FACEDOWN)
 local e=Effect.CreateEffect(c)
 e:SetType(EFFECT_TYPE_QUICK_O)
 e:SetCode(EVENT_FREE_CHAIN)
 e:SetRange(LOCATION_HAND)
 e:SetCountLimit(1)
 if code==74677422 then
  e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
   if chk==0 then return true end
   Duel.ShuffleHand(tp)
  end)
 elseif code==46986414 then
  e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
   if chk==0 then return true end
   Duel.NegateActivation(2)
  end)
 end
 e:SetOperation(function(e,tp) Duel.Damage(1-tp,100,REASON_EFFECT) end)
 c:RegisterEffect(e)
end
'''
        with self.scenario(cards) as (room, state):
            for code in (89631139, 74677422, 46986414):
                state = self.respond(room, state, kind='activate', code=code)
            self.assertEqual(state['players'][1]['lp'], 7800)
            activation = {event['number']: event for event in state['events'] if event['type'] == 'chain'}
            self.assertEqual(activation[2]['at'], activation[3]['at'], 'the real shuffle reused the previous activation slot')
            resolving = {event['number']: event for event in state['events'] if event['type'] == 'chain_resolving'}
            self.assertTrue(resolving[2]['activation_negated'])
            self.assertFalse(resolving[3]['activation_negated'])
            self.assertFalse(resolving[3]['effect_disabled'])
            self.assertFalse(resolving[3]['resolving_negation'])

    def test_set_shuffle_erases_the_live_binding_without_exposing_its_secret_destination(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEDOWN_DEFENSE)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 Duel.ChangePosition(g,POS_FACEDOWN_DEFENSE)
 Duel.ShuffleSetCard(g)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            payload = next(payload for kind, payload in recorded if kind == 36)
            self.assertEqual(payload[10:], bytes(8), 'the native wire hides both destinations')
            self.assertEqual(state['players'][0]['zones']['monster'][0]['code'], 46986414)
            chain = self.engine.duels[room]['chains'][0]
            self.assertEqual(chain['_current_code'], 0)
            self.assertTrue(chain['_identity_unbound'])
            spectator = self.engine.spectator_snapshot(room)
            self.assertTrue(all(card['code'] == 0 for card in spectator['players'][0]['zones']['monster']))
            self.assertNotIn('_identity_unbound', json.dumps(spectator))

    def test_a_later_known_xyz_shuffle_destination_cannot_revive_an_opaque_old_binding(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local d=Debug.AddCard(84013237,0,0,LOCATION_MZONE,1,POS_FACEDOWN_DEFENSE)
local m=Debug.AddCard(74677422,0,0,LOCATION_HAND,0,POS_FACEDOWN)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Group.FromCards(c,d)
 Duel.ChangePosition(g,POS_FACEDOWN_DEFENSE)
 Duel.ShuffleSetCard(g)
 Duel.Overlay(d,Group.FromCards(m))
 Duel.ShuffleSetCard(g)
 Duel.ChangePosition(d,POS_FACEUP_ATTACK)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            shuffles = [payload for kind, payload in recorded if kind == 36]
            self.assertEqual(len(shuffles), 2)
            self.assertEqual(shuffles[0][10:], bytes(8))
            self.assertTrue(any(shuffles[1][offset + 1] == 4 for offset in (10, 14)), 'the later shuffle exposes the Xyz destination because it has materials')
            field = state['players'][0]['zones']['monster']
            self.assertEqual([(card['code'], card['sequence']) for card in field], [(84013237, 0), (89631139, 1)])
            chain = self.engine.duels[room]['chains'][0]
            self.assertTrue(chain['_identity_unbound'])
            self.assertEqual(chain['_current_code'], 0)
            self.assertNotIn('_identity_unbound', json.dumps(state))
            replay = self.replay_native(recorded)
            # The original anchor is retained; a known destination for the
            # different Xyz occupant does not identify this old activation.
            live_at = state['chains'][0]['at']
            self.assertEqual(live_at, {'player': 0, 'location': 4, 'sequence': 0})
            replay_chain = next(frame['chains'][0] for frame in reversed(replay['frames']) if frame['chains'])
            self.assertEqual(replay_chain['at'], live_at)

    def test_grave_deck_swap_cost_moves_chained_card_past_the_extra_monster_prefix(self):
        cards = '''Debug.AddCard(23995346,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
local c=Debug.AddCard(46986414,0,0,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_GRAVE,2,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_GRAVE)
e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return true end
 Duel.SwapDeckAndGrave(tp)
end)
e:SetOperation(function(e,tp) Duel.SelectOption(tp,1,2) end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=46986414)
            activation = next(event for event in state['events'] if event['type'] == 'chain')
            chained = next(event for event in state['events'] if event['type'] == 'chain_chained')
            self.assertEqual(activation['at'], {'player': 0, 'location': 16, 'sequence': 1})
            self.assertEqual(chained['at'], {'player': 0, 'location': 1, 'sequence': 0})
            self.assertEqual(state['chains'][0]['at'], chained['at'])
            self.assertEqual(self.engine.duels[room]['chains'][0]['_current_code'], 0)
            replay = self.replay_native(recorded)
            replay_chained = next(event for frame in replay['frames'] for event in frame['events'] if event['type'] == 'chain_chained')
            self.assertEqual(replay_chained['at'], chained['at'])

    def test_grave_extra_monsters_append_after_existing_extra_cards_during_the_swap(self):
        cards = '''Debug.AddCard(89631139,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
Debug.AddCard(23995346,0,0,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
local c=Debug.AddCard(84013237,0,0,LOCATION_GRAVE,2,POS_FACEUP_ATTACK)
Debug.AddCard(84013237,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_GRAVE)
e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return true end
 Duel.SwapDeckAndGrave(tp)
end)
e:SetOperation(function(e,tp) Duel.SelectOption(tp,1,2) end)
c:RegisterEffect(e)
'''
        with self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=84013237)
            self.assertEqual(state['chains'][0]['at'], {'player': 0, 'location': 64, 'sequence': 2})
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['extra']], [84013237, 23995346, 84013237])

    def test_shuffling_extra_preserves_the_public_face_up_pendulum_instance(self):
        cards = '''Debug.AddCard(23995346,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
local c=Debug.AddCard(16178681,0,0,LOCATION_EXTRA,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_EXTRA)
e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return true end
 Duel.ShuffleExtra(tp)
end)
e:SetOperation(function(e,tp) Duel.SelectOption(tp,1,2) end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=16178681)
            payload = next(payload for kind, payload in recorded if kind == 39)
            self.assertEqual(payload[1], 2, 'the wire count includes the public face-up card')
            chain = self.engine.duels[room]['chains'][0]
            self.assertEqual(chain['_current_code'], 16178681)
            self.assertFalse(chain.get('_identity_unbound', False))
            self.assertEqual(chain['at'], {'player': 0, 'location': 64, 'sequence': 1})

    def test_swap_inserts_returned_extra_before_face_up_pendulums_and_shifts_their_live_chains(self):
        cards = '''Debug.AddCard(23995346,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
local p=Debug.AddCard(16178681,0,0,LOCATION_EXTRA,1,POS_FACEUP_ATTACK)
Debug.AddCard(23995346,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
local c=Debug.AddCard(84013237,0,0,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_GRAVE,2,POS_FACEUP_ATTACK)
for _,card in ipairs({p,c}) do
 local e=Effect.CreateEffect(card)
 e:SetType(EFFECT_TYPE_QUICK_O)
 e:SetCode(EVENT_FREE_CHAIN)
 e:SetRange(card==p and LOCATION_EXTRA or LOCATION_GRAVE)
 e:SetCountLimit(1)
 if card==c then
  e:SetCost(function(e,tp,eg,ep,ev,re,r,rp,chk)
   if chk==0 then return true end
   Duel.SwapDeckAndGrave(tp)
  end)
 end
 e:SetOperation(function(e,tp) Duel.SelectOption(tp,1,2) end)
 card:RegisterEffect(e)
end
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=16178681)
            state = self.respond(room, state, kind='activate', code=84013237)
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['extra']], [23995346, 23995346, 84013237, 16178681])
            self.assertEqual([chain['at']['sequence'] for chain in state['chains']], [3, 2])
            self.assertTrue(all(chain['at']['location'] == 64 for chain in state['chains']))
            replay = self.replay_native(recorded)
            replay_chains = next(frame['chains'] for frame in reversed(replay['frames']) if len(frame['chains']) == 2)
            self.assertEqual([chain['at']['sequence'] for chain in replay_chains], [3, 2])


if __name__ == '__main__':
    unittest.main()
