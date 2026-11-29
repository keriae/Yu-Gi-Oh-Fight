import * as THREE from './lib/three/three.module.min.js';

// MDPro3 MessageManager.CastCard / UI/MessageCard.prefab: top-right pivot,
// 192x280 on the 1080-high UI canvas, 300ms in, 3s hold, 300ms out.
export function nativeEffectAppliedPose(elapsed) {
  const ease=value=>1-(1-value)*(1-value);
  const x=elapsed<300?200-250*ease(Math.max(0,elapsed)/300)
    :elapsed<3300?-50:-50+250*ease(Math.min(1,(elapsed-3300)/300));
  return {x,visible:elapsed>=0&&elapsed<3600};
}

/** HINT_CARD is an effect-application notice, with no response or chain.
 * Render its public card on the GPU so live, spectator and replay exports
 * share the same cue. Loading the image never stalls the rules queue. */
export function createNativeEffectApplied(loadTexture) {
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(0,1920,0,-1080,.1,10),
    geometry=new THREE.PlaneGeometry(192,280),entries=[];
  let disposed=false;
  camera.position.z=1;
  const remove=entry=>{scene.remove(entry.mesh);entry.mesh.material.dispose();entries.splice(entries.indexOf(entry),1);};
  return {
    play(event) {
      if(disposed||!Number(event.card?.code))return;
      const map=loadTexture(event.card.code),material=new THREE.MeshBasicMaterial({map,transparent:true,
        depthTest:false,depthWrite:false,toneMapped:false}),mesh=new THREE.Mesh(geometry,material);
      mesh.visible=false;mesh.position.z=0;
      mesh.userData={kind:'native-effect-applied-card',cardCode:event.card.code,eventId:event.id};
      scene.add(mesh);entries.push({mesh,start:null});
    },
    update(now,rate=1,aspect=16/9) {
      if(disposed)return;
      const width=1080*aspect;camera.right=width;camera.updateProjectionMatrix();
      for(const entry of [...entries]) {
        const map=entry.mesh.material.map;
        if(entry.start===null) {
          // RefreshAsync starts the native tween only after LoadCardAsync.
          if(map.userData.assetReady!==true)continue;
          if(!map.image){remove(entry);continue;}
          entry.start=now;
        }
        const pose=nativeEffectAppliedPose((now-entry.start)*rate);
        if(!pose.visible){remove(entry);continue;}
        entry.mesh.visible=true;entry.mesh.position.set(width+pose.x-96,-160-140,0);
      }
    },
    render(renderer) {
      if(disposed||!entries.some(entry=>entry.mesh.visible))return;
      renderer.clearDepth();renderer.render(scene,camera);
    },
    clear(){for(const entry of [...entries])remove(entry);},
    dispose(){if(disposed)return;disposed=true;this.clear();geometry.dispose();},
  };
}
