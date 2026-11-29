/** Current application duel regressions using the shared DOM/VM fixtures. */
import test from "node:test";
import {assert, nativeSettingsModule, duelSyncModule, deferred, copy, opening, localConfig, harness, settleDuelUI, duelOverlayDOM, dynamicInspectorDuel, humanDuel, nativeCard, flushMicrotasks, BASE_CARD, OTHER_CARD, editorFixture} from "./helpers/client-harness.mjs";

function expireRequest(h,delay) {
  const entry=[...h.timers.entries()].find(([,timer])=>timer.delay===delay);
  assert.ok(entry,`request has a ${delay}ms deadline`);
  h.timers.delete(entry[0]);entry[1].fn();
}

test('polling the next material unlocks input before the old POST settles, and its late reply cannot unlock a newer move',async()=>{
  const h=harness(),first=deferred(),second=deferred(),requests=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'0',card:nativeCard(0,2,0)}]});
  h.override('api',async(_path,_method,body)=>{requests.push(copy(body));return requests.length===1?first.promise:second.promise;});
  const old=h.submitActions(['0']);await settleDuelUI();assert.equal(h.S.actionSubmitting,true);
  const next={...copy(h.S.duel),revision:2,events:[],prompt:{...copy(h.S.duel.prompt),id:'material-2',actions:[{id:'0',card:nativeCard(0,2,1)}]}};
  h.applyState(next);h.updateActionPanel();
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.node('#action-panel').hidden,false);assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('0');assert.deepEqual(copy(h.S.choices),['0']);
  const current=h.submitActions(['0']);await settleDuelUI();assert.equal(h.S.actionSubmitting,true);
  first.resolve(next);await old;
  assert.equal(h.S.actionSubmitting,true,'the obsolete POST cannot clear the newer request lock');
  assert.equal(h.S.duel.prompt.id,'material-2');
  second.resolve({...next,revision:3,prompt:{...next.prompt,id:'place',kind:18,actions:[{id:'place-0',player:0,location:4,sequence:0}]}});await current;
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duel.prompt.id,'place');
  assert.deepEqual(requests.map(body=>body.prompt_id),['human-p1','material-2']);
});

test('clock-only and stale state updates cannot release a material submission, while a next prompt aborts its pending transport',async()=>{
  const h=harness();humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material',card:nativeCard(0,2,0)}]});
  let signal;
  h.context.fetch=async(_path,init)=>new Promise((_,reject)=>{signal=init.signal;signal.addEventListener('abort',()=>{const error=new Error('superseded');error.name='AbortError';reject(error);},{once:true});});
  const work=h.submitActions(['material']);await settleDuelUI();
  h.applyState({...copy(h.S.duel),revision:2});assert.equal(h.S.actionSubmitting,true);assert.equal(signal.aborted,false);
  h.applyState({...copy(h.S.duel),revision:1,prompt:{...copy(h.S.duel.prompt),id:'stale'}});assert.equal(h.S.actionSubmitting,true);
  h.applyState({...copy(h.S.duel),revision:3,prompt:{...copy(h.S.duel.prompt),id:'next'}});await work;
  assert.equal(h.S.actionSubmitting,false);assert.equal(signal.aborted,true);assert.equal(h.messages.length,0);
  assert.ok(![...h.timers.values()].some(timer=>timer.delay===30000));
});

test('a lost material response reconciles the next kind26 prompt without submitting the move twice',async()=>{
  const h=harness(),requests=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material-0',card:nativeCard(0,2,0)}]});
  const next={...copy(h.S.duel),revision:2,events:[],prompt:{...copy(h.S.duel.prompt),id:'next-material',actions:[{id:'material-1',card:nativeCard(0,2,1)}]}};
  h.context.fetch=async(path,init)=>{
    requests.push({path,method:init.method,body:init.body&&JSON.parse(init.body)});
    if(init.method==='POST')return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('reply lost');error.name='AbortError';reject(error);},{once:true}));
    return {ok:true,json:async()=>next};
  };
  const work=h.submitActions(['material-0']);await settleDuelUI();
  assert.equal(h.S.actionSubmitting,true);expireRequest(h,30000);await work;
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duel.prompt.id,'next-material');assert.deepEqual(copy(h.S.choices),[]);
  assert.deepEqual(requests.map(item=>item.method),['POST','GET']);
  assert.deepEqual(requests[0].body,{prompt_id:'human-p1',action_ids:['material-0']});
  assert.match(h.actionPanel(),/data-action-id="material-1"/);
  assert.ok(![...h.timers.values()].some(timer=>[30000,10000].includes(timer.delay)));
});

test('a stalled response body and failed reconciliation release the action lock and retain the current material prompt',async()=>{
  const h=harness(),requests=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material',card:nativeCard(0,2,0)}]});
  h.context.fetch=async(path,init)=>{
    requests.push(init.method);
    return {ok:true,json:()=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('body unavailable');error.name='AbortError';reject(error);},{once:true}))};
  };
  const failure=assert.rejects(h.submitActions(['material']),error=>error.name==='TimeoutError');await settleDuelUI();
  expireRequest(h,30000);await settleDuelUI();assert.equal(h.S.actionSubmitting,true);
  expireRequest(h,10000);await failure;
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duel.prompt.id,'human-p1');assert.deepEqual(requests,['POST','GET']);
  h.chooseDuelAction('material');assert.deepEqual(copy(h.S.choices),['material']);
});

test('external cancellation preserves AbortError and removes the duel request deadline',async()=>{
  const h=harness(),controller=new AbortController();
  h.context.fetch=async(_path,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('left room');error.name='AbortError';reject(error);},{once:true}));
  const failure=assert.rejects(h.api('/api/duels/room-A','GET',undefined,{signal:controller.signal,timeoutMs:35000}),error=>error.name==='AbortError');
  controller.abort();await failure;
  assert.ok(![...h.timers.values()].some(timer=>timer.delay===35000));
});

test('a stalled server AI takeover expires before sending materials and leaves the current prompt usable',async()=>{
  const h=harness(),requests=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material',card:nativeCard(0,2,0)}]});
  h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};h.S.duel.ai_status={autoplay:true,paused:false,route:'server'};
  h.context.fetch=async(path,init)=>{requests.push(path);return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('pause reply lost');error.name='AbortError';reject(error);},{once:true}));};
  const failure=assert.rejects(h.submitActions(['material']),error=>error.name==='TimeoutError');await settleDuelUI();
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'current-material'},ai_status:{...copy(h.S.duel.ai_status),paused:true}});
  assert.equal(h.S.actionSubmitting,true);expireRequest(h,10000);await failure;
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.aiPaused,true);assert.equal(h.S.duel.prompt.id,'current-material');
  assert.deepEqual(requests,['/api/duels/room-A/ai-control']);h.chooseDuelAction('material');assert.deepEqual(copy(h.S.choices),['material']);
});

test('leaving a room cancels a stalled server AI takeover without sending its old materials',async()=>{
  const h=harness(),requests=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material',card:nativeCard(0,2,0)}]});
  h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};h.S.duel.ai_status={autoplay:true,paused:false,route:'server'};
  h.context.fetch=async(path,init)=>{requests.push(path);return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('left room');error.name='AbortError';reject(error);},{once:true}));};
  const work=h.submitActions(['material']);await settleDuelUI();h.stopDuelPoll();h.S.route='home';await work;
  assert.equal(h.S.actionSubmitting,false);assert.deepEqual(requests,['/api/duels/room-A/ai-control']);assert.equal(h.messages.length,0);
  assert.ok(![...h.timers.values()].some(timer=>timer.delay===10000));
});

test('a stalled duel subscription expires and schedules another poll instead of stopping state updates',async()=>{
  const h=harness();humanDuel(h);
  h.context.fetch=async(_path,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{const error=new Error('connection stalled');error.name='AbortError';reject(error);},{once:true}));
  try {
    h.startDuelPoll();const timer=[...h.timers.entries()].find(([,item])=>item.delay===0);h.timers.delete(timer[0]);const work=timer[1].fn();
    await settleDuelUI();expireRequest(h,35000);await work;
    assert.ok([...h.timers.values()].some(item=>item.delay===2000));assert.match(h.messages.at(-1),/对战请求超时/);
  }finally{h.S.route='home';h.stopDuelPoll();}
});

test('a successful move cannot swallow a DOM error, and the unchanged next prompt is repainted on the following snapshot',async()=>{
  const h=harness(),requests=[],paints=[];
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'material-0',card:nativeCard(0,2,0)}]});
  const next={...copy(h.S.duel),revision:2,events:[],prompt:{...copy(h.S.duel.prompt),id:'material-2',actions:[{id:'material-1',card:nativeCard(0,2,1)}]}};
  h.context.fetch=async(path,init)=>{requests.push(init.method);return {ok:true,json:async()=>next};};
  h.override('render',()=>{paints.push(h.S.duel.prompt.id);if(paints.length===1)throw new Error('DOM refresh failed');h.updateActionPanel();});
  await assert.rejects(h.submitActions(['material-0']),/DOM refresh failed/);
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duel.prompt.id,'material-2');assert.deepEqual(requests,['POST']);
  h.applyState(next);assert.deepEqual(paints,['material-2','material-2']);assert.equal(h.node('#action-panel').hidden,false);
  assert.match(h.actionPanel(),/data-action-id="material-1"/);h.applyState(next);assert.equal(paints.length,2);
});

test('a terminal snapshot with a failed DOM refresh keeps polling until its result is painted',async()=>{
  const h=harness();humanDuel(h);let paints=0,refreshes=0;
  const terminal={...copy(h.S.duel),revision:2,status:'finished',prompt:null,winner:'A'};
  h.context.fetch=async()=>({ok:true,json:async()=>terminal});
  h.override('render',()=>{if(++paints===1)throw new Error('result DOM failed');});
  h.override('refreshPlayerData',async()=>{refreshes++;});
  try {
    h.startDuelPoll();const entry=[...h.timers.entries()].find(([,item])=>item.delay===0);h.timers.delete(entry[0]);await entry[1].fn();
    const retry=[...h.timers.entries()].find(([,item])=>item.delay===2000);assert.ok(retry);h.timers.delete(retry[0]);await retry[1].fn();
    assert.equal(paints,2);assert.equal(refreshes,1);assert.ok(![...h.timers.values()].some(item=>item.delay===2000));
  }finally{h.S.route='home';h.stopDuelPoll();}
});

test("light duel instructions appear once in a popup and return when viewing the field", () => {
  for (const theme of ["light", "classic"]) {
    const h = harness();
    humanDuel(h, {kind:13, title:"是否发动效果？", min:1, max:1,
      actions:[{id:"yes", kind:"yes"}, {id:"no", kind:"no"}]});
    h.S.theme = theme;
    h.updateActionPanel();
    assert.equal(h.node("#action-panel").hidden, false);
    assert.equal(h.node("#native-prompt-hint").hidden, theme === "light");
    h.S.popupFieldHidden = true;
    h.updateActionPanel();
    assert.equal(h.node("#action-panel").dataset.mode, "field");
    assert.equal(h.node("#native-prompt-hint").hidden, false);
    assert.equal(h.node("#native-prompt-hint").textContent, "是否发动效果？");
  }
});

test("native duel regression: automatic pass failure is tried once and a new prompt can try again",async()=>{
  const h=harness(),requests=[];humanDuel(h,{id:"chain-one",kind:16,special_count:0,actions:[{id:"pass-one",kind:"pass"}]});h.S.chainTiming="smart";
  h.override("api",async(path,method,body)=>{requests.push({path,body:copy(body)});throw new Error("respond unavailable");});
  try {
    h.maybeAutoChain();await settleDuelUI();h.maybeAutoChain();await settleDuelUI();
    assert.equal(requests.length,1);assert.deepEqual(requests[0].body,{prompt_id:"chain-one",action_ids:["pass-one"]});assert.equal(h.S.actionSubmitting,false);
    h.S.duel.prompt={...h.S.duel.prompt,id:"chain-two",actions:[{id:"pass-two",kind:"pass"}]};h.S.duel.revision++;
    h.maybeAutoChain();await settleDuelUI();h.maybeAutoChain();await settleDuelUI();
    assert.equal(requests.length,2);assert.deepEqual(requests[1].body,{prompt_id:"chain-two",action_ids:["pass-two"]});assert.equal(h.messages.filter(message=>message==="respond unavailable").length,2);
  }finally{h.S.route="home";h.stopDuelPoll();}
});

test("native duel regression: replacing settings with another modal cannot submit automatic pass",async()=>{
  const h=harness(),ui=duelOverlayDOM(h),requests=[];humanDuel(h,{kind:16,special_count:0,actions:[{id:"pass",kind:"pass"}]});h.S.chainTiming="smart";
  h.override("api",async(path,method,body)=>{requests.push(copy(body));return{...h.S.duel,prompt:null};});
  try {
    await h.openDuelSettings();assert.equal(ui.root.children.length,1);
    h.modal("查看当前构筑","<p>读取卡片</p>");await settleDuelUI();
    assert.equal(requests.length,0);assert.match(ui.root.innerHTML,/查看当前构筑/);
    h.closeModal();h.maybeAutoChain();await settleDuelUI();assert.equal(requests.length,1);
  }finally{h.S.route="home";h.closeModal();h.stopDuelPoll();}
});

test("native duel regression: polling preserves the log reader focus and independent scroll position",()=>{
  const h=harness(),drawer=h.node("#native-duel-log");humanDuel(h);h.S.duel.log=["抽一张卡"];h.S.duelLogOpen=true;
  let reader=null,drawerHTML="",drawerWrites=0,readerWrites=0;
  drawer.querySelector=selector=>selector===".native-log-reader"?reader:h.node(`log:${selector}`);
  Object.defineProperty(drawer,"innerHTML",{get:()=>drawerHTML,set(value){
    drawerHTML=value;drawerWrites++;
    if(reader&&h.context.document.activeElement===reader)h.context.document.activeElement=null;
    reader=h.node(`log-reader:${drawerWrites}`);reader.scrollTop=0;reader.scrollHeight=600;reader.clientHeight=100;
    let content="";Object.defineProperty(reader,"innerHTML",{configurable:true,get:()=>content,set(value){content=value;readerWrites++;}});
  }});
  h.updateDuelLog();const initial=reader;initial.scrollTop=44;initial.focus();
  h.updateDuelLog();assert.equal(reader,initial);assert.equal(drawerWrites,1);assert.equal(readerWrites,1);assert.equal(h.context.document.activeElement,initial);assert.equal(reader.scrollTop,44);
  h.S.duel.log.push("发动效果");h.updateDuelLog();assert.equal(reader,initial);assert.equal(h.context.document.activeElement,initial);assert.equal(reader.scrollTop,44);assert.match(reader.innerHTML,/发动效果/);
  reader.scrollTop=590;h.S.duel.log.push("对方响应");h.updateDuelLog();assert.equal(reader.scrollTop,600);
});

test("native duel regression: a late current-deck response cannot replace a newer page or modal",async()=>{
  for(const leave of["page","modal","room"]){
    const h=harness(),ui=duelOverlayDOM(h),waiting=deferred();humanDuel(h);let fetched=false;
    h.override("api",async path=>{if(path==="/api/cards/1")return {code:1,name:"卡名",desc:"卡文",type:0x11,level:1,atk:100,def:100};assert.equal(path,"/api/duels/room-A/deck");fetched=true;return waiting.promise;});
    await h.openDuelSettings();const loading=h.node("[data-current-duel-deck]").click();await settleDuelUI();assert.equal(fetched,true);
    if(leave==="page"){h.S.route="home";h.closeModal();}
    else if(leave==="modal")h.modal("新的卡片阅读","<p>当前阅读</p>");
    else{h.S.duel={...h.S.duel,id:"room-B"};h.modal("新房间设置","<p>新房间</p>");}
    waiting.resolve({name:"旧房间构筑",main:[1],extra:[],side:[]});await loading;await settleDuelUI();
    assert.equal(ui.root.innerHTML.includes("旧房间构筑"),false);assert.equal(ui.root.innerHTML.includes('<h2 id="dialog-title">当前卡组'),false);
    if(leave==="modal")assert.match(ui.root.innerHTML,/新的卡片阅读/);if(leave==="room")assert.match(ui.root.innerHTML,/新房间设置/);
    h.S.route="home";h.closeModal();h.stopDuelPoll();
  }
});

test("native duel regression: numeric settings input updates the dirty status through the real binder",async()=>{
  const h=harness(),ui=duelOverlayDOM(h);humanDuel(h);h.S.preferences={client_settings:{FPS:60}};let state;
  h.override("bindNativeSettings",(host,draft,callbacks)=>{state=draft;return nativeSettingsModule.bindNativeSettings(host,draft,callbacks);});
  await h.openDuelSettings();assert.equal(ui.dirty.textContent,"已保存");
  const input=h.node('[data-native-setting="FPS"]');input.parentElement=ui.host;input.dataset.nativeSetting="FPS";input.value="120";input.focus();
  await ui.host.dispatch("input",{target:input});assert.equal(state.values.FPS,120);assert.equal(state.isDirty(),true);assert.match(ui.dirty.textContent,/未保存/);
  h.S.route="home";h.closeModal();h.stopDuelPoll();
});

test("saving native confirmation position changes real dialog order while cancel and confirm keep their actions", async () => {
  const h = harness(); let confirmed = 0;
  h.S.route = "settings"; h.S.duel = null;
  h.S.preferences = {theme: "light", display_name: "A", client_settings: {Confirm: false}};
  h.nativeSettingsPage(); h.S.nativeSettings.values.Confirm = true;
  h.context.confirmAction("确认测试", "确定操作", () => confirmed++);
  let html = h.node("#modal-root").innerHTML;
  assert.ok(html.indexOf("data-cancel") < html.indexOf("data-confirm"), "unsaved setting changes do not move confirmation actions");
  h.closeModal();
  h.override("api", async (_path, _method, body) => ({...h.S.preferences, ...body, client_settings: {...h.S.preferences.client_settings, ...body.client_settings}}));
  assert.equal(await h.saveNativeSettings(), true);
  h.context.confirmAction("确认测试", "确定操作", () => confirmed++);
  html = h.node("#modal-root").innerHTML;
  assert.ok(html.indexOf("data-confirm") < html.indexOf("data-cancel"));
  await h.node("[data-cancel]").click(); assert.equal(confirmed, 0); assert.equal(h.node("#modal-root").innerHTML, "");
  h.context.confirmAction("确认测试", "确定操作", () => confirmed++);
  await h.node("[data-confirm]").click(); assert.equal(confirmed, 1); assert.equal(h.node("#modal-root").innerHTML, "");
});

test('native duel inspector: polling refreshes exact visible-instance stats and preserves scroll without changing the card cache',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),original=copy(base),info=h.node('#native-card-info');
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
  assert.match(info.innerHTML,/native-duel-stat up" data-live-stat="atk">3700/);
  assert.match(info.innerHTML,/native-duel-stat down" data-live-stat="def">2000/);
  let html=info.innerHTML;Object.defineProperty(info,'innerHTML',{configurable:true,get:()=>html,set:value=>{html=value;info.scrollTop=0;}});info.scrollTop=137;
  h.setScene({update(){},refreshLayout(){}});
  for(const name of ['applyClientResourceSettings','updateFieldMusic','maybeAutoChain'])h.override(name,()=>{});
  h.override('render',()=>h.context.updateDuelDOM());
  const next=copy(h.S.duel);next.revision++;
  Object.assign(next.players[0].zones.monster[0],{atk:4300,def:2500,attribute:4,race:1,level:7});h.applyState(next);
  assert.match(html,/native-duel-stat up" data-live-stat="atk">4300/);assert.match(html,/native-duel-stat equal" data-live-stat="def">2500/);
  assert.match(html,/炎.*战士族/);assert.match(html,/native-duel-stat down" data-live-stat="level">7/);assert.equal(info.scrollTop,137);
  assert.deepEqual(copy(h.S.cards.get(base.code)),original);
  await h.inspectSceneCard(base.code,false,next.players[0].zones.monster[1]);
  assert.match(html,/data-live-stat="atk">1200/);assert.doesNotMatch(html,/4300|4500|9999999/);
  await h.inspectSceneCard(base.code);assert.match(html,/data-live-stat="atk">3000/);assert.deepEqual(copy(h.S.cards.get(base.code)),original);
});

test('native duel inspector: DOM attribute serialization cannot reload unchanged card images on polls',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info');
  // A real browser normalizes empty attributes and resets scroll on innerHTML.
  let html='',paints=0;
  Object.defineProperty(info,'innerHTML',{configurable:true,get:()=>html,set:value=>{
    paints++;html=value.replaceAll('data-user-content>','data-user-content="">');info.scrollTop=0;
  }});
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
  info.scrollTop=117;
  for(let poll=0;poll<4;poll++)h.context.refreshDuelInspector();
  assert.equal(paints,1);assert.equal(info.scrollTop,117);
  h.S.duel.players[0].zones.monster[0].atk=4200;h.context.refreshDuelInspector();
  assert.equal(paints,2);assert.match(html,/data-live-stat="atk">4200/);assert.equal(info.scrollTop,117);
  h.S.duel.players[0].zones.monster[1].atk=4200;
  h.S.duel.players[0].zones.monster[1].def=2000;
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[1]);
  assert.equal(paints,2,'same markup reuses the painted DOM for another instance');
  assert.equal(info.scrollTop,0,'a different instance starts at the beginning');
});

test('native duel inspector: hidden slots cannot borrow another visible copy and face-down instances return to original values',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info');
  await h.inspectSceneCard(base.code,false,{code:base.code,player:1,location:4,sequence:1});
  assert.match(info.innerHTML,/data-live-stat="atk">3000/);assert.doesNotMatch(info.innerHTML,/4500|3700|9999999/);assert.equal(h.S.duelInspector.ref,null);
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
  Object.assign(h.S.duel.players[0].zones.monster[0],{position:8,atk:9900,attribute:4,race:1});h.context.refreshDuelInspector();
  assert.match(info.innerHTML,/native-duel-stat equal" data-live-stat="atk">3000/);assert.match(info.innerHTML,/光.*龙族/);assert.doesNotMatch(info.innerHTML,/9900|战士族/);
});

test('native duel inspector: movement follows the selected instance and resets departed values instead of reading its replacement',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info'),from={player:0,location:4,sequence:0};
  await h.inspectSceneCard(base.code,false,{...base,...from});info.scrollTop=81;
  h.S.duel.players[0].zones.grave=[{...base,sequence:0,position:1}];h.S.duel.players[0].zones.monster[0].atk=9000;
  h.S.duel.events=[{id:1,type:'move',from,to:{player:0,location:16,sequence:0},from_position:1,to_position:1}];h.context.refreshDuelInspector();
  assert.equal(h.S.duelInspector.ref.location,16);assert.match(info.innerHTML,/data-live-stat="atk">3000/);assert.doesNotMatch(info.innerHTML,/9000|3700/);assert.equal(info.scrollTop,81);
  h.S.duel.players[0].zones.grave=[];h.S.duel.players[1].zones.hand=[{code:0,sequence:0,position:8,atk:123456}];
  h.S.duel.events.push({id:2,type:'move',from:{player:0,location:16,sequence:0},to:{player:1,location:2,sequence:0},from_position:1,to_position:8});h.context.refreshDuelInspector();
  assert.equal(h.S.duelInspector.ref,null);assert.match(info.innerHTML,/data-live-stat="atk">3000/);assert.doesNotMatch(info.innerHTML,/9000|123456/);
});

test('native duel inspector: list movement shifts the exact selected sequence before its next field placement',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info');
  h.S.duel.players[0].zones.hand=[0,1,2].map(sequence=>({...base,player:0,location:2,sequence,position:8}));
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.hand[2]);
  h.S.duel.players[0].zones.hand=[{...base,sequence:0,position:8}];h.S.duel.players[0].zones.monster[1].atk=5100;
  h.S.duel.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:16,sequence:0}},{id:2,type:'move',from:{player:0,location:2,sequence:1},to:{player:0,location:4,sequence:1}}];
  h.context.refreshDuelInspector();assert.equal(h.S.duelInspector.ref.sequence,1);assert.equal(h.S.duelInspector.ref.location,4);assert.match(info.innerHTML,/data-live-stat="atk">5100/);
});

test('native duel inspector: unknown and clamped battle values use native comparisons without changing catalog values',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),card=h.S.duel.players[0].zones.monster[0],info=h.node('#native-card-info');
  card.atk=-2;card.def=-1;await h.inspectSceneCard(base.code,false,card);
  assert.match(info.innerHTML,/native-duel-stat down" data-live-stat="atk">\?/);assert.match(info.innerHTML,/native-duel-stat up" data-live-stat="def">99999999/);
  assert.equal(h.S.cards.get(base.code).atk,3000);assert.equal(h.S.cards.get(base.code).def,2500);
});

test('native duel inspector: current pendulum scales and link markers reach the reader without changing catalog facts',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),card=h.S.duel.players[0].zones.monster[0],info=h.node('#native-card-info');
  Object.assign(base,{type:0x1000021,lscale:4,rscale:4});Object.assign(card,{type:base.type,lscale:7,rscale:2});
  await h.inspectSceneCard(base.code,false,card);
  assert.match(info.innerHTML,/native-duel-stat up" data-live-stat="lscale">7/);assert.match(info.innerHTML,/native-duel-stat down" data-live-stat="rscale">2/);
  Object.assign(base,{type:0x4000021,link:1,link_marker:2});Object.assign(card,{type:base.type,link:3,link_marker:0x49,def:0});h.context.refreshDuelInspector();
  assert.match(info.innerHTML,/LINK-3/);assert.match(info.innerHTML,/↖.*←.*↙/);assert.doesNotMatch(info.innerHTML,/DEF|灵摆刻度/);
  assert.equal(h.S.cards.get(base.code).link_marker,2);assert.equal(h.S.cards.get(base.code).lscale,4);assert.equal(h.S.cards.get(base.code).rscale,4);
});

test('native duel inspector: cache reload retains instance and scroll, and stale language requests cannot replace fresh text',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info'),old=deferred(),fresh=deferred(),requests=[];
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);info.scrollTop=93;
  h.S.cards.clear();h.override('api',async path=>{requests.push(path);return requests.length===1?old.promise:fresh.promise;});
  h.context.refreshDuelInspector();h.context.refreshDuelInspector();await flushMicrotasks();assert.equal(requests.length,1);
  h.S.preferences={client_settings:{CardLanguage:'en-US'}};h.context.refreshDuelInspector();await flushMicrotasks();assert.equal(requests.length,2);
  old.resolve({...base,name:'过时中文'});await flushMicrotasks();assert.equal(h.S.cards.has(base.code),false);assert.doesNotMatch(info.innerHTML,/过时中文/);
  fresh.resolve({...base,name:'Blue-Eyes White Dragon'});await flushMicrotasks();
  assert.match(info.innerHTML,/Blue-Eyes White Dragon/);assert.match(info.innerHTML,/data-live-stat="atk">3700/);assert.equal(info.scrollTop,93);assert.equal(h.S.cards.get(base.code).atk,3000);
});

test('native duel inspector: a delayed card request follows intervening movement without reading a replacement instance',async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),pending=deferred(),info=h.node('#native-card-info');h.S.cards.clear();h.override('api',()=>pending.promise);
  const work=h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
  h.S.duel.players[0].zones.grave=[{...base,sequence:0,position:1}];h.S.duel.players[0].zones.monster[0].atk=8000;
  h.S.duel.events=[{id:1,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:16,sequence:0}}];
  pending.resolve(base);await work;assert.equal(h.S.duelInspector.ref.location,16);assert.match(info.innerHTML,/data-live-stat="atk">3000/);assert.doesNotMatch(info.innerHTML,/8000/);
});

test('native duel inspector: superseded or departed requests cannot repaint or refill another account or room cache',async()=>{
  for(const transition of ['selection','room','account','page']){
    const h=harness(),base=dynamicInspectorDuel(h),pending=deferred(),info=h.node('#native-card-info');h.S.cards.clear();h.override('api',()=>pending.promise);
    const work=h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
    if(transition==='selection'){h.S.cards.set(2,{code:2,name:'当前卡',type:2,desc:'当前卡文'});await h.inspectSceneCard(2);}
    else{info.innerHTML='新的页面';if(transition==='room')h.S.duel={...h.S.duel,id:'room-new'};else if(transition==='account'){h.clearAccountState();h.S.accountEpoch++;h.S.user={id:'B'};}else h.S.route='home';}
    pending.resolve(base);await work;assert.equal(h.S.cards.has(base.code),false);assert.doesNotMatch(info.innerHTML,/青眼白龙|3700/);
    assert.match(info.innerHTML,transition==='selection'?/当前卡文/:/新的页面/);
  }
});

test("native parity audit: late card dialogs cannot replace newer cards or another page", async () => {
  const h=harness(),first=deferred(),second=deferred(),late=deferred(),opened=[];
  h.S.route="decks";
  h.override("api",path=>path.endsWith("/1")?first.promise:path.endsWith("/2")?second.promise:late.promise);
  h.override("modal",(title,html)=>opened.push(html));h.override("applyClientResourceSettings",()=>{});
  const a=h.showCard(1),b=h.showCard(2);
  second.resolve({code:2,name:"第二张",type:2,desc:"效果"});await b;
  first.resolve({code:1,name:"第一张",type:2,desc:"效果"});await a;
  assert.equal(opened.length,1);assert.match(opened[0],/第二张/);assert.equal(h.S.cards.has(1),false);
  const c=h.showCard(3);h.S.pageToken++;h.S.route="home";late.resolve({code:3,name:"旧页面",type:2,desc:"效果"});await c;
  assert.equal(opened.length,1);assert.equal(h.S.cards.has(3),false);
});

test("native parity audit: closing a dialog invalidates a pending card request", async () => {
  const h=harness(),pending=deferred();let opened=0;
  h.S.route="decks";
  h.override("api",()=>pending.promise);h.override("modal",()=>opened++);
  const request=h.showCard(4);h.closeModal();pending.resolve({code:4,name:"旧请求",type:2,desc:"效果"});await request;
  assert.equal(opened,0);assert.equal(h.S.cards.has(4),false);
});

test("duel card inspection closes a zone dialog and uses the persistent left reader",async()=>{
  const h=harness(),base=dynamicInspectorDuel(h),info=h.node('#native-card-info');let opened=0,closed=0;
  h.override('modal',()=>opened++);h.override('closeModal',()=>closed++);
  await h.showCard(base.code);
  assert.equal(closed,1);assert.equal(opened,0);assert.match(info.innerHTML,/青眼白龙/);
  assert.equal(h.S.duelInspector.code,base.code);
});

test("old room poll cannot overwrite a newly opened room", async () => {
  const h = harness(),
    reply = deferred();
  h.override("api", () => reply.promise);
  h.override("driveAI", async () => {});
  h.startDuelPoll();
  const timer = [...h.timers.values()].find((item) => item.delay === 0);
  const work = timer.fn();
  h.stopDuelPoll();
  h.S.duel = opening("room-new");
  reply.resolve(opening("room-A"));
  await work;
  assert.equal(h.S.duel.id, "room-new");
});

test("applyState rejects another room and revisions older than the current one", () => {
  const h = harness();
  h.S.duel.revision = 5;
  h.applyState({ ...opening(), revision: 4 });
  assert.equal(h.S.duel.revision, 5);
  h.applyState({ ...opening("other-room"), revision: 100 });
  assert.equal(h.S.duel.id, "room-A");
  h.applyState({ ...opening(), revision: 6 });
  assert.equal(h.S.duel.revision, 6);
});

const matchClock=(overrides={})=>({enabled:true,limit_seconds:180,remaining_ms:{A:175000,'ai-A':180000},active_player:'A',turn:1,version:1,sampled_at:1000,pause_reason:null,...overrides});

test('match clocks refresh same-revision polls, preserve a newer ACK, and dispose on room exit',()=>{
  const h=harness(),updates=[];let disposed=0,rendered=0;
  humanDuel(h);h.S.duel={...h.S.duel,mode:'match',clock:matchClock()};
  h.override('render',()=>rendered++);
  h.override('mountDuelClock',(host,{state,selfId})=>{
    assert.equal(host,h.node('#native-duel-clock'));assert.equal(selfId,'A');updates.push(copy(state.clock));
    return{update(next){updates.push(copy(next.clock));},dispose(){disposed++;}};
  });
  h.context.updateDuelClock();
  const refreshed=matchClock({remaining_ms:{A:171000,'ai-A':180000},sampled_at:5000});
  h.applyState({...copy(h.S.duel),clock:refreshed});assert.equal(rendered,0);assert.deepEqual(updates.at(-1),refreshed);
  const stale={...copy(h.S.duel),clock:matchClock({sampled_at:2000})};
  h.applyState(stale);assert.deepEqual(h.S.duel.clock,refreshed);assert.deepEqual(updates.at(-1),refreshed);
  h.stopDuelPoll();assert.equal(disposed,1);
  h.S.route='home';h.context.updateDuelClock();assert.equal(disposed,1);
  h.S.route='duel';h.context.updateDuelClock();h.clearAccountState();assert.equal(disposed,2);
});

test('match presentation ACK updates the decision clock immediately and cannot touch another room or a finished duel',()=>{
  const h=harness(),updates=[];let syncOptions;
  humanDuel(h);h.S.duel={...h.S.duel,mode:'match',presentation_sync:true,clock:matchClock({pause_reason:'presentation',active_player:null})};
  h.override('mountDuelClock',(_host,{state})=>{updates.push(copy(state.clock));return{update(next){updates.push(copy(next.clock));},dispose(){}};});
  h.override('mountDuelPresentationSync',options=>{syncOptions=options;return{update(){},check(){},dispose:async()=>{}};});
  h.context.ensureDuelPresentationSync();
  const resumed=matchClock({version:2,sampled_at:2000});syncOptions.onClock(resumed);
  assert.deepEqual(h.S.duel.clock,resumed);assert.deepEqual(updates.at(-1),resumed);
  syncOptions.onClock(matchClock({version:1,sampled_at:9000}));assert.deepEqual(h.S.duel.clock,resumed);
  const before=updates.length;h.S.duel={...h.S.duel,id:'other-room'};syncOptions.onClock(matchClock({version:3}));assert.equal(updates.length,before);
  h.S.duel={...h.S.duel,id:'room-A',status:'finished',clock:resumed};syncOptions.onClock(matchClock({version:4}));assert.deepEqual(h.S.duel.clock,resumed);
  h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();
});

test('a completed presentation unlocks its card commands without a new revision, and heartbeats preserve the current interaction',async()=>{
  const h=harness(),card=nativeCard(),button=h.node('effect-command'),panel=h.node('#action-panel'),clockUpdates=[],submitted=[];
  humanDuel(h,{actions:[{id:'activate',kind:'activate',card}]});
  h.S.duel.presentation_sync=true;h.S.duel.clock=matchClock({active_player:null,pause_reason:'presentation'});
  h.S.contextRef={...card,zone:'hand'};h.S.contextActions=['activate'];h.S.actionOpen=true;
  button.dataset.actionId='activate';button.dataset.nativeCommand='activate';
  for(const query of ['[data-action-id]','#action-panel [data-action-id]','#action-panel .native-card-command'])h.queryLists.set(query,[button]);
  panel.contains=element=>element===button;
  let remaining=700,markup='',paints=0,now=0,version=0,sync;
  Object.defineProperty(panel,'innerHTML',{get:()=>markup,set(value){markup=value;paints++;button.disabled=/data-action-id="activate"[^>]*\bdisabled\b/.test(value);}});
  h.setScene({get pendingPresentationDuration(){return remaining;},setSelection(){}});
  h.override('updateActionPanel',h.updateActionPanel);h.override('layoutCurrentDuelPopup',()=>{});
  h.override('driveAI',()=>{});h.override('submitActions',ids=>submitted.push(copy(ids)));
  h.override('mountDuelClock',(_host,{state})=>{
    clockUpdates.push(copy(state.clock));
    return{update(next){clockUpdates.push(copy(next.clock));},dispose(){}};
  });
  h.override('mountDuelPresentationSync',options=>{
    sync=duelSyncModule.mountDuelPresentationSync({...options,now:()=>now});return sync;
  });
  h.override('api',async(_path,method,body)=>{
    if(method==='DELETE')return{released:true};
    const completed=body.completed_revision;
    return{completed_revision:completed,clock:matchClock({version:++version,sampled_at:now,
      active_player:completed>=1?'A':null,pause_reason:completed>=1?null:'presentation'})};
  });
  try {
    h.updateActionPanel();assert.equal(panel.hidden,true);assert.equal(button.disabled,true);
    h.context.ensureDuelPresentationSync();await settleDuelUI();
    assert.equal(sync.completedRevision,-1);assert.equal(h.context.currentDuelActivity().kind,'presentation');
    remaining=0;
    h.context.ensureDuelPresentationSync();await settleDuelUI();
    assert.equal(h.S.duel.revision,1,'no game snapshot is needed to release the completed presentation');
    assert.equal(sync.acknowledgedRevision,1);assert.equal(panel.hidden,false);assert.equal(button.disabled,false);
    assert.equal(panel.dataset.presentationBusy,'false');assert.equal(h.context.currentDuelActivity().kind,'active');
    assert.equal(h.node('#native-duel-operation-status').textContent,'我方正在操作');
    assert.equal(clockUpdates.at(-1).active_player,'A');assert.equal(clockUpdates.at(-1).pause_reason,null);
    button.focus();h.S.choices=['activate'];
    const completedPaints=paints,focus=h.context.document.activeElement;
    now=10000;sync.check();await settleDuelUI();
    assert.equal(clockUpdates.at(-1).sampled_at,10000,'heartbeat clocks still reach the time display');
    assert.equal(h.context.currentDuelActivity().kind,'active','an in-flight heartbeat cannot rewrite the completed queue as busy');
    assert.equal(h.node('#native-duel-operation-status').textContent,'我方正在操作');
    assert.equal(paints,completedPaints,'heartbeat ACKs do not rebuild the current command buttons');
    assert.equal(h.context.document.activeElement,focus);assert.deepEqual(copy(h.S.choices),['activate']);
    await button.click();await settleDuelUI();assert.deepEqual(submitted,[['activate']]);
  } finally {
    h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();await settleDuelUI();
  }
});

test('match and custom controls retain native commands and reset playback to the normal presentation speed',()=>{
  for(const mode of ['match','custom']) {
    const h=harness();humanDuel(h);h.S.duel={...h.S.duel,mode,clock:matchClock()};
    h.S.preferences={client_settings:{DuelAcc:5}};
    const clock=h.context.ensureDuelPresentationClock();
    assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED);
    const page=h.context.duelPage();assert.match(page,/id="native-duel-clock"/);assert.match(page,/data-duel-timing/);
    assert.doesNotMatch(page,/data-duel-playback|data-duel-speed/);
    clock.setSpeed(4);clock.setPaused(true);
    assert.equal(h.context.ensureDuelPresentationClock(),clock);
    h.toggleDuelPresentationPaused();h.toggleDuelPresentationSpeed();
    assert.equal(clock.paused,false);assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED);
    h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();
  }
});

test('a zero displayed match clock awaits the server while time-limit results count as normal wins and losses',()=>{
  for(const winner of ['A','ai-A']) {
    const h=harness();humanDuel(h);h.S.duel={...h.S.duel,mode:'match',clock:matchClock({remaining_ms:{A:0,'ai-A':180000}})};
    h.context.updateDuelResult();assert.equal(h.node('#duel-result').innerHTML,'');
    h.S.duel={...h.S.duel,status:'finished',end_reason:'time_limit',winner,prompt:null};
    h.context.updateDuelResult();const result=h.node('#duel-result').innerHTML;
    assert.match(result,winner==='A'?/VICTORY.*对手操作时间耗尽/:/DEFEAT.*操作时间耗尽，判负/);
    assert.doesNotMatch(result,/决斗中断|DRAW/);h.S.route='home';h.stopDuelPoll();
  }
});

test("late manual submit cannot apply to a new room", async () => {
  const h = harness(),
    reply = deferred();
  h.S.duel.prompt.player = "A";
  h.S.duel.players[0].ai = false;
  h.override("api", () => reply.promise);
  const work = h.submitActions(["legal"]);
  h.stopDuelPoll();
  h.S.duel = opening("room-new");
  reply.resolve({ ...opening(), revision: 2 });
  await work;
  assert.equal(h.S.duel.id, "room-new");
});

test("scene multiselect toggles selected zones off and preserves click order within its maximum", () => {
  const h = harness();
  h.S.duel.prompt = {
    id: "select-zones",
    player: "A",
    controller: "A",
    min: 1,
    max: 2,
    ordered: true,
    actions: [0, 1, 2].map((sequence) => ({
      id: `zone-${sequence}`,
      player: 0,
      location: 4,
      sequence,
      label: `区域 ${sequence}`,
    })),
  };
  const zone = (sequence) => ({
    player: "A",
    location: 4,
    sequence,
    zone: "monster",
  });
  h.selectSceneZone(zone(0));
  h.selectSceneZone(zone(1));
  assert.deepEqual(copy(h.S.choices), ["zone-0", "zone-1"]);
  h.selectSceneZone(zone(0));
  assert.deepEqual(copy(h.S.choices), ["zone-1"]);
  h.selectSceneZone(zone(2));
  assert.deepEqual(copy(h.S.choices), ["zone-1", "zone-2"]);
  h.selectSceneZone(zone(0));
  assert.equal(h.S.choices.length, 2);
  h.selectSceneZone(zone(2));
  assert.deepEqual(copy(h.S.choices), ["zone-1"]);
});

for (const change of ["prompt", "room"]) {
  test(`delayed card inspection cannot open actions for a stale ${change}`, async () => {
    const h = harness(),
      reply = deferred();
    h.S.duel.prompt.controller = "A";
    h.override("inspectSceneCard", () => reply.promise);
    const work = h.selectSceneCard(
      { code: 89631139, sequence: 0, location: 4 },
      { player: 0, actions: [{ id: "legal" }] },
    );
    if (change === "room") await h.openDuel("room-new", opening("room-new"));
    else
      h.S.duel.prompt = {
        ...h.S.duel.prompt,
        id: "p2",
        actions: [{ id: "new-legal" }],
      };
    h.S.contextActions = ["new-legal"];
    h.S.actionOpen = false;
    reply.resolve();
    await work;
    assert.deepEqual(copy(h.S.contextActions), ["new-legal"]);
    assert.equal(h.S.actionOpen, false);
  });
}

test("opening a new room clears old action context even when both rooms start at prompt p1", async () => {
  const h = harness();
  Object.assign(h.S, {
    choices: ["old"],
    contextActions: ["old"],
    actionOpen: true,
    aiError: "old error",
    aiNote: "old strategy",
    aiPaused: true,
  });
  await h.openDuel("room-new", opening("room-new"));
  assert.equal(h.S.duel.id, "room-new");
  assert.equal(h.S.duel.prompt.id, "p1");
  assert.deepEqual(copy(h.S.choices), []);
  assert.equal(h.S.contextActions, null);
  assert.equal(h.S.actionOpen, false);
  assert.equal(h.S.aiError, null);
  assert.equal(h.S.aiNote, "");
  assert.equal(h.S.aiPaused, false);
});

test("opening a different owned deck starts with its cards rather than a previous related filter or inspector", () => {
  const h = harness(),
    first = editorFixture(h),
    next = {
      id: "editor-next",
      name: "新构筑",
      main: [OTHER_CARD],
      extra: [],
      side: [],
    };
  h.S.decks = [copy(first), next];
  h.S.relatedCode = BASE_CARD;
  h.S.editorInspectedCode = BASE_CARD;
  h.navigate("editor", next);
  assert.equal(h.S.editor.id, "editor-next");
  assert.deepEqual(copy(h.S.editor.main), [OTHER_CARD]);
  assert.equal(h.S.relatedCode, null);
  assert.equal(h.S.editorInspectedCode, null);
});

test("inspector card text keeps each card's reading position when switching away and back", async () => {
  const h = harness();
  editorFixture(h);
  await h.showEditorInspector(BASE_CARD);
  const reader = h.node(".editor-effect-reader");
  reader.scrollTop = 147;
  await h.showEditorInspector(OTHER_CARD);
  assert.equal(reader.scrollTop, 0);
  reader.scrollTop = 82;
  await h.showEditorInspector(BASE_CARD);
  assert.equal(reader.scrollTop, 147);
  await h.showEditorInspector(OTHER_CARD);
  assert.equal(reader.scrollTop, 82);
});

test("native commands remain usable while their card reading is waiting for the catalog", async () => {
  const h=harness(),card=nativeCard(),pending=deferred(),calls=[];
  humanDuel(h,{actions:[{id:'summon',kind:'summon',card,label:'通常召唤'}]});
  h.override('inspectSceneCard',h.inspectSceneCard);
  h.override('api',async(path,method,body)=>{
    if(path===`/api/cards/${card.code}`)return pending.promise;
    calls.push({path,method,body:copy(body)});
    return {...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'place-next',kind:18,actions:[{id:'place',player:0,location:4,sequence:2}]}};
  });
  await h.selectSceneCard(card,{...card,zone:'hand'});
  assert.deepEqual(copy(h.S.contextActions),['summon']);assert.equal(h.S.actionOpen,true);
  await h.chooseDuelAction('summon');
  assert.deepEqual(calls,[{path:'/api/duels/room-A/respond',method:'POST',body:{prompt_id:'human-p1',action_ids:['summon']}}]);
  assert.equal(h.S.duel.prompt.id,'place-next');assert.equal(h.S.contextActions,null);
  pending.resolve({code:card.code,name:'卡片',type:17,level:4,atk:1000,def:1000,desc:'卡文'});await flushMicrotasks();
  assert.equal(h.S.duel.prompt.id,'place-next');assert.equal(h.S.contextActions,null);assert.equal(h.S.actionOpen,false);
});

test("a card reading failure reports its error without blocking a legal command", async () => {
  const h=harness(),card=nativeCard(),calls=[];
  humanDuel(h,{actions:[{id:'activate',kind:'activate',card,label:'发动'}]});h.override('inspectSceneCard',h.inspectSceneCard);
  h.override('api',async(path,method,body)=>{
    if(path.startsWith('/api/cards/'))throw new Error('卡片详情暂不可用');
    calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};
  });
  await h.selectSceneCard(card,{...card,zone:'hand'});await flushMicrotasks();
  assert.deepEqual(copy(h.S.contextActions),['activate']);assert.equal(h.S.actionOpen,true);
  assert.equal(h.messages.filter(message=>message==='卡片详情暂不可用').length,1);
  await h.chooseDuelAction('activate');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['activate']}]);
});

test("switching cards within one native prompt silences the old reading failure and keeps the current command usable", async () => {
  const h=harness(),card=nativeCard(),nextCard={...card,code:2,sequence:1},pending=deferred(),calls=[],info=h.node('#native-card-info');
  humanDuel(h,{actions:[{id:'old-command',kind:'summon',card,label:'通常召唤'},{id:'current-command',kind:'activate',card:nextCard,label:'发动'}]});
  h.override('inspectSceneCard',h.inspectSceneCard);
  h.override('api',async(path,method,body)=>{
    if(path.startsWith('/api/cards/'))return pending.promise;
    calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};
  });
  await h.selectSceneCard(card,{...card,zone:'hand'});assert.deepEqual(copy(h.S.contextActions),['old-command']);
  h.S.cards.set(2,{code:2,name:'当前卡片',type:2,desc:'当前卡文'});
  await h.selectSceneCard(nextCard,{...nextCard,zone:'hand'});
  pending.reject(new Error('旧卡文请求失败'));await flushMicrotasks();
  assert.equal(h.S.duel.prompt.id,'human-p1');assert.equal(h.S.duelInspector.code,2);
  assert.deepEqual(copy(h.S.contextActions),['current-command']);assert.match(info.innerHTML,/当前卡文/);
  assert.equal(h.messages.includes('旧卡文请求失败'),false);assert.equal(h.S.cards.has(card.code),false);
  await h.chooseDuelAction('current-command');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['current-command']}]);
});

test("a superseded inspector language reload cannot report errors belonging to the previous request", async () => {
  const h=harness(),base=dynamicInspectorDuel(h),old=deferred(),fresh=deferred(),requests=[];
  await h.inspectSceneCard(base.code,false,h.S.duel.players[0].zones.monster[0]);
  h.S.cards.clear();h.override('api',path=>{requests.push(path);return requests.length===1?old.promise:fresh.promise;});
  h.context.refreshDuelInspector();
  h.S.preferences={client_settings:{CardLanguage:'en-US'}};h.context.refreshDuelInspector();
  assert.equal(requests.length,2);
  old.reject(new Error('旧语言卡文请求失败'));await flushMicrotasks();
  assert.equal(h.messages.includes('旧语言卡文请求失败'),false);assert.ok(h.S.duelInspector.loading);
  fresh.reject(new Error('当前卡文读取失败'));await flushMicrotasks();
  assert.equal(h.messages.filter(message=>message==='当前卡文读取失败').length,1);assert.equal(h.S.duelInspector.loading,null);
});

test("detached command readings cannot repaint a newer selected card or show errors from an old prompt or room", async () => {
  for(const transition of ['selection','prompt','room']) {
    const h=harness(),card=nativeCard(),pending=deferred(),info=h.node('#native-card-info');
    humanDuel(h,{actions:[{id:'old-command',kind:'summon',card,label:'通常召唤'}]});h.override('inspectSceneCard',h.inspectSceneCard);h.override('api',()=>pending.promise);
    await h.selectSceneCard(card,{...card,zone:'hand'});
    const nextCard={...card,code:2,sequence:1},next={...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'new-prompt',actions:[{id:'new-command',kind:'activate',card:nextCard,label:'发动'}]}};
    if(transition==='room')next.id='room-new';
    if(transition==='room')await h.openDuel(next.id,next);else h.applyState(next);
    if(transition==='selection') {
      h.S.cards.set(2,{code:2,name:'当前卡',type:2,desc:'当前卡文'});
      await h.selectSceneCard(nextCard,{...nextCard,zone:'hand'});
      pending.resolve({code:card.code,name:'旧卡片',type:17,desc:'旧卡文'});
    } else {info.innerHTML='当前界面';pending.reject(new Error('旧卡文请求失败'));}
    await flushMicrotasks();
    assert.equal(h.S.cards.has(card.code),false);
    assert.deepEqual(copy(h.S.contextActions),transition==='selection'?['new-command']:null);
    assert.doesNotMatch(info.innerHTML,/旧卡片|旧卡文/);assert.match(info.innerHTML,transition==='selection'?/当前卡文/:/当前界面/);
    assert.equal(h.messages.includes('旧卡文请求失败'),false);
  }
});

test("paused or failed AI placement keeps its resume or retry action without replacing the field selection", async () => {
  for(const kind of [18,24])for(const mode of ['paused','error']) {
    const h=harness(),calls=[];
    humanDuel(h,{kind,actions:[{id:'place',player:0,location:4,sequence:2,label:'放置'}]});h.S.duel.players[0].ai=true;
    h.S.duel.ai_routes={A:'server'};h.S.duel.ai_status={autoplay:true,paused:mode==='paused',error:mode==='error'?'模型暂不可用':null};
    h.S.aiPaused=mode==='paused';h.S.aiError=h.S.duel.ai_status.error;
    h.override('driveAI',()=>{});
    h.override('api',async(path,method,body)=>{calls.push({path,method,body:copy(body)});return {...copy(h.S.duel),ai_status:{...copy(h.S.duel.ai_status),paused:false,error:null}};});
    h.updateActionPanel();
    const html=h.actionPanel(),selector=mode==='paused'?'[data-ai-pause]':'[data-ai-retry]';
    assert.match(html,mode==='paused'?/data-ai-pause>继续 AI/:/data-ai-retry>重试 AI/);
    assert.doesNotMatch(html,/data-action-id|prompt-actions|区域列表/);assert.equal(h.node('#action-panel').dataset.mode,'zone');
    await h.node(selector).click();await flushMicrotasks();
    assert.deepEqual(calls,[{path:'/api/duels/room-A/ai-control',method:'POST',body:{paused:false}}]);
    assert.equal(h.S.aiPaused,false);assert.equal(h.S.aiError,null);assert.equal(h.S.duel.prompt.kind,kind);
  }
  const h=harness();humanDuel(h,{kind:18,actions:[{id:'place',player:0,location:4,sequence:2}]});assert.equal(h.actionPanel(),'');
});

test("AI manual placement still submits the exact selected native zone", async () => {
  const h=harness(),calls=[];
  humanDuel(h,{kind:18,actions:[{id:'place-2',player:0,location:4,sequence:2}]});h.S.duel.players[0].ai=true;h.S.aiPaused=true;
  h.S.duel.ai_routes={A:'server'};h.S.duel.ai_status={autoplay:true,paused:true};
  h.override('api',async(path,method,body)=>{calls.push({path,method,body:copy(body)});return {...copy(h.S.duel),revision:2,prompt:null};});
  h.selectSceneZone({player:0,location:4,sequence:2,zone:'monster'});await flushMicrotasks();
  assert.deepEqual(calls,[{path:'/api/duels/room-A/respond',method:'POST',body:{prompt_id:'human-p1',action_ids:['place-2'],revision:1}}]);
});

test("native idle card opens its actions and a chosen summon advances to an exact one-step place response", async () => {
  const h = harness(),
    calls = [],
    card = nativeCard(),
    ui = { anchorX: 800, anchorY: 620 };
  humanDuel(h, {
    actions: [
      { id: "summon-hand0", kind: "summon", label: "通常召唤青眼白龙", card },
      { id: "set-hand0", kind: "set", label: "盖放青眼白龙", card },
    ],
  });
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body: copy(body) });
    return {
      ...copy(h.S.duel),
      revision: h.S.duel.revision + 1,
      prompt:
        calls.length === 1
          ? {
              id: "place-p2",
              player: "A",
              controller: "A",
              kind: 18,
              min: 1,
              max: 1,
              title: "选择怪兽区域",
              actions: [
                { id: "place-0", player: 0, location: 4, sequence: 0 },
                { id: "place-2", player: 0, location: 4, sequence: 2 },
              ],
            }
          : {
              id: "idle-p3",
              player: "A",
              controller: "A",
              kind: 11,
              min: 1,
              max: 1,
              actions: [],
            },
    };
  });
  await h.selectSceneCard(card, { ...card, zone: "hand" }, ui);
  assert.equal(calls.length, 0);
  assert.deepEqual(copy(h.S.contextActions), ["summon-hand0", "set-hand0"]);
  assert.deepEqual(copy(h.S.contextAnchor), ui);
  assert.match(h.actionPanel(), /通常召唤/);
  await h.chooseDuelAction("summon-hand0");
  assert.equal(h.S.duel.prompt.kind, 18);
  assert.equal(h.S.contextRef, null);
  assert.equal(h.S.contextAnchor, null);
  h.selectSceneZone({ player: 0, location: 4, sequence: 2, zone: "monster" });
  await flushMicrotasks();
  assert.deepEqual(
    calls.map((call) => call.body),
    [
      { prompt_id: "human-p1", action_ids: ["summon-hand0"] },
      { prompt_id: "place-p2", action_ids: ["place-2"] },
    ],
  );
  assert.ok(
    calls.every(
      (call) =>
        call.path === "/api/duels/room-A/respond" && call.method === "POST",
    ),
  );
  assert.equal(h.S.actionSubmitting, false);
  assert.deepEqual(copy(h.S.choices), []);
});

test("same-code native cards resolve by player, location and sequence instead of code alone", async () => {
  const h = harness();
  const refs = [
    nativeCard(0, 2, 0),
    nativeCard(0, 2, 1),
    nativeCard(1, 2, 1),
    nativeCard(0, 4, 1),
  ];
  humanDuel(h, {
    actions: refs.map((card, i) => ({
      id: `slot-${i}`,
      kind: "activate",
      label: `位置 ${i}`,
      card,
    })),
  });
  await h.selectSceneCard(
    refs[1],
    { player: 0, zone: "hand", location: 2, sequence: 1 },
    { x: 500, y: 600 },
  );
  assert.deepEqual(copy(h.S.contextActions), ["slot-1"]);
  assert.equal(h.S.contextRef.sequence, 1);
  assert.match(h.actionPanel(), /data-action-id="slot-1"/);
  assert.doesNotMatch(h.actionPanel(), /data-action-id="slot-[023]"/);
});

test("native chain first confirms one card before exposing and submitting its exact effect", async () => {
  const h = harness(),
    calls = [],
    card = nativeCard(0, 4, 0);
  humanDuel(h, {
    kind: 16,
    cancelable: true,
    actions: [
      { id: "chain-a", kind: "activate", label: "选择第一个效果", card },
      { id: "chain-b", kind: "activate", label: "选择第二个效果", card },
    ],
  });
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body: copy(body) });
    return { ...copy(h.S.duel), revision: 2, prompt: null };
  });
  await h.selectSceneCard(card, {
    player: 0,
    zone: "monster",
    location: 4,
    sequence: 0,
  });
  assert.equal(h.S.contextActions, null);
  assert.deepEqual(copy(h.S.choices),["chain-a"]);
  assert.equal(calls.length, 0);
  assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  assert.doesNotMatch(h.actionPanel(),/data-action-id="chain-b"/);
  await h.confirmDuelActions();
  assert.equal(calls.length,0);
  assert.match(h.actionPanel(), /选择第一个效果/);
  assert.match(h.actionPanel(), /选择第二个效果/);
  assert.doesNotMatch(h.actionPanel(), /data-submit-actions|data-view-field|card-image/);
  await h.chooseDuelAction("chain-b");
  assert.deepEqual(calls[0].body, {
    prompt_id: "human-p1",
    action_ids: ["chain-b"],
  });
});

test("a one-card choice among several native candidates selects and inspects before explicit confirmation",async()=>{
  const h=harness(),calls=[],inspected=[];
  humanDuel(h,{kind:15,min:1,max:1,actions:[0,1].map(i=>({id:`search-${i}`,label:`候选 ${i}`,card:nativeCard(0,1,i)}))});
  h.override('inspectSceneCard',async code=>inspected.push(code));
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('search-1',{clickedAt:1000});await flushMicrotasks();
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['search-1']);assert.equal(inspected.length,1);
  assert.match(h.actionPanel(),/恰好选择 1 张 · 已选 1 张/);assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['search-1']}]);
});

test("the native 200ms double click confirms a selected card, while a slower second click unselects",async()=>{
  const h=harness(),calls=[];
  const prompt={kind:15,min:1,max:1,actions:[0,1].map(i=>({id:`pick-${i}`,label:`候选 ${i}`,card:nativeCard(0,1,i)}))};
  humanDuel(h,prompt);h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('pick-0',{clickedAt:1000});h.chooseDuelAction('pick-0',{clickedAt:1200});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('pick-1',{clickedAt:1300});await h.chooseDuelAction('pick-1',{clickedAt:1499});
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['pick-1']}]);
});

test("a popup's manual FieldView retains its confirmation when the candidates include a pile",async()=>{
  const h=harness(),calls=[],card=nativeCard(0,4,0);
  humanDuel(h,{kind:20,min:1,max:1,actions:[{id:'tribute-0',label:'解放第一张',card},{id:'tribute-1',label:'解放第二张',card:nativeCard(0,16,1)}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.S.popupFieldHidden=true;await h.selectSceneCard(card,{player:0,zone:'monster',location:4,sequence:0},{source:'pointer'});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['tribute-0']);
  assert.match(h.actionPanel(),/data-return-selection/);assert.doesNotMatch(h.actionPanel(),/data-submit-actions/);
  h.bindDuelActions();await h.node('[data-return-selection]').click();assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['tribute-0']}]);
});

test("native chain pass and ordinary YesNo remain immediate instead of becoming card selections",async()=>{
  const h=harness(),calls=[];
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  humanDuel(h,{kind:16,actions:[{id:'activate',kind:'activate',label:'连锁',card:nativeCard()},{id:'pass',kind:'pass',label:'不发动连锁'}]});
  h.chooseDuelAction('activate',{clickedAt:1000});assert.equal(calls.length,0);assert.match(h.actionPanel(),/data-skip-duel-action="pass"/);
  h.bindDuelActions();h.node('[data-skip-duel-action]').dataset.skipDuelAction='pass';await h.node('[data-skip-duel-action]').click();
  assert.deepEqual(calls[0],{prompt_id:'human-p1',action_ids:['pass']});
  for(const kind of [13]){
    humanDuel(h,{kind,actions:[{id:'yes',kind:'yes',label:'是',card:nativeCard()},{id:'no',kind:'no',label:'否',card:nativeCard()}]});
    await h.chooseDuelAction('yes');assert.deepEqual(calls.at(-1),{prompt_id:'human-p1',action_ids:['yes']});
  }
});

test("native EffectYn offers one card before confirmation and keeps its exact no response in the footer",async()=>{
  const h=harness(),calls=[],card=nativeCard(0,4,0);
  const prompt={kind:12,actions:[{id:'yes',kind:'yes',label:'是',card},{id:'no',kind:'no',label:'否',card}]};
  humanDuel(h,prompt);h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/data-action-id="yes"/);assert.doesNotMatch(h.actionPanel(),/data-action-id="no"/);assert.match(h.actionPanel(),/data-skip-duel-action="no"/);
  assert.doesNotMatch(h.actionPanel(),/data-reset-actions/);
  let html=h.actionPanel();assert.ok(html.indexOf('data-skip-duel-action')<html.indexOf('data-submit-actions'));
  h.S.preferences.client_settings={Confirm:true};html=h.actionPanel();assert.ok(html.indexOf('data-submit-actions')<html.indexOf('data-skip-duel-action'));
  h.S.preferences.client_settings={Confirm:false};
  await h.selectSceneCard(card,{player:0,zone:'monster',location:4,sequence:0});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['yes']);assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['yes']}]);
  humanDuel(h,prompt);h.chooseDuelAction('yes',{clickedAt:1000});await h.chooseDuelAction('yes',{clickedAt:1199});assert.equal(calls.length,2);
  humanDuel(h,prompt);h.bindDuelActions();h.node('[data-skip-duel-action]').dataset.skipDuelAction='no';await h.node('[data-skip-duel-action]').click();assert.deepEqual(calls.at(-1),{prompt_id:'human-p1',action_ids:['no']});
});

test("an incoming all-field prompt selects on the field, while overlays retain their complete picker",async()=>{
  const h=harness();humanDuel(h);
  const actions=[0,1,2].map(i=>({id:`pick-${i}`,label:`场上 ${i}`,card:nativeCard(0,i===2?8:4,i)}));
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'field',kind:15,min:1,max:2,actions}});
  assert.equal(h.S.fieldView,true);assert.match(h.actionPanel(),/data-view-candidates/);
  assert.doesNotMatch(h.actionPanel(),/data-submit-actions|data-action-id|card-image/);
  h.updateActionPanel();assert.equal(h.node("#action-panel").dataset.mode,"field-select");
  assert.match(h.node("#native-prompt-hint").textContent,/主要阶段操作\n选择 1–2 张 · 已选 0 张/);
  h.applyState({...copy(h.S.duel),revision:3,prompt:{...copy(h.S.duel.prompt),id:'overlay',actions:[actions[0],{...actions[1],card:{...actions[1].card,location:4|0x80}}]}});
  assert.equal(h.S.fieldView,false);assert.match(h.actionPanel(),/class="prompt-actions"/);
});

test("opened field card pickers allow partial confirmation and wait for confirmation at the maximum",async()=>{
  const h=harness(),calls=[];humanDuel(h);
  const actions=[0,1,2].map(i=>({id:`pick-${i}`,label:`场上 ${i}`,card:nativeCard(0,4,i)}));
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'field',kind:15,min:1,max:2,actions}});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:3,prompt:null};});
  h.bindDuelActions();await h.node('[data-view-candidates]').click();assert.equal(h.S.fieldView,false);
  await h.selectSceneCard(actions[0].card,{player:0,zone:'monster',location:4,sequence:0});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['pick-0']);assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,false);assert.equal(h.node('#action-panel').dataset.mode,'selection');
  for(const action of actions)assert.match(h.actionPanel(),new RegExp(`data-action-id="${action.id}"`));
  await h.selectSceneCard(actions[2].card,{player:0,zone:'monster',location:4,sequence:2});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['pick-0','pick-2']);
  await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'field',action_ids:['pick-0','pick-2']}]);
});

test('opened field material lists retain selections when folded and returned',async()=>{
  const h=harness();humanDuel(h);
  h.override('updateActionPanel',h.updateActionPanel);
  const actions=[0,1].map(sequence=>({id:`material-${sequence}`,label:'素材',card:nativeCard(0,4,sequence)}));
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'fusion-field',kind:15,min:2,max:2,actions}});
  h.chooseDuelAction('material-0');assert.deepEqual(copy(h.S.choices),['material-0']);
  h.updateActionPanel();h.bindDuelActions();
  assert.equal(h.S.fieldView,true);await h.node('[data-view-candidates]').click();
  assert.equal(h.S.fieldView,false);assert.equal(h.node('#action-panel').dataset.mode,'selection');
  assert.deepEqual(copy(h.S.choices),['material-0']);assert.match(h.actionPanel(),/data-action-id="material-0" class="selected"/);
  await h.node('[data-view-field]').click();assert.equal(h.S.popupFieldHidden,true);
  assert.match(h.node('#native-prompt-hint').textContent,/恰好选择 2 张 · 已选 1 张/);
  await h.node('[data-return-selection]').click();assert.equal(h.S.popupFieldHidden,false);
  assert.equal(h.node('#action-panel').hidden,false);assert.equal(h.node('#action-panel').dataset.mode,'selection');
  assert.deepEqual(copy(h.S.choices),['material-0']);
});

test('fresh iterative prompts highlight prior materials and an undo-only prompt remains actionable',async()=>{
  for(const location of [2,4]) {
    const h=harness(),calls=[],highlights=[],card=nativeCard(0,location,0);humanDuel(h);
    h.override('duelScene',{setSelection:(refs,options)=>highlights.push({refs:copy(refs),options:copy(options)})});
    h.override('layoutCurrentDuelPopup',()=>{});
    const prompt={...copy(h.S.duel.prompt),id:'undo-only',kind:26,min:1,max:1,finishable:false,actions:[{id:'undo-0',label:'取消选中素材',selected:true,card}]};
    h.applyState({...copy(h.S.duel),revision:2,prompt});h.updateActionPanel();
    assert.match(location===4?h.node('#native-prompt-hint').textContent:h.actionPanel(),/已选 1 张/);
    assert.deepEqual(highlights.at(-1).refs,[card]);assert.deepEqual(highlights.at(-1).options.selectableActionIds,['undo-0']);
    if(location===4){h.bindDuelActions();await h.node('[data-view-candidates]').click();}
    assert.match(h.actionPanel(),/data-action-id="undo-0" class="selected"/);
    h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:3,prompt:{...prompt,id:'select-again',actions:[{id:'pick-0',card,selected:false}]}};});
    if(location===4)await h.selectSceneCard(card,{player:0,zone:'monster',location,sequence:0});
    else {assert.match(h.actionPanel(),/data-action-id="undo-0" class="selected"/);await h.chooseDuelAction('undo-0');}
    assert.deepEqual(calls,[{prompt_id:'undo-only',action_ids:['undo-0']}]);
    assert.deepEqual(copy(h.S.choices),[]);assert.equal(h.S.duel.prompt.id,'select-again');
  }
});

test('double tributes allow one-card field confirmation and deselection removes that permission',async()=>{
  const h=harness(),calls=[];humanDuel(h);
  const actions=[1,2].map((value,sequence)=>({id:`tribute-${sequence}`,label:'解放怪兽',release_value:value,card:nativeCard(0,4,sequence)}));
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'tribute-field',kind:20,min:1,max:2,tribute_min:2,actions}});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:3,prompt:null};});
  h.chooseDuelAction('tribute-1');assert.equal(calls.length,0);
  assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);h.updateActionPanel();
  assert.match(h.node('#native-prompt-hint').textContent,/已选 1 张\n解放值 2 \/ 2/);
  h.chooseDuelAction('tribute-1');assert.doesNotMatch(h.actionPanel(),/data-submit-actions/);assert.match(h.actionPanel(),/data-view-candidates/);
  h.chooseDuelAction('tribute-1');await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'tribute-field',action_ids:['tribute-1']}]);
});

test('a finish-only iterative prompt confirms without requiring another candidate',async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:26,min:1,max:1,finishable:true,actions:[{id:'finish',kind:'cancel',label:'完成选择'}]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return {...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/data-submit-actions\s+title="完成素材选择">完成选择</);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['finish']}]);
});

test("opened single field target, tribute and iterative pickers retain choices until confirmed",async()=>{
  for(const kind of [15,20,26]) {
    const h=harness(),calls=[],selections=[];humanDuel(h);
    const actions=[0,1].map(sequence=>({id:`target-${sequence}`,label:`对象 ${sequence}`,release_value:1,card:nativeCard(1,4,sequence)}));
    h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'field',kind,min:1,max:1,actions}});
    h.override('inspectSceneCard',async()=>{});h.override('duelScene',{setSelection:refs=>selections.push(copy(refs))});
    h.override('layoutCurrentDuelPopup',()=>{});
    h.override('updateActionPanel',h.updateActionPanel);
    h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:3,prompt:null};});
    h.bindDuelActions();await h.node('[data-view-candidates]').click();assert.equal(h.S.fieldView,false);
    await h.selectSceneCard(actions[1].card,{player:1,zone:'monster',location:4,sequence:1});
    assert.ok(selections.some(refs=>refs.some(ref=>ref.sequence===1)),'native selected instance is highlighted before the response');
    assert.deepEqual(calls,[]);assert.deepEqual(copy(h.S.choices),['target-1']);
    await h.confirmDuelActions();
    assert.deepEqual(calls,[{prompt_id:'field',action_ids:['target-1']}]);
  }
});

test("overlay response instances cannot be selected by clicking their same-name host",async()=>{
  const h=harness(),calls=[],host=nativeCard(0,4,0),material={...host,location:0x84,value:1};
  humanDuel(h,{kind:16,min:1,max:1,actions:[{id:'material-effect',kind:'activate',card:material},{id:'pass',kind:'pass'}]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  await h.selectSceneCard(host,{player:0,zone:'monster',location:4,sequence:0});
  assert.deepEqual(copy(h.S.choices),[]);assert.equal(calls.length,0);assert.equal(h.S.contextActions,null);
  await h.selectSceneCard({...material,value:0},{player:0,zone:'monster',location:4,sequence:0});
  assert.deepEqual(copy(h.S.choices),[],'another material index is not the engine candidate');
  h.chooseDuelAction('material-effect');await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['material-effect']}]);
});

test('extra-deck browsing keeps the same list open while successive clicks update the card reader',async()=>{
  const h=harness(),ui=duelOverlayDOM(h),calls=[];humanDuel(h);
  h.override('inspectSceneCard',h.inspectSceneCard);
  const cards=[
    {code:45010690,name:'青眼究极龙',desc:'融合怪兽的效果',type:0x41,atk:4500,def:3800},
    {code:59822133,name:'青眼精灵龙',desc:'同调怪兽的效果',type:0x2001,atk:2500,def:3000},
  ];
  h.S.duel.players[0].zones={extra:cards.map((card,sequence)=>({...card,player:0,location:64,sequence,position:8}))};
  cards.forEach(card=>h.S.cards.set(card.code,card));
  const buttons=cards.map(card=>{const button=h.node(`extra-card:${card.code}`);button.dataset.card=String(card.code);return button;});
  h.queryLists.set('.native-zone-dialog [data-card]',buttons);
  h.override('api',async(...args)=>{calls.push(args);throw new Error('Browsing must not submit a duel response');});
  h.selectSceneZone({player:0,zone:'extra',location:64,actions:[]});
  const opened=ui.root.firstChild,markup=ui.root.innerHTML;h.node('.modal-content').scrollTop=76;
  for(const [index,button] of buttons.entries()){
    let stopped=false;button.onclick({stopPropagation(){stopped=true;}});await settleDuelUI();
    assert.equal(stopped,true,'card reading does not bubble to the global dialog-opening handler');
    assert.equal(ui.root.firstChild,opened,'the extra-deck list stays mounted');
    assert.equal(ui.root.innerHTML,markup);assert.equal(ui.root.duelZoneInspection.name,'extra');
    assert.equal(h.node('.modal-content').scrollTop,76,'browsing keeps the list scroll position');
    assert.match(h.node('#native-card-info').innerHTML,new RegExp(cards[index].name));
    assert.match(h.node('#native-card-info').innerHTML,new RegExp(cards[index].desc));
    assert.deepEqual(copy(h.S.choices),[]);assert.equal(h.S.contextActions,null);
  }
  assert.deepEqual(calls,[]);
  h.context.requestModalClose();assert.equal(ui.root.firstChild,null);assert.equal(h.node('#app').inert,false);
});

test('a pending extra-deck card lookup keeps the list open and cannot replace a later card reading',async()=>{
  const h=harness(),ui=duelOverlayDOM(h),lookup=deferred();humanDuel(h);
  h.override('inspectSceneCard',h.inspectSceneCard);
  const first={code:45010690,name:'青眼究极龙',desc:'先点击的卡文',type:0x41},
    second={code:59822133,name:'青眼精灵龙',desc:'后点击的卡文',type:0x2001};
  h.S.duel.players[0].zones={extra:[first,second]};h.S.cards.set(second.code,second);
  const buttons=[first,second].map(card=>{const button=h.node(`extra-card:${card.code}`);button.dataset.card=String(card.code);return button;});
  h.queryLists.set('.native-zone-dialog [data-card]',buttons);
  h.override('api',path=>{assert.equal(path,`/api/cards/${first.code}`);return lookup.promise;});
  h.selectSceneZone({player:0,zone:'extra',location:64,actions:[]});const opened=ui.root.firstChild;
  buttons[0].onclick({stopPropagation(){}});await settleDuelUI();assert.equal(ui.root.firstChild,opened);
  buttons[1].onclick({stopPropagation(){}});await settleDuelUI();assert.match(h.node('#native-card-info').innerHTML,/后点击的卡文/);
  lookup.resolve(first);await settleDuelUI();assert.match(h.node('#native-card-info').innerHTML,/后点击的卡文/);
  assert.equal(ui.root.firstChild,opened);
});

test("the native grave inspection prohibition closes its list and preserves other public reading and legal prompts",async()=>{
  const h=harness(),card=nativeCard(0,16,0),read=[];humanDuel(h);
  h.S.duel.board={cannot_check_grave:false};h.S.duel.players[0].zones={grave:[card],extra:[{...card,location:64}],hand:[],monster:[],spell:[]};
  h.selectSceneZone({player:0,location:16,zone:'grave',actions:[]});
  const root=h.node('#modal-root');assert.match(root.innerHTML,/墓地/);assert.equal(root.duelZoneInspection.name,'grave');
  h.applyState({...copy(h.S.duel),revision:2,board:{cannot_check_grave:true}});
  assert.equal(root.innerHTML,'');assert.equal(root.duelZoneInspection,null);
  h.selectSceneZone({player:0,location:16,zone:'grave',actions:[]});
  assert.equal(root.innerHTML,'');assert.equal(h.messages.at(-1),'现在不能查看此处的卡片。');
  h.override('inspectSceneCard',async code=>read.push(code));
  await h.selectSceneCard(card,{player:0,location:16,zone:'grave',sequence:0});
  assert.deepEqual(read,[card.code]);assert.equal(h.S.duel.players[0].zones.grave.length,1,'the effect forbids the list, not visible top cards or recorded identity');
  h.selectSceneZone({player:0,location:64,zone:'extra',actions:[]});assert.match(root.innerHTML,/额外卡组/);
  h.applyState({...copy(h.S.duel),revision:3});assert.match(root.innerHTML,/额外卡组/);
  h.modal('对局设置','设置内容');h.applyState({...copy(h.S.duel),revision:4});assert.match(root.innerHTML,/对局设置/);
  h.S.duel.prompt.actions=[{id:'legal-grave-effect',kind:'activate',card}];
  h.selectSceneZone({player:0,location:16,zone:'grave',actions:h.S.duel.prompt.actions});
  assert.deepEqual(copy(h.S.contextActions),['legal-grave-effect'],'engine card pickers remain legal under the list prohibition');
  h.closeModal();h.applyState({...copy(h.S.duel),revision:5,board:{cannot_check_grave:false}});
  h.selectSceneZone({player:0,location:16,zone:'grave',actions:[]});assert.match(root.innerHTML,/墓地/);
});

test("iterative material pickers mark prior materials and keep them separate from the next confirmed candidate",async()=>{
  const h=harness(),calls=[],selections=[],card=nativeCard(0,2,0);
  humanDuel(h,{kind:26,min:1,max:1,actions:[{id:'next',label:'选择素材',selected:false,card},{id:'prior',label:'取消选中素材',selected:true,card:{...card,sequence:1}}]});
  h.override('inspectSceneCard',async()=>{});h.override('duelScene',{setSelection:(refs,options)=>selections.push(copy(options))});
  h.override('layoutCurrentDuelPopup',()=>{});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/data-action-id="next"/);assert.match(h.actionPanel(),/data-action-id="prior" class="selected" title="撤回素材/);
  h.toggleActionChoice('prior');assert.deepEqual(copy(h.S.choices),[]);assert.equal(calls.length,0);
  h.chooseDuelAction('next');assert.deepEqual(copy(h.S.choices),['next']);assert.equal(calls.length,0);
  h.updateActionPanel();
  assert.deepEqual(selections.at(-1).selectableActionIds,['next','prior']);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();
  assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['next']}]);
});

test("finishable native material selection exposes confirmation and sends the engine finish action with no local picks",async()=>{
  for(const field of [false,true]) {
    const h=harness(),calls=[];
    humanDuel(h,{kind:26,min:1,max:1,cancelable:true,can_cancel:true,finishable:true,actions:[
      {id:'next',label:'选择素材',selected:false,card:nativeCard(0,field?4:2,0)},
      {id:'finish',kind:'cancel',label:'完成 / 取消'}]});
    h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
    h.S.fieldView=field;h.updateActionPanel();
    assert.match(h.actionPanel(),/data-submit-actions\s+title="完成素材选择">完成选择</);
    assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
    if(field)assert.doesNotMatch(h.actionPanel(),/data-skip-duel-action="finish"/);
    else assert.match(h.actionPanel(),/data-skip-duel-action="finish"/);
    h.bindDuelActions();await h.node('[data-submit-actions]').click();
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['finish']}]);
  }
});

test("native material confirmation cannot finish too early and still submits a picked candidate when finishing is allowed",async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind:26,min:1,max:1,cancelable:false,finishable:false,actions:[{id:'next',selected:false,card:nativeCard(0,2,0)}]});
  h.override('api',async(_path,_method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:3,prompt:null};});
  assert.match(h.actionPanel(),/data-submit-actions disabled/);await h.confirmDuelActions();assert.equal(calls.length,0);
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'finishable',cancelable:true,finishable:true,
    actions:[...copy(h.S.duel.prompt.actions),{id:'finish',kind:'cancel'}]}});
  h.chooseDuelAction('next');await h.confirmDuelActions();
  assert.deepEqual(calls,[{prompt_id:'finishable',action_ids:['next']}]);
});

test("native card selection and confirmation cannot submit while processing or reuse a previous duel epoch",async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind:15,min:1,max:1,actions:[0,1].map(i=>({id:`pick-${i}`,label:`候选 ${i}`,card:nativeCard(0,1,i)}))});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.S.actionSubmitting=true;h.chooseDuelAction('pick-0',{clickedAt:1000});await h.confirmDuelActions();assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),[]);
  h.S.actionSubmitting=false;h.chooseDuelAction('pick-0',{clickedAt:1050});h.stopDuelPoll();h.S.choices=[];
  h.chooseDuelAction('pick-0',{clickedAt:1100});assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['pick-0']);
});

test("same-prompt native selection redraw preserves list scroll and keyboard focus, while a new prompt resets them",()=>{
  const h=harness();humanDuel(h,{kind:15,min:1,max:1,actions:[0,1].map(i=>({id:`pick-${i}`,label:`候选 ${i}`,card:nativeCard(0,1,i)}))});
  h.override('layoutCurrentDuelPopup',()=>{});
  const panel=h.node('#action-panel'),oldButton=h.node('old-card-button'),newButton=h.node('new-card-button'),list=h.node('.prompt-actions');
  oldButton.dataset.actionId=newButton.dataset.actionId='pick-1';panel.contains=target=>target===oldButton || target===newButton;
  panel.dataset.promptId='human-p1';list.scrollLeft=440;list.scrollTop=18;oldButton.focus();
  h.queryLists.set('#action-panel [data-action-id]',[newButton]);
  let html='';Object.defineProperty(panel,'innerHTML',{configurable:true,get:()=>html,set(value){html=value;list.scrollLeft=0;list.scrollTop=0;h.context.document.activeElement=h.context.document.body;}});
  h.updateActionPanel();assert.equal(list.scrollLeft,440);assert.equal(list.scrollTop,18);assert.equal(h.context.document.activeElement,newButton);
  assert.deepEqual(copy(newButton.focusOptions),{preventScroll:true});
  h.S.duel.prompt.id='next-prompt';h.updateActionPanel();assert.equal(list.scrollLeft,0);assert.equal(list.scrollTop,0);assert.equal(h.context.document.activeElement,h.context.document.body);
});

test("native sum confirmation includes mandatory alternative values and blocks invalid selections before HTTP",async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{kind:23,min:1,max:2,target:8,exact:true,mandatory:[{name:'必选素材',values:[2,4]}],actions:[{id:'four',label:'值 4',values:[4,0],card:nativeCard(0,4,0)},{id:'one',label:'值 1',values:[1,0],card:nativeCard(0,4,1)}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('one');assert.deepEqual(copy(h.S.choices),[]);assert.match(h.actionPanel(),/素材总值 2–4 \/ 8<\/h3>/);assert.match(h.actionPanel(),/data-action-id="one"[^>]*disabled/);assert.match(h.actionPanel(),/data-submit-actions disabled/);
  await h.confirmDuelActions();assert.equal(calls.length,0);await assert.rejects(h.submitActions(['one']),/恰好达到 8/);assert.equal(calls.length,0);
  h.chooseDuelAction('one');h.chooseDuelAction('four');assert.match(h.actionPanel(),/素材总值 6–8 \/ 8<\/h3>/);assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
  h.bindDuelActions();await h.node('[data-submit-actions]').click();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['four']}]);
});

test("native sum alternatives cannot confirm an unreachable number inside their min/max range",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:23,min:1,max:1,target:6,exact:true,mandatory:[{name:'必选素材',values:[2,4]}],actions:[{id:'three',label:'值 3',values:[3,0],card:nativeCard()}]});
  h.override('api',async()=>calls.push('unexpected'));h.chooseDuelAction('three',{clickedAt:1000});
  assert.deepEqual(copy(h.S.choices),[]);assert.match(h.actionPanel(),/素材总值 2–4 \/ 6<\/h3>/);assert.match(h.actionPanel(),/data-action-id="three"[^>]*disabled/);assert.match(h.actionPanel(),/data-submit-actions disabled/);
  await h.chooseDuelAction('three',{clickedAt:1100});assert.equal(calls.length,0);
});

test("native mandatory-only threshold sum can confirm zero additional materials",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:23,min:0,max:1,target:5,exact:false,mandatory:[{name:'必选素材',values:[6,0]}],actions:[{id:'ten',label:'值 10',values:[10,0],card:nativeCard()}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/素材总值 6 \/ 5<\/h3>/);assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:[]}]);
});

test("exact sum dims impossible candidates and refreshes field choices after select, deselect and reset",async()=>{
  const h=harness(),calls=[],selections=[],inspected=[];
  humanDuel(h,{kind:23,min:2,max:2,target:6,exact:true,mandatory:[{...nativeCard(0,4,4),values:[1,0]}],actions:[1,2,3,4,8].map((value,index)=>({id:`value-${value}`,label:`素材 ${value}`,values:[value,0],card:nativeCard(0,4,index)}))});
  h.override('duelScene',{setSelection:(refs,options)=>selections.push({refs:copy(refs),options:copy(options)})});h.override('layoutCurrentDuelPopup',()=>{});
  h.override('inspectSceneCard',async code=>inspected.push(code));
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/data-action-id="value-8"[^>]*disabled/);assert.doesNotMatch(h.actionPanel(),/data-action-id="value-2"[^>]*disabled/);
  h.updateActionPanel();assert.equal(h.S.fieldView,false);assert.deepEqual(selections.at(-1).refs,[copy(h.S.duel.prompt.mandatory[0])],'the direct picker retains mandatory field highlights');
  h.chooseDuelAction('value-1');assert.deepEqual(copy(h.S.choices),['value-1']);assert.match(h.actionPanel(),/data-action-id="value-2"[^>]*disabled/);assert.match(h.actionPanel(),/data-action-id="value-3"[^>]*disabled/);assert.doesNotMatch(h.actionPanel(),/data-action-id="value-4"[^>]*disabled/);
  const reads=inspected.length;h.chooseDuelAction('value-2');assert.deepEqual(copy(h.S.choices),['value-1']);await flushMicrotasks();assert.equal(inspected.length,reads+1);assert.equal(calls.length,0);assert.match(h.actionPanel(),/data-action-id="value-2"[^>]*data-unselectable="true" aria-disabled="true"/);
  h.updateActionPanel();assert.deepEqual(selections.at(-1).options.selectableActionIds,['value-1','value-4']);
  h.chooseDuelAction('value-1');assert.deepEqual(copy(h.S.choices),[]);assert.doesNotMatch(h.actionPanel(),/data-action-id="value-2"[^>]*disabled/);
  h.chooseDuelAction('value-2');h.chooseDuelAction('value-2');assert.deepEqual(copy(h.S.choices),[]);
  h.S.fieldView=true;h.chooseDuelAction('value-1');h.updateActionPanel();assert.equal(selections.at(-1).refs.length,2);await h.chooseDuelAction('value-4');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['value-1','value-4']}]);
});

test("native tribute confirmation uses release value instead of treating every monster as one",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:20,min:1,max:2,tribute_min:2,actions:[{id:'single',label:'解放值 1',release_value:1,card:nativeCard(0,4,0)},{id:'double',label:'解放值 2',release_value:2,card:nativeCard(0,4,1)}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.chooseDuelAction('single');assert.deepEqual(copy(h.S.choices),["single"]);assert.match(h.actionPanel(),/data-submit-actions disabled/);await h.confirmDuelActions();assert.equal(calls.length,0);
  h.chooseDuelAction('single');h.chooseDuelAction('double');assert.deepEqual(copy(h.S.choices),["double"]);assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['double']}]);
});

test("native counter selection cannot exceed a card capacity and preserves repeated legal response IDs",async()=>{
  const h=harness(),calls=[],card=nativeCard(0,4,0);humanDuel(h,{kind:22,min:3,max:3,allow_duplicates:true,actions:[{id:'a',label:'容量 1',capacity:1,card},{id:'b',label:'容量 2',capacity:2,card:nativeCard(0,4,1)}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  await h.selectSceneCard(card,{player:0,zone:'monster',location:4,sequence:0});h.chooseDuelAction('a');assert.deepEqual(copy(h.S.choices),['a']);assert.match(h.messages.at(-1),/指示物已选完/);
  assert.match(h.actionPanel(),/data-action-id="a"[^>]*disabled/);assert.match(h.actionPanel(),/✓ ×1/);assert.match(h.actionPanel(),/data-submit-actions disabled/);
  await assert.rejects(h.submitActions(['a','a','a']),/最多可取除 1/);assert.equal(calls.length,0);
  assert.match(h.actionPanel(),/data-reset-actions\s*>重选</);h.bindDuelActions();await h.node('[data-reset-actions]').click();
  assert.deepEqual(copy(h.S.choices),[]);assert.equal(calls.length,0,'resetting counter distribution is local');assert.match(h.actionPanel(),/取除指示物 0 \/ 3<\/h3>/);
  h.chooseDuelAction('a');
  h.chooseDuelAction('b');h.chooseDuelAction('b');assert.deepEqual(copy(h.S.choices),['a','b','b']);assert.doesNotMatch(h.actionPanel(),/data-submit-actions disabled/);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['a','b','b']}]);
});

test("ordered multiselect preserves click order, toggles without submission and submits only at confirmation", async () => {
  const h = harness(),
    calls = [];
  humanDuel(h, {
    kind: 21,
    ordered: true,
    min: 2,
    max: 3,
    actions: [0, 1, 2].map((i) => ({
      id: `sort-${i}`,
      label: `卡片 ${i}`,
      card: nativeCard(0, 16, i),
    })),
  });
  h.override("api", async (path, method, body) => {
    calls.push(copy(body));
    return { ...copy(h.S.duel), revision: 2, prompt: null };
  });
  h.chooseDuelAction("sort-2");
  h.chooseDuelAction("sort-0");
  h.chooseDuelAction("sort-2");
  h.chooseDuelAction("sort-1");
  assert.deepEqual(copy(h.S.choices), ["sort-0", "sort-1"]);
  assert.equal(calls.length, 0);
  assert.match(h.actionPanel(), /✓ 1/);assert.match(h.actionPanel(), /✓ 2/);
  assert.match(h.actionPanel(), /data-submit-actions[^>]*>确认</);
  h.bindDuelActions();
  await h.node("[data-submit-actions]").click();
  assert.deepEqual(calls, [
    { prompt_id: "human-p1", action_ids: ["sort-0", "sort-1"] },
  ]);
  assert.deepEqual(copy(h.S.choices), []);
});

test("selection counts and disabled controls reflect minimum, maximum, duplicates and processing lock", () => {
  const h = harness();
  humanDuel(h, {
    kind: 22,
    min: 2,
    max: 3,
    allow_duplicates: true,
    cancelable: true,
    actions: [{ id: "counter", label: "取除计数器" }],
  });
  assert.match(h.actionPanel(), /data-submit-actions disabled/);
  h.chooseDuelAction("counter");
  assert.match(h.actionPanel(), /data-action-id="counter" class="selected"/);
  assert.match(h.actionPanel(), /data-submit-actions disabled/);
  h.chooseDuelAction("counter");
  assert.match(h.actionPanel(), /✓ ×2/);
  assert.doesNotMatch(h.actionPanel(), /data-submit-actions disabled/);
  h.chooseDuelAction("counter");
  h.chooseDuelAction("counter");
  assert.equal(h.S.choices.length, 3);
  assert.match(h.messages.at(-1), /上限/);
  h.S.actionSubmitting = true;
  const html = h.actionPanel();
  assert.match(html, /data-action-id="counter"[^>]*disabled/);
  assert.match(html, /data-reset-actions disabled/);
  assert.match(html, /data-submit-actions disabled/);
  assert.match(html, /data-reset-actions disabled/);
  assert.match(html, /正在处理/);
  h.toggleActionChoice("counter");
  assert.equal(h.S.choices.length, 3);
});

test("confirming a server AI manual choice locks the entire pause request and submits only the confirmed snapshot",async()=>{
  const h=harness(),pauseReply=deferred(),responseReply=deferred(),calls=[];
  humanDuel(h,{kind:20,min:1,max:2,actions:[0,1].map(index=>({id:`material-${index}`,release_value:1,card:nativeCard(0,4,index)}))});
  h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};
  h.S.duel.ai_status={autoplay:true,paused:false,route:'server'};h.S.fieldView=true;
  const liveChoices=h.S.choices=['material-0'];
  h.override('api',(path,method,body)=>{
    calls.push({path,body:copy(body)});
    return path.endsWith('/ai-control')?pauseReply.promise:responseReply.promise;
  });
  const work=h.confirmDuelActions();
  assert.equal(h.S.actionSubmitting,true);assert.equal(h.S.aiPaused,true);
  assert.match(h.actionPanel(),/data-submit-actions disabled/);
  h.chooseDuelAction('material-1');await h.confirmDuelActions();
  assert.deepEqual(copy(h.S.choices),['material-0']);assert.equal(calls.length,1,'another click or confirmation cannot start a second takeover');
  liveChoices.push('material-1');
  pauseReply.resolve({...copy(h.S.duel),ai_status:{...copy(h.S.duel.ai_status),paused:true}});
  await settleDuelUI();
  assert.equal(calls.length,2);assert.deepEqual(calls[1].body,{prompt_id:'human-p1',action_ids:['material-0'],revision:1});
  assert.equal(h.S.actionSubmitting,true,'the same lock continues through the authoritative response');
  responseReply.resolve({...copy(h.S.duel),revision:2,prompt:null});await work;
  assert.equal(h.S.actionSubmitting,false);assert.deepEqual(copy(h.S.choices),[]);
});

test("a failed or superseded server AI pause never sends the old selection and always releases its current-room submit lock",async()=>{
  for(const outcome of ['failure','next-prompt']) {
    const h=harness(),pauseReply=deferred(),calls=[];
    humanDuel(h,{kind:20,min:1,max:2,actions:[{id:'0',release_value:1,card:nativeCard(0,4,0)}]});
    h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};
    h.S.duel.ai_status={autoplay:true,paused:false,route:'server'};h.S.choices=['0'];
    h.override('api',(path,method,body)=>{calls.push({path,body:copy(body)});return pauseReply.promise;});
    const work=h.confirmDuelActions();assert.equal(h.S.actionSubmitting,true);
    if(outcome==='failure')pauseReply.reject(new Error('暂停服务暂不可用'));
    else pauseReply.resolve({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'next-prompt',actions:[{id:'0',release_value:1,card:nativeCard(0,4,1)}]},ai_status:{...copy(h.S.duel.ai_status),paused:true}});
    await work;
    assert.equal(calls.length,1);assert.ok(calls[0].path.endsWith('/ai-control'));
    assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duelPopupClosingPrompt,null);
    assert.match(h.messages.at(-1),outcome==='failure'?/暂停服务暂不可用/:/AI 已进入下一步/);
    if(outcome==='next-prompt'){assert.equal(h.S.duel.prompt.id,'next-prompt');assert.deepEqual(copy(h.S.choices),[]);}
  }
});

test("an old manual response cannot clear a pending new-room action or replace its prompt", async () => {
  const h = harness(),
    oldReply = deferred(),
    newReply = deferred();
  humanDuel(h, { actions: [{ id: "old", label: "旧动作" }] });
  h.override("api", (path) =>
    path.includes("room-new") ? newReply.promise : oldReply.promise,
  );
  const oldWork = h.chooseDuelAction("old");
  const newState = {
    ...opening("room-new"),
    prompt: {
      id: "new-p1",
      player: "A",
      controller: "A",
      kind: 11,
      min: 1,
      max: 1,
      actions: [{ id: "new", label: "新动作" }],
    },
  };
  await h.openDuel("room-new", newState);
  // This race fixture stubs rendering; the new room's scene is already mounted.
  h.S.duelSceneLoading = false;
  const newWork = h.chooseDuelAction("new");
  assert.equal(h.S.actionSubmitting, true);
  oldReply.resolve({ ...opening(), revision: 10, prompt: null });
  await oldWork;
  assert.equal(h.S.duel.id, "room-new");
  assert.equal(h.S.duel.prompt.id, "new-p1");
  assert.equal(h.S.actionSubmitting, true);
  newReply.reject(new Error("新房间响应失败"));
  await newWork;
  assert.equal(h.S.actionSubmitting, false);
});

test("native pile effects choose one card before multiple effects; cancellation never submits", async () => {
  const h=harness(),calls=[],card=nativeCard(0,16,0);
  humanDuel(h,{actions:[{id:'effect-0',kind:'activate',label:'第一效果',card},{id:'effect-1',kind:'activate',label:'第二效果',card},{id:'special',kind:'special',label:'特殊召唤',card}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  const open=()=>h.selectSceneZone({player:0,location:16,zone:'grave',actions:h.S.duel.prompt.actions});
  open();h.openDuelContextChoice('activate');assert.equal((h.actionPanel().match(/data-action-id=/g)||[]).length,1);
  h.chooseDuelAction('effect-0',{clickedAt:1000});await h.confirmDuelActions();assert.equal(calls.length,0);assert.match(h.actionPanel(),/效果选择/);assert.match(h.actionPanel(),/第一效果/);assert.match(h.actionPanel(),/第二效果/);assert.doesNotMatch(h.actionPanel(),/data-submit-actions|card-image/);assert.match(h.actionPanel(),/data-close-duel-context/);
  h.closeDuelContext();assert.equal(calls.length,0);assert.equal(h.S.chainEffectActions,null);assert.equal(h.S.contextCardKind,null);assert.deepEqual(copy(h.S.choices),[]);
  open();h.openDuelContextChoice('activate');h.chooseDuelAction('effect-0',{clickedAt:2000});await h.chooseDuelAction('effect-0',{clickedAt:2199});assert.equal(calls.length,0);assert.match(h.actionPanel(),/效果选择/);
  await h.chooseDuelAction('effect-1');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['effect-1']}]);
});

test("native same-card idle effects share one activate menu and respect busy state", async () => {
  const h=harness(),calls=[],card=nativeCard(0,2,0);
  humanDuel(h,{actions:[{id:'effect-0',kind:'activate',label:'第一效果',card},{id:'effect-1',kind:'activate',label:'第二效果',card},{id:'set',kind:'set_spell',label:'盖放',card}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  await h.selectSceneCard(card,{player:0,location:2,sequence:0,zone:'hand'});const html=h.actionPanel();assert.match(html,/data-open-context-choice="activate"/);assert.match(html,/data-action-id="set"/);assert.doesNotMatch(html,/data-action-id="effect-[01]"/);
  h.S.actionSubmitting=true;h.openDuelContextChoice('activate');assert.equal(h.S.chainEffectActions,null);h.S.actionSubmitting=false;h.openDuelContextChoice('activate');assert.match(h.actionPanel(),/<span>第一效果<\/span>/);assert.match(h.actionPanel(),/<span>第二效果<\/span>/);assert.equal(calls.length,0);
  await h.chooseDuelAction('effect-1');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['effect-1']}]);
});

test('native activate and direct-attack commands submit immediately while only multi-effect cards open choices',async()=>{
  for(const kind of ['activate','attack']) {
    const h=harness(),calls=[],card=nativeCard(0,4,0);
    humanDuel(h,{kind:kind==='attack'?10:11,actions:[{id:'native-command',kind,card,direct:kind==='attack',label:'操作'}]});
    h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
    await h.selectSceneCard(card,{player:0,location:4,sequence:0,zone:'monster'});
    const html=h.actionPanel();assert.match(html,/native-card-commands/);assert.match(html,/native-command-glyph/);assert.doesNotMatch(html,/duel-popup-header|data-submit-actions/);
    await h.chooseDuelAction('native-command');
    assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['native-command']}]);
  }
});

test("closing an idle picker clears local state while a rule field selection keeps its chosen materials", () => {
  const h=harness(),card=nativeCard(0,4,0);
  humanDuel(h,{kind:23,min:1,max:2,target:4,actions:[{id:'material',card,values:[4,0]}]});
  h.S.choices=['material'];h.closeDuelContext();assert.deepEqual(copy(h.S.choices),['material']);
  humanDuel(h,{actions:[{id:'special',kind:'special',card}]});h.S.contextCardKind='special';h.S.choices=['special'];h.S.duelSelectionClick={id:'special'};h.closeDuelContext();assert.deepEqual(copy(h.S.choices),[]);assert.equal(h.S.contextCardKind,null);assert.equal(h.S.duelSelectionClick,null);
});

test("popup placement reprojects the precise card in logical pixels and selections reach the field", async () => {
  const h = harness(),
    projected = [],
    selections = [],
    card = nativeCard();
  humanDuel(h, {
    actions: [{ id: "summon", kind: "summon", label: "召唤", card }],
  });
  h.node("#duel-scene").clientWidth = 1280;
  h.node("#duel-scene").clientHeight = 720;
  h.node("#action-panel").offsetWidth = 260;
  h.node("#action-panel").offsetHeight = 210;
  h.setScene({
    project: (ref) => {
      projected.push(copy(ref));
      return { anchorX: 900, anchorY: 600 };
    },
    setSelection: (refs) => selections.push(copy(refs)),
  });
  h.override("updateActionPanel", h.updateActionPanel);
  await h.selectSceneCard(
    card,
    { player: 0, location: 2, sequence: 0, zone: "hand" },
    { clientX: 2000, clientY: 1000, x: 30, y: 50 },
  );
  assert.equal(projected.at(-1).sequence, 0);
  const left = parseFloat(h.node("#action-panel").style.left),
    top = parseFloat(h.node("#action-panel").style.top);
  assert.ok(left >= 12 && left + 280 * (2 / 3) <= 1268);
  assert.ok(top >= 12 && top + 210 * (2 / 3) <= 708);
  assert.ok(top + 210 * (2 / 3) < 600, "popup keeps the hand anchor visible");
  h.S.choices = ["summon"];
  h.updateActionPanel();
  assert.deepEqual(selections.at(-1), [card]);
  h.closeDuelContext();
  assert.equal(h.node("#action-panel").hidden, true);
  assert.equal(h.S.contextRef, null);
  assert.equal(h.S.contextAnchor, null);
});

test("a stale action button cannot submit or enter the new prompt's multiselect", async () => {
  const h = harness(),
    calls = [];
  humanDuel(h, { actions: [{ id: "current", label: "当前操作" }] });
  h.override("api", async (...args) => {
    calls.push(args);
    return copy(h.S.duel);
  });
  await h.chooseDuelAction("old-prompt-action");
  assert.equal(calls.length, 0);
  assert.equal(h.S.actionSubmitting, false);
  h.S.duel.prompt = { ...h.S.duel.prompt, kind: 15, max: 2 };
  h.chooseDuelAction("old-prompt-action");
  h.toggleActionChoice("old-prompt-action");
  assert.deepEqual(copy(h.S.choices), []);
  assert.equal(calls.length, 0);
});

test("native select-card kind 15 clicks toggle multi selections and submit singleton prompts directly", async () => {
  const h = harness(),
    calls = [],
    card = nativeCard(0, 16, 0);
  humanDuel(h, {
    kind: 15,
    min: 1,
    max: 2,
    actions: [{ id: "select-grave", label: "选择青眼白龙", card }],
  });
  h.override("api", async (path, method, body) => {
    calls.push(copy(body));
    return { ...copy(h.S.duel), revision: 2, prompt: null };
  });
  const ref = { player: 0, zone: "grave", location: 16, sequence: 0 };
  await h.selectSceneCard(card, ref);
  assert.deepEqual(copy(h.S.choices), ["select-grave"]);
  assert.equal(calls.length, 0);
  await h.selectSceneCard(card, ref);
  assert.deepEqual(copy(h.S.choices), []);
  assert.equal(calls.length, 0);
  h.S.duel.prompt = { ...h.S.duel.prompt, id: "singleton", max: 1 };
  await h.selectSceneCard(card, ref);
  assert.deepEqual(calls, [
    { prompt_id: "singleton", action_ids: ["select-grave"] },
  ]);
});

test("mounted scene callbacks keep card popup, phase menu and background closing on their own anchors", async () => {
  const h = harness(),
    inspections = [],
    card = nativeCard();
  let callbacks;
  humanDuel(h, {
    actions: [
      { id: "summon", kind: "summon", label: "通常召唤", card },
      { id: "battle", kind: "phase", label: "进入战斗阶段" },
      { id: "end", kind: "end", label: "结束回合" },
      { id: "shuffle", kind: "shuffle", label: "整理手牌" },
    ],
  });
  h.override("inspectSceneCard", async (code, hover, instance) =>
    inspections.push({ code, hover, instance }),
  );
  h.override("updateActionPanel", h.updateActionPanel);
  h.context.__loadScene = async () => ({
    mountDuelScene(host, options) {
      callbacks = options;
      return {
        update() {},
        setSelection() {},
        project: () => ({ anchorX: 900, anchorY: 600 }),
      };
    },
  });
  h.node("#duel-scene").clientWidth = 1280;
  h.node("#duel-scene").clientHeight = 720;
  await h.mountScene();
  assert.equal(callbacks.playerId, "A");
  const ref = { player: 0, location: 2, sequence: 0, zone: "hand" };
  await callbacks.onCard(card, ref, { anchorX: 300, anchorY: 600 });
  await settleDuelUI();
  assert.equal(inspections.at(-1).instance.player,ref.player);
  assert.equal(inspections.at(-1).instance.sequence,card.sequence);
  assert.deepEqual(copy(h.S.contextRef), ref);
  callbacks.onPhase({ anchorX: 1080, anchorY: 200 });
  assert.equal(h.S.contextRef, null);
  assert.deepEqual(copy(h.S.contextActions), ["battle", "end", "shuffle"]);
  assert.deepEqual(copy(h.S.contextAnchor), { anchorX: 1080, anchorY: 200 });
  const popupLeft = parseFloat(h.node("#action-panel").style.left),
    popupTop = parseFloat(h.node("#action-panel").style.top);
  assert.ok(popupLeft > 900 && popupLeft + 280 * (2 / 3) <= 1268);
  assert.ok(popupTop >= 12 && popupTop < 200);
  callbacks.onBackground();
  assert.equal(h.S.actionOpen, false);
  assert.equal(h.S.contextAnchor, null);
  await callbacks.onCard(card, ref, { anchorX: 300, anchorY: 600 });
  callbacks.onContextMenu(card, ref, { button: 2 });
  callbacks.onCancel();
  assert.equal(inspections.at(-1).instance,card);
  assert.equal(h.S.contextRef, null);
  assert.equal(h.S.actionOpen, false);
  const before = inspections.length;
  callbacks.onHover(card);
  callbacks.onHover(card);
  await flushMicrotasks();
  assert.equal(inspections.length, before + 1);
  assert.equal(inspections.at(-1).hover, true);
  assert.equal(inspections.at(-1).instance,card);
  const otherCopy={...card,sequence:card.sequence+1};callbacks.onHover(otherCopy);callbacks.onHover(otherCopy);
  await flushMicrotasks();assert.equal(inspections.length,before+2);assert.equal(inspections.at(-1).instance,otherCopy);
});

test("leaving a long poll aborts its request and discards its later room state", async () => {
  const h = harness(),
    reply = deferred();
  let signal, path;
  h.S.duel.ai_status = { autoplay: true, paused: false };
  h.applyState({...copy(h.S.duel),transport:{version:1,kind:'full',state_token:'a'.repeat(64)}});
  h.override("driveAI", async () => {});
  h.override("api", (url, method, body, options) => {
    path = url;
    signal = options.signal;
    return reply.promise;
  });
  h.startDuelPoll();
  const work = [...h.timers.values()].find((t) => t.delay === 0).fn();
  assert.equal(path, `/api/duels/room-A?since=1&wait=25&compact=1&delta=1&state_token=${'a'.repeat(64)}`);
  h.stopDuelPoll();
  h.S.duel = opening("room-new");
  assert.equal(signal.aborted, true);
  reply.resolve({ ...opening(), revision: 9 });
  await work;
  assert.equal(h.S.duel.id, "room-new");
});

test('timed subscriptions track the independent clock version alongside the engine revision',async()=>{
  for(const {mode,ai,version} of [{mode:'match',ai:true,version:7},{mode:'match',ai:false,version:0},{mode:'ai',ai:true,version:9}]) {
    const h=harness(),reply=deferred();let path;
    h.S.duel.mode=mode;h.S.duel.clock=matchClock({version});
    if(ai)h.S.duel.ai_status={autoplay:true,paused:false};
    h.applyState({...copy(h.S.duel),transport:{version:1,kind:'full',state_token:'a'.repeat(64)}});
    h.override('driveAI',async()=>{});h.override('api',url=>{path=url;return reply.promise;});
    h.startDuelPoll();const work=[...h.timers.values()].find(timer=>timer.delay===0).fn();
    assert.equal(path,`/api/duels/room-A?since=1&wait=25&since_clock_version=${version}&compact=1&delta=1&state_token=${'a'.repeat(64)}`);
    h.stopDuelPoll();reply.resolve(copy(h.S.duel));await work;
  }
});

test("native cancel actions remain legal below selection minimum", async () => {
  const h = harness(),
    calls = [];
  humanDuel(h, {
    kind: 26,
    min: 2,
    max: 2,
    actions: [{ id: "cancel", kind: "cancel" }],
  });
  h.override("api", async (path, method, body) => {
    calls.push(copy(body));
    return { ...h.S.duel, revision: 2, prompt: null };
  });
  await h.submitActions(["cancel"]);
  assert.deepEqual(calls, [{ prompt_id: "human-p1", action_ids: ["cancel"] }]);
});

test("filtered native libraries preview a matching deck instead of an invisible previous selection", () => {
  const h = harness();
  h.S.route = "decks";
  h.S.decks = [
    { id: "blue", name: "青眼", main: [1], extra: [], side: [] },
    { id: "stars", name: "星辰", main: [2], extra: [], side: [] },
  ];
  h.S.selectedDeck = "blue";
  h.S.librarySelection = "blue";
  h.S.libraryQuery = "星辰";
  const html = h.libraryPage();
  assert.equal(h.S.librarySelection, "stars");
  assert.match(html, /<h2\b[^>]*>星辰<\/h2>/);
  assert.doesNotMatch(html, /<h2>青眼<\/h2>/);
});

test("native presentation: fresh rooms and resumed supplied snapshots have different opening flags",async()=>{
  const h=harness();
  h.override("startDuelPoll",()=>{});
  h.override("closeModal",()=>{});
  h.override("api",async()=>copy(opening("fresh")));
  await h.openDuel("resume",copy(opening("resume")));
  assert.equal(h.S.openingDuel,false);
  await h.openDuel("fresh",null,{fresh:true});
  assert.equal(h.S.openingDuel,true);
  await h.openDuel("resume-again",copy(opening("resume-again")));
  assert.equal(h.S.openingDuel,false);
});

test("native presentation: card and bottom actions cannot submit during draw or cut-in",async()=>{
  const h=harness(),requests=[],card=nativeCard();
  humanDuel(h,{actions:[{id:"summon",kind:"summon",label:"通常召唤",card}]});
  h.override("inspectSceneCard",async()=>{});
  h.override("api",async(path,method,body)=>{requests.push({path,body:copy(body)});return {...copy(h.S.duel),prompt:null};});
  h.setScene({pendingPresentationDuration:700,update(){},setSelection(){}});
  await h.selectSceneCard(card,{player:0,zone:"hand",location:2,sequence:0});
  await h.submitActions(["summon"]);
  assert.ok(!h.S.contextRef);
  assert.deepEqual(requests,[]);
  h.setScene({pendingPresentationDuration:0,update(){},setSelection(){}});
  h.override("duelCutins",{busy:true,update(){}});
  await h.submitActions(["summon"]);
  assert.deepEqual(requests,[]);
  h.override("duelCutins",{busy:false,update(){}});
  await h.submitActions(["summon"]);
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].body.action_ids,["summon"]);
});

test("native field music: unequal starting LP uses the shared maximum and recovery keeps climax",()=>{
  const h=harness(),progress={stage:0};
  const state={initial_lp:[4000,12000],players:[{lp:3000,zones:{}},{lp:12000,zones:{}}],events:[]};
  assert.equal(h.context.advanceFieldMusic(state,progress),0);
  state.players[0].lp=2999;
  assert.equal(h.context.advanceFieldMusic(state,progress),2);
  state.players[0].lp=4000;
  assert.equal(h.context.advanceFieldMusic(state,progress),2);
});

test("native field music: BattleStart survives merged steps and ignores defense, facedown and old events",()=>{
  const h=harness(),progress={stage:0};
  const state={initial_lp:[8000,8000],phase_code:16,turn_player:"A",players:[
    {id:"A",lp:8000,zones:{monster:[{position:1,atk:7999},{position:4,atk:9000},{position:2,atk:9000},{position:1,atk:-500}]}},
    {id:"B",lp:8000,zones:{monster:[]}},
  ],events:[{id:1,type:"phase",phase_code:8,player:0},{id:2,type:"phase",phase_code:16,player:0}]};
  assert.equal(h.context.advanceFieldMusic(state,progress),0);
  state.players[0].zones.monster[0].atk=8000;
  assert.equal(h.context.advanceFieldMusic(state,progress),0,"old BattleStart must not be evaluated twice");
  state.events.push({id:3,type:"phase",phase_code:8,player:0},{id:4,type:"phase",phase_code:16,player:0});
  assert.equal(h.context.advanceFieldMusic(state,progress),2);
  assert.equal(progress.last_phase_event,4);
});

test("native field music: a low-LP damage followed by recovery in one batch still enters climax",()=>{
  const h=harness(),progress={stage:0};
  const state={initial_lp:[8000,8000],players:[{lp:7000},{lp:8000}],events:[
    {id:1,type:"damage",player:0,amount:7000,resulting_lp:1000},
    {id:2,type:"recover",player:0,amount:6000,resulting_lp:7000},
  ]};
  assert.equal(h.context.advanceFieldMusic(state,progress),2);
  assert.equal(progress.last_lp_event,2);
  const recoveredOnly={...state,events:[{id:3,type:"recover",resulting_lp:1000}]};
  assert.equal(h.context.advanceFieldMusic(recoveredOnly,{stage:0}),0);
});

test("native presentation: victory waits for the final motion and does not replace the result button on polling",()=>{
  const h=harness();
  h.S.duel={...copy(h.S.duel),status:"finished",winner:"A"};
  const end=h.node("#duel-result");
  h.setScene({pendingPresentationDuration:1000});
  h.context.updateDuelResult();
  assert.equal(end.innerHTML,"");
  h.setScene({pendingPresentationDuration:0});
  h.context.updateDuelResult();
  assert.match(end.innerHTML,/VICTORY/);
  let writes=0,markup=end.innerHTML;
  Object.defineProperty(end,"innerHTML",{get:()=>markup,set:value=>{writes++;markup=value;},configurable:true});
  h.context.updateDuelResult();
  assert.equal(writes,0);
});

test("native result: explicit draws and stopped AI spectating keep distinct terminal meanings",()=>{
  const cases=[
    {status:"finished",winner:null,title:"DRAW",caption:"决斗平局"},
    {status:"finished",winner:null,end_reason:"native",title:"DRAW",caption:"决斗平局"},
    {status:"finished",winner:null,end_reason:"timeout",title:"决斗中断",caption:"对战超时，本局已中断"},
    {status:"finished",winner:null,end_reason:"server_restart",title:"决斗中断",caption:"服务器重启，本局已中断"},
    {status:"finished",winner:"A",end_reason:"native",title:"VICTORY",caption:"A"},
    {status:"finished",winner:"ai-A",end_reason:"surrender",title:"DEFEAT",caption:"AI"},
    {status:"error",winner:null,title:"决斗中断",caption:"决斗结束"},
    {status:"finished",winner:null,mode:"ai-vs-ai",spectator:true,log:["对战结束"],title:"DRAW",caption:"决斗平局"},
    {status:"finished",winner:null,mode:"ai-vs-ai",spectator:true,end_reason:"spectator_stop",log:[],title:"播放已结束",caption:"已结束 AI 对战"},
    {status:"error",winner:null,mode:"ai-vs-ai",spectator:true,end_reason:"spectator_stop",title:"决斗中断",caption:"决斗结束"},
    {status:"finished",winner:null,mode:"ai-vs-ai",log:["观看者结束了 AI 对战"],title:"DRAW",caption:"决斗平局"},
  ];
  for(const {title,caption,spectator,...state} of cases){
    const h=harness();h.S.duel={...copy(h.S.duel),...state,prompt:null};
    if(spectator)h.S.user={id:"spectator"};
    h.setScene({pendingPresentationDuration:500});h.context.updateDuelResult();
    const end=h.node("#duel-result");assert.equal(end.innerHTML,"");
    h.setScene({pendingPresentationDuration:0});h.context.updateDuelResult();
    assert.ok(end.innerHTML.includes(`<h1>${title}</h1>`),JSON.stringify(state));
    assert.ok(end.innerHTML.includes(`<p data-user-content>${caption}</p>`),JSON.stringify(state));
    assert.match(end.innerHTML,/返回首页/);
    if(title!=="DEFEAT")assert.doesNotMatch(end.innerHTML,/DEFEAT/);
  }
});

test("native result: no-winner intermediate snapshots never show a draw or loss",()=>{
  const h=harness(),end=h.node("#duel-result");
  for(const status of["playing","loading","waiting",undefined]){
    h.S.duel={...copy(h.S.duel),status,winner:null,end_reason:"spectator_stop"};end.innerHTML="previous terminal result";
    h.context.updateDuelResult();assert.equal(end.innerHTML,"",String(status));
  }
});

test('native scene routing reaches both the initial scene and later DOM updates without renderer preferences overwriting it',async()=>{
  for(const [theme,selected,expected] of [['light','theme-default','light-court'],['classic','theme-default','duel-city'],['light','ancient-egypt','ancient-egypt'],['classic','ancient-egypt','ancient-egypt']]) {
    const h=harness(),updates=[];humanDuel(h,{actions:[]});h.S.theme=theme;
    h.S.preferences={client_settings:{scene_id:selected,scene_3d:true}};
    for(const name of ['applyClientResourceSettings','updateFieldMusic','maybeAutoChain'])h.override(name,()=>{});
    h.override('mountDuelCutins',()=>({busy:false,update(){},dispose(){}}));
    h.context.__loadScene=async()=>({mountDuelScene:()=>({ready:Promise.resolve(),pendingPresentationDuration:0,update:state=>updates.push(copy(state)),dispose(){}})});
    await h.mountScene();await settleDuelUI();
    assert.ok(updates.length>=2,'mount and its initial DOM paint both send the snapshot');
    assert.ok(updates.every(state=>state.scene_id===expected),`${theme}/${selected}: resolved scene reaches the renderer`);
    updates.length=0;h.S.duel.revision++;h.context.updateDuelDOM();
    assert.equal(updates.length,1);assert.equal(updates[0].scene_id,expected);assert.equal(updates[0].scene_enabled,true);
    assert.equal(h.S.preferences.client_settings.scene_id,selected,'theme routing never rewrites a player scene preference');
    h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();
  }
});

test("native presentation: local AI starts after field animation rather than during it",async()=>{
  const h=harness(),calls=[];
  h.S.duel=opening("room-A","A","server");
  h.override("api",async path=>{calls.push(path);return {...copy(h.S.duel),prompt:null};});
  h.setScene({pendingPresentationDuration:700});
  await h.driveAI();
  assert.deepEqual(calls,[]);
  h.setScene({pendingPresentationDuration:0});
  await h.driveAI();
  assert.deepEqual(calls,["/api/duels/room-A/ai"]);
});

test("native presentation: a browser decision finishing during a cut-in stays cancellable before submission",async()=>{
  const h=harness(),decision=deferred(),submitted=[];
  h.storage.set("ygo.A.ai.default",JSON.stringify(localConfig()));
  h.override("api",async(path,method,body)=>{
    if(path.endsWith("/ai-context"))return {id:h.S.duel.id,prompt:copy(h.S.duel.prompt),ai_profile_id:"default",actions:[{id:"legal"}]};
    submitted.push(copy(body));return {...copy(h.S.duel),prompt:null};
  });
  h.override("requestDecision",()=>decision.promise);
  const running=h.driveAI();
  await settleDuelUI();
  h.setScene({pendingPresentationDuration:700});
  decision.resolve({action_ids:["legal"],reason:"test"});
  await settleDuelUI();
  assert.deepEqual(submitted,[]);
  assert.equal(h.S.aiBusy,true);
  h.S.aiPaused=true;
  for(const [id,timer] of h.timers)if(timer.delay===50){h.timers.delete(id);timer.fn();}
  await running;
  assert.deepEqual(submitted,[]);
  assert.equal(h.S.aiBusy,false);
});

test("native presentation: LP tween changes only the current HUD numbers in player order",()=>{
  const h=harness(),near=h.node("near-hud"),far=h.node("far-hud");
  near.dataset.hudPlayer="A";far.dataset.hudPlayer="ai-A";
  const nearNumber=h.node("near-number"),farNumber=h.node("far-number");
  near.querySelector=()=>nearNumber;far.querySelector=()=>farNumber;
  nearNumber.textContent="8000";farNumber.textContent="8000";
  h.queryLists.set("[data-hud-player]",[near,far]);
  h.context.updateDuelLifePoints([7123,4567]);
  assert.equal(nearNumber.textContent,"7123");
  assert.equal(farNumber.textContent,"4567");
  h.context.updateDuelLifePoints([7123,4567],[{delta:-877,progress:.5,scale:1.3},{delta:567,progress:.5,scale:1.3}]);
  assert.equal(nearNumber.style.color,"rgb(226, 147, 135)");
  assert.equal(farNumber.style.color,"rgb(210, 247, 255)");
  assert.equal(nearNumber.style.transform,"scale(1.3)");
  h.context.updateDuelLifePoints([7000,4800],[{delta:-1000,progress:1,scale:1},{delta:800,progress:1,scale:1}]);
  assert.equal(nearNumber.style.color,"rgb(255, 255, 255)");
  assert.equal(nearNumber.style.transform,"scale(1)");
  h.S.route="home";
  h.context.updateDuelLifePoints([0,0]);
  assert.equal(nearNumber.textContent,"7000");
});

test("native presentation: a failed scene load offers retry without consuming the fresh draw",async()=>{
  const h=harness(),flags=[];
  humanDuel(h,{actions:[]});h.S.openingDuel=true;
  h.override("updateDuelDOM",()=>{});
  h.context.__loadScene=async()=>{throw new Error("temporary scene failure");};
  await h.mountScene();
  assert.equal(h.S.duelSceneLoading,false);
  assert.equal(h.S.openingDuel,true);
  assert.match(h.node("#duel-scene").innerHTML,/data-retry-duel-scene/);
  assert.equal(typeof h.node("#duel-scene").querySelector("[data-retry-duel-scene]").onclick,"function");
  h.context.__loadScene=async()=>({mountDuelScene(host,options){flags.push(options.openingDraw);return {ready:Promise.resolve(),update(){}};}});
  await h.mountScene();
  assert.deepEqual(flags,[true]);
  assert.equal(h.S.openingDuel,false);
  assert.equal(h.S.duelSceneLoading,false);
});

test("native duel regression: a late attached-effects card cannot replace a newer modal",async()=>{
  const h=harness(),card=deferred(),{root}=duelOverlayDOM(h);
  h.S.duel.attached_effects=[{code:1,owner:1}];
  h.override("api",path=>{assert.equal(path,"/api/cards/1");return card.promise;});
  const loading=h.context.openDuelEffects();
  h.modal("新设置","<p>保持当前设置</p>");
  const before=root.innerHTML;
  card.resolve({code:1,name:"旧效果",type:1,desc:"旧卡片"});
  await loading;
  assert.equal(root.innerHTML,before);
  assert.match(root.innerHTML,/保持当前设置/);
});

test("native presentation: the renderer stays for its room and remounts when another room opens",async()=>{
  const h=harness();let disposed=0,updated=0,mounted=0;
  humanDuel(h,{actions:[]});
  h.setScene({dispose(){disposed++;}});
  h.override("captureRenderedPage",()=>{});
  h.override("updateDuelDOM",()=>updated++);
  h.override("bindPage",()=>{});
  h.override("fitClientStage",()=>{});
  h.override("applyClientResourceSettings",()=>{});
  h.override("mountScene",()=>mounted++);
  h.render();
  assert.equal(updated,1);assert.equal(disposed,0);
  h.S.duel={...copy(h.S.duel),id:"room-next"};
  h.render();await settleDuelUI();
  assert.equal(disposed,1);assert.equal(mounted,1);
  assert.equal(updated,1);
});

test("native presentation: stale multi-selection handlers cannot change choices during animation",async()=>{
  const h=harness();
  humanDuel(h,{min:1,max:2,actions:[{id:"a",label:"卡片A"},{id:"b",label:"卡片B"}]});
  h.S.choices=["a"];h.S.contextActions=["a"];
  h.setScene({pendingPresentationDuration:700});
  h.chooseDuelAction("b");h.toggleActionChoice("a");await settleDuelUI();
  assert.deepEqual(copy(h.S.choices),["a"]);
  assert.deepEqual(copy(h.S.contextActions),["a"]);
  h.setScene({pendingPresentationDuration:0});
  h.chooseDuelAction("b");
  assert.deepEqual(copy(h.S.choices),["a","b"]);
});

test("native card language: a late old-locale response cannot refill the cache after changing language",async()=>{
  const h=harness(),response=deferred(),paths=[];
  h.context.location.origin="http://game.invalid";
  h.S.preferences={client_settings:{CardLanguage:"zh-CN"}};
  h.context.fetch=async path=>{paths.push(path);return response.promise;};
  const loading=h.api("/api/cards/89631139");
  h.S.preferences.client_settings.CardLanguage="en-US";
  response.resolve({ok:true,json:async()=>({code:89631139,name:"青眼白龙"})});
  await assert.rejects(loading,{name:"AbortError"});
  assert.match(paths[0],/locale=zh-CN/);
  h.context.fetch=async path=>{paths.push(path);return {ok:true,json:async()=>({code:89631139,name:"Blue-Eyes White Dragon"})};};
  const card=await h.api("/api/cards/89631139");
  assert.equal(card.name,"Blue-Eyes White Dragon");
  assert.match(paths[1],/locale=en-US/);
});

test("native practice resume: real page rendering loads guide names through the authenticated catalog API",async()=>{
  const h=harness(),paths=[];humanDuel(h,{actions:[]});
  const state={...copy(h.S.duel),academy_id:"guide-test"};
  h.S.academy=[{id:"guide-test",name:"恢复教学",steps:[{title:"展开第一步",text:"读取实际卡名",card_codes:[89631139]}]}];
  h.S.cards.clear();h.context.location.origin="http://game.invalid";
  h.context.fetch=async path=>{paths.push(path);assert.match(path,/^\/api\/catalog\?/);return {ok:true,json:async()=>({cards:[{code:89631139,name:"<青眼白龙>",type:1,desc:"原文"}]})};};
  h.override("render",h.render);
  for(const name of["mountScene","startDuelPoll","applyClientResourceSettings","bindPage","fitClientStage"])h.override(name,()=>{});
  await h.openDuel(state.id,state);
  assert.match(h.node("#app").innerHTML,/data-duel-guide-panel/);
  assert.match(h.node("#app").innerHTML,/展开第一步/);
  await h.S.duelGuideState.cardsReady;
  assert.equal(paths.length,1);assert.match(paths[0],/codes=89631139/);
  assert.equal(h.S.cards.get(89631139).name,"<青眼白龙>");
  h.render();assert.match(h.node("#app").innerHTML,/data-user-content>&lt;青眼白龙&gt;/);
  h.S.route="home";h.stopDuelPoll();
});

test("native practice resume: stale guide catalog responses cannot cache or repaint another room, account or language",async()=>{
  for(const change of["room","account","language"]){
    const h=harness(),response=deferred();humanDuel(h,{actions:[]});
    const state={...copy(h.S.duel),academy_id:"guide-test"};
    h.S.academy=[{id:"guide-test",name:"教学",steps:[{title:"第一步",card_codes:[89631139]}]}];
    h.S.preferences={client_settings:{CardLanguage:"zh-CN"}};h.context.location.origin="http://game.invalid";
    h.context.fetch=()=>response.promise;h.override("render",h.render);
    for(const name of["mountScene","startDuelPoll","applyClientResourceSettings","bindPage","fitClientStage"])h.override(name,()=>{});
    await h.openDuel(state.id,state);const old=h.S.duelGuideState,markup=h.node("#app").innerHTML;
    if(change==="room")h.S.duel={...state,id:"replacement"};
    if(change==="account"){h.S.accountEpoch++;h.S.user={id:"replacement"};}
    if(change==="language")h.S.preferences.client_settings.CardLanguage="en-US";
    response.resolve({ok:true,json:async()=>({cards:[{code:89631139,name:"过期卡名"}]})});
    await old.cardsReady;
    assert.equal(h.S.cards.has(89631139),false);assert.equal(h.node("#app").innerHTML,markup);
    h.S.route="home";h.stopDuelPoll();
  }
});

test("native duel inspection: attached effects and current-deck card changes use real card API and cache",async()=>{
  const h=harness(),ui=duelOverlayDOM(h),paths=[];humanDuel(h,{actions:[]});
  h.S.duel.attached_effects=[{code:1,owner:1}];h.context.location.origin="http://game.invalid";
  h.context.fetch=async path=>{paths.push(path);const route=String(path).split("?")[0];return {ok:true,json:async()=>route.endsWith("/deck")?{name:"当前构筑",main:[1,2],extra:[],side:[]}:{code:Number(route.split("/").at(-1)),name:route.startsWith("/api/cards/1")?"首张效果":"第二张卡",type:1,desc:"卡片原文"}};};
  h.override("applyClientResourceSettings",()=>{});
  await h.context.openDuelEffects();assert.match(ui.root.innerHTML,/首张效果/);
  h.closeModal();await h.openDuelSettings();
  const second=h.node("detail:second");second.dataset.detailInspect="2";
  h.queryLists.set(".native-duel-deck-list [data-detail-inspect]",[second]);
  await h.node("[data-current-duel-deck]").click();assert.match(ui.root.innerHTML,/当前构筑/);
  await second.click();assert.match(h.node("#deck-inspector").innerHTML,/第二张卡/);
  assert.equal(paths.filter(path=>String(path).startsWith("/api/cards/1")).length,1);
  assert.equal(paths.filter(path=>String(path).startsWith("/api/cards/2")).length,1);
  assert.equal(h.S.cards.get(2).name,"第二张卡");
  h.S.route="home";h.closeModal();h.stopDuelPoll();
});

test("current-deck inspection selects replacement buttons when display order changes during a card request",async()=>{
  const h=harness();duelOverlayDOM(h);humanDuel(h);const pending=deferred(),deck={name:"当前构筑",main:[1,2],extra:[],side:[2]};
  h.S.cards.set(1,{code:1,name:"首张卡",type:0x11});let requested=false;
  h.override("api",async(path,_method,body)=>{
    if(path==="/api/preferences")return {...h.S.preferences,...body};
    if(path.endsWith("/deck"))return deck;
    assert.equal(path,"/api/cards/2");requested=true;return pending.promise;
  });
  h.override("applyClientResourceSettings",()=>{});
  const deckHost=h.node(".native-duel-deck-list");let buttons=[],generation=0,html="";
  Object.defineProperty(deckHost,"innerHTML",{get:()=>html,set(value){
    html=value;generation++;
    buttons=[1,2,2].map((code,index)=>{const button=h.node(`deck-card:${generation}:${index}`);button.dataset.detailInspect=String(code);return button;});
    h.queryLists.set(".native-duel-deck-list [data-detail-inspect]",buttons);
  }});
  await h.openDuelSettings();await h.node("[data-current-duel-deck]").click();
  const old=buttons[1],loading=old.click();await settleDuelUI();assert.equal(requested,true);
  const order=h.node("[data-deck-display-order]");order.value="construction";
  await order.dispatch("change");assert.notEqual(buttons[1],old);
  pending.resolve({code:2,name:"第二张卡",type:0x21});await loading;
  assert.match(h.node("#deck-inspector").innerHTML,/第二张卡/);
  assert.deepEqual(buttons.map(button=>button["aria-pressed"]),["false","true","true"]);
  assert.deepEqual(buttons.map(button=>button.classList.contains("selected")),[false,true,true]);
  h.S.route="home";h.closeModal();h.stopDuelPoll();
});

test("native presentation sync: ACK follows both queues, resumes AI and releases the tab lease",async()=>{
  const h=harness(),requests=[];let driven=0;
  h.S.duel.presentation_sync=true;
  h.setScene({pendingPresentationDuration:700});
  h.override("duelCutins",{busy:true});
  h.override("driveAI",()=>driven++);
  h.override("api",async(path,method,body)=>{requests.push({path,method,body:copy(body)});return {completed_revision:body.completed_revision ?? -1};});
  h.context.ensureDuelPresentationSync();await settleDuelUI();
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.completed_revision,-1);
  assert.equal(driven,0);
  h.setScene({pendingPresentationDuration:0});
  h.context.ensureDuelPresentationSync();await settleDuelUI();
  assert.equal(requests.length,1,"unfinished cut-in must keep the revision unacknowledged");
  h.override("duelCutins",{busy:false});
  h.context.ensureDuelPresentationSync();await settleDuelUI();
  assert.equal(requests[1].body.completed_revision,1);
  assert.equal(driven,1);
  h.stopDuelPoll();await settleDuelUI();
  assert.equal(requests.at(-1).method,"DELETE");
  assert.equal(requests.at(-1).body.client_id,requests[0].body.client_id);
  assert.ok(![...h.timers.values()].some(timer=>timer.delay===50));
});

test('native terminal presentation releases the network lease without cancelling paused final motion or restarting a stale heartbeat',async()=>{
  for(const status of ['finished','error']) {
    const h=harness(),requests=[],registration=deferred();let remaining=700,driven=0;
    humanDuel(h,{actions:[]});h.S.duel.presentation_sync=true;
    h.setScene({get pendingPresentationDuration(){return remaining;}});
    h.override('duelCutins',{busy:true});h.override('driveAI',()=>driven++);
    h.override('api',async(path,method,body)=>{
      requests.push({path,method,body:copy(body)});
      return method==='POST'?registration.promise:{released:true};
    });
    const clock=h.context.ensureDuelPresentationClock();clock.setPaused(true);
    h.context.ensureDuelPresentationSync();await settleDuelUI();
    const staleHeartbeat=[...h.timers.values()].find(timer=>timer.delay===50);
    assert.ok(staleHeartbeat);assert.equal(requests.length,1);
    h.S.duel={...copy(h.S.duel),revision:2,status,winner:null,end_reason:'timeout',prompt:null};
    h.context.updateDuelResult();await settleDuelUI();
    assert.equal(h.node('#duel-result').innerHTML,'','final motion remains visible before the result');
    assert.equal(h.context.ensureDuelPresentationClock(),clock);assert.equal(clock.paused,true,'lease disposal keeps local playback state');
    assert.ok(![...h.timers.values()].some(timer=>timer.delay===50),'terminal state cancels only its sync timer');
    registration.resolve({completed_revision:-1});await settleDuelUI();
    assert.deepEqual(requests.map(request=>request.method),['POST','DELETE'],'finish in-flight registration before one lease release');
    assert.equal(requests[1].body.client_id,requests[0].body.client_id);assert.equal(driven,0,'late registration cannot resume AI in a terminal room');
    staleHeartbeat.fn();h.context.ensureDuelPresentationSync();await settleDuelUI();assert.equal(requests.length,2);
    remaining=0;h.override('duelCutins',{busy:false});clock.setPaused(false);h.context.updateDuelResult();await settleDuelUI();
    assert.match(h.node('#duel-result').innerHTML,/决斗中断/);assert.equal(requests.length,2,'completed local playback cannot recreate the terminal lease');
    h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();
  }
});

test('opening an already terminal room renders its result without registering presentation synchronization',async()=>{
  for(const state of [{status:'finished',winner:null,end_reason:'native'},{status:'finished',winner:null,end_reason:'server_restart'},{status:'error',winner:null}]) {
    const h=harness(),requests=[];humanDuel(h,{actions:[]});h.S.duel={...copy(h.S.duel),...state,presentation_sync:true,prompt:null};
    h.override('api',async(path,method)=>{requests.push({path,method});throw new Error('terminal room has already been cleaned up');});
    h.context.ensureDuelPresentationSync();h.context.updateDuelResult();await settleDuelUI();
    assert.equal(requests.length,0);assert.match(h.node('#duel-result').innerHTML,/native-result/);
    assert.ok(![...h.timers.values()].some(timer=>timer.delay===50));assert.equal(h.messages.length,0);
    h.S.route='home';h.stopDuelPoll();h.context.disposeDuelPresentationClock();
  }
});

test("native presentation playback: practice buttons share one room clock across scene, cutins and sync without pausing AI control",async()=>{
  const h=harness(),requests=[];humanDuel(h,{actions:[{id:"summon",kind:"summon"}]});
  h.S.duel.academy_id="practice";h.S.duel.presentation_sync=true;h.S.preferences={client_settings:{DuelAcc:2.5,WatchAcc:3.5}};
  h.override("applyClientResourceSettings",()=>{});h.override("driveAI",()=>{});h.override("updateFieldMusic",()=>{});
  h.override("api",async(path,method,body)=>{requests.push({path,method,body:copy(body)});if(path.endsWith("/presentation"))return{completed_revision:body.completed_revision};return{...h.S.duel,prompt:null};});
  let sceneOptions,cutinOptions;
  h.context.__loadScene=async()=>({mountDuelScene(_host,options){sceneOptions=options;return{ready:Promise.resolve(),pendingPresentationDuration:0,update(){},dispose(){}};}});
  h.override("mountDuelCutins",(_host,options)=>{cutinOptions=options;return{busy:false,update(){},dispose(){}};});
  await h.mountScene();await settleDuelUI();
  const clock=h.context.ensureDuelPresentationClock();assert.equal(sceneOptions.presentationClock,clock);assert.equal(cutinOptions.presentationClock,clock);
  assert.equal(requests[0].body.paused,false);assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED);
  await h.node("[data-duel-playback]").click();await settleDuelUI();
  assert.equal(clock.paused,true);assert.equal(h.S.aiPaused,false);assert.equal(h.context.duelPresentationBusy(),true);assert.equal(h.node("[data-duel-playback]").title,"继续演出");
  assert.ok(requests.some(request=>request.body.paused===true));assert.ok(!requests.some(request=>request.path.endsWith("/ai-control")));
  await h.submitActions(["summon"]);assert.ok(!requests.some(request=>request.path.endsWith("/respond")));
  await h.node("[data-duel-speed]").click();assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED*2.5);assert.equal(h.node("[data-duel-speed]").title,"正常速度");assert.equal(clock.paused,true);
  await h.node("[data-duel-speed]").click();assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED);assert.equal(h.node("[data-duel-speed]").title,"加速演出");
  await h.node("[data-duel-playback]").click();await settleDuelUI();assert.equal(clock.paused,false);assert.equal(h.context.duelPresentationBusy(),false);
  h.S.duel.mode="ai-vs-ai";await h.node("[data-duel-speed]").click();assert.equal(clock.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED*3.5);
  h.S.route="home";h.stopDuelPoll();h.context.disposeDuelPresentationClock();
});

test("default duel speed and in-flight acceleration preserve elapsed presentation time through Stop and same-room resume",async()=>{
  const h=harness();humanDuel(h,{actions:[]});h.S.duel.academy_id="practice";
  h.S.preferences={client_settings:{DuelAcc:2.5}};
  let wall=0,nextTimer=0,finished=0;const timers=new Map();
  h.override("createDuelPresentationClock",options=>duelSyncModule.createDuelPresentationClock({...options,
    now:()=>wall,setTimeout(fn,delay){const id=++nextTimer;timers.set(id,{fn,at:wall+delay});return id;},
    clearTimeout:id=>timers.delete(id)}));
  for(const name of["startDuelPoll","applyClientResourceSettings","driveAI","updateDuelResult","maybeAutoChain"])h.override(name,()=>{});
  const clock=h.context.ensureDuelPresentationClock(),base=duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED;
  assert.equal(base,1.5);assert.equal(clock.speed,base);
  const remainingWall=()=>{assert.equal(timers.size,1);return [...timers.values()][0].at-wall;};
  const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<0.00001,`${actual} ≈ ${expected}`);
  const advance=ms=>{
    wall+=ms;
    for(const [id,timer] of [...timers])if(timer.at<=wall){timers.delete(id);timer.fn();}
  };
  clock.setTimeout(()=>finished++,1000);close(remainingWall(),1000/base);
  advance(200);assert.equal(clock.now(),300);assert.equal(finished,0);
  h.toggleDuelPresentationSpeed();assert.equal(clock.speed,base*2.5);assert.equal(clock.now(),300);
  close(remainingWall(),700/(base*2.5));
  advance(100);assert.equal(clock.now(),675);
  h.toggleDuelPresentationSpeed();assert.equal(clock.speed,base);assert.equal(clock.now(),675);
  close(remainingWall(),325/base);
  h.toggleDuelPresentationPaused();advance(100);
  assert.equal(clock.paused,true);assert.equal(clock.now(),825);assert.equal(finished,0);
  await h.openDuel(h.S.duel.id,copy(h.S.duel));
  assert.equal(h.context.ensureDuelPresentationClock(),clock);assert.equal(clock.paused,true);
  assert.equal(clock.speed,base);assert.equal(clock.now(),825);close(remainingWall(),175/base);
  advance(116);assert.equal(clock.now(),999);assert.equal(finished,0);
  advance(1);assert.equal(clock.now(),1000.5);assert.equal(finished,1);
  assert.equal(timers.size,0,"Stop permits the current animation to finish at its original presentation deadline");
  h.S.route="home";h.stopDuelPoll();h.context.disposeDuelPresentationClock();
});

test("native presentation clock lifecycle: same-room resume retains playback, room/account/exit resets and unsubscribes",async()=>{
  const h=harness();humanDuel(h,{actions:[]});h.S.duel.academy_id="practice";h.S.preferences={client_settings:{DuelAcc:2.5}};
  const clocks=[];let disposed=0;h.override("createDuelPresentationClock",options=>{const clock=duelSyncModule.createDuelPresentationClock(options),dispose=clock.dispose;clock.dispose=()=>{disposed++;dispose();};clocks.push(clock);return clock;});
  for(const name of["startDuelPoll","applyClientResourceSettings","driveAI","updateDuelResult","maybeAutoChain"])h.override(name,()=>{});
  await h.openDuel(h.S.duel.id,copy(h.S.duel));const first=h.context.ensureDuelPresentationClock();
  h.context.toggleDuelPresentationPaused();h.context.toggleDuelPresentationSpeed();assert.equal(first.paused,true);assert.equal(first.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED*2.5);
  assert.match(h.context.duelPage(),/data-duel-speed[^>]*data-glyph="10"/);
  await h.openDuel(h.S.duel.id,copy(h.S.duel));assert.equal(h.context.ensureDuelPresentationClock(),first);assert.equal(first.paused,true);assert.equal(first.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED*2.5);assert.equal(disposed,0);
  const next={...copy(h.S.duel),id:"next-room"};await h.openDuel(next.id,next);const second=h.context.ensureDuelPresentationClock();assert.notEqual(second,first);assert.equal(second.paused,false);assert.equal(second.speed,duelSyncModule.DEFAULT_DUEL_PRESENTATION_SPEED);assert.equal(disposed,1);
  assert.equal(first.setPaused(false),false,"disposed room cannot resume or notify the replacement");
  h.S.accountEpoch++;h.S.user={id:"B"};const third=h.context.ensureDuelPresentationClock();assert.notEqual(third,second);assert.equal(disposed,2);
  h.clearAccountState();assert.equal(disposed,3);assert.equal(third.setSpeed(4),false);
  h.S.duel={...next,players:next.players};h.S.route="duel";h.context.ensureDuelPresentationClock();assert.equal(clocks.length,4);
  h.S.route="home";for(const name of["bindPage","fitClientStage","captureRenderedPage"])h.override(name,()=>{});h.render();assert.equal(disposed,4);
  h.stopDuelPoll();
});

test("native surrender: stopping the poll preserves the terminal presentation callback and resumes a paused clock",async()=>{
  for(const paused of[false,true]){
    const h=harness();humanDuel(h,{actions:[]});let remaining=700;
    h.setScene({get pendingPresentationDuration(){return remaining;},update(){},setSelection(){}});
    h.override("render",h.render);h.override("updateActionPanel",h.updateActionPanel);
    for(const name of["applyClientResourceSettings","updateFieldMusic","fitClientStage","bindPage"])h.override(name,()=>{});
    const clock=h.context.ensureDuelPresentationClock();if(paused)clock.setPaused(true);
    const finished={...copy(h.S.duel),revision:h.S.duel.revision+1,status:"finished",winner:"opponent",prompt:null};
    h.override("api",async(path,method)=>{assert.equal(path,"/api/duels/room-A/surrender");assert.equal(method,"POST");return finished;});
    await h.context.surrender();
    assert.equal(clock.paused,false);assert.equal(h.S.duel.status,"finished");assert.equal(h.node("#duel-result").innerHTML,"");
    const pending=[...h.timers.entries()].find(([,timer])=>timer.delay===50);assert.ok(pending,"terminal render must arm a callback after stopDuelPoll clears old timers");
    remaining=0;h.timers.delete(pending[0]);await pending[1].fn();
    assert.match(h.node("#duel-result").innerHTML,/native-result/);assert.match(h.node("#duel-result").innerHTML,/DEFEAT/);assert.match(h.node("#duel-result").innerHTML,/返回首页/);
    h.S.route="home";h.stopDuelPoll();h.context.disposeDuelPresentationClock();
  }
});

test("native surrender: real authenticated API rejects a response belonging to an old account or login epoch",async()=>{
  for(const change of["account","epoch"]){
    const h=harness(),response=deferred();humanDuel(h,{actions:[]});
    const finished={...copy(h.S.duel),revision:2,status:"finished",prompt:null};
    h.context.fetch=()=>response.promise;
    const work=h.context.surrender();h.S.accountEpoch++;
    if(change==="account")h.S.user={id:"B",username:"B"};
    const replacement={...copy(h.S.duel),id:"replacement"};h.S.duel=replacement;const epoch=h.S.duelEpoch;
    response.resolve({ok:true,json:async()=>finished});await assert.rejects(work,{name:"AbortError"});
    assert.equal(h.S.duel,replacement);assert.equal(h.S.duel.status,"playing");assert.equal(h.S.duelEpoch,epoch);assert.equal(h.node("#duel-result").innerHTML,"");
    h.S.route="home";h.stopDuelPoll();
  }
});

test("native confirmation blocks HTTP across a newer prompt, retains its hidden list, and releases only on Finish",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:13,caption:'选择',title:'是否确认？',actions:[{id:'yes',kind:'yes',label:'确认'}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:3,prompt:null};});
  h.override('playDuelSound',()=>{});h.override('layoutCurrentDuelPopup',()=>{});
  h.S.duelConfirmEvent={id:12,type:'confirm',count:4,cards:[0,1,2,3].map(sequence=>({card:nativeCard(0,1,sequence)}))};
  assert.equal(h.duelPresentationBusy(),true);assert.match(h.actionPanel(),/确认卡片：\[4\]张。/);assert.match(h.actionPanel(),/data-finish-confirmation>结束</);assert.doesNotMatch(h.actionPanel(),/data-submit-actions|data-cancel-actions|重选/);
  await h.chooseDuelAction('yes');assert.equal(calls.length,0);
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'new-prompt'}});
  assert.equal(h.S.duelConfirmEvent.id,12);h.updateActionPanel();assert.equal(h.node('#action-panel').hidden,false);assert.equal(h.node('#action-panel').dataset.mode,'selection');
  h.bindDuelActions();await h.node('[data-view-field]').click();assert.equal(h.S.popupFieldHidden,true);assert.match(h.actionPanel(),/data-return-selection/);assert.doesNotMatch(h.actionPanel(),/data-finish-confirmation/);
  await h.node('[data-return-selection]').click();assert.equal(h.S.popupFieldHidden,false);assert.equal(h.S.duelConfirmEvent.id,12);
  await h.node('[data-finish-confirmation]').click();assert.equal(h.S.duelConfirmEvent,null);assert.equal(h.duelPresentationBusy(),false);
  await h.chooseDuelAction('yes');assert.deepEqual(calls,[{prompt_id:'new-prompt',action_ids:['yes']}]);
});

test("ordinary human duels expose pause and speed, and paused input cannot submit",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:13,actions:[{id:'yes',kind:'yes',label:'确认'}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.override('applyClientResourceSettings',()=>{});
  h.toggleDuelPresentationPaused();assert.equal(h.duelPresentationBusy(),true);await h.chooseDuelAction('yes');assert.equal(calls.length,0);
  h.toggleDuelPresentationPaused();assert.equal(h.duelPresentationBusy(),false);
  h.toggleDuelPresentationSpeed();h.toggleDuelPresentationSpeed();await h.chooseDuelAction('yes');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['yes']}]);
});

test("a pile action picker can slide out without discarding its local card choice or replying",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:11,actions:[0,1].map(sequence=>({id:`special-${sequence}`,kind:'special',label:'特殊召唤',card:nativeCard(0,64,sequence)}))});
  h.S.contextRef={player:0,zone:'extra'};h.S.contextActions=['special-0','special-1'];h.openDuelContextChoice('special');h.chooseDuelAction('special-1');
  h.override('api',async()=>{calls.push('unexpected');});h.override('layoutCurrentDuelPopup',()=>{});
  h.bindDuelActions();await h.node('[data-view-field]').click();assert.equal(h.S.popupFieldHidden,true);assert.match(h.actionPanel(),/data-return-selection/);assert.doesNotMatch(h.actionPanel(),/data-action-id|data-submit-actions/);
  h.updateActionPanel();assert.equal(h.node('#action-panel').dataset.mode,'field');assert.equal(calls.length,0);
  await h.node('[data-return-selection]').click();assert.deepEqual(copy(h.S.choices),['special-1']);assert.match(h.actionPanel(),/data-action-id="special-1" class="selected"/);
});

test("closing the current native phase is local and never responds to the engine",async()=>{
  const h=harness(),calls=[],closed=[];humanDuel(h,{kind:11,actions:[{id:'end',kind:'end',label:'结束回合'}]});
  h.S.actionOpen=true;h.node('#action-panel').dataset.nativePrompt='phase';
  const current=h.node('current-phase');h.queryLists.set('[data-close-duel-phase]',[current]);
  h.override('api',async()=>{calls.push('unexpected');});h.override('animateDuelPopupClose',panel=>{closed.push(panel);return true;});
  h.override('layoutCurrentDuelPopup',()=>{});h.override('updateActionPanel',h.updateActionPanel);
  h.bindDuelActions();await current.click();
  assert.equal(calls.length,0);assert.equal(closed.length,1);assert.equal(h.S.actionOpen,false);assert.equal(h.S.duel.prompt.id,'human-p1');assert.equal(h.node('#action-panel').hidden,true);
});

test("native target snapshots follow moved identities and an empty snapshot clears stale events",()=>{
  const h=harness(),seen=[];humanDuel(h,{kind:16,actions:[]});
  const old={player:0,location:4,sequence:0},moved={player:0,location:16,sequence:1};
  h.S.duel.events=[{id:1,type:'targets',targets:[old]}];
  h.override('layoutDuelPopup',(_panel,_host,options)=>seen.push(copy(options.targets)));
  h.S.duel.target_refs=[moved];h.context.layoutCurrentDuelPopup();
  h.S.duel.target_refs=[];h.context.layoutCurrentDuelPopup();
  delete h.S.duel.target_refs;h.context.layoutCurrentDuelPopup();
  assert.deepEqual(seen,[[moved],[],[old]]);
});

test('duel HUD uses saved field styling on mount and settings refresh, with 3D off restoring classic',()=>{
  const h=harness(),one=h.node('duel-one'),two=h.node('duel-two');
  h.queryLists.set('.native-duel',[one,two]);
  humanDuel(h);
  for(const [scene,enabled,expected] of [['classic',true,'classic'],['duel-city',true,'duel-city'],['battle-academy',true,'battle-academy'],['ancient-egypt',false,'classic']]) {
    h.S.preferences={client_settings:{scene_id:scene,scene_3d:enabled}};
    assert.match(h.context.duelPage(),new RegExp('data-duel-ui-scene="'+expected+'"'));
    h.applyClientResourceSettings();
    assert.equal(one.dataset.duelUiScene,expected);
    assert.equal(two.dataset.duelUiScene,expected);
  }
});

test('theme field routing stays consistent across HUD and popup without rewriting saved court choices',()=>{
  const h=harness(),duel=h.node('theme-duel'),seen=[];
  h.queryLists.set('.native-duel',[duel]);
  humanDuel(h,{kind:16,actions:[]});
  h.override('layoutDuelPopup',(_panel,_host,options)=>seen.push(options.scene));
  for(const [theme,raw,enabled,expected] of [
    ['light','theme-default',true,'light-court'],
    ['classic','theme-default',true,'duel-city'],
    ['light','ancient-egypt',true,'ancient-egypt'],
    ['classic','light-court',true,'duel-city'],
    ['light','light-court',true,'light-court'],
    ['light','light-court',false,'classic'],
  ]) {
    h.S.theme=theme;
    h.S.preferences={theme,client_settings:{scene_id:raw,scene_3d:enabled}};
    assert.match(h.context.duelPage(),new RegExp('data-duel-ui-scene="'+expected+'"'));
    h.applyClientResourceSettings();h.context.layoutCurrentDuelPopup();
    assert.equal(duel.dataset.duelUiScene,expected);
    assert.equal(seen.at(-1),expected);
    assert.equal(h.S.preferences.client_settings.scene_id,raw);
  }
});


test("presentation card callbacks follow visible play and respect auto-info while clicks remain available",async()=>{
  const h=harness();editorFixture(h);humanDuel(h);h.override("inspectSceneCard",h.inspectSceneCard);let callbacks;
  h.context.__loadScene=async()=>({mountDuelScene(_host,options){callbacks=options;return {update(){},setSelection(){},refreshLayout(){}};}});
  h.node("#duel-scene").clientWidth=1280;h.node("#duel-scene").clientHeight=720;
  await h.mountScene();
  await h.inspectSceneCard(BASE_CARD,false);assert.equal(h.S.duelInspector.code,BASE_CARD);
  callbacks.onPresentationCard({card:{code:OTHER_CARD},at:{player:1,location:4,sequence:0},event:{type:'chain'}});
  await flushMicrotasks();assert.equal(h.S.duelInspector.code,OTHER_CARD);
  callbacks.onPresentationCard({card:{code:0},event:{type:'draw'}});await flushMicrotasks();assert.equal(h.S.duelInspector.code,OTHER_CARD);
  h.S.preferences.client_settings={DuelAutoInfo:false};
  callbacks.onPresentationCard({card:{code:BASE_CARD},event:{type:'summon'}});await flushMicrotasks();assert.equal(h.S.duelInspector.code,OTHER_CARD);
  await h.inspectSceneCard(BASE_CARD,false);assert.equal(h.S.duelInspector.code,BASE_CARD);
  h.S.route='home';callbacks.onPresentationCard({card:{code:OTHER_CARD},event:{type:'chain'}});await flushMicrotasks();assert.equal(h.S.duelInspector.code,BASE_CARD);
});

test("classic and disabled-motion auto info consumes new public cards once without overriding later clicks",async()=>{
  for(const options of [{scene_3d:false},{animations:false}]) {
    const h=harness();editorFixture(h);humanDuel(h);h.override('inspectSceneCard',h.inspectSceneCard);h.S.options=options;
    h.S.duel.events=[{id:1,type:'summon',card:{code:BASE_CARD}},{id:2,type:'chain',card:{code:OTHER_CARD}},{id:3,type:'draw',cards:[{code:0}]}];
    h.context.followDuelSituation();await flushMicrotasks();assert.equal(h.S.duelInspector.code,OTHER_CARD);
    await h.inspectSceneCard(BASE_CARD,false);h.context.followDuelSituation();await flushMicrotasks();assert.equal(h.S.duelInspector.code,BASE_CARD);
    h.S.duel.events.push({id:4,type:'chain_negated',card:{code:OTHER_CARD}});h.context.followDuelSituation();await flushMicrotasks();assert.equal(h.S.duelInspector.code,OTHER_CARD);
  }
});

test("animated auto info waits for scene callbacks and opposing AI prompts never enter the interactive scene view",()=>{
  const h=harness();humanDuel(h);h.S.duel.events=[{id:1,type:'chain',card:{code:OTHER_CARD}}];
  h.context.followDuelSituation();assert.equal(h.S.duelInspector,null);
  h.S.duel.mode='ai-vs-ai';h.S.duel.players[0].ai=true;h.S.duel.prompt.player='ai-A';h.S.duel.selected_cards=[nativeCard(1,2,0)];
  const scene=h.context.duelSceneView();assert.equal(scene.prompt,null);assert.deepEqual(copy(scene.selected_cards),[]);
  assert.equal(h.S.duel.prompt.player,'ai-A');assert.equal(h.S.duel.selected_cards.length,1);
  h.S.duel.prompt.player='A';assert.equal(h.context.duelSceneView(),h.S.duel);
});
