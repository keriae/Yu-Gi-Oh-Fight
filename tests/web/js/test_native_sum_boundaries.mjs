/** Exercise real sum prompts through shipping browser clicks and the same
 * live native core, including a normal card's zero-level Xyz candidate. */
import test from 'node:test';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {assert,copy,harness,humanDuel,settleDuelUI,nativeCard} from './helpers/client-harness.mjs';
import {nativeDuelSelectableActionIds,nativeDuelSelectionStatus} from '../../../clients/web/duel-ui.js';

const python=String.raw`
import json,sys
from tests.web.python.test_native_board_state import NativeBoardStateTests
case=NativeBoardStateTests('test_counters_and_disabled_fields_survive_native_query_and_release')
case.setUpClass();case.setUp()
try:
 if sys.argv[1]=='official':
  code=39041729
  cards='''Debug.AddCard(39041729,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(85520851,0,0,LOCATION_HAND,1,POS_FACEDOWN)
Debug.AddCard(37265642,0,0,LOCATION_GRAVE,0,POS_FACEUP)
Debug.AddCard(37265642,0,0,LOCATION_GRAVE,1,POS_FACEUP)
Debug.AddCard(29669359,0,0,LOCATION_GRAVE,2,POS_FACEUP)
'''
 else:
  code=89631139
  cards='''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 local s=g:SelectWithSumGreater(tp,function(c)return 1 end,4294967295)
 Duel.Hint(HINT_NUMBER,tp,s:GetCount())
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
'''
 with case.scenario(cards) as (room,state):
  state=case.respond(room,state,kind='activate',code=code)
  for _ in range(10):
   if state['prompt']['kind']==23:break
   state=case.engine.respond(room,'player',state['prompt']['id'],state['prompt']['default_actions'])
  assert state['prompt']['kind']==23
  errors=len(case.engine.core.errors)
  print(json.dumps(state),flush=True)
  for line in sys.stdin:
   body=json.loads(line)
   state=case.engine.respond(room,'player',body['prompt_id'],body['action_ids'])
   assert len(case.engine.core.errors)==errors
   print(json.dumps(state),flush=True)
finally:case.tearDown()
`;

async function nativeBridge(kind) {
  const child=spawn(process.env.YGO_TEST_PYTHON||'python3',['-u','-c',python,kind],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),stdio:['pipe','pipe','pipe'],
  });
  let errors='';child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>errors+=chunk);
  child.once('error',error=>errors+=String(error));
  const closed=new Promise(resolve=>child.once('close',resolve));
  const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function read() {
    let timer;
    try {
      const line=await Promise.race([reader.next(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Native sum bridge timed out: '+errors)),10000);
      })]);
      assert.equal(line.done,false,errors||'Native sum bridge exited before returning a snapshot');
      return JSON.parse(line.value);
    } finally {clearTimeout(timer);}
  }
  async function close() {
    child.stdin.end();
    let timer;
    try {
      await Promise.race([closed,new Promise(resolve=>timer=setTimeout(resolve,1000))]);
      if(child.exitCode===null && child.signalCode===null)child.kill();
      await closed;
    } finally {clearTimeout(timer);}
  }
  try {
    const state=await read();
    return {state,send(body){child.stdin.write(JSON.stringify(body)+'\n');return read();},close};
  } catch(error) {await close();throw error;}
}

function browserFor(state,send) {
  const h=harness(),requests=[];humanDuel(h,state.prompt,state.id);
  h.S.user={id:'player',username:'Player'};h.S.duel=copy(state);
  let response;
  h.override('api',async(_path,_method,body)=>{
    requests.push(copy(body));response=send(body);return response;
  });
  function paint() {
    h.updateActionPanel();
    const html=h.actionPanel(),buttons=[];
    for(const match of html.matchAll(/<button\b([^>]*data-action-id="([^"]+)"[^>]*)>/g)) {
      const button=h.node(`[data-action-id="${match[2]}"]`);
      button.dataset.actionId=match[2];button.disabled=/\sdisabled(?:\s|$)/.test(match[1]);
      button.dataset.unselectable=match[1].includes('data-unselectable="true"')?'true':'';
      buttons.push(button);
    }
    h.queryLists.set('[data-action-id]',buttons);
    h.node('[data-submit-actions]').disabled=/<button\b[^>]*data-submit-actions[^>]*\sdisabled/.test(html);
    return html;
  }
  paint();h.bindDuelActions();
  return {h,requests,paint,async returned(){assert.ok(response,'The browser submitted to the live native core');const next=await response;await settleDuelUI();return next;}};
}

test('时空超越 can select its valid dinosaurs when an Xyz dinosaur contributes zero',async()=>{
  const native=await nativeBridge('official');
  try {
    const {prompt}=native.state;
    assert.equal(prompt.target,8);assert.equal(prompt.exact,true);
    assert.deepEqual(prompt.actions.map(action=>action.values),[[0,0],[4,0],[4,0]]);
    assert.equal(prompt.actions[0].card.code,29669359,'No.61 has rank but contributes level zero');
    const ui=browserFor(native.state,body=>native.send(body));
    assert.equal(ui.h.node('[data-action-id="0"]').dataset.unselectable,'true');
    assert.equal(ui.h.node('[data-action-id="1"]').dataset.unselectable,'');
    assert.equal(ui.h.node('[data-action-id="2"]').dataset.unselectable,'');
    await ui.h.node('[data-action-id="0"]').click();assert.deepEqual(copy(ui.h.S.choices),[]);
    await ui.h.node('[data-action-id="1"]').click();assert.deepEqual(copy(ui.h.S.choices),['1']);
    ui.paint();assert.equal(ui.h.node('[data-action-id="2"]').dataset.unselectable,'');
    await ui.h.node('[data-action-id="2"]').click();assert.deepEqual(copy(ui.h.S.choices),['1','2']);
    ui.paint();assert.equal(ui.h.node('[data-submit-actions]').disabled,false);
    await ui.h.node('[data-submit-actions]').click();const next=await ui.returned();
    assert.deepEqual(ui.requests,[{prompt_id:prompt.id,action_ids:['1','2']}]);
    assert.equal(next.prompt.kind,18,'The same native core proceeds to summon placement');
    assert.equal(next.status,'playing');
    assert.deepEqual(next.players[0].zones.banished.map(card=>card.code),[37265642,37265642]);
    assert.ok(next.players[0].zones.grave.some(card=>card.code===29669359),'The unselected Xyz dinosaur remains in the grave');
  } finally {await native.close();}
});

test('a signed native threshold permits an empty browser confirmation and advances the core',async()=>{
  const native=await nativeBridge('signed');
  try {
    const {prompt}=native.state;
    assert.equal(prompt.target,-1);assert.equal(prompt.exact,false);assert.deepEqual(prompt.default_actions,[]);
    const ui=browserFor(native.state,body=>native.send(body));
    assert.equal(ui.h.node('[data-submit-actions]').disabled,false);
    await ui.h.node('[data-submit-actions]').click();const next=await ui.returned();
    assert.deepEqual(ui.requests,[{prompt_id:prompt.id,action_ids:[]}]);
    assert.equal(next.prompt.kind,13);assert.ok(next.log.includes('宣言数字 · 0'));
  } finally {await native.close();}
});

const sum=(values,{mandatory=[],target=4,min=1,max=2,exact=true}={})=>({kind:23,target,min,max,exact,mandatory,
  actions:values.map((pair,index)=>({id:String(index),values:pair,card:nativeCard(0,4,index)}))});

test('zero optional values do not erase positive exact witnesses before and after a selection',()=>{
  const prompt=sum([[0,0],[2,0],[2,0],[3,0]]);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt),['1','2']);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['1']),['1','2']);
  assert.equal(nativeDuelSelectionStatus(prompt,['1','2']).valid,true);
  assert.equal(nativeDuelSelectionStatus(prompt,['0','1','2']).valid,false);
});

test('zero mandatory or selected exact materials remain invalid without trapping their removal',()=>{
  const prompt=sum([[0,0],[2,0],[2,0]]);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['0']),['0'],'An invalid selected card can still be deselected');
  assert.equal(nativeDuelSelectionStatus(prompt,['0']).valid,false);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt),['1','2'],'Removing zero restores the legal combination');
  const mandatory=sum([[2,0],[2,0]],{mandatory:[{values:[0,0]}]});
  assert.deepEqual(nativeDuelSelectableActionIds(mandatory),[]);
  assert.deepEqual(nativeDuelSelectableActionIds(mandatory,['0']),['0']);
  assert.equal(nativeDuelSelectionStatus(mandatory,['0','1']).valid,false);
});

test('signed and unsigned native threshold representations agree and out-of-range targets are rejected',()=>{
  for(const target of [-1,0xffffffff,-0x7ffffffe,0x80000002]) {
    const prompt=sum([[1,0]],{target,min:0,max:1,exact:false});
    assert.equal(nativeDuelSelectionStatus(prompt,[]).valid,true);
  }
  for(const target of [-0x80000000,0x80000000,-0x7fffffff,0x80000001,-0x80000001,0x100000000,1.5,NaN]) {
    assert.equal(nativeDuelSelectionStatus(sum([[1,0]],{target,min:0,max:1,exact:false}),[]).valid,false);
  }
  assert.equal(nativeDuelSelectionStatus(sum([[1,0]],{target:-1}),['0']).valid,false,'An exact sum still needs a positive target');
});
