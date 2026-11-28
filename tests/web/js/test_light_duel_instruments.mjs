import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {createLightDuelInstrument} from '../../../clients/web/light-duel-instruments.js';

function create(kind) {
  const owned=[];
  const instrument=createLightDuelInstrument(THREE,kind,value=>{owned.push(value);return value;});
  return {instrument,owned,dispose:()=>owned.forEach(value=>value.dispose())};
}
function poses(root) {
  const result=[];
  root.traverse(object=>result.push([object.name,object.position.toArray(),object.rotation.toArray(),object.scale.toArray()]));
  return result;
}

test('all four instruments are compact rounded clouds with a clear native inscription area',()=>{
  for(let kind=0;kind<4;kind++) {
    const {instrument,dispose}=create(kind);
    try {
      const {root,inscriptionHeight,textColor}=instrument;
      root.updateMatrixWorld(true);
      const bounds=new THREE.Box3().setFromObject(root),size=bounds.getSize(new THREE.Vector3());
      assert.ok(size.x<=6,'cloud fits a six-world-unit width');
      assert.ok(size.z<=4.6,'cloud fits the original instrument depth');
      assert.ok(bounds.max.y<inscriptionHeight*1.45,'cloud and badge stay below the native label');
      assert.match(textColor,/^#[0-9a-f]{6}$/i);
      const body=root.getObjectByName('light-instrument-cloud-body');
      assert.ok(body.isMesh&&body.material.isShaderMaterial);
      assert.equal(body.material.transparent,true);
      assert.equal(body.material.depthWrite,false);
      assert.ok(body.material.uniforms.cloudAlpha.value<.9,'cloud is pearl glass, not opaque white');
      const vertices=body.geometry.attributes.position;
      const heights=Array.from({length:vertices.count},(_,index)=>vertices.getY(index));
      assert.ok(Math.max(...heights)-Math.min(...heights)>.12,'the cloud has a rounded three-dimensional crown');
      assert.ok(vertices.count>1000,'curves have sufficient sampling for a fine cloud contour');
      const rim=root.getObjectByName('light-instrument-cloud-rim');
      assert.ok(rim.isLineLoop,'the border is a fine line, not a hard side wall');
      const points=rim.geometry.attributes.position;
      const widths=[];
      for(let i=0;i<points.count;i++)widths.push(Math.hypot(points.getX(i)/2.8,points.getZ(i)/2.1));
      assert.ok(Math.max(...widths)-Math.min(...widths)>.15,'cloud lobes do not form an elliptical disc');
      const badge=root.children.find(object=>/emblem$/.test(object.name));
      const badgeBounds=new THREE.Box3().setFromObject(badge);
      assert.ok(badgeBounds.max.x< -(2.9*1.45/2),'emblem stays outside the widest native inscription');
      root.traverse(object=>{
        if(object.geometry)assert.ok(!['CylinderGeometry','CircleGeometry','RingGeometry','ExtrudeGeometry'].includes(object.geometry.type));
      });
    } finally {dispose();}
  }
});

test('turn, sun, moon and star-gate badges are distinct live line geometry',()=>{
  const glyphs=[];
  for(let kind=0;kind<4;kind++) {
    const {instrument,dispose}=create(kind);
    try {
      const expected=['turn','sun','moon','star-gate'][kind];
      const badge=instrument.root.getObjectByName(`light-instrument-${expected}-emblem`);
      assert.ok(badge);
      const glyph=badge.getObjectByName('light-instrument-emblem-glyph');
      assert.ok(glyph.isLineSegments);
      glyphs.push(Array.from(glyph.geometry.attributes.position.array));
    } finally {dispose();}
  }
  for(let a=0;a<glyphs.length;a++)for(let b=a+1;b<glyphs.length;b++)assert.notDeepEqual(glyphs[a],glyphs[b]);
});

test('clouds and emblems are inert even under a recursive raycast',()=>{
  const {instrument,dispose}=create(1);
  try {
    instrument.root.updateMatrixWorld(true);
    instrument.root.traverse(object=>{
      assert.equal(object.userData.kind,'light-instrument-decoration');
      assert.equal(object.userData.nonInteractive,true);
      assert.equal(object.userData.instrumentKind,1);
    });
    const raycaster=new THREE.Raycaster();
    for(const [x,z] of [[0,0],[-2.44,-.62],[2,0],[0,1.3]]) {
      raycaster.set(new THREE.Vector3(x,20,z),new THREE.Vector3(0,-1,0));
      assert.deepEqual(raycaster.intersectObject(instrument.root,true),[],'visual meshes cannot replace a native rule collider');
    }
  } finally {dispose();}
});

test('hover, press and action feedback changes material/light only and is deterministic',()=>{
  const {instrument,dispose}=create(2);
  try {
    const {root,setFeedback}=instrument;
    const initialPoses=poses(root),body=root.getObjectByName('light-instrument-cloud-body'),
      rim=root.getObjectByName('light-instrument-cloud-rim');
    const sample=()=>({feedback:body.material.uniforms.feedback.value,
      available:body.material.uniforms.available.value,rimAlpha:rim.material.opacity,rimColor:rim.material.color.getHex()});
    const idle=sample();
    setFeedback(0,true);const available=sample();
    assert.equal(available.available,1);assert.ok(available.rimAlpha>idle.rimAlpha,'available actions have a subtle gold edge');
    setFeedback(.58,true);const hover=sample();
    setFeedback(1,true);const pressed=sample();
    assert.ok(hover.rimAlpha>available.rimAlpha);assert.ok(pressed.rimAlpha>hover.rimAlpha);
    assert.notEqual(pressed.rimColor,idle.rimColor);
    assert.deepEqual(poses(root),initialPoses,'feedback never shifts native geometry, labels or targets');
    setFeedback(.58,true);assert.deepEqual(sample(),hover,'repeated frame feedback does not accumulate');
    setFeedback(-10,false);assert.deepEqual(sample(),idle);
    setFeedback(NaN,false);assert.deepEqual(sample(),idle);
    setFeedback(99,false);assert.equal(sample().feedback,1);
    setFeedback(0,false);assert.deepEqual(sample(),idle,'idle restores every material value');
  } finally {dispose();}
});

test('every render resource belongs once to the caller and can be disposed independently',()=>{
  const first=create(0),second=create(3),counts=new Map();
  try {
    for(const {instrument,owned} of [first,second]) {
      assert.equal(new Set(owned).size,owned.length,'shared clouds register their buffers once');
      const used=new Set();
      instrument.root.traverse(object=>{
        if(object.geometry)used.add(object.geometry);
        if(object.material)used.add(object.material);
      });
      assert.deepEqual(new Set(owned),used,'all geometry and materials have the provided owner');
      for(const resource of owned) {
        counts.set(resource,0);
        resource.addEventListener('dispose',()=>counts.set(resource,counts.get(resource)+1));
      }
      instrument.setFeedback(.58,true);instrument.setFeedback(1,true);instrument.setFeedback(0,false);
      assert.ok(owned.every(value=>counts.get(value)===0),'material feedback never destroys caller data');
    }
    assert.ok(first.owned.every(resource=>!second.owned.includes(resource)),'each instrument lifetime is independent');
  } finally {first.dispose();second.dispose();}
  assert.ok([...counts.values()].every(count=>count===1),'native owner cleanup disposes each resource exactly once');
});
