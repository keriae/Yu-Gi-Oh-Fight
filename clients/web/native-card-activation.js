import * as THREE from './lib/three/three.module.min.js';
import { NATIVE_CARD_ACTIVATION } from './assets/mac-duel-effects/card-activation-data.js';
import { nativeSummonLayerPose } from './duel-native-motion.js';

/** GameCard.EffectBuffActive's stationary card invocation particle. Its native
 * unit Quad and prefab transforms replace the previous rotating web flare. */
export function createNativeCardActivation(loadTexture) {
  const effect=createNativeCardParticle(NATIVE_CARD_ACTIVATION,loadTexture,'native-effect-active');
  effect.group.userData.kind='native-card-activation';effect.group.position.y=.1;return effect;
}

export function createNativeDeckConfirmEffect(loadTexture) {
  const effect=createNativeCardParticle(NATIVE_CARD_ACTIVATION.deckTop,loadTexture,'native-deck-confirm-flash');
  effect.group.userData.kind='native-deck-confirm-effect';return effect;
}

function createNativeCardParticle(data,loadTexture,kind) {
  const group=new THREE.Group(),layers=[],resources=new Set(),own=value=>{resources.add(value);return value;};
  for(const layer of data.layers) {
    let parent=group;
    for(const transform of layer.transforms) {
      const node=new THREE.Group();node.name=transform.name;
      node.position.set(transform.position[0],transform.position[1],-transform.position[2]);
      node.quaternion.set(-transform.quaternion[0],-transform.quaternion[1],transform.quaternion[2],transform.quaternion[3]);
      node.scale.fromArray(transform.scale);parent.add(node);parent=node;
    }
    const geometry=own(new THREE.PlaneGeometry(1,1)),
      material=own(new THREE.MeshBasicMaterial({map:loadTexture(layer.texture),transparent:true,depthTest:false,depthWrite:false,
        side:THREE.DoubleSide,blending:THREE.AdditiveBlending})),mesh=new THREE.Mesh(geometry,material);
    mesh.userData={kind,particle:layer.name};mesh.renderOrder=1002;mesh.visible=false;parent.add(mesh);
    layers.push({layer,mesh,parent});
  }
  return {group,update(elapsed,camera) {
    for(const {layer,mesh,parent} of layers) {
      const pose=nativeSummonLayerPose(layer,elapsed);mesh.visible=pose.visible;mesh.scale.fromArray(pose.scale);
      mesh.material.color.setRGB(...pose.color.slice(0,3));mesh.material.opacity=pose.color[3];
      if(layer.billboard&&camera) {
        parent.updateWorldMatrix(true,false);mesh.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiply(camera.quaternion);
      } else mesh.rotation.set(-pose.rotation[0],-pose.rotation[1],pose.rotation[2],'YXZ');
    }
  },dispose() {
    group.removeFromParent();let failure;
    for(const resource of resources)try{resource.dispose();}catch(error){failure??=error;}
    resources.clear();if(failure)throw failure;
  }};
}
