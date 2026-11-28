import test from "node:test";
import {createAccountPreferenceWriter} from "../../../clients/web/account-preferences.js";
import {assert,deferred,copy,harness,flushMicrotasks,localConfig} from "./helpers/client-harness.mjs";


test("queued preferences preserve newer choices and roll failed optimistic writes back to the last server result",async()=>{
  let owner="A",saved={deck_display_order:"construction",card_history:[10]};const calls=[],replies=[deferred(),deferred()];
  const write=createAccountPreferenceWriter({account:()=>owner,snapshot:()=>saved,commit:value=>saved=value,send:patch=>{const reply=replies[calls.length];calls.push(patch);return reply.promise;}});
  const first=write({card_history:[20,10]},{optimistic:true}),second=write({card_history:[30,20,10]},{optimistic:true});
  assert.deepEqual(saved.card_history,[30,20,10]);await flushMicrotasks();assert.equal(calls.length,1);
  replies[0].resolve({deck_display_order:"construction",card_history:[20,10]});await first;await flushMicrotasks();assert.equal(calls.length,2);
  assert.deepEqual(saved.card_history,[30,20,10]);replies[1].reject(new Error("offline"));await assert.rejects(second,/offline/);
  assert.deepEqual(saved.card_history,[20,10]);
});

test("background uploads, preference changes and deletion share one ordered account queue",async()=>{
  let saved={theme:"light",custom_background:null};const calls=[],upload=deferred(),ordinary=deferred(),remove=deferred();
  const write=createAccountPreferenceWriter({account:()=>"A",snapshot:()=>saved,commit:value=>saved=value,
    send:patch=>{calls.push("prefs");return ordinary.promise;}});
  const first=write({}, {partial:true,request:()=>{calls.push("upload");return upload.promise;}});
  const next=write({theme:"classic"});
  const last=write({custom_background:null}, {partial:true,request:()=>{calls.push("delete");return remove.promise;}});
  await flushMicrotasks();assert.deepEqual(calls,["upload"]);
  upload.resolve({custom_background:{url:"/private/background?v=1"}});await first;await flushMicrotasks();assert.deepEqual(calls,["upload","prefs"]);
  ordinary.resolve({theme:"classic",custom_background:{url:"/private/background?v=1"}});await next;await flushMicrotasks();assert.deepEqual(calls,["upload","prefs","delete"]);
  remove.resolve({custom_background:null});await last;assert.deepEqual(saved,{theme:"classic",custom_background:null});
});

test("a previous login cannot send queued mutations or commit late background metadata",async()=>{
  let owner="A",saved={theme:"light"};const reply=deferred(),calls=[];
  const write=createAccountPreferenceWriter({account:()=>owner,snapshot:()=>saved,commit:value=>saved=value,send:patch=>{calls.push(patch);return reply.promise;}});
  const first=write({theme:"classic"}),second=write({card_history:[123]});await flushMicrotasks();
  owner="B";saved={theme:"light",card_history:[999]};reply.resolve({theme:"classic"});
  await assert.rejects(first,error=>error.name==="AbortError");await assert.rejects(second,error=>error.name==="AbortError");
  assert.equal(calls.length,1);assert.deepEqual(saved,{theme:"light",card_history:[999]});
});

test("a fresh browser restores deck, selected profile, settings, battle rules and custom background from the server",async()=>{
  const h=harness();h.S.decks=[{id:"first"},{id:"server-deck"}];h.S.profiles=[{id:"default"},{id:"server-profile"}];
  const preferences={theme:"classic",current_deck_id:"server-deck",current_profile_id:"server-profile",battle_profile_a_id:"default",deck_display_order:"type-rarity",
    card_history:[123,456],battle_mode:"ai",battle_settings:{lp:6000,no_shuffle:true},cpu_opponent_id:"cpu-opponent",cpu_deck_id:"first",
    custom_background:{url:"/api/preferences/background?version=server"},client_settings:{BgmVol:.25}};
  const calls=[];h.override("api",async(path,method,body)=>{calls.push({path,method,body});return preferences;});
  await h.loadPreferences();assert.deepEqual(calls,[{path:"/api/preferences",method:undefined,body:undefined}]);
  assert.equal(h.S.theme,"classic");assert.equal(h.S.selectedDeck,"server-deck");assert.equal(h.S.profileId,"server-profile");
  assert.equal(h.S.battleMode,"player-ai");assert.equal(h.S.battleSettings.lp,6000);assert.equal(h.S.cpuOpponentId,"cpu-opponent");assert.equal(h.S.cpuCustomDeckId,"first");
  assert.equal(h.storage.size,0);assert.equal(h.S.preferences.custom_background.url,preferences.custom_background.url);
});

test("blocked browser storage cannot prevent ordinary account setting saves or validate untouched AI configuration",async()=>{
  const h=harness();h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A"};h.nativeSettingsPage();
  const draft=h.S.nativeSettings;draft.values.BgmVol=.25;draft.ai.extra_body="broken legacy JSON";draft.originalAi.extra_body="broken legacy JSON";
  h.context.localStorage.setItem=()=>{throw new Error("storage blocked");};const calls=[];
  h.override("api",async(path,method,body)=>{calls.push(copy({path,method,body}));return{...h.S.preferences,...body};});
  assert.equal(await h.saveNativeSettings(),true);assert.equal(draft.isDirty(),false);assert.equal(h.S.preferences.client_settings.BgmVol,.25);
  assert.deepEqual(calls,[{path:"/api/preferences",method:"PUT",body:{client_settings:{BgmVol:.25},theme:"light",display_name:"A"}}]);
});

test("an AI connection storage error preserves its dirty draft after ordinary account preferences are saved",async()=>{
  const h=harness();h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A"};h.nativeSettingsPage();
  const draft=h.S.nativeSettings;draft.values.BgmVol=.25;draft.ai={...draft.ai,...localConfig(),remember_credentials:true};
  h.context.localStorage.setItem=()=>{throw new Error("storage blocked");};h.override("api",async(_path,_method,body)=>({...h.S.preferences,...body}));
  assert.equal(await h.saveNativeSettings(),false);assert.equal(h.S.preferences.client_settings.BgmVol,.25);assert.equal(draft.original.BgmVol,.25);assert.equal(draft.isDirty(),true);
  assert.match(h.messages.at(-1),/账号设置已保存/);
});

test("battle reset remains a draft until applied and persisted, so cancel retains saved rules",async()=>{
  const h=harness();h.S.battleSettings={lp:6000,starting_hand:4,draw_count:2,no_shuffle:true,master_rule:4};
  h.context.battleSettingsDialog();await h.node("[data-battle-default]").click();await h.node("[data-battle-cancel]").click();
  assert.equal(h.S.battleSettings.lp,6000);h.context.battleSettingsDialog();
  for(const [key,value] of Object.entries({lp:12000,"starting_hand":5,"draw_count":1}))h.node(`#battle-${key}`).value=String(value);
  h.node("#battle-rule").value="5";h.node("#battle-no-shuffle").checked=false;
  const calls=[];h.override("api",async(path,method,body)=>{calls.push(copy({path,method,body}));return{...h.S.preferences,...body};});
  await h.node("[data-battle-save]").click();assert.equal(h.S.battleSettings.lp,12000);
  assert.equal(calls[0].path,"/api/preferences");assert.equal(calls[0].body.battle_settings.lp,12000);
});

function backgroundReader(h) {
  const readers=[];
  h.context.FileReader=class {
    constructor(){readers.push(this);}
    readAsDataURL(){this.result="data:image/png;base64,test-image";}
  };
  const input=h.node("element:input");input.files=[{size:10}];
  return {input,readers};
}

test("late file reads and uploaded background responses cannot mutate another account",async()=>{
  for(const switchedBeforeRequest of [true,false]) {
    const h=harness(),{input,readers}=backgroundReader(h),reply=deferred(),calls=[];let refreshes=0;
    h.override("applyClientResourceSettings",()=>refreshes++);
    h.override("api",(path,method,body)=>{calls.push(copy({path,method,body}));return reply.promise;});
    await h.context.nativeSettingsData("import-background");await input.dispatch("change");
    if(switchedBeforeRequest)h.switchAccount("B");
    const work=readers[0].onload();await flushMicrotasks();
    if(!switchedBeforeRequest)h.switchAccount("B");
    h.S.preferences={theme:"light",custom_background:{url:"/account-B"}};
    reply.resolve({custom_background:{url:"/account-A"}});await work;
    assert.equal(calls.length,switchedBeforeRequest?0:1);assert.equal(refreshes,0);
    assert.equal(h.S.preferences.custom_background.url,"/account-B");
  }
});

test("background requests use the same account queue as settings and refresh only acknowledged results",async()=>{
  const h=harness(),{input,readers}=backgroundReader(h),upload=deferred(),prefs=deferred(),remove=deferred(),calls=[];let refreshes=0;
  h.S.preferences={theme:"light",display_name:"A",custom_background:null};h.S.route="settings";h.S.duel=null;
  h.override("applyClientResourceSettings",()=>refreshes++);
  h.override("api",(path,method,body)=>{calls.push(copy({path,method,body}));return path==="/api/preferences"?prefs.promise:method==="PUT"?upload.promise:remove.promise;});
  await h.context.nativeSettingsData("import-background");await input.dispatch("change");
  const uploading=readers[0].onload();h.nativeSettingsPage();h.S.nativeSettings.values.BgmVol=.25;const saving=h.saveNativeSettings();
  const deleting=h.context.nativeSettingsData("clear-background");await flushMicrotasks();
  assert.deepEqual(calls.map(call=>[call.path,call.method]),[["/api/preferences/background","PUT"]]);
  upload.resolve({custom_background:{url:"/uploaded"}});await uploading;await flushMicrotasks();
  assert.equal(calls[1].path,"/api/preferences");prefs.resolve({theme:"light",display_name:"A",client_settings:{BgmVol:.25},custom_background:{url:"/uploaded"}});
  await saving;await flushMicrotasks();assert.equal(calls[2].method,"DELETE");remove.resolve({custom_background:null});await deleting;
  assert.equal(h.S.preferences.custom_background,null);assert.equal(h.S.preferences.client_settings.BgmVol,.25);assert.equal(refreshes,3);
  assert.equal(h.storage.size,0);assert.equal(calls[0].body.data_url,readers[0].result);
});
