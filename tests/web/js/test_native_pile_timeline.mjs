import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_PILE_TIMELINE} from '../../../clients/web/assets/mac-duel-effects/pile-timeline-data.js';
import {createNativePileTimeline,sampleNativePileTrack} from '../../../clients/web/native-pile-timeline.js';

const visible=node=>{for(let current=node;current;current=current.parent)if(!current.visible)return false;return true;};

test('all twelve original grave/remove timeline variants retain publisher meshes, clips and one fixed flash burst',()=>{
  const variants=Object.entries(NATIVE_PILE_TIMELINE.variants),
    manifest=JSON.parse(readFileSync(new URL('../../../clients/web/assets/mac-duel-effects/pile-timeline-manifest.json',import.meta.url),'utf8'));
  assert.equal(variants.length,12);assert.equal(NATIVE_PILE_TIMELINE.coordinate_system,'unity-left-handed');
  for(const [name,data] of variants) {
    assert.equal(data.duration,name.startsWith('DuelFrom')?583.333333:500);
    assert.equal(data.renderers.length,6);assert.equal(Object.keys(data.geometries).length,3);assert.equal(data.layers.length,1);
    // The publisher deliberately mutes the transform track on Grave03–05;
    // those concurrent cards keep their static pose and animate their tint.
    if(!/^DuelToGrave0[345]$/.test(name)) {
      assert.ok(data.tracks.some(track=>track.property==='position'));
      assert.ok(data.tracks.some(track=>track.property==='rotation'));
      assert.ok(data.tracks.some(track=>track.property==='scale'));
    }
    assert.ok(data.tracks.some(track=>track.property==='color'));
    assert.ok(data.tracks.some(track=>track.property==='active'));
    const source=readFileSync(new URL('../../../'+data.source_bundle,import.meta.url));
    assert.equal(createHash('sha256').update(source).digest('hex'),data.source_sha256);
  }
  for(const item of manifest.items) {
    const asset=readFileSync(new URL('../../../clients/web'+item.path,import.meta.url));
    assert.equal(createHash('sha256').update(asset).digest('hex'),item.sha256);
  }
});

test('native source pile effects follow original rise, rotation and fade tracks at the supplied world anchor',()=>{
  const requests=[],textures=new Map(),data=NATIVE_PILE_TIMELINE.variants.DuelFromGrave01,
    effect=createNativePileTimeline({prefab:'DuelFromGrave01',card:{code:89631139},position:new THREE.Vector3(12,.2,20),
      rotation:new THREE.Quaternion(),backURL:'/assets/own-protector.png',loadTexture:url=>{requests.push(url);const texture=new THREE.Texture();textures.set(url,texture);return texture;}}),
    offsetIndex=data.nodes.findIndex(node=>node.name==='Offset'),offset=effect.nodes[offsetIndex],
    track=data.tracks.find(track=>track.node===offsetIndex&&track.property==='position');
  try {
    assert.deepEqual(effect.root.position.toArray(),[12,.2,20]);
    assert.deepEqual(new Set(requests.filter(url=>url.startsWith('/card-'))),new Set(['/card-image/89631139']));
    assert.ok(requests.includes('/assets/own-protector.png'));
    assert.equal(visible(offset),false,'the original activation track holds the Offset hidden until166.667ms');
    effect.update(200);assert.equal(visible(offset),true);
    assert.deepEqual(offset.position.toArray(),sampleNativePileTrack(track,200).map((value,axis)=>axis===2?-value:value));
    const world=offset.getWorldPosition(new THREE.Vector3());
    assert.ok(Math.abs(world.y-(.2-10+8.866398))<1e-6,'the source dummy rises from below the pile without a substitute trajectory');
    const colorTrack=data.tracks.find(track=>track.property==='color'),mesh=effect.nodes[colorTrack.node].children.find(child=>child.isMesh),color=sampleNativePileTrack(colorTrack,200);
    assert.equal(mesh.material.opacity,color[3]);
    const flash=effect.nodes.flatMap(node=>node.children).find(child=>child.userData.kind==='native-pile-flash');
    assert.ok(flash);assert.equal(visible(flash),true,'the original ControlPlayableAsset activates the flash source after its parent Offset appears');
    effect.update(583.334);assert.equal(effect.root.visible,false);
  } finally {effect.dispose();}
});

test('pile effects require the full public image and keep an unresolved native front hidden',()=>{
  const pending=new THREE.Texture();pending.userData.assetReady=false;
  const effect=createNativePileTimeline({prefab:'DuelToGrave01',card:{code:89631139},loadTexture:url=>url==='/card-image/89631139'?pending:new THREE.Texture()});
  try {
    effect.update(100);
    const fronts=[];effect.root.traverse(object=>{if(object.userData.kind==='native-pile-front')fronts.push(object);});
    assert.equal(fronts.length,1);assert.equal(visible(fronts[0]),false);
    pending.userData.assetReady=true;effect.update(101);assert.equal(visible(fronts[0]),true);
    assert.equal(fronts[0].material.map,pending);
  } finally {effect.dispose();}
});

test('concurrent native target effects keep independent roots and release their own meshes once',()=>{
  const scene=new THREE.Scene(),effects=[1,3,5].map(index=>createNativePileTimeline({prefab:`DuelToExclude0${index}`,card:{code:0},loadTexture:()=>new THREE.Texture()})),
    resources=new Set();let disposed=0;
  for(const effect of effects) {
    scene.add(effect.root);effect.root.traverse(object=>{if(object.isMesh)for(const resource of [object.geometry,object.material])resources.add(resource);});
  }
  for(const resource of resources)resource.addEventListener('dispose',()=>disposed++);
  effects[0].update(100);effects[1].update(300);effects[2].update(450);
  assert.equal(scene.children.length,3);
  effects[1].dispose();assert.equal(scene.children.length,2);assert.equal(effects[0].root.parent,scene);assert.equal(effects[2].root.parent,scene);
  for(const effect of effects){effect.dispose();effect.dispose();}
  assert.equal(scene.children.length,0);assert.equal(disposed,resources.size);
});
