"""The desktop OCG legacy protocol, decoded without inventing game rules.

Framing follows clients/unity/Assets/Scripts/MDPro3/Duel/CoreWrapper.cs.Analyse.
Only engine-issued candidate IDs can become native responses.
"""
from __future__ import annotations
import itertools
import ctypes
import struct
from .catalog import RULE_CODES, native_setcodes
from .native_prompt_text import contextual_prompt_title

class Reader:
    def __init__(self, data): self.data=data; self.pos=0
    def take(self,n):
        if n < 0 or self.pos+n>len(self.data): raise ValueError('OCG 消息被截断')
        b=self.data[self.pos:self.pos+n]; self.pos+=n; return b
    def u8(self): return self.take(1)[0]
    def u16(self): return struct.unpack('<H',self.take(2))[0]
    def u32(self): return struct.unpack('<I',self.take(4))[0]
    def card(self, tail=0):
        c={'code':self.u32() & 0x7fffffff,'player':self.u8(),'location':self.u8(),'sequence':self.u8()}
        if tail: c['value']=self.u8()
        return c

FIXED={1:0,2:6,3:0,4:0,5:2,6:0,7:0,8:0,12:13,13:5,18:6,19:6,24:6,32:1,34:1,35:1,37:0,38:6,40:1,41:2,50:16,53:9,54:8,55:16,56:4,60:8,61:0,62:8,63:0,64:8,65:0,70:16,71:1,72:1,73:1,74:0,75:1,76:1,91:5,92:5,93:8,94:5,95:4,96:8,97:8,100:5,101:7,102:7,110:8,111:26,112:0,113:0,114:0,120:8,121:0,122:0,123:0,132:1,133:1,140:6,141:6,160:9,165:6,170:4,180:0,200:0}

def frames(data):
    r=Reader(data)
    while r.pos<len(data):
        start=r.pos; kind=r.u8()
        if kind in FIXED: r.take(FIXED[kind])
        elif kind==10:
            r.take(1); r.take(r.u8()*11); r.take(r.u8()*8+2)
        elif kind==11:
            r.take(1)
            for _ in range(5): r.take(r.u8()*7)
            r.take(r.u8()*11+3)
        elif kind in (14,142,143,144): r.take(1); r.take(r.u8()*4)
        elif kind in (15,20): r.take(4); r.take(r.u8()*8)
        elif kind==16: r.take(1); count=r.u8(); r.take(9+count*14)
        elif kind in (21,25,30,42): r.take(1); r.take(r.u8()*7)
        elif kind==22: r.take(5); r.take(r.u8()*9)
        elif kind==23: r.take(8); r.take(r.u8()*11); r.take(r.u8()*11)
        elif kind==26: r.take(5); r.take(r.u8()*8); r.take(r.u8()*8)
        elif kind==31: r.take(2); r.take(r.u8()*7)
        elif kind in (33,39,90): r.take(1); r.take(r.u8()*4)
        elif kind==36: r.take(1); r.take(r.u8()*8)
        elif kind in (80,81): r.take(1); r.take(r.u8()*4)
        elif kind==83: r.take(r.u8()*4)
        elif kind in (130,131): r.take(1); r.take(r.u8())
        elif kind==161:
            r.take(2); extra=r.u8(); r.take(1); hand=r.u8(); r.take(4+(extra+hand)*4)
        elif kind==162:
            r.take(1)
            for _ in range(2):
                r.take(4)
                for _ in range(7):
                    if r.u8(): r.take(2)
                for _ in range(8):
                    if r.u8(): r.take(1)
                r.take(6)
            r.take(r.u8()*15)
        elif kind in (163,164): r.take(r.u16()+1)
        else: raise ValueError(f'OCG 核心使用未支持的消息 {kind}；请使用与桌面版匹配的旧 ABI 核心')
        yield kind,data[start+1:r.pos]


def sum_valid(values, target, exact):
    target=ctypes.c_int32(target).value
    if not values:
        return not exact and -0x7fffffff<target<=0
    if exact:
        if target<=0: return False
        # playerop.cpp::select_sum_check1 starts opmin at 0xffff. With one
        # material, its final acc + opmin comparison can overflow int32 even
        # when the material exactly equals the target. With two or more
        # positive materials opmin never exceeds the preceding subtotal.
        if len(values)==1 and target>0x7fff0000: return False
        alternatives=[]
        for first,second in values:
            if first<=0: first=second
            if first<=0: return False
            second=second or first
            if min(first,second)>target: return False
            alternatives.append(set((first,second)))
        # get_sum_params accepts full 31-bit values (ATK/DEF sum effects).
        # A bit per target value can allocate hundreds of MB for one response.
        # Keep only reachable sums that the remaining cards can complete.
        remaining_low=sum(min(pair) for pair in alternatives)
        remaining_high=sum(max(pair) for pair in alternatives)
        if not remaining_low<=target<=remaining_high: return False
        totals={0}
        for pair in alternatives:
            remaining_low-=min(pair); remaining_high-=max(pair)
            totals={total+value for total in totals for value in pair
                    if target-remaining_high<=total+value<=target-remaining_low}
            if not totals: return False
        return target in totals
    low=ctypes.c_int32(sum(min(a,b) if b>0 else a for a,b in values)).value
    high=ctypes.c_int32(sum(max(a,b) for a,b in values)).value
    smallest=min(min(a,b) if b>0 else a for a,b in values)
    return high>=target and ctypes.c_int32(low-smallest).value<target


def packed_values(value):
    return (value & 0x7fffffff,0) if value & 0x80000000 else (value & 65535,value>>16)


def response_packet(values):
    data=bytes(values)
    # Validate before Rooms commits its write-ahead command or stops the clock.
    # Legacy set_responseb copies exactly 64 bytes, including the count byte.
    if len(data)>64: raise ValueError('选择数据超过规则核心限制')
    return data


def shared_zone_mask(mask):
    # Both players' GPS entries can name the same physical extra monster zone.
    for first, second in ((5, 22), (6, 21)):
        pair=(1<<first)|(1<<second)
        if mask&pair: mask|=pair
    return mask


def announce_matches(card, opcodes):
    # playerop.cpp::is_declarable checks effective native aliases and rule
    # names, not the database's alternate-art proximity heuristic.
    code=card['code']; rule_code=RULE_CODES.get(code,0)
    alias=card['alias'] if not rule_code or code==6218705 else 0
    if alias or (rule_code and code not in (78734254,13857930)) or card['type']&0x4000: return False
    def signed(value): return ctypes.c_int32(value).value
    stack=[]
    for op in opcodes:
        if 0x40000000<=op<=0x40000005:
            if len(stack)<2: continue
            rhs,lhs=stack.pop(),stack.pop()
            if op==0x40000000: result=lhs+rhs
            elif op==0x40000001: result=lhs-rhs
            elif op==0x40000002: result=lhs*rhs
            elif op==0x40000003: result=(abs(lhs)//abs(rhs))*(-1 if (lhs<0) != (rhs<0) else 1) if rhs else 0
            elif op==0x40000004: result=int(bool(lhs and rhs))
            else: result=int(bool(lhs or rhs))
            stack.append(signed(result))
        elif op in (0x40000006,0x40000007):
            if stack: stack.append(signed(-stack.pop()) if op==0x40000006 else int(not stack.pop()))
        elif 0x40000100<=op<=0x40000104:
            if not stack: continue
            value=stack.pop()
            if op==0x40000100: result=int(code==value)
            elif op==0x40000101:
                setcodes=native_setcodes(card)
                result=int(any(s and (s&0xfff)==(value&0xfff) and (s&value&0xf000)==(value&0xf000) for s in setcodes))
            else: result=card[{0x40000102:'type',0x40000103:'race',0x40000104:'attribute'}[op]] & value
            stack.append(signed(result))
        else: stack.append(signed(op))
    return len(stack)==1 and stack[0]!=0



class Prompt:
    def __init__(self, kind, payload, catalog, hint=0, event_hint=None, select_message=None):
        self.kind=kind; self.actions=[]; self.meta={}; self.title=catalog.effect(hint); self.min=1; self.max=1; self.cancelable=False
        self._catalog=catalog
        self.meta.update(event_hint=event_hint,select_message=select_message,ai_hint=hint)
        r=Reader(payload)
        self.player=r.u8() if kind!=23 else None
        def add(label, response, card=None, **more):
            action={'id':str(len(self.actions)), 'label':label, '_response':response, **more}
            if card:
                action['card']={**catalog.card(card['code']),**card}
            self.actions.append(action)
        def candidates(n,tail=0): return [r.card(tail) for _ in range(n)]
        if kind in (10,11):
            self.title='选择主要阶段操作' if kind==11 else '选择战斗阶段操作'
            groups=[('通常召唤','summon'),('特殊召唤','special'),('改变表示','position'),('盖放怪兽','set'),('盖放卡片','set_spell')] if kind==11 else []
            for group,(label,actionkind) in enumerate(groups):
                for index,c in enumerate(candidates(r.u8())): add(label+' · '+catalog.card(c['code'])['name'], (index<<16)|group, c, kind=actionkind)
            for index in range(r.u8()):
                c=r.card(); desc=r.u32()
                # SelectIdleCmd's descriptor 1160 is a separate SetPendulum
                # UI command. Preserve the core activation kind and response.
                command={'command_kind':'set_pendulum'} if kind==11 and desc==1160 else {}
                add('发动 · '+catalog.card(c['code'])['name']+' · '+catalog.effect(desc),(index<<16)|(5 if kind==11 else 0),c,kind='activate',description=catalog.effect(desc),_effect_id=desc,**command)
            if kind==10:
                for index in range(r.u8()):
                    c=r.card(1); add('攻击 · '+catalog.card(c['code'])['name'],(index<<16)|1,c,kind='attack',direct=bool(c['value']))
                if r.u8(): add('进入主要阶段 2',2,kind='phase')
                if r.u8(): add('结束回合',3,kind='end')
            else:
                if r.u8(): add('进入战斗阶段',6,kind='phase')
                if r.u8(): add('结束回合',7,kind='end')
                if r.u8(): add('重新排列手牌',8,kind='shuffle')
            self.meta['encoding']='integer'
        elif kind in (12,13):
            card=r.card(1) if kind==12 else None
            desc=r.u32(); self.title=catalog.effect(desc); self.meta['ai_description']=desc
            if kind==12: self.meta.update(effect_card=card,effect_description=desc)
            else: self.meta['caption']='选择'
            add('是',1,card,kind='yes'); add('否',0,kind='no'); self.meta['encoding']='integer'
        elif kind in (14,143):
            self.title='效果选择' if kind==14 else '宣言数字'
            if kind==14: self.meta['caption']='效果选择'
            for index in range(r.u8()):
                value=r.u32(); add(catalog.effect(value) if kind==14 else str(ctypes.c_int32(value).value),index,_effect_id=value)
            self.meta['encoding']='integer'
        elif kind in (15,20):
            self.cancelable=bool(r.u8()); self.min=r.u8(); self.max=r.u8()
            for index,c in enumerate(candidates(r.u8(),1)): add(catalog.card(c['code'])['name'],index,c,release_value=c['value'] if kind==20 else 1)
            self.meta['encoding']='selection'; self.meta['tribute']=kind==20
            if kind==20:
                if not hint: self.title='选择解放的怪兽'
                self.meta['tribute_min']=self.min; self.min=min(1,self.min)
        elif kind==26:
            if not hint: self.title='请选择卡片'
            finish=bool(r.u8()); cancel=bool(r.u8()); overall_min=r.u8(); overall_max=r.u8()
            self.cancelable=finish or cancel
            for group in range(2):
                for index,c in enumerate(candidates(r.u8(),1)):
                    add(('取消选中 · ' if group else '选择 · ')+catalog.card(c['code'])['name'],len(self.actions),c,selected=bool(group))
            self.meta.update(encoding='selection',overall_min=overall_min,overall_max=overall_max,finish=finish,cancel=cancel)
        elif kind==16:
            self.title='选择连锁效果'; count=r.u8(); special_count=r.u8(); hint0=r.u32(); hint1=r.u32(); forced=False
            for index in range(count):
                flag=r.u8(); force=bool(r.u8()); forced|=force; c=r.card(1); desc=r.u32()
                add('连锁 · '+catalog.card(c['code'])['name']+' · '+catalog.effect(desc),index,c,forced=force,kind='activate',description=catalog.effect(desc),flag=flag,_effect_id=desc)
            if not forced: add('不发动连锁',-1,kind='pass')
            # The desktop's Smart/No/All response modes depend on the native
            # special-count byte; preserving it lets the browser apply the same
            # policy without inventing candidate eligibility or forced effects.
            self.meta.update(encoding='integer',special_count=special_count,forced=forced,chain_hint0=hint0,chain_hint1=hint1)
        elif kind in (18,24):
            count=r.u8(); available=(~r.u32())&0xffffffff; self.min=self.max=max(1,count)
            self.cancelable=count==0; self.title=(self.title if hint else '选择放置区域') if kind==18 else (self.title if hint else catalog.effect(570))
            for bit in range(32):
                if available & (1<<bit):
                    player=self.player ^ (bit//16); zone=4 if bit%16<8 else 8; seq=bit%8
                    if zone==4 and seq==7: continue
                    add(('己方' if player==self.player else '对方')+('怪兽区' if zone==4 else '魔法陷阱区')+str(seq+1),[player,zone,seq],player=player,location=zone,sequence=seq,mask=1<<bit)
            self.meta['encoding']='zones'
        elif kind==19:
            code=r.u32(); positions=r.u8(); self.title='选择表示形式'; self.meta['card_id']=code
            for position,label in [(1,'表侧攻击'),(2,'里侧攻击'),(4,'表侧守备'),(8,'里侧守备')]:
                if positions&position: add(label,position,{'code':code,'player':self.player,'location':0,'sequence':0},position=position)
            self.meta['encoding']='integer'
        elif kind in (21,25):
            self.title='按顺序选择卡片'; cards=candidates(r.u8()); self.min=self.max=len(cards)
            for index,c in enumerate(cards): add(catalog.card(c['code'])['name'],index,c)
            self.meta['encoding']='sort'
        elif kind==22:
            counter=r.u16(); quantity=r.u16(); count=r.u8(); self.min=self.max=quantity; self.title='请取除指示物'
            for index in range(count):
                c=r.card(); capacity=r.u16(); add(catalog.card(c['code'])['name']+f'（最多 {capacity}）',index,c,capacity=capacity)
            self.meta.update(encoding='counter',quantity=quantity,counter=counter)
        elif kind==23:
            mode=r.u8(); self.player=r.u8(); target=ctypes.c_int32(r.u32()).value; self.min=r.u8(); self.max=r.u8() or 63; mandatory=[]
            for group in range(2):
                for index in range(r.u8()):
                    c=r.card(); values=packed_values(r.u32()); c['values']=values
                    if group==0: mandatory.append(c)
                    else: add(catalog.card(c['code'])['name']+f'（值 {values[0]}'+(f'/{values[1]}' if values[1] else '')+'）',index,c,values=values)
            if not hint: self.title=f'选择素材（总值 {target}）'
            self.meta.update(encoding='sum',target=target,exact=mode==0,mandatory=mandatory)
            if mode: self.min=0; self.max=len(self.actions)
        elif kind in (140,141):
            self.min=self.max=r.u8(); available=r.u32(); self.title='宣言种族' if kind==140 else '宣言属性'
            labels=['战士','魔法师','天使','恶魔','不死','机械','水','炎','岩石','鸟兽','植物','昆虫','雷','龙','兽','兽战士','恐龙','鱼','海龙','爬虫类','念动力','幻神兽','创造神','幻龙','电子界','幻想魔'] if kind==140 else ['地','水','炎','风','光','暗','神']
            for bit,label in enumerate(labels):
                if available&(1<<bit): add(label,1<<bit)
            self.meta['encoding']='mask'
        elif kind in (142,144):
            opcodes=[r.u32() for _ in range(r.u8())]; self.title='宣言卡片'
            for c in catalog.cards.values():
                if announce_matches(c,opcodes):
                    names=getattr(catalog,'native_set_names',lambda card: ())(c)
                    add(c['name'],c['code'],{'code':c['code'],'player':self.player,'location':0,'sequence':0},search_text='\n'.join((c['name'],*names,str(c['code']))),category=getattr(catalog,'native_card_category',lambda card: 0)(c))
            self.meta['encoding']='integer'
        elif kind==132:
            self.title='猜拳'
            for value,label in [(1,'石头'),(2,'剪刀'),(3,'布')]: add(label,value)
            self.meta['encoding']='integer'
        else: raise ValueError(f'未支持的规则操作：{kind}')
        if self.cancelable: add('完成 / 取消',-1,kind='cancel')
        self.title=self.native_title(self.player)

    def native_title(self, viewer_side=0):
        return contextual_prompt_title(self.kind,self.meta,self._catalog,self.title,viewer_side)

    def encode(self, ids):
        if not isinstance(ids,list) or any(not isinstance(i,(str,int)) for i in ids): raise ValueError('请提交操作 ID 列表')
        choices={a['id']:a for a in self.actions}
        if any(str(i) not in choices for i in ids): raise ValueError('操作不属于当前规则提示')
        actions=[choices[str(i)] for i in ids]
        if len(actions)==1 and actions[0].get('kind')=='cancel':
            return bytes([self.player,0,0]) if self.meta['encoding']=='zones' else -1
        if any(a.get('kind')=='cancel' for a in actions): raise ValueError('取消操作不能和其他选择一起提交')
        encoding=self.meta['encoding']
        if encoding!='counter' and len(set(map(str,ids)))!=len(ids): raise ValueError('不能重复选择同一卡片')
        if not self.min<=len(actions)<=self.max: raise ValueError(f'请选择 {self.min}–{self.max} 个操作')
        values=[a['_response'] for a in actions]
        if encoding=='integer': return values[0]
        if encoding=='mask': return sum(values)
        if encoding=='zones':
            occupied=0
            for a in actions:
                mask=shared_zone_mask(a['mask'])
                if occupied&mask: raise ValueError('同一额外怪兽区不能重复选择')
                occupied|=mask
            return response_packet(itertools.chain.from_iterable(values))
        if encoding=='sort':
            order=[0]*len(actions)
            for rank,index in enumerate(values): order[index]=rank
            return response_packet(order)
        if encoding=='counter':
            counts=[values.count(i) for i in range(len(self.actions))]
            if any(c>self.actions[i]['capacity'] for i,c in enumerate(counts)): raise ValueError('指示物数量超过卡片容量')
            return response_packet(struct.pack('<'+'H'*len(counts),*counts))
        if self.meta.get('tribute') and sum(a['release_value'] for a in actions)<self.meta['tribute_min']: raise ValueError('解放值不足')
        if encoding=='sum':
            allvalues=[c['values'] for c in self.meta['mandatory']]+[a['values'] for a in actions]
            if not sum_valid(allvalues,self.meta['target'],self.meta['exact']): raise ValueError('素材数值不满足规则核心要求')
            mandatory=list(range(len(self.meta['mandatory'])))
            return response_packet([len(mandatory)+len(values),*mandatory,*values])
        return response_packet([len(values),*values])

    def default_ids(self):
        ordinary=[a for a in self.actions if a.get('kind')!='cancel']
        if self.meta['encoding']=='zones':
            chosen=[]; occupied=0
            for action in ordinary:
                mask=shared_zone_mask(action['mask'])
                if occupied&mask: continue
                chosen.append(action['id']); occupied|=mask
                if len(chosen)==self.min: return chosen
            return [a['id'] for a in self.actions if a.get('kind')=='cancel'][:1]
        if self.kind==26 and self.meta.get('finish'):
            # Once the native iterative selection permits completion, toggling
            # an already selected card would put a bot into a select/unselect loop.
            return [a['id'] for a in self.actions if a.get('kind')=='cancel'][:1]
        if self.meta['encoding']=='sum':
            mandatory=[c['values'] for c in self.meta['mandatory']]
            by_id={action['id']:action['values'] for action in ordinary}
            limit=min(self.max,63-len(mandatory))
            states={(0,0):[]}
            # A compact DP finds one exact legal material selection, including alternative values.
            if self.meta['exact']:
                for vals in mandatory:
                    states={(count,total+value):ids for (count,total),ids in states.items() for value in set(vals) if value>0 and total+value<=self.meta['target']}
                for a in ordinary:
                    new=dict(states)
                    for (count,total),ids in states.items():
                        if count>=limit: continue
                        for value in set(a['values']):
                            if value>0 and total+value<=self.meta['target']: new.setdefault((count+1,total+value),ids+[a['id']])
                    states=new
                for (count,total),ids in states.items():
                    if self.min<=count<=limit and total==self.meta['target'] and sum_valid(mandatory+[by_id[i] for i in ids],self.meta['target'],True): return ids
            else:
                if sum_valid(mandatory,self.meta['target'],False): return []
                target=self.meta['target']
                low=sum(min(a,b) if b else a for a,b in mandatory)
                high=sum(max(a,b) for a,b in mandatory)
                smallest=min((min(a,b) if b else a for a,b in mandatory),default=0x7fffffff)
                # Ordinary level sums cannot wrap and can share saturated
                # states. Full-width ATK/DEF values must preserve both native
                # signed accumulators; saturation could hide a legal choice.
                wraps=high+sum(max(a['values']) for a in ordinary)>0x7fffffff
                signed=lambda value: ctypes.c_int32(value).value
                states={(signed(low),signed(high) if wraps else min(high,target),smallest):[]}
                for action in ordinary:
                    first,second=action['values']; value=min(first,second) if second else first
                    for (low,high,smallest),ids in list(states.items()):
                        if len(ids)>=limit: continue
                        key=(signed(low+value),signed(high+max(first,second)) if wraps else min(target,high+max(first,second)),min(smallest,value))
                        if not wraps and key[0]-key[2]>=target: continue
                        selected=ids+[action['id']]
                        if key[1]>=target and signed(key[0]-key[2])<target: return selected
                        # A shorter equivalent prefix leaves more room in the
                        # 64-byte native response for following materials.
                        if key not in states or len(selected)<len(states[key]): states[key]=selected
            return []
        if self.meta['encoding']=='counter':
            ids=[]
            for a in ordinary: ids.extend([a['id']]*min(a['capacity'],self.max-len(ids)))
            return ids
        if self.meta.get('tribute'):
            chosen=[]; total=0
            if self.meta['tribute_min']==0: return chosen
            for a in sorted(ordinary,key=lambda a:a['release_value'],reverse=True):
                chosen.append(a['id']); total+=a['release_value']
                if total>=self.meta['tribute_min']: return chosen
        if self.kind in (10,11):
            priority={'summon':0,'special':1,'activate':2,'attack':0,'phase':4,'end':5,'set':3,'set_spell':3,'position':6,'shuffle':9}
            ordinary.sort(key=lambda a:(priority.get(a.get('kind'),7),-a.get('card',{}).get('atk',0)))
        if self.kind==16:
            passes=[a for a in ordinary if a.get('kind')=='pass']
            if passes: return [passes[0]['id']]
        return [a['id'] for a in ordinary[:self.min]]
