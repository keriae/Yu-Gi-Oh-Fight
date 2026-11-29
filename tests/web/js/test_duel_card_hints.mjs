/** CardHint belongs to a physical duel card, never its catalog cache. */
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assert,copy,harness,dynamicInspectorDuel,duelOverlayDOM} from './helpers/client-harness.mjs';

const code=43711255,base={code,name:'禁止令',type:0x20002,desc:'宣言1个卡名。'};
const recorded=value=>[{type:2,value,text:`卡片记录：${value===89631139?'青眼白龙':'黑魔术师'}`}];
function setup({spectator=false}={}) {
  const h=harness();dynamicInspectorDuel(h);h.S.cards.set(code,base);
  h.S.duel.spectator=spectator;
  h.S.duel.players[0].zones.spell=[{...base,player:0,location:8,sequence:0,position:5,card_hints:recorded(89631139)},
    {...base,player:0,location:8,sequence:1,position:5,card_hints:recorded(46986414)}];
  h.override('loadDuelInspector',h.context.loadDuelInspector);
  return h;
}

for(const spectator of [false,true])test(`CardHint is displayed for the selected copy and follows its updates (spectator=${spectator})`,async()=>{
  const h=setup({spectator}),cards=h.S.duel.players[0].zones.spell,info=h.node('#native-card-info');
  await h.inspectSceneCard(code,false,cards[0]);assert.match(info.innerHTML,/卡片记录：青眼白龙/);
  await h.inspectSceneCard(code,false,cards[1]);assert.match(info.innerHTML,/卡片记录：黑魔术师/);assert.doesNotMatch(info.innerHTML,/卡片记录：青眼白龙/);
  info.scrollTop=123;
  cards[1].card_hints=[{type:1,value:3,text:'数字记录：3'},{type:6,value:1,text:'<额外记录> *2',count:2}];
  h.context.refreshDuelInspector();assert.match(info.innerHTML,/数字记录：3/);assert.match(info.innerHTML,/&lt;额外记录&gt; \*2/);assert.equal(info.scrollTop,123);
  delete cards[1].card_hints;h.context.refreshDuelInspector();assert.doesNotMatch(info.innerHTML,/data-card-hints|数字记录：3|卡片记录：/);
  assert.equal(h.S.cards.get(code).card_hints,undefined,'records never enter the static card cache');
});

test('an inspector unbound by a hidden shuffle cannot borrow another copy CardHint',async()=>{
  const h=setup(),info=h.node('#native-card-info');
  h.S.duel.players[0].zones.hand=[{...base,player:0,location:2,sequence:0,position:1,card_hints:recorded(89631139)}];
  await h.inspectSceneCard(code,false,h.S.duel.players[0].zones.hand[0]);assert.match(info.innerHTML,/青眼白龙/);
  h.S.duel.players[0].zones.hand[0].card_hints=recorded(46986414);
  h.S.duel.events=[{id:1,type:'shuffle_hand',player:0}];h.context.refreshDuelInspector();
  assert.equal(h.S.duelInspector.ref,null);assert.doesNotMatch(info.innerHTML,/data-card-hints|卡片记录：/);
});

test('replay card dialogs retain instance records without changing catalog reads',async()=>{
  const h=harness(),ui=duelOverlayDOM(h),shown=[];
  h.S.route='replays';h.S.cards.set(code,base);
  h.override('modal',(_title,html)=>shown.push(html));
  await h.showCard(code,{...base,card_hints:recorded(89631139)});
  assert.match(shown.at(-1),/卡片记录：青眼白龙/);assert.equal(h.S.cards.get(code).card_hints,undefined);
  await h.showCard(code,{...base,card_hints:recorded(46986414)});assert.match(shown.at(-1),/卡片记录：黑魔术师/);
  await h.showCard(code);assert.doesNotMatch(shown.at(-1),/data-card-hints/);
  await h.showCard(code,{code:89631139,card_hints:recorded(46986414)});assert.doesNotMatch(shown.at(-1),/data-card-hints/);
  void ui;
});

test('a material record follows its index and detach without borrowing its host or another copy',async()=>{
  const h=setup(),info=h.node('#native-card-info'),host=h.S.duel.players[0].zones.monster[0];
  host.materials=[code,code];host.material_hints=[{index:0,card_hints:recorded(89631139)},{index:1,card_hints:recorded(46986414)}];
  await h.inspectSceneCard(code,false,{code,player:0,location:0x84,sequence:0,value:1});
  assert.match(info.innerHTML,/卡片记录：黑魔术师/);assert.doesNotMatch(info.innerHTML,/卡片记录：青眼白龙/);
  host.materials.shift();host.material_hints=[{index:0,card_hints:recorded(46986414)}];
  h.S.duel.events=[{id:1,type:'move',from:{player:0,location:4,sequence:0},from_overlay:true,from_position:0,to:{player:0,location:16,sequence:0},to_position:1}];
  h.context.refreshDuelInspector();assert.equal(h.S.duelInspector.ref.material_index,0);assert.match(info.innerHTML,/卡片记录：黑魔术师/);
  host.materials=[];delete host.material_hints;
  h.S.duel.players[0].zones.grave=[{...base,location:16,sequence:0,position:1}];
  h.S.duel.events.push({id:2,type:'move',from:{player:0,location:4,sequence:0},from_overlay:true,from_position:0,to:{player:0,location:16,sequence:0},to_position:1});
  h.context.refreshDuelInspector();assert.deepEqual(copy(h.S.duelInspector.ref),{player:0,location:16,sequence:0});assert.doesNotMatch(info.innerHTML,/data-card-hints/);
});

test('a revealed material candidate has its own records even while its host remains concealed',async()=>{
  const h=setup(),candidate={code,player:1,location:0x84,sequence:0,value:1,card_hints:recorded(46986414)};
  h.S.duel.players[1].zones.monster=[{code:0,location:4,sequence:0,position:8}];
  h.S.duel.prompt={id:'pick-material',actions:[{id:'1',card:candidate}]};
  await h.inspectSceneCard(code,false,candidate);assert.match(h.node('#native-card-info').innerHTML,/卡片记录：黑魔术师/);
  h.S.duel.prompt=null;h.context.refreshDuelInspector();assert.equal(h.S.duelInspector.ref,null);assert.doesNotMatch(h.node('#native-card-info').innerHTML,/data-card-hints/);
});

test('unmodified 禁止令 wire records reach the shipping live, spectator and replay card readers',async()=>{
  const python=String.raw`
import json
from unittest.mock import patch
from tests.web.python.test_native_card_hints import NativeCardHintTests
from services.game.protocol import frames
case=NativeCardHintTests('test_unmodified_prohibition_retains_declared_card_in_live_watch_recovery_and_replay')
case.setUpClass();case.setUp()
try:
 recorded=[]
 native_step=case.engine.core.step
 def trace(pointer):
  status,wire=native_step(pointer)
  recorded.extend(frames(wire))
  recorded.extend(case.engine.core.query_packets(pointer))
  return status,wire
 with patch.object(case.engine.core,'step',side_effect=trace):
  room,state=case.scenario('''Debug.AddCard(43711255,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_HAND,1,POS_FACEDOWN)
''')
  state=case.respond(room,state,kind='activate',code=43711255)
  state=case.respond(room,state,identifier='0')
  state=case.respond(room,state,code=89631139)
  state=case.pass_chains(room,state)
 print(json.dumps({'live':state,'watch':case.engine.spectator_snapshot(room),'replay':case.replay(recorded)}))
finally:case.doCleanups()
`;
  const snapshots=JSON.parse(execFileSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',timeout:30000,
  }));
  for(const key of ['live','watch']) {
    const h=setup({spectator:key==='watch'});h.S.duel=copy(snapshots[key]);
    const card=h.S.duel.players[0].zones.spell.find(card=>card.code===code);
    assert.equal(card.card_hints[0].value,89631139);
    await h.inspectSceneCard(code,false,card);
    assert.match(h.node('#native-card-info').innerHTML,/卡片记录：青眼白龙/);
    assert.equal(h.S.cards.get(code).card_hints,undefined);
  }
  const h=harness(),shown=[];duelOverlayDOM(h);h.S.route='replays';h.S.cards.set(code,base);
  h.override('modal',(_title,html)=>shown.push(html));
  await h.showCard(code,snapshots.replay.players[0].zones.spell.find(card=>card.code===code));
  assert.match(shown.at(-1),/卡片记录：青眼白龙/);
});
