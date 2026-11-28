"""Integration coverage against the shipping native rules, not a mock duel."""
from .resources import resource_config, native_config
import re
import struct
import ctypes
import unittest
from unittest.mock import patch
import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path
from collections import Counter
from contextlib import closing
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt, sum_valid, announce_matches


class NativeDuels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog=Catalog(resource_config())
        # Normal monsters guarantee a meaningful full duel without relying on
        # any heuristic ability to pilot a modern combo deck.
        normals=[c['code'] for c in cls.catalog.cards.values() if c['type']==0x11 and c['level']==4 and c['atk']>=1700 and not c['alias']][:14]
        cls.deck={'main':([code for code in normals for _ in range(3)])[:40],'extra':[],'side':[]}

    def setUp(self):
        # Existing rule scenarios name native seats explicitly. Random opening
        # branches have independent coverage in test_turn_order.py.
        first=patch('services.game.duel.secrets.randbelow',return_value=0)
        first.start(); self.addCleanup(first.stop)
        config=native_config({'enforce_regulation':False})
        self.engine=DuelEngine(config,self.catalog)
        if not self.engine.available: self.skipTest(self.engine.error)

    def tearDown(self): self.engine.close()

    def players(self):
        return [{'id':'one','name':'第一位玩家','deck':self.deck},{'id':'two','name':'第二位玩家','deck':self.deck}]

    def test_real_multiplayer_duel_summons_attacks_and_finishes(self):
        duel_id=self.engine.create(self.players())
        initial=self.engine.snapshot(duel_id,'one')
        self.assertEqual(initial['turn'],1)
        self.assertIsNone(initial['end_reason'])
        self.assertEqual(initial['initial_lp'], [8000, 8000])
        self.assertEqual(len(initial['players'][0]['zones']['hand']),5)
        self.assertEqual(len(initial['players'][1]['zones']['hand']),5)
        self.assertTrue(all(c['code']==0 and 'atk' not in c for c in initial['players'][1]['zones']['hand']))
        self.assertTrue(all(c['code'] for c in initial['players'][0]['zones']['hand']))
        self.assertTrue(all(c['code']==0 for c in initial['players'][0]['zones']['deck']))
        self.assertEqual(initial['board']['viewer_side'],0)
        self.assertEqual(self.engine.snapshot(duel_id,'two')['board']['viewer_side'],1)
        self.assertEqual(sum(e['count'] for e in initial['events'] if e['type']=='draw'),10)
        for _ in range(240):
            d=self.engine.duels[duel_id]
            if d['status']!='playing': break
            prompt=d['prompt']; user=d['players'][prompt.player]['id']
            self.engine.respond(duel_id,user,prompt.id,prompt.default_ids())
        final=self.engine.snapshot(duel_id,'one')
        self.assertEqual(final['status'],'finished')
        self.assertEqual(final['end_reason'],'native')
        self.assertIn(final['winner'],('one','two'))
        self.assertGreater(final['turn'],1)
        self.assertTrue(any('通常召唤' in entry for entry in final['log']))
        self.assertTrue(any('攻击宣言' in entry for entry in final['log']))
        self.assertEqual(min(p['lp'] for p in final['players']),0)
        self.assertLessEqual(len(final['events']),64)
        self.assertEqual([e['id'] for e in final['events']],sorted({e['id'] for e in final['events']}))
        attacks=[e for e in final['events'] if e['type']=='attack']
        self.assertTrue(attacks)
        for event in final['events']:
            self.assertNotIn('code',event)
            for key in ('at','from','to'):
                if event.get(key):
                    self.assertEqual(set(event[key]),{'player','location','sequence'})
                    self.assertIn(event[key]['player'],(0,1))

    def test_permissions_stale_prompts_and_ai_perspective(self):
        players=self.players(); players[1].update(id='ai:one',ai=True,controller='one')
        duel_id=self.engine.create(players,'ai')
        with self.assertRaises(ValueError): self.engine.snapshot(duel_id,'outsider')
        with self.assertRaises(ValueError): self.engine.respond(duel_id,'ai:one','1',['0'])
        with self.assertRaises(ValueError): self.engine.respond(duel_id,'one','old',['0'])
        with self.assertRaises(ValueError): self.engine.respond(duel_id,'one','1',['forged'])
        state=self.engine.snapshot(duel_id,'one')
        end=next(a for a in state['prompt']['actions'] if a.get('kind')=='end')
        self.engine.respond(duel_id,'one',state['prompt']['id'],[end['id']])
        ai=self.engine.ai_context(duel_id,'one')
        self.assertTrue(all(c['code']==0 for c in ai['players'][0]['zones']['hand']))
        self.assertTrue(all(c['code'] for c in ai['players'][1]['zones']['hand']))
        self.assertTrue(ai['prompt']['actions'])
        public=self.engine.snapshot(duel_id,'one')
        self.assertTrue(all(c['code']==0 for c in public['players'][1]['zones']['hand']))

    def test_prompt_ids_cannot_be_reused_between_native_rooms(self):
        first = self.engine.create(self.players(), settings={'seed': 42})
        second = self.engine.create(self.players(), settings={'seed': 42})
        a, b = self.engine.snapshot(first, 'one'), self.engine.snapshot(second, 'one')
        self.assertNotEqual(a['prompt']['id'], b['prompt']['id'])
        self.assertTrue(a['prompt']['id'].startswith(first + ':'))
        with self.assertRaises(ValueError):
            self.engine.respond(second, 'one', a['prompt']['id'], a['prompt']['default_actions'])
        self.assertEqual(self.engine.snapshot(second, 'one')['revision'], b['revision'])

    def test_native_summoning_statistics_reset_at_each_turn(self):
        room = self.engine.create(self.players(), settings={'seed': 42})
        initial = self.engine.snapshot(room, 'one')
        self.assertEqual(initial['phase_code'], 4)
        self.assertEqual([(p['summon_count'], p['special_summon_count']) for p in initial['players']], [(0, 0), (0, 0)])
        action = next(a for a in initial['prompt']['actions'] if a.get('kind') == 'summon')
        state = self.engine.respond(room, 'one', initial['prompt']['id'], [action['id']])
        for _ in range(3):
            if state['players'][0]['summon_count']:
                break
            prompt = self.engine.duels[room]['prompt']
            state = self.engine.respond(room, 'one', prompt.id, prompt.default_ids())
        self.assertEqual(state['players'][0]['summon_count'], 1)
        self.assertEqual(state['players'][1]['summon_count'], 0)
        for _ in range(10):
            if state['turn'] > initial['turn']:
                break
            prompt = self.engine.duels[room]['prompt']
            ids = [a['id'] for a in prompt.actions if a.get('kind') == 'end'] or prompt.default_ids()
            state = self.engine.respond(room, self.engine.duels[room]['players'][prompt.player]['id'], prompt.id, ids)
        self.assertGreater(state['turn'], initial['turn'])
        self.assertEqual([(p['summon_count'], p['special_summon_count']) for p in state['players']], [(0, 0), (0, 0)])

    def test_public_effects_in_player_snapshots_match_viewer_side(self):
        from services.game.presentation import update_attached_effects
        room = self.engine.create(self.players(), settings={'seed': 42})
        effects = self.engine.duels[room]['attached_effects']
        update_attached_effects(165, struct.pack('<BBi', 0, 6, 89631139 << 4), effects)
        self.assertEqual(self.engine.snapshot(room, 'one')['attached_effects'][0]['owner'], 1)
        self.assertEqual(self.engine.snapshot(room, 'two')['attached_effects'][0]['owner'], 2)
        self.assertEqual(self.engine.snapshot(room, 'two')['attached_effects'][0]['card']['name'], self.catalog.card(89631139)['name'])

    def test_all_academy_and_curated_decks_advance_a_native_turn_without_script_errors(self):
        decks = self.catalog.starter_decks()
        self.assertIn('ryzeal', [deck['id'] for deck in decks])
        for deck in decks:
            with self.subTest(deck=deck['id']):
                error_count = len(self.engine.core.errors)
                room = self.engine.create([{'id':'one','name':'One','deck':deck},
                                           {'id':'two','name':'Two','deck':deck}], settings={'seed':42})
                try:
                    for _ in range(160):
                        duel = self.engine.duels[room]
                        if duel['status'] != 'playing' or duel['turn'] >= 2:
                            break
                        prompt = duel['prompt']
                        self.engine.respond(room, duel['players'][prompt.player]['id'], prompt.id, prompt.default_ids())
                    duel = self.engine.duels[room]
                    self.assertTrue(duel['status'] == 'finished' or duel['turn'] >= 2)
                    self.assertNotEqual(duel['status'], 'error')
                    self.assertEqual(len(self.engine.core.errors), error_count)
                finally:
                    self.engine.close(room)

    def test_practice_uses_the_academy_starting_hand_with_real_native_draws(self):
        deck=self.catalog.deck('blue-eyes')
        players=[{'id':'one','name':'练习玩家','deck':deck,'starter_hand':deck['starter_hand']},
            {'id':'two','name':'陪练','deck':deck}]
        duel_id=self.engine.create(players,'practice')
        state=self.engine.snapshot(duel_id,'one')
        self.assertEqual([c['code'] for c in state['players'][0]['zones']['hand']],deck['starter_hand'])
        actual=self.engine.duels[duel_id]['zones'][0]
        self.assertEqual(Counter(c['code'] for name in ('hand','deck') for c in actual[name]),Counter(deck['main']))
        self.assertEqual(len(state['players'][0]['zones']['deck']),len(deck['main'])-5)

    def test_room_settings_change_actual_native_lp_hand_draw_rule_and_shuffle(self):
        settings={'lp':4321,'starting_hand':3,'draw_count':2,'no_shuffle':True,'master_rule':5,'seed':19}
        duel_id=self.engine.create(self.players(),settings=settings)
        state=self.engine.snapshot(duel_id,'one')
        self.assertEqual(state['settings'],{**{key:value for key,value in settings.items() if key!='seed'},'turn_order':'random'})
        self.assertEqual(state['initial_lp'], [4321, 4321])
        self.assertEqual([player['lp'] for player in state['players']],[4321,4321])
        self.assertEqual([card['code'] for card in state['players'][0]['zones']['hand']],self.deck['main'][:3])
        self.assertEqual(len(state['players'][1]['zones']['hand']),3)
        end=next(action for action in state['prompt']['actions'] if action.get('kind')=='end')
        next_state=self.engine.respond(duel_id,'one',state['prompt']['id'],[end['id']])
        self.assertEqual(next_state['turn'],2)
        self.assertEqual(len(next_state['players'][1]['zones']['hand']),5)
        # Query the actual native rule, rather than trusting a copied setting.
        query=self.engine.core.lib.query_field_info
        query.restype=ctypes.c_int32; query.argtypes=[ctypes.c_void_p,ctypes.c_void_p]
        for rule in range(1,6):
            room=self.engine.create(self.players(),settings={**settings,'master_rule':rule,'draw_count':0})
            buffer=ctypes.create_string_buffer(65536)
            self.assertGreater(query(self.engine.duels[room]['pointer'],buffer),2)
            self.assertEqual(buffer.raw[1],rule)
            self.engine.close(room)

    def test_native_seed_repeats_opening_and_practice_keeps_its_trusted_hand(self):
        settings={'seed':12345,'master_rule':5}
        openings=[]
        for _ in range(2):
            room=self.engine.create(self.players(),settings=settings)
            openings.append([card['code'] for card in self.engine.snapshot(room,'one')['players'][0]['zones']['hand']])
            self.engine.close(room)
        self.assertEqual(openings[0],openings[1])
        deck=self.catalog.deck('blue-eyes')
        players=[{'id':'one','name':'Practice','deck':deck,'starter_hand':deck['starter_hand']},
                 {'id':'two','name':'Opponent','deck':deck}]
        room=self.engine.create(players,'practice',settings={'starting_hand':30,'no_shuffle':True,'lp':5000})
        state=self.engine.snapshot(room,'one')
        self.assertEqual(state['settings']['starting_hand'],5)
        self.assertEqual([card['code'] for card in state['players'][0]['zones']['hand']],deck['starter_hand'])
        self.assertEqual([player['lp'] for player in state['players']],[5000,5000])

    def test_ai_spectator_board_does_not_publish_private_draw_codes(self):
        players=self.players()
        for index,player in enumerate(players): player.update(id=f'ai:{index}',ai=True,controller='owner')
        duel_id=self.engine.create(players,'spectator')
        state=self.engine.snapshot(duel_id,'owner')
        self.assertEqual(state['board']['viewer_side'],0)
        self.assertTrue(all(c['code']==0 for p in state['players'] for c in p['zones']['hand']))
        self.assertTrue(all(not {'atk','def','base_atk','base_def'}&c.keys()
                            for p in state['players'] for c in p['zones']['hand']))
        self.assertEqual({e['type'] for e in state['events']},{'draw','phase'})
        self.assertTrue(all(set(e)==({'id','type','player','count'} if e['type']=='draw' else {'id','type','player','phase_code'}) for e in state['events']))
        ai=self.engine.ai_context(duel_id,'owner')
        self.assertEqual(ai['board']['viewer_side'],0)
        self.assertEqual(ai['events'],state['events'])

    def test_original_puzzle_loads_its_field_and_preserves_native_failure_condition(self):
        duel_id=self.engine.create_puzzle({'id':'one','name':'残局玩家'},'puzzle-sample1')
        state=self.engine.snapshot(duel_id,'one')
        self.assertEqual([p['lp'] for p in state['players']],[8000,1500])
        self.assertEqual(state['initial_lp'], [8000, 1500])
        self.assertEqual(state['players'][0]['zones']['monster'][0]['code'],89943723)
        self.assertEqual(len(state['players'][1]['zones']['monster']),3)
        end=next(a for a in state['prompt']['actions'] if a.get('kind')=='end')
        final=self.engine.respond(duel_id,'one',state['prompt']['id'],[end['id']])
        # Original traps may still offer an end-phase chain before the puzzle
        # failure condition resolves; explicitly decline those legal windows.
        for _ in range(6):
            if final['status']!='playing': break
            prompt=self.engine.duels[duel_id]['prompt']
            self.assertEqual(prompt.kind,16)
            final=self.engine.respond(duel_id,'one',prompt.id,prompt.default_ids())
        self.assertEqual(final['status'],'finished')
        self.assertEqual(final['players'][0]['lp'],0)
        self.assertEqual(final['winner'],final['players'][1]['id'])
        with self.assertRaises(ValueError): self.engine.create_puzzle({'id':'one','name':'X'},'../sample1.lua')

    def test_native_dynamic_card_queries_preserve_current_fields_and_hidden_identity(self):
        script='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local normal=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local pendulum=Debug.AddCard(16178681,0,0,LOCATION_PZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(41999284,0,0,LOCATION_MZONE,5,POS_FACEUP_ATTACK)
Debug.AddCard(16178681,0,0,LOCATION_DECK,0,POS_FACEDOWN)
Debug.AddCard(89631139,1,1,LOCATION_DECK,0,POS_FACEDOWN)
Debug.AddCard(1861629,1,1,LOCATION_EXTRA,0,POS_FACEDOWN)
Debug.AddCard(16178681,1,1,LOCATION_SZONE,0,POS_FACEDOWN)
Debug.AddCard(41999284,1,1,LOCATION_MZONE,0,POS_FACEDOWN_DEFENSE)
Debug.AddCard(89631139,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,1,1,LOCATION_REMOVED,0,POS_FACEDOWN)
local function change(card,code,value)
 local effect=Effect.CreateEffect(card)
 effect:SetType(EFFECT_TYPE_SINGLE)
 effect:SetCode(code)
 effect:SetValue(value)
 card:RegisterEffect(effect)
end
change(normal,EFFECT_CHANGE_ATTRIBUTE,ATTRIBUTE_FIRE)
change(normal,EFFECT_CHANGE_RACE,RACE_WARRIOR)
change(normal,EFFECT_SET_BASE_ATTACK,2400)
change(normal,EFFECT_SET_BASE_DEFENSE,1800)
change(normal,EFFECT_UPDATE_ATTACK,700)
change(normal,EFFECT_UPDATE_DEFENSE,-500)
change(pendulum,EFFECT_CHANGE_LSCALE,7)
change(pendulum,EFFECT_CHANGE_RSCALE,2)
Debug.ReloadFieldEnd()
aux.BeginPuzzle()
'''
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/'dynamic-query.lua'; source.write_text(script)
            self.catalog._puzzle_sources['test-dynamic-query']=source
            try:
                duel_id=self.engine.create_puzzle({'id':'one','name':'玩家'},'test-dynamic-query')
                state=self.engine.snapshot(duel_id,'one')
                zones=state['players'][0]['zones']
                normal=next(card for card in zones['monster'] if card['code']==89631139)
                self.assertEqual((normal['attribute'],normal['race']),(4,1))
                self.assertNotEqual(normal['attribute'],self.catalog.cards[89631139]['attribute'])
                self.assertNotEqual(normal['race'],self.catalog.cards[89631139]['race'])
                self.assertEqual((normal['base_atk'],normal['base_def'],normal['atk'],normal['def']),
                                 (2400,1800,3100,1300))
                self.assertNotEqual(normal['base_atk'],self.catalog.cards[89631139]['atk'])
                self.assertNotEqual(normal['base_def'],self.catalog.cards[89631139]['def'])
                pendulum=zones['spell'][0]
                self.assertEqual((pendulum['lscale'],pendulum['rscale']),(7,2))
                self.assertEqual((self.catalog.cards[16178681]['lscale'],self.catalog.cards[16178681]['rscale']),(4,4))
                link=next(card for card in zones['monster'] if card['code']==41999284)
                self.assertEqual((link['link'],link['link_marker'],link['def']),(1,2,0))
                self.assertEqual((link['base_atk'],link['base_def']),(self.catalog.cards[41999284]['atk'],0))
                self.assertEqual(link['link_marker'],self.catalog.cards[41999284]['def'])
                # Raw queries contain these fields even for concealed cards.
                # Neither an opponent nor a deck owner may infer their identity.
                private_fields={'type','attribute','race','atk','def','base_atk','base_def','level','rank','status','materials','counters','lscale','rscale','link','link_marker'}
                raw=self.engine.duels[duel_id]['zones'][1]['monster'][0]
                self.assertTrue({'attribute','race','base_atk','base_def','lscale','rscale','link','link_marker'}<=raw.keys())
                for zone in ('deck','hand','monster','spell','extra','banished'):
                    for card in state['players'][1]['zones'][zone]:
                        with self.subTest(hidden_zone=zone):
                            self.assertEqual(card['code'],0)
                            self.assertFalse(private_fields&card.keys())
                self.assertEqual(zones['deck'][0]['code'],0)
                self.assertFalse(private_fields&zones['deck'][0].keys())
                opponent=self.engine.snapshot(duel_id,state['players'][1]['id'])
                public_normal=next(card for card in opponent['players'][0]['zones']['monster'] if card['code']==89631139)
                self.assertEqual((public_normal['base_atk'],public_normal['base_def'],public_normal['atk'],public_normal['def']),
                                 (2400,1800,3100,1300))
                own_hidden=opponent['players'][1]['zones']['monster'][0]
                self.assertEqual((own_hidden['code'],own_hidden['link'],own_hidden['link_marker']),(41999284,1,2))
                self.assertEqual((own_hidden['base_atk'],own_hidden['base_def']),(self.catalog.cards[41999284]['atk'],0))
                for player in opponent['players']:
                    for card in player['zones']['deck']:
                        self.assertEqual(card['code'],0)
                        self.assertFalse(private_fields&card.keys())
                self.assertFalse(self.engine.core.errors)
            finally: self.catalog._puzzle_sources.pop('test-dynamic-query',None)

    def test_native_tribute_snapshot_exposes_required_release_value_independently_of_card_count(self):
        script='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(17444133,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
aux.BeginPuzzle()
'''
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/'tribute-values.lua'; source.write_text(script)
            self.catalog._puzzle_sources['test-tribute-values']=source
            try:
                room=self.engine.create_puzzle({'id':'one','name':'玩家'},'test-tribute-values')
                state=self.engine.snapshot(room,'one')
                summon=next(action for action in state['prompt']['actions'] if action.get('kind')=='summon' and action['card']['code']==89631139)
                state=self.engine.respond(room,'one',state['prompt']['id'],[summon['id']])
                self.assertEqual(state['prompt']['kind'],20)
                self.assertEqual(state['prompt']['min'],1)
                self.assertEqual(state['prompt']['tribute_min'],2)
                ordinary=[action for action in state['prompt']['actions'] if action.get('kind')!='cancel']
                self.assertEqual(sorted(action['release_value'] for action in ordinary),[1,2])
                prompt=self.engine.duels[room]['prompt']
                double=next(action for action in ordinary if action['release_value']==2)
                self.assertEqual(prompt.encode([double['id']]),bytes([1,int(double['id'])]))
                single=next(action for action in ordinary if action['release_value']==1)
                with self.assertRaisesRegex(ValueError,'解放值不足'):
                    self.engine.respond(room,'one',state['prompt']['id'],[single['id']])
                self.assertEqual(self.engine.snapshot(room,'one')['prompt']['id'],state['prompt']['id'])
                state=self.engine.respond(room,'one',state['prompt']['id'],[double['id']])
                self.assertEqual(state['prompt']['kind'],18)
                state=self.engine.respond(room,'one',state['prompt']['id'],state['prompt']['default_actions'])
                self.assertEqual({card['code'] for card in state['players'][0]['zones']['monster']},{89631139,46986414})
                self.assertEqual([card['code'] for card in state['players'][0]['zones']['grave']],[17444133])
                self.assertEqual(self.engine.core.errors,[])
            finally:
                self.catalog._puzzle_sources.pop('test-tribute-values',None)

    def test_native_single_card_selection_advances_without_a_browser_click_and_multiple_candidates_still_wait(self):
        # A real native ignition effect requests a deck card, then a YesNo.
        # Observe engine response bytes at the actual SelectCard boundary;
        # this is not an assertion about how a browser button is classified.
        normal=self.deck['main'][0]
        for count in (1,2):
            with self.subTest(candidates=count), tempfile.TemporaryDirectory() as folder:
                script=f'''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard({normal},0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_DECK,0,POS_FACEDOWN)
{('Debug.AddCard(89631139,0,0,LOCATION_DECK,1,POS_FACEDOWN)' if count==2 else '')}
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp,eg,ep,ev,re,r,rp)
    local g=Duel.SelectMatchingCard(tp,aux.TRUE,tp,LOCATION_DECK,0,1,1,nil)
    Duel.SendtoHand(g,nil,REASON_EFFECT)
    Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
                source=Path(folder)/'single-selection.lua'; source.write_text(script)
                key='test-native-single-selection'; self.catalog._puzzle_sources[key]=source
                responses=[]; original=self.engine.core.response_bytes
                def capture(pointer,value):
                    prompt=self.engine.duels[room]['prompt']
                    if prompt and prompt.kind==15:
                        responses.append((prompt.min,len([a for a in prompt.actions if a.get('card')]),value.raw[:2]))
                    return original(pointer,value)
                try:
                    room=self.engine.create_puzzle({'id':'one','name':'玩家'},key)
                    state=self.engine.snapshot(room,'one')
                    activate=next(a for a in state['prompt']['actions'] if a.get('kind')=='activate')
                    self.engine.core.response_bytes=capture
                    state=self.engine.respond(room,'one',state['prompt']['id'],[activate['id']])
                    for _ in range(8):
                        if state['prompt']['kind']!=16: break
                        passed=next(a for a in state['prompt']['actions'] if a.get('kind')=='pass')
                        state=self.engine.respond(room,'one',state['prompt']['id'],[passed['id']])
                    if count==1:
                        self.assertEqual(state['prompt']['kind'],13)
                        self.assertEqual(responses,[(1,1,bytes([1,0]))])
                        self.assertTrue(any(c['code']==46986414 for c in state['players'][0]['zones']['hand']))
                    else:
                        self.assertEqual(state['prompt']['kind'],15)
                        self.assertEqual(responses,[])
                        self.assertEqual(len([a for a in state['prompt']['actions'] if a.get('card')]),2)
                        picked=state['prompt']['actions'][0]['id']
                        state=self.engine.respond(room,'one',state['prompt']['id'],[picked])
                        self.assertEqual(state['prompt']['kind'],13)
                        self.assertEqual(responses,[(1,2,bytes([1,0]))])
                finally:
                    self.engine.core.response_bytes=original
                    self.catalog._puzzle_sources.pop(key,None)
                    if 'room' in locals(): self.engine.close(room)

    def test_independent_catalogs_rebind_the_global_native_callbacks(self):
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/'cards.cdb'
            shutil.copyfile(self.catalog.database,database)
            with closing(sqlite3.connect(database)) as db, db:
                db.execute('update datas set atk=atk+10000')
            other_catalog=Catalog({'card_database':str(database)})
            other=DuelEngine(dict(self.engine.config,card_database=str(database)),other_catalog)
            self.assertTrue(other.available,other.error)
            try:
                for engine,catalog in [(other,other_catalog),(self.engine,self.catalog),(other,other_catalog)]:
                    duel_id=engine.create(self.players())
                    state=engine.snapshot(duel_id,'one')
                    for card in state['players'][0]['zones']['hand']:
                        self.assertEqual(card['atk'],catalog.card(card['code'])['atk'])
                    engine.close(duel_id)
            finally: other.close()

    def test_native_single_option_and_single_position_skip_dialogs_but_multiple_options_wait(self):
        normal=self.deck['main'][0]
        for count in (1,2):
            with self.subTest(options=count), tempfile.TemporaryDirectory() as folder:
                script=f'''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard({normal},0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
    local option=Duel.SelectOption(tp,500{',501' if count==2 else ''})
    Duel.Hint(HINT_NUMBER,tp,option)
    local position=Duel.SelectPosition(tp,c,POS_FACEUP_ATTACK)
    Duel.Hint(HINT_NUMBER,tp,position)
    Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
                source=Path(folder)/'single-option-position.lua'; source.write_text(script)
                key='test-native-single-option-position'; self.catalog._puzzle_sources[key]=source
                responses=[]; original=self.engine.core.response
                def capture(pointer,value):
                    prompt=self.engine.duels[room]['prompt']
                    if prompt and prompt.kind in (14,19): responses.append((prompt.kind,value))
                    return original(pointer,value)
                try:
                    room=self.engine.create_puzzle({'id':'one','name':'玩家'},key)
                    state=self.engine.snapshot(room,'one')
                    activate=next(a for a in state['prompt']['actions'] if a.get('kind')=='activate')
                    self.engine.core.response=capture
                    state=self.engine.respond(room,'one',state['prompt']['id'],[activate['id']])
                    for _ in range(8):
                        if state['prompt']['kind']!=16: break
                        passed=next(a for a in state['prompt']['actions'] if a.get('kind')=='pass')
                        state=self.engine.respond(room,'one',state['prompt']['id'],[passed['id']])
                    if count==2:
                        self.assertEqual(state['prompt']['kind'],14)
                        self.assertEqual(state['prompt']['title'],'效果选择')
                        self.assertEqual(responses,[])
                        state=self.engine.respond(room,'one',state['prompt']['id'],['0'])
                    self.assertEqual(state['prompt']['kind'],13)
                    self.assertEqual(state['prompt']['caption'],'选择')
                    # This shipping core resolves one-position requests itself;
                    # it still publishes a one-option SelectOption for the UI.
                    self.assertEqual(responses,[(14,0)])
                    self.assertIn('宣言数字 · 1',state['log'])
                    self.assertFalse(self.engine.core.errors)
                finally:
                    self.engine.core.response=original
                    self.catalog._puzzle_sources.pop(key,None)
                    if 'room' in locals(): self.engine.close(room)

    def test_native_tribute_summon_place_and_trigger_prompts_keep_desktop_event_context(self):
        for description in (0,221):
            with self.subTest(description=description), tempfile.TemporaryDirectory() as folder:
                script=f'''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_SINGLE+EFFECT_TYPE_TRIGGER_O)
e:SetCode(EVENT_SUMMON_SUCCESS)
e:SetDescription({description})
e:SetOperation(function(e,tp) Duel.SelectYesNo(tp,30) end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
                source=Path(folder)/'summon-trigger.lua'; source.write_text(script)
                key='test-native-summon-trigger'; self.catalog._puzzle_sources[key]=source
                try:
                    room=self.engine.create_puzzle({'id':'one','name':'玩家'},key)
                    state=self.engine.snapshot(room,'one')
                    summon=next(a for a in state['prompt']['actions'] if a.get('kind')=='summon')
                    state=self.engine.respond(room,'one',state['prompt']['id'],[summon['id']])
                    self.assertEqual((state['prompt']['kind'],state['prompt']['title']),(20,self.catalog.effect(500)))
                    cards=[a['id'] for a in state['prompt']['actions'] if a.get('card')]
                    state=self.engine.respond(room,'one',state['prompt']['id'],cards)
                    self.assertEqual(state['prompt']['kind'],18)
                    self.assertEqual(state['prompt']['title'],'请为我方的「青眼白龙」选择位置。')
                    self.assertEqual(self.engine.snapshot(room,state['players'][1]['id'])['prompt']['title'],'等待对手操作')
                    state=self.engine.respond(room,'one',state['prompt']['id'],['0'])
                    # The real core normalizes an undescribed optional trigger
                    # to native 221, which requires the follow-up second line.
                    self.assertEqual(self.engine.duels[room]['prompt'].meta['effect_description'],221)
                    expected='怪兽召唤成功，是否在怪兽区发动「青眼白龙」的诱发类效果？\n稍后将询问其他可以发动的效果。'
                    self.assertEqual((state['prompt']['kind'],state['prompt']['title']),(12,expected))
                    state=self.engine.respond(room,'one',state['prompt']['id'],['0'])
                    self.assertEqual(state['prompt']['kind'],13)
                    activation=next(event for event in state['events'] if event['type']=='chain')
                    committed=next(event for event in state['events'] if event['type']=='chain_chained')
                    self.assertEqual(activation['card']['code'],89631139)
                    self.assertEqual(committed['card']['code'],89631139)
                    self.assertEqual(committed['at'],{'player':0,'location':4,'sequence':0})
                    self.assertFalse(self.engine.core.errors)
                finally:
                    self.catalog._puzzle_sources.pop(key,None)
                    if 'room' in locals(): self.engine.close(room)

    def test_native_chain_target_follows_moves_compaction_and_survives_event_history_gaps(self):
        for sync in (False,True):
            with self.subTest(presentation_sync=sync), tempfile.TemporaryDirectory() as folder:
                script='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_GRAVE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_GRAVE,1,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetProperty(EFFECT_FLAG_CARD_TARGET)
e:SetTarget(function(e,tp,eg,ep,ev,re,r,rp,chk)
 if chk==0 then return Duel.IsExistingTarget(aux.TRUE,tp,0,LOCATION_MZONE,1,nil) end
 Duel.Hint(HINT_SELECTMSG,tp,HINTMSG_TARGET)
 Duel.SelectTarget(tp,aux.TRUE,tp,0,LOCATION_MZONE,1,1,nil)
end)
e:SetOperation(function(e,tp)
 local target=Duel.GetFirstTarget()
 Duel.SendtoGrave(target,REASON_EFFECT)
 Duel.SendtoHand(Duel.GetFieldCard(1,LOCATION_GRAVE,0),1,REASON_EFFECT)
 for i=1,70 do
  Duel.ChangePosition(c,i%2==0 and POS_FACEUP_ATTACK or POS_FACEUP_DEFENSE)
 end
 Duel.SelectYesNo(tp,30)
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
                source=Path(folder)/'target-migration.lua'; source.write_text(script)
                key='test-native-target-migration'; self.catalog._puzzle_sources[key]=source
                try:
                    room=self.engine.create_puzzle({'id':'one','name':'玩家'},key)
                    self.engine.set_presentation_sync(room,sync)
                    state=self.engine.snapshot(room,'one')
                    activate=next(a for a in state['prompt']['actions'] if a.get('kind')=='activate')
                    state=self.engine.respond(room,'one',state['prompt']['id'],[activate['id']])
                    self.assertEqual(state['prompt']['kind'],15)
                    choice=next(a for a in state['prompt']['actions'] if a.get('card',{}).get('sequence')==0)
                    state=self.engine.respond(room,'one',state['prompt']['id'],[choice['id']])
                    expected=[{'player':1,'location':16,'sequence':1}]
                    self.assertEqual(state['prompt']['kind'],13)
                    self.assertEqual(state['target_refs'],expected)
                    self.assertEqual([card['code'] for card in state['players'][1]['zones']['grave']],[46986414,46986414])
                    self.assertEqual([card['sequence'] for card in state['players'][1]['zones']['monster']],[1])
                    if not sync:
                        self.assertFalse(any(event['type']=='targets' for event in state['events']))
                    state=self.engine.respond(room,'one',state['prompt']['id'],['1'])
                    self.assertEqual(state['prompt']['kind'],13)
                    self.assertEqual(state['target_refs'],expected)
                    if sync: self.assertEqual(state['events'],[])
                    self.assertEqual(self.engine.snapshot(room,state['players'][1]['id'])['target_refs'],expected)
                    state=self.engine.respond(room,'one',state['prompt']['id'],['1'])
                    self.assertEqual(state['target_refs'],[])
                    self.assertFalse(self.engine.core.errors)
                finally:
                    self.catalog._puzzle_sources.pop(key,None)
                    if 'room' in locals(): self.engine.close(room)

    def test_public_cards_and_private_confirmation_follow_native_visibility(self):
        # This trusted fixture exercises actual core public-hand and reveal-
        # on-field effects, plus a confirmation addressed to just player 0.
        script='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89943723,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEDOWN_DEFENSE)
local hidden=Debug.AddCard(23995346,1,1,LOCATION_EXTRA,0,POS_FACEDOWN)
local public=Effect.GlobalEffect()
public:SetType(EFFECT_TYPE_FIELD)
public:SetCode(EFFECT_PUBLIC)
public:SetTargetRange(0,LOCATION_HAND)
Duel.RegisterEffect(public,0)
local reveal=Effect.GlobalEffect()
reveal:SetType(EFFECT_TYPE_FIELD)
reveal:SetCode(EFFECT_REVEAL_ONFIELD)
reveal:SetTargetRange(0,LOCATION_MZONE)
Duel.RegisterEffect(reveal,0)
Debug.ReloadFieldEnd()
local confirm=Effect.GlobalEffect()
confirm:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)
confirm:SetCode(EVENT_ADJUST)
confirm:SetCountLimit(1)
confirm:SetOperation(function(e,tp) Duel.ConfirmCards(0,hidden) end)
Duel.RegisterEffect(confirm,0)
aux.BeginPuzzle()
'''
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/'visibility.lua'; source.write_text(script)
            self.catalog._puzzle_sources['test-visibility']=source
            try:
                duel_id=self.engine.create_puzzle({'id':'one','name':'玩家'},'test-visibility')
                state=self.engine.snapshot(duel_id,'one')
                opponent=state['players'][1]
                self.assertEqual(opponent['zones']['hand'][0]['code'],46986414)
                self.assertEqual(opponent['zones']['monster'][0]['code'],89631139)
                self.assertEqual(opponent['zones']['extra'][0]['code'],0)
                self.assertTrue(any('确认卡片 · 青眼究极龙'==s for s in state['log']))
                revealed=next(event for event in state['events'] if event['type']=='confirm')
                self.assertEqual(revealed['cards'][0]['card']['code'],23995346)
                self.assertEqual(revealed['cards'][0]['at'],{'player':1,'location':64,'sequence':0})
                self.assertEqual(opponent['zones']['extra'][0]['code'],0)
                other_view=self.engine.snapshot(duel_id,opponent['id'])
                self.assertFalse(any('确认卡片 · 青眼究极龙'==s for s in other_view['log']))
                private_event=next(event for event in other_view['events'] if event['type']=='confirm')
                self.assertEqual(private_event['cards'],[])
                self.assertEqual(private_event['id'],revealed['id'])
                self.assertTrue(all('_viewers' not in event for snapshot in (state,other_view) for event in snapshot['events']))
            finally: self.catalog._puzzle_sources.pop('test-visibility',None)

    def test_ai_spectator_can_end_and_surrender_preserves_result(self):
        players=self.players()
        for i,p in enumerate(players): p.update(id='ai:'+str(i),ai=True,controller='owner')
        duel_id=self.engine.create(players,'ai-vs-ai')
        initial=self.engine.snapshot(duel_id,'owner')
        self.assertIsNone(initial['end_reason'])
        final=self.engine.surrender(duel_id,'owner')
        self.assertEqual(final['status'],'finished')
        self.assertIsNone(final['winner'])
        self.assertEqual(final['end_reason'],'spectator_stop')
        self.assertEqual(final['players'],initial['players'])
        self.assertTrue(all(c['code']==0 for p in final['players'] for c in p['zones']['hand']))
        self.assertIsNone(self.engine.duels[duel_id]['pointer'])
        self.assertEqual(self.engine.surrender(duel_id,'owner'),final)

    def test_native_player_surrender_has_a_winner_and_public_terminal_reason(self):
        room=self.engine.create(self.players(),settings={'seed':42})
        initial=self.engine.snapshot(room,'one')
        final=self.engine.surrender(room,'one')
        self.assertEqual((final['status'],final['winner'],final['end_reason']),('finished','two','surrender'))
        self.assertEqual(final['players'],initial['players'])
        other=self.engine.snapshot(room,'two')
        self.assertEqual(other['end_reason'],'surrender')
        self.assertTrue(all(c['code']==0 for c in other['players'][0]['zones']['hand']))
        self.assertIsNone(self.engine.duels[room]['pointer'])
        self.assertEqual(self.engine.surrender(room,'two'),other)

    def test_native_draw_has_explicit_no_winner_without_exposing_hidden_cards(self):
        script='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(46986414,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.ReloadFieldEnd()
local conclude=Effect.GlobalEffect()
conclude:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)
conclude:SetCode(EVENT_PHASE+PHASE_END)
conclude:SetCountLimit(1)
conclude:SetOperation(function(e,tp) Duel.Win(2,0) end)
Duel.RegisterEffect(conclude,0)
'''
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/'draw.lua';source.write_text(script)
            self.catalog._puzzle_sources['test-terminal-draw']=source
            try:
                room=self.engine.create_puzzle({'id':'one','name':'玩家'},'test-terminal-draw')
                initial=self.engine.snapshot(room,'one')
                self.assertIsNone(initial['end_reason'])
                end=next(a for a in initial['prompt']['actions'] if a.get('kind')=='end')
                final=self.engine.respond(room,'one',initial['prompt']['id'],[end['id']])
                self.assertEqual((final['status'],final['winner'],final['end_reason']),('finished',None,'native'))
                self.assertIsNone(final['prompt'])
                self.assertIsNone(self.engine.duels[room]['pointer'])
                self.assertEqual(final['players'][0]['zones']['hand'][0]['code'],89631139)
                self.assertEqual(final['players'][1]['zones']['hand'][0]['code'],0)
                other=self.engine.snapshot(room,final['players'][1]['id'])
                self.assertEqual(other['end_reason'],'native')
                self.assertEqual(other['players'][0]['zones']['hand'][0]['code'],0)
                self.assertEqual(self.engine.surrender(room,'one'),final)
                self.assertEqual(self.engine.core.errors,[])
            finally:self.catalog._puzzle_sources.pop('test-terminal-draw',None)


class RuleSelections(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.catalog=Catalog(resource_config())

    def test_all_native_selection_hints_use_desktop_text_and_preserve_card_effects(self):
        # Compare shipping code with independently loaded native data rather
        # than maintaining a second hand-written table with the same offset bug.
        strings = (self.catalog.database.parent / 'strings.conf').read_text(encoding='utf-8-sig')
        native_text = {int(match[1]): match[2].strip() for line in strings.splitlines()
                       if (match := re.match(r'!system\s+(\d+)\s+(.+)', line))}
        with zipfile.ZipFile(self.catalog.client / 'Data/script.zip') as archive:
            constants = archive.read('script/constant.lua').decode('utf-8-sig')
        hints = {int(match[1]) for line in constants.splitlines()
                 if (match := re.match(r'HINTMSG_\w+\s*=\s*(\d+)', line))}
        self.assertGreater(len(hints), 50)
        payload = bytes([0, 0, 1, 1, 1]) + struct.pack('<IBBBB', 89631139, 0, 1, 0, 0)
        for hint in sorted(hints):
            with self.subTest(hint=hint):
                expected = native_text[hint].replace('[%ls]', '卡片')
                prompt = Prompt(15, payload, self.catalog, hint)
                self.assertEqual(prompt.title, expected)
                self.assertEqual(prompt.encode(['0']), bytes([1, 0]))
                # Lean server resource deployments retain every standard hint.
                system_strings = self.catalog._system_strings
                try:
                    self.catalog._system_strings = {}
                    self.assertEqual(self.catalog.effect(hint), expected)
                finally:
                    self.catalog._system_strings = system_strings
        self.assertIn('加入手卡', self.catalog.effect(506))
        self.assertIn('确认', self.catalog.effect(526))
        self.assertIn('同调素材', self.catalog.effect(512))
        self.assertIn('攻击', self.catalog.effect(549))
        self.assertNotIn('%', self.catalog.effect(221))
        code, index, text = next((code, index, text) for code, values in self.catalog._strings.items()
                                 for index, text in enumerate(values) if text and ((code << 4) | index) not in native_text)
        self.assertEqual(self.catalog.effect((code << 4) | index), text)

    def test_ydk_pickup_cover_is_not_part_of_the_side_deck(self):
        deck=Catalog.read_ydk('#main\n89631139\n#extra\n23995346\n!side\n46986414\n#pickup\n89631139\n')
        self.assertEqual(deck,{'main':[89631139],'extra':[23995346],'side':[46986414]})

    def test_iterative_native_selection_finishes_instead_of_unselecting_again(self):
        candidate = struct.pack('<IBBBB', 89631139, 0, 4, 0, 0)
        completed = Prompt(26, bytes([0,1,0,1,2,0,1]) + candidate, self.catalog, 512)
        self.assertTrue(completed.meta['finish'])
        self.assertEqual(completed.encode(completed.default_ids()), -1)
        selecting = Prompt(26, bytes([0,0,1,1,2,1]) + candidate + bytes([0]), self.catalog, 512)
        self.assertFalse(selecting.meta['finish'])
        self.assertEqual(selecting.encode(selecting.default_ids()), bytes([1,0]))

    def test_second_player_placement_encodes_absolute_controller(self):
        # The field mask is relative to the choosing player, but the response
        # contains the absolute controller. This catches a real second-turn bug.
        payload=bytes([1,1])+struct.pack('<I',(~1)&0xffffffff)
        p=Prompt(18,payload,self.catalog)
        self.assertEqual(p.encode(['0']),bytes([1,4,0]))

    def test_sum_alternatives_and_mandatory_materials(self):
        self.assertTrue(sum_valid([(2,4),(3,0)],7,True))
        self.assertFalse(sum_valid([(2,4),(3,0)],6,True))
        def candidate(code,value): return struct.pack('<IBBBI',code,0,4,0,value)
        payload=bytes([0,0])+struct.pack('<I',8)+bytes([1,2,1])+candidate(89631139,2|(4<<16))+bytes([2])+candidate(46986414,4)+candidate(74677422,1)
        p=Prompt(23,payload,self.catalog)
        self.assertEqual(p.default_ids(),['0'])
        self.assertEqual(p.encode(['0']),bytes([2,0,0]))
        with self.assertRaises(ValueError): p.encode(['1'])

    def test_canceled_optional_zone_uses_a_location_response(self):
        p=Prompt(18,bytes([1,0])+struct.pack('<I',0xfffffffe),self.catalog)
        cancel=next(a for a in p.actions if a.get('kind')=='cancel')
        self.assertEqual(p.encode([cancel['id']]),bytes([1,0,0]))
        with self.assertRaises(ValueError): p.encode(['0',cancel['id']])

    def test_announcements_match_native_aliases_masks_and_signed_numbers(self):
        self.assertFalse(announce_matches(self.catalog.card(904186),[1]))
        self.assertFalse(announce_matches(self.catalog.card(295517),[1]))
        self.assertTrue(announce_matches(self.catalog.card(78734254),[1]))
        normal=self.catalog.card(89631139)
        self.assertTrue(announce_matches(normal,[16,0x40000102,16,0x40000001,0x40000007]))
        self.assertTrue(announce_matches(normal,[0x80000000,0x40000006,0x80000000,0x40000001,0x40000007]))
        self.assertTrue(announce_matches(normal,[1,0,0x40000003,0x40000007]))
        p=Prompt(143,bytes([0,2])+struct.pack('<II',0xffffffff,17),self.catalog)
        self.assertEqual(p.actions[0]['label'],'-1')
        self.assertEqual(p.encode(['1']),1)

    def test_threshold_material_default_can_skip_an_oversized_candidate(self):
        def candidate(code,value): return struct.pack('<IBBBI',code,0,4,0,value)
        payload=bytes([1,0])+struct.pack('<I',5)+bytes([0,0,1])+candidate(89631139,3)+bytes([2])+candidate(46986414,10)+candidate(74677422,2)
        p=Prompt(23,payload,self.catalog)
        self.assertEqual(p.default_ids(),['1'])
        self.assertEqual(p.encode(['1']),bytes([2,0,1]))
        payload=bytes([1,0])+struct.pack('<I',5)+bytes([0,0,1])+candidate(89631139,6)+bytes([1])+candidate(46986414,10)
        p=Prompt(23,payload,self.catalog)
        self.assertEqual(p.default_ids(),[])
        self.assertEqual(p.encode([]),bytes([1,0]))

    def test_tribute_uses_core_release_values(self):
        payload=bytes([0,0,2,2,2])+struct.pack('<IBBBB',89631139,0,4,0,1)+struct.pack('<IBBBB',46986414,0,4,1,2)
        p=Prompt(20,payload,self.catalog)
        self.assertEqual(p.default_ids(),['1'])
        self.assertEqual(p.encode(['1']),bytes([1,1]))
        with self.assertRaises(ValueError): p.encode(['0'])


if __name__=='__main__': unittest.main()
