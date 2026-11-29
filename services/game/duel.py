"""Authoritative multiplayer duels backed by the desktop's real OCG core.

HTTP threads never enter the core concurrently. Responses are validated against
its current prompt, and snapshots reveal hidden cards only to their owner.
"""
from __future__ import annotations
import copy
import base64
import ctypes
import hashlib
import json
from pathlib import Path
import secrets
import random
import struct
import threading
import time
import uuid
import zipfile

from .catalog import Catalog, RULE_CODES, native_setcodes
from .protocol import Prompt, Reader, frames
from .presentation import (public_presentation, update_attached_effects, attached_effects_snapshot,
                           presentation_snapshot, chains_snapshot, update_grave_inspection,
                           update_board_flags, update_chain_card_states, advance_chain_resolving)
from .native_prompt_text import event_hint
from .target_refs import update_target_refs, target_refs_snapshot, target_zone_counts
from .card_hints import update_card_hints, annotate_card_hints, card_hints_snapshot, card_hint_instances
from .engine_fingerprint import interpreter_fingerprint
from .ai_state import build_context
from .ai_memory import observe as observe_ai, record_decision, snapshot_memory
from shared.rules.abi import CardData

_LOCK=threading.RLock()
_RUNTIMES={}
_ACTIVE_RUNTIMES={}
PROMPTS={10,11,12,13,14,15,16,18,19,20,21,22,23,24,25,26,132,140,141,142,143,144}
PHASES={1:'抽卡阶段',2:'准备阶段',4:'主要阶段 1',8:'战斗阶段',16:'战斗阶段',32:'伤害步骤',64:'伤害计算',128:'战斗阶段',256:'主要阶段 2',512:'结束阶段'}
ZONES={'deck':1,'hand':2,'monster':4,'spell':8,'grave':16,'banished':32,'extra':64}
DEFAULT_DUEL_SETTINGS={'lp':8000,'starting_hand':5,'draw_count':1,'no_shuffle':False,'master_rule':5,'turn_order':'random'}


def native_sum_auto_response(prompt):
    """DuelMessage selects mandatory-only or the full sum before showing UI.

    The native shortcut compares each aggregate value column, rather than
    searching for a unique combination. Keep response validation authoritative
    when those aggregates exceed the core's count or packet limits.
    """
    if prompt.kind!=23: return None
    mandatory=[card['values'] for card in prompt.meta['mandatory']]
    actions=[action for action in prompt.actions if action.get('card')]
    for ids,values in (([],mandatory),([action['id'] for action in actions],
                                    mandatory+[action['values'] for action in actions])):
        totals=(ctypes.c_int32(sum(pair[0] for pair in values)).value,
                ctypes.c_int32(sum(pair[1] or pair[0] for pair in values)).value)
        if prompt.meta['target'] not in totals: continue
        try: return prompt.encode(ids)
        except ValueError: continue
    return None


def normalize_duel_settings(values=None, practice=False):
    if values is not None and not isinstance(values,dict): raise ValueError('对战设置必须为对象')
    values=values or {}
    if set(values)-set(DEFAULT_DUEL_SETTINGS)-{'seed'}: raise ValueError('对战设置包含不支持的字段')
    settings={**DEFAULT_DUEL_SETTINGS,**values}
    for key,minimum,maximum in [('lp',1,2147483647),('starting_hand',0,40),('draw_count',0,40),('master_rule',1,5),('seed',0,4294967295)]:
        if key in settings and (type(settings[key]) is not int or not minimum<=settings[key]<=maximum):
            raise ValueError(f'{key} 需要 {minimum}–{maximum} 之间的整数')
    if type(settings['no_shuffle']) is not bool: raise ValueError('no_shuffle 需为布尔值')
    if not isinstance(settings['turn_order'],str) or settings['turn_order'] not in ('random','host','guest'):
        raise ValueError('先后手需要选择随机、房主先手或客人先手')
    if practice: settings['starting_hand']=5
    return settings



class NativeRuntime:
    def __init__(self,config,catalog):
        self.errors=[]; self.buffers={}; self.catalog=catalog
        self.library=Path(config.get('native_library') or catalog.client/'MDPro3.app/Contents/PlugIns/libygoserver.dylib').resolve()
        if not self.library.is_file(): raise ValueError(f'找不到 OCG 规则核心：{self.library}。请配置同桌面版 ABI 的 native_library。')
        self.lib=ctypes.CDLL(str(self.library)); pointer=ctypes.c_void_p
        def fn(name,result,args):
            f=getattr(self.lib,name); f.restype=result; f.argtypes=args; return f
        self.create=fn('create_duel',pointer,[ctypes.c_uint32])
        self.end=fn('end_duel',None,[pointer])
        self.start=fn('start_duel',None,[pointer,ctypes.c_uint32])
        self.player=fn('set_player_info',None,[pointer]+[ctypes.c_int32]*4)
        self.new_card=fn('new_card',None,[pointer,ctypes.c_uint32]+[ctypes.c_uint8]*5)
        self.process=fn('process',ctypes.c_int32,[pointer])
        self.get_message=fn('get_message',ctypes.c_int32,[pointer,pointer])
        self.response=fn('set_responsei',None,[pointer,ctypes.c_int32])
        self.response_bytes=fn('set_responseb',None,[pointer,pointer])
        self.query_field=fn('query_field_card',ctypes.c_int32,[pointer,ctypes.c_uint8,ctypes.c_uint8,ctypes.c_int32,pointer,ctypes.c_int32])
        self.count=fn('query_field_count',ctypes.c_int32,[pointer,ctypes.c_uint8,ctypes.c_uint8])
        self.archive=zipfile.ZipFile(Path(config.get('script_archive') or catalog.client/'Data/script.zip'))
        self.names=set(self.archive.namelist())
        # Snapshot the publisher's records when its DataManager is available.
        # The core's reader callbacks are global to a shared library; keeping
        # per-runtime records prevents another catalog from changing a duel.
        self.card_records={}
        if hasattr(self.lib,'_ZN3ygo11dataManagerE'):
            manager=ctypes.addressof(ctypes.c_ubyte.in_dll(self.lib,'_ZN3ygo11dataManagerE'))
            database=pointer()
            if fn('sqlite3_open_v2',ctypes.c_int,[ctypes.c_char_p,ctypes.POINTER(pointer),ctypes.c_int,ctypes.c_char_p])(str(catalog.database).encode(),ctypes.byref(database),1,None)!=0: raise ValueError('规则核心无法打开卡库')
            try:
                if not fn('_ZN3ygo11DataManager6ReadDBEP7sqlite3',ctypes.c_bool,[pointer,pointer])(manager,database): raise ValueError('规则核心无法读取卡库')
            finally: fn('sqlite3_close',ctypes.c_int,[pointer])(database)
            get_data=fn('_ZNK3ygo11DataManager7GetDataEjP9card_data',ctypes.c_bool,[pointer,ctypes.c_uint32,ctypes.POINTER(CardData)])
            for code in catalog.cards:
                data=CardData()
                if get_data(manager,code,ctypes.byref(data)): self.card_records[code]=bytes(data)
        else:
            for code,card in catalog.cards.items():
                data=CardData(); data.code=code; data.alias=card['alias'] if code not in RULE_CODES or code==6218705 else 0
                for i,setcode in enumerate(native_setcodes(card)): data.setcodes[i]=setcode
                data.type=card['type']; data.level=card['level']; data.attribute=card['attribute']; data.race=card['race']
                data.atk=card['atk']; data.defense=0 if card['type']&0x4000000 else card['def']
                data.link_marker=card['def'] if card['type']&0x4000000 else 0; data.lscale=card['lscale']; data.rscale=card['rscale']
                data.rule_code=RULE_CODES.get(code,0); self.card_records[code]=bytes(data)
        card_type=ctypes.CFUNCTYPE(ctypes.c_uint32,ctypes.c_uint32,ctypes.POINTER(CardData))
        def read_card(code,dest):
            record=self.card_records.get(code)
            if record: ctypes.memmove(dest,record,len(record))
            else: ctypes.memset(dest,0,ctypes.sizeof(CardData))
            return 0
        self.card_callback=card_type(read_card)
        self.set_card_reader=fn('set_card_reader',None,[pointer])
        script_type=ctypes.CFUNCTYPE(pointer,ctypes.c_char_p,ctypes.POINTER(ctypes.c_int))
        def read_script(name,length):
            # Resolve only archive members. A script can never escape into the
            # server filesystem, and callback errors must not unwind through C.
            try:
                path=name.decode('utf-8').removeprefix('./')
                if path.startswith('/') or '..' in path.split('/') or (path not in self.names and path not in self.buffers):
                    length[0]=0; return None
                if path not in self.buffers:
                    data=self.archive.read(path); self.buffers[path]=(ctypes.create_string_buffer(data),len(data))
                buffer,size=self.buffers[path]; length[0]=size; return ctypes.addressof(buffer)
            except (UnicodeDecodeError,AttributeError,OSError,KeyError,zipfile.BadZipFile):
                length[0]=0; self.errors.append('无法读取规则脚本'); return None
        self.script_callback=script_type(read_script)
        self.set_script_reader=fn('set_script_reader',None,[pointer])
        log=fn('get_log_message',None,[pointer,pointer]); message_type=ctypes.CFUNCTYPE(ctypes.c_uint32,pointer,ctypes.c_uint32)
        def error(duel,kind):
            buffer=ctypes.create_string_buffer(4096); log(duel,buffer)
            self.errors.append(buffer.value.decode(errors='replace')); self.errors=self.errors[-100:]; return 0
        self.error_callback=message_type(error)
        self.set_message_handler=fn('set_message_handler',None,[pointer])
        # Install only after every callback has a retained Python reference.
        self.activate()
        # Bind recovery to the exact rules loaded into this runtime. Reusing
        # a database checkpoint with changed card scripts must fail closed.
        digest=hashlib.sha256()
        for label,path in [('core',self.library),('cards',catalog.database),('scripts',Path(self.archive.filename))]:
            digest.update(label.encode())
            with Path(path).open('rb') as source:
                for chunk in iter(lambda:source.read(1024*1024),b''): digest.update(chunk)
        self.resources_fingerprint=digest.hexdigest()

    def activate(self):
        key=str(self.library)
        if _ACTIVE_RUNTIMES.get(key) is self: return
        self.set_card_reader(ctypes.cast(self.card_callback,ctypes.c_void_p))
        self.set_script_reader(ctypes.cast(self.script_callback,ctypes.c_void_p))
        self.set_message_handler(ctypes.cast(self.error_callback,ctypes.c_void_p))
        _ACTIVE_RUNTIMES[key]=self

    def preload_file(self,duel,path):
        self.activate()
        preload=getattr(self.lib,'preload_script',None)
        if preload is None: raise ValueError('规则核心未提供原生残局预加载接口')
        preload.restype=ctypes.c_int32; preload.argtypes=[ctypes.c_void_p,ctypes.c_char_p]
        data=path.read_bytes(); name='web-puzzle/'+uuid.uuid4().hex+'.lua'
        self.buffers[name]=(ctypes.create_string_buffer(data),len(data))
        try:
            if preload(duel,name.encode())!=1: raise ValueError('原生规则核心无法加载该残局脚本')
        finally: self.buffers.pop(name,None)

    def step(self,duel):
        self.activate()
        state=self.process(duel); buffer=ctypes.create_string_buffer(65536); size=self.get_message(duel,buffer)
        if not 0<=size<=len(buffer): raise ValueError('OCG 消息超过缓冲区')
        return state,buffer.raw[:size]

    def zones(self,duel,player):
        self.activate()
        result={}
        # The desktop inspector reads the current GameCard, including effects
        # that change its attribute, race, scales or Link arrows.
        flags=1|2|8|16|32|64|128|256|512|1024|2048|0x10000|0x20000|0x80000|0x200000|0x400000|0x800000
        for name,location in ZONES.items():
            buffer=ctypes.create_string_buffer(65536); size=self.query_field(duel,player,location,flags,buffer,0)
            if not 0<=size<=len(buffer): raise ValueError('OCG 场地数据超过缓冲区')
            raw=buffer.raw[:size]; offset=0; cards=[]; seq=0
            while offset<size:
                if size-offset<4: raise ValueError('OCG 场地数据损坏')
                length=struct.unpack_from('<I',raw,offset)[0]
                if length<4 or 4<length<8 or offset+length>size: raise ValueError('OCG 场地数据损坏')
                if length>4:
                    mask=struct.unpack_from('<I',raw,offset+4)[0]
                    if mask&~0xffffff or not mask&1: raise ValueError('OCG 场地查询字段不正确')
                    # Each query row owns its payload. A truncated value/array
                    # must never consume bytes from the next card's record.
                    reader=Reader(raw[offset+8:offset+length]); card={'sequence':seq,'location':location,'player':player}
                    for bit,key in [(1,'code'),(2,'position_data'),(4,'alias'),(8,'type'),(16,'level'),(32,'rank'),(64,'attribute'),(128,'race'),(256,'atk'),(512,'def'),(1024,'base_atk'),(2048,'base_def'),(4096,'reason'),(8192,'reason_card'),(16384,'equip_card')]:
                        if mask&bit:
                            value=reader.u32()
                            card[key]=value-0x100000000 if key in ('atk','def','base_atk','base_def') and value>=0x80000000 else value
                    if mask&0x8000:
                        reader.take(reader.u32()*4)
                    if mask&0x10000:
                        count=reader.u32(); values=reader.take(count*4)
                        card['materials']=list(struct.unpack('<'+'I'*count,values))
                    if mask&0x20000:
                        count=reader.u32(); values=reader.take(count*4)
                        if count: card['counters']=list(struct.unpack('<'+'I'*count,values))
                    for bit,key in [(0x40000,'owner'),(0x80000,'status'),(0x200000,'lscale'),(0x400000,'rscale')]:
                        if mask&bit: card[key]=reader.u32()
                    if mask&0x800000:
                        card['link'],card['link_marker']=reader.u32(),reader.u32()
                    # 0x100000 (IsPublic) has no payload in the legacy ABI.
                    if reader.pos!=len(reader.data): raise ValueError('OCG 场地查询字段长度不正确')
                    position_data=card.pop('position_data',0); card['position']=(position_data>>24)&255
                    card['sequence']=(position_data>>16)&255 if position_data else seq
                    cards.append(card)
                seq+=1; offset+=length
            result[name]=cards
        return result

    def query_packets(self,duel):
        """Private native UPDATE_DATA rows for a WindBot client transport."""
        self.activate()
        result=[]
        for player in (0,1):
            for location in ZONES.values():
                buffer=ctypes.create_string_buffer(65536)
                size=self.query_field(duel,player,location,0xffffff,buffer,0)
                if not 0<=size<=len(buffer): raise ValueError('OCG 场地数据超过缓冲区')
                result.append((6,bytes([player,location])+buffer.raw[:size]))
        return result


class DuelEngine:
    def __init__(self,config=None,catalog=None):
        self.config=config or {}; self.catalog=catalog or Catalog(self.config); self.duels={}; self.available=False; self.error=None
        try:
            key=(str(Path(self.config.get('native_library') or self.catalog.client/'MDPro3.app/Contents/PlugIns/libygoserver.dylib').resolve()),str(self.catalog.database),str(Path(self.config.get('script_archive') or self.catalog.client/'Data/script.zip').resolve()))
            with _LOCK:
                if key not in _RUNTIMES: _RUNTIMES[key]=NativeRuntime(self.config,self.catalog)
                self.core=_RUNTIMES[key]
            options=int(self.config.get('duel_options',0))
            self.resources_fingerprint=interpreter_fingerprint(self.core.resources_fingerprint,options)
            self.available=True
        except (OSError,ValueError,AttributeError,FileNotFoundError) as exc: self.error=str(exc)

    def create(self,players,mode='match',settings=None,*,_seed=None,_duel_id=None):
        if not self.available: raise ValueError('规则核心不可用：'+self.error)
        if len(players)!=2 or players[0]['id']==players[1]['id']: raise ValueError('对战需要两位不同玩家')
        settings=normalize_duel_settings(settings,practice=mode=='practice')
        seed=settings.pop('seed',_seed if _seed is not None else secrets.randbits(32))
        if type(seed) is not int or not 0<=seed<=4294967295: raise ValueError('规则种子格式不正确')
        with _LOCK:
            self._expire()
            restoring=getattr(self,'_restoring',False)
            primary_player=players[0]['id']
            if restoring:
                # Saved players already occupy their resolved native seats.
                # Legacy checkpoints also keep their original public settings
                # so their state fingerprint remains valid after this upgrade.
                initialization=self._restore_initialization
                primary_player=initialization.get('primary_player')
                if 'turn_order' not in initialization['settings']: settings.pop('turn_order',None)
            elif mode in ('cpu','ai','ai-vs-ai','match','custom'):
                if mode!='custom' and settings['turn_order']!='random':
                    raise ValueError('此对战模式的先后手为随机，只有好友房可以配置')
                first=({'host':0,'guest':1}.get(settings['turn_order'])
                       if settings['turn_order']!='random' else secrets.randbelow(2))
                # The native core starts seat zero. Keep every native prompt,
                # card owner and CPU packet tied to the same resolved order.
                if first==1: players=list(reversed(players))
            if not restoring and len([d for d in self.duels.values() if d['status']=='playing'])>=int(self.config.get('max_duels',100)): raise ValueError('服务器对战房间已满')
            if primary_player is not None and primary_player not in {p['id'] for p in players}:
                raise ValueError('对战存档的主视角玩家不正确')
            # Capacity and current banlist policy govern admission to new
            # rooms; a previously admitted durable room must keep its rules.
            decks=[self.catalog.validate_deck(p['deck'],regulation=not restoring and self.config.get('enforce_regulation',True)) for p in players]
            d=self._allocate(players,mode,settings,seed=seed,duel_id=_duel_id); pointer=d['pointer']; duel_id=d['id']
            d['initialization']={'kind':'duel','players':copy.deepcopy(players),'mode':mode,'settings':copy.deepcopy(settings),'seed':seed}
            if primary_player is not None:
                d['primary_player']=primary_player
                d['initialization']['primary_player']=primary_player
            shuffle=random.Random(seed)
            try:
                for player,deck in enumerate(decks):
                    self.core.player(pointer,player,settings['lp'],settings['starting_hand'],settings['draw_count'])
                    main=list(deck['main']); starter=players[player].get('starter_hand')
                    if starter is not None:
                        if mode!='practice' or player!=0 or not isinstance(starter,list) or len(starter)!=5:
                            raise ValueError('固定起手仅用于学院练习，且必须为 5 张')
                        for code in starter:
                            if type(code) is not int or code not in main: raise ValueError('固定起手不属于这副主卡组')
                            main.remove(code)
                    if not settings['no_shuffle']: shuffle.shuffle(main)
                    else: main.reverse()  # native insertion puts the last card on top
                    if starter: main.extend(reversed(starter))
                    for code in main: self.core.new_card(pointer,code,player,player,1,0,8)
                    # CoreWrapper.AddDeck inserts Extra in its declared order;
                    # unlike Main, the native Extra list appends each card.
                    for code in deck['extra']: self.core.new_card(pointer,code,player,player,64,0,8)
                options=(int(self.config.get('duel_options',0))&0xffff&~0x10)|(settings['master_rule']<<16)
                if settings['no_shuffle']: options|=0x10
                if 'cpu_packets' in d:
                    side=next(i for i,p in enumerate(players) if p.get('cpu'))
                    d['cpu_initial']=bytes([4])+struct.pack('<BBIIHHHH',side,settings['master_rule'],
                        settings['lp'],settings['lp'],len(decks[0]['main']),len(decks[0]['extra']),len(decks[1]['main']),len(decks[1]['extra']))
                self.core.start(pointer,options)
                self._advance(d)
            except Exception:
                self._end_pointer(d); self.duels.pop(duel_id,None); raise
            return duel_id

    def _allocate(self,players,mode,settings=None,*,seed=None,duel_id=None):
        duel_id=duel_id or uuid.uuid4().hex
        if not isinstance(duel_id,str) or not duel_id or len(duel_id)>80 or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-' for c in duel_id):
            raise ValueError('对战编号格式不正确')
        if duel_id in self.duels: raise ValueError('对战编号已存在')
        self.core.activate(); pointer=self.core.create(seed if seed is not None else secrets.randbits(32))
        if not pointer: raise ValueError('创建规则对战失败')
        d={'id':duel_id,'pointer':pointer,'mode':mode,'players':[{k:copy.deepcopy(v) for k,v in p.items() if k!='deck'} for p in players],
            'revision':0,'status':'playing','winner':None,'end_reason':None,'lp':[settings['lp'] if settings else 8000]*2,
            'initial_lp':[settings['lp'] if settings else 8000]*2,'initial_lp_confirmed':bool(settings),'turn_player':0,'turn':0,'phase':'准备对战','phase_code':0,
            'log':[],'event_log':[],'events':[],'step_events':[],'presentation_sync':False,'event_seq':0,'chains':[],'target_refs':[],'attached_effects':{},'grave_inspection':[False,False],'summon_counts':[0,0],'special_summon_counts':[0,0],
            'board_flags':{},'card_hint_records':[],'prompt':None,'prompt_seq':0,'hint':0,'ai_select_hint_player':-1,'event_hint':None,'select_message':None,
            'select_unselect_hint':0,'select_field_first':False,'last_active':time.monotonic(),'zones':[{},{}],'journal':[]}
        self.duels[duel_id]=d
        if any(p.get('cpu') for p in players): d['cpu_packets']=[]
        if settings: d['settings']=copy.deepcopy(settings)
        return d

    def create_puzzle(self,user,puzzle_id,*,_seed=None,_duel_id=None,_opponent_id=None):
        if not self.available: raise ValueError('规则核心不可用：'+self.error)
        source=self.catalog.puzzle_source(puzzle_id)
        seed=_seed if _seed is not None else secrets.randbits(32)
        if type(seed) is not int or not 0<=seed<=4294967295: raise ValueError('规则种子格式不正确')
        with _LOCK:
            self._expire()
            if not getattr(self,'_restoring',False) and len([d for d in self.duels.values() if d['status']=='playing'])>=int(self.config.get('max_duels',100)): raise ValueError('服务器对战房间已满')
            opponent_id=_opponent_id or 'puzzle-ai:'+uuid.uuid4().hex
            d=self._allocate([{'id':user['id'],'name':user['name']},
                {'id':opponent_id,'name':'残局对手','ai':True,'controller':user['id']}],'puzzle',seed=seed,duel_id=_duel_id)
            try:
                d['initialization']={'kind':'puzzle','user':copy.deepcopy(user),'puzzle_id':puzzle_id,'seed':seed,'opponent_id':opponent_id}
                d['initialization']['source_fingerprint']=hashlib.sha256(source.read_bytes()).hexdigest()
                d['puzzle_id']=puzzle_id
                self.core.preload_file(d['pointer'],source)
                # The original Debug script owns the field, hands, LP, rule
                # options and puzzle win condition. No Web rules are substituted.
                self.core.start(d['pointer'],0)
                self._advance(d)
            except Exception:
                self._end_pointer(d); self.duels.pop(d['id'],None); raise
            return d['id']

    def _get(self,duel_id,user_id):
        if duel_id not in self.duels: raise ValueError('对战不存在或已结束')
        d=self.duels[duel_id]
        if not any(p['id']==user_id or (p.get('ai') and p.get('controller')==user_id) for p in d['players']): raise ValueError('无权访问此对战')
        return d

    def create_practice(self, user, deck_id,*,_seed=None,_duel_id=None,_opponent_id=None):
        deck = self.catalog.deck(deck_id)
        if not deck.get('practice_available'):
            raise ValueError('此教学没有原生固定起手练习资源')
        with _LOCK:
            duel_id = self.create_puzzle(user, deck_id,_seed=_seed,_duel_id=_duel_id,_opponent_id=_opponent_id)
            self.duels[duel_id]['mode'] = 'practice'
            self.duels[duel_id]['initialization']['kind']='practice'
            return duel_id

    def _log(self,d,text,viewers=None):
        if viewers is None: d['log'].append(text)
        d['event_log'].append({'text':text,'viewers':viewers})
        d['event_log']=d['event_log'][-150:]

    def _scene_event(self,d,event_type,**fields):
        # Only public positions and counts normally cross this boundary.
        # Explicit native confirmations carry a recipient permission which is
        # removed and applied before events leave the server.
        # Native draws contain private card codes; only explicit public flags
        # enter ordinary fields, and owner-only codes use guarded metadata.
        d['event_seq']+=1
        event={'id':d['event_seq'],'type':event_type,**fields}
        d['events'].append(event)
        d.setdefault('step_events',[]).append(event)
        d['events']=d['events'][-64:]

    def _advance(self,d):
        d['step_events']=[]
        d['prompt']=None
        target_refs=d.setdefault('target_refs',[])
        target_counts=target_zone_counts(d['zones'])
        pending_battle=None
        pending_chain=None
        presentation_zones=d['zones']
        hint_instances=card_hint_instances(d['zones'],self.catalog)
        update_chain_card_states(d['chains'],presentation_zones)
        for _ in range(10000):
            state,data=self.core.step(d['pointer'])
            native_frames=list(frames(data))
            for frame_index,(kind,payload) in enumerate(native_frames):
                if 'cpu_packets' in d:
                    # Native clients refresh their card objects before legal
                    # selection handlers run. Store private wire history so a
                    # headless WindBot and a restored room see the same order.
                    if kind in PROMPTS: self._cpu_queries(d)
                    if kind!=4: self._cpu_packet(d,kind,payload)
                # The mac AI observes wire events before normal handlers mutate
                # the field. Its private history is independent of UI playback.
                if d['mode']!='cpu': observe_ai(d,kind,payload,self.catalog)
                # Native step() commonly returns MSG_BATTLE alone. Preserve
                # the immediate *wire* successor across step boundaries;
                # intervening hints/chains must not accelerate LP playback.
                if pending_battle is not None:
                    pending_battle['damage_next']=kind==91
                    pending_battle=None
                pending_chain=advance_chain_resolving(kind,payload,d['chains'],pending_chain)
                update_attached_effects(kind,payload,d['attached_effects'])
                update_grave_inspection(kind,payload,d.setdefault('grave_inspection',[False,False]))
                update_board_flags(kind,payload,d.setdefault('board_flags',{}))
                presentation_counts=dict(target_counts)
                update_card_hints(kind,payload,d.setdefault('card_hint_records',[]),self.catalog,
                                  zones=presentation_zones,zone_counts=presentation_counts,instances=hint_instances)
                update_target_refs(kind,payload,target_refs,target_counts)
                if kind in (30,38) and (payload[0],1) not in target_counts:
                    target_counts[payload[0],1]=self.core.count(d['pointer'],payload[0],1)
                    presentation_counts[payload[0],1]=target_counts[payload[0],1]
                if kind==110:
                    # Attack declarations can follow moves within this same
                    # native pump. Query the current attacker, not the previous
                    # prompt's field, for the desktop's quoted event caption.
                    d['zones'][payload[0]]=self.core.zones(d['pointer'],payload[0])
                context=event_hint(kind,payload,self.catalog,d['zones'])
                if context is not None: d['event_hint']=context
                next_kind=native_frames[frame_index+1][0] if frame_index+1<len(native_frames) else None
                # A query after step() sees that step's final state. It is an
                # exact MSG33 visibility boundary only when no later native
                # message in the same step could have changed the hand.
                shuffle_hand=(self.core.zones(d['pointer'],payload[0]).get('hand',())
                              if kind==33 and next_kind is None else None)
                for event in public_presentation(kind,payload,d['chains'],d['lp'],self.catalog,next_kind,hand_identity=True,zone_counts=presentation_counts,board_flags=d['board_flags'],card_states=presentation_zones,shuffle_hand=shuffle_hand):
                    self._scene_event(d,event.pop('type'),**event)
                    if kind==111: pending_battle=d['step_events'][-1]
                    if kind==72: pending_chain=d['step_events'][-1]
                if kind==1: raise ValueError('规则核心拒绝了选择，请重新选择合法操作')
                if kind in PROMPTS:
                    hint=d['hint']
                    if kind==26:
                        if hint: d['select_unselect_hint']=hint
                        hint=d.get('select_unselect_hint',0)
                    prompt=Prompt(kind,payload,self.catalog,hint,d.get('event_hint'),d.get('select_message')); d['hint']=0
                    prompt.meta['ai_hint_player']=d.get('ai_select_hint_player',-1)
                    d['ai_select_hint_player']=-1
                    d['prompt_seq']+=1; prompt.id=f"{d['id']}:{d['prompt_seq']}"; d['prompt']=prompt
                elif kind==2:
                    hint_type,player,value=struct.unpack('<BBI',payload)
                    d['select_message']={'type':hint_type,'player':player,'value':value}
                    d['select_field_first']=hint_type==3 and value==575
                    if hint_type==3: d['hint']=value; d['ai_select_hint_player']=player
                    elif hint_type==8: self._log(d,'宣言卡片 · '+self.catalog.card(value)['name'])
                    elif hint_type==9: self._log(d,'宣言数字 · '+str(ctypes.c_int32(value).value))
                    elif hint_type==10: self._log(d,'效果适用 · '+self.catalog.card(value)['name'])
                elif kind==5:
                    winner,reason=payload; d['status']='finished'; d['winner']=d['players'][winner]['id'] if winner<2 else None
                    d['reason']=reason; d['end_reason']='native'; d['prompt']=None; self._log(d,'对战结束')
                elif kind==162:
                    r=Reader(payload); r.u8()
                    for player in (0,1):
                        d['lp'][player]=r.u32()
                        for _ in range(7):
                            if r.u8(): r.take(2)
                        for _ in range(8):
                            if r.u8(): r.take(1)
                        r.take(6)
                    if not d['initial_lp_confirmed']:
                        d['initial_lp']=list(d['lp']); d['initial_lp_confirmed']=True
                elif kind==164:
                    length=struct.unpack_from('<H',payload)[0]
                    self._log(d,payload[2:2+length].decode('utf-8',errors='replace'))
                elif kind==40:
                    d['summon_counts']=[0,0]; d['special_summon_counts']=[0,0]
                    d['turn_player']=payload[0]; d['turn']+=1; self._log(d,f'第 {d["turn"]} 回合 · {d["players"][payload[0]]["name"]}')
                elif kind==41:
                    phase=struct.unpack('<H',payload)[0]; d['phase_code']=phase; d['phase']=PHASES.get(phase,str(phase))
                    self._scene_event(d,'phase',player=d['turn_player'],phase_code=phase)
                elif kind in (91,92,94,100):
                    player=payload[0]; value=struct.unpack_from('<I',payload,1)[0]
                    if kind==94: d['lp'][player]=value
                    elif kind==92: d['lp'][player]+=value
                    else: d['lp'][player]=max(0,d['lp'][player]-value)
                    self._log(d,d['players'][player]['name']+(' 回复 ' if kind==92 else ' 支付 ' if kind==100 else ' LP 更新为 ' if kind==94 else ' 受到 ')+str(value)+(' 点伤害' if kind==91 else ' LP'))
                elif kind in (60,62,64):
                    code=struct.unpack_from('<I',payload)[0]; player=payload[4]
                    if kind==60: d['summon_counts'][player]+=1
                    elif kind==62: d['special_summon_counts'][player]+=1
                    self._log(d,d['players'][player]['name']+{60:' 通常召唤 ',62:' 特殊召唤 ',64:' 反转召唤 '}[kind]+(self.catalog.card(code)['name'] if payload[7]&5 else '未知卡片'))
                    self._scene_event(d,'summon',player=player,position=payload[7],kind={60:'normal',62:'special',64:'flip'}[kind],
                        at={'player':player,'location':payload[5]&0x7f,'sequence':payload[6]},
                        **({'card':{**self.catalog.card(code&0x7fffffff),'position':payload[7],
                            'player':player,'location':payload[5]&0x7f,'sequence':payload[6]}} if payload[7]&5 else {}))
                elif kind==70:
                    code=struct.unpack_from('<I',payload)[0]
                    self._log(d,'发动效果 · '+self.catalog.card(code)['name'])
                elif kind==90:
                    self._log(d,d['players'][payload[0]]['name']+f' 抽 {payload[1]} 张卡')
                    codes=[struct.unpack_from('<I',payload,2+index*4)[0] for index in range(payload[1])]
                    # DRAW's high bit is the core's EFFECT_PUBLIC marker. The
                    # source deck remains hidden, but those cards stay public
                    # on arrival in hand; other drawn identities are private.
                    drawn=[{'code':code&0x7fffffff,**({'position':5} if code&0x80000000 else {})} for code in codes]
                    public_drawn=[dict(card) if code&0x80000000 else {'code':0} for code,card in zip(codes,drawn)]
                    reversed_deck=bool(d['board_flags'].get('deck_reversed'))
                    if drawn and reversed_deck and not codes[0]&0x80000000:
                        public_drawn[0]=dict(drawn[0])
                    self._scene_event(d,'draw',player=payload[0],count=payload[1],_owner_viewers=[payload[0]],
                        _owner_cards=drawn,
                        **({'cards':public_drawn} if drawn and (reversed_deck or any(code&0x80000000 for code in codes)) else {}),
                        **({'deck_reversed':True,'from_position':1} if drawn and reversed_deck else {}))
                elif kind in (30,31,42):
                    r=Reader(payload); recipient=r.u8()
                    if kind==31: r.u8()
                    cards=[r.card() for _ in range(r.u8())]
                    names='、'.join(self.catalog.card(c['code'])['name'] for c in cards)
                    self._log(d,('确认卡片 · ' if kind==31 else '展示额外卡组 · ' if kind==42 else '展示卡组顶端 · ')+names,
                        [recipient] if kind==31 else None)
                elif kind==38:
                    code=struct.unpack_from('<I',payload,2)[0]&0x7fffffff
                    self._log(d,'确认卡片 · '+self.catalog.card(code)['name'])
                elif kind==110:
                    self._log(d,'攻击宣言')
                if d['pointer'] and d['chains'] and kind in (32,33,34,35,36,37,38,39,54,61,63,65,73,75,76,90,111,114,161,162):
                    # CoreWrapper.Refresh publishes native UPDATE_DATA after
                    # these messages. Do not infer a resolving card's status
                    # from the later prompt's final field snapshot.
                    presentation_zones=[self.core.zones(d['pointer'],p) for p in (0,1)]
                    update_chain_card_states(d['chains'],presentation_zones)
            if 'cpu_packets' in d and native_frames and d['pointer'] and d['prompt'] is None:
                self._cpu_queries(d)
            if d['status']!='playing': break
            if d['prompt'] is not None:
                prompt=d['prompt']
                # Responses AI has its own unique-choice rules and records
                # every validated submission. In particular, a sole card is
                # still optional when canceling is offered. The human UI's
                # shortcut below would commit it without a model decision.
                if d['mode'] in ('ai','ai-vs-ai') and d['players'][prompt.player].get('ai'):
                    break
                # Zero-candidate chain prompts have the single legal pass response.
                if d['prompt'].kind==16 and len(d['prompt'].actions)==1 and d['prompt'].actions[0].get('kind')=='pass':
                    self.core.response(d['pointer'],-1); d['prompt']=None; continue
                prompt=d['prompt']
                if prompt.kind==15 and prompt.cancelable and d.get('select_field_first'):
                    # Hint 575 first probes field cards, then the desktop asks
                    # the core for candidates from the other permitted zones.
                    d['select_field_first']=False
                    self._native_response(d['pointer'],-1); d['prompt']=None; continue
                # DuelMessage.SelectCard responds immediately when min=1 and
                # the native list has one card, even if cancelling is allowed.
                # Keep the original engine-issued response and validation;
                # cancel buttons are not card candidates.
                if prompt.kind==15 and prompt.min==1:
                    candidates=[a for a in prompt.actions if a.get('card') and a.get('kind')!='cancel']
                    if len(candidates)==1:
                        response=prompt.encode([candidates[0]['id']])
                        self._native_response(d['pointer'],response)
                        d['prompt']=None; continue
                # Desktop SelectOption and SelectPosition do not open a
                # dialog when the core has already determined the sole choice.
                if (prompt.kind==14 and len(prompt.actions)<=1) or (prompt.kind==19 and len(prompt.actions)==1):
                    response=prompt.encode([prompt.actions[0]['id']]) if prompt.actions else 0
                    self._native_response(d['pointer'],response); d['prompt']=None; continue
                response=native_sum_auto_response(prompt)
                if response is not None:
                    self._native_response(d['pointer'],response); d['prompt']=None; continue
                break
            # The shipping core may yield an empty scheduling step between
            # accepting a response and publishing its next prompt. Continue.
        else: raise ValueError('规则核心未能在预算内返回玩家操作')
        if d['pointer']:
            d['zones']=[self.core.zones(d['pointer'],p) for p in (0,1)]
        d['target_refs']=target_refs_snapshot(target_refs,d['zones'])
        # Win can follow a move/draw in the same native pump. Query its final
        # field before releasing the core, so terminal views and replays do not
        # restore the preceding prompt's card locations.
        if d['status']!='playing': self._end_pointer(d)
        d['revision']+=1; d['log']=d['log'][-150:]; d['last_active']=time.monotonic()

    @staticmethod
    def _cpu_packet(d,kind,payload):
        d['cpu_packets'].append({'kind':kind,'payload':base64.b64encode(payload).decode('ascii')})

    def _cpu_queries(self,d):
        for kind,payload in self.core.query_packets(d['pointer']): self._cpu_packet(d,kind,payload)

    def cpu_context(self,duel_id,owner_id):
        """Private native transport; never use a model's context or credentials."""
        with _LOCK:
            d=self._get(duel_id,owner_id); prompt=d['prompt']
            if d['mode']!='cpu' or not prompt: raise ValueError('对战当前无需电脑响应')
            player=d['players'][prompt.player]
            if not player.get('cpu') or player.get('controller')!=owner_id:
                raise ValueError('当前电脑不由此玩家控制')
            return {'id':duel_id,'side':prompt.player,'executor':player['cpu_executor'],
                'seed':d['initialization']['seed'],'initial_packet':base64.b64encode(d['cpu_initial']).decode('ascii'),
                'packets':list(d['cpu_packets']),'prompt':prompt,'catalog':self.catalog,
                'deck':copy.deepcopy(d['initialization']['players'][prompt.player]['deck']),
                'client_dir':self.catalog.client,'command':self.config.get('cpu_command')}

    def snapshot(self,duel_id,user_id,*,_hand_presentation=True):
        with _LOCK:
            return self._snapshot(self._get(duel_id,user_id),user_id,
                _hand_presentation=_hand_presentation)

    def spectator_snapshot(self,duel_id):
        """Return public information only; the room service authorizes viewers.

        This entry point does not grant a viewer native ownership or change
        the participant checks used by snapshot, response and surrender.
        """
        with _LOCK:
            if duel_id not in self.duels: raise ValueError('对战不存在或已结束')
            return self._snapshot(self.duels[duel_id],None,_spectator=True)

    def _snapshot(self,d,user_id,*,_hand_presentation=True,_spectator=False):
        with _LOCK:
            result={k:copy.deepcopy(d[k]) for k in ('id','mode','revision','status','winner','turn','phase','phase_code','log','initial_lp')}
            result['end_reason']=copy.deepcopy(d.get('end_reason'))
            indices=[i for i,p in enumerate(d['players']) if p['id']==user_id]
            result['log']=[entry['text'] for entry in d['event_log'] if entry['viewers'] is None or any(i in entry['viewers'] for i in indices)]
            if 'puzzle_id' in d: result['puzzle_id']=d['puzzle_id']
            if 'settings' in d: result['settings']={k:copy.deepcopy(v) for k,v in d['settings'].items() if k!='seed'}
            if 'primary_player' in d: result['primary_player']=d['primary_player']
            result['turn_player']=d['players'][d['turn_player']]['id']; result['players']=[]
            controlled=[i for i,p in enumerate(d['players']) if p.get('ai') and p.get('controller')==user_id]
            result['board']={'viewer_side':(indices or controlled or [0])[0],**copy.deepcopy(d.get('board_flags',{}))}
            if (any(d.get('grave_inspection',[False,False])) if _spectator else
                    d.get('grave_inspection',[False,False])[result['board']['viewer_side']]):
                result['board']['cannot_check_grave']=True
            # Spectators hold no presentation lease. Retain the rolling public
            # event window when they miss a player's intermediate revision.
            events=d['events'] if _spectator else d.get('step_events',d['events']) if d.get('presentation_sync') else d['events']
            if _spectator: events=[event for event in events if event.get('_viewers') is None]
            result['events']=presentation_snapshot(events,indices,hand_identity=_hand_presentation)
            result['chains']=chains_snapshot(d['chains'])
            result['target_refs']=target_refs_snapshot(d.get('target_refs',()),d['zones'])
            result['attached_effects']=attached_effects_snapshot(d['attached_effects'],self.catalog,result['board']['viewer_side'])
            for index,p in enumerate(d['players']):
                owns=p['id']==user_id
                zones=copy.deepcopy(d['zones'][index])
                for name,cards in zones.items():
                    deck_top=max((card['sequence'] for card in cards),default=-1) if name=='deck' else -1
                    for card in cards:
                        annotate_card_hints(d.get('card_hint_records',()),card)
                        # EFFECT_PUBLIC hands have a native face-up position.
                        # Observers may see that public identity while holding
                        # no ownership of either player's concealed cards.
                        hidden=(name=='deck' and not (result['board'].get('deck_reversed') and card['sequence']==deck_top)) or (not owns and name in ('hand','extra','monster','spell','banished') and not card['position']&(5|0x80))
                        if hidden:
                            if _spectator:
                                card_keys=set(card)-{'player','location','sequence','position','code'}
                            else:
                                card_keys=('type','attribute','race','atk','def','base_atk','base_def','level','rank','status','materials','counters','lscale','rscale','link','link_marker','card_hints','material_hints')
                            for key in card_keys: card.pop(key,None)
                            card['code']=0
                        elif card.get('code'): card.update(name=self.catalog.card(card['code'])['name'],image=self.catalog.card(card['code'])['image'])
                result['players'].append({'id':p['id'],'name':p['name'],'ai':bool(p.get('ai')),'lp':d['lp'][index],
                    'summon_count':d['summon_counts'][index],'special_summon_count':d['special_summon_counts'][index],'zones':zones})
            prompt=d['prompt']; result['prompt']=None
            if prompt:
                p=d['players'][prompt.player]; controller=p.get('controller') if p.get('ai') else p['id']
                public={'id':prompt.id,'player':p['id'],'controller':controller,'kind':prompt.kind,'title':prompt.title,'min':prompt.min,'max':prompt.max,'cancelable':prompt.cancelable,'actions':[]}
                if not _spectator and (controller==user_id or p['id']==user_id):
                    public['title']=prompt.native_title(result['board']['viewer_side'])
                    if 'caption' in prompt.meta: public['caption']=prompt.meta['caption']
                    public['actions']=[{k:copy.deepcopy(v) for k,v in a.items() if not k.startswith('_')} for a in prompt.actions]
                    for a in public['actions']:
                        card=a.get('card')
                        hidden=False
                        if card and card['player']!=prompt.player and prompt.kind not in (12,16,21,25):
                            location=card['location'] & 0x7f
                            zone_name=next((name for name,loc in ZONES.items() if loc==location),None)
                            actual=next((c for c in d['zones'][card['player']].get(zone_name,[]) if c['sequence']==card['sequence']),None)
                            # A native selection explicitly identifies a material,
                            # even when its Xyz host is currently facedown.
                            hidden=not card['location']&0x80 and (location==1 or actual is None or not actual['position']&(5|0x80))
                        if hidden:
                            a['card']={k:v for k,v in card.items() if k in ('player','location','sequence','value')}; a['card']['code']=0
                            a['card']['name']='未知卡片'; a['card']['image']='/card-back.svg'; a['label']='选择未知卡片'
                        elif card and card.get('code'):
                            hints=card_hints_snapshot(d.get('card_hint_records',()),card)
                            if hints: card['card_hints']=hints
                    public['default_actions']=prompt.default_ids()
                    if prompt.kind==16: public.update(special_count=prompt.meta['special_count'],forced=prompt.meta['forced'])
                    if prompt.kind==26:
                        # Each response toggles one card. These raw bounds can
                        # constrain one role while prior cards include others.
                        public.update(overall_min=prompt.meta['overall_min'],overall_max=prompt.meta['overall_max'],
                                      finishable=prompt.meta['finish'],can_cancel=prompt.meta['cancel'])
                    if prompt.meta.get('tribute'): public['tribute_min']=prompt.meta['tribute_min']
                    if prompt.meta['encoding']=='sum': public.update(target=prompt.meta['target'],exact=prompt.meta['exact'],mandatory=[{**self.catalog.card(c['code']),**c} for c in prompt.meta['mandatory']])
                    if prompt.meta['encoding']=='counter': public['allow_duplicates']=True
                    if prompt.meta['encoding']=='sort': public['ordered']=True
                else: public['title']='等待对手操作'
                result['prompt']=public
            if _spectator:
                result['spectator']=True
                if result['prompt']: result['prompt']['title']='等待决斗者操作'
            return result

    def ai_context(self,duel_id,owner_id):
        with _LOCK:
            d=self._get(duel_id,owner_id)
            if d['mode']=='cpu': raise ValueError('人机对战使用原版 WindBot，不提供模型上下文')
            if not d['prompt']: raise ValueError('对战当前无需 AI 响应')
            player=d['players'][d['prompt'].player]
            if not player.get('ai') or player.get('controller')!=owner_id: raise ValueError('当前 AI 不由此玩家控制')
            return build_context(d,self.snapshot(duel_id,player['id'],_hand_presentation=False),self.catalog,
                                 snapshot_memory(d,d['prompt'].player,self.catalog))

    def _validated_response(self,duel_id,user_id,prompt_id,action_ids):
        d=self._get(duel_id,user_id); prompt=d['prompt']
        if d['status']!='playing' or not prompt: raise ValueError('对战当前无需响应')
        if str(prompt_id)!=prompt.id: raise ValueError('操作已过期，请刷新当前对战')
        p=d['players'][prompt.player]; controller=p.get('controller') if p.get('ai') else p['id']
        if user_id!=controller: raise ValueError('尚未轮到你操作')
        return d,prompt,prompt.encode(action_ids)

    def validate_response(self,duel_id,user_id,prompt_id,action_ids):
        """Validate a write-ahead command without advancing the rule core."""
        with _LOCK: self._validated_response(duel_id,user_id,prompt_id,action_ids)

    def respond(self,duel_id,user_id,prompt_id,action_ids):
        with _LOCK:
            d,prompt,response=self._validated_response(duel_id,user_id,prompt_id,action_ids)
            if d['mode']!='cpu': record_decision(d,prompt,action_ids,self.catalog)
            self._native_response(d['pointer'],response)
            entry={'command':'respond','user_id':user_id,'prompt_id':str(prompt_id),'action_ids':copy.deepcopy(action_ids),'outcome':'ok'}
            d['journal'].append(entry)
            try: self._advance(d)
            except ValueError as exc:
                entry['error']=str(exc)
                if '拒绝了选择' in str(exc):
                    entry['outcome']='rejected'
                    d['prompt']=prompt; d['prompt_seq']+=1; prompt.id=f"{d['id']}:{d['prompt_seq']}"; d['revision']+=1
                else:
                    entry['outcome']='error'
                    d['status']='error'; self._log(d,str(exc)); self._end_pointer(d)
                raise
            return self.snapshot(duel_id,user_id)

    def _native_response(self,pointer,response):
        if isinstance(response,bytes):
            if len(response)>64: raise ValueError('选择数据超过规则核心限制')
            buffer=ctypes.create_string_buffer(response,64); self.core.response_bytes(pointer,buffer)
        else: self.core.response(pointer,response)

    def set_presentation_sync(self,duel_id,enabled):
        with _LOCK:
            d=self.duels.get(duel_id)
            if d is None: raise ValueError('找不到对战')
            d['presentation_sync']=bool(enabled)

    def surrender(self,duel_id,user_id):
        with _LOCK:
            d=self._get(duel_id,user_id)
            if d['status']=='playing':
                d['journal'].append({'command':'surrender','user_id':user_id})
                loser=next((i for i,p in enumerate(d['players']) if p['id']==user_id),None)
                if loser is None:
                    d['winner']=None; d['status']='finished'; d['end_reason']='spectator_stop'; self._log(d,'观看者结束了 AI 对战'); d['prompt']=None; d['revision']+=1; self._end_pointer(d)
                    return self.snapshot(duel_id,user_id)
                d['winner']=d['players'][1-loser]['id']; d['status']='finished'; d['end_reason']='surrender'; self._log(d,d['players'][loser]['name']+' 投降'); d['prompt']=None; d['revision']+=1; self._end_pointer(d)
            return self.snapshot(duel_id,user_id)

    def interrupt(self,duel_id,reason='timeout'):
        """End an expired or interrupted room without awarding either side."""
        if reason not in ('timeout','server_restart'): raise ValueError('对战中断原因格式不正确')
        with _LOCK:
            d=self.duels.get(duel_id)
            if d is None: raise ValueError('找不到对战')
            if d['status']=='playing':
                d['journal'].append({'command':'interrupt','reason':reason})
                d['status']='finished'; d['winner']=None; d['end_reason']=reason; d['prompt']=None
                self._log(d,'对战超时，本局已中断' if reason=='timeout' else '服务器重启，本局已中断')
                d['revision']+=1; d['last_active']=time.monotonic(); self._end_pointer(d)
            return self.snapshot(duel_id,d['players'][0]['id'])

    def _state_fingerprint(self,d):
        # Both owner views cover hidden hands while retaining only stable
        # native state. Pointer addresses and activity clocks are excluded.
        views=[self.snapshot(d['id'],p['id']) for p in d['players']]
        encoded=json.dumps(views,ensure_ascii=False,sort_keys=True,separators=(',',':'))
        return hashlib.sha256(encoded.encode()).hexdigest()

    def export_duel(self,duel_id):
        """Private server checkpoint. Never send this object to a browser."""
        with _LOCK:
            d=self.duels.get(duel_id)
            if d is None: raise ValueError('找不到对战')
            if 'initialization' not in d: raise ValueError('此对战没有可恢复的初始化记录')
            return {'format':1,'id':duel_id,'initialization':copy.deepcopy(d['initialization']),
                    'journal':copy.deepcopy(d['journal']),'presentation_sync':bool(d.get('presentation_sync')),
                    'resources_fingerprint':self.resources_fingerprint,'state_fingerprint':self._state_fingerprint(d)}

    def restore_duel(self,checkpoint):
        """Recreate exactly one native room, then replay its durable commands."""
        if not self.available: raise ValueError('规则核心不可用：'+str(self.error))
        if not isinstance(checkpoint,dict) or checkpoint.get('format')!=1:
            raise ValueError('不支持的对战存档版本')
        if checkpoint.get('resources_fingerprint') != self.resources_fingerprint:
            raise ValueError('规则核心、卡库或脚本版本已变化，无法安全恢复此对战')
        init=checkpoint.get('initialization'); journal=checkpoint.get('journal')
        if not isinstance(init,dict) or not isinstance(journal,list) or len(journal)>100000:
            raise ValueError('对战存档格式不正确')
        duel_id=checkpoint.get('id')
        if not isinstance(duel_id,str) or not duel_id or len(duel_id)>80:
            raise ValueError('对战存档编号格式不正确')
        with _LOCK:
            if duel_id in self.duels: raise ValueError('对战编号已存在')
            restored=None
            self._restoring=True
            try:
                if init.get('kind')=='duel':
                    self._restore_initialization=init
                    restored=self.create(init['players'],init['mode'],init['settings'],_seed=init['seed'],_duel_id=duel_id)
                elif init.get('kind') in ('puzzle','practice'):
                    source=self.catalog.puzzle_source(init['puzzle_id'])
                    if hashlib.sha256(source.read_bytes()).hexdigest()!=init.get('source_fingerprint'):
                        raise ValueError('残局脚本已变化，无法安全恢复此对战')
                    method=self.create_practice if init['kind']=='practice' else self.create_puzzle
                    restored=method(init['user'],init['puzzle_id'],_seed=init['seed'],_duel_id=duel_id,_opponent_id=init['opponent_id'])
                else: raise ValueError('对战存档模式不正确')
                self.set_presentation_sync(restored,checkpoint.get('presentation_sync',False))
                for entry in journal:
                    if not isinstance(entry,dict): raise ValueError('对战操作记录格式不正确')
                    if entry.get('command')=='respond':
                        error=None
                        try: self.respond(restored,entry['user_id'],entry['prompt_id'],entry['action_ids'])
                        except ValueError as exc: error=str(exc)
                        if entry.get('outcome')=='ok' and error is not None:
                            raise ValueError('恢复时出现不同的规则响应')
                        if entry.get('outcome') in ('rejected','error') and error!=entry.get('error'):
                            raise ValueError('恢复时出现不同的规则拒绝')
                        if entry.get('outcome') not in ('ok','rejected','error'):
                            raise ValueError('对战操作结果格式不正确')
                    elif entry.get('command')=='surrender': self.surrender(restored,entry['user_id'])
                    elif entry.get('command')=='interrupt': self.interrupt(restored,entry['reason'])
                    else: raise ValueError('对战操作记录包含未知命令')
                d=self.duels[restored]
                if d['journal']!=journal or checkpoint.get('state_fingerprint')!=self._state_fingerprint(d):
                    raise ValueError('恢复后的规则状态与存档不一致')
                return restored
            except Exception:
                if restored is not None: self.close(restored)
                raise
            finally:
                self._restoring=False
                self.__dict__.pop('_restore_initialization',None)

    def _end_pointer(self,d):
        if 'cpu_packets' in d:
            from .cpu import close_cpu
            close_cpu(d['id'])
        if d['pointer']:
            self.core.activate(); self.core.end(d['pointer']); d['pointer']=None

    def _expire(self):
        if getattr(self,'_restoring',False): return
        now=time.monotonic(); timeout=int(self.config.get('duel_timeout_seconds',7200))
        for duel_id,d in list(self.duels.items()):
            if now-d['last_active']>timeout:
                if d['status']=='playing': self.interrupt(duel_id,'timeout')
                # The server owns terminal cleanup after its database commits
                # settlement. A prolonged DB outage must not erase this state.

    def close(self,duel_id=None):
        with _LOCK:
            if duel_id:
                if duel_id in self.duels: self._end_pointer(self.duels.pop(duel_id))
            else:
                for d in self.duels.values(): self._end_pointer(d)
                self.duels.clear()
