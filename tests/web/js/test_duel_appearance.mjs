import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {nativeAppearanceDescriptor,mountNativeDuelAppearance} from '../../../clients/web/duel-appearance.js';
import {nativeHeldCardIcons} from '../../../clients/web/duel-scene.js';

const variants=(category,id)=>({id:String(id),side_models:Object.fromEntries(['near','far'].map(side=>[side,{model:`/assets/mac-appearance/${category}/models/${id}/${side}/model.json`}]))});
const appearance={field:{...variants('field',1090001),field_attachments:{grave:variants('grave',1100001),stand:variants('stand',1110001)}},grave:{id:'8888',inherit_field:true},stand:{id:'8888',inherit_field:true}};

test('8888 retains each selected field attachment and does not reuse a thumbnail as geometry',()=>{
  assert.match(nativeAppearanceDescriptor(appearance,'grave','far').model,/grave\/models\/1100001\/far/);
  assert.match(nativeAppearanceDescriptor(appearance,'stand').model,/stand\/models\/1110001\/near/);
  assert.equal(nativeAppearanceDescriptor({field:{image:'/thumb.png'},grave:{id:'8888'}},'grave'),null);
});

test('integrated scenes keep ownership, while fallback mounts genuine two-sided fields and native attachment anchors',async()=>{
  const scene=new THREE.Scene(),requests=[],textures=[],changes=[];
  class Loader {load(url,onLoad){const texture=new THREE.Texture();textures.push(texture);queueMicrotask(()=>onLoad(texture));return texture;}}
  const fallback=mountNativeDuelAppearance(scene,{
    three:{...THREE,TextureLoader:Loader},
    onChange:change=>changes.push(change),
    fetch:async(url,options)=>{
      requests.push({url,options});
      return {ok:true,json:async()=>JSON.parse(fs.readFileSync(new URL('../../../clients/web'+url,import.meta.url),'utf8'))};
    }
  });
  const state={players:[{appearance},{appearance}],scene_enabled:true};
  await fallback.update(state);assert.equal(requests.length,0);
  await fallback.update({...state,scene_enabled:false});
  assert.deepEqual(fallback.readySides,[0,1]);assert.equal(requests.length,6);
  assert.ok(requests.every(request=>request.options.credentials==='same-origin'));
  const root=scene.getObjectByName('native-original-appearance');assert.equal(root.scale.z,-1);
  const near=root.getObjectByName('native-field-near'),far=root.getObjectByName('native-field-far');
  assert.ok(near.children.length>=3&&far.children.length>=3);assert.equal(near.children[0].children.length,70);assert.equal(far.children[0].children.length,67);
  assert.equal(near.getObjectByName('GetLightDummy'),undefined);assert.equal(far.getObjectByName('GetLightDummy'),undefined);
  assert.ok(near.children[1].position.length()>10,'grave uses exported POS_Grave anchor');
  await fallback.update({...state,scene_enabled:false},{viewer:1,enabled:false});assert.equal(root.rotation.y,Math.PI);assert.equal(requests.length,6);
  let disposed=0;for(const texture of textures)texture.addEventListener('dispose',()=>disposed++);
  fallback.dispose();fallback.dispose();assert.equal(disposed,textures.length);assert.equal(scene.children.length,0);
});

test('held card information uses native icons only for publicly face-up field cards',()=>{
  assert.deepEqual(nativeHeldCardIcons({code:1,type:1,attribute:16,position:1},'monster'),['/assets/mac-card-templates/attributeLight.png','/assets/mac-card-templates/typeLevel.png']);
  assert.deepEqual(nativeHeldCardIcons({code:0,type:1,attribute:32,position:8},'monster'),[]);
  assert.deepEqual(nativeHeldCardIcons({code:1,type:1,attribute:32,position:8},'monster'),[]);
  assert.deepEqual(nativeHeldCardIcons({code:1,type:2|0x80000,position:1},'spell'),['/assets/mac-card-templates/attributeSpell.png','/assets/mac-card-templates/typeField.png']);
});

const readModel=url=>JSON.parse(fs.readFileSync(new URL('../../../clients/web'+url,import.meta.url),'utf8'));
const mateAppearance={...appearance,mate:{id:'1003003',model:'/assets/mac-appearance/mate/models/1003003/model.json'}};
const chainMatrix=chain=>{
  const result=new THREE.Matrix4();
  for(const t of chain)result.multiply(new THREE.Matrix4().compose(new THREE.Vector3(...t.position),new THREE.Quaternion(...t.rotation),new THREE.Vector3(...t.scale)));
  return result;
};
function appearanceHarness(overrides={}) {
  const scene=new THREE.Scene(),requests=[],errors=[],changes=[];
  class Loader {load(url,onLoad){const texture=new THREE.Texture();queueMicrotask(()=>onLoad(texture));return texture;}}
  const mounted=mountNativeDuelAppearance(scene,{three:{...THREE,TextureLoader:Loader},fetch:async(url,options)=>{requests.push(url);return {ok:true,json:async()=>readModel(url)};},onError:error=>errors.push(error),onChange:change=>changes.push(change),...overrides});
  return {scene,requests,errors,changes,mounted};
}

function assertNativeMateWorldPose(scene,side,fieldChain,standChain=[]) {
  scene.updateMatrixWorld(true);
  const anchor=scene.getObjectByName('native-mate-anchor-'+side),model=readModel(mateAppearance.mate.model),group=scene.getObjectByName('native-mate-'+side),data=model.meshes.find(m=>m.skin),mesh=group.getObjectByName(data.name);
  const sourceMatrix=chainMatrix(data.transforms),root=scene.getObjectByName('native-original-appearance'),expectedAnchor=root.matrixWorld.clone().multiply(chainMatrix(fieldChain)).multiply(chainMatrix(standChain));
  assert.ok(anchor.matrixWorld.elements.every((value,index)=>Math.abs(value-expectedAnchor.elements[index])<1e-6),'uses the source anchor chains');
  for(let vertex=0;vertex<data.positions.length/3;vertex+=Math.max(1,Math.floor(data.positions.length/3/20))){
    const expected=new THREE.Vector3().fromArray(data.positions,vertex*3).applyMatrix4(sourceMatrix).applyMatrix4(anchor.matrixWorld),actual=mesh.getVertexPosition(vertex,new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
    assert.ok(actual.distanceTo(expected)<.0001,`${side} native anchored vertex ${vertex}: ${actual.distanceTo(expected)}`);
  }
}

test('integrated themes load real mates on native default-field anchors with separate skeletons',async()=>{
  const harness=appearanceHarness(),state={scene_enabled:true,scene_id:'duel-city',players:[{appearance:mateAppearance},{appearance:mateAppearance}]};
  await harness.mounted.update(state);
  assert.deepEqual(harness.errors,[]);assert.deepEqual(harness.mounted.readySides,[]);assert.deepEqual(harness.mounted.readyMateSides,[0,1]);
  assert.equal(harness.requests.length,3,'near/far anchor models plus one cached mate source');
  assert.ok(!harness.requests.some(url=>url.includes('/stand/')||url.includes('/grave/')),'integrated themes omit native decorative roots');
  const root=harness.scene.getObjectByName('native-original-appearance');assert.equal(root.visible,true);assert.equal(root.scale.z,-1);
  for(const side of ['near','far'])assertNativeMateWorldPose(harness.scene,side,readModel(`/assets/mac-appearance/field/models/1090001/${side}/model.json`).anchors[`POS_Avatar_${side}`]);
  const near=harness.scene.getObjectByName('native-mate-near'),far=harness.scene.getObjectByName('native-mate-far');
  const nearSkin=near.getObjectByProperty('isSkinnedMesh',true),farSkin=far.getObjectByProperty('isSkinnedMesh',true);
  assert.notEqual(nearSkin.skeleton.bones[0],farSkin.skeleton.bones[0]);
  const bones=near.getObjectsByProperty('isBone',true),first=bones.map(bone=>bone.quaternion.toArray());let changed=false;
  for(let frame=0;frame<20;frame++){harness.mounted.tick(.05);changed ||=bones.some((bone,index)=>bone.quaternion.toArray().some((value,component)=>Math.abs(value-first[index][component])>.00001));}
  assert.ok(changed,'real idle advances during combat');
  await harness.mounted.update(state,{viewer:1});assert.equal(root.rotation.y,Math.PI);assert.equal(harness.requests.length,3);
  let disposed=0;near.traverse(object=>{if(object.geometry)object.geometry.addEventListener('dispose',()=>disposed++);});
  harness.mounted.dispose();assert.ok(disposed>0);assert.equal(harness.scene.children.length,0);
});

test('fallback mates use the native field stand chain and preserve both field readiness and pose',async()=>{
  const harness=appearanceHarness(),state={scene_enabled:false,players:[{appearance:mateAppearance},{appearance:mateAppearance}]};
  await harness.mounted.update(state);assert.deepEqual(harness.errors,[]);assert.deepEqual(harness.mounted.readySides,[0,1]);assert.deepEqual(harness.mounted.readyMateSides,[0,1]);
  for(const side of ['near','far']){
    const field=readModel(`/assets/mac-appearance/field/models/1090001/${side}/model.json`),stand=readModel(`/assets/mac-appearance/stand/models/1110001/${side}/model.json`);
    assertNativeMateWorldPose(harness.scene,side,field.anchors[`POS_AvatarStand_${side}`],stand.anchors[`POS_Avatar_${side}`]);
    const anchor=harness.scene.getObjectByName('native-mate-anchor-'+side);assert.ok(Math.abs(anchor.getWorldPosition(new THREE.Vector3()).y-2.9852724)<.00001);
  }
  harness.mounted.dispose();
});

test('missing exported mate anchors report a failure and never place a mate at invented coordinates',async()=>{
  const harness=appearanceHarness({fetch:async url=>({ok:true,json:async()=>{const model=readModel(url);if(url.includes('/field/'))delete model.anchors;return model;}})});
  await harness.mounted.update({scene_enabled:true,players:[{appearance:mateAppearance},{appearance:mateAppearance}]});
  assert.equal(harness.errors.length,2);assert.deepEqual(harness.mounted.readyMateSides,[]);assert.equal(harness.scene.getObjectByName('native-mate-near'),undefined);harness.mounted.dispose();
});

test('combat preserves the installed mate root scale rather than applying a display fit',async()=>{
  const selected={...appearance,mate:{id:'1000034',model:'/assets/mac-appearance/mate/models/1000034/model.json'}},model=readModel(selected.mate.model),index=model.animation.nodes.findIndex(node=>node.parent===null),harness=appearanceHarness();
  await harness.mounted.update({scene_enabled:true,players:[{appearance:selected},{appearance:selected}]});
  assert.deepEqual(harness.errors,[]);
  for(const side of ['near','far']){
    const group=harness.scene.getObjectByName('native-mate-'+side),bone=group.getObjectByName('native-node-'+index);
    assert.deepEqual(group.scale.toArray(),[1,1,1]);assert.deepEqual(group.position.toArray(),[0,0,0]);
    assert.deepEqual(bone.scale.toArray(),model.animation.nodes[index].scale);assert.deepEqual(bone.scale.toArray(),[1.2,1.2,1.2]);
  }
  harness.mounted.dispose();
});

test('a late previous mate load cannot replace the current player appearance',async()=>{
  let releaseOld,requestedOld;
  const pending=new Promise(resolve=>requestedOld=resolve),harness=appearanceHarness({fetch:async url=>{
    if(url===mateAppearance.mate.model){requestedOld();await new Promise(resolve=>releaseOld=resolve);}
    return {ok:true,json:async()=>readModel(url)};
  }}),oldState={scene_enabled:true,players:[{appearance:mateAppearance},{appearance:mateAppearance}]};
  const older=harness.mounted.update(oldState);await pending;
  const selected={...appearance,mate:{id:'1001003',model:'/assets/mac-appearance/mate/models/1001003/model.json'}};
  await harness.mounted.update({scene_enabled:true,players:[{appearance:selected},{appearance:selected}]});
  releaseOld();await older;
  assert.deepEqual(harness.errors,[]);assert.deepEqual(harness.mounted.readyMateSides,[0,1]);
  for(const side of ['near','far'])assert.equal(harness.scene.getObjectByName('native-mate-'+side).getObjectsByProperty('isBone',true).length,0,'retains the selected native static mate');
  harness.mounted.dispose();assert.equal(harness.scene.children.length,0);
});

test('model revision keys the source request and invalidates a previously cached mate',async()=>{
  const urls=[],harness=appearanceHarness({fetch:async url=>{urls.push(url);return {ok:true,json:async()=>readModel(url.split('?')[0])};}});
  for(const revision of ['0123456789abcdef','fedcba9876543210']){
    const selected={...mateAppearance,mate:{...mateAppearance.mate,model_revision:revision}};
    await harness.mounted.update({scene_enabled:true,players:[{appearance:selected},{appearance:selected}]});
  }
  const mateRequests=urls.filter(url=>url.includes('/mate/'));
  assert.deepEqual(mateRequests,[mateAppearance.mate.model+'?v=0123456789abcdef',mateAppearance.mate.model+'?v=fedcba9876543210']);
  assert.deepEqual(harness.errors,[]);harness.mounted.dispose();
});
