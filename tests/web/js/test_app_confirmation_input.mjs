import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard} from './helpers/client-harness.mjs';

function confirmationUI() {
  const h=harness();
  humanDuel(h,{kind:15,actions:[{id:'0',kind:'special',card:nativeCard(0,64,0)}]});
  h.S.duelConfirmEvent={id:9,type:'confirm',count:5,cards:Array.from({length:5},(_,sequence)=>({card:nativeCard(0,1,sequence)}))};
  h.override('updateActionPanel',h.updateActionPanel);
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('playDuelSound',()=>{});
  const panel=h.node('#action-panel');
  let markup='',renders=0;
  Object.defineProperty(panel,'innerHTML',{configurable:true,get:()=>markup,set:value=>{markup=value;renders++;}});
  return {...h,panel,renders:()=>renders};
}

test('confirming five revealed cards preserves the pressed controls through presentation ticks and newer core prompts',async()=>{
  const h=confirmationUI(),requests=[];
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return {...copy(h.S.duel),revision:3,prompt:null};});
  h.updateActionPanel();
  assert.equal(h.renders(),1);
  for(let tick=0;tick<3;tick++) {
    const entry=[...h.timers.entries()].find(([,timer])=>timer.delay===50);
    assert.ok(entry,'the confirmation continues holding the presentation queue');
    h.timers.delete(entry[0]);await entry[1].fn();
  }
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'next-exodia-prompt'}});
  h.updateActionPanel();
  assert.equal(h.renders(),1,'refreshing presentation or the core prompt must preserve a button between pointerdown and pointerup');
  assert.equal(h.duelPresentationBusy(),true);
  await h.node('[data-finish-confirmation]').click();
  assert.equal(h.S.duelConfirmEvent,null);
  assert.equal(requests.length,0,'Finish acknowledges the local reveal without answering the next core prompt');
  await h.chooseDuelAction('0');
  assert.deepEqual(requests,[{prompt_id:'next-exodia-prompt',action_ids:['0']}]);
});

test('field view redraws the confirmation controls while ordinary presentation refreshes preserve them',async()=>{
  const h=confirmationUI();h.updateActionPanel();
  await h.node('[data-view-field]').click();
  assert.equal(h.renders(),2);assert.equal(h.S.popupFieldHidden,true);
  h.updateActionPanel();assert.equal(h.renders(),2);
  await h.node('[data-return-selection]').click();
  assert.equal(h.renders(),3);assert.equal(h.S.popupFieldHidden,false);
  h.updateActionPanel();assert.equal(h.renders(),3);
  await h.node('[data-finish-confirmation]').click();assert.equal(h.S.duelConfirmEvent,null);
});

test('a detached Finish cannot dismiss a replacement confirmation that reuses its event number',async()=>{
  const h=confirmationUI();h.updateActionPanel();
  const oldFinish=h.node('[data-finish-confirmation]');
  const replacement=copy(h.S.duelConfirmEvent);h.S.duelConfirmEvent=replacement;
  await oldFinish.click();
  assert.equal(h.S.duelConfirmEvent,replacement,'confirmation handlers retain the actual reveal they displayed');
  h.updateActionPanel();assert.equal(h.renders(),2,'a new reveal must receive fresh controls');
  await h.node('[data-finish-confirmation]').click();assert.equal(h.S.duelConfirmEvent,null);
});
