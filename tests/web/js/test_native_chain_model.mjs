import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
import {createNativeChainResolve,nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';
import {createNativeChainSpot} from '../../../clients/web/native-chain-spot.js';

const links=[1,2,3,4].map(number=>({number,controller:number%2,at:{player:number%2},card:{code:89631139+number}}));
test('the exported native card render state retains back-face culling and normal 3D depth writes',()=>{
  const variants=[...Object.values(NATIVE_CHAIN_RESOLVE.variants),...Object.values(NATIVE_CHAIN_RESOLVE.stacks),NATIVE_CHAIN_RESOLVE.stacks.DuelChainStack02.fourPlus];
  for(const variant of variants)for(const renderer of variant.renderers.filter(renderer=>renderer.kind==='card'))
    assert.deepEqual(renderer.renderState,{cull:2,depthWrite:true,depthTest:4,srcBlend:5,dstBlend:10,renderQueue:3000});
});

test('native chain sprites retain their individual source depth states and transparent queues',()=>{
  const variants=[...Object.values(NATIVE_CHAIN_RESOLVE.variants),...Object.values(NATIVE_CHAIN_RESOLVE.stacks),NATIVE_CHAIN_RESOLVE.stacks.DuelChainStack02.fourPlus];
  for(const variant of variants)for(const renderer of variant.renderers.filter(renderer=>renderer.kind!=='card')) {
    assert.equal(renderer.renderState.cull,0);assert.equal(renderer.renderState.depthWrite,false);
    if(renderer.spriteScaler)assert.deepEqual(renderer.renderState,{cull:0,depthWrite:false,depthTest:0,srcBlend:5,dstBlend:10,renderQueue:2993});
    else assert.deepEqual(renderer.renderState,{cull:0,depthWrite:false,depthTest:4,srcBlend:1,dstBlend:10,renderQueue:3000});
  }
  const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});
  for(const number of [1,2,3]) {
    cue.play({number,chain_count:3,links},{},0);
    for(const descriptor of cue.active.data.renderers.filter(renderer=>renderer.kind!=='card')) {
      const mesh=cue.active.renderers.get(descriptor.node);if(!mesh)continue;
      assert.equal(mesh.material.depthTest,descriptor.renderState.depthTest!==0);assert.equal(mesh.material.depthWrite,false);
      assert.equal(mesh.material.depthFunc,descriptor.renderState.depthTest===4?THREE.LessEqualDepth:THREE.AlwaysDepth);
      assert.equal(mesh.material.side,THREE.DoubleSide);assert.equal(mesh.material.transparent,true);
      assert.equal(mesh.renderOrder,descriptor.sorting_order);
    }
  }
  cue.dispose();
});

test('reflected native card triangles expose the full image from the front and cull its reverse',()=>{
  const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});cue.play({number:2,chain_count:2,links},{},0);cue.update(nativeChainPlaybackDuration(1250));
  const active=cue.active,descriptor=active.data.renderers.find(renderer=>renderer.kind==='card'&&active.renderers.has(renderer.node)),mesh=active.renderers.get(descriptor.node),
    original=active.data.geometries[descriptor.geometry],indices=mesh.geometry.index.array;
  assert.equal(mesh.material.side,THREE.FrontSide);assert.equal(mesh.material.depthTest,true);assert.equal(mesh.material.depthWrite,true);
  assert.equal(mesh.material.depthFunc,THREE.LessEqualDepth);
  for(let index=0;index<indices.length;index+=3)assert.deepEqual([...indices.slice(index,index+3)],
    [original.indices[index],original.indices[index+2],original.indices[index+1]]);
  const flat=new THREE.Mesh(mesh.geometry,mesh.material);flat.updateMatrixWorld(true);
  assert.ok(new THREE.Raycaster(new THREE.Vector3(0,10,0),new THREE.Vector3(0,-1,0)).intersectObject(flat).length>0);
  assert.equal(new THREE.Raycaster(new THREE.Vector3(0,-10,0),new THREE.Vector3(0,1,0)).intersectObject(flat).length,0);
  const box=new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position'));
  assert.ok(Math.abs(box.getSize(new THREE.Vector3()).x/box.getSize(new THREE.Vector3()).z-5.9/8.6)<1e-7);
  cue.dispose();
});

test('both controller slots keep native fronts visible during the stack and resolution directors',()=>{
  const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});
  for(const stack of [false,true])for(const number of stack?[2,3,4]:[1,2,3]) {
    if(stack)cue.playStack({number,links},{},0);else cue.play({number,chain_count:3,links},{},0);
    const duration=cue.active.duration;
    for(const time of [0,157,Math.min(1000,duration-1)]) {
      cue.update(nativeChainPlaybackDuration(time));cue.scene.updateMatrixWorld(true);cue.camera.updateMatrixWorld(true);
      const active=cue.active;
      for(const descriptor of active.data.renderers.filter(renderer=>renderer.kind==='card')) {
        const mesh=active.renderers.get(descriptor.node);if(!mesh)continue;
        const normal=new THREE.Vector3(0,1,0).applyQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion())),
          direction=cue.camera.getWorldPosition(new THREE.Vector3()).sub(mesh.getWorldPosition(new THREE.Vector3())).normalize();
        assert.ok(normal.dot(direction)>0,`${active.variant} keeps this source front toward the camera`);
      }
    }
  }
  cue.dispose();
});

test('a chain marker releases every private resource even when one disposal callback fails',()=>{
  const spot=createNativeChainSpot({number:1,loadTexture:()=>new THREE.Texture()}),scene=new THREE.Scene();scene.add(spot.root);
  let disposals=0;
  for(const mesh of spot.root.children)for(const resource of [mesh.geometry,mesh.material])resource.addEventListener('dispose',()=>disposals++);
  spot.number.geometry.addEventListener('dispose',()=>{throw new Error('test resource failure');});
  assert.throws(()=>spot.dispose(),/test resource failure/);assert.equal(disposals,8);assert.equal(scene.children.length,0);
  assert.doesNotThrow(()=>spot.dispose());assert.equal(spot.update(1000),true);
});
