/** Shipping DRAW geometry keeps one card per arrival without shader churn. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene} from '../../../clients/web/lib/three/three.module.min.js';
import {nativeTemporalChangeDetector} from '../../../clients/web/native-duel-antialias.js';
import {nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

test('effect draws retain their bound face throughout travel and release each transient card once',()=>{
  const h=harness(),initial=snapshot({hand:1,animations:true});
  try {
    h.scene.update(initial);h.tick(1000);
    const next=snapshot({hand:3,animations:true});
    next.players[0].zones.deck.length=38;
    next.players[0].zones.hand[1].code=14558127;
    next.players[0].zones.hand[2].code=97268402;
    next.events=[{id:1,type:'draw',player:0,count:2,cards:[{code:14558127},{code:97268402}]}];
    h.scene.update(next);h.tick(1);
    const arrivals=h.objects(object=>object.userData.kind==='presentation-card')
      .map(object=>object.userData.record);
    assert.equal(arrivals.length,2);
    const materials=arrivals.map(record=>({map:record.material.map,version:record.material.version}));
    const start=arrivals.map(record=>record.group.position.clone());
    for(let frame=0;frame<24;frame++) {
      h.tick(16);
      for(const [index,record] of arrivals.entries()) {
        assert.equal(record.material.map,materials[index].map,'the known face stays on one two-sided card');
        assert.equal(record.material.version,materials[index].version,'unchanged artwork does not invalidate the GPU material every frame');
        assert.equal(record.finalRecord.group.visible,false,'only the travelling instance is drawn');
        assert.equal(record.finalRecord.shadow.visible,false,'a hidden final slot cannot leave a shadow');
      }
    }
    assert.ok(arrivals.every((record,index)=>record.group.position.distanceTo(start[index])>1));
    h.tick(400);h.tick(120);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    const hands=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand');
    assert.equal(hands.length,3);
    assert.ok(hands.every(object=>object.parent.visible));
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('field card grayscale is a live temporal input so changing its appearance cannot keep the previous face',()=>{
  const h=harness();
  try {
    h.scene.update(snapshot({monster:true}));h.tick();
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
    const changed=nativeTemporalChangeDetector(h.renderer.lastScene,h.scene.camera,new Scene());
    assert.equal(changed(),true);assert.equal(changed(),false);
    record.monochrome.value=.65;
    assert.equal(changed(),true,'changing the live shader appearance discards the old temporal image');
    assert.equal(changed(),false);
  } finally {h.scene.dispose();}
});

test('repeated snapshots preserve card GPU bindings and unchanged pile instance buffers',()=>{
  const h=harness(),state=snapshot({hand:3,monster:true,animations:true});
  try {
    h.scene.update(state);h.tick(1000);
    const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),
      materials=records.flatMap(record=>[record.material,record.backMaterial]),
      versions=materials.map(material=>material.version),
      piles=h.objects(object=>object.isInstancedMesh),buffers=piles.map(pile=>pile.instanceMatrix.version);
    for(let revision=1;revision<=8;revision++){h.scene.update({...state,revision});h.tick(16);}
    assert.deepEqual(materials.map(material=>material.version),versions,'polling does not invalidate unchanged front/back shader bindings');
    assert.deepEqual(piles.map(pile=>pile.instanceMatrix.version),buffers,'an unchanged deck does not upload its instance matrices again');
    assert.ok(records.every(record=>!record.highlight.visible&&!record.glow.visible),'invisible selection effects are culled');
  } finally {h.scene.dispose();}
});

test('animated effect draws retain one canvas binding across frames and snapshots',()=>{
  const videos=[],h=harness({onElement:node=>{
    if(node.tag==='video'){Object.assign(node,{readyState:2,videoWidth:512,videoHeight:512,currentTime:0,play:()=>Promise.resolve(),pause(){}});videos.push(node);}
  }}),base=snapshot({hand:1,animations:true});
  const settings={video_card:true,dynamic_cards:[14558127]};
  try {
    h.scene.update({...base,...settings});h.tick(1000);
    const next=snapshot({hand:2,animations:true});next.players[0].zones.deck.length=39;
    next.players[0].zones.hand[1].code=14558127;next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]}];
    h.scene.update({...next,...settings});
    // Complete all card/frame texture requests, including the template used
    // to mask video artwork into the original card illustration window.
    for(let pass=0;pass<3;pass++)for(const request of [...h.requests])if(!request.texture.userData.assetReady)request.finish({width:590,height:860});
    h.tick(320);
    const arrival=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record,
      canvas=arrival.material.map,version=arrival.material.version;
    assert.ok(canvas.isCanvasTexture);assert.equal(videos.length,1);
    for(let frame=0;frame<8;frame++) {
      videos[0].currentTime+=1/60;h.scene.update({...next,...settings,revision:frame+2});h.tick(16);
      assert.equal(arrival.material.map,canvas);assert.equal(arrival.material.version,version,'video texels update without alternating the canvas and static front');
      assert.equal(arrival.finalRecord.group.visible,false);
    }
  } finally {h.scene.dispose();}
});

test('the hand reflow preceding draw and shuffle reaches its native pose in100ms',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const hand=h.objects(object=>object.userData.kind==='card')[0].userData.record,next=snapshot({hand:3,animations:true});
    next.players[0].zones.deck.length=38;
    next.events=[{id:1,type:'draw',player:0,count:2},{id:2,type:'shuffle_hand',player:0,count:3}];
    h.scene.update(next);
    const layout=hand.handShufflePending.layout;assert.ok(layout);
    h.tick(100);
    assert.ok(hand.group.position.distanceTo(layout.position)<1e-8,'the native layout tween is not delayed by a second smoothing pass');
    assert.ok(hand.group.quaternion.angleTo(layout.quaternion)<1e-7);
  } finally {h.scene.dispose();}
});

test('a late first chain frame shares its authored resolution clock with the following effect draw',()=>{
  const h=harness(),base=snapshot({hand:1,monster:true,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:2,monster:true,animations:true}),at={player:0,location:4,sequence:0};
    next.players[0].zones.deck.length=39;
    next.events=[{id:1,type:'chain_resolving',number:1,chain_count:2,at,links:[{number:1,at,controller:0,card:base.players[0].zones.monster[0]}]},
      {id:2,type:'draw',player:0,count:1}];
    h.scene.update(next);h.tick(60);
    const arrival=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record,
      wait=nativeChainPlaybackDuration(950);
    assert.equal(arrival.motion.start,1000+wait);
    h.tick(wait+25-60);
    assert.equal(h.objects(object=>object.userData.kind==='native-chain-resolve-card').length,0,'the chain ends before its effect card starts travelling even after a late frame');
    assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
    assert.equal(arrival.finalRecord.group.visible,false);
  } finally {h.scene.dispose();}
});

test('effect draw and shuffle sample the same hand poses at60Hz,10Hz and after late frames',()=>{
  const phases=[280,740,900,1000];
  const sample=cadence=>{
    const h=harness(),base=snapshot({hand:1,animations:true}),result=[];
    try {
      h.scene.update(base);h.tick(1000);
      const next=snapshot({hand:3,animations:true});next.players[0].zones.deck.length=38;
      next.players[0].zones.hand[1].code=14558127;next.players[0].zones.hand[2].code=97268402;
      next.events=[{id:1,type:'draw',player:0,count:2},{id:2,type:'shuffle_hand',player:0,count:3}];
      h.scene.update(next);let elapsed=0;
      for(const phase of phases) {
        while(elapsed<phase){const step=Math.min(cadence,phase-elapsed);h.tick(step);elapsed+=step;}
        result.push(h.objects(object=>['card','presentation-card'].includes(object.userData.kind)&&object.parent.visible&&object.userData.record.zone==='hand')
          .map(object=>({code:object.userData.record.card.code,position:object.parent.position.toArray(),rotation:object.parent.quaternion.toArray()})).sort((a,b)=>a.code-b.code));
      }
      return result;
    } finally {h.scene.dispose();}
  };
  const expected=sample(1000/60);
  for(const actual of [sample(100),sample(240)])for(let phase=0;phase<phases.length;phase++) {
    assert.equal(actual[phase].length,expected[phase].length);
    for(let index=0;index<actual[phase].length;index++) {
      const a=actual[phase][index],b=expected[phase][index];assert.equal(a.code,b.code);
      assert.ok([...a.position.map((value,axis)=>value-b.position[axis]),...a.rotation.map((value,axis)=>value-b.rotation[axis])].every(value=>Math.abs(value)<1e-7),`hand pose at${phases[phase]}ms depends on render cadence`);
    }
  }
});
