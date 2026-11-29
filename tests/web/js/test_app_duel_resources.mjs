import test from 'node:test';
import {createHash} from 'node:crypto';
import {assert,copy,deferred,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';
import {createResourcePreloader} from '../../../clients/web/resource-preloader.js';

const reply=(value,status=200)=>({ok:status>=200 && status<300,status,json:async()=>value});
const loading=(ready=false,pending=true)=>({enabled:true,pending,ready,waiting_for:pending?(ready?['B']:['A','B']):[]});

function fixture() {
  const h=harness();humanDuel(h,{actions:[{id:'summon',kind:'summon'}]});
  h.S.duel={...h.S.duel,mode:'match',resource_loading:loading(),
    players:[{id:'A',name:'Alice',zones:{hand:[{code:123}]}},{id:'B',name:'Bob',zones:{hand:[{code:0}]}}]};
  h.S.duelResourcesPreparing=true;h.S.duelResourceError='';
  const mounts=[],polls=[],sync=[];
  for(const name of ['captureRenderedPage','fitClientStage','bindPage','applyClientResourceSettings','restoreRenderedPage','stopFriendsPanel','ensureDuelPresentationClock'])h.override(name,()=>{});
  h.override('refreshPlayerData',async()=>{});
  h.override('shell',html=>html);h.override('duelPage',()=>'<div id="duel-scene"></div>');
  h.override('render',h.render);
  h.override('mountScene',async()=>mounts.push(copy(h.S.duel)));
  h.override('startDuelPoll',options=>polls.push(options));
  h.override('ensureDuelPresentationSync',()=>sync.push(h.S.duel.id));
  h.override('prepareDuelResources',h.prepareDuelResources);
  return {h,mounts,polls,sync};
}

function responses(h,calls,{readyPending=true,resourceStatus=200}={}) {
  h.context.fetch=async(path,options)=>{
    calls.push({path,method:options.method,signal:options.signal,body:options.body});
    if(path.endsWith('/resources'))return resourceStatus===200?reply({duel_id:h.S.duel.id,preload_codes:[123]}):reply({error:'找不到对战'},resourceStatus);
    if(path.endsWith('/resources-ready'))return reply({...copy(h.S.duel),resource_loading:loading(true,readyPending)});
    throw new Error(`Unexpected ${options.method} ${path}`);
  };
}

test('the actual resource decoder must finish before the application acknowledges readiness or mounts the field',async()=>{
  const {h,mounts}=fixture(),calls=[],decodeStarted=deferred(),decodeDone=deferred(),records=new Map();
  const bytes=new TextEncoder().encode('image bytes'),hash=createHash('sha256').update(bytes).digest('hex'),revision='a'.repeat(64);
  const url=`/card-image/123?locale=zh-CN&style=OCG_TCG&width=352&rv=${revision}`;
  const manifest={schema:1,revision,locale:'zh-CN',style:'OCG_TCG',packs:[],resources:[{url,bytes:bytes.length,version:hash,decode:'image'}]};
  const preloader=createResourcePreloader({origin:'http://game.invalid',crypto:null,
    store:{all:async()=>[],get:async key=>records.get(key),put:async item=>records.set(item.url,item)},
    createObjectURL:()=>`blob:decoded-card`,revokeObjectURL:()=>{},
    fetch:async path=>path.startsWith('/api/resources/cards?')?Response.json(manifest):new Response(bytes,{headers:{'Content-Type':'image/webp'}}),
    decode:async()=>{decodeStarted.resolve();await decodeDone.promise;}});
  h.resourcePreloader.ensureCards=preloader.ensureCards;responses(h,calls);
  try {
    const pending=h.prepareDuelResources();await decodeStarted.promise;
    assert.equal(h.S.duelResourcesPreparing,true);assert.equal(records.size,0);assert.equal(mounts.length,0);
    assert.equal(calls.filter(call=>call.method==='POST').length,0);
    decodeDone.resolve();await pending;
    assert.equal(records.size,1);assert.equal(h.S.duelResourcesPreparing,false);
    assert.equal(calls.filter(call=>call.method==='POST').length,1);
    assert.equal(calls.at(-1).path,'/api/duels/room-A/resources-ready');
    assert.deepEqual(JSON.parse(calls.at(-1).body),{ready:true});
    assert.equal(h.S.duel.resource_loading.ready,true);assert.equal(h.S.duel.resource_loading.pending,true);
    assert.equal(mounts.length,0,'the second player still has to finish');
    assert.match(h.node('#app').innerHTML,/duel-resource-loading/);
  }finally{preloader.dispose();h.stopDuelPoll();}
});

test('the other player completing at the same revision releases the waiting page and mounts the field',async()=>{
  const {h,mounts}=fixture(),calls=[];responses(h,calls);h.resourcePreloader.ensureCards=async()=>({completed:1,total:1});
  try {
    await h.prepareDuelResources();assert.equal(mounts.length,0);const revision=h.S.duel.revision;
    h.applyState({...copy(h.S.duel),resource_loading:loading(true,false)});
    assert.equal(h.S.duel.revision,revision);assert.equal(h.duelResourceWaiting(),false);
    assert.equal(mounts.length,1);assert.doesNotMatch(h.node('#app').innerHTML,/duel-resource-loading/);
  }finally{h.stopDuelPoll();}
});

test('cancellation or account and room changes during the manifest request prohibit late readiness and progress',async()=>{
  for(const leave of [h=>h.stopDuelPoll(),h=>h.switchAccount('B',copy(h.S.duel)),h=>h.switchAccount('A',copy(h.S.duel)),
    h=>{h.S.duelEpoch++;h.S.duel={...h.S.duel,id:'room-B'};},h=>{h.S.route='home';}]) {
    const {h,mounts}=fixture(),manifest=deferred(),calls=[];let cardLoads=0;
    h.resourcePreloader.ensureCards=async()=>{cardLoads++;};
    h.context.fetch=async(path,options)=>{calls.push({path,method:options.method,signal:options.signal});return manifest.promise;};
    try {
      const pending=h.prepareDuelResources();await settleDuelUI();leave(h);
      const sentinel={completed:99};h.S.duelResourceProgress=sentinel;
      manifest.resolve(reply({duel_id:'room-A',preload_codes:[123]}));await pending;
      assert.equal(cardLoads,0);assert.equal(calls.filter(call=>call.method==='POST').length,0);
      assert.equal(h.S.duelResourceProgress,sentinel);assert.equal(mounts.length,0);
    }finally{h.stopDuelPoll();}
  }
});

test('cancellation while image decoding prevents acknowledgement even when the decoder ignores its abort signal',async()=>{
  for(const leave of [h=>h.stopDuelPoll(),h=>h.switchAccount('A',copy(h.S.duel)),h=>h.switchAccount('B',copy(h.S.duel))]) {
    const {h,mounts}=fixture(),decode=deferred(),calls=[];let options;
    responses(h,calls);
    h.resourcePreloader.ensureCards=async(_codes,settings)=>{options=settings;await decode.promise;settings.onProgress({completed:99,total:99});};
    try {
      const pending=h.prepareDuelResources();await settleDuelUI();assert.ok(options);leave(h);
      const sentinel={completed:17};h.S.duelResourceProgress=sentinel;decode.resolve();await pending;
      assert.equal(options.signal.aborted,true);assert.equal(calls.filter(call=>call.method==='POST').length,0);
      assert.equal(h.S.duelResourceProgress,sentinel);assert.equal(mounts.length,0);
    }finally{h.stopDuelPoll();}
  }
});

test('a replacement loading attempt aborts its predecessor and only the current attempt can acknowledge',async()=>{
  const {h,mounts}=fixture(),first=deferred(),second=deferred(),calls=[],loads=[];
  responses(h,calls,{readyPending:false});
  h.resourcePreloader.ensureCards=async(_codes,options)=>{loads.push(options);await (loads.length===1?first:second).promise;};
  try {
    const old=h.prepareDuelResources();await settleDuelUI();const current=h.prepareDuelResources();await settleDuelUI();
    assert.equal(loads[0].signal.aborted,true);assert.equal(loads[1].signal.aborted,false);
    second.resolve();await current;const mounted=mounts.length;
    first.resolve();await old;
    assert.equal(calls.filter(call=>call.method==='POST').length,1);assert.equal(h.S.duelResourceError,'');
    assert.equal(mounts.length,mounted);assert.equal(h.duelResourceWaiting(),false);
  }finally{h.stopDuelPoll();}
});

test('decoding failure leaves the waiting page and retry completes resources before acknowledging',async()=>{
  const {h,mounts}=fixture(),calls=[];let loads=0;responses(h,calls,{readyPending:false});
  h.resourcePreloader.ensureCards=async()=>{if(++loads===1)throw new Error('资源图片无法解码');return {completed:1,total:1};};
  try {
    await h.prepareDuelResources();assert.equal(mounts.length,0);assert.equal(calls.filter(call=>call.method==='POST').length,0);
    assert.match(h.S.duelResourceError,/无法解码/);assert.match(h.node('#app').innerHTML,/data-retry-duel-resources/);
    h.bindDuelActions();await h.node('[data-retry-duel-resources]').dispatch('click');await settleDuelUI();
    assert.equal(loads,2);assert.equal(calls.filter(call=>call.method==='POST').length,1);
    assert.equal(h.S.duelResourceError,'');assert.equal(h.duelResourceWaiting(),false);assert.ok(mounts.length>0);
  }finally{h.stopDuelPoll();}
});

test('detached waiting-page retry and exit callbacks cannot act on another account or room',async()=>{
  const {h}=fixture(),calls=[];let surrendered=0,navigated=0;responses(h,calls);
  h.override('surrender',async()=>surrendered++);h.override('navigate',()=>navigated++);
  try {
    h.bindDuelActions();h.switchAccount('B',{...copy(h.S.duel),id:'room-B'});
    await h.node('[data-retry-duel-resources]').dispatch('click');
    await h.node('[data-cancel-duel-resources]').dispatch('click');
    assert.equal(calls.length,0);assert.equal(surrendered,0);assert.equal(navigated,0);
  }finally{h.stopDuelPoll();}
});

test('an exit started in the old room cannot navigate the new room after its response arrives',async()=>{
  const {h}=fixture(),exit=deferred();let surrendered=0,navigated=0;
  h.override('surrender',async()=>{surrendered++;await exit.promise;});h.override('navigate',()=>navigated++);
  try {
    h.bindDuelActions();const pending=h.node('[data-cancel-duel-resources]').dispatch('click');await settleDuelUI();
    assert.equal(surrendered,1);h.switchAccount('B',{...copy(h.S.duel),id:'room-B'});exit.resolve();await pending;
    assert.equal(navigated,0);
  }finally{h.stopDuelPoll();}
});

test('starting an exit immediately cancels decoding so an in-flight surrender cannot race a readiness acknowledgement',async()=>{
  const {h}=fixture(),decode=deferred(),exit=deferred(),calls=[];responses(h,calls);
  let options;
  h.resourcePreloader.ensureCards=async(_codes,value)=>{options=value;await decode.promise;};
  h.override('surrender',async()=>{await exit.promise;});h.override('navigate',()=>{});
  try {
    const preparing=h.prepareDuelResources();await settleDuelUI();h.bindDuelActions();
    const leaving=h.node('[data-cancel-duel-resources]').dispatch('click');await settleDuelUI();
    decode.resolve();await preparing;
    assert.equal(options.signal.aborted,true);assert.equal(calls.filter(call=>call.method==='POST').length,0);
    exit.resolve();await leaving;
  }finally{exit.resolve();h.stopDuelPoll();}
});

test('a missing authorized resource endpoint is a failure for the new protocol instead of legacy fallback',async()=>{
  const {h,mounts}=fixture(),calls=[];let loaded=0;responses(h,calls,{resourceStatus:404});
  h.resourcePreloader.ensureCards=async()=>loaded++;
  try {
    await h.prepareDuelResources();assert.equal(loaded,0);assert.equal(mounts.length,0);
    assert.equal(calls.filter(call=>call.method==='POST').length,0);assert.match(h.S.duelResourceError,/找不到对战/);
  }finally{h.stopDuelPoll();}
});

test('legacy resource endpoint fallback only prepares visible card codes and does not send a new handshake',async()=>{
  const {h,mounts}=fixture(),calls=[];delete h.S.duel.resource_loading;
  responses(h,calls,{resourceStatus:404});let codes;
  h.resourcePreloader.ensureCards=async value=>{codes=copy(value);};
  try {
    await h.prepareDuelResources();assert.deepEqual(codes,[123]);assert.equal(calls.filter(call=>call.method==='POST').length,0);
    assert.equal(Boolean(h.duelResourceWaiting()),false);assert.ok(mounts.length>0);
  }finally{h.stopDuelPoll();}
});

test('termination during decoding cannot send readiness after the game has ended',async()=>{
  const {h}=fixture(),decode=deferred(),calls=[];responses(h,calls);
  h.resourcePreloader.ensureCards=async()=>{await decode.promise;};
  try {
    const pending=h.prepareDuelResources();await settleDuelUI();
    h.applyState({...copy(h.S.duel),revision:2,status:'finished',prompt:null,resource_loading:{...loading(false,false)}});
    decode.resolve();await pending;assert.equal(calls.filter(call=>call.method==='POST').length,0);
    assert.equal(h.S.duel.status,'finished');
  }finally{h.stopDuelPoll();}
});

test('opening a live duel renders its preparation page until resource loading and server readiness finish',async()=>{
  const {h,mounts}=fixture(),decode=deferred(),calls=[];responses(h,calls,{readyPending:false});
  h.resourcePreloader.ensureCards=async()=>{await decode.promise;};
  try {
    const pending=h.openDuel('room-A',copy(h.S.duel),{fresh:true});await settleDuelUI();
    assert.equal(h.S.duelResourcesPreparing,true);assert.equal(mounts.length,0);
    assert.match(h.node('#app').innerHTML,/duel-resource-loading/);
    decode.resolve();await pending;
    assert.equal(h.duelResourceWaiting(),false);assert.ok(mounts.length>0);
    assert.equal(calls.filter(call=>call.method==='POST').length,1);
  }finally{h.stopDuelPoll();}
});

test('browser AI does not request its context or model while local or server resource readiness is blocked',async()=>{
  for(const localPreparing of [true,false]) {
    const {h}=fixture(),calls=[];h.S.duelResourcesPreparing=localPreparing;
    h.S.duel.mode='ai';h.S.duel.players[1].ai=true;
    h.S.duel.prompt={...h.S.duel.prompt,player:'B',controller:'A'};
    h.S.duel.ai_routes={B:'browser'};h.S.duel.ai_status={autoplay:true};
    h.override('duelPresentationBusy',()=>false);
    h.context.fetch=async path=>{calls.push(path);throw new Error('resource gate must prevent model context requests');};
    try {await h.driveAI();assert.deepEqual(calls,[]);assert.equal(h.S.aiBusy,false);}
    finally{h.stopDuelPoll();}
  }
});

test('invalid or wrong-room preload manifests never acknowledge the current room',async()=>{
  for(const manifest of [{},{duel_id:'room-B',preload_codes:[123]},{duel_id:'room-A',preload_codes:null},
    {duel_id:'room-A',preload_codes:[0]},{duel_id:'room-A',preload_codes:['123']}]) {
    const {h,mounts}=fixture(),calls=[];let loads=0;
    h.resourcePreloader.ensureCards=async()=>loads++;
    h.context.fetch=async(path,options)=>{calls.push({path,method:options.method});return reply(manifest);};
    try {
      await h.prepareDuelResources();assert.equal(loads,0);assert.equal(mounts.length,0);
      assert.equal(calls.filter(call=>call.method==='POST').length,0);assert.match(h.S.duelResourceError,/资源清单不完整/);
    }finally{h.stopDuelPoll();}
  }
});

test('initial preparation catches cards revealed by a newer state before releasing its local loading barrier',async()=>{
  const {h,mounts}=fixture(),first=deferred(),second=deferred(),calls=[],loads=[];
  h.S.duel.resource_loading=loading(true,false);responses(h,calls,{readyPending:false});
  h.resourcePreloader.ensureCards=async(codes)=>{loads.push(copy(codes));await (loads.length===1?first:second).promise;};
  try {
    const preparing=h.prepareDuelResources();await settleDuelUI();
    h.applyState({...copy(h.S.duel),revision:2,players:h.S.duel.players.map((player,index)=>
      index===0?{...player,zones:{hand:[{code:456}]}}:player)});
    first.resolve();await settleDuelUI();assert.deepEqual(loads,[[123],[456]]);assert.equal(mounts.length,0);
    second.resolve();await preparing;assert.equal(h.S.duel.revision,2);assert.equal(h.duelResourceWaiting(),false);assert.ok(mounts.length>0);
  }finally{h.stopDuelPoll();}
});

function stateQueueFixture() {
  const base=fixture(),{h}=base,loaded=new Set([123]),loads=[],painted=[];
  h.S.duelResourcesPreparing=false;h.S.duel.resource_loading=loading(true,false);
  h.resourcePreloader.hasResource=async()=>true;
  h.resourcePreloader.resourceURL=url=>{
    const code=Number(/^\/card-image\/(\d+)/.exec(url)?.[1]);return loaded.has(code)?`blob:card-${code}`:url;
  };
  h.resourcePreloader.ensureCards=async(codes,options)=>{
    const gate=deferred();loads.push({codes:copy(codes),options,...gate});await gate.promise;codes.forEach(code=>loaded.add(code));
  };
  let disposed=0;
  h.setScene({dispose:()=>disposed++});h.override('updateDuelDOM',()=>painted.push(copy(h.S.duel)));
  return {...base,loads,painted,disposeCount:()=>disposed};
}

test('new public card states wait for decoded images while preserving the mounted scene and rendering only the latest state',async()=>{
  const {h,loads,painted,disposeCount}=stateQueueFixture();
  try {
    const next={...copy(h.S.duel),revision:2,prompt:{...h.S.duel.prompt,id:'p2'},players:h.S.duel.players.map((player,index)=>
      index===0?{...player,zones:{hand:[{code:456}]}}:player)};
    h.applyState(next);assert.equal(loads.length,1);assert.equal(h.S.duel.revision,1);assert.equal(h.S.duelResourcesPreparing,true);
    assert.equal(disposeCount(),0);assert.equal(painted.length,0);
    const latest={...copy(next),revision:3,players:next.players.map((player,index)=>
      index===0?{...player,zones:{hand:[{code:789}]}}:player)};
    h.applyState(latest);loads[0].resolve();await settleDuelUI();
    assert.equal(loads.length,2);assert.deepEqual(loads[1].codes,[789]);assert.equal(painted.length,0);
    loads[1].resolve();await settleDuelUI();
    assert.equal(h.S.duel.revision,3);assert.equal(h.S.duel.players[0].zones.hand[0].code,789);
    assert.equal(painted.length,1);assert.equal(disposeCount(),0);assert.equal(h.S.duelResourcesPreparing,false);
  }finally{h.stopDuelPoll();}
});

test('new-card preload failures preserve the existing scene and retry applies the retained latest state',async()=>{
  const {h,loads,painted,disposeCount}=stateQueueFixture();
  try {
    const next={...copy(h.S.duel),revision:2,players:h.S.duel.players.map((player,index)=>
      index===0?{...player,zones:{hand:[{code:456}]}}:player)};
    h.applyState(next);loads[0].reject(new Error('new card decode failed'));await settleDuelUI();
    assert.equal(disposeCount(),0,'failure must keep the old scene and its animation queue');assert.equal(painted.length,0);
    assert.match(h.S.duelResourceError,/decode failed/);
    h.bindDuelActions();await h.node('[data-retry-duel-resources]').dispatch('click');await settleDuelUI();
    assert.equal(loads.length,2);loads[1].resolve();await settleDuelUI();
    assert.equal(h.S.duel.revision,2);assert.equal(h.S.duelResourceError,'');assert.equal(disposeCount(),0);assert.equal(painted.length,1);
  }finally{h.stopDuelPoll();}
});
