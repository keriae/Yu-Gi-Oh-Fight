import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
import {createNativeChainSpot,nativeChainSpotTime} from '../../../clients/web/native-chain-spot.js';
import {sampleNativeChainTrack} from '../../../clients/web/native-chain-resolve.js';
import {cardPosition} from '../../../clients/web/duel-scene.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const native=NATIVE_CHAIN_RESOLVE.chainSpot;
test('ChainSpot enters its authored loops and clamps the native one-second end segment',()=>{
  assert.equal(nativeChainSpotTime('set',500),500);
  assert.equal(nativeChainSpotTime('set',1000),native.labels.ChainSetLoop[0]);
  assert.ok(Math.abs(nativeChainSpotTime('set',2500)-1166.666706)<1e-6);
  assert.equal(nativeChainSpotTime('set',0,true),native.labels.ChainSetLoop[0]);
  assert.equal(nativeChainSpotTime('resolve',0),native.labels.ChainResolveBegin[0]);
  assert.equal(nativeChainSpotTime('resolve',0,true),native.labels.ChainResolveLoop[0]);
  assert.equal(nativeChainSpotTime('end',0),native.labels.ChainResolveEnd[0]);
  assert.equal(nativeChainSpotTime('end',2000),native.labels.ChainResolveEnd[1]);
});

test('native digits retain their field planes, sprite pivots and separate two-digit offsets without a card wrap',()=>{
  for(const number of [3,37]) {
    const requests=[],position=new THREE.Vector3(20,5,10),spot=createNativeChainSpot({number,position,
      loadTexture:url=>{requests.push(url);return new THREE.Texture();},scale:[.8,1,.8]});
    const digits=spot.root.children.filter(mesh=>mesh.userData.kind==='native-chain-digit');
    assert.equal(digits.length,number<10?1:2);
    assert.ok(!spot.root.children.some(mesh=>mesh.name.includes('ChainWrap')));
    assert.equal(spot.root.children.filter(mesh=>mesh.userData.chainNumber===number).length,1);
    assert.equal(spot.base.userData.chainSpot,number);
    assert.ok(requests.includes(native.digits[number%10].sprite));
    if(number>=10)assert.ok(requests.includes(native.digits[Math.floor(number/10)].sprite));
    assert.ok(digits.every(mesh=>new THREE.Vector3(0,0,1).applyQuaternion(mesh.quaternion).distanceTo(new THREE.Vector3(0,1,0))<1e-6));
    const expected=number<10?[20,5.1,10]:[19.52,5.2,10];
    assert.ok(spot.number.position.distanceTo(new THREE.Vector3(...expected))<1e-9);
    assert.ok(Math.abs(spot.number.scale.x-.52)<1e-9);
    assert.ok(spot.base.position.distanceTo(new THREE.Vector3(20,5.05,10))<1e-9);
    const digit=native.digits[number<10?number:Math.floor(number/10)],box=new THREE.Box3().setFromBufferAttribute(spot.number.geometry.getAttribute('position'));
    assert.ok(Math.abs(box.min.x+digit.pivot[0]*digit.size[0])<1e-6);
    assert.ok(Math.abs(box.max.y-(1-digit.pivot[1])*digit.size[1])<1e-6);
    spot.dispose();
  }
});

test('native resolve swaps circle sprites, samples the original fade and disposes private resources once',()=>{
  const textures=[],spot=createNativeChainSpot({number:1,now:100,loadTexture:()=>{const texture=new THREE.Texture();textures.push(texture);return texture;}}),
    resolved=spot.root.children.find(mesh=>mesh.name==='ChainCircle_s_baseR');
  let privateDisposals=0,textureDisposals=0;
  for(const mesh of spot.root.children)for(const resource of [mesh.geometry,mesh.material])resource.addEventListener('dispose',()=>privateDisposals++);
  for(const texture of textures)texture.addEventListener('dispose',()=>textureDisposals++);
  assert.equal(spot.base.visible,true);assert.equal(resolved.visible,false);
  spot.resolve(400);spot.update(500);assert.equal(spot.base.visible,false);assert.equal(resolved.visible,true);
  spot.end(800);assert.equal(spot.update(1050),false);
  const colorTrack=native.tracks.find(track=>track.node===16&&track.property==='color'),sample=sampleNativeChainTrack(colorTrack,native.labels.ChainResolveEnd[0]+250);
  assert.ok(spot.number.material.opacity>0&&spot.number.material.opacity<1);assert.equal(spot.number.material.opacity,sample[3]);
  assert.equal(spot.update(1799),false);assert.equal(spot.update(1800),true);
  const scene=new THREE.Scene();scene.add(spot.root);spot.dispose();spot.dispose();
  assert.equal(scene.children.length,0);assert.equal(privateDisposals,8);assert.equal(textureDisposals,0,'shared scene textures remain cached');
});

test('reconnecting resumes the native loops and uses only native hand and pile height offsets',()=>{
  const resumed=createNativeChainSpot({number:1,now:300,settled:true,loadTexture:()=>new THREE.Texture()});
  assert.equal(resumed.sourceTime,native.labels.ChainSetLoop[0]);
  resumed.resolve(500,true);resumed.update(500);assert.equal(resumed.sourceTime,native.labels.ChainResolveLoop[0]);resumed.dispose();
  const h=harness(),state=snapshot({hand:2,monster:true,animations:true});
  state.players[0].zones.spell=[{code:83764718,position:1,location:8,sequence:0}];
  state.chains=[{number:1,at:{player:0,location:1,sequence:0}},{number:2,at:{player:0,location:8,sequence:0}},
    {number:3,at:{player:0,location:2,sequence:0}},{number:4,at:{player:0,location:4,sequence:0}}];
  h.scene.update(state);h.tick(1000);
  const marker=number=>h.objects(object=>object.userData.chainNumber===number)[0],deck=cardPosition(0,'deck',0);
  assert.ok(Math.abs(marker(1).position.y-(deck[1]+.11*state.players[0].zones.deck.length+.1))<1e-9);
  assert.ok(Math.abs(marker(1).scale.x-.65*.9)<1e-9);assert.ok(Math.abs(marker(2).scale.x-.65*.8)<1e-9);
  const hand=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand'&&object.userData.record.card.sequence===0)[0].userData.record;
  assert.ok(Math.abs(marker(3).position.y-hand.target.position.y-3.1)<1e-9);
  assert.ok(Math.abs(marker(4).position.y-.3)<1e-9,'field markers stay on the card plane');
  h.scene.update({...state,chains:[],events:[{id:1,type:'chain_end'}]});h.tick(1);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-spot').length,0,'CHAIN_END destroys every remaining spot immediately');h.scene.dispose();
});
