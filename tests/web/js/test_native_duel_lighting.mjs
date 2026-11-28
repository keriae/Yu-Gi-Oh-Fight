import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {mountNativeDuelLighting} from '../../../clients/web/native-duel-lighting.js';
import {mountNativeDuelAppearance} from '../../../clients/web/duel-appearance.js';

test('combat uses the active source key/fill/back lights with native white intensity and reflected directions',()=>{
  const scene=new THREE.Scene(),mounted=mountNativeDuelLighting(scene,THREE);
  scene.updateMatrixWorld(true);
  const expected=[['KeyLight',1,[-.0550014299,.9931135806,-.1034427010]],['FillLight',.699999988,[.6830125510,-.2588191072,.6830127751]],['BackLight',.5,[-.6830125510,-.2588191072,.6830127751]]];
  assert.equal(scene.getObjectsByProperty('isDirectionalLight',true).length,3);
  assert.equal(scene.getObjectsByProperty('isAmbientLight',true).length,0);
  for(const [name,intensity,direction] of expected){
    const light=scene.getObjectByName(name);
    assert.equal(light.intensity,intensity);assert.deepEqual(light.color.toArray(),[1,1,1]);
    const position=light.getWorldPosition(new THREE.Vector3()),target=light.target.getWorldPosition(new THREE.Vector3());
    assert.ok(position.sub(target).normalize().distanceTo(new THREE.Vector3(...direction).normalize())<1e-10);
  }
  mounted.dispose();mounted.dispose();assert.equal(scene.children.length,0);
});

test('switching the viewing player rotates the authored geometry but leaves global native light directions fixed',async()=>{
  const scene=new THREE.Scene(),mounted=mountNativeDuelAppearance(scene,{three:THREE,fetch:null});
  scene.updateMatrixWorld(true);const before=scene.getObjectByName('KeyLight').getWorldPosition(new THREE.Vector3());
  await mounted.update({players:[]},{viewer:1});scene.updateMatrixWorld(true);
  assert.equal(scene.getObjectByName('native-original-appearance').rotation.y,Math.PI);
  assert.ok(scene.getObjectByName('KeyLight').getWorldPosition(new THREE.Vector3()).distanceTo(before)<1e-12);
  mounted.dispose();assert.equal(scene.children.length,0);
});

test('isolated collection previews do not acquire combat lights',()=>{
  const scene=new THREE.Scene(),mounted=mountNativeDuelAppearance(scene,{three:THREE,fetch:null,lighting:false});
  assert.equal(scene.getObjectsByProperty('isLight',true).length,0);mounted.dispose();assert.equal(scene.children.length,0);
});
