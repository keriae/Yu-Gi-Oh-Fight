import test from 'node:test';
import {assert, copy, harness, humanDuel, settleDuelUI} from './helpers/client-harness.mjs';
import {nativeDuelSelectionStatus, nativeDuelSelectableActionIds} from '../../../clients/web/duel-ui.js';

const zone=(player,sequence)=>({player,location:4,sequence,zone:'monster'});
const action=(player,sequence)=>({...zone(player,sequence),id:`zone-${player}-${sequence}`,label:`区域 ${player}-${sequence}`});

for(const kind of [18,24])test(`native zone prompt ${kind} submits after selecting all required zones`,async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind,min:2,max:2,ordered:false,actions:[0,1,2].map(sequence=>action(0,sequence))});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.selectSceneZone(zone(0,0));await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),['zone-0-0']);assert.equal(calls.length,0);
  h.selectSceneZone(zone(0,0));await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),[]);assert.equal(calls.length,0);
  h.selectSceneZone(zone(0,1));h.selectSceneZone(zone(0,2));await settleDuelUI();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['zone-0-1','zone-0-2']}]);
  assert.equal(h.S.actionSubmitting,false);
});

test('optional native zones retain an explicit cancel action alongside field selection',async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind:18,min:1,max:1,cancelable:true,actions:[action(0,0),{id:'cancel-zone',kind:'cancel',label:'取消'}]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.updateActionPanel();
  assert.match(h.actionPanel(),/data-skip-duel-action="cancel-zone"/);
  h.node('[data-skip-duel-action]').dataset.skipDuelAction='cancel-zone';
  await h.node('[data-skip-duel-action]').click();await settleDuelUI();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['cancel-zone']}]);
});

test('mirrored extra monster zones cannot fill two required zone selections',()=>{
  const prompt={kind:24,min:2,max:2,actions:[action(0,5),action(1,6),action(0,6),action(1,5),action(0,0)]};
  assert.equal(nativeDuelSelectionStatus(prompt,['zone-0-5','zone-1-6']).valid,false);
  assert.equal(nativeDuelSelectionStatus(prompt,['zone-0-5','zone-0-6']).valid,true);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['zone-0-5']),['zone-0-5','zone-0-6','zone-1-5','zone-0-0']);
  const h=harness();humanDuel(h,prompt);
  h.selectSceneZone(zone(0,5));h.selectSceneZone(zone(1,6));
  assert.deepEqual(copy(h.S.choices),['zone-0-5']);
});

test('zone helpers retain distinct mask-only or ID-only actions without GPS metadata',()=>{
  const prompt={kind:18,min:2,max:2,actions:[
    {id:'own-extra',mask:1<<5},{id:'opponent-extra',mask:1<<22},
    {id:'own-main',mask:1<<1},{id:'other-extra',mask:1<<6},
  ]};
  assert.equal(nativeDuelSelectionStatus(prompt,['own-extra','own-main']).valid,true);
  assert.equal(nativeDuelSelectionStatus(prompt,['own-extra','opponent-extra']).valid,false);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['own-extra']),['own-extra','own-main','other-extra']);
  const opaque={kind:24,min:2,max:2,actions:[{id:'first'},{id:'second'},{id:'third'}]};
  assert.equal(nativeDuelSelectionStatus(opaque,['first','second']).valid,true);
  assert.deepEqual(nativeDuelSelectableActionIds(opaque,['first']),['first','second','third']);
});

test('a zero-minimum native tribute can be confirmed without selecting a monster',async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind:20,min:0,max:2,tribute_min:0,cancelable:false,actions:[{id:'tribute',release_value:1,card:{code:46986414,player:0,location:4,sequence:0}}]});
  h.S.fieldView=true;
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  h.updateActionPanel();
  assert.match(h.actionPanel(),/data-submit-actions/);
  assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
  await h.node('[data-submit-actions]').click();await settleDuelUI();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[]}]);
});
