/** A known card name does not identify the object occupying a shuffled GPS. */
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assert,copy,harness,dynamicInspectorDuel} from './helpers/client-harness.mjs';

test('a real hand shuffle cannot attach the reader to a different same-name monster after its summon',async()=>{
  const python=String.raw`
import json
from tests.web.python.test_native_board_state import NativeBoardStateTests
t=NativeBoardStateTests();t.setUpClass();t.setUp()
cards='''local cs={}
for i=0,2 do cs[i+1]=Debug.AddCard(89631139,0,0,LOCATION_HAND,i,POS_FACEDOWN) end
local a=Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(a)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 Duel.ShuffleHand(tp)
 Duel.SpecialSummon(cs[3],0,tp,tp,false,false,POS_FACEUP_ATTACK)
 local x=Effect.CreateEffect(cs[3])
 x:SetType(EFFECT_TYPE_SINGLE)
 x:SetCode(EFFECT_UPDATE_ATTACK)
 x:SetValue(1700)
 cs[3]:RegisterEffect(x)
 Duel.SelectOption(tp,1,2)
end)
a:RegisterEffect(e)
'''
try:
 with t.scenario(cards) as (room,initial):
  final=t.respond(room,initial,kind='activate',code=46986414)
  assert final['prompt']['kind']==18
  final=t.engine.respond(room,'player',final['prompt']['id'],[final['prompt']['actions'][0]['id']])
  move=next(event for event in final['events'] if event['type']=='move')
  assert move['from']['sequence']==1, 'the third original card must occupy the second original card GPS'
  print(json.dumps({'initial':initial,'final':final,'base':t.catalog.card(89631139)}))
finally:t.tearDown()
`;
  const result=spawnSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:4*1024*1024,
  });
  assert.equal(result.status,0,result.stderr);
  const {initial,final,base}=JSON.parse(result.stdout),h=harness(),info=h.node('#native-card-info');
  h.S.user={id:'player'};h.S.duel=initial;h.S.cards.set(base.code,base);
  await h.inspectSceneCard(base.code,false,initial.players[0].zones.hand[1]);
  assert.equal(h.S.duelInspector.ref.sequence,1);
  h.S.duel=final;h.context.refreshDuelInspector();
  assert.ok(final.events.some(event=>event.type==='shuffle_hand'));
  assert.equal(final.players[0].zones.monster.find(card=>card.code===base.code).atk,4700);
  assert.equal(h.S.duelInspector.ref,null);
  assert.match(info.innerHTML,/data-live-stat="atk">3000/);
  assert.doesNotMatch(info.innerHTML,/4700/);
  // An explicit click establishes the newly visible monster's own identity.
  await h.inspectSceneCard(base.code,false,final.players[0].zones.monster.find(card=>card.code===base.code));
  assert.match(info.innerHTML,/data-live-stat="atk">4700/);
});

for(const [type,location] of [['shuffle_deck',1],['shuffle_hand',2],['shuffle_extra',64]])
  test(`${type} releases a hidden same-name identity before later field movement`,async()=>{
    const h=harness(),base=dynamicInspectorDuel(h),zone={1:'deck',2:'hand',64:'extra'}[location];
    h.S.duel.players[0].zones[zone]=[{...base,player:0,location,sequence:0,position:8}];
    await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones[zone][0]);
    h.S.duel.events=[{id:1,type,player:0,count:1},{id:2,type:'move',from:{player:0,location,sequence:0},to:{player:0,location:4,sequence:0},to_position:1}];
    h.S.duel.players[0].zones[zone]=[];h.context.refreshDuelInspector();
    assert.equal(h.S.duelInspector.ref,null);
    assert.doesNotMatch(h.node('#native-card-info').innerHTML,/3700/);
  });

test('another player shuffle and a face-up extra card shuffle preserve a known identity',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h);
  h.S.duel.players[0].zones.extra=[{...base,player:0,location:64,sequence:0,position:1}];
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.extra[0]);
  h.S.duel.events=[{id:1,type:'shuffle_extra',player:1,count:1},{id:2,type:'shuffle_extra',player:0,count:1},
    {id:3,type:'move',from:{player:0,location:64,sequence:0},to:{player:0,location:4,sequence:0},to_position:1}];
  h.S.duel.players[0].zones.extra=[];h.context.refreshDuelInspector();
  assert.deepEqual(copy(h.S.duelInspector.ref),{player:0,location:4,sequence:0});
  assert.match(h.node('#native-card-info').innerHTML,/data-live-stat="atk">3700/);
});

test('a hidden set shuffle never regains identity from a later same-name move or public shuffle',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),from={player:0,location:4,sequence:0},to={player:0,location:4,sequence:1};
  await h.inspectSceneCard(base.code,false,{...base,...from,position:1});
  h.S.duel.events=[{id:1,type:'shuffle_set',moves:[{from,to:null}]},
    {id:2,type:'shuffle_set',moves:[{from,to}]},
    {id:3,type:'position',at:to,position:1}];
  h.context.refreshDuelInspector();assert.equal(h.S.duelInspector.ref,null);
  assert.doesNotMatch(h.node('#native-card-info').innerHTML,/1200|3700/);
});

test('a public set shuffle moves the exact reading and leaves unrelated slots attached',async()=>{
  for(const involved of [true,false]){
    const h=harness(),base=dynamicInspectorDuel(h),from={player:0,location:4,sequence:0},to={player:0,location:4,sequence:1};
    await h.inspectSceneCard(base.code,false,{...base,...from,position:1});
    h.S.duel.events=[{id:1,type:'shuffle_set',moves:[{from:involved?from:{...from,player:1},to}]}];
    h.context.refreshDuelInspector();
    assert.equal(h.S.duelInspector.ref.sequence,involved?1:0);
    assert.match(h.node('#native-card-info').innerHTML,new RegExp(`data-live-stat="atk">${involved?1200:3700}`));
  }
});

test('a deck/grave swap releases affected pile identities while leaving field readers attached',async()=>{
  for(const location of [1,16,64,4]){
    const h=harness(),base=dynamicInspectorDuel(h),zone={1:'deck',16:'grave',64:'extra',4:'monster'}[location];
    if(location!==4)h.S.duel.players[0].zones[zone]=[{...base,player:0,location,sequence:0,position:1}];
    await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones[zone][0]);
    h.S.duel.events=[{id:1,type:'swap_deck_grave',player:0}];h.context.refreshDuelInspector();
    assert.equal(h.S.duelInspector.ref===null,location!==4);
  }
});
