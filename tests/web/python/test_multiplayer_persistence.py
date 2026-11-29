"""Isolated HTTP/native multiplayer persistence and crash-recovery integration.

The optional MySQL run requires YGO_TEST_MYSQL_CONFIG naming a ygo_test_*
database dedicated to tests. Never points at the running game's player store.
"""
from .resources import resource_config, native_config
import copy
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt
from services.game.application import Application
from services.game.validation import ApiError
from services.game.config import DEFAULTS
from services.game.server import WebServer
from services.game.storage import SqliteStorage
from .helpers import Client, clear_mysql_players


class MultiplayerPersistenceContract:
    @classmethod
    def setUpClass(cls):
        cls.catalog=Catalog(resource_config())
        normals=[card['code'] for card in cls.catalog.cards.values()
                 if card['type']==0x11 and card['level']==4 and card['atk']>=1700 and not card['alias']][:14]
        cls.deck={'name':'持久化测试卡组','main':([code for code in normals for _ in range(3)])[:40],
                  'extra':[],'side':[]}

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.config=copy.deepcopy(DEFAULTS)
        self.config.update(data_dir=self.temp.name,client_dir=str(self.catalog.client),
                           card_database=str(self.catalog.database),appearance_dir=str(Path(self.temp.name)/'appearance'),
                           enforce_regulation=False,ai_autoplay=False)
        self.config['database']={'driver':'sqlite','sqlite_path':str(Path(self.temp.name)/'players.sqlite3')}
        self.clients=[]; self.users={}; self.server=None; self.app=None
        self.prepare_database()
        self.start()
        for index in range(4):
            client=Client(self.base)
            status,data,_=client.request('/api/auth/register','POST',{'username':f'player{index}','password':'password123'})
            self.assertEqual(status,200,data)
            self.clients.append(client); self.users[data['user']['id']]=client
        self.user_ids=list(self.users)

    def prepare_database(self): pass

    def storage(self): return SqliteStorage(self.config['database']['sqlite_path'])

    def start(self):
        engine=DuelEngine(native_config(self.config),self.catalog)
        if not engine.available:
            self.temp.cleanup(); self.skipTest(engine.error)
        self.app=Application(self.config,storage=self.storage(),catalog=self.catalog,engine=engine)
        self.server=WebServer(('127.0.0.1',0),self.app)
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()
        self.base=f'http://127.0.0.1:{self.server.server_address[1]}'
        for client in self.clients: client.base=self.base

    def stop(self,crash=False):
        if self.server is None: return
        self.server.shutdown(); self.server.server_close(); self.thread.join(timeout=5)
        if crash:
            # Abrupt loss of the process must leave its last DB checkpoint
            # untouched. No graceful shutdown persistence runs in this case.
            self.app.closing.set(); self.app.engine.close()
        else: self.app.close()
        self.server=None

    def restart(self,crash=False):
        self.stop(crash=crash)
        self.start()

    def tearDown(self):
        self.stop()
        self.temp.cleanup()

    def match(self,left=0,right=1):
        for index in (left,right):
            deck=self.app.storage.put_item('decks',self.user_ids[index],dict(self.deck))
            status,body,_=self.clients[index].request('/api/match','POST',{'deck_id':deck['id']})
            self.assertEqual(status,200,body)
        matches=[self.clients[index].request('/api/match')[1] for index in (left,right)]
        self.assertEqual(matches[0]['duel_id'],matches[1]['duel_id'])
        return matches[0]['duel_id']

    def state(self,room,index=0):
        status,data,_=self.clients[index].request('/api/duels/'+room)
        self.assertEqual(status,200,data)
        return data

    def step(self,room):
        first=self.state(room)
        actor=self.users[first['prompt']['controller']]
        status,state,_=actor.request('/api/duels/'+room)
        self.assertEqual(status,200,state)
        route=state.get('ai_routes',{}).get(state['prompt']['player'])
        prompt=state['prompt']
        if route=='browser':
            status,context,_=actor.request('/api/duels/'+room+'/ai-context')
            self.assertEqual(status,200,context)
            prompt=context['prompt']
        body={'prompt_id':state['prompt']['id'],'revision':state['revision'],
              'action_ids':prompt['default_actions']}
        if route=='browser':body['browser_ai']=True
        status,next_state,_=actor.request('/api/duels/'+room+'/respond','POST',body)
        self.assertEqual(status,200,next_state)
        return body,next_state

    def assert_private(self,state,viewer):
        self.assertNotIn('seed',state.get('settings',{}))
        self.assertNotIn('journal',state)
        self.assertNotIn('initialization',state)
        for player in state['players']:
            if player['id']!=viewer:
                self.assertTrue(all(card['code']==0 for card in player['zones']['hand']))

    def test_two_concurrent_native_matches_resume_with_cookies_and_private_views(self):
        decks=[]
        for uid in self.user_ids: decks.append(self.app.storage.put_item('decks',uid,dict(self.deck)))
        with ThreadPoolExecutor(max_workers=4) as pool:
            joins=list(pool.map(lambda pair:pair[0].request('/api/match','POST',{'deck_id':pair[1]['id']}),
                                zip(self.clients,decks)))
        self.assertTrue(all(status==200 for status,_,_ in joins),joins)
        matches=[client.request('/api/match')[1] for client in self.clients]
        rooms={item['duel_id'] for item in matches}
        self.assertEqual(len(rooms),2)
        for room in rooms:
            for _ in range(4):
                first=self.app.state(room,self.app.duel_meta[room]['users'][0])
                actor=self.users[first['prompt']['controller']]
                state=actor.request('/api/duels/'+room)[1]
                status,result,_=actor.request('/api/duels/'+room+'/respond','POST',{
                    'prompt_id':state['prompt']['id'],'revision':state['revision'],'action_ids':state['prompt']['default_actions']})
                self.assertEqual(status,200,result)
        before={room:self.app.engine.export_duel(room) for room in rooms}
        self.restart()
        self.assertEqual(self.app.recovery_report,{'restored':2,'interrupted':0})
        for index,client in enumerate(self.clients):
            room=matches[index]['duel_id']
            session=client.request('/api/session')[1]
            self.assertEqual(session['user']['id'],self.user_ids[index])
            self.assertEqual(session['active_duel_id'],room)
            self.assertEqual(client.request('/api/match')[1],{'status':'matched','duel_id':room})
            self.assert_private(self.state(room,index),self.user_ids[index])
            other=next(item for item in rooms if item!=room)
            self.assertEqual(client.request('/api/duels/'+other)[0],404)
            self.assertEqual(self.app.engine.export_duel(room),before[room])

    def test_duplicate_response_runs_once_and_other_account_cannot_act(self):
        room=self.match()
        state=self.state(room)
        actor=self.users[state['prompt']['controller']]
        state=self.state(room,self.user_ids.index(state['prompt']['controller']))
        observer=next(client for uid,client in self.users.items() if uid!=state['prompt']['controller'] and uid in self.app.duel_meta[room]['users'])
        body={'prompt_id':state['prompt']['id'],'revision':state['revision'],'action_ids':state['prompt']['default_actions']}
        self.assertEqual(observer.request('/api/duels/'+room+'/respond','POST',body)[0],403)
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses=list(pool.map(lambda _:actor.request('/api/duels/'+room+'/respond','POST',body)[0],range(2)))
        self.assertEqual(sorted(statuses),[200,409])
        self.assertEqual(len(self.app.engine.export_duel(room)['journal']),1)
        self.assertEqual(len(self.app.storage.active_duels()[0]['engine']['journal']),1)

    def test_pending_command_before_native_execution_recovers_once(self):
        room=self.match()
        state=self.state(room); prompt=state['prompt']; uid=prompt['controller']
        state=self.state(room,self.user_ids.index(uid)); prompt=state['prompt']
        pending={'command':'respond','user_id':uid,'prompt_id':prompt['id'],'action_ids':prompt['default_actions']}
        self.app.engine.validate_response(room,uid,prompt['id'],prompt['default_actions'])
        self.app.persist_room(room,pending)
        self.assertEqual(self.app.storage.active_duels()[0]['engine']['journal'],[])
        self.restart(crash=True)
        saved=self.app.storage.active_duels()[0]
        self.assertNotIn('pending',saved)
        self.assertEqual(len(saved['engine']['journal']),1)
        self.assertNotEqual(self.state(room)['prompt']['id'],prompt['id'])
        self.restart()
        self.assertEqual(len(self.app.engine.export_duel(room)['journal']),1)

    def test_checkpoint_failure_after_native_execution_recovers_same_action_once(self):
        room=self.match()
        state=self.state(room); prompt=state['prompt']; uid=prompt['controller']
        state=self.state(room,self.user_ids.index(uid)); prompt=state['prompt']
        save=self.app.storage.save_active_duel
        def fail_final_checkpoint(did,data):
            if not data.get('pending'): raise RuntimeError('isolated database write failure')
            return save(did,data)
        with patch.object(self.app.storage,'save_active_duel',side_effect=fail_final_checkpoint):
            with self.assertRaises(ApiError) as error:
                self.app.respond(room,uid,{'prompt_id':prompt['id'],'revision':state['revision'],'action_ids':prompt['default_actions']})
        self.assertEqual(error.exception.status,503)
        self.assertEqual(len(self.app.engine.export_duel(room)['journal']),1)
        record=self.app.storage.active_duels()[0]
        self.assertTrue(record.get('pending'))
        self.assertEqual(len(record['engine']['journal']),0)
        expected=self.app.engine.export_duel(room)['state_fingerprint']
        self.restart(crash=True)
        self.assertEqual(self.app.engine.export_duel(room)['state_fingerprint'],expected)
        self.assertEqual(len(self.app.engine.export_duel(room)['journal']),1)

    def test_native_rejection_pending_recovery_keeps_retry_prompt(self):
        room=self.match()
        prompt=self.state(room)['prompt']
        encode=Prompt.encode
        def retry_encoding(value,ids):
            return 2147483647 if ids==['native-retry'] else encode(value,ids)
        with patch.object(Prompt,'encode',retry_encoding):
            self.app.persist_room(room,{'command':'respond','user_id':prompt['controller'],
                                       'prompt_id':prompt['id'],'action_ids':['native-retry']})
            self.restart(crash=True)
            checkpoint=self.app.engine.export_duel(room)
            self.assertEqual(checkpoint['journal'][0]['outcome'],'rejected')
            self.assertNotEqual(self.state(room)['prompt']['id'],prompt['id'])
            self.step(room)
            self.restart()
            self.assertEqual(len(self.app.engine.export_duel(room)['journal']),2)

    def test_terminal_settlement_is_atomic_idempotent_and_persists_replays(self):
        room=self.match()
        for _ in range(4): self.step(room)
        status,terminal,_=self.clients[1].request('/api/duels/'+room+'/surrender','POST',{})
        self.assertEqual(status,200,terminal)
        for _ in range(3):
            self.state(room)
            self.clients[1].request('/api/duels/'+room+'/surrender','POST',{})
        self.assertEqual(self.app.storage.active_duels(),[])
        expected=[]
        for index in (0,1):
            player=self.clients[index].request('/api/player')[1]
            expected.append(player['stats'])
            self.assertEqual(player['stats']['duels'],1)
            self.assertEqual(player['stats']['wins' if index==0 else 'losses'],1)
            replay=self.clients[index].request('/api/replays/'+room)[1]
            self.assertGreater(len(replay['frames']),2)
            for frame in replay['frames']: self.assert_private(frame,self.user_ids[index])
        self.assertEqual(self.clients[2].request('/api/replays/'+room)[0],404)
        self.restart()
        for index in (0,1): self.assertEqual(self.clients[index].request('/api/player')[1]['stats'],expected[index])
        self.assertEqual(self.clients[0].request('/api/session')[1]['active_duel_id'],None)

    def test_failed_settlement_keeps_full_checkpoint_replay_until_retry_commits(self):
        room=self.match()
        for _ in range(4): self.step(room)
        with patch.object(self.app.storage,'settle_duel',side_effect=RuntimeError('isolated settlement outage')):
            status,_,_=self.clients[1].request('/api/duels/'+room+'/surrender','POST',{})
            self.assertEqual(status,500)
            self.assertFalse(self.app.duel_meta[room].get('settled'))
            sizes={owner:len(history['frames']) for owner,history in self.app.duel_meta[room]['replay'].items()}
            self.assertTrue(all(count>4 for count in sizes.values()),sizes)
            # A public control change publishes another checkpoint during
            # the same outage. Its replay cannot be replaced with empty RAM.
            self.app.duel_meta[room]['ai_paused']=True
            with self.assertRaises(RuntimeError): self.app.state(room,self.user_ids[0])
            record=self.app.storage.active_duels()[0]
            for owner,count in sizes.items():
                self.assertEqual(len(record['meta']['replay'][owner]['frames']),count)
                self.assertEqual(record['meta']['replay'][owner]['frames'][-1]['status'],'finished')
        storage_type=type(self.app.storage)
        settle=storage_type.settle_duel; retries=[]
        def observe_retry(storage,did,outcomes):
            retries.append(did)
            return settle(storage,did,outcomes)
        with patch.object(storage_type,'settle_duel',observe_retry):
            self.restart(crash=True)
            for _ in range(3): self.clients[0].request('/api/player')
        self.assertEqual(retries,[room])
        self.assertEqual(self.app.storage.active_duels(),[])
        self.assertNotIn(room,self.app.duel_meta)
        for index in (0,1):
            stats=self.clients[index].request('/api/player')[1]['stats']
            self.assertEqual(stats['duels'],1)
            self.assertEqual(stats['wins' if index==0 else 'losses'],1)
            replay=self.clients[index].request('/api/replays/'+room)[1]
            self.assertEqual(len(replay['frames']),sizes[self.user_ids[index]])
            for frame in replay['frames']: self.assert_private(frame,self.user_ids[index])

    def test_committed_terminal_result_survives_rule_change_after_settlement_outage(self):
        room=self.match()
        for _ in range(3): self.step(room)
        with patch.object(self.app.storage,'settle_duel',side_effect=RuntimeError('isolated settlement outage')):
            status,_,_=self.clients[1].request('/api/duels/'+room+'/surrender','POST',{})
            self.assertEqual(status,500)
        record=self.app.storage.active_duels()[0]
        self.assertNotIn('pending',record)
        self.assertEqual(record['terminal']['winner'],self.user_ids[0])
        self.assertEqual(record['terminal']['end_reason'],'surrender')
        sizes={owner:len(history['frames']) for owner,history in record['meta']['replay'].items()}
        record['engine']['resources_fingerprint']='upgraded-core-after-game-already-finished'
        self.app.storage.save_active_duel(room,record)
        with patch.object(DuelEngine,'restore_duel',side_effect=AssertionError('Terminal result must not replay the rule core')):
            self.restart(crash=True)
        self.assertEqual(self.app.storage.active_duels(),[])
        self.assertNotIn(room,self.app.duel_meta)
        self.assertEqual(self.app.recovery_report['interrupted'],0)
        for index in (0,1):
            stats=self.clients[index].request('/api/player')[1]['stats']
            self.assertEqual((stats['duels'],stats['aborted']),(1,0))
            self.assertEqual(stats['wins' if index==0 else 'losses'],1)
            replay=self.clients[index].request('/api/replays/'+room)[1]
            self.assertEqual((replay['winner'],replay['end_reason']),(self.user_ids[0],'surrender'))
            self.assertEqual(len(replay['frames']),sizes[self.user_ids[index]])
            for frame in replay['frames']: self.assert_private(frame,self.user_ids[index])

    def test_changed_rule_fingerprint_aborts_without_awarding_loss(self):
        room=self.match()
        self.step(room)
        record=self.app.storage.active_duels()[0]
        record['engine']['resources_fingerprint']='changed-resource-version'
        self.app.storage.save_active_duel(room,record)
        self.restart(crash=True)
        self.assertEqual(self.app.recovery_report,{'restored':0,'interrupted':1})
        self.assertEqual(self.app.storage.active_duels(),[])
        for index in (0,1):
            player=self.clients[index].request('/api/player')[1]
            self.assertEqual((player['stats']['duels'],player['stats']['wins'],player['stats']['losses'],player['stats']['aborted']),(0,0,0,1))
            replay=self.clients[index].request('/api/replays/'+room)[1]
            self.assertEqual(replay['end_reason'],'server_restart')
            self.assert_private(replay,self.user_ids[index])
        self.restart()
        self.assertEqual(self.clients[0].request('/api/player')[1]['stats']['aborted'],1)

    def test_profile_progress_and_private_inventory_are_account_scoped(self):
        anonymous=Client(self.base)
        self.assertEqual(anonymous.request('/api/player')[0],401)
        self.assertEqual(anonymous.request('/api/progress')[0],401)
        status,updated,_=self.clients[0].request('/api/player','PUT',{'profile':{'display_name':'决斗者一','bio':'私有简介'}})
        self.assertEqual(status,200,updated)
        self.assertEqual(updated['profile']['display_name'],'决斗者一')
        self.assertEqual(updated['profile']['bio'],'私有简介')
        self.assertEqual(self.clients[1].request('/api/player')[1]['profile']['bio'],'')
        for body in ({'stats':{'wins':999}},{'progress':{'puzzles':{'puzzle-sample1':{'completed':True}}}},
                     {'profile':{'user_id':self.user_ids[1]}}):
            self.assertEqual(self.clients[0].request('/api/player','PUT',body)[0],400)
        self.assertEqual(self.clients[0].request('/api/progress','PUT',{})[0],404)
        room=self.app.create_puzzle({'id':self.user_ids[0],'username':'player0'},'puzzle-sample1')
        self.app.state(room,self.user_ids[0])
        self.app.durable_command(room,self.user_ids[0],'surrender')
        progress=self.clients[0].request('/api/progress')[1]
        self.assertEqual(progress['puzzles']['puzzle-sample1']['attempts'],1)
        self.assertFalse(progress['puzzles']['puzzle-sample1']['completed'])
        self.assertEqual(self.clients[1].request('/api/progress')[1],{'academy':{},'puzzles':{}})
        self.restart()
        self.assertEqual(self.clients[0].request('/api/progress')[1],progress)
        self.assertEqual(self.clients[0].request('/api/player')[1]['profile']['bio'],'私有简介')

    def test_native_academy_win_marks_completion_once_and_survives_restart(self):
        source=Path(self.temp.name)/'lesson-win.lua'
        source.write_text('''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89631139,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(46986414,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.ReloadFieldEnd()
local conclude=Effect.GlobalEffect()
conclude:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)
conclude:SetCode(EVENT_PHASE+PHASE_END)
conclude:SetCountLimit(1)
conclude:SetOperation(function(e,tp) Duel.Win(0,0) end)
Duel.RegisterEffect(conclude,0)
''')
        catalog=copy.copy(self.catalog)
        catalog._puzzle_sources={**self.catalog._puzzle_sources,'ryzeal':source}
        self.app.engine.catalog=catalog
        status,data,_=self.clients[0].request('/api/academy/ryzeal/practice','POST',{})
        self.assertEqual(status,201,data)
        room=data['duel_id']; state=data['state']
        end=next(action for action in state['prompt']['actions'] if action.get('kind')=='end')
        status,state,_=self.clients[0].request('/api/duels/'+room+'/respond','POST',{
            'prompt_id':state['prompt']['id'],'revision':state['revision'],'action_ids':[end['id']]})
        self.assertEqual(status,200,state)
        self.assertEqual((state['status'],state['winner'],state['end_reason']),('finished',self.user_ids[0],'native'))
        for _ in range(3): self.state(room)
        progress=self.clients[0].request('/api/progress')[1]
        self.assertEqual(progress['academy']['ryzeal']['attempts'],1)
        self.assertEqual(progress['academy']['ryzeal']['wins'],1)
        self.assertTrue(progress['academy']['ryzeal']['completed'])
        self.assertEqual(progress['puzzles'],{})
        self.assertEqual(self.clients[1].request('/api/progress')[1],{'academy':{},'puzzles':{}})
        self.restart()
        self.assertEqual(self.clients[0].request('/api/progress')[1],progress)
        self.assertEqual(self.clients[0].request('/api/player')[1]['stats']['wins'],1)

    def end_practice_turn(self, room):
        state=self.state(room)
        for _ in range(8):
            if state.get('prompt',{}).get('player')!=self.user_ids[0]:
                return state
            prompt=state['prompt']
            end=next((action for action in prompt['actions'] if action.get('kind')=='end'),None)
            ids=[end['id']] if end else prompt['default_actions']
            status,state,_=self.clients[0].request('/api/duels/'+room+'/respond','POST',{
                'prompt_id':prompt['id'],'revision':state['revision'],'action_ids':ids})
            self.assertEqual(status,200,state)
        self.fail('Native practice did not reach its opponent turn')

    def wait_practice_human_turn(self, room):
        deadline=time.monotonic()+5
        with self.app.duel_lock:
            while True:
                state=self.app.state(room,self.user_ids[0])
                self.assertFalse(state['ai_status']['error'],state['ai_status'])
                if state['turn']>=3 and (state.get('prompt') or {}).get('player')==self.user_ids[0]:
                    return state
                remaining=deadline-time.monotonic()
                if remaining<=0:self.fail('Built-in native opponent did not finish its turn')
                self.app.duel_meta[room]['changed'].wait(min(.25,remaining))

    def test_native_academy_builtin_opponent_advances_and_pause_control_is_available(self):
        self.app.config.update(ai_autoplay=True,ai_tick_seconds=.01)
        self.app.config['ai']['base_url']='https://unused-practice-model.invalid/v1'
        with patch('services.game.rooms.model_decision') as model:
            status,data,_=self.clients[0].request('/api/academy/blue-eyes/practice','POST',{})
            self.assertEqual(status,201,data)
            room=data['duel_id'];first=data['state'];opponent=first['players'][1]['id']
            self.assertEqual(first['ai_routes'],{opponent:'builtin'})
            self.assertFalse(first['players'][0]['ai']);self.assertTrue(first['players'][1]['ai'])
            self.assertEqual([card['code'] for card in first['players'][0]['zones']['hand']],self.catalog.deck('blue-eyes')['starter_hand'])
            status,paused,_=self.clients[0].request('/api/duels/'+room+'/ai-control','POST',{'paused':True})
            self.assertEqual(status,200,paused);self.assertTrue(paused['ai_status']['paused'])
            second=self.end_practice_turn(room)
            self.assertEqual((second['turn'],second['prompt']['player'],second['ai_status']['route']),(2,opponent,'builtin'))
            self.assertTrue(second['ai_status']['paused']);self.assertFalse(second['ai_status']['running'])
            status,resumed,_=self.clients[0].request('/api/duels/'+room+'/ai-control','POST',{'paused':False})
            self.assertEqual(status,200,resumed)
            third=self.wait_practice_human_turn(room)
            self.assertEqual(third['status'],'playing');self.assertGreaterEqual(third['turn'],3)
            self.assertTrue(all(card['code']==0 for card in third['players'][1]['zones']['hand']))
            self.assertFalse(self.app.engine.core.errors);model.assert_not_called()

    def test_legacy_native_practice_empty_ai_routes_restore_and_preserve_pause_intent(self):
        self.config['ai']['base_url']='https://unused-practice-model.invalid/v1'
        self.config['ai_tick_seconds']=.01
        with patch('services.game.rooms.model_decision') as model:
            for saved_pause in (False,True):
                self.app.config['ai_autoplay']=False
                status,data,_=self.clients[0].request('/api/academy/blue-eyes/practice','POST',{})
                self.assertEqual(status,201,data)
                room=data['duel_id'];opponent=data['state']['players'][1]['id']
                second=self.end_practice_turn(room)
                self.assertEqual((second['turn'],second['prompt']['player']),(2,opponent))
                with self.app.duel_lock:
                    meta=self.app.duel_meta[room]
                    meta['ai_routes']={};meta['ai_paused']=saved_pause
                    self.app.persist_room(room)
                    checkpoint=self.app.engine.export_duel(room)
                self.config['ai_autoplay']=True
                self.restart(crash=True)
                self.assertEqual(self.app.engine.export_duel(room),checkpoint)
                meta=self.app.duel_meta[room]
                self.assertEqual(meta['ai_routes'],{opponent:'builtin'})
                self.assertEqual(meta['ai_paused'],saved_pause)
                self.assertEqual(self.clients[1].request('/api/duels/'+room+'/ai-control','POST',{'paused':False})[0],404)
                if saved_pause:
                    still=self.state(room)
                    self.assertEqual((still['turn'],still['prompt']['player']),(2,opponent))
                    self.assertTrue(still['ai_status']['paused']);self.assertFalse(still['ai_status']['running'])
                    self.assertEqual(self.clients[0].request('/api/duels/'+room+'/ai-control','POST',{'paused':False})[0],200)
                self.wait_practice_human_turn(room)
                self.assertEqual(self.clients[0].request('/api/duels/'+room+'/surrender','POST',{})[0],200)
            model.assert_not_called();self.assertFalse(self.app.engine.core.errors)

    def test_builtin_route_preserves_original_puzzle_failure_and_manual_requests_avoid_models(self):
        self.app.config.update(ai_autoplay=True,ai_tick_seconds=.01)
        self.app.config['ai']['base_url']='https://unused-puzzle-model.invalid/v1'
        with patch('services.game.rooms.model_decision') as model:
            status,data,_=self.clients[0].request('/api/duels','POST',{'mode':'puzzle','puzzle_id':'puzzle-sample1'})
            self.assertEqual(status,201,data)
            room=data['duel_id'];state=data['state'];opponent=state['players'][1]['id']
            self.assertEqual(state['ai_routes'],{opponent:'builtin'})
            for _ in range(8):
                if state['status']!='playing':break
                prompt=state['prompt']
                end=next((action for action in prompt['actions'] if action.get('kind')=='end'),None)
                ids=[end['id']] if end else prompt['default_actions']
                status,state,_=self.clients[0].request('/api/duels/'+room+'/respond','POST',{
                    'prompt_id':prompt['id'],'revision':state['revision'],'action_ids':ids})
                self.assertEqual(status,200,state)
            self.assertEqual((state['status'],state['winner'],state['end_reason']),('finished',opponent,'native'))
            self.assertEqual(state['players'][0]['lp'],0)
            self.app.config['ai_autoplay']=False
            status,data,_=self.clients[0].request('/api/academy/blue-eyes/practice','POST',{})
            self.assertEqual(status,201,data);room=data['duel_id']
            second=self.end_practice_turn(room)
            status,state,_=self.clients[0].request('/api/duels/'+room+'/ai','POST',{
                'prompt_id':second['prompt']['id'],'revision':second['revision']})
            self.assertEqual(status,200,state)
            self.assertGreater(state['revision'],second['revision'])
            model.assert_not_called();self.assertFalse(self.app.engine.core.errors)

    def test_public_negation_feedback_survives_crash_without_changing_native_checkpoint(self):
        source = Path(self.temp.name) / 'negation-feedback.lua'
        source.write_text('''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local alternative=Debug.AddCard(38517737,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
alternative:CompleteProcedure()
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,1,1,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(97268402,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(14558127,1,1,LOCATION_HAND,1,POS_FACEDOWN)
Debug.ReloadFieldEnd()
''')
        self.catalog = copy.copy(self.catalog)
        self.catalog._puzzle_sources = {**self.catalog._puzzle_sources, 'puzzle-sample1': source}
        self.app.catalog = self.catalog
        self.app.engine.catalog = self.catalog
        status, data, _ = self.clients[0].request('/api/duels', 'POST', {'mode': 'puzzle', 'puzzle_id': 'puzzle-sample1'})
        self.assertEqual(status, 201, data)
        room, state = data['duel_id'], data['state']
        for code in (38517737, 97268402):
            prompt = state['prompt']
            if prompt['player'] != self.user_ids[0]:
                self.assertEqual(prompt['actions'], [])
                status, context, _ = self.clients[0].request('/api/duels/' + room + '/ai-context')
                self.assertEqual(status, 200, context)
                self.assertEqual(context['prompt']['id'], prompt['id'])
                prompt = context['prompt']
            action = next(action for action in prompt['actions']
                          if action.get('kind') == 'activate' and action['card']['code'] == code)
            status, state, _ = self.clients[0].request('/api/duels/' + room + '/respond', 'POST', {
                'prompt_id': state['prompt']['id'], 'revision': state['revision'], 'action_ids': [action['id']]})
            self.assertEqual(status, 200, state)
        feedback = '连锁 1 · 「青眼亚白龙」已被无效'
        self.assertEqual(state['log'].count(feedback), 1)
        self.assertNotIn('灰流丽', '\n'.join(state['log']))
        self.assertEqual([card['code'] for card in state['players'][1]['zones']['hand']], [0])
        checkpoint = self.app.engine.export_duel(room)
        self.assertNotIn(feedback, self.app.engine.snapshot(room, self.user_ids[0])['log'])
        before = state['log']
        self.restart(crash=True)
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(self.app.engine.export_duel(room), checkpoint)
        for _ in range(3):
            self.assertEqual(self.state(room)['log'], before)
        state = self.state(room)
        end = next(action for action in state['prompt']['actions'] if action.get('kind') == 'end')
        status, state, _ = self.clients[0].request('/api/duels/' + room + '/respond', 'POST', {
            'prompt_id': state['prompt']['id'], 'revision': state['revision'], 'action_ids': [end['id']]})
        self.assertEqual(status, 200, state)
        self.assertLess(state['log'].index(feedback), next(index for index, line in enumerate(state['log']) if line.startswith('第 2 回合')))
        self.app.durable_command(room, self.user_ids[0], 'surrender')
        replay = self.app.storage.replay(self.user_ids[0], room)
        self.assertEqual(replay['log'].count(feedback), 1)
        self.assertTrue(any(feedback in frame['log'] for frame in replay['frames']))


class SqliteMultiplayerPersistenceTests(MultiplayerPersistenceContract,unittest.TestCase): pass


@unittest.skipUnless(os.environ.get('YGO_TEST_MYSQL_CONFIG'),'No isolated MySQL configuration supplied')
class MySqlMultiplayerPersistenceTests(MultiplayerPersistenceContract,unittest.TestCase):
    def prepare_database(self):
        self.mysql_config=json.loads(os.environ['YGO_TEST_MYSQL_CONFIG'])
        if not self.mysql_config['name'].startswith('ygo_test_'):
            raise RuntimeError('MySQL multiplayer tests require a dedicated database named ygo_test_*')
        self.config['database']={**self.mysql_config,'driver':'mysql'}
        clear_mysql_players(self.storage())

    def storage(self):
        from services.game.mysql_storage import MySqlStorage
        return MySqlStorage(self.mysql_config)


if __name__=='__main__': unittest.main()
