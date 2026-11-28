import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,humanDuel,nativeCard,copy,settleDuelUI} from './helpers/client-harness.mjs';

function fixture(actions) {
  const h=harness(),requests=[];
  humanDuel(h,{kind:16,title:'结束阶段开始时，请选择效果发动。',caption:'是否发动效果？',
    forced:true,cancelable:false,min:1,max:1,actions});
  h.override('api',async(path,method,body)=>{
    requests.push({path,method,body:copy(body)});
    return {...copy(h.S.duel),revision:2,prompt:null};
  });
  return {h,requests};
}

test('a sole mandatory chain asks for activation and confirmation without an optional response',async()=>{
  const card={...nativeCard(0,16,0),code:59822133,name:'青眼精灵龙'},
    {h,requests}=fixture([{id:'required',kind:'activate',forced:true,label:'必须发动',card}]);
  const initial=h.actionPanel();
  assert.match(initial,/结束阶段开始时，必发效果：请选择效果发动。/);
  assert.doesNotMatch(initial,/是否发动|是否连锁|data-skip-duel-action/);
  assert.match(initial,/data-cancel-actions disabled>不可取消/);
  assert.match(initial,/data-submit-actions disabled[^>]*>确认发动/);
  for(const mode of ['no','smart','all']){h.S.chainTiming=mode;h.maybeAutoChain();}
  await settleDuelUI();assert.deepEqual(requests,[],'MDPro3 keeps the same required card confirmation in every timing mode');
  await h.chooseDuelAction('required',{clickedAt:1000});await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),['required']);assert.deepEqual(requests,[]);
  assert.match(h.actionPanel(),/data-submit-actions\s*>确认发动/);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();await settleDuelUI();
  assert.deepEqual(requests[0].body,{prompt_id:'human-p1',action_ids:['required']});
});

test('multiple mandatory cards retain the chosen exact response rather than skipping their order choice',async()=>{
  const actions=[0,1].map(sequence=>({id:`required-${sequence}`,kind:'activate',forced:true,
    label:`必发 ${sequence}`,card:nativeCard(0,16,sequence)})),{h,requests}=fixture(actions);
  assert.match(h.actionPanel(),/data-action-id="required-0"/);
  assert.match(h.actionPanel(),/data-action-id="required-1"/);
  h.S.chainTiming='no';h.maybeAutoChain();await settleDuelUI();assert.deepEqual(requests,[]);
  h.chooseDuelAction('required-1',{clickedAt:1000});await settleDuelUI();
  assert.deepEqual(requests,[]);await h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests[0].body,{prompt_id:'human-p1',action_ids:['required-1']});
});

test('one mandatory card with several effects confirms the card then exposes exact effect IDs',async()=>{
  const card=nativeCard(0,16,0),actions=[0,1].map(index=>({id:`effect-${index}`,kind:'activate',forced:true,
    description:`发动效果 ${index}`,label:`必发效果 ${index}`,card})),{h,requests}=fixture(actions);
  assert.match(h.actionPanel(),/data-action-id="effect-0"/);assert.doesNotMatch(h.actionPanel(),/data-action-id="effect-1"/);
  h.chooseDuelAction('effect-0',{clickedAt:1000});await settleDuelUI();await h.confirmDuelActions();await settleDuelUI();
  assert.deepEqual(requests,[]);
  assert.match(h.actionPanel(),/必发效果：选择要发动的效果。/);
  assert.match(h.actionPanel(),/data-action-id="effect-1"/);
  assert.doesNotMatch(h.actionPanel(),/data-cancel-actions|data-skip-duel-action|是否发动/);
  await h.chooseDuelAction('effect-1');await settleDuelUI();
  assert.deepEqual(requests[0].body,{prompt_id:'human-p1',action_ids:['effect-1']});
});

test('mandatory per-effect flags disable stale optional pass controls without hiding native field view',()=>{
  const {h}=fixture([{id:'required',kind:'activate',forced:true,label:'必须发动',card:nativeCard()},
    {id:'stale-pass',kind:'pass',label:'不发动连锁'}]);
  h.S.duel.prompt.forced=false;h.S.duel.prompt.cancelable=true;
  const html=h.actionPanel();
  assert.match(html,/必发效果/);assert.match(html,/data-view-field/);
  assert.match(html,/data-cancel-actions disabled>不可取消/);
  assert.doesNotMatch(html,/data-skip-duel-action|data-action-id="stale-pass"/);
});
