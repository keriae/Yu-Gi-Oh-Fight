import * as THREE from './lib/three/three.module.min.js';
import { NATIVE_ATTACK_IMPACT } from './assets/mac-duel-effects/attack-impact-data.js';
import { nativeBattleSpec, nativeSummonLayerPose } from './duel-native-motion.js';
import { NATIVE_SUMMON_RING_FRAGMENT } from './native-summon-material.js';

const ATTRIBUTES = [[32,'dark',0xc84bfa],[1,'earth',0xb9631b],[4,'fire',0xff4e00],
  [16,'light',0xffe840],[2,'water',0x00cfff],[8,'wind',0x63ff58]];
/** DuelMessage's ordered IsAttribute checks also cover multi-attribute cards. */
export function nativeAttackAttributeSpec(card = {}) {
  const match=ATTRIBUTES.find(([mask])=>Number(card.attribute)&mask);
  return match?match.slice(1):['divine',0xf5e9c3];
}

/** BATTLE owns the damage-calculation ATK, S1/S2 selection, guard override
 * and viewer-relative direct hit. ATTACK only declares the target. */
export function nativeAttackImpactSpec(event = {}, attacker = {}, defender = {}, attackerSide = 0) {
  const battle=nativeBattleSpec(event,attacker,defender),
    [attribute]=nativeAttackAttributeSpec({...attacker,...event.attacker}),strength=battle.high?'special':'default',
    category=battle.direct?(attackerSide===0?'far':'near'):battle.guard?'guard':`${attribute}-s${battle.high?2:1}`,
    hitSound=battle.direct?`direct-attack-${attackerSide===0?'rival':'player'}`:battle.guard?'attack-guard':`attack-a-${attribute}-${strength}-02`;
  return {...battle,attribute,category,tailSound:`attack-a-${attribute}-${strength}-01`,hitSound,
    prefab:NATIVE_ATTACK_IMPACT.categories[category][0].transforms[0].name,
    cameraShake:{duration:battle.high?400:200,strength:battle.high?5:.5,vibrato:battle.high?100:50},
    layers:NATIVE_ATTACK_IMPACT.categories[category],geometries:NATIVE_ATTACK_IMPACT.geometries};
}

/** Native hit prefab subset with the actual meshes, transforms, emissive
 * masks and sampled size/colour/rotation curves, reflected across world Z. */
export function createNativeAttackImpact(spec,loadTexture) {
  const group=new THREE.Group(),nativeRoot=new THREE.Group(),layers=[],resources=new Set(),geometries=new Map(),pendingTextures=new Set(),
    own=value=>{resources.add(value);return value;};
  let assetStart=null;
  nativeRoot.scale.z=-1;group.add(nativeRoot);
  group.userData={kind:spec.guard?'native-attack-guard':spec.direct?'native-direct-impact':'native-attack-impact',
    category:spec.category,prefab:spec.prefab,hitSound:spec.hitSound};
  for(const layer of spec.layers) {
    let parent=nativeRoot;
    for(const transform of layer.transforms) {
      const node=new THREE.Group();node.name=transform.name;node.position.fromArray(transform.position);
      node.quaternion.fromArray(transform.quaternion);node.scale.fromArray(transform.scale);parent.add(node);parent=node;
    }
    let geometry;
    if(layer.geometry) {
      if(!geometries.has(layer.geometry)) {
        const data=spec.geometries[layer.geometry],value=own(new THREE.BufferGeometry());
        value.setAttribute('position',new THREE.Float32BufferAttribute(data.positions,3));
        value.setAttribute('uv',new THREE.Float32BufferAttribute(data.uv,2));value.setIndex(data.indices);
        geometries.set(layer.geometry,value);
      }
      geometry=geometries.get(layer.geometry);
    } else geometry=own(new THREE.PlaneGeometry(1,1));
    const map=layer.texture?loadTexture(`/assets/mac-duel-effects/${layer.texture}.png`):null,
      native=layer.material_state,
      blendFactors=[THREE.ZeroFactor,THREE.OneFactor,THREE.DstColorFactor,THREE.SrcColorFactor,
        THREE.OneMinusDstColorFactor,THREE.SrcAlphaFactor,THREE.OneMinusSrcColorFactor,THREE.DstAlphaFactor,
        THREE.OneMinusDstAlphaFactor,THREE.SrcAlphaSaturateFactor,THREE.OneMinusSrcAlphaFactor],
      depthFunctions=[THREE.AlwaysDepth,THREE.NeverDepth,THREE.LessDepth,THREE.EqualDepth,THREE.LessEqualDepth,
        THREE.GreaterDepth,THREE.NotEqualDepth,THREE.GreaterEqualDepth,THREE.AlwaysDepth],
      material=own(new THREE.MeshBasicMaterial({map,transparent:true,opacity:0,
        depthTest:native.ztest!==0,depthFunc:depthFunctions[native.ztest],depthWrite:native.zwrite===1,
        side:native.cull===0?THREE.DoubleSide:native.cull===1?THREE.BackSide:THREE.FrontSide,
        blending:THREE.CustomBlending,blendSrc:blendFactors[native.src_blend],blendDst:blendFactors[native.dst_blend],
        blendSrcAlpha:blendFactors[native.src_blend_alpha],blendDstAlpha:blendFactors[native.dst_blend_alpha]})),
      mesh=new THREE.Mesh(geometry,material);
    if(map?.userData.assetReady===false)pendingTextures.add(map);
    material.onBeforeCompile=shader=>{
      if(map)shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',
        `vec4 nativeHitTex=texture2D(map,vMapUv);\nfloat nativeHitMask=dot(nativeHitTex,vec4(${layer.channel.join(',')}));\ndiffuseColor.a*=clamp(nativeHitMask,0.0,1.0);`);
      else if(!layer.geometry) {
        shader.vertexShader='#define USE_UV\n'+shader.vertexShader;shader.fragmentShader='#define USE_UV\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',
          'vec2 nativeHitUv=vUv*2.0-1.0;\ndiffuseColor.a*=pow(max(0.0,1.0-length(nativeHitUv)),2.0);');
      }
    };
    material.customProgramCacheKey=()=>`native-hit-${map?'mask-'+layer.channel.join('_'):layer.geometry?'mesh':'radial'}`;
    if(layer.ring_profile) {
      // Hit BG uses the same authored radial fragment as summon rings. Its
      // alpha blend is what keeps light hits legible over a bright field.
      // The web subset omits depth fading; the hit root sits five units above
      // its captured target, as DuelMessage's original callback specifies.
      const properties=layer.ring_profile,
        floats=['_Animator_Alpha','_Radial_Scale','_BaseBlur','_Alpha','_Alphapow','_Emission_truth_on',
          '_RING_ON','_RING_Radial','_RING_Blur','_Step','_Step_Minus','_Step_Slider'],
        colors=['_Emission','_Emission_truth'],uniforms={};
      for(const name of floats)uniforms[name]={value:properties.floats[name]};
      for(const name of colors)uniforms[name]={value:properties.colors[name].slice()};
      material.map=null;material.toneMapped=false;material.fog=false;
      material.onBeforeCompile=shader=>{
        Object.assign(shader.uniforms,uniforms);
        shader.vertexShader='varying vec2 nativeSummonRingUv;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nnativeSummonRingUv=uv;');
        shader.fragmentShader='varying vec2 nativeSummonRingUv;\n'+
          floats.map(name=>`uniform float ${name};`).join('\n')+'\n'+
          colors.map(name=>`uniform vec4 ${name};`).join('\n')+'\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',NATIVE_SUMMON_RING_FRAGMENT);
        for(const name of ['tonemapping_fragment','colorspace_fragment','fog_fragment'])
          shader.fragmentShader=shader.fragmentShader.replace(`#include <${name}>`,'');
      };
      material.customProgramCacheKey=()=> 'native-hit-ring-profile';
    }
    mesh.visible=false;mesh.userData={kind:'native-attack-impact-layer',particle:layer.name,material:layer.material};
    parent.add(mesh);layers.push({layer,mesh,parent});
  }
  if(!pendingTextures.size)assetStart=0;
  return {group,update(elapsed,camera) {
    // A cold HTTP request must not consume the short flash's lifetime before
    // it can render. Native ABLoader has the prefab textures available at birth.
    if(assetStart===null) {
      if([...pendingTextures].some(texture=>texture.userData.assetReady===false)){group.visible=false;return false;}
      assetStart=elapsed;
    }
    elapsed-=assetStart;
    let visible=false;
    for(const {layer,mesh,parent} of layers) {
      const pose=nativeSummonLayerPose(layer,elapsed);mesh.visible=pose.visible&&pose.color[3]>0;
      const color=layer.ring_profile?pose.particleColor:pose.color;
      visible||=mesh.visible;mesh.scale.fromArray(pose.scale);mesh.material.color.setRGB(...color.slice(0,3));mesh.material.opacity=color[3];
      if(layer.billboard&&camera) {
        parent.updateWorldMatrix(true,false);mesh.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiply(camera.quaternion);
      } else mesh.rotation.set(...pose.rotation,'YXZ');
    }
    group.visible=visible;return visible;
  },isComplete(elapsed) {
    return assetStart!==null&&elapsed-assetStart>=5000;
  },dispose() {
    group.removeFromParent();let failure;
    for(const resource of resources)try{resource.dispose();}catch(error){failure??=error;}
    resources.clear();if(failure)throw failure;
  }};
}
