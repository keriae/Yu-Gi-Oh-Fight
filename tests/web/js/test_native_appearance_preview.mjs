import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {resolveNativeAppearancePreview,mountNativeAppearancePreview,NATIVE_APPEARANCE_CAMERA,nativeAppearanceLightDirection} from '../../../clients/web/native-appearance-preview.js';
const variant=(category,id)=>({id:String(id),side_models:Object.fromEntries(['near','far'].map(side=>[side,{model:`/assets/mac-appearance/${category}/models/${id}/${side}/model.json`}]))});
const grave=variant('grave',1100001),stand=variant('stand',1110001),field={...variant('field',1090001),field_attachments:{grave,stand}},mate={id:'1003003',model:'/assets/mac-appearance/mate/models/1003003/model.json'},catalog={defaults:{field:'1090001',grave:'1100001',stand:'1110001',mate:'1003003'},categories:{field:[field],grave:[grave],stand:[stand],mate:[mate]},variants:{mate:[]}};
const readModel=url=>JSON.parse(fs.readFileSync(new URL('../../../clients/web'+url.split('?')[0],import.meta.url),'utf8'));
function harness(selection,overrides={}) {
  const host={clientWidth:640,clientHeight:360,children:[],replaceChildren(...children){this.children=children;}},requests=[],frames=[],cancelled=[];let renderer,disconnected=0;
  class Renderer {constructor(options){renderer=this;this.options=options;this.domElement={style:{},setAttribute(){}};this.renders=0;this.disposals=0;}setPixelRatio(){}setSize(w,h){this.size=[w,h];}render(){this.renders++;}dispose(){this.disposals++;}forceContextLoss(){this.lost=true;}}
  class Loader {load(url,callback){const texture=new THREE.Texture();queueMicrotask(()=>callback(texture));return texture;}}
  class Observer {constructor(callback){this.callback=callback;}observe(){}disconnect(){disconnected++;}}
  const mounted=mountNativeAppearancePreview(host,selection,{three:{...THREE,WebGLRenderer:Renderer,TextureLoader:Loader},ResizeObserver:Observer,requestAnimationFrame:callback=>(frames.push(callback),frames.length),cancelAnimationFrame:id=>cancelled.push(id),fetch:async url=>{requests.push(url);return {ok:true,json:async()=>readModel(url)};},...overrides});
  return {host,requests,frames,cancelled,mounted,get renderer(){return renderer;},get disconnected(){return disconnected;}};
}

test('preview resolves zero defaults, optional absence, field inheritance and genuine premium form metadata',()=>{
  const resolved=resolveNativeAppearancePreview(catalog,{field:'0',grave:'0',stand:'0',mate:'0'});assert.equal(resolved.field,field);assert.equal(resolved.grave,grave);assert.equal(resolved.stand,undefined);assert.equal(resolved.mate,undefined);
  const inherited=resolveNativeAppearancePreview(catalog,{stand:'8888',grave:'8888',mate:'0'});assert.equal(inherited.stand.inherit_field,true);assert.equal(inherited.grave.id,'8888');
  assert.throws(()=>resolveNativeAppearancePreview(catalog,{field:'999999'}),/未安装/);
  const unavailable={...catalog,categories:{...catalog.categories,grave:[{id:'1100001',image:'/icon.png'}]}};assert.throws(()=>resolveNativeAppearancePreview(unavailable,{stand:'0',mate:'0'}),/未导出三维模型/);
});
test('an unavailable saved sleeve reports its reason before creating a scene or loading models',async()=>{
  const sleeve={id:'1075007',image:'/black.png',preview_unavailable:true,
    preview_unavailable_reason:'原生卡套图像尚未提供，暂不能预览或选用。'},
    c={...catalog,categories:{...catalog.categories,protector:[sleeve]}};
  const h=harness({catalog:c,category:'protector',values:{protector:'1075007'}});
  await assert.rejects(h.mounted.ready,/资源未就绪.*图像尚未提供/);
  assert.equal(h.requests.length,0);assert.equal(h.renderer,undefined);
  assert.equal(h.host.children.length,0);h.mounted.dispose();
});

test('near-only native preview uses the original camera and binds field, grave, stand and real mate',async()=>{
  const h=harness({catalog,category:'stand',values:{stand:'8888',grave:'8888'}}),scene=await h.mounted.ready;
  assert.ok(scene);assert.equal(h.requests.length,4);assert.ok(h.requests.every(url=>!url.includes('/far/')));assert.equal(scene.getObjectByName('native-field-far'),undefined);
  assert.equal(h.renderer.toneMapping,THREE.NoToneMapping,'native isolated camera has post-processing disabled');assert.equal(h.renderer.toneMappingExposure,1);
  assert.equal(h.renderer.options.antialias,false,'native isolated camera disables MSAA');
  const near=scene.getObjectByName('native-field-near');assert.equal(near.children.length,4);assert.ok(scene.getObjectByName('native-mate-near'));assert.equal(h.mounted.rotate,undefined,'native field preview has no artificial rotation control');
  const camera=h.mounted.camera;assert.equal(camera.fov,40);assert.equal(camera.near,.1);assert.equal(camera.far,1200);assert.deepEqual(camera.position.toArray(),NATIVE_APPEARANCE_CAMERA.position);assert.ok(Math.abs(camera.rotation.x+62*Math.PI/180)<1e-12);assert.equal(camera.aspect,640/360);
  scene.updateMatrixWorld(true);const anchor=scene.getObjectByName('native-mate-anchor-near');assert.ok(Math.abs(anchor.getWorldPosition(new THREE.Vector3()).y-2.9852724)<.00001);
  h.host.clientWidth=320;h.host.clientHeight=400;h.mounted.resize();assert.equal(camera.aspect,.8);assert.equal(camera.fov,40);assert.deepEqual(h.renderer.size,[320,400]);
  h.frames[0](100);h.frames.at(-1)(150);assert.ok(h.renderer.renders>1);
  h.mounted.dispose();h.mounted.dispose();assert.equal(h.disconnected,1);assert.equal(h.renderer.disposals,1);assert.equal(h.host.children.length,0);assert.ok(h.cancelled.length);
});

test('hiding the selected stand changes the actual native mate attachment height',async()=>{
  const h=harness({catalog,category:'stand',values:{stand:'0',grave:'0'}});const scene=await h.mounted.ready;scene.updateMatrixWorld(true);
  assert.ok(!h.requests.some(url=>url.includes('/stand/')));const anchor=scene.getObjectByName('native-mate-anchor-near');assert.ok(Math.abs(anchor.getWorldPosition(new THREE.Vector3()).y-1.2021205)<.00001);
  assert.equal(scene.getObjectByName('native-field-near').children.length,3);h.mounted.dispose();
});

test('native directional rays reflect Z without treating Three rotation as a light direction',()=>{
  for(const [angles,expected] of [[[90,0,0],[0,-1,0]],[[0,90,0],[1,0,0]],[[0,0,90],[0,0,-1]]]){
    const actual=nativeAppearanceLightDirection(THREE,angles);assert.ok(actual.distanceTo(new THREE.Vector3(...expected))<1e-12);assert.ok(Math.abs(actual.length()-1)<1e-12);
  }
});

test('retiring an async preview prevents a late source response from mounting or scheduling work',async()=>{
  let resolveSource;const h=harness({catalog,values:{stand:'0',mate:'0'}},{fetch:async url=>{await new Promise(resolve=>resolveSource=resolve);return {ok:true,json:async()=>readModel(url)};}});
  h.mounted.dispose();resolveSource();assert.equal(await h.mounted.ready,null);assert.equal(h.host.children.length,0);assert.equal(h.frames.length,0);assert.equal(h.renderer.disposals,1);
});

test('native appearance previews render at the menu cap instead of display refresh',async()=>{
  const h=harness({catalog,values:{stand:'0',mate:'0'}});await h.mounted.ready;
  const before=h.renderer.renders;
  for(let i=0;i<=120;i++)h.frames.at(-1)(i*1000/120);
  assert.equal(h.renderer.renders-before,31);
  h.mounted.dispose();
});

test('zero grave uses the native default attachment when standalone grave icons are not yet exported',()=>{
  const early={...catalog,defaults:{...catalog.defaults,grave:'0'},categories:{...catalog.categories,grave:[]}};
  const result=resolveNativeAppearancePreview(early,{grave:'0',stand:'0',mate:'0'});assert.equal(result.grave,field.field_attachments.grave);assert.equal(result.grave.id,'1100001');
});

test('a nondefault field loads its own authored geometry and exact matching grave and stand',async()=>{
  const alternateGrave=variant('grave',1100002),alternateStand=variant('stand',1110002),alternateField={...variant('field',1090002),field_attachments:{grave:alternateGrave,stand:alternateStand}},
    expanded={...catalog,categories:{...catalog.categories,field:[field,alternateField],grave:[grave,alternateGrave],stand:[stand,alternateStand]}};
  assert.equal(resolveNativeAppearancePreview(expanded,{field:'1090002',grave:'0',stand:'0',mate:'0'}).grave,grave,'zero grave stays the default independently of the selected field');
  const h=harness({catalog:expanded,values:{field:'1090002',grave:'8888',stand:'8888'}}),scene=await h.mounted.ready;
  const selectedModel=readModel(alternateField.side_models.near.model),defaultModel=readModel(field.side_models.near.model),near=scene.getObjectByName('native-field-near');
  assert.deepEqual(new Set(h.requests),new Set([alternateField.side_models.near.model,alternateGrave.side_models.near.model,alternateStand.side_models.near.model,mate.model]));
  const vertexCount=near.children[0].children.reduce((total,mesh)=>total+mesh.geometry.attributes.position.count,0);
  assert.equal(vertexCount,selectedModel.meshes.reduce((total,mesh)=>total+mesh.positions.length/3,0));
  assert.notEqual(vertexCount,defaultModel.meshes.reduce((total,mesh)=>total+mesh.positions.length/3,0));
  const matrix=new THREE.Matrix4();for(const chain of [selectedModel.anchors.POS_AvatarStand_near,readModel(alternateStand.side_models.near.model).anchors.POS_Avatar_near])for(const transform of chain)matrix.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...transform.position),new THREE.Quaternion(...transform.rotation),new THREE.Vector3(...transform.scale)));
  const expected=new THREE.Vector3().setFromMatrixPosition(matrix);expected.z=-expected.z;scene.updateMatrixWorld(true);
  assert.ok(scene.getObjectByName('native-mate-anchor-near').getWorldPosition(new THREE.Vector3()).distanceTo(expected)<.00001);
  h.mounted.dispose();
});
