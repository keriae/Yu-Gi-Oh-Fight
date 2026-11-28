/** Source metadata comes through the shipping backend catalog, not a recreated layout. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as spineRuntime from '../../../clients/web/lib/spine/spine-player.mjs';
import {mountNativeSpineWallpaper} from '../../../clients/web/native-spine-wallpaper.js';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {nativeWallpaperGeometry,nativeSpineWallpaperGeometry,isNativeWallpaperSupported,mountNativeWallpaper,createNativeWallpaperBackground} from '../../../clients/web/native-wallpaper.js';
const web=fileURLToPath(new URL('../../../',import.meta.url));
const output=spawnSync(process.env.YGO_TEST_PYTHON || 'python3',['-c',"import json;from services.game.appearance import AppearanceCatalog;from tests.web.python.resources import resource_config;c=AppearanceCatalog(resource_config());w=next(x['items'] for x in c.public()['categories'] if x['id']=='wallpaper');print(json.dumps({'items':w,'files':{url:str(path) for url,path in c._assets.items() if url.startswith('/appearance/wallpaper/')}}))"],{cwd:web,encoding:'utf8',maxBuffer:16_000_000});
assert.equal(output.status,0,output.stderr);
const exported=JSON.parse(output.stdout),wallpapers=exported.items,staticItems=wallpapers.filter(x=>x.rendering_kind==='native-ui-sprite-layers');
const item=id=>wallpapers.find(x=>x.id===String(id));
const near=(a,b,epsilon=1e-5)=>assert.ok(Math.abs(a-b)<epsilon,`${a} differs from ${b}`);
function harness({autoLoad=true}={}) {
  const images=[],draws=[],observers=[];
  const doc={createElement:tag=>new Element(tag)};
  class Element {
    constructor(tag='div'){this.tag=tag;this.ownerDocument=doc;this.children=[];this.style={};this.clientWidth=1920;this.clientHeight=1080;this.isConnected=true;this.attributes={};}
    setAttribute(key,value){this.attributes[key]=value;}
    appendChild(node){node.parent=this;this.children.push(node);return node;}
    replaceChildren(...nodes){for(const old of [...this.children])old.remove();for(const node of nodes)this.appendChild(node);}
    remove(){this.isConnected=false;if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
    getContext(){return{setTransform:(...matrix)=>{this.matrix=matrix;},clearRect(){},drawImage:(image,x,y,w,h)=>draws.push({src:image.src,matrix:this.matrix,w,h,alpha:this.context.globalAlpha}),getImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData(){},get globalAlpha(){return this.alpha;},set globalAlpha(value){this.alpha=value;}};}
  }
  const original=Element.prototype.getContext;Element.prototype.getContext=function(){return this.context ||= original.call(this);};
  const host=new Element();
  const options={devicePixelRatio:2,createImage(){const image={naturalWidth:951,naturalHeight:1005,set src(url){this.url=url;if(autoLoad)queueMicrotask(()=>this.onload?.());},get src(){return this.url;}};images.push(image);return image;},ResizeObserver:class {constructor(callback){this.callback=callback;observers.push(this);}observe(host){this.host=host;}disconnect(){this.disconnected=true;}}};
  return{host,options,images,draws,observers};
}
test('all 140 native UI wallpapers retain installed layers and finite geometry at wide and portrait sizes',()=>{
  assert.equal(staticItems.length,140);assert.equal(staticItems.reduce((n,x)=>n+x.native_ui_layers.length,0),286);
  for(const value of staticItems){assert.equal(isNativeWallpaperSupported(value),true,value.id);for(const [w,h] of [[1920,1080],[2560,1080],[800,1200],[640,360]]){const geometry=nativeWallpaperGeometry(value,w,h);assert.equal(geometry.layers.length,value.native_ui_layers.length);for(const layer of geometry.layers){assert.ok(layer.matrix.every(Number.isFinite),value.id);assert.ok(layer.width>0&&layer.height>0,value.id);}}}
});
test('Front0001 uses native child order, source scale, Sprite trim padding and fixed centered container',()=>{
  const source=item(1130001),normal=nativeWallpaperGeometry(source,1920,1080),wide=nativeWallpaperGeometry(source,2560,1080),portrait=nativeWallpaperGeometry(source,800,1200);
  assert.deepEqual(normal.layers.map(x=>x.layer.game_object),['Front0001_2','Front0001_1']);
  const first=normal.layers[0],r=first.layer.transform_chain.at(-1).rect_transform,[sw,sh]=first.layer.native_sprite.rect,[ox,oy]=first.layer.native_sprite.texture_rect_offset,[rw,rh]=first.layer.native_sprite.raw_size;
  near(first.matrix[0],1.5);near(first.matrix[3],1.5);
  near(first.width,rw/sw*r.m_SizeDelta.x);near(first.height,rh/sh*r.m_SizeDelta.y);
  near(first.matrix[4],960+960-630+1.5*(-r.m_SizeDelta.x/2+ox/sw*r.m_SizeDelta.x));
  near(first.matrix[5],540-50-1.5*(r.m_SizeDelta.y/2-(sh-oy-rh)/sh*r.m_SizeDelta.y));
  for(let i=0;i<normal.layers.length;i++){near(wide.layers[i].matrix[4]-normal.layers[i].matrix[4],320);near(wide.layers[i].matrix[5],normal.layers[i].matrix[5]);near(portrait.layers[i].matrix[4]-400,(normal.layers[i].matrix[4]-960)*1200/1080);}
});
test('stationary Show TweenAlpha target is restored for original translucent layers',()=>{
  near(nativeWallpaperGeometry(item(1130002),1920,1080).layers[0].color.a,.6,1e-6);
  near(nativeWallpaperGeometry(item(1130038),1920,1080).layers[0].color.a,.7,1e-6);
  for(const source of staticItems)for(const layer of source.native_ui_layers)if(layer.native_show_alpha)near(layer.color.a,layer.native_show_alpha.to);
});
test('static mount draws installed full layers after loading, redraws on resize and clears pending loads on disposal',async()=>{
  const h=harness(),mounted=mountNativeWallpaper(h.host,item(1130001),h.options);const canvas=await mounted.ready;
  assert.equal(canvas.width,3840);assert.equal(canvas.height,2160);assert.deepEqual(h.draws.map(x=>x.src),item(1130001).native_ui_layers.map(x=>x.image));near(h.draws[0].matrix[0],3);
  h.host.clientWidth=2560;h.observers[0].callback();assert.equal(canvas.width,5120);mounted.dispose();assert.equal(h.host.children.length,0);assert.equal(h.observers[0].disconnected,true);
  const pending=harness({autoLoad:false}),abandoned=mountNativeWallpaper(pending.host,item(1130001),pending.options);abandoned.dispose();assert.equal(await abandoned.ready,null);assert.equal(pending.draws.length,0);assert.equal(pending.images.every(x=>x.onload===null),true);
});
test('saved menu wallpaper reuses its mount and retires on selection, account or zero changes',async()=>{
  const h=harness(),calls=[],controller=createNativeWallpaperBackground(h.host,{mount(host,value){const call={host,id:value.id,disposed:false};calls.push(call);return{ready:Promise.resolve(true),dispose(){call.disposed=true;}};}});
  await controller.update({epoch:1,wallpaper:item(1130001)});
  assert.deepEqual(calls.map(call=>call.id),['1130001']);assert.equal(h.host.style.opacity,'1');
  await controller.update({epoch:1,wallpaper:item(1130001)});assert.equal(calls.length,1);
  await controller.update({epoch:1,wallpaper:item(1130002)});
  assert.equal(calls[0].disposed,true);assert.equal(calls.length,2);assert.equal(h.host.children.length,1);
  await controller.update({epoch:2,wallpaper:item(1130002)});
  assert.equal(calls[1].disposed,true);assert.equal(calls.length,3);
  await controller.update({epoch:2,wallpaper:null});assert.equal(calls[2].disposed,true);
  assert.equal(h.host.children.length,0);assert.equal(h.host.style.opacity,'');
  controller.dispose();assert.equal(h.host.children.length,0);
});

test('incomplete native wallpaper never applies an atlas as a backdrop',async()=>{
  const h=harness(),unsupported={...item(1130001),background_supported:false,native_ui_layers:[],image:'/appearance/original-icon.png'};
  assert.equal(isNativeWallpaperSupported(unsupported),false);const mounted=mountNativeWallpaper(h.host,unsupported);assert.equal(mounted.supported,false);await mounted.ready;
  assert.equal(h.images.length,0);assert.equal(h.host.children[0].children[0].src,unsupported.image);mounted.dispose();
});
const spineItems=wallpapers.filter(x=>x.rendering_kind==='native-spine-layers');
test('nine real Spine 4.2 wallpapers preserve the Front0002 backdrop, source animation and legal zero-size graphic rect',()=>{
  assert.equal(spineItems.length,9);
  const animations={'1135001':'idel','1135002':'idle','1135003':'idle','1135004':'bizhi','1135006':'idle','1135007':'idel','1135008':'idel','1135009':'idel','1135010':'idel'};
  for(const source of spineItems){assert.equal(isNativeWallpaperSupported(source),true,source.id);assert.equal(source.native_ui_layers.length,1);assert.equal(source.native_ui_layers[0].game_object,'Front0002_2');assert.equal(source.native_reference_canvas.reference_pixels_per_unit,100);const layer=source.native_spine_layers[0];assert.equal(layer.animation,animations[source.id]);assert.equal(layer.native_graphic.layoutScaleMode,0);assert.equal(layer.transform_chain[0].game_object,'Front0002');
    for(const [w,h] of [[1920,1080],[2560,1080],[800,1200]]){const g=nativeSpineWallpaperGeometry(source,w,h);assert.equal(g.layers.length,1);assert.ok(g.layers[0].matrix.every(Number.isFinite));}
  }
  assert.equal(item(1135006).native_spine_layers[0].atlas_pages.length,3);
  const source=item(1135001),g=nativeSpineWallpaperGeometry(source,1920,1080);near(g.layers[0].matrix[0],40,1e-4);near(g.layers[0].matrix[4],280);near(g.layers[0].matrix[5],0);
});
function spineHarness(h){
  const draws=[],states=[],fetches=[],textureDisposals=[];
  class SceneRenderer {constructor(){this.context={gl:{viewport(){},clearColor(){},clear(){},COLOR_BUFFER_BIT:1}};this.camera={setViewport:(w,h)=>{this.viewport=[w,h];}};}begin(){}end(){}dispose(){this.disposed=true;}drawSkeleton(skeleton,pma,_start,_end,transform){const offset=new spineRuntime.Vector2(),size=new spineRuntime.Vector2();skeleton.getBounds(offset,size,[]);const vertices=[offset.x,offset.y,offset.x+size.x,offset.y+size.y];transform(vertices,4,2);draws.push({vertices,pma,size:[size.x,size.y],viewport:this.viewport});}}
  class GLTexture extends spineRuntime.FakeTexture {dispose(){textureDisposals.push(this);}}
  class AnimationState extends spineRuntime.AnimationState {constructor(data){super(data);states.push(this);}update(time){this.updates ||= [];this.updates.push(time);super.update(time);}}
  const options={...h.options,loadRuntime:async()=>({...spineRuntime,SceneRenderer,GLTexture,AnimationState}),fetch:async url=>{fetches.push(url);const path=exported.files[url];assert.ok(path,`unregistered ${url}`);const text=fs.readFileSync(path,'utf8');return{ok:true,json:async()=>JSON.parse(text),text:async()=>text};}};
  return{options,draws,states,fetches,textureDisposals};
}
test('all nine shipping JSON skeletons and atlas bindings generate the original stationary first-frame mesh',async()=>{
  for(const source of spineItems){const h=harness(),s=spineHarness(h),mounted=mountNativeSpineWallpaper(h.host,source,s.options),canvas=await mounted.ready;
    assert.equal(canvas.width,3840);assert.equal(s.states.length,1);assert.deepEqual(s.states[0].updates,[0]);assert.equal(s.states[0].getCurrent(0).trackTime,0);assert.equal(s.states[0].getCurrent(0).animation.name,source.native_spine_layers[0].animation);assert.equal(s.draws.length,1);assert.ok(s.draws[0].vertices.every(Number.isFinite));assert.ok(s.draws[0].size.every(x=>x>0));assert.equal(s.draws[0].pma,true);assert.deepEqual(s.fetches,[source.native_spine_layers[0].json,source.native_spine_layers[0].atlas]);
    assert.equal(h.images.length,source.native_spine_layers[0].atlas_pages.length+1);for(const image of h.images)assert.ok(exported.files[image.src],image.src);
    h.host.clientWidth=2560;h.observers.at(-1).callback();assert.equal(s.draws.length,2);assert.deepEqual(s.states[0].updates,[0]);mounted.dispose();assert.equal(s.textureDisposals.length,source.native_spine_layers[0].atlas_pages.length);assert.equal(h.host.children.length,0);
  }
});
test('missing original atlas page fails honestly and disposes the partial Spine wallpaper',async()=>{
  const h=harness(),s=spineHarness(h),source=structuredClone(item(1135006));source.native_spine_layers[0].atlas_pages.pop();const mounted=mountNativeSpineWallpaper(h.host,source,s.options);await assert.rejects(mounted.ready,/页面与原生绑定不一致/);assert.equal(h.host.children.length,0);
});
test('disposing pending Spine textures resolves readiness without a late mesh or retained backdrop',async()=>{
  const h=harness({autoLoad:false}),s=spineHarness(h),mounted=mountNativeSpineWallpaper(h.host,item(1135001),s.options);
  await new Promise(resolve=>setImmediate(resolve));assert.ok(h.images.length>1);mounted.dispose();assert.equal(await mounted.ready,null);assert.equal(s.draws.length,0);assert.equal(h.host.children.length,0);assert.equal(h.images.every(image=>image.onload===null),true);
});
