import test from 'node:test';
import assert from 'node:assert/strict';
import {recordReplayVideo,replayVideoType,replayDecks,replayHasGodView} from '../../../clients/web/replay-video.js';

function recordingFixture(t,{failConstructor=false,failStart=false,failClone=false}={}) {
  const original=new Map(['MediaRecorder','requestAnimationFrame','cancelAnimationFrame'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor] of original)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const track=()=>({stops:0,stop(){this.stops++;}}),video=track(),cloned=track(),borrowed=track(),frames=new Map();
  borrowed.clone=()=>cloned;
  const tracks=[video],stream={getTracks:()=>tracks,addTrack(value){tracks.push(value);}};
  const context={drawImage(){},save(){},scale(){},restore(){}};
  const canvas={width:1920,height:1080,getContext:()=>context,captureStream:()=>stream};
  const source={width:1920,height:1080,captureStream(){}};
  let nextFrame=0,recorder;
  globalThis.requestAnimationFrame=callback=>{const id=++nextFrame;frames.set(id,callback);return id;};
  globalThis.cancelAnimationFrame=id=>frames.delete(id);
  globalThis.MediaRecorder=class {
    static isTypeSupported(type){return type==='video/webm';}
    constructor(){if(failConstructor)throw new Error('recorder unavailable');recorder=this;this.state='inactive';}
    start(){if(failStart)throw new Error('capture rejected');this.state='recording';}
    stop(){this.state='inactive';this.onstop?.();}
  };
  return {video,cloned,borrowed,frames,context,get recorder(){return recorder;},source,options:{document:{createElement:()=>canvas},audioStream:{getAudioTracks:()=>failClone?[borrowed,{clone(){throw new Error('audio clone rejected');}}]:[borrowed]}}};
}

test('recorder construction failures release video and cloned audio without stopping the live audio source',t=>{
  const fixture=recordingFixture(t,{failConstructor:true});
  assert.throws(()=>recordReplayVideo(fixture.source,fixture.options),/recorder unavailable/);
  assert.equal(fixture.video.stops,1);
  assert.equal(fixture.cloned.stops,1);
  assert.equal(fixture.borrowed.stops,0);
});

test('recorder startup failures cancel drawing and release every capture track',t=>{
  const fixture=recordingFixture(t,{failStart:true});
  assert.throws(()=>recordReplayVideo(fixture.source,fixture.options),/capture rejected/);
  assert.equal(fixture.frames.size,0);
  assert.equal(fixture.video.stops,1);
  assert.equal(fixture.cloned.stops,1);
  assert.equal(fixture.borrowed.stops,0);
});

test('audio cloning failures release tracks allocated before the failure',t=>{
  const fixture=recordingFixture(t,{failClone:true});
  assert.throws(()=>recordReplayVideo(fixture.source,fixture.options),/audio clone rejected/);
  assert.equal(fixture.video.stops,1);
  assert.equal(fixture.cloned.stops,1);
  assert.equal(fixture.borrowed.stops,0);
});

test('a replay render failure settles the export and frees recording resources',async t=>{
  const fixture=recordingFixture(t),states=[];
  const capture=recordReplayVideo(fixture.source,{...fixture.options,onState:value=>states.push(value)});
  fixture.context.drawImage=()=>{throw new Error('replay frame failed');};
  const [id,draw]=fixture.frames.entries().next().value;
  fixture.frames.delete(id);
  const failed=assert.rejects(capture.ready,/replay frame failed/);
  assert.doesNotThrow(draw);
  await failed;
  assert.equal(fixture.recorder.state,'inactive');
  assert.equal(fixture.frames.size,0);
  assert.equal(fixture.video.stops,1);
  assert.equal(fixture.cloned.stops,1);
  assert.equal(fixture.borrowed.stops,0);
  assert.deepEqual(states,[true,false]);
});

test('cancelling a successful capture only stops its owned tracks once',async t=>{
  const fixture=recordingFixture(t),states=[];
  const capture=recordReplayVideo(fixture.source,{...fixture.options,onState:value=>states.push(value)});
  capture.cancel();capture.cancel();
  const result=await capture.ready;
  assert.equal(result.extension,'webm');
  assert.equal(fixture.frames.size,0);
  assert.equal(fixture.video.stops,1);
  assert.equal(fixture.cloned.stops,1);
  assert.equal(fixture.borrowed.stops,0);
  assert.deepEqual(states,[true,false]);
});

test('video export selects a codec actually supported by the browser',()=>{
  assert.equal(replayVideoType({isTypeSupported:type=>type==='video/webm;codecs=vp8'}),'video/webm;codecs=vp8');
  assert.equal(replayVideoType({isTypeSupported:()=>false}),null);
  assert.equal(replayVideoType(null),null);
});
test('replay deck inspection never guesses missing opponent or unknown card codes',()=>{
  const players=[{id:'one'},{id:'two'}];
  assert.deepEqual(replayDecks({players,decks:[{main:[1,2],extra:[3],side:[]},null]}),[{main:[1,2],extra:[3],side:[]},null]);
  assert.deepEqual(replayDecks({players,decks:[{main:[0,2],extra:[]},null]}),[null,null]);
});
test('God view requires explicit availability and actual separate full frames',()=>{
  const frames=[{players:[{},{}]}];
  assert.equal(replayHasGodView({frames}),false);
  assert.equal(replayHasGodView({omniscient_available:true,omniscient_frames:frames}),true);
  assert.equal(replayHasGodView({omniscient_available:true,omniscient_frames:[]}),false);
});
