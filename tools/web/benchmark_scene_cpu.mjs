/** Reproduce shipping scene CPU tick cost, excluding GPU/DOM rasterization.
 * Run: node tools/web/benchmark_scene_cpu.mjs
 * For a V8 CPU profile: node --cpu-prof tools/web/benchmark_scene_cpu.mjs
 * The real Three.js scene runs in the existing deterministic test harness.
 * Timing excludes setup and the fake renderer's matrix traversal/recording;
 * results are CPU measurements, not end-to-end FPS or network load times.
 */
import {performance} from 'node:perf_hooks';
import {harness,snapshot} from '../../tests/web/js/helpers/duel-scene-harness.mjs';
import * as THREE from '../../clients/web/lib/three/three.module.min.js';
import {nativeCurvePath} from '../../clients/web/duel-native-motion.js';

const state=snapshot({hand:10,monster:true,animations:true}),card=state.players[0].zones.monster[0];
for(const [player,entry] of state.players.entries()) {
  entry.zones.hand=Array.from({length:10},(_,sequence)=>({...card,player,sequence,location:2,position:1}));
  entry.zones.monster=Array.from({length:5},(_,sequence)=>({...card,player,sequence,type:1,level:4,counters:[65537]}));
  entry.zones.spell=Array.from({length:6},(_,sequence)=>({...card,player,sequence,location:8,type:2,counters:[65537]}));
}
function setup(kind) {
  const errors=[],h=harness({onError:error=>errors.push(error)});
  h.scene.update(state);h.tick(1000);
  const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record);
  h.renderer.render=()=>{};
  if(kind==='curved-movement')for(const record of records.filter(record=>record.zone==='hand')) {
    const target=record.target.position.clone(),from=target.clone().add(new THREE.Vector3(10,10,10));
    record.motion={start:0,from,rotation:record.target.quaternion.clone(),duration:10000,arc:20,
      path:nativeCurvePath(from.toArray(),target.toArray(),20),target:{position:target,quaternion:record.target.quaternion.clone()}};
  }
  return Object.assign(h,{errors});
}
for(const kind of ['stationary-board','curved-movement']) {
  const times=[];
  for(let pass=0;pass<5;pass++) {
    const h=setup(kind);
    try {
      for(let frame=0;frame<1000;frame++)h.tick(0);
      const start=performance.now(),frames=6000;
      for(let frame=0;frame<frames;frame++)h.tick(0);
      times.push((performance.now()-start)/frames);
      if(h.errors.length)throw new AggregateError(h.errors,'The measured scene reported a frame error');
    } finally {h.scene.dispose();}
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({kind,cards:42,moving_cards:kind==='curved-movement'?20:0,median_ms_per_frame:times[2],passes:times}));
}
