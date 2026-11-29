import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion,Raycaster,Vector2,Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {createDuelPresentationClock} from '../../../clients/web/duel-presentation-sync.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const DEG=Math.PI/180,CODES=[89631139,14558127,97268402],
  outQuad=value=>1-(1-Math.max(0,Math.min(1,value)))**2;

/** Independent MDPro3 oracle: AnimationShuffle's four 150ms tweens, followed
 * by AnimationHandDefault. Offset Euler axes tween independently; an unknown
 * hand already has Turn=180 and must never turn its front toward the viewer.
 * These formulas come from GameCard, rather than nativeHandShufflePose. */
function nativePose(owner,viewer,sequence,count,elapsed,fromFaceDown,toFaceDown) {
  const near=owner===viewer,logicalX=sequence*4-(count-1)*2,x=near?logicalX:-logicalX,
    plane=new Quaternion().setFromEuler(new Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
    gather=outQuad(elapsed/150),spread=outQuad((elapsed-150)/150),fan=elapsed<150?1-gather:spread,
    depth=Math.abs(x)*(Math.abs(x)*.0055+.08),
    position=new Vector3(x*fan,15,near?30.75:-17)
      .add(new Vector3(0,0,depth*fan).applyQuaternion(plane)),
    fanY=-x*(Math.abs(x)*-.006+1.2)*(near?1:-1)*DEG,
    turn=elapsed<150?(fromFaceDown?180:180*gather):180+(toFaceDown?0:-180)*spread,
    quaternion=plane.multiply(new Quaternion().setFromEuler(new Euler(0,fanY*fan,-10*DEG*fan,'XYZ')))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),turn*DEG));
  return {position,quaternion};
}

/** Hover lifts Offset; clicking lifts Pivot and clears Offset's rotation.
 * AnimationShuffle changes only Pivot.Z during gathering, then the default
 * phase returns both child translations over its second 150ms. */
function interactedNativePose(owner,viewer,sequence,count,elapsed,known,interaction) {
  const near=owner===viewer,x=(sequence*4-(count-1)*2)*(near?1:-1),
    plane=new Quaternion().setFromEuler(new Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ')),
    gather=outQuad(elapsed/150),spread=outQuad((elapsed-150)/150),
    depth=Math.abs(x)*(Math.abs(x)*.0055+.08),appealed=interaction==='click',
    position=new Vector3(x*(elapsed<150?1-gather:spread),15,near?30.75:-17)
      .add(new Vector3(0,2*(1-spread),elapsed<150
        ? (appealed?-3:depth)*(1-gather)+(appealed?0:-1)
        : depth*spread+(appealed?0:-1)*(1-spread)).applyQuaternion(plane)),
    fan=elapsed<150?(appealed?0:1-gather):spread,
    fanY=-x*(Math.abs(x)*-.006+1.2)*(near?1:-1)*DEG,
    turn=elapsed<150?(known?180*gather:180):180+(known?-180:0)*spread,
    quaternion=plane.multiply(new Quaternion().setFromEuler(new Euler(0,fanY*fan,-10*DEG*fan,'XYZ')))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),turn*DEG));
  return {position,quaternion};
}

function handState(owner,viewer,known,count=3) {
  const state=snapshot({hand:0,viewer,animations:true});
  state.revision=1;state.spectator=true;
  state.players[owner].zones.hand=Array.from({length:count},(_,sequence)=>({
    code:known?CODES[sequence%CODES.length]:0,position:known?5:10,location:2,sequence,
  }));
  return state;
}
const records=h=>h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand')
  .map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
function assertPose(record,expected,context) {
  assert.ok(record.group.position.distanceTo(expected.position)<1e-7,`${context}: native root X and Pivot depth`);
  assert.ok(record.group.quaternion.angleTo(expected.quaternion)<1e-6,`${context}: native Offset Euler and Turn`);
}
function shuffled(state) {
  return {...state,revision:2,events:[{id:1,type:'shuffle_hand',native_message:33,
    player:state.players.findIndex(player=>player.zones.hand.length),count:state.players.flatMap(player=>player.zones.hand).length}]};
}

for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true]) {
  test(`${known?'known':'unknown'} hand follows native geometry throughout shuffle for owner ${owner}, viewer ${viewer}`,()=>{
    const h=harness({playerId:'observer'}),state=handState(owner,viewer,known,10);
    try {
      h.scene.update(state);h.tick(1000);
      const original=records(h);
      for(const record of original)assertPose(record,nativePose(owner,viewer,record.card.sequence,10,300,!known,!known),'resting hand');
      h.scene.update(shuffled(state));
      let previous=0;
      for(const elapsed of [0,25,75,139,140,149,150,225,299,300]) {
        h.tick(elapsed-previous);previous=elapsed;
        for(const record of original)assertPose(record,nativePose(owner,viewer,record.card.sequence,10,elapsed,!known,!known),`${elapsed}ms`);
      }
      assert.deepEqual(records(h),original,'shuffle keeps the original physical groups');
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
      assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}

for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true])for(const interaction of ['hover','click']) {
  test(`${interaction} lifted ${known?'known':'unknown'} hand shuffles its native child offsets for owner ${owner}, viewer ${viewer}`,()=>{
    const h=harness({playerId:'observer'}),state=handState(owner,viewer,known),sequence=2;
    try {
      h.scene.update(state);h.tick(1000);
      const original=records(h),record=original[sequence],point=record.group.getWorldPosition(new Vector3());
      point.x+=(owner===viewer?1:-1)*3;
      const client=h.point(point.toArray());h.scene.canvas.dispatch('pointermove',client);
      assert.equal(h.callbacks.hover.at(-1)[1].sequence,sequence,'the actual pointer hovers the outer physical card');
      if(interaction==='click') {
        h.scene.canvas.dispatch('click',client);
        assert.equal(h.callbacks.card.at(-1)[1].sequence,sequence);
        assert.equal(record.appealed,true,'the actual click expands this hand card');
      }
      for(let frame=0;frame<120;frame++)h.tick(1000/60);
      assertPose(record,interactedNativePose(owner,viewer,sequence,3,0,known,interaction),'lifted starting pose');
      const previousFace=record.material.map;
      h.scene.update(shuffled(state));
      let previous=0;
      for(const elapsed of [0,25,75,139,140,149,150,225,299,300]) {
        // Native does not cancel a retained hover. Leave before completion
        // so this oracle measures the full authored shuffle endpoint.
        if(elapsed===300)h.scene.canvas.dispatch('pointerleave',client);
        h.tick(elapsed-previous);previous=elapsed;
        assertPose(record,interactedNativePose(owner,viewer,sequence,3,elapsed,known,interaction),`${elapsed}ms lifted shuffle`);
        for(const other of original.filter(card=>card!==record))
          assertPose(other,nativePose(owner,viewer,other.card.sequence,3,elapsed,!known,!known),`${elapsed}ms ordinary neighbour`);
        if(elapsed<140)assert.equal(record.material.map,previousFace,'lifting a card cannot bypass the face refresh gate');
      }
      assert.equal(record.appealed,false);assert.deepEqual(records(h),original);
      assert.equal(h.scene.pendingPresentationDuration,0);
      if(!known)assert.equal(h.requests.some(request=>/^\/card-image\/\d/.test(request.url)),false,'a lifted sleeve never requests hidden artwork');
    } finally {h.scene.dispose();}
  });
}

test('shuffle gathers a partly expanded hand from its displayed Pivot depth without a jump',()=>{
  for(const owner of [0,1])for(const viewer of [0,1])for(const known of [false,true]) {
    const h=harness({playerId:'observer'}),state=handState(owner,viewer,known),near=owner===viewer,
      plane=new Quaternion().setFromEuler(new Euler((near?20:-20)*DEG,near?0:Math.PI,0,'YXZ'));
    try {
      h.scene.update(state);h.tick(1000);
      const record=records(h)[2],point=record.group.getWorldPosition(new Vector3());point.x+=(near?1:-1)*3;
      h.scene.canvas.dispatch('click',h.point(point.toArray()));h.tick(25);
      assert.equal(record.appealed,true);
      const fromPosition=record.group.position.clone(),fromRotation=record.group.quaternion.clone(),
        root=new Vector3(near?4:-4,15,near?30.75:-17),
        pivot=fromPosition.clone().sub(root).applyQuaternion(plane.clone().invert());
      assert.ok(pivot.z>-3&&pivot.z<0,'the click is still travelling toward its expanded Pivot.Z');
      h.scene.update(shuffled(state));h.tick(0);
      assert.ok(record.group.position.distanceTo(fromPosition)<1e-7,'the shuffle preserves its displayed start');
      assert.ok(record.group.quaternion.angleTo(fromRotation)<1e-6,'the shuffle preserves its displayed fan');
      h.tick(150);
      const gathered=new Vector3(0,15,near?30.75:-17).add(new Vector3(0,pivot.y,0).applyQuaternion(plane));
      assert.ok(record.group.position.distanceTo(gathered)<1e-7,'gathering clears the actual Pivot.Z while preserving its current Y');
      assert.ok(record.group.quaternion.angleTo(plane.clone().multiply(
        new Quaternion().setFromAxisAngle(new Vector3(0,0,1),Math.PI)))<1e-6);
      h.tick(150);assertPose(record,nativePose(owner,viewer,2,3,300,!known,!known),'completed partial expansion shuffle');
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  }
});

for(const owner of [0,1])for(const viewer of [0,1])for(const initiallyKnown of [false,true]) {
  test(`${initiallyKnown?'concealing':'revealing'} shuffled hand refreshes its face at 140ms for owner ${owner}, viewer ${viewer}`,()=>{
    const h=harness({playerId:'observer'}),state=handState(owner,viewer,initiallyKnown);
    try {
      h.scene.update(state);h.tick(1000);
      const original=records(h),oldTextures=original.map(record=>record.material.map),next=shuffled(handState(owner,viewer,!initiallyKnown));
      h.scene.update(next);
      assert.deepEqual(records(h),original,'visibility changes retain the existing hand groups');
      assert.deepEqual(original.map(record=>record.card.code),next.players[owner].zones.hand.map(card=>card.code),'interaction state remains authoritative immediately');
      let previous=0;
      for(const elapsed of [0,25,75,139,140,150,225,300]) {
        h.tick(elapsed-previous);previous=elapsed;
        for(const [index,record] of original.entries()) {
          assertPose(record,nativePose(owner,viewer,index,3,elapsed,!initiallyKnown,initiallyKnown),`${elapsed}ms visibility change`);
          if(elapsed<140)assert.equal(record.material.map,oldTextures[index],'the previous face remains until native PreloadUpdateCardMessages');
          else {
            assert.notEqual(record.material.map,oldTextures[index],'the refreshed face is bound while the hand shows its backs');
            const expectedTexture=initiallyKnown?record.backMaterial.map:h.requests.find(request=>request.url===`/card-image/${CODES[index]}?width=352`).texture;
            assert.equal(record.material.map,expectedTexture,'the140ms refresh binds the target artwork or sleeve');
          }
        }
      }
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    } finally {h.scene.dispose();}
  });
}

for(const cap of [15,30,60])for(const speed of [.5,1,4]) {
  test(`rendered unknown hand poses stay native at ${cap} FPS and replay speed ${speed}`,()=>{
    let wall=0,start=0,capturing=false;
    const frames=[],clock=createDuelPresentationClock({now:()=>wall,setTimeout:()=>1,clearTimeout(){}});
    clock.setSpeed(speed);
    const h=harness({playerId:'observer',presentationClock:clock,onRenderer:renderer=>{
      const render=renderer.render.bind(renderer);
      renderer.render=scene=>{
        render(scene);if(!capturing)return;
        const cards=[];
        scene.traverse(object=>{if(object.userData.kind==='card'&&object.userData.record.zone==='hand') {
          const record=object.userData.record;
          cards.push({sequence:record.card.sequence,position:record.group.position.clone(),quaternion:record.group.quaternion.clone()});
        }});
        if(cards.length)frames.push({elapsed:clock.now()-start,cards});
      };
    }}),state=handState(1,0,false);
    state.frame_limit=cap;
    const tick=delta=>{wall+=delta;h.tick(delta);};
    try {
      h.scene.update(state);tick(1000);start=clock.now();
      h.scene.update(shuffled(state));capturing=true;tick(0);
      for(let frame=0;frame<120&&h.scene.pendingPresentationDuration>0;frame++)tick(1000/60);
      assert.ok(frames.length>=2,'capture actual canvas renders, including the final visible pose');
      for(const frame of frames)for(const card of frame.cards) {
        const expected=nativePose(1,0,card.sequence,3,frame.elapsed,true,true);
        assert.ok(card.position.distanceTo(expected.position)<1e-7,`${frame.elapsed}ms rendered root/Pivot pose`);
        assert.ok(card.quaternion.angleTo(expected.quaternion)<1e-6,`${frame.elapsed}ms rendered back orientation`);
      }
      assert.ok(frames.at(-1).elapsed>=300,'the full 300ms native path reaches an actual capped render');
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();clock.dispose();}
  });
}

test('unknown shuffled hands remain raycastable and keep feedback behind their sleeves in both views',()=>{
  for(const owner of [0,1])for(const viewer of [0,1]) {
    const h=harness({playerId:'observer'}),state=handState(owner,viewer,false,1),context=`owner ${owner}, viewer ${viewer}`;
    state.prompt={id:'select-hidden-hand',kind:16,actions:[{id:'select-back',kind:'activate',card:{player:owner,location:2,sequence:0}}]};
    try {
      h.scene.update(state);h.tick(1000);const [record]=records(h);
      h.scene.update(shuffled(state));h.tick(300);
      assert.deepEqual(records(h),[record],`${context}: one physical card remains after shuffle`);
      record.group.updateMatrixWorld(true);
      const point=h.point(record.group.getWorldPosition(new Vector3()).toArray()),ray=new Raycaster();
      ray.setFromCamera(new Vector2((point.clientX-h.rect.left)/h.rect.width*2-1,1-(point.clientY-h.rect.top)/h.rect.height*2),h.scene.camera);
      assert.equal(ray.intersectObject(record.face,false).length,0,`${context}: the upper front plane faces away`);
      assert.ok(ray.intersectObject(record.reverse,false).length>0,`${context}: the displayed reverse is the physical hit surface`);
      h.scene.canvas.dispatch('pointermove',point);
      const hover=h.callbacks.hover.at(-1);
      assert.equal(hover[0].code,0,`${context}: hovering a sleeve preserves unknown identity`);
      assert.equal(hover[1].player,owner);assert.equal(hover[1].location,2);assert.equal(hover[1].sequence,0);
      h.scene.canvas.dispatch('click',point);
      const clicked=h.callbacks.card.at(-1);
      assert.equal(clicked[0].code,0,`${context}: reverse clicks route to the authoritative physical card`);
      assert.equal(clicked[1].player,owner);assert.equal(clicked[1].actions[0].id,'select-back');
      assert.equal(record.active,true);assert.equal(h.callbacks.background.length,0);
      const depth24=(y,z)=>(new Vector3(0,y,z).applyMatrix4(record.group.matrixWorld).project(h.scene.camera).z+1)*.5*16777215;
      for(const layer of [record.highlight,record.glow]) {
        assert.equal(layer.visible,true,`${context}: availability remains visible`);
        assert.equal(layer.material.depthTest,true);assert.equal(layer.material.depthWrite,false);
        for(const z of [-4,-2,0,2,4]) {
          const gap=depth24(layer.position.y,z)-depth24(record.reverse.position.y,z);
          assert.ok(gap>8,`${context}: ${layer.userData.kind} stays behind the sleeve (24-bit depth gap ${gap})`);
        }
      }
      h.scene.canvas.dispatch('pointerleave',point);
      assert.equal(h.callbacks.hover.at(-1)[0],null);
    } finally {h.scene.dispose();}
  }
});

test('a late frame across draw and shuffle samples the following field move at its native 50ms position',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:3};
    next.players[0].zones.deck.length=39;next.players[0].zones.spell=[{code:14558127,...at,position:8}];
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]},
      {id:2,type:'shuffle_hand',player:0,count:2},
      {id:3,type:'move',from:{player:0,location:2,sequence:1},to:at,from_position:1,to_position:8,card:{code:14558127}}];
    h.scene.update(next);h.tick(0);
    const [face]=h.objects(object=>object.userData.kind==='presentation-card'),record=face.userData.record;
    h.tick(700);assert.equal(record.shuffle.start,1700);
    h.tick(350);
    assert.equal(record.shuffle,null,'the completed shuffle cannot overwrite the next movement');
    assert.equal(record.motion.start,2000);assert.equal(record.motion.duration,400);assert.equal(record.motion.movementStep.toZone,'spell');
    // DOTween PathType.Linear traverses the sampled segments by distance.
    // Compute that distance independently from the shipping path sampler.
    const points=record.motion.path.map(point=>new Vector3(...point)),lengths=points.slice(1).map((point,index)=>point.distanceTo(points[index]));
    let remaining=lengths.reduce((sum,length)=>sum+length,0)*outQuad(50/400),expected;
    for(const [index,length] of lengths.entries()) {
      if(remaining<=length){expected=points[index].clone().lerp(points[index+1],remaining/length);break;}
      remaining-=length;
    }
    assert.ok(expected);assert.ok(record.group.position.distanceTo(expected)<1e-7,'the frame at2050ms displays50ms of the400ms native field path');
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card')[0],face,'the same travelling card continues onto the field');
    assert.equal(record.finalRecord.group.visible,false,'the authoritative field model waits for travel completion');
    h.tick(351);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(record.finalRecord.group.visible,true);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('animated hand faces retain their previous binding until the native shuffle refresh',()=>{
  for(const initiallyKnown of [false,true]) {
    const videos=[],h=harness({playerId:'observer',onElement:node=>{
      if(node.tag==='video'){Object.assign(node,{readyState:2,videoWidth:512,videoHeight:512,currentTime:0,play:()=>Promise.resolve(),pause(){}});videos.push(node);}
    }}),settings={video_card:true,dynamic_cards:[CODES[0]]},state={...handState(1,0,initiallyKnown,1),...settings};
    try {
      h.scene.update(state);
      for(let pass=0;pass<3;pass++)for(const request of [...h.requests])if(!request.texture.userData.assetReady)request.finish({width:590,height:860});
      h.tick(1000);const [record]=records(h),previous=record.material.map;
      if(initiallyKnown)assert.ok(previous.isCanvasTexture,'the fixture starts with an active animated face');
      const next={...shuffled(handState(1,0,!initiallyKnown,1)),...settings};
      h.scene.update(next);h.tick(0);
      for(let pass=0;pass<3;pass++)for(const request of [...h.requests])if(!request.texture.userData.assetReady)request.finish({width:590,height:860});
      for(const delta of [25,50,64]) {
        for(const video of videos)video.currentTime+=1/60;
        h.tick(delta);assert.equal(record.material.map,previous,'the animated frame updater cannot bypass the140ms shuffle gate');
      }
      h.tick(1);assert.notEqual(record.material.map,previous,'the refreshed face binds at140ms');
      h.tick(160);
      assert.equal(record.card.code,initiallyKnown?0:CODES[0]);
      if(initiallyKnown)assert.equal(record.material.map,record.backMaterial.map,'concealed animated cards finish with the sleeve');
      else assert.ok(record.material.map.isCanvasTexture,'revealed cards resume the animated artwork after shuffle');
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  }
});

test('a shuffled draw hands off at its final reordered slot without an extra hand reflow',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:2,animations:true});
    next.players[0].zones.deck.length=39;
    next.players[0].zones.hand[0].code=CODES[1];next.players[0].zones.hand[1].code=CODES[0];
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:CODES[1]}]},
      {id:2,type:'shuffle_hand',player:0,count:2}];
    h.scene.update(next);h.tick(0);
    const [face]=h.objects(object=>object.userData.kind==='presentation-card'),drawn=face.userData.record,final=drawn.finalRecord;
    assert.equal(drawn.motion.movementStep.toCard.sequence,1,'DRAW initially arrives at the second native slot');
    assert.equal(final.card.sequence,0,'SHUFFLE puts this same card in the first final slot');
    h.tick(700);assert.equal(drawn.shuffle.start,1700);
    h.tick(299);assert.ok(drawn.group.position.x< -1.99,'the travelling group reaches its reordered slot');
    h.tick(1);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(final.group.visible,true);assert.equal(final.motion,null,'handoff cannot invent another 100ms reflow');
    assert.ok(final.group.position.distanceTo(final.target.position)<1e-7);
    assert.ok(final.group.quaternion.angleTo(final.target.quaternion)<1e-7);
    assert.equal(final.group.position.x,-2,'the old DRAW target at +2 cannot overwrite the final SHUFFLE target');
    assert.equal(h.scene.pendingPresentationDuration,0,'both native phases finish at the planned 1000ms boundary');
    assert.equal(records(h).length,2);
  } finally {h.scene.dispose();}
});
