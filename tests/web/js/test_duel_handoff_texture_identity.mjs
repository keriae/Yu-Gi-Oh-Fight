import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {resolveSceneHit} from '../../../clients/web/duel-scene.js';
import {createDuelTextureSourceCache} from '../../../clients/web/duel-texture-source-cache.js';
import {originalResourceURL,setResourceURLResolver} from '../../../clients/web/resource-cache.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const V=97268402,A=89631139,T=38120068,W=71039903,S=8240199;
const hand=(codes,owner)=>codes.map((code,sequence)=>({code,player:owner,location:2,sequence,position:1,name:String(code)}));
const models=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);
const permanent=h=>models(h).filter(record=>record.face.userData.kind==='card'&&record.zone==='hand').sort((a,b)=>a.card.sequence-b.card.sequence);
const shownCode=record=>record.material.map.image?.cardCode;

function clickablePoint(h,record) {
  const targets=permanent(h).flatMap(record=>[record.face,record.reverse]),ray=new THREE.Raycaster();
  h.renderer.lastScene.updateMatrixWorld(true);
  for(let y=-.4;y<=.4;y+=.1)for(let x=-.45;x<=.45;x+=.1) {
    const point=new THREE.Vector3(x*6.2,y*9.03,0).applyMatrix4(record.face.matrixWorld).project(h.scene.camera);
    ray.setFromCamera(new THREE.Vector2(point.x,point.y),h.scene.camera);
    if(resolveSceneHit(ray.intersectObjects(targets,false))?.userData.record!==record)continue;
    return {clientX:h.rect.left+(point.x+1)*h.rect.width/2,clientY:h.rect.top+(1-point.y)*h.rect.height/2};
  }
  throw new Error('The card has no visible selectable area');
}

for(const owner of [0,1])for(const blob of [false,true])for(const elapsed of [0,850]) {
  test(`opening hand keeps Stone's face after draw/shuffle and consecutive departures (owner ${owner}, Blob ${blob}, ${elapsed}ms)`,async t=>{
    const forward=new Map(),reverse=new Map();let objectId=0,now=1000;
    if(blob) {
      setResourceURLResolver(url=>{
        if(!url.startsWith('/card-image/'))return url;
        if(!forward.has(url)){const value='blob:topology-'+(++objectId);forward.set(url,value);reverse.set(value,url);}
        return forward.get(url);
      },url=>reverse.get(url)||url);
      t.after(()=>setResourceURLResolver(null,null));
    }
    const h=harness({width:1208,height:1081,rect:{width:1208,height:1081},playerId:owner?'B':'A',
      openingDraw:true,presentationClock:{now:()=>now},textureSources:createDuelTextureSourceCache()}),
      base=snapshot({hand:0,viewer:owner,animations:true}),loaded=new Set(),finish=()=>{
        for(const request of h.requests)if(!loaded.has(request)) {
          loaded.add(request);request.finish({width:352,height:512,
            cardCode:Number(/^\/card-image\/(\d+)/.exec(originalResourceURL(request.url))?.[1]||0)});
        }
      },settle=async()=>{
        for(let frame=0;frame<120;frame++){now+=50;h.tick(0);finish();await Promise.resolve();}
      };
    base.revision=1;base.scene_id='light-court';base.players[owner].zones.hand=hand([A,S,V,T,T],owner);
    base.events=[{id:1,type:'draw',player:owner,count:5,cards:base.players[owner].zones.hand}];
    try {
      h.scene.update(base);finish();await settle();
      assert.deepEqual(permanent(h).map(shownCode),[A,S,V,T,T]);
      const draw=structuredClone(base);draw.revision=2;draw.players[owner].zones.deck.length=39;
      draw.players[owner].zones.hand=hand([A,T,W,T,S,V],owner);
      draw.events.push({id:2,type:'draw',player:owner,count:1,cards:[{code:W}]},
        {id:3,type:'shuffle_hand',native_message:33,player:owner,count:6,cards:draw.players[owner].zones.hand});
      h.scene.update(draw);finish();h.tick(0);now+=elapsed;h.tick(0);
      const summon=structuredClone(draw);summon.revision=3;summon.players[owner].zones.hand=hand([A,T,W,T,V],owner);
      summon.players[owner].zones.monster=[{code:S,player:owner,location:4,sequence:1,position:1}];
      summon.events.push({id:4,type:'move',from:{player:owner,location:2,sequence:4},
        to:{player:owner,location:4,sequence:1},from_position:1,to_position:1,card:{code:S}});
      h.scene.update(summon);finish();h.tick(0);now+=elapsed;h.tick(0);
      const final=structuredClone(summon);final.revision=4;final.players[owner].zones.hand=hand([A,T,W,T],owner);
      final.players[owner].zones.grave=[{code:V,player:owner,location:16,sequence:0,position:1}];
      final.events.push({id:5,type:'move',from:{player:owner,location:2,sequence:4},
        to:{player:owner,location:16,sequence:0},from_position:1,to_position:1,card:{code:V}});
      final.prompt={id:'stone-summon',kind:11,actions:[{id:'summon-stone',kind:'summon',card:final.players[owner].zones.hand[2]}]};
      h.scene.update(final);finish();h.tick(0);
      // Only presentation frames follow: another poll cannot repair a stale
      // face left behind by a reused hand slot or an old travelling model.
      await settle();
      const records=permanent(h);
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      assert.deepEqual(records.map(record=>record.card.code),[A,T,W,T]);
      assert.deepEqual(records.map(shownCode),[A,T,W,T]);
      for(const record of records) {
        assert.equal(record.presentationHidden,null);assert.equal(record.handShufflePending,null);
        assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
      }
      const point=clickablePoint(h,records[2]);h.scene.canvas.dispatch('click',{...point,detail:1});
      assert.equal(h.callbacks.card.at(-1)[0].code,W);
      assert.equal(h.callbacks.card.at(-1)[1].sequence,2);
      assert.equal(records[2].appealed,true);assert.equal(shownCode(records[2]),W);
      assert.equal(records[2].actions[0].id,'summon-stone');
      for(let frame=0;frame<5;frame++)h.tick(16);
      assert.deepEqual(records.map(shownCode),[A,T,W,T]);
    } finally {h.scene.dispose();}
  });
}

test('inspecting Stone while Veiler remains selected keeps both physical faces and the selected action identity',()=>{
  let now=1000;
  const h=harness({width:1208,height:1081,rect:{width:1208,height:1081},
    presentationClock:{now:()=>now},textureSources:createDuelTextureSourceCache()}),base=snapshot({hand:0,animations:true});
  base.scene_id='light-court';base.players[0].zones.hand=hand([V,W],0);
  base.prompt={id:'veiler-action',kind:11,actions:[{id:'summon-veiler',kind:'summon',card:base.players[0].zones.hand[0]}]};
  try {
    h.scene.update(base);
    for(const request of h.requests)request.finish({width:352,height:512,
      cardCode:Number(/^\/card-image\/(\d+)/.exec(originalResourceURL(request.url))?.[1]||0)});
    h.tick(0);
    const [veiler,stone]=permanent(h),point=clickablePoint(h,veiler);
    h.scene.canvas.dispatch('click',{...point,detail:1});
    for(let frame=0;frame<30;frame++){now+=16;h.tick(0);}
    h.scene.canvas.dispatch('pointermove',clickablePoint(h,stone));
    assert.equal(h.callbacks.card.at(-1)[0].code,V);
    assert.equal(h.callbacks.hover.at(-1)[0].code,W,'the reader can inspect another physical card');
    assert.equal(veiler.appealed,true);assert.equal(veiler.actions[0].id,'summon-veiler');
    assert.equal(stone.appealed,false);
    assert.deepEqual([shownCode(veiler),shownCode(stone)],[V,W]);
    h.scene.canvas.dispatch('pointerleave');
    assert.equal(h.callbacks.hover.at(-1)[0],null);
    assert.equal(veiler.appealed,true);assert.deepEqual([shownCode(veiler),shownCode(stone)],[V,W]);
  } finally {h.scene.dispose();}
});

for(const textureOwner of ['activation','confirmation','new-presentation']) {
  test(`an old movement handoff cannot overwrite a ${textureOwner} texture owner`,()=>{
    let now=1000;
    const h=harness({presentationClock:{now:()=>now},textureSources:createDuelTextureSourceCache()}),base=snapshot({hand:0,animations:true});
    base.revision=1;base.players[0].zones.hand=hand([T,A,T],0);
    const texture=new THREE.Texture({width:352,height:512,cardCode:555});
    try {
      h.scene.update(base);for(const request of h.requests)request.finish();h.tick(0);
      const next=structuredClone(base);next.revision=2;next.players[0].zones.hand=hand([V,A,T,T],0);next.players[0].zones.deck.length=39;
      next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:V}]},
        {id:2,type:'shuffle_hand',native_message:33,player:0,count:4,cards:next.players[0].zones.hand}];
      h.scene.update(next);for(const request of h.requests)request.finish();h.tick(0);
      const final=permanent(h)[0],ghost=final.presentationHidden;
      assert.ok(ghost,'the final slot waits behind its travelling model');
      if(textureOwner==='activation')final.activation={texture,zone:'monster',start:now,duration:20000,baseScale:1};
      else if(textureOwner==='confirmation')final.confirmation={texture,zone:'hand',start:now+500,duration:1000,started:true,hidden:false};
      else {final.presentationHidden={newer:true};final.material.map=texture;}
      for(let frame=0;frame<60&&ghost.group.parent;frame++){now+=50;h.tick(0);}
      assert.equal(ghost.group.parent,null,'the old movement finished and released its model');
      assert.equal(final.material.map,texture,'handoff must preserve the current texture owner');
      if(textureOwner==='new-presentation')assert.equal(final.presentationHidden.newer,true);
    } finally {h.scene.dispose();texture.dispose();}
  });
}

for(const initial of [[T,A,T],[T,V,A],[V,A,T]])for(const owner of [0,1])for(const blob of [false,true]) {
  test(`DRAW then SHUFFLE hands off current faces without another snapshot (${initial}, owner ${owner}, Blob ${blob})`,async t=>{
    const forward=new Map(),reverse=new Map();let objectId=0,now=1000;
    if(blob) {
      setResourceURLResolver(url=>{
        if(!url.startsWith('/card-image/'))return url;
        if(!forward.has(url)){const value='blob:handoff-'+(++objectId);forward.set(url,value);reverse.set(value,url);}
        return forward.get(url);
      },url=>reverse.get(url)||url);
      t.after(()=>setResourceURLResolver(null,null));
    }
    const h=harness({width:1208,height:1081,rect:{width:1208,height:1081},playerId:owner?'B':'A',
      presentationClock:{now:()=>now},textureSources:createDuelTextureSourceCache()}),base=snapshot({hand:0,viewer:owner,animations:true});
    base.revision=1;base.scene_id='light-court';base.players[owner].zones.hand=hand(initial,owner);
    base.players[owner].zones.deck=Array.from({length:40},()=>({code:0}));
    const loaded=new Set(),finish=()=>{
      for(const request of h.requests)if(!loaded.has(request)) {
        loaded.add(request);const source=originalResourceURL(request.url),code=Number(/^\/card-image\/(\d+)/.exec(source)?.[1]||0);
        request.finish({width:352,height:512,cardCode:code});
      }
    };
    try {
      h.scene.update(base);finish();h.tick(0);
      const next=structuredClone(base),codes=[V,A,T,T];next.revision=2;next.players[owner].zones.hand=hand(codes,owner);next.players[owner].zones.deck.length=39;
      next.prompt={id:'veiler-summon',kind:11,actions:[{id:'summon-veiler',kind:'summon',card:next.players[owner].zones.hand[0]}]};
      next.events=[{id:1,type:'draw',player:owner,count:1,cards:[{code:initial.includes(V)?T:V}]},
        {id:2,type:'shuffle_hand',native_message:33,player:owner,count:4,cards:next.players[owner].zones.hand}];
      h.scene.update(next);finish();h.tick(0);
      // Drive only RAF time. No authoritative poll is allowed to repair the
      // material after the travelling shuffle models hand off their slots.
      for(let frame=0;frame<120;frame++){now+=50;h.tick(0);finish();await Promise.resolve();}
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      const final=permanent(h);
      assert.deepEqual(final.map(record=>record.card.code),codes);
      assert.deepEqual(final.map(shownCode),codes,'current physical slots must show their current identities');
      for(let frame=0;frame<5;frame++)h.tick(16);
      assert.deepEqual(final.map(shownCode),codes,'a frozen clock and unchanged transport keep the right faces');
      const point=clickablePoint(h,final[0]);h.scene.canvas.dispatch('click',{...point,detail:1});
      assert.equal(h.callbacks.card.at(-1)[0].code,V);
      assert.equal(final[0].appealed,true);assert.equal(shownCode(final[0]),V);
      assert.equal(final[0].actions[0].kind,'summon');
    } finally {h.scene.dispose();}
  });
}
