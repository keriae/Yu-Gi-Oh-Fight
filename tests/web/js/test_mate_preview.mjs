import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as THREE from "../../../clients/web/lib/three/three.module.min.js";
import {validateNativeMateModel,nativeMateFraming,nativeMateTextureURL,buildNativeMateRig,mountNativeMatePreview} from "../../../clients/web/mate-preview.js";
const model=()=>({schema:1,materials:[{name:"native"}],meshes:[{positions:[0,0,0,1,0,0,0,1,0],normals:[0,0,1,0,0,1,0,0,1],uv:[0,0,1,0,0,1],indices:[0,1,2],groups:[{start:0,count:3,material:0}],transforms:[{position:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1]}]}]});
test("model validator accepts the original exported rabbit and all material submeshes",()=>{
  const rabbit=JSON.parse(fs.readFileSync(new URL("../../../clients/web/assets/mac-appearance/mate/models/1000001/model.json",import.meta.url)));
  assert.equal(validateNativeMateModel(rabbit),rabbit);assert.equal(rabbit.id,"1000001");assert.equal(rabbit.meshes[0].positions.length/3,6853);assert.equal(rabbit.meshes[0].groups.length,5);assert.equal(rabbit.animation_support,"native-idle");assert.ok(rabbit.materials.every(m=>m.textures.color.path));
});
test("model validation rejects malformed vertices, triangles, transforms and groups",()=>{
  for(const corrupt of[m=>m.meshes[0].positions[0]=NaN,m=>m.meshes[0].indices[2]=3,m=>m.meshes[0].indices.pop(),m=>m.meshes[0].transforms[0].rotation.pop(),m=>m.meshes[0].groups[0].count=6,m=>m.meshes[0].groups[0].material=1,m=>m.meshes[0].uv.pop()]){const m=model();corrupt(m);assert.throws(()=>validateNativeMateModel(m));}
});
test("orthographic framing fits native width and height, including rotated model width",()=>{
  for(const[w,h]of[[640,460],[100,460],[1000,100]]){const fit=nativeMateFraming({min:[-4,0,-3],max:[4,10,3]},w,h);assert.deepEqual(fit.center,[0,5,0]);assert.ok(fit.top-fit.bottom>=10);assert.ok(fit.right-fit.left>=10);assert.ok(fit.distance>10);}
});
test("texture mapping supports a custom resource adapter and excludes external and escaped paths",()=>{
  assert.equal(nativeMateTextureURL({path:"mate/models/1000001/a.png"}),"/assets/mac-appearance/mate/models/1000001/a.png");assert.equal(nativeMateTextureURL({path:"a.png"},{model_textures:{"a.png":"/appearance/mate/1000001-texture-0.png"}}),"/appearance/mate/1000001-texture-0.png");for(const path of["../outside.png","https://outside/a.png","//outside/a.png","/outside.png","a\\b.png"]){assert.equal(nativeMateTextureURL({path}),"");}
});

const nativeModel=id=>JSON.parse(fs.readFileSync(new URL(`../../../clients/web/assets/mac-appearance/mate/models/${id}/model.json`,import.meta.url)));
test("all 104 exported native poses and curves validate, including static native idle",()=>{
  const folder=new URL("../../../clients/web/assets/mac-appearance/mate/models/",import.meta.url);
  const ids=fs.readdirSync(folder).filter(id=>fs.existsSync(new URL(`${id}/model.json`,folder)));
  assert.equal(ids.length,104);let animated=0;
  for(const id of ids){const m=nativeModel(id);try{validateNativeMateModel(m);}catch(e){throw new Error(`${id}: ${e.message}`);}animated+=m.animation_support==="native-idle"?1:0;}
  assert.equal(animated,100);
});
test("native rig rejects cyclic bones, corrupt bind matrices and malformed animation samples",()=>{
  for(const corrupt of[m=>m.animation.nodes[0].parent=0,m=>m.meshes.find(s=>s.skin).skin.inverse_bind_matrices[0].pop(),m=>m.animation.tracks[0].values.pop(),m=>m.animation.tracks[0].times[1]=-1,m=>m.meshes.find(s=>s.skin).skin.indices[0]=9000]){const m=nativeModel("1003003");corrupt(m);assert.throws(()=>validateNativeMateModel(m));}
});
test("real Three skinning matches native baked first pose before and after reflected stage framing",()=>{
  for(const id of ["1000001","1000024","1003003"]){
    const model=nativeModel(id),rig=buildNativeMateRig(THREE,model,[new THREE.MeshBasicMaterial()]);
    for(const framed of[false,true]){
      if(framed){rig.group.scale.z=-1;rig.group.position.set(7,-3,5);rig.group.rotation.y=.4;}rig.update();
      for(let mi=0;mi<model.meshes.length;mi++){
        const data=model.meshes[mi],mesh=rig.meshes[mi],nativeMatrix=new THREE.Matrix4();
        for(const t of data.transforms)nativeMatrix.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...t.position),new THREE.Quaternion(...t.rotation),new THREE.Vector3(...t.scale)));
        for(let vi=0;vi<data.positions.length/3;vi+=17){
          const expected=new THREE.Vector3().fromArray(data.positions,vi*3).applyMatrix4(nativeMatrix).applyMatrix4(rig.group.matrixWorld),actual=mesh.getVertexPosition(vi,new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
          assert.ok(actual.distanceTo(expected)<.0001,`${id}/${mi}/${vi}: ${actual.distanceTo(expected)}`);
        }
      }
    }rig.dispose();
  }
});
test("original idle and blink animate through real tracks and loop without fabricated motion",()=>{
  const model=nativeModel("1003003"),rig=buildNativeMateRig(THREE,model,[new THREE.MeshBasicMaterial()]);
  const initial=rig.nodes.map(n=>n.quaternion.toArray()),morph=model.animation.morph_tracks[0],mesh=rig.meshes[morph.mesh];
  let blinkChanged=false,poseChanged=false;
  for(let i=0;i<100;i++){rig.update(.04);blinkChanged ||= Math.abs(mesh.morphTargetInfluences[morph.morph]-(model.meshes[morph.mesh].morph_weights?.[morph.morph]||0))>.01;poseChanged ||=rig.nodes.some((n,j)=>n.quaternion.toArray().some((v,k)=>Math.abs(v-initial[j][k])>.001));}
  assert.ok(blinkChanged);assert.ok(poseChanged);rig.update(0);
  for(let i=0;i<initial.length;i++)for(let j=0;j<4;j++)assert.ok(Math.abs(rig.nodes[i].quaternion.toArray()[j]-initial[i][j])<.00001);
  rig.dispose();
  const still=buildNativeMateRig(THREE,nativeModel("1001003"),[new THREE.MeshBasicMaterial()]);assert.equal(still.mixer,null);still.dispose();
});

test("native mate rendering respects the menu cap and pauses for reduced motion",async()=>{
  const pending=new Map(),listeners=new Map(),motionListeners=new Map();let frameId=0,renderer;
  const doc={hidden:false,createElement:()=>({setAttribute(){}}),addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)};
  const motion={matches:false,addEventListener:(name,callback)=>motionListeners.set(name,callback),removeEventListener:name=>motionListeners.delete(name)};
  const host={ownerDocument:doc,clientWidth:640,clientHeight:460,appendChild(){},replaceChildren(){}};
  class Renderer {constructor(){renderer=this;this.domElement={dataset:{},setAttribute(){}};this.renders=0;}setPixelRatio(){}setSize(){}render(){this.renders++;}dispose(){}forceContextLoss(){}}
  class Loader {async loadAsync(){return new THREE.Texture();}}
  const preview=mountNativeMatePreview(host,{id:'1003003'}, {three:{...THREE,WebGLRenderer:Renderer,TextureLoader:Loader},matchMedia:()=>motion,
    requestAnimationFrame:callback=>{pending.set(++frameId,callback);return frameId;},cancelAnimationFrame:id=>pending.delete(id),
    fetch:async()=>({ok:true,json:async()=>nativeModel('1003003')})});
  assert.ok(await preview.ready);const before=renderer.renders;
  const tick=time=>{const callbacks=[...pending.values()];pending.clear();for(const callback of callbacks)callback(time);};
  for(let i=0;i<=120;i++)tick(i*1000/120);
  assert.equal(renderer.renders-before,31);
  motion.matches=true;motionListeners.get('change')();assert.equal(pending.size,0);
  motion.matches=false;motionListeners.get('change')();tick(5000);assert.equal(renderer.renders-before,32);
  preview.dispose();assert.equal(pending.size,0);assert.equal(listeners.size,0);assert.equal(motionListeners.size,0);
});
