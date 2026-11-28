import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {resolveDuelSceneId,duelSceneChoices} from '../../../clients/web/duel-scenes.js';
import {createLightDuelCourt,LIGHT_DUEL_COURT} from '../../../clients/web/light-duel-court.js';
import {cardPosition} from '../../../clients/web/duel-scene.js';

function fixture() {
  const owned=[];
  const court=createLightDuelCourt(THREE,value=>{owned.push(value);return value;});
  return {court,owned,dispose:()=>owned.forEach(value=>value.dispose())};
}
function snapshot(root) {
  const state=[];
  root.traverse(object=>state.push({name:object.name,position:object.position.toArray(),
    rotation:object.rotation.toArray(),scale:object.scale.toArray(),
    opacity:object.material?.opacity}));
  return state;
}

test('theme defaults select Star Court only for light and keep every explicit older scene',()=>{
  assert.equal(resolveDuelSceneId('light'),'light-court');
  assert.equal(resolveDuelSceneId('classic'),'duel-city');
  for(const theme of ['light','classic']) for(const scene of ['classic','duel-city','battle-academy','ancient-egypt','skyscraper'])
    assert.equal(resolveDuelSceneId(theme,scene),scene);
  assert.equal(resolveDuelSceneId('classic','light-court'),'duel-city');
  assert.equal(resolveDuelSceneId('light','light-court'),'light-court');
  assert.equal(duelSceneChoices({theme:'classic'}).some(item=>item.id==='light-court'),false);
  const held=duelSceneChoices({theme:'classic',selectedScene:'light-court'}).find(item=>item.id==='light-court');
  assert.equal(held.disabled,true);assert.match(held.name,/当前使用决斗都市/);
  assert.equal(LIGHT_DUEL_COURT.id,'light-court');
  assert.equal(LIGHT_DUEL_COURT.name,'星辉决斗庭');
  assert.equal(LIGHT_DUEL_COURT.background,'/assets/light-duel-cloudsea-v3.webp');
});

test('the open cloud sea has no opaque large plane, architecture or filled central board',()=>{
  const {court,dispose}=fixture();
  try {
    const meshes=[];
    court.root.traverse(object=>{
      if(!object.isMesh)return;
      meshes.push(object);
      assert.equal(object.material.transparent,true,object.name+' is transparent');
      assert.equal(object.material.depthWrite,false,object.name+' cannot leave an opaque depth surface');
      assert.ok(!['BoxGeometry','CylinderGeometry','ExtrudeGeometry','ShapeGeometry'].includes(object.geometry.type),
        object.name+' is not a foundation, pedestal or architectural surface');
      assert.ok(!/stone-surface|foundation|perimeter|balustrade|pedestal|platform/.test(object.name));
    });
    assert.ok(meshes.length>0,'the environment contains live three-dimensional decoration');
    const wisps=meshes.filter(object=>object.name==='star-court-cloud-wisp');
    assert.ok(wisps.length>=4,'separate cloud layers replace a continuous ground sheet');
    for(const cloud of wisps) {
      assert.equal(cloud.geometry.type,'CircleGeometry','soft clouds have no rectangular edge');
      assert.ok(cloud.material.uniforms.mistAlpha.value>0&&cloud.material.uniforms.mistAlpha.value<=.08);
      assert.match(cloud.material.fragmentShader,/smoothstep[\s\S]*discard[\s\S]*vec4\(mistColor,alpha\)/,
        'a cloud fades and discards its edge instead of drawing a solid disc');
    }
    const tracks=meshes.filter(object=>object.name==='star-court-floating-star-trail');
    assert.equal(tracks.length,2,'two empty, slender orbit paths surround the space');
    for(const trail of tracks) {
      assert.equal(trail.geometry.type,'TorusGeometry');
      assert.ok(trail.geometry.parameters.tube/trail.geometry.parameters.radius<.002);
      assert.ok(trail.material.opacity<=.4);
    }
    const center=court.root.getObjectByName('star-court-central-sigil');
    assert.ok(center.children.length>0);
    center.traverse(object=>{
      assert.ok(!object.isMesh,'the central magic circle contains lines, no filled surface');
      if(object.isLine) {
        object.geometry.computeBoundingSphere();
        assert.ok(object.geometry.boundingSphere.radius<5.1,'sigil stays inside the native extra-zone gap');
      }
    });
    for(const crystal of court.root.children.filter(object=>object.name==='star-court-floating-crystal')) {
      const bounds=new THREE.Box3().setFromObject(crystal);
      assert.ok(bounds.min.x>37.1||bounds.max.x< -37.1,'floating crystal stays outside native card/pile width');
    }
  } finally {dispose();}
});

test('ornaments cannot become card, place or fixture raycast hits',()=>{
  const {court,dispose}=fixture();
  try {
    court.setActive(true);court.root.updateMatrixWorld(true);
    court.root.traverse(object=>{
      assert.equal(object.userData.nonInteractive,true);
      assert.equal(object.userData.kind,'light-court-decoration');
    });
    const raycaster=new THREE.Raycaster();
    for(const side of [0,1])for(const zone of ['monster','spell','deck','extra','grave','banished']) {
      const count=zone==='monster'?7:zone==='spell'?8:1;
      for(let sequence=0;sequence<count;sequence++) {
        const [x,,z]=cardPosition(side,zone,sequence);
        raycaster.set(new THREE.Vector3(x,100,-z),new THREE.Vector3(0,-1,0));
        assert.deepEqual(raycaster.intersectObject(court.root,true),[],zone+' decorations never intercept rule input');
      }
    }
    raycaster.set(new THREE.Vector3(-44,100,24),new THREE.Vector3(0,-1,0));
    assert.deepEqual(raycaster.intersectObject(court.root,true),[],'even a direct ornament hit is inert');
  } finally {dispose();}
});

test('inactive and disabled animation stays still, and disabling restores every authored pose',()=>{
  const {court,dispose}=fixture();
  try {
    assert.equal(court.root.visible,false);
    const initial=snapshot(court.root);
    court.tick(4);assert.deepEqual(snapshot(court.root),initial,'hidden court does not animate');
    court.setActive(true);court.tick(2);const first=snapshot(court.root);
    court.tick(4);assert.notDeepEqual(snapshot(court.root),first,'enabled floating ornaments animate');
    court.setActive(true,{animations:false});assert.deepEqual(snapshot(court.root),initial,'all crystal/orbit/glow values reset');
    court.tick(8);court.tick(120);assert.deepEqual(snapshot(court.root),initial,'disabled animation remains still');
    court.setActive(true);court.tick(3);const visible=snapshot(court.root);
    court.tick(NaN);court.tick(Infinity);assert.deepEqual(snapshot(court.root),visible,'invalid clocks cannot corrupt transforms');
    court.setActive(false);court.tick(20);assert.equal(court.root.visible,false);
    assert.deepEqual(snapshot(court.root),visible,'inactive animation remains still');
  } finally {dispose();}
});

test('every geometry and material belongs exactly once to the caller and instances share no resources',()=>{
  const first=fixture(),second=fixture();
  const disposalCounts=new Map();
  try {
    for(const {court,owned} of [first,second]) {
      assert.equal(new Set(owned).size,owned.length,'resources are registered once even when meshes share them');
      const referenced=new Set();
      court.root.traverse(object=>{
        if(object.geometry)referenced.add(object.geometry);
        if(object.material)for(const value of Array.isArray(object.material)?object.material:[object.material])referenced.add(value);
      });
      assert.deepEqual(new Set(owned),referenced,'every render resource is owned, with no unused resource');
      for(const resource of owned) {
        disposalCounts.set(resource,0);
        resource.addEventListener('dispose',()=>disposalCounts.set(resource,disposalCounts.get(resource)+1));
      }
      court.setActive(true);court.tick(2);court.setActive(false);
      assert.ok(owned.every(resource=>disposalCounts.get(resource)===0),'visibility and animation never dispose caller-owned data');
    }
    assert.ok(first.owned.every(resource=>!second.owned.includes(resource)),'independent scenes have independent lifetime');
  } finally {first.dispose();second.dispose();}
  assert.ok([...disposalCounts.values()].every(count=>count===1),'caller cleanup disposes each resource exactly once');
});
