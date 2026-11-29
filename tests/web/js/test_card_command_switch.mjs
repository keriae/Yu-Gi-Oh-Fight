/** A clicked card and its command row must share one native instance, even
 * when that card has no legal command or old DOM/catalog work arrives late. */
import test from 'node:test';
import {assert,copy,harness as clientHarness,humanDuel,nativeCard,deferred,flushMicrotasks,settleDuelUI} from './helpers/client-harness.mjs';

function harness() {
  const h=clientHarness();h.override('updateActionPanel',h.updateActionPanel);return h;
}

const zone=card=>({...card,zone:card.location===2?'hand':'monster'});
const action=(id,kind,card)=>({id,kind,card,label:kind});

for(const clicked of [
  {...nativeCard(0,2,1),code:38517737,name:'白色灵龙'},
  {...nativeCard(0,2,1),code:0,name:'未知卡片'},
  nativeCard(1,2,1),
  nativeCard(0,2,1),
])test(`clicking a card with no legal command clears the previous menu (${clicked.player}/${clicked.code})`,async()=>{
  const h=harness(),first=nativeCard(0,2,0);
  humanDuel(h,{actions:[action('old-summon','summon',first),action('old-set','set',first)]});
  await h.selectSceneCard(first,zone(first),{x:500,y:600});
  assert.deepEqual(copy(h.S.contextActions),['old-summon','old-set']);
  assert.equal(h.S.actionOpen,true);
  await h.selectSceneCard(clicked,zone(clicked),{x:700,y:600});
  assert.equal(h.S.contextActions,null,'an inactive newly clicked card cannot retain old command IDs');
  assert.equal(h.S.contextRef,null);
  assert.equal(h.S.contextAnchor,null);
  assert.equal(h.S.actionOpen,false);
  assert.equal(h.node('#action-panel').hidden,true,'the previous command row is no longer shown');
});

test('switching to another legal same-code card resets old choices and uses only its own native responses',async()=>{
  const h=harness(),first=nativeCard(0,2,0),second=nativeCard(0,2,1);
  humanDuel(h,{actions:[action('first-effect','activate',first),action('second-summon','summon',second)]});
  await h.selectSceneCard(first,zone(first));
  h.S.choices=['first-effect'];h.S.duelSelectionClick={id:'first-effect'};
  await h.selectSceneCard(second,zone(second));
  assert.deepEqual(copy(h.S.contextActions),['second-summon']);
  assert.equal(h.S.contextRef.sequence,1);
  assert.deepEqual(copy(h.S.choices),[]);
  assert.equal(h.S.duelSelectionClick,null);
  assert.match(h.actionPanel(),/data-action-id="second-summon"/);
  assert.doesNotMatch(h.actionPanel(),/data-action-id="first-effect"/);
});

test('a late first-card reading cannot restore its menu after an inactive second card is clicked',async()=>{
  const h=harness(),first=nativeCard(),second={...nativeCard(0,2,1),code:38517737,name:'白色灵龙'},pending=deferred();
  humanDuel(h,{actions:[action('first-effect','activate',first)]});
  h.override('inspectSceneCard',h.inspectSceneCard);
  h.override('api',async path=>{
    if(path===`/api/cards/${first.code}`)return pending.promise;
    throw new Error('Unexpected request');
  });
  h.S.cards.set(second.code,{...second,type:0x21,desc:'第二张卡片的说明'});
  await h.selectSceneCard(first,zone(first));
  await h.selectSceneCard(second,zone(second));
  assert.equal(h.S.actionOpen,false);
  pending.resolve({...first,type:0x11,desc:'旧卡片的说明'});
  await flushMicrotasks();
  assert.equal(h.S.duelInspector.code,second.code);
  assert.equal(h.S.contextActions,null);assert.equal(h.S.actionOpen,false);
  assert.match(h.node('#native-card-info').innerHTML,/第二张卡片的说明/);
});

test('a queued command from another card cannot submit within the same prompt, while the new card command still can',async()=>{
  const h=harness(),first=nativeCard(),second={...nativeCard(0,2,1),code:38517737},calls=[];
  humanDuel(h,{actions:[action('first-summon','summon',first),action('second-effect','activate',second)]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  await h.selectSceneCard(first,zone(first));
  const old=h.node('old-card-command');old.dataset.actionId='first-summon';old.dataset.nativeCommand='summon';
  h.queryLists.set('[data-action-id]',[old]);h.bindDuelActions();const queued=old.onclick;
  await h.selectSceneCard(second,zone(second));
  await queued({detail:1});await settleDuelUI();
  assert.deepEqual(calls,[],'the old button must not submit its previous card response');
  assert.deepEqual(copy(h.S.contextActions),['second-effect']);
  const current=h.node('current-card-command');current.dataset.actionId='second-effect';current.dataset.nativeCommand='activate';
  h.queryLists.set('[data-action-id]',[current]);h.bindDuelActions();
  await current.click();await settleDuelUI();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['second-effect']}]);
});

test('clicking a noncandidate during a material selection preserves its selected cards and full picker',async()=>{
  const h=harness(),first=nativeCard(),other=nativeCard(0,2,1),noncandidate={...nativeCard(0,2,2),code:38517737};
  humanDuel(h,{kind:15,min:2,max:2,actions:[action('first','select',first),action('other','select',other)]});
  h.S.choices=['first'];h.updateActionPanel();
  await h.selectSceneCard(noncandidate,zone(noncandidate));
  assert.deepEqual(copy(h.S.choices),['first']);
  assert.equal(h.node('#action-panel').hidden,false);
  assert.match(h.actionPanel(),/data-action-id="first"/);assert.match(h.actionPanel(),/data-action-id="other"/);
});

test('an old grouped effect menu cannot act on the newly selected card in the same prompt',async()=>{
  const h=harness(),first=nativeCard(),second={...nativeCard(0,2,1),code:38517737},calls=[];
  humanDuel(h,{actions:[action('first-one','activate',first),action('first-two','activate',first),action('second','activate',second)]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  await h.selectSceneCard(first,zone(first));
  const old=h.node('old-grouped-effect');old.dataset.openContextChoice='activate';
  h.queryLists.set('[data-open-context-choice]',[old]);h.bindDuelActions();const queued=old.onclick;
  await h.selectSceneCard(second,zone(second));
  await queued({detail:1});await settleDuelUI();
  assert.deepEqual(calls,[],'the detached grouped button cannot trigger the current card');
  assert.deepEqual(copy(h.S.contextActions),['second']);assert.equal(h.S.contextCardKind,null);
});
