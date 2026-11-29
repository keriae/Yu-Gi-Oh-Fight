import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {createNativeEffectApplied,nativeEffectAppliedPose} from '../../../clients/web/native-effect-applied.js';
import {createDuelPresentationClock} from '../../../clients/web/duel-presentation-sync.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const SPIRIT=59822133,FAIRY=25862681,
  applied=(id=1)=>({id,type:'effect_applied',native_message:2,hint_type:10,player:0,
    card:{code:SPIRIT,name:'青眼精灵龙'}}),
  close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`),
  cues=h=>h.objects(object=>object.userData.kind==='native-effect-applied-card');

function unitFixture({ready=true,image={width:177,height:254}}={}) {
  const maps=[],frames=[],notice=createNativeEffectApplied(code=>{
    const map=new THREE.Texture(image);map.userData.assetReady=ready;maps.push({code,map});return map;
  }),renderer={clearDepth(){},render(scene,camera){frames.push({scene,camera});}};
  const update=(now,rate=1,aspect=16/9)=>{notice.update(now,rate,aspect);notice.render(renderer);};
  return {notice,maps,frames,update,get mesh(){return frames.at(-1)?.scene.children[0];}};
}

test('native applied-effect notice preserves MessageCard dimensions, top-right pivot and authored tween boundaries',()=>{
  close(nativeEffectAppliedPose(0).x,200);close(nativeEffectAppliedPose(150).x,12.5);
  close(nativeEffectAppliedPose(300).x,-50);close(nativeEffectAppliedPose(3299).x,-50);
  close(nativeEffectAppliedPose(3450).x,137.5);
  assert.equal(nativeEffectAppliedPose(-1).visible,false);assert.equal(nativeEffectAppliedPose(3600).visible,false);
  const h=unitFixture();
  try {
    h.notice.play(applied(),100);h.update(100);const mesh=h.mesh;
    assert.equal(h.maps[0].code,SPIRIT);
    assert.equal(mesh.geometry.parameters.width,192);assert.equal(mesh.geometry.parameters.height,280);
    assert.equal(mesh.material.depthTest,false);assert.equal(mesh.material.depthWrite,false);
    h.update(400);close(mesh.position.x,1920-50-96);close(mesh.position.y,-160-140);
    h.update(3400);assert.equal(mesh.visible,true);h.update(3699);assert.equal(mesh.visible,true);
    h.update(3700);assert.equal(h.frames.at(-1).scene.children.length,0);
  } finally {h.notice.dispose();}
});

test('the image must finish before the full 3.6 second applied-effect notice begins, without showing a pending placeholder',()=>{
  const placeholder={width:248,height:361},h=unitFixture({ready:false,image:placeholder});
  try {
    h.notice.play(applied(),100);
    for(const now of [100,500,6000])h.update(now);
    assert.equal(h.frames.length,0,'pending texture data cannot display a sleeve or empty sampler');
    h.maps[0].map.image={width:177,height:254};h.maps[0].map.userData.assetReady=true;
    h.update(6100);const mesh=h.mesh;assert.ok(mesh);close(mesh.position.x,1920+200-96);
    h.update(9699);assert.equal(mesh.visible,true);h.update(9700);
    assert.equal(h.frames.at(-1).scene.children.length,0,'image latency cannot shorten the authored notice');
  } finally {h.notice.dispose();}
});

test('applied-effect cues retain their screen position at different replay rates and viewport aspect ratios',()=>{
  for(const rate of [.5,1,2])for(const aspect of [4/3,16/9,21/9]) {
    const h=unitFixture();
    try {
      h.notice.play(applied(),100);h.update(100,rate,aspect);
      h.update(100+300/rate,rate,aspect);close(h.mesh.position.x,1080*aspect-50-96);
      close(h.mesh.position.y,-300);close(h.frames.at(-1).camera.right,1080*aspect);
      h.update(100+3599/rate,rate,aspect);assert.equal(h.mesh.visible,true);
      h.update(100+3600/rate,rate,aspect);assert.equal(h.frames.at(-1).scene.children.length,0);
    } finally {h.notice.dispose();}
  }
});

test('clearing or disposing an applied-effect cue removes private materials while shared card textures remain owned by the scene',()=>{
  const h=unitFixture();h.notice.play(applied(),0);h.update(0);const mesh=h.mesh;
  let materialDisposed=0,geometryDisposed=0,textureDisposed=0;
  mesh.material.addEventListener('dispose',()=>materialDisposed++);
  mesh.geometry.addEventListener('dispose',()=>geometryDisposed++);
  h.maps[0].map.addEventListener('dispose',()=>textureDisposed++);
  h.notice.clear();assert.equal(h.frames.at(-1).scene.children.length,0);assert.equal(materialDisposed,1);
  h.notice.play(applied(2),100);h.update(100);const second=h.mesh;
  second.material.addEventListener('dispose',()=>materialDisposed++);
  h.notice.dispose();assert.equal(materialDisposed,2);assert.equal(geometryDisposed,1);assert.equal(textureDisposed,0);
  const pending=unitFixture({ready:false,image:null});pending.notice.play(applied(),0);pending.notice.clear();
  pending.maps[0].map.userData.assetReady=true;pending.maps[0].map.image={width:177,height:254};pending.update(100);
  assert.equal(pending.frames.length,0,'a removed pending request cannot recreate the cue');pending.notice.dispose();
  const failed=unitFixture({image:null});failed.notice.play(applied(),0);failed.update(0);
  assert.equal(failed.frames.length,0,'a ready but failed image cannot display a blank notice');failed.notice.dispose();
});

let spiritStates;
function nativeStates() {
  if(spiritStates)return spiritStates;
  const python=String.raw`
import json
from tests.web.python.test_spirit_dragon_end_phase import SpiritDragonEndPhaseTests,SPIRIT
case=SpiritDragonEndPhaseTests('test_actual_spirit_summon_destroys_its_monster_automatically_without_an_activation_choice')
case.setUpClass();case.setUp()
try:
 cards='''Debug.AddCard(8240199,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(59822133,0,0,LOCATION_EXTRA,0,POS_FACEDOWN)
Debug.AddCard(25862681,0,0,LOCATION_EXTRA,1,POS_FACEDOWN)
'''
 with case.scenario(cards) as (room,state):
  state=case.respond(room,state,kind='special',code=SPIRIT)
  state=case.finish_summon(room,state)
  state=case.respond(room,state,kind='activate',code=SPIRIT)
  state=case.finish_summon(room,state)
  before=state
  after=case.respond(room,state,kind='end')
  case.assertEqual(case.engine.core.errors,[])
  print(json.dumps({'before':before,'after':after}))
finally:case.tearDown()
`;
  const run=spawnSync(process.env.YGO_TEST_PYTHON||'python3',['-c',python],{
    cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:8*1024*1024,
  });
  assert.equal(run.status,0,run.stderr);spiritStates=JSON.parse(run.stdout);return spiritStates;
}

test('shipping Spirit Dragon End Phase snapshots display the effect source while destruction proceeds without a chain or notice wait',()=>{
  const {before,after}=nativeStates(),cards=[],errors=[],h=harness({playerId:'player',onPresentationCard:entry=>cards.push(entry),onError:error=>errors.push(error)});
  try {
    h.scene.update({...before,animations_enabled:true});h.tick(1000);
    const boundary=Math.max(...before.events.map(event=>event.id)),events=after.events.filter(event=>event.id>boundary),
      hint=events.find(event=>event.type==='effect_applied'),destroyed=events.find(event=>event.type==='move'&&event.card.code===FAIRY);
    assert.equal(hint.card.code,SPIRIT);assert.equal(hint.at,undefined);assert.ok(hint.id<destroyed.id);
    assert.equal(events.some(event=>event.type==='chain'),false);
    h.scene.update({...after,animations_enabled:true});
    const request=h.requests.find(request=>request.url.startsWith(`/card-image/${SPIRIT}?width=352`));assert.ok(request);request.finish();
    h.tick(0);h.tick(0);
    assert.equal(cards.filter(entry=>entry.event.type==='effect_applied').length,1);
    assert.equal(cards.find(entry=>entry.event.type==='effect_applied').card.code,SPIRIT);
    assert.equal(cards.find(entry=>entry.event.type==='effect_applied').at,undefined,'the notice cannot borrow a current grave slot');
    assert.equal(cues(h).length,1);assert.equal(cues(h)[0].userData.eventId,hint.id);
    assert.ok(h.objects(object=>object.userData.record?.motion?.movementStep?.event.id===destroyed.id).length,
      'the following destruction starts before the source notice finishes');
    assert.equal(h.objects(object=>['native-chain-spot','native-chain-stack','native-chain-resolve'].includes(object.userData.kind)).length,0);
    h.tick(1200);assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(cues(h).length,1,'CastCard adds no response delay');
    const live=h.host.children.find(node=>node.attributes.get('aria-live')==='polite');assert.equal(live.textContent,'效果适用：青眼精灵龙');
    h.scene.update({...after,animations_enabled:true});h.tick(0);
    assert.equal(cues(h).length,1);assert.equal(cards.filter(entry=>entry.event.type==='effect_applied').length,1);
    h.tick(2400);assert.equal(cues(h).length,0);assert.deepEqual(errors,[]);
  } finally {h.scene.dispose();}
});

test('shipping applied-effect notices start after delayed image loading and seeks or disposal cannot restore old cues',()=>{
  const cards=[],errors=[],h=harness({onPresentationCard:entry=>cards.push(entry),onError:error=>errors.push(error)}),base=snapshot({hand:0,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next={...base,revision:1,events:[applied()]};h.scene.update(next);h.tick(0);h.tick(5000);
    assert.equal(cues(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.scene.pendingPublicEventCount,0);
    const request=h.requests.find(request=>request.url===`/card-image/${SPIRIT}?width=352`);assert.ok(request);request.finish();h.tick(0);
    assert.equal(cues(h).length,1);h.tick(3599);assert.equal(cues(h).length,1);h.tick(1);assert.equal(cues(h).length,0);
    h.scene.update({...next,revision:2,events:[applied(),applied(2)]});h.tick(0);h.tick(0);assert.equal(cues(h).length,1);
    const mesh=cues(h)[0];let disposed=0;mesh.material.addEventListener('dispose',()=>disposed++);
    h.scene.update(next,{seek:true});h.tick(0);assert.equal(cues(h).length,0);assert.equal(disposed,1);
    h.scene.update({...next,revision:3,events:[applied(),applied(2),applied(3)]});h.tick(0);h.tick(0);assert.equal(cues(h).length,2);
    h.scene.dispose();assert.equal(cues(h).length,0);assert.equal(h.host.children.length,0);
    request.finish();h.tick(5000);assert.equal(cues(h).length,0);assert.deepEqual(errors,[]);
  } finally {h.scene.dispose();}
});

test('scene notice position is independent of viewer and changing the shared playback clock preserves its current pose',()=>{
  for(const viewer of [0,1]) {
    let wall=0;const clock=createDuelPresentationClock({now:()=>wall,setTimeout:()=>1,clearTimeout(){}}),
      h=harness({presentationClock:clock}),base=snapshot({hand:0,viewer,animations:true}),tick=delta=>{wall+=delta;h.tick(delta);};
    try {
      h.scene.update(base);tick(1000);h.scene.update({...base,revision:1,events:[applied()]});tick(0);
      h.requests.find(request=>request.url===`/card-image/${SPIRIT}?width=352`).finish();tick(0);tick(150);
      const mesh=cues(h)[0],position=mesh.position.clone();clock.setSpeed(2);tick(0);
      assert.ok(mesh.position.distanceTo(position)<1e-9,'a speed change must not jump the notice');
      tick(75);close(mesh.position.x,1920-50-96);close(mesh.position.y,-300);
      clock.setPaused(true);tick(1000);close(mesh.position.x,1920-50-96);
      clock.setPaused(false);tick(1650);assert.equal(cues(h).length,0);
    } finally {h.scene.dispose();clock.dispose();}
  }
});
