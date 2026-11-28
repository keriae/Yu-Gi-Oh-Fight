/** A real Xyz procedure attaches materials before the host leaves Extra.
 * The overlay flag is authoritative even when its short GPS still says 64. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Quaternion,Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {nativeMovementEvents} from '../../../clients/web/duel-movement.js';
import {nativeSummonEventContext,nativeSummonLandingSpec} from '../../../clients/web/duel-native-motion.js';
import {harness} from './helpers/duel-scene-harness.mjs';

const python=String.raw`
import json,tempfile
from pathlib import Path
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from tests.web.python.resources import native_config,resource_config
catalog=Catalog(resource_config());engine=DuelEngine(native_config({'enforce_regulation':False}),catalog)
if not engine.available:raise RuntimeError(engine.error)
source='''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(63767246,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
for p=0,1 do
 for i=0,9 do Debug.AddCard(46986414,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
'''
try:
 with tempfile.TemporaryDirectory() as folder:
  path=Path(folder)/'xyz-materials.lua';path.write_text(source)
  key='test-xyz-material-destination';catalog._puzzle_sources[key]=path
  try:
   room=engine.create_puzzle({'id':'player','name':'Player'},key,_seed=42)
   initial=engine.snapshot(room,'player');state=initial
   action=next(a for a in state['prompt']['actions'] if a.get('kind')=='special' and a['card']['code']==63767246)
   state=engine.respond(room,'player',state['prompt']['id'],[action['id']]);selection=state
   assert state['prompt']['kind']==15
   materials=[a['id'] for a in state['prompt']['actions'] if a.get('card')]
   state=engine.respond(room,'player',state['prompt']['id'],materials);placement=state
   assert state['prompt']['kind']==18
   state=engine.respond(room,'player',state['prompt']['id'],[state['prompt']['actions'][0]['id']]);position=state
   assert state['prompt']['kind']==19
   action=next(a for a in state['prompt']['actions'] if a.get('position')==1)
   final=engine.respond(room,'player',state['prompt']['id'],[action['id']])
   assert engine.core.errors==[]
   print(json.dumps({'initial':initial,'selection':selection,'placement':placement,'position':position,'final':final}))
  finally:catalog._puzzle_sources.pop(key,None)
finally:engine.close()
`;

let coreFixture;
export function realXyzMaterialFixture() {
  if(coreFixture)return structuredClone(coreFixture);
  const run=spawnSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:8*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);
  coreFixture=JSON.parse(run.stdout);
  return structuredClone(coreFixture);
}

test('native rank-eight Xyz attaches material to an Extra-resident host before placement without moving material into the Extra deck',()=>{
  const result=realXyzMaterialFixture(),{initial,selection,placement,final}=result,
    materialEvents=placement.events.filter(event=>event.type==='move'&&event.to_overlay),
    uniqueEvents=[...new Map(final.events.map(event=>[event.id,event])).values()],
    host=final.players[0].zones.monster.find(card=>card.code===63767246);
  assert.equal(selection.prompt.min,2);assert.equal(selection.prompt.max,2);
  assert.equal(materialEvents.length,2);
  for(const [index,event] of materialEvents.entries()) {
    assert.deepEqual(event.from,{player:0,location:4,sequence:index});
    assert.deepEqual(event.to,{player:0,location:64,sequence:0});
    assert.equal(event.to_overlay,true,'location 64 names the host, not a material entering the ordinary Extra pile');
    assert.equal(event.to_position,index,'the fourth byte is the material index');
    assert.equal(event.reason&0x200008,0x200008);
    assert.equal(event.card.code,89631139);
  }
  assert.equal(placement.players[0].zones.extra.length,initial.players[0].zones.extra.length);
  assert.equal(placement.players[0].zones.monster.length,0,'the material source slots are vacated before choosing the host slot');
  assert.deepEqual(host.materials,[89631139,89631139]);
  assert.equal(final.players[0].zones.extra.length,0);
  const movedHost=uniqueEvents.find(event=>event.type==='move'&&!event.to_overlay&&event.card?.code===63767246);
  assert.ok(movedHost.id>materialEvents.at(-1).id);
  assert.equal(movedHost.from.location,64);assert.equal(movedHost.to.location,4);
  const movements=nativeMovementEvents(materialEvents,placement);
  assert.ok(movements.every(event=>event.to_overlay&&event.toCount===1),'overlay attachment never increments ordinary Extra-pile counts');
  const context={};let captured;
  for(const event of uniqueEvents)captured=nativeSummonEventContext(context,event,final)||captured;
  assert.equal(captured.materialCount,2);
  assert.equal(nativeSummonLandingSpec(host,'special',false,captured).family,'Xyz');
});

const materialCode=89631139,hostCode=63767246,
  cardRecords=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind))
    .map(object=>object.userData.record),
  xyzRoots=h=>h.objects(object=>object.userData.kind==='native-xyz-material');
function visible(object) {
  for(let node=object;node;node=node.parent)if(!node.visible)return false;
  return true;
}
function xyzSetup(viewer=0,defense=false) {
  const fixture=realXyzMaterialFixture(),h=harness({playerId:'observer'}),
    states=Object.fromEntries(Object.entries(fixture).map(([name,value])=>[name,{
      ...value,spectator:true,animations_enabled:true,board:{...value.board,viewer_side:viewer},
      events:value.events.filter(event=>event.type!=='phase'),
    }]));
  states.initial.events=[];
  // Exercise GameCard's native defense override with the same real core
  // attachment GPS/indexes. Core legality and ordering are tested above.
  if(defense) {
    states.initial.players[0].zones.monster[1].position=4;
    for(const state of Object.values(states))for(const event of state.events)
      if(event.to_overlay&&event.from.sequence===1)event.from_position=4;
  }
  h.scene.update(states.initial);
  for(const request of h.requests)request.finish();
  h.tick(1000);
  const records=cardRecords(h).filter(record=>record.card.code===materialCode)
    .sort((a,b)=>a.card.sequence-b.card.sequence),
    originals=records.map(record=>({record,position:record.group.position.clone(),
      rotation:record.group.quaternion.clone(),texture:record.material.map,cardPosition:record.card.position}));
  assert.equal(originals.length,2);
  return {h,states,originals};
}
function assertStationary(original,context) {
  const {record,position,rotation,texture,cardPosition}=original;
  assert.ok(record.group.position.distanceTo(position)<1e-8,`${context}: material stays at its field source`);
  assert.ok(record.group.quaternion.angleTo(rotation)<1e-7,`${context}: material preserves its original orientation`);
  assert.equal(record.material.map,texture,`${context}: source face never becomes an Extra-deck sleeve`);
  assert.equal(record.card.position,cardPosition,`${context}: material index never changes the source attack/defense position`);
  assert.equal(record.zone,'monster');assert.equal(record.card.location,4);
}

for(const viewer of [0,1])for(const defense of [false,true]) {
  test(`real Xyz materials keep field sources and independent native trails for viewer ${viewer}, ${defense?'mixed attack/defense':'attack'}`,()=>{
    const {h,states,originals}=xyzSetup(viewer,defense);
    try {
      h.scene.update(states.placement);
      for(const request of h.requests)if(!request.texture.image)request.finish();
      h.tick(0);
      const roots=xyzRoots(h).sort((a,b)=>a.userData.presentationEventId-b.userData.presentationEventId);
      const fronts=roots.map(()=>[]);
      assert.equal(roots.length,2,'each selected material owns a separate trail');
      for(const [index,original] of originals.entries()) {
        const {record,position}=original,root=roots[index],front=fronts[index];
        assert.ok(record.motion.xyzMaterial,'Extra-resident overlay uses the special Xyz material motion');
        assert.equal(record.motion.duration,200);
        assert.equal(record.motion.start,1000+index*200,'native MOVE waits200ms per material');
        assert.ok(record.motion.from.distanceTo(position)<1e-8);
        assert.ok(record.target.position.distanceTo(position)<1e-8,'never target the Extra pile or guess a future field slot');
        assertStationary(original,`material ${index} at start`);
        assert.equal(root.userData.cardCode,materialCode);
        assert.ok(root.position.distanceTo(position)<1e-8,'trail root is at the original monster slot');
        const angle=defense&&index===1?-Math.PI/2:viewer===0?0:Math.PI,
          expected=new Quaternion().setFromAxisAngle(new Vector3(0,1,0),angle);
        assert.ok(root.quaternion.angleTo(expected)<1e-7,'MDPro3 defense overrides world Y for both controllers');
        root.traverse(object=>{if(object.userData.kind==='native-pile-front')front.push(object);});
        assert.ok(front.length>0,'the original director contains the material front');
        assert.ok(front.every(mesh=>mesh.material.map===h.requests.find(request=>request.url===`/card-image/${materialCode}?width=352`).texture));
        assert.ok(record.motion.xyzMaterialCue.duration>200,'trail has its own lifetime beyond model removal');
      }
      assert.equal(originals[0].record.group.visible,false,'the active director replaces the original model');
      assert.equal(originals[1].record.group.visible,true,'the next material remains on its field while waiting');
      assert.equal(visible(roots[0]),true);assert.equal(visible(roots[1]),false);
      assert.ok(fronts[0].some(visible),'the active native director starts with the original front');
      assert.equal(h.scene.pendingPresentationDuration,400);
      h.tick(50);for(const original of originals)assertStationary(original,'50ms');
      h.tick(32);assert.ok(fronts[0].some(visible),'native front is still active before83ms');
      h.tick(2);assert.equal(fronts[0].some(visible),false,'native front ends at83.333ms while the trail continues');
      h.tick(115);for(const original of originals)assertStationary(original,'199ms');
      assert.ok(cardRecords(h).includes(originals[0].record));
      h.tick(1);
      assert.equal(cardRecords(h).includes(originals[0].record),false,'first material model releases at200ms');
      assert.ok(cardRecords(h).includes(originals[1].record));
      assert.equal(originals[1].record.group.visible,false,'second native director starts at200ms');
      assert.ok(roots[0].parent,'first trail continues independently after its source model releases');
      assert.equal(visible(roots[1]),true);
      assert.equal(h.scene.pendingPresentationDuration,200);
      h.tick(199);assertStationary(originals[1],'399ms');
      h.tick(1);
      assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false,'both source models release by400ms');
      assert.equal(h.scene.pendingPresentationDuration,0,'a lingering trail does not block placement selection');
      assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_SUMMON_XYZ_MATERIAL').length,2);
      h.tick(5000);
      assert.equal(xyzRoots(h).length,0,'each independent director releases after its authored lifetime');
      assert.equal(states.placement.players[0].zones.extra.length,1);
    } finally {h.scene.dispose();}
  });
}

for(const viewer of [0,1]) {
  test(`batched real Xyz host follows both stationary material messages for viewer ${viewer}`,()=>{
    const {h,states,originals}=xyzSetup(viewer);
    try {
      h.scene.update(states.final);h.tick(0);
      const host=cardRecords(h).find(record=>record.card.code===hostCode);
      assert.ok(host?.motion,'the Extra-resident host owns its normal summon motion');
      assert.equal(host.motion.start,1400,'host MOVE starts after both200ms material waits');
      assert.ok(host.motion.from.distanceTo(originals[0].position)>1,'host departure never aliases a consumed material field slot');
      for(const original of originals)assertStationary(original,'batched start');
      assert.equal(xyzRoots(h).length,2);
      h.tick(400);
      assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false);
      assert.ok(host.motion,'host summon begins after field materials disappear');
      h.tick(5000);
      assert.equal(xyzRoots(h).length,0);
      assert.equal(cardRecords(h).filter(record=>record.card.code===hostCode).length,1);
      assert.equal(host.motion,null);
      assert.ok(host.group.position.distanceTo(host.target.position)<1e-8);
      assert.deepEqual(host.card.materials,[materialCode,materialCode]);
      // The first frame after host arrival begins its independent landing
      // presentation. Material cleanup has already completed above.
      h.tick(1000);
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}

for(const mode of ['seek','disabled','disable in flight']) {
  test(`Xyz ${mode} commits authoritative overlay state and removes every transient source`,()=>{
    const {h,states}=xyzSetup();
    try {
      if(mode==='disable in flight') {h.scene.update(states.placement);h.tick(50);assert.equal(xyzRoots(h).length,2);}
      const next={...states.placement,animations_enabled:mode==='seek'};
      h.scene.update(next,mode==='seek'?{seek:true}:{});h.tick(0);
      assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false);
      assert.equal(xyzRoots(h).length,0);
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.deepEqual(next.players[0].zones.extra[0].materials,[materialCode,materialCode]);
    } finally {h.scene.dispose();}
  });
}

test('a late frame completes both real Xyz material waits and the following host without stale Extra movement',()=>{
  const {h,states}=xyzSetup();
  try {
    h.scene.update(states.final);h.tick(10000);
    assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(xyzRoots(h).length,0);
    const host=cardRecords(h).find(record=>record.card.code===hostCode);
    assert.ok(host);assert.equal(host.zone,'monster');assert.equal(host.motion,null);
    assert.ok(host.group.position.distanceTo(host.target.position)<1e-8);
    h.tick(1000);
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a material arriving in the monster zone earlier in the packet starts its Xyz trail on that field and never consumes the host',()=>{
  const {h,states}=xyzSetup(),base=structuredClone(states.initial),next=structuredClone(states.final),
    source=base.players[0].zones.monster.shift(),
    materialEvents=next.events.filter(event=>event.to_overlay),
    hostEvents=next.events.filter(event=>!event.to_overlay);
  base.players[0].zones.hand=[{...source,location:2,sequence:0,position:5}];
  h.scene.update(base,{seek:true});h.tick(0);
  next.events=[{id:4,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},
    from_position:5,to_position:1,from_public_hand:true,to_public_hand:false,reason:0x800,card:{...source,position:1}},
    ...materialEvents.map((event,index)=>({...event,id:5+index})),
    ...hostEvents.map((event,index)=>({...event,id:7+index}))];
  try {
    h.scene.update(next);h.tick(0);
    const ghost=cardRecords(h).find(record=>record.motion?.movementStep?.event.id===4),
      host=cardRecords(h).find(record=>record.card.code===hostCode);
    assert.ok(ghost,'the hand-to-field move owns its independent history');
    assert.equal(ghost.movementSteps.at(-1)?.event.id,5,'the overlay tail stays on the same source history');
    assert.equal(ghost.finalRecord,null,'an overlay history never takes ownership of the ordinary host model');
    assert.ok(host?.motion);assert.equal(host.motion.start,2200);
    const field=ghost.motion.target||ghost.target,fieldPosition=field.position.clone(),fieldRotation=field.quaternion.clone();
    h.tick(800);
    assert.equal(ghost.motion.movementStep.event.id,5);
    assert.ok(ghost.motion.xyzMaterial);
    assert.equal(ghost.motion.start,1800);
    assert.ok(ghost.motion.from.distanceTo(fieldPosition)<1e-8,'Xyz trail starts at the completed field destination');
    assert.ok(ghost.group.position.distanceTo(fieldPosition)<1e-8);
    assert.ok(ghost.group.quaternion.angleTo(fieldRotation)<1e-7);
    const root=xyzRoots(h).find(object=>object.userData.presentationEventId===5);
    assert.ok(root);assert.ok(root.position.distanceTo(fieldPosition)<1e-8);
    h.tick(100);
    assert.ok(ghost.group.position.distanceTo(fieldPosition)<1e-8,'the overlay tail stays on the field throughout its200ms wait');
    h.tick(100);
    assert.equal(cardRecords(h).includes(ghost),false,'overlay tail releases its source ghost at200ms');
    assert.ok(cardRecords(h).includes(host),'material cleanup preserves the separate summon host');
    assert.ok(root.parent,'the native trail outlives its completed source history');
    h.tick(10000);
    assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false);
    assert.equal(xyzRoots(h).length,0);
    assert.equal(cardRecords(h).filter(record=>record.card.code===hostCode).length,1);
    assert.equal(host.motion,null);h.tick(1000);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

for(const viewer of [0,1]) {
  test(`an in-flight field arrival retains its source history when the next snapshot attaches it as Xyz material for viewer ${viewer}`,()=>{
    const {h,states}=xyzSetup(viewer),base=structuredClone(states.initial),next=structuredClone(states.final),
      source=base.players[0].zones.monster.shift(),
      arrival={id:4,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},
        from_position:5,to_position:1,from_public_hand:true,to_public_hand:false,reason:0x800,card:{...source,position:1}},
      intermediate=structuredClone(base);
    base.players[0].zones.hand=[{...source,location:2,sequence:0,position:5}];
    intermediate.players[0].zones.monster.unshift(source);intermediate.events=[arrival];intermediate.revision=2;
    next.events=[arrival,...next.events.filter(event=>event.to_overlay).map((event,index)=>({...event,id:5+index})),
      ...next.events.filter(event=>!event.to_overlay).map((event,index)=>({...event,id:7+index}))];
    h.scene.update(base,{seek:true});h.tick(0);
    try {
      h.scene.update(intermediate);h.tick(0);
      const ghost=cardRecords(h).find(record=>record.motion?.movementStep?.event.id===4),
        fieldRecord=cardRecords(h).find(record=>record.card.code===materialCode&&record.card.sequence===0&&record!==ghost);
      assert.ok(ghost,'the first snapshot creates the public-hand arrival history');
      assert.equal(fieldRecord?.presentationHidden,ghost,'the field slot is hidden behind its travelling source history');
      const field=ghost.motion.target||ghost.target,fieldPosition=field.position.clone(),fieldRotation=field.quaternion.clone();
      h.tick(100);
      const displayedPosition=ghost.group.position.clone(),displayedRotation=ghost.group.quaternion.clone();
      assert.ok(displayedPosition.distanceTo(fieldPosition)>1,'arrival is still visibly travelling when overlay state arrives');
      h.scene.update(next);h.tick(0);
      assert.ok(cardRecords(h).includes(ghost),'later snapshot preserves the existing physical movement history');
      assert.equal(ghost.motion.movementStep.event.id,4,'the ongoing field arrival finishes before its appended overlay step');
      assert.equal(ghost.movementSteps.at(-1)?.event.id,5,'attachment appends to the already-running history');
      assert.equal(ghost.finalRecord,null,'the new material key never consumes the summon host');
      assert.ok(ghost.group.position.distanceTo(displayedPosition)<1e-8,'authoritative overlay update cannot teleport the in-flight source');
      assert.ok(ghost.group.quaternion.angleTo(displayedRotation)<1e-7);
      const host=cardRecords(h).find(record=>record.card.code===hostCode);
      assert.ok(host?.motion);assert.equal(host.motion.start,2200);
      h.tick(700);
      assert.equal(ghost.motion.movementStep.event.id,5);assert.ok(ghost.motion.xyzMaterial);
      assert.equal(ghost.motion.start,1800);
      assert.ok(ghost.group.position.distanceTo(fieldPosition)<1e-8);
      assert.ok(ghost.group.quaternion.angleTo(fieldRotation)<1e-7);
      const root=xyzRoots(h).find(object=>object.userData.presentationEventId===5);
      assert.ok(root);assert.ok(root.position.distanceTo(fieldPosition)<1e-8,'late attachment starts its trail at the completed monster slot');
      h.tick(199);assert.ok(cardRecords(h).includes(ghost));
      assert.ok(ghost.group.position.distanceTo(fieldPosition)<1e-8);
      h.tick(1);assert.equal(cardRecords(h).includes(ghost),false,'attached source releases after exactly200ms');
      assert.ok(root.parent);assert.ok(cardRecords(h).includes(host));
      h.tick(10000);
      assert.equal(cardRecords(h).some(record=>record.card.code===materialCode),false);
      assert.equal(xyzRoots(h).length,0);assert.equal(host.motion,null);
      h.tick(1000);assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}
