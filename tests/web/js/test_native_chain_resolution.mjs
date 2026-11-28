import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
import {createNativeChainResolve,nativeChainResolveSpec,nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const links=[{number:1,controller:0,at:{player:0,location:4,sequence:0},card:{code:89631139}},
  {number:2,controller:1,at:{player:1,location:8,sequence:0},card:{code:14558127}}];
test('the native director selection and 830ms continuation use the queued chain count',()=>{
  const state={chains:[{number:3}],animations_enabled:true};
  assert.equal(nativeChainResolveSpec({number:2,chain_count:2},state).offset,0,'a newer chain must not skip this queued first resolve');
  assert.equal(nativeChainResolveSpec({number:2,chain_count:3},state).offset,830);
  assert.equal(nativeChainResolveSpec({number:1,chain_count:3},state).duration,950);
  assert.equal(nativeChainResolveSpec({number:1,chain_count:1},state),null);
  assert.equal(nativeChainResolveSpec({number:2,chain_count:2},{presentation:{chain:false}}),null);
});

test('native timelines display public controller slots, matching digit sprites and original sampled poses',()=>{
  const requests=[],sounds=[],cue=createNativeChainResolve({loadTexture:url=>{requests.push(url);return new THREE.Texture();},onSound:label=>sounds.push(label)}),
    event={id:1,number:2,chain_count:2,links};
  cue.play(event,{},0);cue.update(nativeChainPlaybackDuration(1250),1,16/9);cue.scene.updateMatrixWorld(true);
  const active=cue.active,visible=node=>{for(let object=node;object;object=object.parent)if(!object.visible)return false;return true;},
    cards=active.data.renderers.filter(renderer=>renderer.kind==='card').map(renderer=>active.renderers.get(renderer.node)).filter(mesh=>mesh&&visible(mesh));
  assert.deepEqual(cards.map(mesh=>mesh.userData.cardCode).sort(),[14558127,89631139]);
  cue.camera.updateMatrixWorld(true);
  assert.ok(cards.every(mesh=>{const point=mesh.getWorldPosition(new THREE.Vector3()).project(cue.camera);return point.z>-1&&point.z<1&&Math.abs(point.x)<1&&Math.abs(point.y)<1;}),'the reflected native camera must face the cards');
  assert.ok(active.data.nodes.filter(node=>node.name==='ChainCardSetDLOffset'||node.name==='ChainCardSetCROffset').every(node=>!visible(active.nodes[active.data.nodes.indexOf(node)])));
  const digit=active.data.digits[2].sprite;assert.ok(requests.includes(digit));
  assert.ok(sounds.includes('SE_DUELCHAIN_RESOLVE02'));
  const sample=active.data.tracks.find(track=>track.property==='position'),index=75;
  assert.deepEqual(active.nodes[sample.node].position.toArray(),sample.values[index].map((value,axis)=>axis===2?-value:value));
  cue.update(1900);assert.equal(cue.active,null);assert.equal(cue.scene.children.length,0);cue.dispose();
});

test('chain resolution requests full card images, hides unloaded faces and reveals each completed texture without art fallback',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),codes=links.map(link=>link.card.code),
    visible=node=>{for(let object=node;object;object=object.parent)if(!object.visible)return false;return true;};
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;
    next.events=[{id:1,type:'chain_resolving',number:2,chain_count:2,at:links[1].at,links}];
    h.scene.update(next);h.tick(1);h.tick(nativeChainPlaybackDuration(1250));
    const cards=h.objects(object=>object.userData.kind==='native-chain-resolve-card'),
      requests=codes.map(code=>h.requests.find(request=>request.url===`/card-image/${code}?width=352`));
    assert.equal(cards.length,2);assert.ok(requests.every(Boolean),'both public cards use the full card-image endpoint');
    assert.equal(h.requests.some(request=>/^\/card-art\//.test(request.url)),false);
    assert.ok(cards.every(card=>card.material.map.userData.assetReady===false&&!card.visible));
    assert.ok(cards.every(card=>!visible(card)),'a placeholder must not flash while the native director is displaying these slots');
    const firstImage={width:512,height:744},first=requests[0];first.finish(firstImage);h.tick(1);
    const firstCard=cards.find(card=>card.userData.cardCode===codes[0]),secondCard=cards.find(card=>card.userData.cardCode===codes[1]);
    assert.equal(firstCard.material.map,first.texture);assert.equal(firstCard.material.map.image,firstImage);
    assert.equal(visible(firstCard),true);assert.equal(visible(secondCard),false,'loading one card cannot reveal the other pending image');
    const secondImage={width:512,height:744};requests[1].finish(secondImage);h.tick(1);
    assert.equal(secondCard.material.map,requests[1].texture);assert.equal(secondCard.material.map.image,secondImage);
    assert.ok(cards.every(visible));assert.equal(h.requests.some(request=>/^\/card-art\//.test(request.url)),false);
  } finally {h.scene.dispose();}
});

test('full chain resolution drains before effect draws, honors speed and clears on seek',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const next=structuredClone(base);next.revision=1;next.players[0].zones.hand=[{code:89631139,location:2,sequence:0,position:1}];next.players[0].zones.deck.length=39;
  next.events=[{id:1,type:'chain_resolving',number:2,chain_count:2,at:links[1].at,links},
    {id:2,type:'draw',player:0,count:1,cards:[{code:89631139}]},{id:3,type:'chain_solved',number:2},{id:4,type:'chain_end'}];
  h.scene.update(next);h.tick(1);h.tick(nativeChainPlaybackDuration(1000));
  assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-resolve').length,1);
  h.tick(900);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
  for(let i=0;i<20;i++)h.tick(100);assert.equal(h.scene.pendingPresentationDuration,0);
  const later={...next,revision:2,events:[...next.events,{id:5,type:'chain_resolving',number:2,chain_count:2,at:links[1].at,links}]};
  h.scene.update(later);h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-chain-resolve').length,1);
  h.scene.update(later,{seek:true});h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-chain-resolve').length,0);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('effect negation repeat messages do not replay and a disabled field card retains native monochrome',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const next=structuredClone(base);next.revision=1;next.players[0].zones.monster[0].status=1;
  const at={player:0,location:4,sequence:0};next.events=[{id:1,type:'chain_negated',native_message:76,negation_kind:'effect',number:1,at,card:next.players[0].zones.monster[0]},
    {id:2,type:'chain_negated',native_message:76,negation_kind:'effect',repeated:true,number:1,at}];
  h.scene.update(next);h.tick(1);h.tick(100);const record=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  assert.equal(record.monochrome.value,1);
  for(let i=0;i<15;i++)h.tick(100);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);assert.equal(record.monochrome.value,1);
  assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,0);h.scene.dispose();
});
