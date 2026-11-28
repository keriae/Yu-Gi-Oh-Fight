"""Native card records remain attached to the exact object shown to a viewer."""
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.native_replay import load_academy_replay
from services.game.protocol import frames
from .resources import native_config, resource_config


class NativeCardHintTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)
        self.addCleanup(self.engine.close)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)

    def scenario(self, cards, *, operation=''):
        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
''' + cards + '''
for p=0,1 do for i=0,9 do Debug.AddCard(46986414,p,p,LOCATION_DECK,i,POS_FACEDOWN) end end
Debug.ReloadFieldEnd()
''' + operation + '\naux.BeginPuzzle()\n'
        source = Path(self.directory.name) / 'card-hints.lua'
        source.write_text(script)
        key = 'test-native-card-hints'
        self.catalog._puzzle_sources[key] = source
        self.addCleanup(self.catalog._puzzle_sources.pop, key, None)
        room = self.engine.create_puzzle({'id': 'owner', 'name': 'Owner'}, key, _seed=42)
        return room, self.engine.snapshot(room, 'owner')

    def respond(self, room, state, *, kind=None, code=None, identifier=None):
        action = next(a for a in state['prompt']['actions'] if
                      (kind is None or a.get('kind') == kind) and
                      (code is None or a.get('card', {}).get('code') == code) and
                      (identifier is None or a['id'] == identifier))
        return self.engine.respond(room, 'owner', state['prompt']['id'], [action['id']])

    def pass_chains(self, room, state):
        for _ in range(20):
            if state['prompt']['kind'] != 16:
                return state
            state = self.respond(room, state, kind='pass')
        self.fail('native chain did not finish')

    def replay(self, recorded):
        data = b''.join(bytes([kind]) + struct.pack('<I', len(payload)) + payload
                        for kind, payload in [*recorded, (11, b'')])
        path = Path(self.directory.name) / 'card-hints.yrp3d'
        path.write_bytes(data)
        catalog = self.catalog
        class FixtureCatalog:
            def replay_source(self, identifier): return path, None
            def card(self, code): return catalog.card(code)
            def effect(self, description): return catalog.effect(description)
        return load_academy_replay(FixtureCatalog(), {'id': 'card-hints', 'name': 'Card records'})

    def test_unmodified_prohibition_retains_declared_card_in_live_watch_recovery_and_replay(self):
        recorded = []
        native_step = self.engine.core.step
        def trace(pointer):
            status, wire = native_step(pointer)
            recorded.extend(frames(wire))
            recorded.extend(self.engine.core.query_packets(pointer))
            return status, wire
        with patch.object(self.engine.core, 'step', side_effect=trace):
            room, state = self.scenario('''Debug.AddCard(43711255,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_HAND,1,POS_FACEDOWN)
''')
            state = self.respond(room, state, kind='activate', code=43711255)
            self.assertEqual(state['prompt']['kind'], 18)
            state = self.respond(room, state, identifier='0')
            self.assertIn(state['prompt']['kind'], (142, 144))
            state = self.respond(room, state, code=89631139)
            state = self.pass_chains(room, state)
        self.assertEqual([(kind, payload.hex()) for kind, payload in recorded if kind == 160],
                         [(160, '0008000502a3a95705')])
        self.assertFalse(any(a.get('kind') == 'summon' and a.get('card', {}).get('code') == 89631139
                             for a in state['prompt']['actions']))
        expected = [{'type': 2, 'value': 89631139, 'text': '卡片记录：青眼白龙'}]
        opponent = self.engine.duels[room]['players'][1]['id']
        for view in (state, self.engine.snapshot(room, opponent), self.engine.spectator_snapshot(room)):
            self.assertEqual(view['players'][0]['zones']['spell'][0].get('card_hints'), expected)
            self.assertEqual(view['attached_effects'], [])
        replay = self.replay(recorded)
        self.assertEqual(replay['players'][0]['zones']['spell'][0].get('card_hints'), expected)
        checkpoint = json.loads(json.dumps(self.engine.export_duel(room)))
        before = self.engine.spectator_snapshot(room)
        self.engine.close(room)
        self.engine.restore_duel(checkpoint)
        self.assertEqual(self.engine.spectator_snapshot(room), before)

    def test_unmodified_overlay_eater_reveals_each_candidate_under_opponent_facedown_xyz(self):
        room, state = self.scenario('''Debug.AddCard(81816475,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
Debug.AddCard(84013237,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(84013237,1,1,LOCATION_MZONE,0,POS_FACEDOWN_DEFENSE)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
''')
        state = self.respond(room, state, kind='activate', code=81816475)
        state = self.pass_chains(room, state)
        self.assertEqual(state['prompt']['kind'], 15)
        candidates = state['prompt']['actions']
        self.assertEqual([(a['card']['code'], a['card']['location'], a['card']['value']) for a in candidates],
                         [(89631139, 132, 0), (46986414, 132, 1)])
        # The legal selection reveals materials, not the concealed Xyz host.
        self.assertEqual(state['players'][1]['zones']['monster'][0]['code'], 0)
        self.assertNotIn('materials', state['players'][1]['zones']['monster'][0])
        state = self.respond(room, state, code=46986414)
        self.assertIn(46986414, state['players'][0]['zones']['monster'][0]['materials'])

    def test_native_client_hints_count_duplicate_effects_and_private_hands_do_not_leak(self):
        room, state = self.scenario('''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local mine=Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
local other=Debug.AddCard(46986414,1,1,LOCATION_HAND,0,POS_FACEDOWN)
''', operation='''local first,second
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local stage=e:GetLabel()
 if stage==0 then
  mine:SetHint(CHINT_CARD,46986414)
  other:SetHint(CHINT_CARD,89631139)
  first=Effect.CreateEffect(c)
  first:SetType(EFFECT_TYPE_SINGLE)
  first:SetProperty(EFFECT_FLAG_CLIENT_HINT)
  first:SetDescription(aux.Stringid(81816475,0))
  first:SetCode(EFFECT_UPDATE_ATTACK)
  first:SetValue(0)
  c:RegisterEffect(first)
  second=first:Clone()
  c:RegisterEffect(second)
 elseif stage==1 then first:Reset()
 else second:Reset() end
 e:SetLabel(stage+1)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)
''')
        state = self.respond(room,state,kind='activate',code=89631139)
        state = self.pass_chains(room,state)
        description = 81816475 << 4
        text = self.catalog.effect(description)
        self.assertEqual(state['players'][0]['zones']['monster'][0]['card_hints'],
                         [{'type':6,'value':description,'text':text+'*2','count':2}])
        self.assertEqual(state['players'][0]['zones']['hand'][0]['card_hints'][0]['value'],46986414)
        self.assertNotIn('card_hints',state['players'][1]['zones']['hand'][0])
        watched = self.engine.spectator_snapshot(room)
        self.assertTrue(all('card_hints' not in card for player in watched['players'] for card in player['zones']['hand']))
        for expected in ([{'type':6,'value':description,'text':text,'count':1}], None):
            state = self.respond(room,state,identifier='0')
            state = self.pass_chains(room,state)
            state = self.respond(room,state,kind='activate',code=89631139)
            state = self.pass_chains(room,state)
            self.assertEqual(state['players'][0]['zones']['monster'][0].get('card_hints'),expected)

    def test_native_same_name_moves_position_resets_and_opaque_shuffle_keep_correct_lifetimes(self):
        recorded = []
        native_step = self.engine.core.step
        def trace(pointer):
            status,wire=native_step(pointer)
            recorded.extend(frames(wire))
            recorded.extend(self.engine.core.query_packets(pointer))
            return status,wire
        with patch.object(self.engine.core,'step',side_effect=trace):
            room,state=self.scenario('''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local d=Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
local f=Debug.AddCard(89631139,0,0,LOCATION_MZONE,3,POS_FACEDOWN_DEFENSE)
local actor=Debug.AddCard(46986414,0,0,LOCATION_MZONE,4,POS_FACEUP_ATTACK)
''',operation='''local e=Effect.CreateEffect(actor)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 if e:GetLabel()==0 then
  c:SetHint(CHINT_CARD,89631139)
  d:SetHint(CHINT_CARD,46986414)
  Duel.MoveSequence(c,2)
  Duel.ChangePosition(d,POS_FACEDOWN_DEFENSE)
 else
  Duel.SendtoGrave(c,REASON_EFFECT)
  d:SetHint(CHINT_CARD,89631139)
  f:SetHint(CHINT_CARD,46986414)
  Duel.ShuffleSetCard(Group.FromCards(d,f))
 end
 e:SetLabel(1)
 Duel.SelectOption(tp,1,2)
end)
actor:RegisterEffect(e)
''')
            state=self.respond(room,state,kind='activate',code=46986414)
            state=self.pass_chains(room,state)
            cards={card['sequence']:card for card in state['players'][0]['zones']['monster']}
            self.assertEqual(cards[2]['card_hints'][0]['value'],89631139)
            self.assertNotIn('card_hints',cards[1])
            replay=self.replay(recorded)
            cards={card['sequence']:card for card in replay['players'][0]['zones']['monster']}
            self.assertEqual(cards[2]['card_hints'][0]['value'],89631139)
            self.assertNotIn('card_hints',cards[1])
            state=self.respond(room,state,identifier='0')
            state=self.pass_chains(room,state)
            state=self.respond(room,state,kind='activate',code=46986414)
            state=self.pass_chains(room,state)
        self.assertTrue(any(kind==36 for kind,_ in recorded))
        self.assertTrue(all('card_hints' not in card for player in state['players']
                            for cards in player['zones'].values() for card in cards))
        replay=self.replay(recorded)
        self.assertTrue(all('card_hints' not in card for player in replay['players']
                            for cards in player['zones'].values() for card in cards))

    def test_native_new_gps_hint_and_compacted_grave_swap_use_current_instance_types_and_prefixes(self):
        for initial_location in ('LOCATION_GRAVE','LOCATION_MZONE'):
            with self.subTest(initial_location=initial_location):
                recorded=[]
                native_step=self.engine.core.step
                def trace(pointer):
                    status,wire=native_step(pointer)
                    recorded.extend(frames(wire))
                    recorded.extend(self.engine.core.query_packets(pointer))
                    return status,wire
                cards='''local actor=Debug.AddCard(46986414,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local normal=Debug.AddCard(89631139,0,0,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
local xyz=Debug.AddCard(84013237,0,0,%s,1,POS_FACEUP_ATTACK)
local fusion=Debug.AddCard(23995346,0,0,LOCATION_GRAVE,%d,POS_FACEUP_ATTACK)
Debug.AddCard(84013237,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
local pendulum=Debug.AddCard(16178681,0,0,LOCATION_EXTRA,1,POS_FACEUP_ATTACK)
''' % (initial_location,2 if initial_location=='LOCATION_GRAVE' else 1)
                operation='''local e=Effect.CreateEffect(actor)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 %s
 xyz:SetHint(CHINT_NUMBER,42)
 pendulum:SetHint(CHINT_NUMBER,99)
 Duel.SendtoDeck(normal,nil,SEQ_DECKBOTTOM,REASON_EFFECT)
 Duel.SwapDeckAndGrave(tp)
 Duel.SelectYesNo(tp,30)
end)
actor:RegisterEffect(e)
''' % ('Duel.SendtoGrave(xyz,REASON_EFFECT)' if initial_location=='LOCATION_MZONE' else '')
                with patch.object(self.engine.core,'step',side_effect=trace):
                    room,state=self.scenario(cards,operation=operation)
                    state=self.respond(room,state,kind='activate',code=46986414)
                    state=self.pass_chains(room,state)
                self.assertEqual(state['prompt']['kind'],13)
                for view in (state,self.replay(recorded)):
                    extra=view['players'][0]['zones']['extra']
                    hinted=next(card for card in extra if card.get('card_hints') and card['card_hints'][0]['value']==42)
                    self.assertEqual(hinted['code'],84013237)
                    self.assertEqual(hinted['sequence'],1 if initial_location=='LOCATION_GRAVE' else 2)
                    pendulum=next(card for card in extra if card['code']==16178681)
                    self.assertEqual(pendulum['card_hints'][0]['value'],99)
                    self.assertEqual(pendulum['sequence'],3)
                    self.assertTrue(all('card_hints' not in card for card in view['players'][0]['zones']['deck']))
                checkpoint=json.loads(json.dumps(self.engine.export_duel(room)))
                before=self.engine.snapshot(room,'owner')
                self.engine.close(room)
                self.engine.restore_duel(checkpoint)
                self.assertEqual(self.engine.snapshot(room,'owner'),before)
                self.engine.close(room)
