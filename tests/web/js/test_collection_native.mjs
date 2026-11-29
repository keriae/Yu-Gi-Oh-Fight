import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {nativeAppearanceDescriptor} from "../../../clients/web/duel-appearance.js";
const api=await import("../../../clients/web/collection-native.js");
const {normalizeCollectionCatalog,findNativeAppearanceItem,createNativeCollectionState,ensureNativeAppearanceDraft,nativeAppearanceChanges,nativeAppearanceDirty,buildNativeAppearancePayload,nativeAppearanceScope,nativeAppearanceOptions,nativeAppearanceValueName,filterCollectionItems,renderNativeCollection,renderNativeAppearanceReview,nativeCollectionGeometry,mountNativeCollection}=api;
const catalog=normalizeCollectionCatalog({items:[
  {category:"avatar",id:1010001,name:"头像一",path:"assets/a.png"},{category:"avatar",id:1010002,name:"头像二",path:"assets/b.png"},
  {category:"sleeve",id:1070001,name:"卡套一",path:"assets/s.png"},{category:"sleeve",id:1070002,name:"卡套二",path:"assets/s2.png"},
  {category:"field",id:1090001,name:"场地一",path:"assets/f.png"},
  {category:"mate",id:1000001,name:"救援兔",path:"assets/r.png"},{category:"mate",id:1000002,name:"仪式供品",path:"assets/t.png"},
  {category:"case",id:1080001,name:"卡盒一",path:"assets/c.png"},{category:"case",id:1080002,name:"卡盒二",path:"assets/c2.png"},
  {category:"wallpaper",id:1130001,name:"壁纸一",path:"assets/w.png"},
]});
const animations=[{id:"1",name:"青眼白龙",animation:"BlueEyes",image:"/assets/blue.png"},{id:"2",name:"黑魔导",animation:"DarkMagician",image:"/assets/dark.png"}];
const state=(preferences={})=>createNativeCollectionState({catalog,route:"appearance",preferences,animations});
const pending=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return{promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};

test("catalog normalizes native aliases, keeps numeric order and excludes unavailable resources",()=>{
  const c=normalizeCollectionCatalog({categories:[{id:"avatar",items:[{id:2,name:"<script>",image:"https://outside/a"},{id:1,name:"",image:"//outside/b"},{id:3,notReady:1},{id:"x"},{id:4,available:false}]}]});
  assert.deepEqual(c.categories.face.map(i=>i.id),["1","2"]);assert.equal(c.defaults.face,"1");assert.equal(c.categories.face[0].image,"");assert.equal(c.categories.face[1].image,"");
});
const unavailableSleeve = {category:"sleeve",id:1075007,name:"尚未提供的卡套",image:"/black-placeholder.png",
  preview:"/black-placeholder-preview.png",preview_unavailable:true,
  preview_unavailable_reason:"原生卡套图像尚未提供，暂不能预览或选用。"};
const unavailableCatalog = normalizeCollectionCatalog({items:[
  ...Object.values(catalog.categories).flat(),unavailableSleeve,
]});
test("unready sleeves stay in the directory with an explanation and cannot be selected",async()=>{
  const ui=dom("light"),s=createNativeCollectionState({catalog:unavailableCatalog,route:"appearance"}),saved=[];
  const c=mount(ui,{catalog:unavailableCatalog,state:s,onSave:patch=>{saved.push(patch);return true;}});
  await c.ready;
  const unready=ui.node('[data-cn-item="1075007"]');
  assert.ok(unready);assert.equal(unready.disabled,true);
  assert.match(unready.attributes.title,/资源未就绪.*图像尚未提供/);
  assert.match(ui.root.innerHTML,/资源未就绪/);
  assert.doesNotMatch(ui.root.innerHTML,/black-placeholder/);
  ui.click('[data-cn-item="1075007"]');
  assert.equal(s.draft.values.protector,"1070001");
  assert.equal(c.dirty(),false);
  s.draft.values.protector="1075007";
  assert.equal(await c.save(),false,"a restored or programmatic unsaved choice also cannot apply a placeholder");
  assert.equal(saved.length,0);
  assert.match(s.saveError,/资源未就绪/);
  c.dispose();
});
test("saved unready sleeves keep their ID, explain the preview and permit unrelated sparse saves",async()=>{
  for(const theme of["classic","light"]){
    const ui=dom(theme),saved=[],s=createNativeCollectionState({catalog:unavailableCatalog,route:"appearance",
      preferences:{appearance_slots:{Duel:{"0":{protector:"1075007"}}}}});
    let loads=0;
    const c=mount(ui,{catalog:unavailableCatalog,state:s,loadAppearance:()=>{loads++;return{ready:Promise.resolve(true),dispose(){}};},
      onSave:patch=>{saved.push(patch);return true;}});
    assert.equal(await c.ready,false);
    assert.equal(loads,0);
    assert.equal(s.draft.values.protector,"1075007");
    assert.equal(ui.node('[data-cn-preview-status]').hidden,false);
    assert.match(ui.node('[data-cn-preview-status]').textContent,/资源未就绪.*图像尚未提供/);
    assert.doesNotMatch(ui.root.innerHTML,/black-placeholder/);
    s.draft.values.player_name="更新玩家名称";
    assert.equal(await c.save(),true);
    assert.deepEqual(saved,[{player_names:{Duel:{"0":"更新玩家名称"}}}]);
    assert.equal(s.preferences.appearance_slots.Duel["0"].protector,"1075007");
    ui.click('[data-cn-item="1070002"]');await flush();
    assert.equal(s.draft.values.protector,"1070002");
    assert.equal(await c.save(),true);
    assert.deepEqual(saved[1],{appearance_slots:{Duel:{"0":{protector:"1070002"}}}});
    c.dispose();
  }
});
const premiumSource={categories:[{id:"mate",items:[
  {id:"1003002",name:"普通伙伴二",image:"/mate/second.png"},
  {id:"1003001",name:"普通伙伴一",image:"/mate/first.png"},
],variants:[{id:"1003101",name:"高级伙伴一",image:"/mate/premium.png",model:"/mate/premium-model.json",model_textures:{"native.png":"/mate/premium-texture.png"},premium_variant:true,premium_base_id:1003001}]}],defaults:{mate:"1003002"}};
test("public mate forms resolve saved premium IDs without changing the native ordinary directory order",()=>{
  const c=normalizeCollectionCatalog(premiumSource),premium=findNativeAppearanceItem(c,"mate",1003101);
  assert.deepEqual(c.categories.mate.map(item=>item.id),["1003002","1003001"]);
  assert.deepEqual(c.variants.mate.map(item=>item.id),["1003101"]);
  assert.equal(findNativeAppearanceItem(premiumSource,"mate","1003101"),premiumSource.categories[0].variants[0]);
  assert.equal(premium.model,"/mate/premium-model.json");assert.deepEqual(premium.model_textures,{"native.png":"/mate/premium-texture.png"});
  const sceneForm=nativeAppearanceDescriptor({mate:premium},"mate","far");
  assert.equal(sceneForm.id,"1003101");assert.equal(sceneForm.model,"/mate/premium-model.json");assert.equal(sceneForm.premium_base_id,1003001);assert.equal(sceneForm.model_textures["native.png"],"/mate/premium-texture.png");
  assert.deepEqual(nativeAppearanceOptions(c,"mate").map(item=>item.id),["0","1003002","1003001"]);
  assert.equal(nativeAppearanceValueName(c,"mate","1003101"),"高级伙伴一（1003101）");
  const s=createNativeCollectionState({catalog:c,state:{mateId:"1003101"}}),html=renderNativeCollection(s,c);
  assert.match(html,/高级伙伴一/);assert.equal((html.match(/data-cn-item=/g)||[]).length,2);assert.doesNotMatch(html,/data-cn-item="1003101"/);
});
test("flat manifests separate valid premium forms and do not hide ordinary mates with invalid premium metadata",()=>{
  const c=normalizeCollectionCatalog({items:[
    {category:"mate",id:1003002,name:"普通二"},
    {category:"mate",id:1003101,name:"高级",premium_variant:true,premium_base_id:1003001},
    {category:"mate",id:1003001,name:"普通一",premium_variant:true,premium_base_id:"1003002"},
    {category:"mate",id:1003102,name:"未安装高级",premium_variant:true,premium_base_id:1003002,notReady:true},
  ]});
  assert.deepEqual(c.categories.mate.map(item=>item.id),["1003002","1003001"]);assert.deepEqual(c.variants.mate.map(item=>item.id),["1003101"]);
  assert.equal(c.categories.mate[1].premium_variant,undefined);assert.equal(findNativeAppearanceItem(c,"mate",1003102),undefined);
});
test("Duel always edits personal cosmetics while watching and replaying retain both sides",()=>{
  const prefs={appearance:{face:"1010001",protector:"1070002"},appearance_slots:{Duel:{"0":{protector:"1070001"},"1":{face:"1010002"}},Watch:{"1":{face:"1010002"}}},player_names:{Watch:{"1":"乙"}},appearance_global:{wallpaper:"1130001"},client_settings:{WatchVoice:"1"}};
  for(const condition of["Duel","Watch","Replay"])for(const player of[0,1]){
    const s=createNativeCollectionState({catalog,route:"appearance",preferences:prefs,state:{condition,player}});
    assert.equal(s.player,condition==="Duel"?0:player);
    assert.equal(s.draft.values.face,condition==="Duel"?"1010001":condition==="Watch"&&player===1?"1010002":"");assert.equal(s.draft.values.protector,condition==="Duel"?"1070001":"");assert.equal(s.draft.values.wallpaper,"1130001");assert.equal(s.draft.voice,condition==="Watch");assert.equal(s.draft.values.player_name,condition==="Watch"&&player===1?"乙":"");assert.equal(s.draft.values.case,undefined);
    const html=renderNativeCollection(s,catalog);
    if(condition==="Duel") {
      assert.match(html,/<span class="cn-scope-self">我的装扮<\/span>/);
      assert.doesNotMatch(html,/data-cn-player=/);
      s.draft.values.face="1010002";
      assert.deepEqual(buildNativeAppearancePayload(s),{appearance_slots:{Duel:{"0":{face:"1010002"}}}});
      assert.deepEqual(s.preferences.appearance_slots.Duel["1"],prefs.appearance_slots.Duel["1"]);
    } else {
      assert.match(html,/data-cn-player="0">玩家 1/);
      assert.match(html,/data-cn-player="1">玩家 2/);
    }
  }
});
test("sync updates personal Duel cosmetics and the selected viewing side without touching other slots",()=>{
  const s=createNativeCollectionState({catalog,route:"appearance",state:{condition:"Watch",player:1}});s.sync=true;s.draft.values.face="1010002";s.draft.values.player_name="新名称";
  const p=buildNativeAppearancePayload(s);assert.deepEqual(Object.keys(p.appearance_slots),["Duel","Watch","Replay"]);
  for(const condition of["Duel","Watch","Replay"]){const player=condition==="Duel"?"0":"1";assert.deepEqual(p.appearance_slots[condition],{[player]:{face:"1010002"}});assert.deepEqual(p.player_names[condition],{[player]:"新名称"});}
  assert.equal(nativeAppearanceScope(s),"对战 · 我的装扮；观战、回放 · 玩家 2");
  assert.equal(p.appearance,undefined);assert.equal(p.appearance_global,undefined);
});
test("voice follows the condition for all players while wallpaper and override stay global",()=>{
  const s=state();s.draft.voice=true;s.draft.values.wallpaper="0";s.draft.override=true;
  assert.deepEqual(buildNativeAppearancePayload(s),{client_settings:{DuelVoice:true},appearance_global:{wallpaper:"0",override_deck_appearance:true}});
  s.sync=true;assert.deepEqual(buildNativeAppearancePayload(s).client_settings,{DuelVoice:true,WatchVoice:true,ReplayVoice:true});assert.match(nativeAppearanceScope(s,"voice"),/全部玩家/);assert.equal(nativeAppearanceScope(s,"wallpaper"),"全局菜单壁纸");
});
test("case selection never enters the draft or preferences payload",()=>{
  const s=state();s.caseId="1080002";assert.equal(nativeAppearanceDirty(s),false);assert.deepEqual(buildNativeAppearancePayload(s),{});s.draft.values.case="1080002";assert.equal(nativeAppearanceDirty(s),false);
});
test("profile appearance uses its own nine categories and ignores account slots and global controls",()=>{
  const s=createNativeCollectionState({catalog,preferences:{appearance:{face:"1010001",case:"1080002"},appearance_slots:{Watch:{"1":{face:"1010002"}}},appearance_global:{wallpaper:"1130001"},client_settings:{WatchVoice:true}},state:{profile:{id:"ai-one",name:"搭档 <一>"},route:"appearance",condition:"Watch",player:1,category:"wallpaper",sync:true}});
  assert.equal(s.category,"face");assert.equal(s.draft.values.face,"1010001");assert.equal(s.draft.values.case,"1080002");
  assert.equal(s.draft.values.wallpaper,undefined);assert.equal(s.draft.values.player_name,undefined);assert.equal(s.draft.voice,undefined);assert.equal(s.draft.override,undefined);
  const html=renderNativeCollection(s,catalog);
  assert.match(html,/data-cn-profile="ai-one"/);assert.match(html,/选择装扮并应用，随后保存设置/);
  assert.equal((html.match(/data-cn-category-choice=/g)||[]).length,9);
  assert.doesNotMatch(html,/data-cn-route=|data-cn-condition=|data-cn-player=|data-cn-category-choice="(wallpaper|player_name)"|data-cn-action="(sync|override|voice)"/);
  s.draft.values.case="1080001";s.draft.values.face="1010002";s.draft.values.wallpaper="0";s.draft.voice=true;s.draft.override=true;
  assert.deepEqual(buildNativeAppearancePayload(s),{appearance:{face:"1010002",case:"1080001"}});
  assert.equal(nativeAppearanceScope(s,"case"),"分身 · 搭档 <一>");
  const review=renderNativeAppearanceReview(s,catalog);
  assert.match(review,/卡盒.*分身 · 搭档 &lt;一&gt;/);assert.match(review,/卡盒二（1080002）/);assert.match(review,/卡盒一（1080001）/);
  assert.doesNotMatch(review,/对战、观战、回放|全局菜单壁纸/);
});
test("native special choices keep none and same semantics without inventing random items",()=>{
  assert.equal(nativeAppearanceOptions(catalog,"mate")[0].id,"0");assert.deepEqual(nativeAppearanceOptions(catalog,"stand").map(i=>i.id),["0","8888"]);assert.deepEqual(nativeAppearanceOptions(catalog,"grave").map(i=>i.id),["8888"]);assert.equal(nativeAppearanceOptions(catalog,"character").some(i=>i.id==="0"),false);assert.equal(nativeAppearanceOptions(catalog,"field").some(i=>i.id==="9999"),false);assert.equal(nativeAppearanceValueName(catalog,"grave","8888"),"与场地一致");
});
test("search trims and matches names or IDs while retaining the selected preview outside results",()=>{
  assert.equal(filterCollectionItems(catalog.categories.mate," 1000002 ")[0].name,"仪式供品");assert.equal(filterCollectionItems([{id:"3",name:"ABC",description:"hidden"}],"abc").length,1);assert.equal(filterCollectionItems([{id:"3",name:"ABC",description:"hidden"}],"hidden").length,0);
  const s=createNativeCollectionState({catalog});s.queries.collection="仪式";const html=renderNativeCollection(s,catalog);assert.match(html,/救援兔/);assert.match(html,/筛选外/);assert.equal((html.match(/data-cn-item=/g)||[]).length,1);
});
test("appearance review escapes player names and names the actual old and new scopes",()=>{
  const s=state();s.draft.values.player_name='<img src=x onerror="x">';s.draft.values.face="1010002";s.sync=true;
  const html=renderNativeAppearanceReview(s,catalog),plain=html.replace(/<[^>]*>/g,"");assert.match(plain,/已应用：头像一（1010001）/);assert.match(plain,/待应用：头像二（1010002）/);assert.match(html,/对战 · 我的装扮；观战、回放 · 玩家 1/);assert.match(html,/&lt;img/);assert.equal(html.includes('<img src=x'),false);
});
test("native geometry fits mate and animation stages and keeps native column sizing at desktop widths",()=>{
  for(const [w,h]of[[1232,504],[1856,828],[2496,1148]])for(const route of["collection","animations","appearance"]){
    const g=nativeCollectionGeometry(w,h,{route,compact:w<1600});assert.equal(g.top,route==="appearance"?136:76);assert.equal(g.gap,w<1600?16:24);assert.ok(g.leftW+g.rightW+g.side+g.gap*(route==="appearance"?2:1)<=w+.001);assert.ok(g.cellW>0);assert.ok(g.columns>=2);assert.ok(g.stage.x>=0);assert.ok(g.stage.x+g.stage.width<=g.rightW);assert.ok(g.stage.y+g.stage.height<=g.panelH);
    if(route==="animations")assert.ok(Math.abs(g.stage.width/g.stage.height-16/9)<.001);
  }
});

function dom(theme="classic"){
  const doc={activeElement:null,documentElement:{dataset:{theme}},createElement:()=>new Element(),};
  class Element{
    constructor(){this.ownerDocument=doc;this.children=[];this.nodes=[];this.dataset={};this.attributes={};this.className="";this.style={setProperty(){}};this.events={};this.clientWidth=1232;this.clientHeight=504;this.scrollHeight=1000;this.scrollTop=0;this.disabled=false;this.hidden=false;this.isConnected=true;this.classList={toggle(){}};this._html="";}
    set innerHTML(html){this._html=html;for(const node of this.nodes){node.parent=null;node.isConnected=false;}this.nodes=[];for(const match of html.matchAll(/<(button|input|div|h2|p|span|section|nav)\b([^>]*)>/g)){const n=new Element();n.tagName=match[1].toUpperCase();n.parent=this;n.clientHeight=200;n.scrollHeight=600;for(const a of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)){n.attributes[a[1]]=a[2]??"";if(a[1].startsWith("data-"))n.dataset[a[1].slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=a[2]??"";}n.className=n.attributes.class||"";n.disabled='disabled'in n.attributes;n.value=n.attributes.value||"";this.nodes.push(n);}}
    get innerHTML(){return this._html;}
    matches(selector){if(selector.startsWith("."))return this.className.split(/\s+/).includes(selector.slice(1));const m=selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);if(m)return m[1]in this.attributes&&(m[2]===undefined||this.attributes[m[1]]===m[2]);return false;}
    querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
    querySelectorAll(selector){if(selector==="button:not(:disabled)")return this.nodes.filter(n=>n.tagName==="BUTTON"&&!n.disabled);return [...this.nodes,...this.children].filter(n=>n.matches(selector));}
    appendChild(child){child.parent=this;this.children.push(child);return child;}
    replaceWith(node){const a=this.parent.nodes,index=a.indexOf(this);a[index]=node;node.parent=this.parent;this.isConnected=false;}
    setAttribute(k,v){this.attributes[k]=String(v);}
    getAttribute(k){return this.attributes[k]??null;}
    hasAttribute(k){return k in this.attributes;}
    contains(node){for(let p=node;p;p=p.parent)if(p===this)return true;return false;}
    closest(selector){return this.matches(selector)?this:this.parent?.closest(selector)||null;}
    addEventListener(k,f){(this.events[k]||=[]).push(f);}
    removeEventListener(k,f){this.events[k]=(this.events[k]||[]).filter(x=>x!==f);}
    emit(k,target=this,more={}){const e={type:k,target,preventDefault(){},stopPropagation(){},...more};for(const f of this.events[k]||[])f(e);}
    focus(){doc.activeElement=this;for(let parent=this;parent;parent=parent.parent)parent.emit("focusin",this);}
    setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}
    scrollIntoView(){this.scrolled=true;}
    remove(){this.isConnected=false;for(const node of this.nodes)node.isConnected=false;for(const child of this.children)child.remove();if(this.parent){this.parent.children=this.parent.children.filter(n=>n!==this);this.parent.nodes=this.parent.nodes.filter(n=>n!==this);}}
  }
  const host=new Element(),origin=new Element();doc.activeElement=origin;
  return {host,doc,origin,get root(){return host.children[0];},node(selector){return this.root.querySelector(selector);},click(selector){this.root.emit("click",this.node(selector));},get dialog(){return this.root.children.find(n=>n.className==="cn-dialog-layer");},dialogAction(action){const d=this.dialog;d.emit("click",d.querySelector(`[data-cn-dialog="${action}"]`));}};
}
const mount=(ui,options={})=>mountNativeCollection(ui.host,{catalog,animations,loadMate:()=>({ready:Promise.resolve(true),rotate(){},dispose(){}}),loadAppearance:()=>({ready:Promise.resolve(true),dispose(){}}),loadAnimation:()=>({ready:Promise.resolve(true),play(){return true;},pause(){},dispose(){}}),...options});
test("unset viewing cosmetics follow players, and selecting or clearing a real default is explicit",async()=>{
  for(const theme of["classic","light"])for(const condition of["Watch","Replay"])for(const player of[0,1]) {
    const ui=dom(theme),saved=[],loaded=[],s=createNativeCollectionState({catalog,route:"appearance",preferences:{appearance:{face:"1010001",protector:"1070002"},appearance_slots:{Duel:{"0":{face:"1010002"}},[condition]:{"0":{},"1":{}}}},state:{condition,player,category:"face"}}),c=mount(ui,{state:s,loadAppearance:(_host,item)=>{loaded.push(item);return{ready:Promise.resolve(true),dispose(){}};},onSave:patch=>{saved.push(patch);return true;}});
    await c.ready;
    assert.equal(s.draft.values.face,"");assert.equal(s.draft.values.protector,"");assert.deepEqual(buildNativeAppearancePayload(s),{});assert.equal(c.dirty(),false);assert.equal(loaded.length,0);
    assert.match(ui.root.innerHTML,/跟随玩家装扮/);assert.match(ui.root.innerHTML,/cn-resource selected[^>]*data-cn-item=""/);assert.doesNotMatch(ui.root.innerHTML,/cn-resource selected[^>]*data-cn-item="1010001"/);
    ui.click('[data-cn-item="1010001"]');await flush();assert.equal(c.dirty(),true);
    assert.equal(await c.save(),true);assert.deepEqual(saved[0],{appearance_slots:{[condition]:{[String(player)]:{face:"1010001"}}}});
    ui.click('[data-cn-item=""]');await flush();assert.equal(c.dirty(),true);assert.equal(await c.save(),true);
    assert.deepEqual(saved[1],{appearance_slots:{[condition]:{[String(player)]:{face:null}}}});assert.equal(s.draft.values.face,"");assert.equal(c.dirty(),false);assert.equal(Object.hasOwn(s.preferences.appearance_slots[condition][String(player)],"face"),false);
    assert.deepEqual(s.preferences.appearance_slots.Duel,{"0":{face:"1010002"}});
    c.dispose();
  }
});
test("restoring player cosmetics synchronizes only viewing overrides and preserves personal Duel choices",()=>{
  const s=createNativeCollectionState({catalog,route:"appearance",preferences:{appearance_slots:{Duel:{"0":{face:"1010002"}},Watch:{"1":{face:"1010001",protector:"1070002"}},Replay:{"0":{face:"1010002"}}}},state:{condition:"Watch",player:1,category:"face"}});
  s.draft.values.face="";s.sync=true;
  assert.deepEqual(buildNativeAppearancePayload(s),{appearance_slots:{Watch:{"1":{face:null}},Replay:{"1":{face:null}}}});
  assert.equal(nativeAppearanceScope(s),"观战、回放 · 玩家 2");assert.equal(nativeAppearanceScope(s,"face"),"观战、回放 · 玩家 2");
  assert.deepEqual(s.preferences.appearance_slots.Duel,{"0":{face:"1010002"}});assert.equal(s.preferences.appearance_slots.Watch["1"].protector,"1070002");
});
test("returning from the second viewing player to Duel restores personal cosmetics and guards unsaved changes",async()=>{
  const ui=dom(),s=createNativeCollectionState({catalog,route:"appearance",preferences:{appearance_slots:{Duel:{"0":{face:"1010001"},"1":{face:"1010002"}},Watch:{"1":{face:"1010002"}}}},state:{condition:"Watch",player:1,category:"face"}}),c=mount(ui,{state:s});
  await c.ready;
  s.draft.values.face="1010001";
  ui.click('[data-cn-condition="Duel"]');
  assert.ok(ui.dialog);
  assert.equal(s.condition,"Watch");
  ui.dialogAction("cancel");await flush();assert.equal(s.player,1);assert.equal(c.dirty(),true);
  ui.click('[data-cn-condition="Duel"]');ui.dialogAction("discard");await flush();
  assert.equal(s.condition,"Duel");assert.equal(s.player,0);assert.equal(s.draft.values.face,"1010001");assert.equal(ui.node('[data-cn-player="1"]'),null);
  ui.click('[data-cn-condition="Replay"]');await flush();
  ui.click('[data-cn-player="1"]');await flush();
  assert.equal(s.condition,"Replay");assert.equal(s.player,1);assert.equal(nativeAppearanceScope(s,"face",false),"回放 · 玩家 2");
  c.dispose();
});
test("profile case selection previews, restores and applies its own draft without changing account slots",async()=>{
  for(const theme of["classic","light"]){
    const ui=dom(theme),loaded=[],saved=[],preferences={appearance:{face:"1010001",case:"1080001"},appearance_slots:{Duel:{"0":{face:"1010002"}}}},
      s=createNativeCollectionState({catalog,preferences,state:{profile:{id:"ai-one",name:"搭档"},category:"case"}}),
      c=mount(ui,{state:s,loadAppearance:(_host,selection)=>{loaded.push(selection);return{ready:Promise.resolve(true),dispose(){}};},onSave:payload=>{saved.push(payload);return {appearance:{...s.preferences.appearance,...payload.appearance}};}});
    await c.ready;assert.equal(s.route,"appearance");assert.equal(loaded[0].values.case,"1080001");assert.equal(s.caseId,"1080001");
    assert.equal(ui.node('[data-cn-action="manage-decks"]'),null);
    ui.click('[data-cn-item="1080002"]');await flush();
    assert.equal(s.draft.values.case,"1080002");assert.equal(s.caseId,"1080001");assert.equal(c.dirty(),true);assert.equal(loaded.at(-1).values.case,"1080002");
    ui.click('[data-cn-action="restore-current"]');await flush();assert.equal(s.draft.values.case,"1080001");assert.equal(c.dirty(),false);
    ui.click('[data-cn-item="1080002"]');await flush();assert.equal(await c.save(),true);
    assert.deepEqual(saved,[{appearance:{case:"1080002"}}]);assert.equal(s.preferences.appearance.case,"1080002");assert.equal(s.draft.original.case,"1080002");assert.equal(c.dirty(),false);
    assert.deepEqual(s.preferences.appearance_slots,preferences.appearance_slots);assert.equal(preferences.appearance.case,"1080001");
    assert.equal(await c.navigate("collection"),false);assert.equal(s.route,"appearance");c.dispose();
  }
});
test("profile appearance keeps failed and stale saves in the draft and protects leaving through the existing guard",async()=>{
  const ui=dom(),s=createNativeCollectionState({catalog,preferences:{appearance:{case:"1080001"}},state:{profile:{id:"ai-one",name:"搭档"},category:"case"}});
  s.draft.values.case="1080002";let calls=0,continued=0;
  const c=mount(ui,{state:s,onSave:()=>{if(++calls===1)throw new Error("分身已关闭");return true;}});await c.ready;
  const leaving=c.requestLeave(()=>continued++);assert.match(ui.dialog.innerHTML,/分身 · 搭档/);ui.dialogAction("save");await flush();
  assert.equal(s.preferences.appearance.case,"1080001");assert.equal(c.dirty(),true);assert.equal(continued,0);assert.equal(ui.dialog.querySelector(".cn-dialog-error").textContent,"分身已关闭");
  ui.dialogAction("save");assert.equal(await leaving,true);assert.equal(continued,1);assert.equal(calls,2);assert.equal(s.preferences.appearance.case,"1080002");c.dispose();
  const other=dom(),st=createNativeCollectionState({catalog,preferences:{appearance:{face:"1010001"}},state:{profile:{id:"ai-two",name:"另一个搭档"},category:"face"}}),wait=pending();
  st.draft.values.face="1010002";let current=true;
  const d=mount(other,{state:st,onSave:()=>wait.promise,isCurrent:()=>current});await d.ready;const saving=d.save();current=false;wait.resolve(true);
  assert.equal(await saving,false);assert.equal(st.preferences.appearance.face,"1010001");assert.equal(d.dirty(),true);d.dispose();
});
test("a saved premium slot previews and restores its exact form, and sparse saves preserve it",async()=>{
  const ui=dom(),c=normalizeCollectionCatalog(premiumSource),loaded=[],saved=[];
  const s=createNativeCollectionState({catalog:c,route:"appearance",preferences:{appearance_slots:{Replay:{"1":{mate:"1003101"}}}},state:{condition:"Replay",player:1,category:"mate"}});
  const mounted=mount(ui,{catalog:c,state:s,loadMate:(_host,item)=>{loaded.push(item);return{ready:Promise.resolve(true),dispose(){}};},onSave:payload=>{saved.push(payload);return true;}});
  await mounted.ready;assert.equal(loaded[0].id,"1003101");assert.equal(loaded[0].model,"/mate/premium-model.json");assert.match(ui.root.innerHTML,/高级伙伴一/);assert.doesNotMatch(ui.root.innerHTML,/data-cn-item="1003101"/);
  ui.click('[data-cn-item="1003001"]');await flush();assert.equal(s.draft.values.mate,"1003001");
  ui.click('[data-cn-action="restore-current"]');await flush();assert.equal(s.draft.values.mate,"1003101");assert.equal(loaded.at(-1).id,"1003101");assert.equal(mounted.dirty(),false);
  s.draft.values.player_name="回放玩家";assert.equal(await mounted.save(),true);assert.deepEqual(saved[0],{player_names:{Replay:{"1":"回放玩家"}}});assert.equal(s.draft.values.mate,"1003101");
  s.sync=true;s.draft.values.mate="1003001";assert.equal(await mounted.save(),true);assert.deepEqual(saved[1],{appearance_slots:{Duel:{"0":{mate:"1003001"}},Watch:{"1":{mate:"1003001"}},Replay:{"1":{mate:"1003001"}}}});
  s.sync=false;s.draft.values.mate="1003101";assert.equal(await mounted.save(),true);assert.deepEqual(saved[2],{appearance_slots:{Replay:{"1":{mate:"1003101"}}}});assert.equal(s.preferences.appearance_slots.Replay["1"].mate,"1003101");
  mounted.dispose();
});

test("mount ready waits for the actual preview and search preserves a loaded model",async()=>{
  const ui=dom(),waiting=pending();let loads=0,disposals=0;
  const c=mount(ui,{loadMate:()=>{loads++;return{ready:waiting.promise,dispose(){disposals++;},rotate(){}};}});let ready=false;c.ready.then(()=>ready=true);await flush();assert.equal(ready,false);waiting.resolve(true);await c.ready;assert.equal(ready,true);assert.equal(ui.node('[data-cn-action="rotate-left"]').disabled,false);
  const input=ui.node("[data-cn-search]");input.value="供品";ui.root.emit("input",input);await flush();assert.equal(loads,1);assert.equal(disposals,0);assert.equal(c.state.mateId,"1000001");c.dispose();assert.equal(disposals,1);
});
test("light portraits and sleeves skip hidden scene loading while classic previews still await it",async()=>{
  for(const theme of["light","classic"])for(const category of["face","frame","player_name","protector"]){
    const ui=dom(theme),s=state(),waiting=pending();s.category=category;let loads=0,ready=false;
    const c=mount(ui,{state:s,loadAppearance:()=>{loads++;return{ready:waiting.promise,dispose(){}};}});
    c.ready.then(()=>ready=true);await flush();
    assert.equal(loads,theme==="light"?0:1);assert.equal(ready,theme==="light");
    assert.equal(ui.node('[data-cn-preview-status]').hidden,theme==="light");
    if(theme==="classic"){waiting.resolve(true);await c.ready;}
    c.dispose();
  }
});
test("switching from a pending light field preview to a portrait disposes it and clears its loading status",async()=>{
  const ui=dom("light"),s=state(),waiting=pending(),errors=[];s.category="field";let loads=0,disposals=0;
  const c=mount(ui,{state:s,onError:error=>errors.push(error),loadAppearance:()=>{loads++;return{ready:waiting.promise,dispose(){disposals++;}};}});
  await flush();assert.equal(loads,1);assert.equal(ui.node('[data-cn-preview-status]').hidden,false);
  ui.click('[data-cn-category-choice="face"]');await flush();
  assert.equal(loads,1);assert.equal(ui.node('[data-cn-preview-status]').hidden,true);assert.ok(disposals>=1);
  waiting.resolve(true);await c.ready;await flush();
  assert.equal(ui.node('[data-cn-preview-status]').hidden,true);assert.equal(errors.length,0);
  const input=ui.node('[data-cn-search]');input.value="头像";ui.root.emit("input",input);await flush();
  assert.equal(loads,1);assert.equal(ui.node('[data-cn-preview-status]').hidden,true);
  c.dispose();
});
test("choosing a mate drafts it and navigates without saving",async()=>{
  const ui=dom();let saves=0,navigation=[];const c=mount(ui,{onSave:()=>saves++,onNavigate:r=>navigation.push(r)});await c.ready;ui.click('[data-cn-item="1000002"]');await flush();ui.click('[data-cn-action="use-mate"]');await flush();assert.equal(c.state.route,"appearance");assert.equal(c.state.category,"mate");assert.equal(c.state.draft.values.mate,"1000002");assert.equal(c.dirty(),true);assert.equal(saves,0);assert.deepEqual(navigation,["appearance"]);c.dispose();
});
test("scope guard keeps editing on cancel and discards only after an explicit discard",async()=>{
  const ui=dom(),s=state();s.draft.values.face="1010002";const c=mount(ui,{state:s});await c.ready;const changed=c.navigate("collection");assert.ok(ui.dialog);assert.match(ui.dialog.innerHTML,/外观尚未应用/);ui.dialogAction("cancel");assert.equal(await changed,false);assert.equal(c.state.route,"appearance");assert.equal(c.dirty(),true);
  ui.click('[data-cn-condition="Watch"]');ui.dialogAction("discard");await flush();assert.equal(c.state.condition,"Watch");assert.equal(c.state.player,0);assert.equal(c.dirty(),false);c.dispose();
});
test("save failure preserves the reviewable draft and a successful retry continues once",async()=>{
  const ui=dom(),s=state();s.draft.values.face="1010002";let saves=0;const c=mount(ui,{state:s,onSave:()=>{if(++saves===1)throw new Error("服务器不可用");return true;}});await c.ready;const leaving=c.navigate("animations");ui.dialogAction("save");await flush();assert.equal(c.state.route,"appearance");assert.equal(c.dirty(),true);assert.equal(ui.dialog.querySelector(".cn-dialog-error").textContent,"服务器不可用");ui.dialogAction("save");assert.equal(await leaving,true);assert.equal(c.state.route,"animations");assert.equal(c.state.preferences.appearance_slots.Duel["0"].face,"1010002");assert.equal(c.dirty(),false);assert.equal(saves,2);c.dispose();
});
test("cancel and stale context invalidate late save continuation; busy saves lock other scope edits",async()=>{
  const ui=dom(),s=state(),waiting=pending();s.draft.values.face="1010002";const c=mount(ui,{state:s,onSave:()=>waiting.promise});await c.ready;const leaving=c.navigate("collection");ui.dialogAction("save");ui.dialogAction("cancel");assert.equal(await leaving,false);ui.click('[data-cn-condition="Watch"]');assert.equal(c.state.condition,"Duel");waiting.resolve(true);await flush();assert.equal(c.state.route,"appearance");assert.equal(c.dirty(),true);c.dispose();
  const other=dom(),st=state(),save=pending();st.draft.values.face="1010002";let current=true;const d=mount(other,{state:st,onSave:()=>save.promise,isCurrent:()=>current});await d.ready;const saving=d.save();current=false;save.resolve(true);assert.equal(await saving,false);assert.equal(st.preferences.appearance_slots,undefined);d.dispose();
});
test("disposing retires a pending loader without exposing stale preview controls",async()=>{
  const ui=dom(),wait=pending();let disposed=0;const c=mount(ui,{loadMate:()=>({ready:wait.promise,dispose(){disposed++;}})});await flush();c.dispose();wait.resolve(true);await c.ready;assert.ok(disposed>=1);assert.equal(ui.host.children.length,0);
});
test("native cutin timing pauses after 1.6s, waits 1.4s for auto replay and cancels timers on leave",async()=>{
  const ui=dom(),timers=new Map(),calls=[];let id=0;
  const c=mount(ui,{route:"animations",schedule(fn,ms){timers.set(++id,{fn,ms});return id;},cancelSchedule(handle){timers.delete(handle);},loadAnimation:()=>({ready:Promise.resolve(true),play(options){calls.push(["play",options]);return true;},pause(time){calls.push(["pause",time]);},dispose(){calls.push(["dispose"]);}})});await c.ready;ui.click('[data-cn-action="auto-play"]');assert.equal(c.state.playing,true);assert.deepEqual(calls[0],["play",{loop:false,time:0}]);let [handle,timer]=timers.entries().next().value;assert.equal(timer.ms,1600);timers.delete(handle);timer.fn();assert.deepEqual(calls.at(-1),["pause",.8]);assert.equal(c.state.playing,false);[handle,timer]=timers.entries().next().value;assert.equal(timer.ms,1400);timers.delete(handle);timer.fn();assert.equal(c.state.playing,true);await c.navigate("collection");assert.equal(timers.size,0);c.dispose();
});
test("a pending preview remains loading across a search repaint and never enables rotation early",async()=>{
  const ui=dom(),wait=pending();const c=mount(ui,{loadMate:()=>({ready:wait.promise,rotate(){},dispose(){}})});await flush();const input=ui.node("[data-cn-search]");input.value="兔";ui.root.emit("input",input);assert.equal(ui.node('[data-cn-action="rotate-left"]').disabled,true);assert.equal(ui.node('[data-cn-preview-status]').hidden,false);wait.resolve(true);await c.ready;assert.equal(ui.node('[data-cn-action="rotate-left"]').disabled,false);c.dispose();
});
test("closing a failed save prompt restores a usable apply button and keeps the draft",async()=>{
  const ui=dom(),s=state();s.draft.values.face="1010002";const c=mount(ui,{state:s,onSave:()=>{throw new Error("暂时离线");}});await c.ready;const leaving=c.navigate("collection");ui.dialogAction("save");await flush();assert.equal(ui.node('[data-cn-action="apply"]').disabled,false);assert.equal(ui.node('[data-cn-action="apply"]').textContent,"重试应用");ui.dialogAction("cancel");assert.equal(await leaving,false);assert.equal(c.dirty(),true);c.dispose();
});
test("name typing updates preview badge, draft controls and native category marker without losing input",async()=>{
  const ui=dom(),s=state();s.category="player_name";const c=mount(ui,{state:s});await c.ready;const input=ui.node('[data-cn-player-name]');input.value="新名称";ui.root.emit("input",input);assert.equal(ui.node('.cn-preview-badge').textContent,"待应用");assert.equal(ui.node('[data-cn-action="apply"]').disabled,false);assert.equal(ui.node('[data-cn-category-choice="player_name"]').querySelector('.cn-category-dirty').className,'cn-category-dirty');assert.equal(ui.node('[data-cn-player-name]'),input);input.value="";ui.root.emit("input",input);assert.equal(ui.node('.cn-preview-badge').textContent,"已应用");assert.equal(ui.node('[data-cn-action="apply"]').disabled,true);assert.equal(ui.node('[data-cn-category-choice="player_name"]').querySelector('.cn-category-dirty'),null);c.dispose();
});

test("hover preview cannot be reversed by restoring an older focused resource",async()=>{
  const ui=dom(),c=mount(ui);await c.ready;ui.node('[data-cn-item="1000001"]').focus();
  ui.root.emit("pointerover",ui.node('[data-cn-item="1000002"]'));await flush();
  assert.equal(c.state.mateId,"1000002");assert.equal(ui.doc.activeElement.dataset.cnItem,"1000001");assert.equal(ui.doc.activeElement.isConnected,true);c.dispose();
});

test("collection route, condition, action and name controls keep focus through repaint",async()=>{
  const ui=dom(),c=mount(ui);await c.ready;
  ui.node('[data-cn-route="appearance"]').focus();ui.click('[data-cn-route="appearance"]');await flush();assert.equal(ui.doc.activeElement.dataset.cnRoute,"appearance");
  ui.node('[data-cn-condition="Watch"]').focus();ui.click('[data-cn-condition="Watch"]');await flush();assert.equal(ui.doc.activeElement.dataset.cnCondition,"Watch");
  ui.node('[data-cn-action="sync"]').focus();ui.click('[data-cn-action="sync"]');assert.equal(ui.doc.activeElement.dataset.cnAction,"sync");
  ui.click('[data-cn-category-choice="player_name"]');const input=ui.node('[data-cn-player-name]');input.focus();input.setSelectionRange(1,2);c.refresh();assert.ok(ui.doc.activeElement.hasAttribute("data-cn-player-name"));assert.equal(ui.doc.activeElement.selectionStart,1);assert.equal(ui.doc.activeElement.selectionEnd,2);c.dispose();
});

test("resource arrow navigation previews browse items and focuses appearance without editing",async()=>{
  const ui=dom(),c=mount(ui);await c.ready;ui.node('[data-cn-item="1000001"]').focus();
  let prevented=false;ui.root.emit("keydown",ui.doc.activeElement,{key:"ArrowRight",preventDefault(){prevented=true;}});await flush();assert.equal(prevented,true);assert.equal(c.state.mateId,"1000002");assert.equal(ui.doc.activeElement.dataset.cnItem,"1000002");assert.equal(ui.doc.activeElement.scrolled,true);
  await c.navigate("animations");ui.node('[data-cn-item="1"]').focus();ui.root.emit("keydown",ui.doc.activeElement,{key:"ArrowDown"});await flush();assert.equal(c.state.animationId,"2");assert.equal(ui.doc.activeElement.dataset.cnItem,"2");
  await c.navigate("appearance");c.state.category="face";c.refresh();ui.node('[data-cn-item="1010001"]').focus();ui.root.emit("keydown",ui.doc.activeElement,{key:"End"});assert.equal(ui.doc.activeElement.dataset.cnItem,"1010002");assert.equal(c.state.draft.values.face,"1010001");assert.equal(c.dirty(),false);ui.root.emit("keydown",ui.doc.activeElement,{key:"Home"});assert.equal(ui.doc.activeElement.dataset.cnItem,"1010001");c.dispose();
});

test("returning to a collection view restores remembered resource focus and scroll",async()=>{
  const ui=dom(),c=mount(ui);await c.ready;ui.node('[data-cn-item="1000002"]').focus();await flush();ui.node('[data-cn-directory-scroll]').scrollTop=160;
  await c.navigate("animations");ui.node('[data-cn-item="1"]').focus();await c.navigate("collection");assert.equal(ui.doc.activeElement.dataset.cnItem,"1000002");assert.equal(ui.node('[data-cn-directory-scroll]').scrollTop,160);
  const saved=c.state;c.dispose();const reopened=mount(ui,{state:saved});await reopened.ready;assert.equal(ui.doc.activeElement.dataset.cnItem,"1000002");assert.equal(ui.doc.activeElement.isConnected,true);reopened.dispose();
});

const originalWallpaper={category:'wallpaper',...JSON.parse(fs.readFileSync(new URL('../fixtures/native-wallpaper-1130001.json',import.meta.url),'utf8'))};
const wallpaperCatalog=normalizeCollectionCatalog({items:[originalWallpaper,{...originalWallpaper,id:'1135999',name:'不完整壁纸',background_supported:false,native_ui_layers:[]},...Object.values(catalog.categories).flat().filter(x=>x.category!=='wallpaper')],defaults:{wallpaper:'0'}});
test('native wallpaper selection keeps the original field preview and portrait layers while only save changes the global wallpaper',async()=>{
  const ui=dom(),loaded=[],saved=[],s=createNativeCollectionState({catalog:wallpaperCatalog,route:'appearance',preferences:{appearance_global:{wallpaper:'0'}},state:{category:'wallpaper'}});
  const c=mount(ui,{catalog:wallpaperCatalog,state:s,loadAppearance:(_host,selection)=>{loaded.push(selection);return{ready:Promise.resolve(true),dispose(){}};},onSave:patch=>{saved.push(patch);return true;}});
  await c.ready;ui.click('[data-cn-item="1130001"]');await flush();assert.equal(loaded.at(-1).category,'wallpaper');assert.equal(loaded.at(-1).values.field,'1090001');assert.equal(loaded.at(-1).values.wallpaper,'1130001');assert.ok(ui.node('.cn-preview-portrait'));assert.match(ui.root.innerHTML,/<img class="cn-preview-sleeve"/);assert.equal(s.preferences.appearance_global.wallpaper,'0');assert.equal(ui.node('[data-cn-action="apply"]').disabled,false);
  ui.click('[data-cn-action="discard"]');await flush();assert.equal(s.draft.values.wallpaper,'0');assert.equal(saved.length,0);
  ui.click('[data-cn-item="1130001"]');await flush();assert.equal(await c.save(),true);assert.deepEqual(saved,[{appearance_global:{wallpaper:'1130001'}}]);assert.equal(s.draft.original.wallpaper,'1130001');assert.equal(s.preferences.appearance_global.wallpaper,'1130001');c.dispose();
});
test('changed incomplete wallpaper cannot call persistence while an unchanged old value allows unrelated sparse saves',async()=>{
  const ui=dom(),s=createNativeCollectionState({catalog:wallpaperCatalog,route:'appearance',preferences:{appearance_global:{wallpaper:'0'}},state:{category:'wallpaper'}}),saved=[];
  const c=mount(ui,{catalog:wallpaperCatalog,state:s,onSave:patch=>{saved.push(patch);return true;}});await c.ready;
  ui.click('[data-cn-item="1135999"]');await flush();assert.equal(ui.node('[data-cn-action="apply"]').disabled,true);assert.equal(await c.save(),false);assert.equal(saved.length,0);assert.match(s.saveError,/暂不能预览或应用/);
  const leaving=c.navigate('collection');ui.dialogAction('save');await flush();assert.equal(ui.dialog.querySelector('.cn-dialog-error').hidden,false);assert.equal(ui.dialog.querySelector('[data-cn-dialog="save"]').disabled,false);ui.dialogAction('cancel');assert.equal(await leaving,false);assert.equal(saved.length,0);
  ui.click('[data-cn-action="restore-current"]');await flush();assert.equal(s.saveError,'');assert.equal(s.draft.values.wallpaper,'0');c.dispose();
});
