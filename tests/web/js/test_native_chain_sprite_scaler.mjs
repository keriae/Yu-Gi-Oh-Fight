import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
import {createNativeChainResolve,sampleNativeChainTrack,nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';

const links=[1,2,3].map(number=>({number,controller:number%2,at:{player:number%2},card:{code:89631139}}));
test('all three native chain prefabs retain their authored background SpriteScaler settings',()=>{
  for(const [index,variant] of Object.values(NATIVE_CHAIN_RESOLVE.variants).entries()) {
    const sprites=variant.renderers.filter(renderer=>renderer.spriteScaler);
    assert.equal(sprites.length,index===2?2:1);
    for(const descriptor of sprites) {
      assert.ok(['BlackBG01','BlackBG02'].includes(variant.nodes[descriptor.node].name));
      assert.deepEqual(descriptor.spriteScaler,{applyOnUpdate:false,fitMode:5,offsetScale:[0,0,0],
        useDirectSizeSetting:false,directSizeSetting:[0,0],changePosition:true,useFixedDepth:false,fixedDepth:10});
    }
  }
});

test('native background fitting fills the camera viewport at its original depth and keeps Timeline alpha',()=>{
  for(const number of [1,2,3]) {
    const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});
    cue.play({number,chain_count:3,links},{},0);
    for(const aspect of [4/3,16/9,32/9]) {
      const time=number===1?450:900;
      cue.update(nativeChainPlaybackDuration(time),1,aspect);cue.scene.updateMatrixWorld(true);cue.camera.updateMatrixWorld(true);
      const active=cue.active,forward=cue.camera.getWorldDirection(new THREE.Vector3()),cameraPosition=cue.camera.getWorldPosition(new THREE.Vector3());
      for(const {descriptor,depth} of active.spriteScalers) {
        const node=active.nodes[descriptor.node],mesh=active.renderers.get(descriptor.node),positions=mesh.geometry.getAttribute('position'),projected=[];
        for(let vertex=0;vertex<positions.count;vertex++)projected.push(new THREE.Vector3().fromBufferAttribute(positions,vertex).applyMatrix4(mesh.matrixWorld).project(cue.camera));
        const bounds=new THREE.Box3().setFromPoints(projected);
        for(const axis of ['x','y']) {
          assert.ok(Math.abs(bounds.min[axis]+1)<1e-6,`${active.variant} ${aspect} ${axis} fills its first viewport edge`);
          assert.ok(Math.abs(bounds.max[axis]-1)<1e-6,`${active.variant} ${aspect} ${axis} fills its opposite viewport edge`);
        }
        assert.ok(Math.abs(node.getWorldPosition(new THREE.Vector3()).sub(cameraPosition).dot(forward)-depth)<1e-6);
        assert.ok(node.getWorldQuaternion(new THREE.Quaternion()).angleTo(cue.camera.quaternion)<1e-6);
        const color=active.data.tracks.find(track=>track.node===descriptor.node&&track.property==='color');
        if(color)assert.equal(mesh.material.opacity,sampleNativeChainTrack(color,time+active.offset)[3],'viewport fitting preserves the native animated fade');
      }
    }
    cue.dispose();
  }
});

test('resizing the native background never changes the authored card geometry or world poses',()=>{
  const cue=createNativeChainResolve({loadTexture:()=>new THREE.Texture()});
  cue.play({number:2,chain_count:2,links},{},0);cue.update(nativeChainPlaybackDuration(1250),1,16/9);cue.scene.updateMatrixWorld(true);
  const active=cue.active,cards=active.data.renderers.filter(descriptor=>descriptor.kind==='card').map(descriptor=>active.renderers.get(descriptor.node)).filter(Boolean),
    poses=cards.map(mesh=>[mesh.matrixWorld.elements.slice(),mesh.geometry.getAttribute('position').array.slice()]);
  cue.update(nativeChainPlaybackDuration(1250),1,32/9);cue.scene.updateMatrixWorld(true);
  cards.forEach((mesh,index)=>{assert.deepEqual(mesh.matrixWorld.elements,poses[index][0]);assert.deepEqual(mesh.geometry.getAttribute('position').array,poses[index][1]);});
  assert.deepEqual(active.root.scale.toArray(),[1,1,1]);cue.dispose();
});
