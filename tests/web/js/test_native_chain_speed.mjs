import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_CHAIN_PLAYBACK_SPEED,nativeChainPlaybackDuration,nativeChainPlaybackTime,
  nativeChainResolveSpec,nativeChainStackSpec,createNativeChainResolve,
  sampleNativeChainTrack} from '../../../clients/web/native-chain-resolve.js';

const links=Array.from({length:4},(_,index)=>({number:index+1,controller:index%2,
  card:{code:89631139+index}}));
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8,`${actual} != ${expected}`);
const makeCue=onSound=>createNativeChainResolve({loadTexture:()=>new THREE.Texture(),onSound});

test('chain directors take 50 percent longer while composing with effect and replay speed',()=>{
  close(NATIVE_CHAIN_PLAYBACK_SPEED,1.4666666666666668);
  close(nativeChainPlaybackTime(1000),1466.6666666666667);
  close(nativeChainPlaybackTime(1000,2),2933.3333333333335);
  close(nativeChainPlaybackTime(1000,.5),733.3333333333334);
  close(nativeChainPlaybackDuration(950),431.8181818181818*1.5);
  close(nativeChainPlaybackDuration(950,2),215.9090909090909*1.5);
  close(nativeChainPlaybackDuration(950,.5),863.6363636363636*1.5);
  for(const replayRate of [.5,1,2])close(nativeChainPlaybackTime(nativeChainPlaybackDuration(1250,replayRate),replayRate),1250);
});

test('native directors keep their source duration and continuation offset while the presentation wait grows by 50 percent',()=>{
  const cue=makeCue();
  for(const number of [1,2,3]) {
    const event={number,chain_count:3,links},spec=nativeChainResolveSpec(event);
    assert.equal(spec.duration,spec.data.duration-spec.offset);
    assert.equal(spec.offset,number===2?830:0);
    close(cue.play(event,{},100),spec.duration/2.2*1.5);
    assert.equal(cue.active.duration,spec.duration);assert.equal(cue.active.offset,spec.offset);
  }
  for(const number of [2,3,4]) {
    const event={number,links},spec=nativeChainStackSpec(event);
    assert.equal(spec.duration,spec.data.duration);assert.equal(spec.offset,0);
    close(cue.playStack(event,{},100),spec.duration/2.2*1.5);
  }
  assert.equal(cue.playStack({number:1},{},0),0);assert.equal(cue.active,null);cue.dispose();
});

test('faster stack and resolve directors sample the complete original poses at equivalent source times',()=>{
  const cue=makeCue();
  for(const stack of [false,true])for(const number of stack?[2,3,4]:[1,2,3]) {
    const event={number,chain_count:3,links},start=100;
    if(stack)cue.playStack(event,{},start);else cue.play(event,{},start);
    const {data,offset}=cue.active;
    for(const elapsed of [0,157,450,Math.min(700,cue.active.duration-1)]) {
      cue.update(start+nativeChainPlaybackDuration(elapsed));
      const active=cue.active;assert.ok(active);
      for(const track of data.tracks) {
        if(!['position','scale','rotation','color'].includes(track.property))continue;
        const expected=sampleNativeChainTrack(track,elapsed+offset),node=active.nodes[track.node];
        if(track.property==='position')node.position.toArray().forEach((value,axis)=>close(value,axis===2?-expected[axis]:expected[axis]));
        else if(track.property==='scale'&&!active.spriteScalers.some(({descriptor})=>descriptor.node===track.node))
          node.scale.toArray().forEach((value,axis)=>close(value,expected[axis]));
        else if(track.property==='rotation') {
          const native=new THREE.Quaternion(-expected[0],-expected[1],expected[2],expected[3]).normalize();
          assert.ok(node.quaternion.angleTo(native)<1e-7);
        } else if(track.property==='color') {
          const material=active.renderers.get(track.node)?.material;if(!material)continue;
          material.color.toArray().forEach((value,axis)=>close(value,expected[axis]));close(material.opacity,expected[3]);
        }
      }
    }
  }
  cue.dispose();
});

test('all original sound cues occur at scaled boundaries once, before each shortened director completes',()=>{
  for(const stack of [false,true])for(const number of stack?[2,3,4]:[1,2,3])for(const replayRate of [.5,1,2]) {
    const sounds=[],cue=makeCue(label=>sounds.push(label)),event={number,chain_count:3,links},start=100;
    const duration=stack?cue.playStack(event,{},start):cue.play(event,{},start),active=cue.active,
      scheduled=[...(active.data.sounds||[]),...(active.extraSounds||[])].filter(sound=>sound.time>=active.offset).sort((a,b)=>a.time-b.time);
    for(const sound of scheduled) {
      const at=start+nativeChainPlaybackDuration(sound.time-active.offset,replayRate),count=sounds.length;
      cue.update(at-.001,replayRate);assert.equal(sounds.length,count);
      cue.update(at+.001,replayRate);assert.equal(sounds.at(-1),sound.label);assert.equal(sounds.length,count+1);
      cue.update(at+.001,replayRate);assert.equal(sounds.length,count+1);
    }
    const end=start+duration/replayRate;
    cue.update(end-.001,replayRate);assert.ok(cue.active);
    cue.update(end+.001,replayRate);assert.equal(cue.active,null);assert.equal(sounds.length,scheduled.length);cue.dispose();
  }
});
