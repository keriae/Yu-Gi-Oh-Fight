import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
let source=fs.readFileSync(new URL("../../../clients/web/summon-preview.js",import.meta.url),"utf8");
source=source.replace('const runtime = import("./lib/spine/spine-player.mjs");','const runtime = Promise.resolve({SpinePlayer:globalThis.TestSpinePlayer});');
source=source.replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g,(_,prefix,relative,suffix)=>`${prefix}${new URL('../../../clients/web/'+relative.slice(2),import.meta.url).href}${suffix}`);
class Element{
  constructor(){this.children=[];this.dataset={};this.isConnected=true;this.attributes={};}
  setAttribute(k,v){this.attributes[k]=v;}
  append(...children){this.children.push(...children);}
  appendChild(child){this.children.push(child);}
  replaceChildren(...children){this.children=children;}
  remove(){this.isConnected=false;}
}
globalThis.HTMLElement=Element;
globalThis.document={head:new Element(),createElement:()=>new Element()};
const calls=[];let instance;
globalThis.TestSpinePlayer=class{
  constructor(host,options){this.options=options;this.config=options;this.currentViewport={...options.viewport};this.track={trackTime:0};this.animationState={getCurrent:()=>this.track,apply:()=>{this.appliedTime=this.track.trackTime;}};this.skeleton={updateWorldTransform:()=>{this.worldUpdated=true;}};instance=this;queueMicrotask(()=>{options.success(this);if(globalThis.TestNativePostSuccessPlay){this.play();this.track.trackTime=1.6;}});}
  setAnimation(animation,loop){calls.push(["animation",animation,loop]);}
  pause(){this.paused=true;calls.push(["pause"]);}
  play(){this.paused=false;calls.push(["play"]);}
  drawFrame(flag){calls.push(["draw",flag]);}
  stopRendering(){calls.push(["stop-rendering"]);}
  setViewport(){this.currentViewport={...this.config.viewport};calls.push(['viewport']);}
  dispose(){calls.push(["dispose"]);}
};
const {mountSummonPreview,nativeSummonViewport,nativeCutinCard,nativeCutinBackdropOpacity}=await import(`data:text/javascript;base64,${Buffer.from(source+'\n//# sourceURL=summon-preview.js').toString("base64")}`);
test("native collection binds the original animation, pauses at .8 and hides player controls",async()=>{
  const host=new Element(),preview=mountSummonPreview(host,{name:"真实动画",animation:"OriginalTake",skeleton:"/a.json",atlas:"/a.atlas"},{controls:false,autoplay:false,loop:false,previewTime:.8});
  await preview.ready;assert.equal(instance.options.animation,"OriginalTake");assert.deepEqual(instance.options.animations,["OriginalTake"]);assert.equal(instance.track.trackTime,.8);assert.equal(instance.appliedTime,.8);assert.equal(instance.worldUpdated,true);assert.deepEqual(calls.slice(0,4),[["stop-rendering"],["animation","OriginalTake",false],["pause"],["draw",false]]);assert.equal(host.children[0].children[2].hidden,true);
  preview.play({loop:false,time:0});assert.equal(instance.track.trackTime,0);assert.deepEqual(calls.at(-2),["animation","OriginalTake",false]);preview.pause(.8);assert.equal(instance.track.trackTime,.8);preview.dispose();preview.dispose();assert.equal(calls.filter(c=>c[0]==="dispose").length,1);assert.equal(preview.play(),false);
});
test("existing previews retain autoplay and default controls",async()=>{
  calls.length=0;const host=new Element(),preview=mountSummonPreview(host,{animation:"Native",skeleton:"/a.json",atlas:"/a.atlas"});await preview.ready;assert.equal(host.children[0].children[2].hidden,false);assert.deepEqual(calls,[["stop-rendering"]]);preview.dispose();
});

test("summon previews use 30 FPS in menus and 60 FPS by default during duels",async()=>{
  for(const [options,expected] of [[{frameLimit:30},31],[{},61]]) {
    calls.length=0;const pending=new Map();let id=0;
    const preview=mountSummonPreview(new Element(),{animation:"Native",skeleton:"/a.json",atlas:"/a.atlas"},
      {requestAnimationFrame:callback=>{pending.set(++id,callback);return id;},cancelAnimationFrame:id=>pending.delete(id),...options});
    await preview.ready;
    for(let frame=0;frame<=120;frame++){const callbacks=[...pending.values()];pending.clear();for(const callback of callbacks)callback(frame*1000/120);}
    assert.equal(calls.filter(call=>call[0]==='draw').length,expected);
    preview.pause();assert.equal(pending.size,0);preview.play();assert.equal(pending.size,1);
    preview.dispose();assert.equal(pending.size,0);
  }
});

test('duel cutins retain the native fixed camera, root scale, and track time when resizing',async()=>{
  calls.length=0;let resized;
  const item={animation:'OriginalTake',skeleton:'/a.json',atlas:'/a.atlas',native_view:{scale:[.002,.002],position:[0,0],z:0,camera_position:{x:0,y:0,z:-10},orthographic:false,field_of_view:30}},
    host=new Element();host.clientWidth=1280;host.clientHeight=720;
  const expectedHeight=20*Math.tan(Math.PI/12)/.002,
    preview=mountSummonPreview(host,item,{duelCard:{code:89631139},autoplay:false,loop:false,ResizeObserver:class{constructor(callback){resized=callback;}observe(){}disconnect(){}}});
  await preview.ready;
  assert.ok(Math.abs(instance.options.viewport.height-expectedHeight)<1e-8);
  assert.equal(instance.options.viewport.padLeft,0);
  assert.ok(Math.abs(instance.options.viewport.width-expectedHeight*16/9)<1e-8);
  assert.equal(calls.some(([call])=>call==='play'),false,'loading cannot consume the first animation frames');
  preview.play({loop:false});instance.track.trackTime=.6;host.clientWidth=720;host.clientHeight=1280;resized();
  assert.ok(Math.abs(instance.currentViewport.width-expectedHeight*9/16)<1e-8);
  assert.equal(instance.currentViewport.height,expectedHeight);assert.equal(instance.track.trackTime,.6);
  assert.equal(instance.previousViewport,instance.currentViewport,'resize does not interpolate from stale camera bounds');
  preview.dispose();
  assert.equal(nativeSummonViewport({},1280,720),null);
  assert.equal(nativeSummonViewport({...item,native_view:{...item.native_view,field_of_view:NaN}},1280,720),null);
  const orthographic=nativeSummonViewport({...item,native_view:{...item.native_view,scale:[.01,.02],position:[1,2],orthographic:true,orthographic_size:5}},1280,720);
  assert.equal(orthographic.height,500);assert.equal(orthographic.y,-350);assert.ok(Math.abs(orthographic.width-1000*16/9)<1e-8);
});

test('cutin information uses original printed parameters and native Link/Rank/attribute priority',()=>{
  const card={name:'临时效果',type:0,atk:5000,def:0,level:1,attribute:2},item={name:'原始怪兽',native_card:{name:'青眼白龙',type:0x11,atk:3000,def:2500,level:8,attribute:16}};
  assert.deepEqual(nativeCutinCard(item,card),{name:'青眼白龙',attribute:16,icon:'level',level:8,parameters:'ATK 3000  DEF 2500'});
  assert.deepEqual(nativeCutinCard({native_card:{...item.native_card,type:0x4000000,link:4,level:4,atk:-1,attribute:63}}),{name:'青眼白龙',attribute:32,icon:'link',level:4,parameters:'ATK ?'});
  assert.equal(nativeCutinCard({native_card:{...item.native_card,type:0x800000}}).icon,'rank');
});

test('native runtime play after success cannot overwrite a paused first-frame seek',async()=>{
  globalThis.TestNativePostSuccessPlay=true;
  const preview=mountSummonPreview(new Element(),{animation:'Original',skeleton:'/a.json',atlas:'/a.atlas'},
    {autoplay:false,loop:false,previewTime:.65});
  try{await preview.ready;assert.equal(instance.paused,true);assert.equal(instance.track.trackTime,.65);assert.equal(instance.appliedTime,.65);}
  finally{preview.dispose();globalThis.TestNativePostSuccessPlay=false;}
});

test('native attribute backplate alpha follows the recorded opening and closing ramps',()=>{
  assert.equal(nativeCutinBackdropOpacity(0),0);assert.ok(Math.abs(nativeCutinBackdropOpacity(.13333334/2)-.5)<1e-8);
  assert.equal(nativeCutinBackdropOpacity(.65),1);assert.ok(Math.abs(nativeCutinBackdropOpacity(1.55000001)-.5)<1e-8);
  assert.equal(nativeCutinBackdropOpacity(1.60000002),0);
});
