/** Native returnAction means cancel, reset, FieldView or Finish by prompt. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

function cancelFixture(prompt) {
  const h=harness(),calls=[];
  humanDuel(h,prompt);
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('updateActionPanel',h.updateActionPanel);
  h.override('api',async(_path,_method,body)=>{
    calls.push(copy(body));
    return {...copy(h.S.duel),revision:2,prompt:null};
  });
  // The shared harness creates selector nodes on demand. A native cancel
  // lookup must find only controls actually rendered for the current state.
  h.node('#action-panel').querySelector=selectors=>{
    const markup=h.actionPanel();
    for(const selector of selectors.split(',').map(value=>value.trim())) {
      const attribute=selector.match(/^\[([\w-]+)\]$/)?.[1];
      if(!attribute)continue;
      const tag=markup.match(new RegExp(`<button\\b[^>]*\\b${attribute}\\b[^>]*>`))?.[0];
      if(!tag)continue;
      const node=h.node(selector);
      node.disabled=/\bdisabled\b/.test(tag);
      if(attribute==='data-skip-duel-action')node.dataset.skipDuelAction=tag.match(/data-skip-duel-action="([^"]+)"/)?.[1];
      return node;
    }
    return null;
  };
  h.bindDuelActions();
  return {h,calls};
}

test('native cancellation uses the exact optional card, effect-yes/no or chain-pass response',async()=>{
  const card=nativeCard(),cases=[
    {kind:15,min:1,max:2,cancelable:true,actions:[{id:'pick',card},{id:'cancel',kind:'cancel'}],expected:'cancel'},
    {kind:12,min:1,max:1,actions:[{id:'yes',kind:'yes',card},{id:'no',kind:'no'}],expected:'no'},
    {kind:16,min:1,max:1,actions:[{id:'effect',kind:'activate',card},{id:'pass',kind:'pass'}],expected:'pass'},
  ];
  for(const {expected,...prompt} of cases) {
    const {h,calls}=cancelFixture(prompt);
    await h.context.cancelDuelPrompt();
    await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[expected]}]);
  }
});

test('a non-cancelable popup folds and returns on native cancel without submitting',async()=>{
  const {h,calls}=cancelFixture({kind:15,min:1,max:2,cancelable:false,
    actions:[0,1].map(sequence=>({id:`pick-${sequence}`,card:nativeCard(0,2,sequence)}))});
  h.chooseDuelAction('pick-0');
  await h.context.cancelDuelPrompt();
  assert.equal(h.S.popupFieldHidden,true);
  assert.deepEqual(copy(h.S.choices),['pick-0']);
  await h.context.cancelDuelPrompt();
  assert.equal(h.S.popupFieldHidden,false);
  assert.deepEqual(copy(h.S.choices),['pick-0']);
  assert.equal(calls.length,0);
});

test('native counter cancellation resets local distribution and leaves the engine prompt pending',async()=>{
  const {h,calls}=cancelFixture({kind:22,min:3,max:3,allow_duplicates:true,
    actions:[0,1].map(sequence=>({id:`counter-${sequence}`,card:nativeCard(0,4,sequence),capacity:2}))});
  h.S.fieldView=true;
  h.chooseDuelAction('counter-0');
  h.chooseDuelAction('counter-1');
  assert.deepEqual(copy(h.S.choices),['counter-0','counter-1']);
  await h.context.cancelDuelPrompt();
  assert.deepEqual(copy(h.S.choices),[]);
  assert.equal(h.S.duel.prompt.id,'human-p1');
  assert.equal(calls.length,0);
});

test('native cancel finishes a card reveal without answering its pending rule prompt',async()=>{
  const {h,calls}=cancelFixture({kind:13,min:1,max:1,actions:[{id:'yes',kind:'yes'}]});
  h.S.duelConfirmEvent={id:10,type:'confirm',cards:[{card:nativeCard(1,2,0)}]};
  await h.context.cancelDuelPrompt();
  assert.equal(h.S.duelConfirmEvent,null);
  assert.equal(h.S.duel.prompt.id,'human-p1');
  assert.equal(calls.length,0);
});

test('native cancellation respects submission, AI-processing, modal and connection locks',async()=>{
  for(const lock of ['submitting','ai','modal','connection','hidden']) {
    const {h,calls}=cancelFixture({kind:15,min:1,max:2,cancelable:true,
      actions:[{id:'pick',card:nativeCard()},{id:'cancel',kind:'cancel'}]});
    if(lock==='submitting')h.S.actionSubmitting=true;
    else if(lock==='ai')h.S.aiBusy=true;
    else if(lock==='modal')h.node('#modal-root').children=[h.node('modal-content')];
    else if(lock==='connection')h.S.duelConnection='reconnecting';
    else h.node('#action-panel').hidden=true;
    await h.context.cancelDuelPrompt();
    await settleDuelUI();
    assert.equal(calls.length,0,lock);
    assert.equal(h.S.duel.prompt.id,'human-p1',lock);
  }
});

test('a confirmed chain card with multiple effects cannot pass or fold its effect choice',async()=>{
  for(const forced of [false,true]) {
    const card=nativeCard(),{h,calls}=cancelFixture({kind:16,min:1,max:1,forced,
      actions:[
        {id:'effect-0',kind:'activate',description:'第一效果',label:'第一效果',card},
        {id:'effect-1',kind:'activate',description:'第二效果',label:'第二效果',card},
        ...forced?[]:[{id:'pass',kind:'pass'}],
      ]});
    h.chooseDuelAction('effect-0',{source:'keyboard'});
    await h.confirmDuelActions();
    assert.deepEqual(copy(h.S.chainEffectActions),['effect-0','effect-1']);
    assert.doesNotMatch(h.actionPanel(),/data-skip-duel-action|data-view-field|data-return-selection/);
    await h.context.cancelDuelPrompt();
    assert.deepEqual(copy(h.S.chainEffectActions),['effect-0','effect-1']);
    assert.equal(h.S.popupFieldHidden,false);
    assert.equal(calls.length,0);
  }
});
