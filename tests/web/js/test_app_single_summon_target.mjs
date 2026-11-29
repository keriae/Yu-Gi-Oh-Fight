/** Idle pile summon targets may be preselected; the command still needs consent. */
import test from 'node:test';
import {assert,copy,harness,humanDuel,nativeCard,settleDuelUI} from './helpers/client-harness.mjs';

const locations={extra:64,grave:16,deck:1,banished:32};

function fixture(zone='extra',actions=null) {
  const h=harness(),card=nativeCard(0,locations[zone],0);
  humanDuel(h,{kind:11,actions:actions||[{id:'native-special-47',kind:'special',label:'特殊召唤',card}]});
  h.S.duel.mode='match';h.S.duel.players[1].ai=false;
  h.S.duelResourcesPreparing=false;h.S.duelResourceError='';
  return h;
}

function openPicker(h,zone='extra',kind='special') {
  h.selectSceneZone({player:0,zone,location:locations[zone],actions:h.S.duel.prompt.actions});
  h.openDuelContextChoice(kind);
}

function captureResponses(h,next=null) {
  const calls=[];
  h.override('api',async(path,method,body)=>{
    assert.equal(path,`/api/duels/${h.S.duel.id}/respond`);assert.equal(method,'POST');
    calls.push(copy(body));
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,
      prompt:next?next(calls.length):null};
  });
  return calls;
}

function cleanup(h) {h.S.route='home';h.stopDuelPoll();}

for(const zone of Object.keys(locations))test(`sole ${zone} summon target is preselected without replying until confirmation`,async()=>{
  const h=fixture(zone),calls=captureResponses(h);
  try {
    openPicker(h,zone);h.maybeAutoChain();await settleDuelUI();
    assert.deepEqual(copy(h.S.choices),['native-special-47']);assert.deepEqual(calls,[]);
    assert.equal(h.S.duel.prompt.kind,11);assert.equal(h.S.duel.prompt.id,'human-p1');
    assert.match(h.actionPanel(),/data-action-id="native-special-47" class="selected"/);
    assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
    await h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-special-47']}]);
    assert.equal(h.S.contextCardKind,null);
  } finally {cleanup(h);}
});

test('multiple responses for the sole physical summon card preselect its first native response',async()=>{
  const card=nativeCard(0,64,0),h=fixture('extra',[
    {id:'first-native-procedure',kind:'special',label:'特殊召唤方式甲',card},
    {id:'second-native-procedure',kind:'special',label:'特殊召唤方式乙',card},
  ]),calls=captureResponses(h);
  try {
    openPicker(h);await settleDuelUI();
    assert.equal((h.actionPanel().match(/data-action-id=/g)||[]).length,1);
    assert.deepEqual(copy(h.S.choices),['first-native-procedure']);assert.deepEqual(calls,[]);
    await h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['first-native-procedure']}]);
    assert.equal(h.S.chainEffectActions,null);
  } finally {cleanup(h);}
});

test('different summon cards and distinct copies of the same code require a manual target choice',async()=>{
  for(const sameCode of [false,true]) {
    const first=nativeCard(0,64,0),second={...nativeCard(0,64,1),code:sameCode?first.code:46986414},
      h=fixture('extra',[{id:'first',kind:'special',card:first},{id:'second',kind:'special',card:second}]),
      calls=captureResponses(h);
    try {
      openPicker(h);h.maybeAutoChain();await settleDuelUI();
      assert.deepEqual(copy(h.S.choices),[]);assert.deepEqual(calls,[]);
      assert.equal((h.actionPanel().match(/data-action-id=/g)||[]).length,2);
      assert.match(h.actionPanel(),/data-submit-actions disabled/);
      h.chooseDuelAction('second',{source:'keyboard',inspect:false});await settleDuelUI();
      assert.deepEqual(copy(h.S.choices),['second']);assert.deepEqual(calls,[]);
      await h.confirmDuelActions();await settleDuelUI();
      assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['second']}]);
    } finally {cleanup(h);}
  }
});

test('a sole activation card is not preselected in any pile',async()=>{
  for(const zone of Object.keys(locations)) {
    const h=fixture(zone,[{id:'activate',kind:'activate',card:nativeCard(0,locations[zone],0)}]),
      calls=captureResponses(h);
    try {
      openPicker(h,zone,'activate');h.maybeAutoChain();await settleDuelUI();
      assert.deepEqual(copy(h.S.choices),[]);assert.deepEqual(calls,[]);
      assert.match(h.actionPanel(),/data-submit-actions disabled/);
    } finally {cleanup(h);}
  }
});

test('summon preselection counts only the selected command kind and changing commands clears it',async()=>{
  const card=nativeCard(0,64,0),h=fixture('extra',[
    {id:'special',kind:'special',card},{id:'effect-a',kind:'activate',card},
    {id:'effect-b',kind:'activate',card:nativeCard(0,64,1)},
  ]),calls=captureResponses(h);
  try {
    openPicker(h);assert.deepEqual(copy(h.S.choices),['special']);assert.deepEqual(calls,[]);
    h.openDuelContextChoice('activate');await settleDuelUI();
    assert.deepEqual(copy(h.S.choices),[]);assert.deepEqual(calls,[]);
    assert.doesNotMatch(h.actionPanel(),/data-action-id="special"/);
    assert.match(h.actionPanel(),/data-submit-actions disabled/);
  } finally {cleanup(h);}
});

test('canceling the preselected summon clears local state and never submits it',async()=>{
  const h=fixture(),calls=captureResponses(h);
  try {
    openPicker(h);h.bindDuelActions();
    await h.node('[data-close-duel-context]').click();await settleDuelUI();
    assert.deepEqual(calls,[]);assert.deepEqual(copy(h.S.choices),[]);
    assert.equal(h.S.contextCardKind,null);assert.equal(h.S.contextActions,null);
    assert.equal(h.S.actionOpen,false);
    openPicker(h);assert.deepEqual(copy(h.S.choices),['native-special-47']);assert.deepEqual(calls,[]);
  } finally {cleanup(h);}
});

test('default preselection is not a prior pointer click that can accidentally double-confirm',async()=>{
  const h=fixture(),calls=captureResponses(h);
  try {
    h.S.duelSelectionClick={room:h.S.duel.id,epoch:h.S.duelEpoch,prompt:'human-p1',
      id:'native-special-47',time:1000,source:'pointer'};
    openPicker(h);
    h.chooseDuelAction('native-special-47',{clickedAt:1100,source:'pointer',inspect:false});
    await settleDuelUI();assert.deepEqual(calls,[]);assert.deepEqual(copy(h.S.choices),[]);
    h.chooseDuelAction('native-special-47',{clickedAt:1200,source:'keyboard',inspect:false});
    await settleDuelUI();assert.deepEqual(calls,[]);assert.deepEqual(copy(h.S.choices),['native-special-47']);
    await h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-special-47']}]);
  } finally {cleanup(h);}
});

test('a late confirm handler cannot submit a newer preselected target, even with a reused prompt ID',async()=>{
  for(const reusePromptId of [false,true]) {
    const h=fixture(),calls=captureResponses(h);
    try {
      openPicker(h);h.bindDuelActions();const oldConfirm=h.node('[data-submit-actions]');
      const prompt={...copy(h.S.duel.prompt),id:reusePromptId?'human-p1':'next-prompt',
        actions:[{id:'new-native-special',kind:'special',card:nativeCard(0,64,1)}]};
      h.applyState({...copy(h.S.duel),revision:2,prompt});openPicker(h);
      assert.deepEqual(copy(h.S.choices),['new-native-special']);
      await oldConfirm.click();await settleDuelUI();assert.deepEqual(calls,[]);
      await h.confirmDuelActions();await settleDuelUI();
      assert.deepEqual(calls,[{prompt_id:prompt.id,action_ids:['new-native-special']}]);
    } finally {cleanup(h);}
  }
});

const locks=[
  ['another submission',h=>{h.S.actionSubmitting=true;return()=>{h.S.actionSubmitting=false;};}],
  ['an AI decision',h=>{h.S.aiBusy=true;return()=>{h.S.aiBusy=false;};}],
  ['a presentation',h=>{h.setScene({pendingPresentationDuration:200});return()=>h.setScene({pendingPresentationDuration:0});}],
  ['resource preparation',h=>{h.S.duelResourcesPreparing=true;return()=>{h.S.duelResourcesPreparing=false;};}],
  ['a disconnected transport',h=>{h.S.duelConnection='reconnecting';return()=>{h.S.duelConnection='connected';};}],
];
for(const [name,lock] of locks)test(`preselection does not bypass ${name} when confirming a summon`,async()=>{
  const h=fixture(),calls=captureResponses(h);
  try {
    openPicker(h);const unlock=lock(h);
    await h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(calls,[]);assert.deepEqual(copy(h.S.choices),['native-special-47']);
    unlock();await h.confirmDuelActions();await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-special-47']}]);
  } finally {cleanup(h);}
});

test('a busy action menu cannot preselect its summon target before opening the picker',async()=>{
  const h=fixture(),calls=captureResponses(h);
  try {
    h.selectSceneZone({player:0,zone:'extra',location:64,actions:h.S.duel.prompt.actions});
    h.S.actionSubmitting=true;h.openDuelContextChoice('special');
    assert.deepEqual(copy(h.S.choices),[]);assert.equal(h.S.contextCardKind,null);assert.deepEqual(calls,[]);
    h.S.actionSubmitting=false;h.openDuelContextChoice('special');
    assert.deepEqual(copy(h.S.choices),['native-special-47']);assert.deepEqual(calls,[]);
  } finally {cleanup(h);}
});

test('confirming the sole target leaves position and placement prompts for separate manual choices',async()=>{
  const h=fixture(),base={player:'A',controller:'A',min:1,max:1},
    position={...base,id:'choose-position',kind:19,actions:[
      {id:'attack-position',kind:'position',position:1,label:'攻击表示'},
      {id:'defense-position',kind:'position',position:4,label:'守备表示'},
    ]},place={...base,id:'choose-place',kind:18,actions:[
      {id:'place-left',player:0,location:4,sequence:0},
      {id:'place-right',player:0,location:4,sequence:2},
    ]},calls=captureResponses(h,count=>count===1?position:count===2?place:null);
  try {
    openPicker(h);await h.confirmDuelActions();await settleDuelUI();h.maybeAutoChain();await settleDuelUI();
    assert.equal(h.S.duel.prompt.kind,19);assert.deepEqual(copy(h.S.choices),[]);
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-special-47']}]);
    await h.chooseDuelAction('defense-position');await settleDuelUI();
    assert.equal(h.S.duel.prompt.kind,18);assert.deepEqual(copy(h.S.choices),[]);assert.equal(calls.length,2);
    h.selectSceneZone({player:0,zone:'monster',location:4,sequence:2});await settleDuelUI();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-special-47']},
      {prompt_id:'choose-position',action_ids:['defense-position']},
      {prompt_id:'choose-place',action_ids:['place-right']}]);
  } finally {cleanup(h);}
});
