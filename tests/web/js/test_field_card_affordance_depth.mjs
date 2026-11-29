import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

function fieldState(viewer,player,zone,position) {
  const location=zone==='monster'?4:8,
    card={code:zone==='monster'?8240199:10045474,location,sequence:0,position,type:zone==='monster'?33:4},
    state=snapshot({viewer,hand:0,animations:false,prompt:{id:'field-effect',kind:16,
      actions:[{id:'activate',kind:'activate',card:{player,location,sequence:0}}]}});
  state.scene_id='light-court';state.players[player].zones[zone]=[card];
  return state;
}

function onlyCard(h) {
  const faces=h.objects(object=>object.userData.kind==='card');
  assert.equal(faces.length,1,'a field slot owns one physical card');
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0,'availability creates no temporary card');
  return faces[0].userData.record;
}

function assertBehindDisplayedFace(h,record,context) {
  record.group.updateMatrixWorld(true);
  const depth24=(y,z)=>(new THREE.Vector3(0,y,z).applyMatrix4(record.group.matrixWorld).project(h.scene.camera).z+1)*.5*16777215;
  for(const layer of [record.highlight,record.glow]) {
    assert.equal(layer.visible,true,`${context}: the legal effect remains visible`);
    assert.equal(layer.material.depthTest,true,`${context}: the card occludes its highlight`);
    assert.equal(layer.material.depthWrite,false,`${context}: transparent feedback cannot occlude another card`);
    // Sample common physical points on the two parallel planes. Merely being
    // lower by .006 puts a set card's highlight within one 24-bit depth unit
    // at the shipping camera, causing alternating gold strips over its back.
    for(const z of [-4,-2,0,2,4]) {
      const separation=depth24(layer.position.y,z)-depth24(record.face.position.y,z);
      assert.ok(separation>8,`${context}: ${layer.userData.kind} must stay behind the displayed face (depth gap ${separation})`);
    }
  }
}

test('field availability stays behind the displayed face for both views and all monster/spell positions',()=>{
  for(const viewer of [0,1])for(const player of [0,1])for(const zone of ['monster','spell'])for(const position of [2,8,1,4]) {
    const h=harness({playerId:viewer?'B':'A'}),state=fieldState(viewer,player,zone,position),
      context=`viewer ${viewer}, player ${player}, ${zone}, position ${position}`;
    try {
      h.scene.update(state);h.tick(1000);
      const record=onlyCard(h);
      assertBehindDisplayedFace(h,record,context);
      if(position&5)assert.notEqual(record.material.map,record.backMaterial.map,`${context}: public cards keep their artwork`);
      else assert.equal(record.material.map,record.backMaterial.map,`${context}: a set card keeps its back on the displayed plane`);
      h.scene.update({...state,revision:2,prompt:null});h.tick(1);
      assert.equal(onlyCard(h),record);assert.equal(record.highlight.visible,false);assert.equal(record.glow.visible,false);
    } finally {h.scene.dispose();}
  }
});

test('field position changes retain one card and restore availability behind its current displayed surface',()=>{
  for(const viewer of [0,1])for(const zone of ['monster','spell']) {
    const h=harness({playerId:viewer?'B':'A'}),state=fieldState(viewer,viewer,zone,1);
    try {
      h.scene.update(state);h.tick(1000);const record=onlyCard(h);
      for(const [revision,position] of [8,4,2,1].entries()) {
        const next=structuredClone(state);next.revision=revision+2;next.players[viewer].zones[zone][0].position=position;
        h.scene.update(next);h.tick(1);
        assert.equal(onlyCard(h),record,'changing position updates the existing field instance');
        assert.equal(record.card.position,position);
        assertBehindDisplayedFace(h,record,`${zone} transition to ${position}`);
      }
    } finally {h.scene.dispose();}
  }
});
