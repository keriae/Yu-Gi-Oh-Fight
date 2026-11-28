import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
import {createNativeChainResolve,nativeChainStackSpec,nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';

const links=count=>Array.from({length:count},(_,index)=>({number:index+1,controller:index%2,at:{player:index%2},card:{code:89631139+index}})),
  visible=node=>{for(let current=node;current;current=current.parent)if(!current.visible)return false;return true;};
test('CHAINED chooses its original stack director and the fourth-link branch from this queued link',()=>{
  assert.equal(nativeChainStackSpec({number:1}),null);
  const later={chains:links(7)};
  assert.equal(nativeChainStackSpec({number:2},later).variant,'DuelChainStack01');
  assert.equal(nativeChainStackSpec({number:2},later).duration,1433.333333);
  assert.equal(nativeChainStackSpec({number:3},later).duration,2100);
  assert.equal(nativeChainStackSpec({number:3},later).data,NATIVE_CHAIN_RESOLVE.stacks.DuelChainStack02);
  assert.equal(nativeChainStackSpec({number:4},later).data,NATIVE_CHAIN_RESOLVE.stacks.DuelChainStack02.fourPlus);
  assert.equal(nativeChainStackSpec({number:7},later).data,NATIVE_CHAIN_RESOLVE.stacks.DuelChainStack02.fourPlus);
  assert.equal(nativeChainStackSpec({number:2},{presentation:{chain:false}}),null);
  assert.equal(nativeChainStackSpec({number:2},{animations_enabled:false}),null);
});

test('stack timelines show the latest two, three or four full public cards on their native controller slots',()=>{
  for(const count of [2,3,4,7,12])for(const reverse of [false,true]) {
    const requests=[],cue=createNativeChainResolve({loadTexture:url=>{requests.push(url);return new THREE.Texture();}}),all=links(count);
    cue.playStack({id:count,number:count,links:all},{},0,player=>reverse?1-player:player);cue.update(nativeChainPlaybackDuration(1000));cue.scene.updateMatrixWorld(true);
    const active=cue.active,cards=active.data.renderers.filter(descriptor=>descriptor.kind==='card').map(descriptor=>active.renderers.get(descriptor.node)).filter(Boolean);
    assert.equal(active.root.userData.kind,'native-chain-stack');
    assert.equal(cards.length,Math.min(4,count));assert.ok(cards.every(visible));
    assert.deepEqual(cards.map(mesh=>mesh.userData.chainNumber).sort((a,b)=>a-b),all.slice(-4).map(link=>link.number));
    assert.ok(all.slice(-4).every(link=>requests.includes(`/card-image/${link.card.code}`)));
    const opposite=active.data.nodes.filter(node=>/^ChainCardSet[ABCD][LR]Offset$/.test(node.name)).filter(node=>{
      const letter=node.name.match(/^ChainCardSet([ABCD])/)[1],number=count-['D','C','B','A'].indexOf(letter),link=all.find(link=>link.number===number);
      return !link||node.name.endsWith((reverse?1-link.controller:link.controller)===0?'ROffset':'LOffset');
    });
    assert.ok(opposite.every(node=>!visible(active.nodes[active.data.nodes.indexOf(node)])));
    if(count>=10)assert.ok(requests.includes(active.data.digits[Math.floor(count/10)].sprite));
    cue.dispose();
  }
});

test('the C03 and C04 authored scale tracks stay distinct while connector hiding follows adjacent owners',()=>{
  const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});
  const scales=[];
  for(const number of [3,4]) {
    cue.playStack({number,links:links(number)},{},0);cue.update(nativeChainPlaybackDuration(1150));
    const node=cue.active.data.nodes.findIndex(node=>node.name==='ChainCardSetDL');scales.push(cue.active.nodes[node].scale.toArray());
    assert.ok(cue.active.nodes.every(node=>Math.abs(node.quaternion.length()-1)<1e-9),'Unity rotations remain normalized between exported samples');
  }
  assert.notDeepEqual(scales[0],scales[1]);
  const all=links(4).map(link=>({...link,controller:0,at:{player:0}}));cue.playStack({number:4,links:all},{},0);cue.update(nativeChainPlaybackDuration(1000));
  const active=cue.active,cross=active.data.nodes.map((node,index)=>({node,index})).filter(({node})=>/^ChainStraight[ABC][LR]to[BCD][LR]$/.test(node.name));
  assert.equal(cross.length,6);assert.ok(cross.every(({index})=>active.forcedHidden.has(index)));
  cue.dispose();
});

test('native stack sound timings play once, use the correct chain-number sound and honor playback speed',()=>{
  for(const count of [2,3,4,5]) {
    const sounds=[],cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture(),onSound:label=>sounds.push(label)});
    cue.playStack({number:count,links:links(count)},{},100);
    const firstTime=Math.min(...[...(cue.active.data.sounds||[]),...(cue.active.extraSounds||[])].map(sound=>sound.time)),
      firstAt=100+nativeChainPlaybackDuration(firstTime,2);
    assert.equal(sounds.length,0);cue.update(firstAt-.01,2);assert.equal(sounds.length,0);cue.update(firstAt+.01,2);assert.equal(sounds.length,1);
    const secondAt=100+nativeChainPlaybackDuration(count===2?650:767,2);
    cue.update(secondAt-.01,2);assert.equal(sounds.length,1);cue.update(secondAt+.01,2);
    assert.equal(sounds.length,2);assert.equal(sounds[0],count===2?'SE_DUELCHAIN_STACK01':'SE_DUELCHAIN_STACK02');
    assert.equal(sounds[1],count===2?'SE_DUEL_CHAIN_NUMEFF_01_2nd':`SE_DUEL_CHAIN_NUMEFF_0${Math.min(3,count-2)}`);
    cue.update(1200,2);assert.equal(cue.active,null);assert.equal(cue.scene.children.length,0);assert.equal(sounds.length,2);cue.dispose();
  }
});

test('stack image loading never reveals another pending card or replays textures after disposal',()=>{
  const textures=new Map(),cue=createNativeChainResolve({loadTexture:url=>{const texture=new THREE.Texture();texture.userData.assetReady=false;textures.set(url,texture);return texture;}}),all=links(2);
  cue.playStack({number:2,links:all},{},0);cue.update(nativeChainPlaybackDuration(1000));
  const cards=cue.active.data.renderers.filter(descriptor=>descriptor.kind==='card').map(descriptor=>cue.active.renderers.get(descriptor.node)).filter(Boolean);
  assert.ok(cards.every(mesh=>!mesh.visible));textures.get(`/card-image/${all[0].card.code}`).userData.assetReady=true;cue.update(nativeChainPlaybackDuration(1001));
  assert.equal(cards.find(mesh=>mesh.userData.chainNumber===1).visible,true);assert.equal(cards.find(mesh=>mesh.userData.chainNumber===2).visible,false);
  cue.clear();textures.get(`/card-image/${all[1].card.code}`).userData.assetReady=true;cue.update(nativeChainPlaybackDuration(1002));
  assert.equal(cue.scene.children.length,0);cue.dispose();
});
