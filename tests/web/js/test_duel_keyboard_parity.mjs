/** OcgCore hotkeys retain browser text entry and DOM focus navigation. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

function keyEvent(key,options={}) {
  return {key,defaultPrevented:false,repeat:false,ctrlKey:false,metaKey:false,altKey:false,
    target:{tagName:'BUTTON',closest:()=>null},
    preventDefault(){this.defaultPrevented=true;},...options};
}

test('Escape from a focused popup button, search input or editable content reaches native cancellation',()=>{
  for(const target of [
    {tagName:'BUTTON',closest:()=>null},
    {tagName:'INPUT',closest:()=>({tagName:'INPUT'})},
    {tagName:'SPAN',isContentEditable:true,closest:()=>({isContentEditable:true})},
  ]) {
    const h=harness();humanDuel(h);let cancellations=0;
    h.override('cancelDuelPrompt',()=>cancellations++);
    const event=keyEvent('Escape',{target});
    assert.equal(h.context.handleDuelKey(event),true);
    assert.equal(cancellations,1);
    assert.equal(event.defaultPrevented,true);
  }
});

test('a canvas-handled Escape and modified, repeated, modal or non-duel events do not cancel again',()=>{
  for(const blocked of ['handled','ctrl','meta','alt','repeat','modal','route']) {
    const h=harness();humanDuel(h);let cancellations=0;
    h.override('cancelDuelPrompt',()=>cancellations++);
    const event=keyEvent('Escape');
    if(blocked==='handled')event.defaultPrevented=true;
    else if(blocked==='repeat')event.repeat=true;
    else if(blocked==='modal')h.node('#modal-root').firstChild=h.node('modal-content');
    else if(blocked==='route')h.S.route='home';
    else event[`${blocked}Key`]=true;
    assert.equal(h.context.handleDuelKey(event),false,blocked);
    assert.equal(cancellations,0,blocked);
    assert.equal(event.defaultPrevented,blocked==='handled',blocked);
  }
});

test('native A, S and D choose all, no and smart chain timing and update the HUD',()=>{
  for(const [key,timing] of [['a','all'],['A','all'],['s','no'],['d','smart']]) {
    const h=harness(),updates=[];humanDuel(h);let checks=0;
    h.override('duelControls',{update:value=>updates.push(copy(value))});
    h.override('maybeAutoChain',()=>checks++);
    const event=keyEvent(key);
    assert.equal(h.context.handleDuelKey(event),true);
    assert.equal(h.S.chainTiming,timing);
    assert.deepEqual(updates,[{chainTiming:timing}]);
    assert.equal(checks,1);
    assert.equal(event.defaultPrevented,true);
  }
});

test('the No timing hotkey submits only an engine-issued optional pass and preserves mandatory chains',async()=>{
  for(const scenario of ['optional','mandatory','missing-pass']) {
    const h=harness(),calls=[],card=nativeCard();
    humanDuel(h,{kind:16,forced:scenario==='mandatory',min:1,max:1,special_count:1,
      actions:[{id:'effect',kind:'activate',card},...scenario==='optional'?[{id:'native-pass',kind:'pass'}]:[]]});
    h.S.chainTiming='all';
    h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
    const event=keyEvent('s');
    assert.equal(h.context.handleDuelKey(event),true);
    await settleDuelUI();
    assert.equal(h.S.chainTiming,'no');
    assert.deepEqual(calls,scenario==='optional'?[{prompt_id:'human-p1',action_ids:['native-pass']}]:[]);
    if(scenario!=='optional')assert.equal(h.S.duel.prompt.id,'human-p1');
  }
});

test('typing A, S or D in editable controls leaves chain timing unchanged',()=>{
  for(const key of ['a','s','d'])for(const tagName of ['INPUT','TEXTAREA','SELECT','SPAN']) {
    const h=harness();humanDuel(h);let changes=0;
    h.S.chainTiming='all';
    h.override('duelControls',{update:()=>changes++});
    h.override('maybeAutoChain',()=>changes++);
    const target=tagName==='SPAN'?{tagName,isContentEditable:true,closest:()=>({isContentEditable:true})}
      :{tagName,closest:()=>({tagName})};
    const event=keyEvent(key,{target});
    assert.equal(h.context.handleDuelKey(event),false);
    assert.equal(h.S.chainTiming,'all');
    assert.equal(changes,0);
    assert.equal(event.defaultPrevented,false);
  }
});

test('timing hotkeys do not change spectator or finished-duel timing',()=>{
  for(const state of ['spectator','finished']) {
    const h=harness();humanDuel(h);h.S.chainTiming='all';
    if(state==='spectator')h.S.duel.spectator=true;
    else h.S.duel.status='finished';
    const event=keyEvent('s');
    assert.equal(h.context.handleDuelKey(event),false);
    assert.equal(h.S.chainTiming,'all');
    assert.equal(event.defaultPrevented,false);
  }
});

test('Tab toggles the log only from the scene canvas while DOM controls retain focus navigation',()=>{
  const h=harness(),canvas={tagName:'CANVAS',closest:()=>null};humanDuel(h);let logUpdates=0;
  h.override('duelScene',{canvas});
  h.override('updateDuelLog',()=>logUpdates++);
  h.S.duelLogOpen=false;
  for(const expected of [true,false]) {
    const event=keyEvent('Tab',{target:canvas});
    assert.equal(h.context.handleDuelKey(event),true);
    assert.equal(h.S.duelLogOpen,expected);
    assert.equal(event.defaultPrevented,true);
  }
  for(const target of [{tagName:'BUTTON',closest:()=>null},{tagName:'INPUT',closest:()=>({tagName:'INPUT'})}]) {
    const event=keyEvent('Tab',{target});
    assert.equal(h.context.handleDuelKey(event),false);
    assert.equal(event.defaultPrevented,false);
  }
  assert.equal(logUpdates,2);
});
