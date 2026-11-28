import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion,Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const DEG=Math.PI/180,CODE=46986414,
  outQuad=value=>1-(1-Math.max(0,Math.min(1,value)))**2,
  inOutSine=value=>(1-Math.cos(Math.PI*Math.max(0,Math.min(1,value))))/2;

// MDPro3 GameCard.MoveAsync keeps Turn separate from CardPlane and Offset.
// Leaving hand clears Offset Euler over 210ms, CardPlane over half the move,
// and Turn over 60% of it. NormalSummon uses 300/300/100ms InOutSine instead.
function expectedRotation(owner,viewer,known,faceDown,elapsed,summon=false) {
  const near=owner===viewer,x=near?4:-4,
    startPlane=new Quaternion().setFromEuler(new Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
    plane=new Quaternion().setFromEuler(new Euler(0,near?0:Math.PI,0)),
    planeProgress=summon?inOutSine(elapsed/300):outQuad(elapsed/200),
    fanProgress=summon?inOutSine(elapsed/300):outQuad(elapsed/210),
    turnProgress=summon?inOutSine(elapsed/100):outQuad(elapsed/240),
    startTurn=known?0:Math.PI,endTurn=faceDown?Math.PI:0,
    fanY=-x*(Math.abs(x)*-.006+1.2)*(near?1:-1)*DEG,
    fan=new Quaternion().setFromEuler(new Euler(0,fanY*(1-fanProgress),-10*DEG*(1-fanProgress),'XYZ')),
    turn=new Quaternion().setFromAxisAngle(new Vector3(0,0,1),startTurn+(endTurn-startTurn)*turnProgress);
  // Before 160ms NormalSummon's separate Pivot tilt has not started.
  return startPlane.slerp(plane,planeProgress).multiply(fan).multiply(turn);
}

function departure(owner,viewer,{known=false,faceDown=true,summon=false}={}) {
  const h=harness({playerId:'observer'}),base=snapshot({hand:0,viewer,animations:true});
  base.spectator=true;base.revision=1;
  base.players[owner].zones.hand=Array.from({length:3},(_,sequence)=>({
    code:known?(sequence===2?CODE:sequence===1?14558127:89631139):0,
    position:known?5:10,location:2,sequence,
  }));
  h.scene.update(base);h.tick(1000);
  const original=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===owner&&object.userData.record.card.sequence===2)[0].userData.record,
    next=structuredClone(base),zone=summon?'monster':'spell',to={player:owner,location:summon?4:8,sequence:summon?2:3},
    destination={code:faceDown?(known&&owner===viewer?CODE:0):CODE,...to,position:faceDown?8:1,type:0x21,level:4};
  next.revision=2;next.players[owner].zones.hand.pop();next.players[owner].zones[zone]=[destination];
  const event={id:1,type:'move',from:{player:owner,location:2,sequence:2},to,
    from_position:known?5:10,to_position:destination.position,
    ...(known&&owner!==viewer?{from_public_hand:true}:{}),
    ...(!faceDown||known?{card:{code:CODE,type:0x21,level:4}}:{})};
  next.events=[event];h.scene.update(next);h.tick(0);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0]?.userData.record,
    moving=ghost||original,final=ghost?.finalRecord||original;
  return {h,moving,final,original,zone,to,next};
}

for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true]) {
  test(`${known?'known':'unknown'} hand keeps its native Turn when set by owner ${owner}, viewer ${viewer}`,()=>{
    const {h,moving,final,original,to}=departure(owner,viewer,{known});
    try {
      assert.ok(moving.motion.handDeparture,'both ordinary records and public-hand ghosts use hand departure');
      if(owner===viewer||!known)assert.equal(moving,original,'ordinary one-step departure keeps its physical card group');
      const texture=moving.material.map;
      let previous=0;
      for(const elapsed of [0,50,100,120,200,239,240,399]) {
        h.tick(elapsed-previous);previous=elapsed;
        assert.ok(moving.group.quaternion.angleTo(expectedRotation(owner,viewer,known,true,elapsed))<1e-6,`${elapsed}ms: independent plane, 210ms fan and Turn`);
        assert.equal(moving.material.map,texture,'turning a known card preserves its front material until the field handoff');
        if(moving!==final)assert.equal(final.group.visible,false,'the final field model stays hidden during travel');
      }
      if(!known)assert.equal(h.requests.some(request=>request.url===`/card-image/${CODE}?width=352`),false,'an unknown set card never requests private artwork');
      h.tick(1);
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
      assert.equal(final.motion,null);
      assert.ok(final.group.visible);
      assert.ok(final.group.position.distanceTo(final.target.position)<1e-7);
      assert.ok(final.group.quaternion.angleTo(final.target.quaternion)<1e-7,'handoff restores the static field geometry contract');
      assert.equal(final.material.map,final.backMaterial.map,'the completed set field card displays its sleeve');
      assert.equal(h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.location===to.location&&object.userData.record.card.sequence===to.sequence&&object.parent.visible).length,1,'only one field model is visible');
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}

for(const owner of [0,1])for(const viewer of [0,1]) {
  test(`unknown hand turns to its newly public face for owner ${owner}, viewer ${viewer}`,()=>{
    const {h,moving,final,original}=departure(owner,viewer,{faceDown:false});
    try {
      assert.equal(moving,original,'an ordinary face-up placement keeps its original group');
      const face=h.requests.find(request=>request.url===`/card-image/${CODE}?width=352`).texture;
      assert.equal(moving.material.map,face,'only the disclosed destination face is bound');
      const normal=new Vector3(0,1,0).applyQuaternion(moving.group.quaternion),view=h.scene.camera.position.clone().sub(moving.group.position);
      assert.ok(normal.dot(view)<0,'the initial Turn180 geometry hides the newly disclosed face');
      let previous=0;
      for(const elapsed of [0,50,100,120,200,239,240,399]) {
        h.tick(elapsed-previous);previous=elapsed;
        assert.ok(moving.group.quaternion.angleTo(expectedRotation(owner,viewer,false,false,elapsed))<1e-6,`${elapsed}ms: Turn180 reaches face up independently of plane and fan`);
        assert.equal(moving.material.map,face);
      }
      h.tick(1);
      assert.equal(final.motion,null);
      assert.ok(final.group.quaternion.angleTo(final.target.quaternion)<1e-7);
      assert.equal(final.material.map,face);
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    } finally {h.scene.dispose();}
  });
}

for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true]) {
  test(`${known?'known':'unknown'} hand summon keeps the native independent Turn for owner ${owner}, viewer ${viewer}`,()=>{
    const {h,moving,final}=departure(owner,viewer,{known,faceDown:false,summon:true});
    try {
      assert.ok(moving.motion.summon);
      const texture=moving.material.map;
      let previous=0;
      for(const elapsed of [0,25,50,75,100,150]) {
        h.tick(elapsed-previous);previous=elapsed;
        assert.ok(moving.group.quaternion.angleTo(expectedRotation(owner,viewer,known,false,elapsed,true))<1e-6,`${elapsed}ms: normal summon keeps its 100ms Turn outside the 300ms fan`);
        assert.equal(moving.material.map,texture);
      }
      h.tick(450);
      assert.equal(final.motion,null);
      assert.ok(final.group.visible);
      assert.ok(final.group.quaternion.angleTo(final.target.quaternion)<1e-7);
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}
