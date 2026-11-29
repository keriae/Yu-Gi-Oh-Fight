// Native declaration, counter, swap, material and pile selection contracts.
import test from 'node:test';
import {assert,copy,harness,humanDuel,settleDuelUI,dynamicInspectorDuel,nativeCard} from './helpers/client-harness.mjs';
import {nativeDuelAnnouncementChoices,nativeDuelCardCounters,nativeDuelSelectionStatus,nativeDuelSelectableActionIds} from '../../../clients/web/duel-ui.js';

function announcement(kind=142) {
  return {kind,min:1,max:1,title:'宣言卡片',actions:Array.from({length:60},(_,index)=>({id:String(index),label:`候选卡 ${index}`,card:{code:100000+index,player:0,location:0,sequence:0},search_text:`候选卡 ${index}\n${index===59?'青眼':'其他系列'}\n${100000+index}`}))};
}

test('declaration searches the complete legal set and confirms a selected card before sending one engine response',async()=>{
  for(const kind of [142,144]) {
    const h=harness(),requests=[];humanDuel(h,announcement(kind));
    h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
    assert.match(h.actionPanel(),/data-announce-search/);assert.doesNotMatch(h.actionPanel(),/data-action-id=/);
    h.bindDuelActions();h.node('[data-announce-query]').value='100059';await h.node('[data-announce-search]').dispatch('submit');
    assert.match(h.actionPanel(),/data-action-id="59"/);assert.doesNotMatch(h.actionPanel(),/data-action-id="0"/);
    h.chooseDuelAction('59',{source:'keyboard',inspect:false});await settleDuelUI();
    assert.equal(requests.length,0);assert.deepEqual(copy(h.S.choices),['59']);
    assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);
    h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['59']}]);
  }
});

test('canceling a declaration returns to keyword search locally and a new prompt resets its search',async()=>{
  const h=harness(),requests=[];humanDuel(h,announcement());
  h.override('api',async(...args)=>{requests.push(args);throw new Error('declaration cancellation must not respond');});
  h.actionPanel();h.bindDuelActions();h.node('[data-announce-query]').value='青眼';await h.node('[data-announce-search]').dispatch('submit');
  assert.match(h.actionPanel(),/data-action-id="59"/);h.chooseDuelAction('59',{source:'keyboard',inspect:false});
  await h.node('[data-reset-announcement]').dispatch('click');await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),[]);assert.equal(requests.length,0);assert.match(h.actionPanel(),/data-announce-search/);
  assert.equal(h.node('[data-announce-query]').focused,true);
  h.S.duel.prompt={...h.S.duel.prompt,id:'next-declaration'};assert.match(h.actionPanel(),/data-announce-search/);
  assert.equal(h.S.duelAnnounceSearch.prompt,'next-declaration');assert.equal(h.S.duelAnnounceSearch.query,'');
});

test('declaration search retains native regex, exact IDs, series names and the 40-card overflow limit',()=>{
  const prompt=announcement();
  assert.equal(nativeDuelAnnouncementChoices(prompt).length,40);
  assert.deepEqual(nativeDuelAnnouncementChoices(prompt,'青眼').map(action=>action.id),['59']);
  assert.deepEqual(nativeDuelAnnouncementChoices(prompt,'１０００５９').map(action=>action.id),['59']);
  assert.deepEqual(nativeDuelAnnouncementChoices(prompt,'候选卡 (58|59)$').map(action=>action.id),['58','59']);
  assert.equal(nativeDuelAnnouncementChoices(prompt,'[invalid').length,0);
  assert.equal(nativeDuelAnnouncementChoices({...prompt,actions:prompt.actions.slice(0,49)}).length,49);
  const cards=[{id:'spell',label:'青眼',card:{code:1,type:2}},{id:'level-4',label:'青眼的同伴',card:{code:2,type:1,level:4}},{id:'level-8',label:'青眼白龙',card:{code:3,type:1,level:8}}];
  assert.deepEqual(nativeDuelAnnouncementChoices({actions:cards},'青眼').map(action=>action.id),['spell','level-8','level-4'],'the exact card name precedes native type/level ordering');
  const categories=[{id:'low-id',label:'同参数卡 A',category:8,card:{code:1,type:1,level:4,atk:1000,attribute:16,race:1}},
    {id:'low-category',label:'同参数卡 B',category:2,card:{code:2,type:1,level:4,atk:1000,attribute:16,race:1}},
    {id:'card-category',label:'同参数卡 C',card:{code:3,type:1,level:4,atk:1000,attribute:16,race:1,category:4}}];
  assert.deepEqual(nativeDuelAnnouncementChoices({actions:categories}).map(action=>action.id),['low-category','card-category','low-id'],'native category ordering precedes card ID and accepts the declaration-only action field');
});

test('live counter words preserve native type, insertion order and unsigned ushort quantities',()=>{
  assert.deepEqual(nativeDuelCardCounters({counters:[(3<<16)|0x1,(65535<<16)|0x1002,0x3]}),[{type:1,count:3},{type:0x1002,count:65535}]);
  assert.deepEqual(nativeDuelCardCounters(null),[]);
});

test('the card reader keeps the inspected instance through a simultaneous swap and refreshes its live counters',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),first=h.S.duel.players[0].zones.monster[0],second=h.S.duel.players[0].zones.monster[1];
  first.counters=[(3<<16)|1,(2<<16)|0x1002];second.counters=[(7<<16)|1];
  await h.inspectSceneCard(base.code,false,first);
  assert.match(h.node('#native-card-info').innerHTML,/指示物 1 ×3 · 指示物 1002 ×2/);
  h.S.duel.events=[{id:1,type:'swap',native_message:55,moves:[{from:{player:0,location:4,sequence:0},to:{player:0,location:4,sequence:1}},{from:{player:0,location:4,sequence:1},to:{player:0,location:4,sequence:0}}]}];
  h.S.duel.players[0].zones.monster=[{...second,sequence:0},{...first,sequence:1}];h.context.refreshDuelInspector();
  assert.equal(h.S.duelInspector.ref.sequence,1);assert.match(h.node('#native-card-info').innerHTML,/指示物 1 ×3 · 指示物 1002 ×2/);
  h.S.duel.players[0].zones.monster[1].counters=[];h.context.refreshDuelInspector();
  assert.doesNotMatch(h.node('#native-card-info').innerHTML,/data-live-counters/);assert.equal(h.S.cards.get(base.code).counters,undefined);
});

function materialPrompt(target,values,exact=true) {
  return {kind:23,target,exact,min:exact?1:0,max:values.length,mandatory:[],actions:values.map((pair,index)=>({id:String(index),card:nativeCard(0,4,index),values:pair}))};
}

test('sum confirmation and candidate reachability reject native signed integer overflow while retaining valid alternative materials',()=>{
  const exact=materialPrompt(2147483600,[[2147483600,0],[1073741800,0],[1073741800,0]]);
  assert.equal(nativeDuelSelectionStatus(exact,['0']).valid,false);assert.equal(nativeDuelSelectionStatus(exact,['1','2']).valid,true);
  assert.deepEqual(nativeDuelSelectableActionIds(exact),['1','2']);assert.deepEqual(nativeDuelSelectableActionIds(exact,['1']),['1','2']);
  const threshold=materialPrompt(1600000000,[[1500000000,0],[1500000000,0],[1600000000,0]],false);
  assert.equal(nativeDuelSelectionStatus(threshold,['0','1']).valid,false);assert.equal(nativeDuelSelectionStatus(threshold,['2']).valid,true);
  assert.equal(nativeDuelSelectionStatus(materialPrompt(1,[[0,2]],false),['0']).valid,true);
  assert.equal(nativeDuelSelectionStatus(materialPrompt(0,[[0,2]],false),[]).valid,true);
  assert.equal(nativeDuelSelectionStatus(materialPrompt(0xffffffff,[[1,0]],true),['0']).valid,false);
});

test('material confirmations include mandatory cards in the native 64-byte response capacity',()=>{
  const prompt=materialPrompt(64,Array.from({length:64},()=>[1,0]));prompt.min=64;
  assert.equal(nativeDuelSelectionStatus(prompt,prompt.actions.map(action=>action.id)).valid,false);assert.deepEqual(nativeDuelSelectableActionIds(prompt),[]);
  const mandatory={...materialPrompt(64,Array.from({length:63},()=>[1,0])),min:63,mandatory:[{values:[1,0]}]};
  assert.equal(nativeDuelSelectionStatus(mandatory,mandatory.actions.map(action=>action.id)).valid,false);assert.deepEqual(nativeDuelSelectableActionIds(mandatory),[]);
  const legal={...mandatory,min:62,target:63};assert.equal(nativeDuelSelectionStatus(legal,legal.actions.slice(0,62).map(action=>action.id)).valid,true);
});

test('field exact sum cannot click the overflowing singleton and sends the valid two-material response once',async()=>{
  const h=harness(),requests=[];humanDuel(h,materialPrompt(2147483600,[[2147483600,0],[1073741800,0],[1073741800,0]]));h.S.fieldView=true;
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('0',{inspect:false});assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('1',{inspect:false});assert.deepEqual(copy(h.S.choices),['1']);assert.equal(requests.length,0);
  h.chooseDuelAction('2',{inspect:false});await settleDuelUI();assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['1','2']}]);
});

test('overflowing threshold materials cannot enable confirm and a valid threshold choice remains explicitly confirmable',async()=>{
  const h=harness(),requests=[];humanDuel(h,materialPrompt(1600000000,[[1500000000,0],[1500000000,0],[1600000000,0]],false));
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('0',{inspect:false});h.chooseDuelAction('1',{inspect:false});h.confirmDuelActions();await settleDuelUI();
  assert.equal(requests.length,0);assert.match(h.actionPanel(),/data-submit-actions disabled/);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();await settleDuelUI();assert.equal(requests.length,0);
  h.S.choices=[];h.chooseDuelAction('2',{inspect:false});assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);assert.equal(requests.length,0);
  h.confirmDuelActions();await settleDuelUI();assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['2']}]);
});

test('a native special summon pile confirms its first response for the selected card without an effect-choice popup',async()=>{
  const h=harness(),requests=[],card=nativeCard(0,64,0);
  humanDuel(h,{kind:11,min:1,max:1,actions:[{id:'special-0',kind:'special',card},{id:'special-1',kind:'special',card}]});
  h.S.contextRef={player:0,location:64,zone:'extra'};h.S.contextActions=['special-0','special-1'];h.openDuelContextChoice('special');
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  assert.deepEqual(copy(h.S.choices),['special-0']);assert.equal(requests.length,0);h.confirmDuelActions();await settleDuelUI();
  assert.equal(h.S.chainEffectActions,null);assert.deepEqual(requests,[{prompt_id:'human-p1',action_ids:['special-0']}]);
});
