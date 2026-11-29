/** MDPro3 chooses directly on the field unless a candidate is off the field. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

const fieldCards=(count=3)=>Array.from({length:count},(_,sequence)=>({
  id:`card-${sequence}`,kind:'select',label:`场上卡片 ${sequence}`,card:nativeCard(0,4,sequence),
}));

function incomingPrompt(prompt) {
  const h=harness(),calls=[];
  humanDuel(h);
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  h.applyState({...copy(h.S.duel),revision:2,prompt:{
    id:'native-field',player:'A',controller:'A',title:'请选择卡片',min:1,max:2,...prompt,
  }});
  return {h,calls};
}

test('incoming field card, tribute, counter, sum and iterative prompts default to direct field selection',()=>{
  const actions=fieldCards(2),prompts=[
    {kind:15,actions},
    {kind:20,tribute_min:2,actions:actions.map(action=>({...action,release_value:1}))},
    {kind:22,min:2,max:2,allow_duplicates:true,actions:actions.map(action=>({...action,capacity:2}))},
    {kind:23,target:5,exact:true,actions:actions.map((action,index)=>({...action,values:[index?3:2,0]}))},
    {kind:26,max:1,finishable:false,actions},
  ];
  for(const prompt of prompts) {
    const {h}=incomingPrompt(prompt);
    assert.equal(h.S.fieldView,true,`native message ${prompt.kind}`);
    h.updateActionPanel();
    assert.equal(h.node('#action-panel').dataset.mode,'field-select');
    assert.doesNotMatch(h.actionPanel(),/data-action-id="card-[01]"|card-image/);
  }
});

test('reopening a duel restores the native field default for its current selection prompt',async()=>{
  for(const location of [4,0x84]) {
    const actions=fieldCards(2);actions[1].card.location=location;
    const {h}=incomingPrompt({kind:15,min:1,max:2,actions});
    h.override('startDuelPoll',()=>{});
    const current=copy(h.S.duel);
    h.S.fieldView=false;h.S.choices=['card-0'];
    await h.openDuel(current.id,current);
    assert.equal(h.S.fieldView,location===4);
    assert.deepEqual(copy(h.S.choices),[]);
    h.applyState({...copy(h.S.duel),revision:3},{resourcesReady:true});
    assert.equal(h.S.fieldView,location===4,'same-prompt refresh keeps the restored mode');
  }
});

test('optional empty card selection still offers an enabled confirmation and sends zero cards',async()=>{
  for(const max of [0,1])for(const cancelable of [false,true]) {
    const {h,calls}=incomingPrompt({kind:15,min:0,max,cancelable,
      actions:cancelable?[{id:'cancel',kind:'cancel',label:'取消'}]:[]});
    const html=h.actionPanel();
    assert.match(html,/data-submit-actions/);
    assert.doesNotMatch(html,/data-submit-actions[^>]*disabled/);
    h.bindDuelActions();
    await h.node('[data-submit-actions]').click();
    await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:[]}]);
  }
});

test('field selections permit explicit partial confirmation and automatically send at the maximum',async()=>{
  for(const count of [1,2]) {
    const {h,calls}=incomingPrompt({kind:15,min:1,max:2,actions:fieldCards()});
    assert.doesNotMatch(h.actionPanel(),/data-submit-actions/,'no confirm before the minimum');
    await h.selectSceneCard(h.S.duel.prompt.actions[0].card,{player:0,location:4,sequence:0,zone:'monster'});
    assert.deepEqual(copy(h.S.choices),['card-0']);
    assert.equal(calls.length,0);
    assert.match(h.actionPanel(),/data-submit-actions/);
    if(count===1)await h.confirmDuelActions();
    else await h.selectSceneCard(h.S.duel.prompt.actions[2].card,{player:0,location:4,sequence:2,zone:'monster'});
    await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:count===1?['card-0']:['card-0','card-2']}]);
  }
});

test('exact field sum automatically sends a valid combination while overflow sums wait for confirmation',async()=>{
  for(const exact of [true,false]) {
    const actions=[1,4,6].map((value,sequence)=>({
      id:`value-${value}`,kind:'select',label:`素材值 ${value}`,card:nativeCard(0,4,sequence),values:[value,0],
    }));
    const {h,calls}=incomingPrompt({kind:23,min:1,max:2,target:5,exact,actions});
    if(exact) {
      h.chooseDuelAction('value-6');
      assert.deepEqual(copy(h.S.choices),[],'an unreachable exact material remains unselectable');
    }
    h.chooseDuelAction('value-1');
    assert.equal(calls.length,0);
    await h.chooseDuelAction('value-4');
    await settleDuelUI();
    if(!exact) {
      assert.equal(calls.length,0,'reaching an overflow threshold does not auto-send');
      assert.match(h.actionPanel(),/data-submit-actions/);
      await h.confirmDuelActions();
    }
    assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:['value-1','value-4']}]);
  }
});

test('field tribute values and repeated counter picks use their native completion thresholds',async()=>{
  const tribute=incomingPrompt({kind:20,min:1,max:2,tribute_min:2,actions:fieldCards().map((action,index)=>({...action,release_value:index===0?2:1}))});
  tribute.h.chooseDuelAction('card-0');
  assert.equal(tribute.calls.length,0,'two release values in one card allow partial confirmation');
  assert.match(tribute.h.actionPanel(),/data-submit-actions/);
  await tribute.h.confirmDuelActions();
  assert.deepEqual(tribute.calls,[{prompt_id:'native-field',action_ids:['card-0']}]);

  const counter=incomingPrompt({kind:22,min:3,max:3,allow_duplicates:true,
    actions:fieldCards(2).map((action,index)=>({...action,capacity:index?2:1}))});
  counter.h.chooseDuelAction('card-0');
  counter.h.chooseDuelAction('card-1');
  assert.equal(counter.calls.length,0);
  await counter.h.chooseDuelAction('card-1');
  await settleDuelUI();
  assert.deepEqual(counter.calls,[{prompt_id:'native-field',action_ids:['card-0','card-1','card-1']}]);
});

test('mandatory field sum materials remain highlighted and only optional material IDs are submitted',async()=>{
  const mandatory={...nativeCard(0,4,0),values:[2,0]},optional={id:'optional',label:'可选素材',card:nativeCard(0,4,1),values:[3,0]},
    {h,calls}=incomingPrompt({kind:23,min:1,max:1,target:5,exact:true,mandatory:[mandatory],actions:[optional]}),highlights=[];
  h.override('duelScene',{setSelection:refs=>highlights.push(copy(refs))});
  h.updateActionPanel();
  assert.equal(h.S.fieldView,true);
  assert.deepEqual(highlights.at(-1),[mandatory]);
  await h.chooseDuelAction('optional');
  await settleDuelUI();
  assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:['optional']}]);

  const mixed=incomingPrompt({kind:23,min:1,max:1,target:5,exact:true,
    mandatory:[{...mandatory,location:0x84}],actions:[optional]});
  assert.equal(mixed.h.S.fieldView,false,'an overlay mandatory material keeps the entire selection in the popup');
});

test('finishable iterative field prompts finish through the exact engine sentinel and new picks submit one card',async()=>{
  for(const finish of [true,false]) {
    const {h,calls}=incomingPrompt({kind:26,min:1,max:1,cancelable:true,can_cancel:false,finishable:true,
      actions:[...fieldCards(1),{id:'finish',kind:'cancel',label:'完成选择'}]});
    assert.match(h.actionPanel(),/data-submit-actions/);
    assert.doesNotMatch(h.actionPanel(),/data-skip-duel-action/,'finishable field choices hide the separate cancel action');
    if(finish)await h.confirmDuelActions();
    else await h.chooseDuelAction('card-0');
    await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:[finish?'finish':'card-0']}]);
  }
});

test('mixed and overlay candidates keep the popup and folding it does not enable field auto-submission',async()=>{
  for(const location of [2,0x84]) {
    const actions=fieldCards(2);actions[1].card.location=location;
    const {h,calls}=incomingPrompt({kind:15,min:1,max:1,actions});
    assert.equal(h.S.fieldView,false);
    h.updateActionPanel();
    assert.equal(h.node('#action-panel').dataset.mode,'selection');
    h.bindDuelActions();
    await h.node('[data-view-field]').click();
    assert.equal(h.S.popupFieldHidden,true);
    assert.equal(h.S.fieldView,false);
    await h.selectSceneCard(actions[0].card,{player:0,location:4,sequence:0,zone:'monster'});
    assert.deepEqual(copy(h.S.choices),['card-0']);
    assert.equal(calls.length,0,'folding a popup does not change its response workflow');
    h.bindDuelActions();
    await h.node('[data-return-selection]').click();
    assert.equal(h.S.popupFieldHidden,false);
    await h.confirmDuelActions();
    assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:['card-0']}]);
  }
});

test('refreshing the same prompt preserves field or candidate mode and its pending choices',()=>{
  for(const fieldView of [true,false]) {
    const {h}=incomingPrompt({kind:15,min:1,max:2,actions:fieldCards()});
    h.S.fieldView=fieldView;
    h.chooseDuelAction('card-0');
    assert.deepEqual(copy(h.S.choices),['card-0']);
    h.applyState({...copy(h.S.duel),revision:3});
    assert.equal(h.S.fieldView,fieldView);
    assert.deepEqual(copy(h.S.choices),['card-0']);
    h.applyState({...copy(h.S.duel),revision:4,prompt:{...copy(h.S.duel.prompt),id:'new-field-prompt'}});
    assert.equal(h.S.fieldView,true,'the next field prompt receives its own native default');
    assert.deepEqual(copy(h.S.choices),[]);
  }
});

test('viewing candidate cards and returning to the field preserve choices without submitting',async()=>{
  const {h,calls}=incomingPrompt({kind:15,min:1,max:2,actions:fieldCards()});
  h.override('updateActionPanel',h.updateActionPanel);
  h.chooseDuelAction('card-0');
  h.updateActionPanel();
  assert.match(h.actionPanel(),/data-view-candidates/);
  h.bindDuelActions();
  await h.node('[data-view-candidates]').click();
  assert.equal(h.S.fieldView,false);
  assert.equal(h.S.popupFieldHidden,false);
  assert.equal(h.node('#action-panel').dataset.mode,'selection');
  assert.deepEqual(copy(h.S.choices),['card-0']);
  assert.match(h.actionPanel(),/data-select-on-field/);
  h.chooseDuelAction('card-2',{source:'keyboard'});
  assert.deepEqual(copy(h.S.choices),['card-0','card-2']);
  assert.equal(calls.length,0,'the candidate popup still requires confirmation at the maximum');
  h.applyState({...copy(h.S.duel),revision:3});
  assert.equal(h.S.fieldView,false,'a prompt refresh keeps the user in the candidate popup');
  h.bindDuelActions();
  await h.node('[data-select-on-field]').click();
  assert.equal(h.S.fieldView,true);
  assert.deepEqual(copy(h.S.choices),['card-0','card-2']);
  assert.equal(calls.length,0,'returning to the field is a view change');
  await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'native-field',action_ids:['card-0','card-2']}]);
});

test('paused AI field selections retain their resume control and manual field choices',()=>{
  const {h}=incomingPrompt({kind:15,min:1,max:2,actions:fieldCards()});
  h.S.duel.players[0].ai=true;
  h.S.duel.ai_routes={A:'server'};
  h.S.duel.ai_status={autoplay:true,paused:true,route:'server'};
  h.S.aiPaused=true;
  const html=h.actionPanel();
  assert.equal(h.S.fieldView,true);
  assert.match(html,/data-ai-pause>继续 AI/);
  assert.match(html,/data-view-candidates/);
  assert.doesNotMatch(html,/data-action-id="card-/);
});

test('field counter highlights exclude exhausted cards and a local reset restores their capacities',async()=>{
  const {h,calls}=incomingPrompt({kind:22,min:3,max:3,allow_duplicates:true,
    actions:fieldCards(2).map((action,index)=>({...action,capacity:index?2:1}))}),highlights=[];
  h.override('duelScene',{setSelection:(_refs,options)=>highlights.push(copy(options))});
  h.override('updateActionPanel',h.updateActionPanel);
  h.updateActionPanel();
  assert.deepEqual(highlights.at(-1).selectableActionIds,['card-0','card-1']);
  h.chooseDuelAction('card-0');
  assert.deepEqual(copy(h.S.choices),['card-0']);
  assert.deepEqual(highlights.at(-1).selectableActionIds,['card-1']);
  h.chooseDuelAction('card-0');
  assert.deepEqual(copy(h.S.choices),['card-0'],'an exhausted counter card cannot be picked again');
  h.bindDuelActions();
  await h.node('[data-reset-actions]').click();
  assert.deepEqual(copy(h.S.choices),[]);
  assert.deepEqual(highlights.at(-1).selectableActionIds,['card-0','card-1']);
  assert.equal(calls.length,0,'resetting counter distribution never submits a native cancellation');
});
