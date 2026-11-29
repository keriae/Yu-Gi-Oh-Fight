import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createDuelAudio} from '../../../clients/web/duel-audio.js';
import {NATIVE_CHAIN_SOUNDS} from '../../../clients/web/native-chain-sounds.js';
import {NATIVE_CHAIN_RESOLVE} from '../../../clients/web/assets/mac-duel-effects/chain-resolve-data.js';
const fixture=({webAudio=true,fetcher}={})=>{
  const elements=[],contexts=[],requests=[];
  class FakeAudio{
    constructor(src){this.src=src;this.volume=1;this.currentTime=7;this.events={};this.playCount=0;this.pauseCount=0;elements.push(this);}
    addEventListener(type,listener){assert.equal(this.events[type],undefined,'listeners are attached once per element');this.events[type]=listener;}
    play(){this.playCount++;return Promise.resolve();}
    pause(){this.pauseCount++;}
  }
  class Node{
    constructor(kind){this.kind=kind;this.targets=[];this.gain={value:1};}
    connect(target){this.targets.push(target);}
    disconnect(){this.targets=[];this.disconnected=true;}
  }
  class FakeContext{
    constructor(){this.sources=[];this.gains=[];this.destinations=[];this.destination=new Node('speaker');contexts.push(this);}
    createMediaStreamDestination(){const node=new Node('recording'),track={kind:'audio',stopped:false,stop(){this.stopped=true;}};node.stream={getAudioTracks:()=>[track],getTracks:()=>[track]};this.destinations.push(node);return node;}
    createGain(){const node=new Node('gain');this.gains.push(node);return node;}
    createMediaElementSource(audio){assert.equal(this.sources.some(s=>s.audio===audio),false,'one source per Audio element');const node=new Node('source');node.audio=audio;this.sources.push(node);return node;}
    resume(){this.resumed=true;return Promise.resolve();}
    close(){this.closed=true;return Promise.resolve();}
  }
  const fetch=async url=>{requests.push(url);return fetcher?fetcher(url):{ok:true,json:async()=>({sounds:{draw:'/assets/mac-duel-draw.ogg',damage:'/assets/mac-duel-damage.ogg','damage-rival':'/assets/mac-duel-damage-rival.ogg',recover:'/assets/recover.ogg','recover-rival':'/assets/recover-rival.ogg',bad:'https://elsewhere/audio'}})};};
  const audio=createDuelAudio({Audio:FakeAudio,AudioContext:webAudio?FakeContext:null,fetch});
  return {audio,elements,contexts,requests,FakeAudio};
};
const nativeAliases={confirm:'SE_CARDVIEW_02',select:'SE_MENU_SELECT_01',decide:'SE_DUEL_DECIDE',cancel:'SE_DUEL_CANCEL','field-hide':'SE_MENU_SLIDE_04','field-show':'SE_MENU_SLIDE_03'};
const landingAliases={ 'land-normal':'SE_LAND_NORMAL',...Object.fromEntries(['normal','advance','fusion','ritual','synchro','xyz','pendulum','link'].flatMap(family=>['middle','high'].map(level=>[`land-${family}-${level}`,`SE_LAND_${family.toUpperCase()}_${level.toUpperCase()}`]))) };
test('startup audio retains every native chain alias without loading its geometry export',()=>{
  assert.deepEqual(NATIVE_CHAIN_SOUNDS,NATIVE_CHAIN_RESOLVE.sounds);
  const source=fs.readFileSync(new URL('../../../clients/web/duel-audio.js',import.meta.url),'utf8');
  assert.ok(!source.includes('chain-resolve-data.js'));
});
test('muted channels skip audio transfers and active playback requests only metadata before playing',async()=>{
  const f=fixture();f.audio.setVolumes('Duel',{bgm:0,se:0});
  assert.equal(await f.audio.play('draw'),false);
  assert.equal(await f.audio.playUrl('/assets/music.ogg',{channel:'bgm'}),false);
  assert.equal(f.requests.length,0);assert.equal(f.elements.length,0);
  f.audio.setVolumes('Duel',{bgm:.5});
  assert.equal(await f.audio.playUrl('/assets/music.ogg',{channel:'bgm'}),true);
  assert.equal(f.elements[0].preload,'metadata');f.audio.dispose();
});
test('installed action aliases retain native AudioClip provenance and verified Ogg payloads in both manifests',()=>{
  const main=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-audio.manifest.json',import.meta.url),'utf8')),
    sounds=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-sounds.manifest.json',import.meta.url),'utf8'));
  assert.deepEqual(sounds,main);assert.deepEqual(main.sounds,main.mapping);
  for(const [alias,name] of Object.entries({...nativeAliases,...landingAliases})) {
    const record=main.items.find(item=>item.event===alias);assert.ok(record,`${alias} is available before the action is connected`);
    assert.equal(record.object_name,name);assert.equal(record.source_bundle,`vendor/MDPro3-mac/StandaloneOSX/MDPro3/sound_assets_${name.toLowerCase()}.bundle`);
    assert.equal(main.sounds[alias],'/'+record.path);assert.ok(record.duration>0);assert.ok(record.frequency>0);assert.ok(record.channels>0);assert.match(record.native_sample_sha256,/^[a-f0-9]{64}$/);
    const bytes=fs.readFileSync(new URL('../../../clients/web/'+record.path,import.meta.url));assert.equal(bytes.subarray(0,4).toString(),'OggS');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),record.sha256);
    if(record.conversion==='native-ogg-copy')assert.equal(record.sha256,record.native_sample_sha256);
  }
});
test('real installed confirm/select/decide/cancel/field aliases play through the duel SE bus without generic menu fallbacks',async()=>{
  const manifest=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-audio.manifest.json',import.meta.url),'utf8')),
    f=fixture({fetcher:async()=>({ok:true,json:async()=>manifest})});
  for(const alias of Object.keys(nativeAliases)) {
    assert.equal(await f.audio.play(alias,null,{scope:'Duel'}),true);assert.equal(f.elements.at(-1).src,manifest.sounds[alias]);
  }
  assert.equal(f.requests.length,1);assert.equal(f.elements.length,6);f.audio.dispose();
});
test('native effects map LP variants from the viewer and reuse the installed audio',async()=>{
  const f=fixture();await f.audio.resume();assert.equal(await f.audio.play('damage',{player:0},{scope:'Replay',viewerSide:1}),true);
  assert.equal(f.elements[0].src,'/assets/mac-duel-damage-rival.ogg');assert.equal(f.elements[0].currentTime,0);
  await f.audio.play('damage',{player:0},{scope:'Replay',viewerSide:1});assert.equal(f.elements.length,1);assert.equal(f.elements[0].playCount,2);assert.equal(f.contexts[0].sources.length,1);assert.equal(f.requests.length,1);
  await f.audio.play('damage',{player:'1'},{scope:'Replay',viewerSide:1});assert.equal(f.elements[1].src,'/assets/mac-duel-damage.ogg');
  assert.equal(await f.audio.play('bad'),false);f.audio.dispose();
});
test('every mode mixes BGM, SE and voice to speakers and its own recording stream',async()=>{
  const f=fixture();f.audio.setVolumes('Replay',{bgm:.25,se:.4,voice:.8});await f.audio.resume();
  const replay=f.audio.audioStream('Replay'),menu=f.audio.audioStream('Menu');assert.notEqual(replay,menu);
  await f.audio.play('draw',null,{scope:'Replay'});await f.audio.playUrl('/assets/mac-menu.ogg',{scope:'Menu',channel:'bgm',loop:true,restart:false});
  const ctx=f.contexts[0],replayBus=ctx.destinations[0],menuBus=ctx.destinations[1];
  assert.equal(replayBus.stream,replay);assert.equal(menuBus.stream,menu);
  for(const gain of ctx.gains.slice(0,3)){assert.ok(gain.targets.includes(ctx.destination));assert.ok(gain.targets.includes(replayBus));assert.equal(gain.targets.includes(menuBus),false);}
  assert.deepEqual(ctx.gains.slice(0,3).map(g=>g.gain.value),[.25,.4,.8]);assert.equal(f.elements[0].volume,1);assert.equal(f.elements[1].loop,true);assert.equal(f.elements[1].currentTime,7);
  f.audio.setVolumes('Replay',{se:3});assert.equal(ctx.sources[0].targets[0].gain.value,1);f.audio.setVolumes('Menu',{bgm:0});assert.equal(ctx.sources[1].targets[0].gain.value,0);f.audio.dispose();
});
test('attaching an existing element once preserves speaker playback and can change modes',async()=>{
  const f=fixture(),element=new f.FakeAudio('/assets/existing.ogg');assert.equal(f.audio.attach(element,{scope:'Duel',channel:'voice'}),true);f.audio.attach(element,{scope:'Duel',channel:'voice'});f.audio.attach(element,{scope:'Replay',channel:'voice'});
  const ctx=f.contexts[0];assert.equal(ctx.sources.length,1);assert.ok(ctx.sources[0].targets[0].targets.includes(ctx.destination));assert.ok(ctx.sources[0].targets[0].targets.includes(ctx.destinations[1]));f.audio.dispose();
});
test('unsupported Web Audio retains native Audio playback and volume settings',async()=>{
  const f=fixture({webAudio:false});f.audio.setVolumes('Replay',{se:.3});assert.equal(f.audio.audioStream('Replay'),null);assert.equal(await f.audio.play('draw',null,{scope:'Replay'}),true);assert.equal(f.elements[0].volume,.3);f.audio.setVolumes('Replay',{se:.8});assert.equal(f.elements[0].volume,.8);assert.equal(await f.audio.resume(),false);f.audio.dispose();
});
test('stale contexts and stopping a scope suppress delayed manifest sounds',async()=>{
  let resolve;const waiting=new Promise(r=>resolve=r),f=fixture({fetcher:()=>waiting});let current=true;
  const first=f.audio.play('draw',null,{scope:'Replay',isCurrent:()=>current});current=false;resolve({ok:true,json:async()=>({sounds:{draw:'/assets/draw.ogg'}})});assert.equal(await first,false);assert.equal(f.elements.length,0);
  let finish;const pending=new Promise(r=>finish=r),g=fixture({fetcher:()=>pending});const delayed=g.audio.play('draw',null,{scope:'Replay'});g.audio.stop();finish({ok:true,json:async()=>({sounds:{draw:'/assets/draw.ogg'}})});assert.equal(await delayed,false);assert.equal(g.elements.length,0);f.audio.dispose();g.audio.dispose();
});
test('stop and disposal are scoped, release owned streams and never request a microphone',async()=>{
  const f=fixture();await f.audio.play('draw',null,{scope:'Replay'});await f.audio.playUrl('/assets/music.ogg',{scope:'Menu',channel:'bgm',loop:true});f.audio.stop('Replay');assert.equal(f.elements[0].pauseCount,1);assert.equal(f.elements[1].pauseCount,0);
  const tracks=f.contexts[0].destinations.flatMap(d=>d.stream.getAudioTracks());f.audio.dispose();assert.equal(f.elements[1].pauseCount,1);assert.ok(tracks.every(t=>t.stopped));assert.equal(f.contexts[0].closed,true);assert.equal(f.audio.audioStream('Replay'),null);assert.equal(await f.audio.play('draw'),false);f.audio.dispose();
});
test('a failed manifest can be retried and cross-origin sources are rejected',async()=>{
  let count=0;const f=fixture({fetcher:async()=>++count===1?{ok:false}:{ok:true,json:async()=>({sounds:{draw:'/assets/draw.ogg'}})}});assert.equal(await f.audio.play('draw'),false);assert.equal(await f.audio.play('draw'),true);assert.equal(await f.audio.playUrl('//outside/audio'),false);assert.equal(await f.audio.playUrl('https://outside/audio'),false);f.audio.dispose();
});
test('native BGM seconds markers loop only after the end and retain the original intro',async()=>{
  const f=fixture();await f.audio.playUrl('/assets/bgm.ogg',{scope:'Duel',channel:'bgm',loop:true,loop_start:10.25,loop_end:42.5});
  const audio=f.elements[0];assert.equal(audio.currentTime,0);assert.equal(audio.loop,false);
  audio.currentTime=42.5;audio.events.timeupdate();assert.equal(audio.currentTime,42.5);
  audio.currentTime=42.501;audio.events.timeupdate();assert.equal(audio.currentTime,10.25);
  audio.currentTime=60;audio.events.ended();assert.equal(audio.currentTime,10.25);assert.equal(audio.playCount,2);
  await f.audio.playUrl('/assets/bgm.ogg',{scope:'Duel',channel:'bgm',loop:true,loop_start:0,loop_end:35,restart:false});assert.equal(f.elements.length,1);assert.equal(audio.currentTime,10.25);
  audio.currentTime=36;audio.events.timeupdate();assert.equal(audio.currentTime,0);f.audio.dispose();
});
test('invalid or disabled BGM ranges use full-track playback without unexpected seeking',async()=>{
  const f=fixture();for(const options of[{loop:true,loop_start:-1,loop_end:10},{loop:true,loop_start:10,loop_end:10},{loop:true,loop_start:10,loop_end:5},{loop:true,loop_start:0},{loop:false,loop_start:1,loop_end:10}]){
    await f.audio.playUrl('/assets/bgm.ogg',{scope:'Menu',channel:'bgm',...options});const audio=f.elements[0];audio.currentTime=99;audio.events.timeupdate();assert.equal(audio.currentTime,99);assert.equal(audio.loop,options.loop);
  }f.audio.dispose();
});
test('stopping or retiring a BGM prevents late timeupdate and ended events from restarting it',async()=>{
  const f=fixture();let current=true;await f.audio.playUrl('/assets/bgm.ogg',{scope:'Replay',channel:'bgm',loop:true,loop_start:5,loop_end:20,isCurrent:()=>current});const audio=f.elements[0];current=false;audio.currentTime=21;audio.events.timeupdate();audio.events.ended();assert.equal(audio.currentTime,21);assert.equal(audio.playCount,1);
  current=true;await f.audio.playUrl('/assets/bgm.ogg',{scope:'Replay',channel:'bgm',loop:true,loop_start:5,loop_end:20});f.audio.stop('Replay');audio.currentTime=21;audio.events.timeupdate();audio.events.ended();assert.equal(audio.currentTime,21);assert.equal(audio.playCount,2);f.audio.dispose();audio.events.ended();assert.equal(audio.playCount,2);
});
test('stopping only BGM keeps SE, voice and a delayed native effect alive in the same mode',async()=>{
  let resolve;const waiting=new Promise(r=>resolve=r),f=fixture({fetcher:()=>waiting});
  await f.audio.playUrl('/assets/bgm.ogg',{scope:'Replay',channel:'bgm',loop:true,loop_start:5,loop_end:20});
  await f.audio.playUrl('/assets/voice.ogg',{scope:'Replay',channel:'voice'});await f.audio.playUrl('/assets/effect.ogg',{scope:'Replay',channel:'se'});
  const delayed=f.audio.play('draw',null,{scope:'Replay'}),[bgm,voice,se]=f.elements;f.audio.stopChannel('Replay','bgm');
  assert.equal(bgm.pauseCount,1);assert.equal(voice.pauseCount,0);assert.equal(se.pauseCount,0);
  bgm.currentTime=21;bgm.events.timeupdate();bgm.events.ended();assert.equal(bgm.currentTime,21);assert.equal(bgm.playCount,1);
  resolve({ok:true,json:async()=>({sounds:{draw:'/assets/draw.ogg'}})});assert.equal(await delayed,true);assert.equal(f.elements.at(-1).src,'/assets/draw.ogg');
  await f.audio.playUrl('/assets/next-bgm.ogg',{scope:'Replay',channel:'bgm',loop:true,loop_start:3,loop_end:30});const next=f.elements.at(-1);next.currentTime=31;next.events.timeupdate();assert.equal(next.currentTime,3);assert.equal(voice.pauseCount,0);assert.equal(se.pauseCount,0);f.audio.dispose();
});
test('stopping the SE channel cancels its delayed manifest action without stopping BGM',async()=>{
  let resolve;const waiting=new Promise(r=>resolve=r),f=fixture({fetcher:()=>waiting});await f.audio.playUrl('/assets/music.ogg',{scope:'Duel',channel:'bgm',loop:true});
  const delayed=f.audio.play('draw',null,{scope:'Duel'});f.audio.stopChannel('Duel','se');resolve({ok:true,json:async()=>({sounds:{draw:'/assets/draw.ogg'}})});assert.equal(await delayed,false);assert.equal(f.elements.length,1);assert.equal(f.elements[0].pauseCount,0);f.audio.dispose();
});
