import test from 'node:test';
import assert from 'node:assert/strict';
import {Raycaster,Vector2,Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const oldSleeve='/shuffle-old-sleeve.png',newSleeve='/shuffle-new-sleeve.png';

function fixture(ghost=false) {
  const h=harness(),base=snapshot({hand:1,animations:true});
  base.revision=1;base.card_language='zh-CN';base.card_style='OCG';
  base.players[0].appearance={protector:{id:1,image:oldSleeve}};
  h.scene.update(base);h.tick(1000);
  const next=structuredClone(base);next.revision=2;
  if(ghost) {
    next.players[0].zones.hand.push({...next.players[0].zones.hand[0],code:14558127,sequence:1});
    next.players[0].zones.deck.length=39;
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]},
      {id:2,type:'shuffle_hand',player:0,count:2}];
  } else next.events=[{id:1,type:'shuffle_hand',player:0,count:1}];
  h.scene.update(next);h.tick(0);
  const record=h.objects(object=>object.userData.kind===(ghost?'presentation-card':'card'))[0].userData.record;
  if(ghost)h.tick(700);
  assert.ok(record.shuffle,'the fixture reaches an active native hand shuffle');
  return {h,next,record,code:ghost?14558127:89631139};
}
function faceTexture(h,code,locale,style) {
  const url=`/card-image/${code}?locale=${locale}&style=${style}&width=352`,request=h.requests.find(request=>request.url===url);
  assert.ok(request,`the requested face must use ${url}`);
  return request.texture;
}

for(const ghost of [false,true])for(const at of ghost?[75,150]:[75,139,140,225]) {
  test(`${ghost?'DRAW shuffle ghost':'hand shuffle'} keeps a language change made at ${at}ms through its final visible frame`,()=>{
    const {h,next,record,code}=fixture(ghost),previous=record.material.map;
    let released=0;record.material.addEventListener('dispose',()=>released++);
    try {
      h.tick(at);const version=record.material.version,updated={...next,card_language:'en-US'};
      h.scene.update(updated);h.tick(0);
      const expected=faceTexture(h,code,'en-US','OCG');assert.notEqual(expected,previous);
      if(at<140) {
        assert.equal(record.material.map,previous,'changing settings cannot reveal the new face before140ms');
        assert.equal(record.material.version,version,'the guard does not recompile an unchanged binding');
        h.tick(139-at);assert.equal(record.material.map,previous);
        h.tick(1);assert.equal(record.material.map,expected,'the native140ms refresh uses the latest language');
      } else assert.equal(record.material.map,expected,'an already refreshed shuffle accepts new settings immediately');
      const boundVersion=record.material.version;
      h.tick(299-Math.max(at,140));
      assert.equal(record.material.map,expected);assert.equal(record.material.version,boundVersion,'later shuffle frames retain the existing GPU binding');
      h.tick(1);h.tick(1000);
      const final=ghost?record.finalRecord:record;
      assert.equal(final.material.map,expected,'a settings update is not lost when the shuffle releases its texture guard');
      assert.equal(final.group.visible,true);assert.equal(h.scene.pendingPresentationDuration,0);
      if(ghost){assert.equal(record.group.parent,null);assert.equal(released,1,'the travelling card releases its material exactly once');}
      else assert.equal(record.material.version,boundVersion);
    } finally {h.scene.dispose();}
  });
}

for(const at of [75,150]) {
  test(`a hand style change at ${at}ms survives the shuffle texture gate`,()=>{
    const {h,next,record,code}=fixture(),previous=record.material.map;
    try {
      h.tick(at);h.scene.update({...next,card_style:'RUSH_DUEL'});h.tick(0);
      const expected=faceTexture(h,code,'zh-CN','RUSH_DUEL');assert.notEqual(expected,previous);
      if(at<140){assert.equal(record.material.map,previous);h.tick(140-at);}
      assert.equal(record.material.map,expected);
      h.tick(300-Math.max(at,140));h.tick(1000);
      assert.equal(record.material.map,expected);assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}

for(const ghost of [false,true]) {
  test(`${ghost?'DRAW shuffle ghost':'hand shuffle'} displays a changed sleeve while its face refresh remains gated`,()=>{
    const {h,next,record}=fixture(ghost),previousFace=record.material.map,previousBack=record.backMaterial.map;
    try {
      h.tick(75);const updated=structuredClone(next);updated.players[0].appearance.protector={id:2,image:newSleeve};
      h.scene.update(updated);h.tick(0);
      const expected=h.requests.find(request=>request.url===newSleeve)?.texture;assert.ok(expected);
      assert.notEqual(expected,previousBack);assert.equal(record.backMaterial.map,expected);
      assert.equal(record.material.map,previousFace,'updating the visible back does not bypass the face140ms gate');
      record.group.updateMatrixWorld(true);
      const point=h.point(record.group.getWorldPosition(new Vector3()).toArray()),ray=new Raycaster();
      ray.setFromCamera(new Vector2((point.clientX-h.rect.left)/h.rect.width*2-1,1-(point.clientY-h.rect.top)/h.rect.height*2),h.scene.camera);
      assert.ok(ray.intersectObject(record.reverse,false).length>0,'the new sleeve belongs to the currently displayed physical side');
      assert.equal(ray.intersectObject(record.face,false).length,0);
      h.tick(225);h.tick(1000);
      const final=ghost?record.finalRecord:record;
      assert.equal(final.backMaterial.map,expected);assert.equal(final.group.visible,true);
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}
