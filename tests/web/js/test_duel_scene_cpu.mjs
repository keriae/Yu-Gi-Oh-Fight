import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {nativeCurvePath,nativePathPoint,nativeAttackOffset} from '../../../clients/web/duel-native-motion.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const cards=h=>h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record);

test('idle field labels reuse stats and local poses without forcing viewport layout on each RAF',()=>{
  const h=harness(),state=snapshot({hand:0,monster:true});
  Object.assign(state.players[0].zones.monster[0],{type:1,level:4,counters:[65537]});
  try {
    h.scene.update(state);h.tick();
    const record=cards(h)[0],annotation=record.annotation,{power,text,badges}=annotation.nativeElements,texture=text.material.map;
    let statReads=0,poseWrites=0,layoutReads=0;
    Object.defineProperty(record.card,'atk',{get(){statReads++;return 3000;},enumerable:true});
    for(const group of [power,...Object.values(badges).map(badge=>badge.group)]) {
      const fromArray=group.position.fromArray;
      group.position.fromArray=function(...args){poseWrites++;return fromArray.apply(this,args);};
    }
    const bounds=h.host.getBoundingClientRect;
    h.host.getBoundingClientRect=function(...args){layoutReads++;return bounds.apply(this,args);};
    for(let frame=0;frame<60;frame++)h.tick(1000/60);
    assert.equal(statReads,0,'unchanged battle values do not get rebuilt every frame');
    assert.equal(poseWrites,0,'the unchanged status-label transforms stay cached');
    assert.equal(layoutReads,0,'a scene without LP popups does not repeatedly measure DOM layout');
    assert.equal(text.material.map,texture);

    // Real callers may mutate a snapshot in place and retain its revision.
    Object.assign(state.players[0].zones.monster[0],{atk:3300,level:5,counters:[(3<<16)|1]});
    h.scene.update(state);h.tick();
    assert.equal(annotation.userData.text,'3300/2500');
    assert.equal(badges.counter.group.userData.counter.count,3);
    assert.notEqual(text.material.map,texture);
    assert.equal(poseWrites,0,'a number change does not rebuild the same camera-local anchors');
  } finally {h.scene.dispose();}
});

test('cached stat-label anchors follow far-side closeup and portrait camera changes',()=>{
  const h=harness(),state=snapshot({hand:0,monster:true});
  state.players[1].zones.monster=[{...state.players[0].zones.monster[0]}];
  try {
    h.scene.update(state);h.tick();
    const record=cards(h).find(record=>record.card.player===1),{power,text}=record.annotation.nativeElements,texture=text.material.map;
    assert.ok(Math.abs(power.position.z+4.7)<1e-9);
    assert.ok(power.quaternion.angleTo(new THREE.Quaternion())>0.01);
    h.scene.update({...state,presentation:{closeup:true}});h.tick();
    assert.ok(Math.abs(power.position.z-4.7)<1e-9);
    assert.equal(text.material.map,texture,'a closeup changes anchors without regenerating numbers');
    h.rect.width=480;h.rect.height=900;h.resize();h.tick();
    assert.ok(power.quaternion.angleTo(new THREE.Quaternion())<1e-7);
    assert.equal(text.material.map,texture);
  } finally {h.scene.dispose();}
});

test('captured Battle values and completion invalidate a cached field label without another snapshot',()=>{
  let now=1000;
  const h=harness({presentationClock:{now:()=>now}}),state=snapshot({hand:0,monster:true,animations:true});
  try {
    h.scene.update(state);h.tick(0);
    const record=cards(h)[0];
    record.attack={start:now,target:new THREE.Vector3(0,0,40),anchor:record.target.position.clone(),rotation:record.target.quaternion.clone(),high:false,stats:{atk:1500,def:1200}};
    h.tick(0);assert.equal(record.annotation.userData.text,'1500/1200');
    now=2001;h.tick(0);
    assert.equal(record.attack,null);
    assert.equal(record.annotation.userData.text,'3000/2500');
  } finally {h.scene.dispose();}
});

test('font readiness refreshes cached stat canvases after an idle frame',async()=>{
  let load;
  const font=new Promise(resolve=>{load=resolve;}),h=harness({FontFace:class {load(){return font;}}});
  try {
    h.scene.update(snapshot({hand:0,monster:true}));h.tick();
    const text=cards(h)[0].annotation.nativeElements.text,texture=text.material.map;
    let disposed=0;texture.addEventListener('dispose',()=>disposed++);
    h.tick();assert.equal(text.material.map,texture);
    load({});await Promise.resolve();h.tick();
    assert.notEqual(text.material.map,texture);assert.equal(disposed,1);
  } finally {h.scene.dispose();}
});

test('cached curve lengths preserve native positions and recompute for a replaced path with zero-length segments',()=>{
  let now=1000;
  const h=harness({presentationClock:{now:()=>now}}),state=snapshot({animations:true});
  try {
    h.scene.update(state);h.tick(0);
    const record=cards(h)[0],paths=[nativeCurvePath([0,0,0],[30,10,20],20),[[3,4,5],[3,4,5],[10,5,9],[10,5,9],[20,0,1]],[[7,8,9],[7,8,9],[7,8,9]]];
    record.motion={start:1000,duration:1000,arc:20,from:new THREE.Vector3(),rotation:record.target.quaternion.clone(),target:{position:new THREE.Vector3(),quaternion:record.target.quaternion.clone()}};
    for(const path of paths) {
      record.motion.path=path;record.motion.target.position.fromArray(path.at(-1));
      for(const elapsed of [0,123,481,765,999]) {
        now=1000+elapsed;h.tick(0);
        const progress=1-(1-elapsed/1000)**2,expected=new THREE.Vector3(...nativePathPoint(path,progress));
        assert.ok(record.group.position.distanceTo(expected)<1e-10,`the native curve changed at ${elapsed} ms`);
      }
    }
  } finally {h.scene.dispose();}
});

test('attack ribbons retain GPU buffers while matching the native trail geometry across frames',()=>{
  let now=1000;
  const h=harness({presentationClock:{now:()=>now}}),state=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  try {
    h.scene.update(state);h.tick(0);
    h.scene.update({...state,events:[{id:1,type:'attack',native_message:110,from,to:null},{id:2,type:'battle',native_message:111,damage_next:false,from,to:null,attacker:{atk:3000,def:2500,position:1}}]});h.tick(0);
    now=1200;h.tick(0);
    const record=cards(h)[0],trail=h.objects(object=>object.userData.kind==='native-attack-trail')[0],geometry=trail.geometry,
      positions=geometry.attributes.position,uv=geometry.attributes.uv,index=geometry.index,origin=new THREE.Vector3(...trail.userData.capturedAnchor);
    let version=positions.version;
    for(const elapsed of [350,500,750]) {
      now=record.attack.start+elapsed;h.tick(0);
      assert.equal(trail.geometry,geometry);assert.equal(geometry.attributes.position,positions);assert.equal(geometry.attributes.uv,uv);assert.equal(geometry.index,index);
      assert.ok(positions.version>version);version=positions.version;
      const vector=record.attack.target.toArray(),points=Array.from({length:10},(_,i)=>origin.clone().add(new THREE.Vector3(...nativeAttackOffset(vector,Math.max(0,elapsed-(9-i)*16),true).offset))),vertices=[];
      for(const [i,point] of points.entries()) {
        const tangent=(points[i+1]||point).clone().sub(points[i-1]||point).normalize(),view=h.scene.camera.position.clone().sub(point).normalize(),side=new THREE.Vector3().crossVectors(tangent,view).normalize().multiplyScalar(2.5);
        vertices.push(...point.clone().sub(side).toArray(),...point.clone().add(side).toArray());
      }
      assert.deepEqual(Array.from(positions.array),Array.from(new Float32Array(vertices)));
    }
  } finally {h.scene.dispose();}
});
