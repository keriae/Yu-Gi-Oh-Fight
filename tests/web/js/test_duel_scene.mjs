import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {cardPosition,cardPose,cardFaceVisible,nativeDuelSceneAppearanceState,nativeCardBattleValueSegments,nativeCardAffordance,nativeAttackAttribute,nativeCardStatusPose,sceneCameraSettings,duelSceneBackgroundURL,DUEL_CITY_CAMERA} from '../../../clients/web/duel-scene.js';

test('DuelCity preserves the native camera and both players actual anchors',()=>{
  assert.deepEqual(DUEL_CITY_CAMERA,{position:[0,88,-47],angle:62,fov:38});
  assert.deepEqual(cardPosition(0,'monster',0),[-17.2,.2,-9.48]);
  assert.deepEqual(cardPosition(1,'monster',0),[17.2,.2,9.51]);
  assert.deepEqual(cardPosition(0,'monster',5),[-8.6,.2,0]);
  assert.deepEqual(cardPosition(1,'monster',6),[-8.6,.2,0]);
  assert.deepEqual(cardPosition(0,'spell',5),[-25,.1,-10]);
  assert.deepEqual(cardPosition(1,'deck',0),[-26.6,1.5,23.5]);
  assert.deepEqual(cardPosition(0,'hand',2,5),[0,15,-30.75]);
});

test('field faces follow public position flags and hidden hands never request faces',()=>{
  assert.equal(cardFaceVisible({code:89631139,position:8},'monster'),false);
  assert.equal(cardFaceVisible({code:89631139,position:4},'monster'),true);
  assert.equal(cardFaceVisible({code:89631139,position:0x80|8},'monster'),true);
  assert.equal(cardFaceVisible({code:0,position:1},'monster'),false);
  assert.equal(cardFaceVisible({code:0,position:1},'hand'),false);
  assert.equal(cardFaceVisible({code:89631139,position:0},'hand'),true);
  assert.equal(cardFaceVisible({code:89631139,position:0},'extra'),false);
});

test('both hand fans preserve the Mac controller sign and opponent sequence mirroring',()=>{
  const rad=Math.PI/180;
  for(const count of [5,8])for(const side of [0,1])for(let sequence=0;sequence<count;sequence++) {
    const near=side===0,x=(sequence*4-(count-1)*2)*(near?1:-1),abs=Math.abs(x),
      plane=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*rad,near?0:Math.PI,0,'YXZ')),
      nativeYaw=x*(abs*-.006+1.2)*(near?1:-1),
      offset=new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-nativeYaw*rad,-10*rad,'YXZ')),
      expected=plane.clone().multiply(offset),actual=cardPose(side,'hand',sequence,count),
      arc=new THREE.Vector3(0,0,abs*(abs*.0055+.08)).applyQuaternion(plane),
      anchor=new THREE.Vector3(x,15,near?30.75:-17).add(arc);
    assert.ok(new THREE.Quaternion().fromArray(actual.quaternion).angleTo(expected)<1e-7,`native hand rotation side ${side} sequence ${sequence}`);
    assert.ok(new THREE.Vector3(...actual.position).distanceTo(anchor)<1e-9);
  }
});

test('temporary deck extra and banished cards use the same Mac pile orientation and dimensions',()=>{
  for(const side of [0,1])for(const [zone,yaw,scale] of [['deck',19.5,.9],['extra',-19.5,.9],['banished',-90,1]]) {
    const pose=cardPose(side,zone),expected=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),(side*180+yaw)*Math.PI/180);
    assert.ok(new THREE.Quaternion().fromArray(pose.quaternion).angleTo(expected)<1e-7);
    assert.equal(pose.scale,scale);
  }
});

test('integrated courts omit mates locally while classic and disabled 3D preserve appearance data',()=>{
  const mate={id:'1003003',model:'/mate/model.json'},appearance={mate,protector:{image:'/back.png'}},state={scene_enabled:true,players:[{id:'A',appearance},{id:'B',appearance}]};
  for(const sceneId of ['duel-city','battle-academy','ancient-egypt','skyscraper','light-court']) {
    const presented=nativeDuelSceneAppearanceState(state,{sceneId});
    assert.equal(presented.players[0].appearance.mate,null);
    assert.equal(presented.players[0].appearance.protector,appearance.protector);
    assert.equal(state.players[0].appearance.mate,mate,'the saved/account/deck appearance is unchanged');
  }
  assert.equal(nativeDuelSceneAppearanceState(state,{sceneId:'classic'}),state);
  assert.equal(nativeDuelSceneAppearanceState(state,{sceneId:'duel-city',enabled:false}),state);
  assert.deepEqual(sceneCameraSettings('classic',16/9),{position:[0,95,-37],angle:70,fov:30,city:false});
  assert.equal(cardPose(0,'hand',2,5,{city:false,fov:30}).position[2],28);
  assert.equal(cardPose(1,'hand',2,5,{city:false,fov:30}).position[2],-17);
});

test('Star Court reuses the native city camera and routes its separate generated environment',()=>{
  assert.deepEqual(sceneCameraSettings('light-court',16/9),sceneCameraSettings('duel-city',16/9));
  assert.equal(duelSceneBackgroundURL('light-court'),'/assets/light-duel-cloudsea-v3.webp');
  assert.equal(duelSceneBackgroundURL('duel-city'),'/assets/duel-scenes/duel-city-ai-battle-v3.png');
  assert.equal(duelSceneBackgroundURL('classic'),null);
  assert.equal(duelSceneBackgroundURL('unknown'),null);
  assert.deepEqual(sceneCameraSettings('light-court',16/9,false),sceneCameraSettings('classic',16/9,false));
});

test('Mac battle labels use active and inactive size/color while Links omit defense',()=>{
  const attack={position:1,type:1,atk:3100,def:1300,base_atk:2400,base_def:1800};
  assert.deepEqual(nativeCardBattleValueSegments(attack),[{text:'3100',size:1,color:'#00ffff'},{text:'/',size:1,color:'#ffffff'},{text:'1300',size:.75,color:'#990000'}]);
  assert.deepEqual(nativeCardBattleValueSegments({...attack,position:4}),[{text:'3100',size:.75,color:'#009999'},{text:'/',size:1,color:'#ffffff'},{text:'1300',size:1,color:'#ff0000'}]);
  assert.deepEqual(nativeCardBattleValueSegments({...attack,type:0x4000001}),[{text:'3100',size:1,color:'#00ffff'}]);
  assert.equal(nativeCardBattleValueSegments(attack,{atk:3500,def:1800})[0].text,'3500','battle queries temporarily supply the active native values');
});

test('Mac classic stat anchors stay separate from defense Turn and closeup only changes far labels',()=>{
  assert.deepEqual(nativeCardStatusPose(0).position,[0,.2,4.7]);
  const far=nativeCardStatusPose(1),closeup=nativeCardStatusPose(1,[0,0,-4.7],{closeup:true});
  assert.ok(new THREE.Vector3(...far.position).distanceTo(new THREE.Vector3(0,.2,-4.7))<1e-9);
  assert.ok(new THREE.Vector3(...closeup.position).distanceTo(new THREE.Vector3(0,.2,4.7))<1e-9);
  assert.deepEqual(far.quaternion,[0,0,0,1]);
  const level=nativeCardStatusPose(1,[2.3,0,-2.8]);
  assert.ok(new THREE.Vector3(...level.position).distanceTo(new THREE.Vector3(-2.3,.2,-2.8))<1e-9);
  const city=nativeCardStatusPose(1,[0,0,-4.7],{city:true,cameraAngle:62});
  assert.ok(new THREE.Quaternion().fromArray(city.quaternion).angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),8*Math.PI/180))<1e-7);
});


test('MDPro3 separates activatable and special-summon glow from ordinary commands',()=>{
  for(const kind of ['activate','special','pendulum','set_pendulum']) {
    const glow=nativeCardAffordance([{kind}]);assert.equal(glow.effect,true);assert.equal(glow.color,0xf5b44e);assert.equal(glow.offset,-.05);
  }
  for(const kind of ['summon','set','set_spell','position','attack']) {
    assert.equal(nativeCardAffordance([{kind}]).effect,false);assert.equal(nativeCardAffordance([{kind}]).color,0x005aff);
  }
  assert.equal(nativeCardAffordance([{kind:'set'},{kind:'activate'}]).effect,true);
  assert.equal(nativeCardAffordance([{kind:'activate'}],true).color,0xe8c881);
  assert.equal(nativeAttackAttribute({attribute:16})[0],'light');assert.equal(nativeAttackAttribute({attribute:32})[0],'dark');
});
