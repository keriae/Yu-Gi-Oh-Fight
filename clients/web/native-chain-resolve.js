import * as THREE from './lib/three/three.module.min.js';
import { NATIVE_CHAIN_RESOLVE } from './assets/mac-duel-effects/chain-resolve-data.js';
import { nativeSummonLayerPose, NATIVE_EFFECT_PLAYBACK_SPEED } from './duel-native-motion.js';

/** Stack and resolve directors take 50% longer than their previous 1.1
 * tempo. Native durations, offsets, sound times and curves keep source time;
 * the duel's draw, shuffle and other presentation clocks are independent. */
export const NATIVE_CHAIN_PLAYBACK_SPEED=1.1*NATIVE_EFFECT_PLAYBACK_SPEED/1.5;
export function nativeChainPlaybackTime(elapsed,replayRate=1) {
  return elapsed*replayRate*NATIVE_CHAIN_PLAYBACK_SPEED;
}
export function nativeChainPlaybackDuration(duration,replayRate=1) {
  return duration/(replayRate*NATIVE_CHAIN_PLAYBACK_SPEED);
}

/** DuelBGManager.ShowChainStack/ShowChainResolve: native card-front meshes, Timeline
 * sprites and curves, with full public card textures and native viewport fitting. */
export function nativeChainResolveSpec(event,state={}) {
  const number=Number(event.number)||1,count=event.chain_count!==undefined?Math.max(number,Number(event.chain_count)||0):Math.max(number,...(state.chains||[]).map(link=>Number(link.chain_count??link.number)||0));
  if(count<2||state.animations_enabled===false||state.presentation?.chain===false)return null;
  const variant=`DuelChainResolve0${Math.min(3,number)}`,data=NATIVE_CHAIN_RESOLVE.variants[variant],
    offset=number>1&&number!==count?830:0;
  return {variant,data,offset,duration:data.duration-offset,count,mode:'resolve'};
}

/** CHAINED awaits the publisher's stack director; C04 replaces C03 when
 * the fourth link joins. Use this event's link number rather than a later snapshot. */
export function nativeChainStackSpec(event,state={}) {
  const count=Number(event.number)||1;
  if(count<2||state.animations_enabled===false||state.presentation?.chain===false)return null;
  const variant=count<3?'DuelChainStack01':'DuelChainStack02',stack=NATIVE_CHAIN_RESOLVE.stacks[variant],
    data=count>=4?stack.fourPlus:stack,extraSounds=count<3?[]:[{time:16.6,label:'SE_DUELCHAIN_STACK02'},
      {time:767,label:`SE_DUEL_CHAIN_NUMEFF_0${Math.min(3,count-2)}`}];
  return {variant,data,offset:0,duration:data.duration,count,mode:'stack',extraSounds};
}

export function sampleNativeChainTrack(track,time) {
  if(track.intervals) {
    const last=track.intervals.at(-1)?.[1]??0;
    return [track.intervals.some(([start,end])=>time>=start&&time<end)||time>=last&&track.post===1?1:0];
  }
  const index=Math.min(track.values.length-1,Math.max(0,Math.floor(time*NATIVE_CHAIN_RESOLVE.rate/1000))),
    next=Math.min(index+1,track.values.length-1),span=(track.times[next]-track.times[index])||1,
    t=Math.max(0,Math.min(1,(time-track.times[index])/span));
  return track.values[index].map((value,axis)=>value+(track.values[next][axis]-value)*t);
}

/** SpriteScaler.Apply uses camera-space depth and preserves the background's
 * Timeline alpha. Refit when the web canvas changes size, as on initial setup. */
function fitNativeChainSprite(node,camera,descriptor,sourceDepth) {
  const settings=descriptor.spriteScaler,depth=settings.useFixedDepth?settings.fixedDepth:sourceDepth,
    [width,height]=descriptor.size,screenHeight=camera.isOrthographicCamera?camera.top-camera.bottom:2*depth*Math.tan(camera.fov*Math.PI/360),
    screenWidth=screenHeight*camera.aspect;
  let target=settings.useDirectSizeSetting?settings.directSizeSetting:[width,height];
  if(!settings.useDirectSizeSetting) {
    const mode=settings.fitMode,ratio=mode===3?screenWidth/width:mode===4?screenHeight/height:
      mode===6?Math.max(screenWidth/width,screenHeight/height):mode===7?Math.min(screenWidth/width,screenHeight/height):1;
    target=mode===1?[screenWidth,height]:mode===2?[width,screenHeight]:mode===5?[screenWidth,screenHeight]:[width*ratio,height*ratio];
  }
  if(settings.changePosition) {
    const center=camera.getWorldPosition(new THREE.Vector3()).addScaledVector(camera.getWorldDirection(new THREE.Vector3()),depth),
      rotation=camera.getWorldQuaternion(new THREE.Quaternion());
    node.position.copy(node.parent?node.parent.worldToLocal(center):center);
    if(node.parent)rotation.premultiply(node.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
    node.quaternion.copy(rotation);
  }
  node.scale.set(target[0]/width+settings.offsetScale[0],target[1]/height+settings.offsetScale[1],1+settings.offsetScale[2]);
}

export function createNativeChainResolve({loadTexture,onSound=()=>{}}) {
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
  scene.name='native-chain-resolve-overlay';
  let active=null;
  function clear() {
    if(!active)return;
    const previous=active;active=null;scene.remove(previous.root);
    let failure;for(const resource of previous.resources)try{resource.dispose();}catch(error){failure??=error;}
    if(failure)throw failure;
  }
  function play(event,state,now,sideFor=player=>player,stack=false) {
    clear();const spec=stack?nativeChainStackSpec(event,state):nativeChainResolveSpec(event,state);if(!spec)return 0;
    const {data}=spec,resources=new Set(),own=resource=>{resources.add(resource);return resource;},
      root=new THREE.Group(),nodes=data.nodes.map(node=>{
        const group=new THREE.Group();group.name=node.name;
        group.position.set(node.position[0],node.position[1],-node.position[2]);
        group.quaternion.set(-node.rotation[0],-node.rotation[1],node.rotation[2],node.rotation[3]).normalize();
        group.scale.fromArray(node.scale);group.visible=node.active;return group;
      }),links=event.links||state.chains||[],slots=new Map(),forcedHidden=new Set(),renderers=new Map();
    root.userData.kind=spec.mode==='stack'?'native-chain-stack':'native-chain-resolve';root.userData.presentationEventId=event.id;root.userData.variant=spec.variant;
    for(const [index,node] of data.nodes.entries())(node.parent===null?root:nodes[node.parent]).add(nodes[index]);
    for(const [index,letter] of ['D','C','B','A'].entries()) {
      const number=Number(event.number)-index,link=links.find(link=>Number(link.number)===number);
      if(link)slots.set(letter+(sideFor(link.controller??link.at?.player??0)===0?'L':'R'),link);
    }
    // Native deactivates the opposite controller's offset, both cross-chain
    // connectors for same-side links, and the title on subsequent resolves.
    for(const [index,node] of data.nodes.entries()) {
      const slot=node.name.match(/^ChainCardSet([ABCD][LR])Offset$/)?.[1];
      if(slot&&!slots.has(slot)||node.name==='ResolveTextSet'&&spec.offset)forcedHidden.add(index);
      const cross=node.name.match(/^ChainStraight([ABC][LR])to([BCD][LR])$/);
      if(cross&&(!slots.has(cross[1])||!slots.has(cross[2])))forcedHidden.add(index);
    }
    for(const descriptor of data.renderers) {
      const link=slots.get(descriptor.cardSlot);
      if(descriptor.cardSlot&&!link)continue;
      let geometry,texture;
      if(descriptor.kind==='card') {
        const source=data.geometries[descriptor.geometry];geometry=own(new THREE.BufferGeometry());
        geometry.setAttribute('position',new THREE.Float32BufferAttribute(source.positions.map((value,index)=>index%3===2?-value:value),3));
        geometry.setAttribute('uv',new THREE.Float32BufferAttribute(source.uv,2));
        // Reflecting native Z reverses triangle winding. Restore the original
        // front face so Cull Back behaves as in every native 3D card material.
        const indices=source.indices.slice();for(let index=0;index<indices.length;index+=3)[indices[index+1],indices[index+2]]=[indices[index+2],indices[index+1]];
        geometry.setIndex(indices);
        texture=loadTexture(Number(link.card?.code)?`/card-image/${link.card.code}`:'/card-back.svg');
      } else {
        let sprite=descriptor;
        if(descriptor.kind==='digit') {
          const number=Number(link.number),single=number<10;
          if(descriptor.digit==='single'?!single:single)continue;
          const digit=descriptor.digit==='tens'?Math.floor(number/10)%10:number%10;
          sprite=data.digits?.[digit]||descriptor;
        }
        const [width,height]=sprite.size,[px,py]=sprite.pivot;
        geometry=own(new THREE.PlaneGeometry(width,height));geometry.translate((.5-px)*width,(.5-py)*height,0);
        texture=loadTexture(sprite.sprite);
      }
      const material=own(new THREE.MeshBasicMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide})),mesh=new THREE.Mesh(geometry,material);
      {
        const state=descriptor.renderState;material.side=state.cull===2?THREE.FrontSide:state.cull===1?THREE.BackSide:THREE.DoubleSide;
        material.depthTest=state.depthTest!==0;material.depthWrite=state.depthWrite;
        material.depthFunc=[THREE.AlwaysDepth,THREE.NeverDepth,THREE.LessDepth,THREE.EqualDepth,THREE.LessEqualDepth,
          THREE.GreaterDepth,THREE.NotEqualDepth,THREE.GreaterEqualDepth,THREE.AlwaysDepth][state.depthTest]??THREE.LessEqualDepth;
      }
      material.color.setRGB(...descriptor.color.slice(0,3));material.opacity=descriptor.color[3];mesh.visible=descriptor.enabled&&(descriptor.kind!=='card'||texture.userData.assetReady!==false);
      if(descriptor.kind==='card')mesh.userData.nativeCardImage=texture;
      mesh.renderOrder=descriptor.sorting_order;mesh.userData.kind=`native-chain-resolve-${descriptor.kind}`;
      if(link){mesh.userData.chainNumber=link.number;mesh.userData.cardCode=link.card?.code||0;}
      nodes[descriptor.node].add(mesh);renderers.set(descriptor.node,mesh);
    }
    scene.add(root);
    camera.position.set(data.camera.position[0],data.camera.position[1],-data.camera.position[2]);
    camera.quaternion.set(-data.camera.rotation[0],-data.camera.rotation[1],data.camera.rotation[2],data.camera.rotation[3]).normalize();
    camera.near=data.camera.near;camera.far=data.camera.far;
    scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
    const cameraPosition=camera.getWorldPosition(new THREE.Vector3()),forward=camera.getWorldDirection(new THREE.Vector3()),
      spriteScalers=data.renderers.filter(descriptor=>descriptor.spriteScaler).map(descriptor=>({descriptor,
        depth:nodes[descriptor.node].getWorldPosition(new THREE.Vector3()).sub(cameraPosition).dot(forward)}));
    active={...spec,root,nodes,renderers,forcedHidden,resources,start:now,event,sounds:new Set(),spriteScalers,spriteScalerViewport:null};
    update(now,1,16/9);return nativeChainPlaybackDuration(spec.duration);
  }
  function update(now,rate=1,aspect=16/9) {
    if(!active)return;
    const time=nativeChainPlaybackTime(now-active.start,rate)+active.offset;
    if(time>=active.data.duration){clear();return;}
    camera.aspect=aspect;
    const settings=active.data.camera,t=Math.max(0,Math.min(1,(aspect-settings.aspect_range[0])/(settings.aspect_range[1]-settings.aspect_range[0])));
    camera.fov=settings.fov+(settings.ultrawide_fov-settings.fov)*t;camera.updateProjectionMatrix();
    for(const track of active.data.tracks) {
      const node=active.nodes[track.node],value=sampleNativeChainTrack(track,time);
      if(track.property==='position')node.position.set(value[0],value[1],-value[2]);
      else if(track.property==='scale')node.scale.fromArray(value);
      else if(track.property==='rotation')node.quaternion.set(-value[0],-value[1],value[2],value[3]).normalize();
      else if(track.property==='active')node.visible=value[0]>=.5;
      else if(track.property==='color') {
        const material=active.renderers.get(track.node)?.material;
        if(material){material.color.setRGB(...value.slice(0,3));material.opacity=value[3];}
      }
    }
    for(const index of active.forcedHidden)active.nodes[index].visible=false;
    const viewport=`${camera.aspect}:${camera.fov}`;
    for(const {descriptor,depth} of active.spriteScalers)if(descriptor.spriteScaler.applyOnUpdate||active.spriteScalerViewport!==viewport)
      fitNativeChainSprite(active.nodes[descriptor.node],camera,descriptor,depth);
    active.spriteScalerViewport=viewport;
    for(const mesh of active.renderers.values())if(mesh.userData.nativeCardImage)mesh.visible=mesh.userData.nativeCardImage.userData.assetReady!==false;
    for(const [index,sound] of [...(active.data.sounds||[]),...(active.extraSounds||[])].entries())if(sound.time>=active.offset&&time>=sound.time&&!active.sounds.has(index)) {
      active.sounds.add(index);onSound(sound.label,active.event);
    }
  }
  function render(renderer) {
    if(!active)return;
    const autoClear=renderer.autoClear,target=renderer.getRenderTarget?.()??null;
    try {renderer.setRenderTarget?.(null);renderer.autoClear=false;renderer.clearDepth();renderer.render(scene,camera);}
    finally {renderer.autoClear=autoClear;renderer.setRenderTarget?.(target);}
  }
  return {play,playStack:(event,state,now,sideFor)=>play(event,state,now,sideFor,true),update,render,clear,dispose:clear,get active(){return active;},get scene(){return scene;},get camera(){return camera;}};
}

/** The fixed flashes in fxp_bff_disable_001, including its 2x2 sprite sheet.
 * All colour/scale curves and emitter transforms come from the native prefab. */
export function createNativeNegationEffect(loadTexture) {
  const group=new THREE.Group(),resources=new Set(),layers=[],own=value=>{resources.add(value);return value;};
  for(const layer of NATIVE_CHAIN_RESOLVE.negation.layers) {
    let parent=group;
    for(const transform of layer.transforms) {
      const node=new THREE.Group();node.position.set(transform.position[0],transform.position[1],-transform.position[2]);
      node.quaternion.set(-transform.quaternion[0],-transform.quaternion[1],transform.quaternion[2],transform.quaternion[3]);
      node.scale.fromArray(transform.scale);parent.add(node);parent=node;
    }
    let geometry;
    if(layer.geometry) {
      const data=NATIVE_CHAIN_RESOLVE.negation.geometries[layer.geometry];geometry=own(new THREE.BufferGeometry());
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(data.positions.map((value,index)=>index%3===2?-value:value),3));
      geometry.setAttribute('uv',new THREE.Float32BufferAttribute(data.uv,2));geometry.setIndex(data.indices);
    } else geometry=own(new THREE.PlaneGeometry(1,1));
    const frame={value:new THREE.Vector2()},material=own(new THREE.MeshBasicMaterial({map:loadTexture(layer.texture),transparent:true,
      depthTest:false,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending})),mesh=new THREE.Mesh(geometry,material);
    material.userData.nativeTemporalUniforms={nativeNegateFrame:frame};
    material.onBeforeCompile=shader=>{
      shader.uniforms.nativeNegateFrame=frame;shader.fragmentShader='uniform vec2 nativeNegateFrame;\n'+shader.fragmentShader.replace('#include <map_fragment>',
        `vec2 negateUv=(vMapUv+nativeNegateFrame)/vec2(${layer.tiles[0]}.0,${layer.tiles[1]}.0);\nvec4 negateTex=texture2D(map,negateUv);\ndiffuseColor.rgb*=negateTex.rgb;\ndiffuseColor.a*=negateTex.a*max(max(negateTex.r,negateTex.g),negateTex.b);`);
    };
    material.customProgramCacheKey=()=>`native-negate-${layer.tiles.join('x')}`;
    mesh.userData.kind='native-effect-negated';mesh.userData.particle=layer.name;mesh.renderOrder=1002;parent.add(mesh);
    layers.push({mesh,layer,parent,frame});
  }
  return {group,update(elapsed,camera) {
    for(const {mesh,layer,parent,frame} of layers) {
      const pose=nativeSummonLayerPose(layer,elapsed);mesh.visible=pose.visible;mesh.scale.fromArray(pose.scale);
      mesh.material.color.setRGB(...pose.color.slice(0,3));mesh.material.opacity=pose.color[3];
      if(layer.billboard) {parent.updateWorldMatrix(true,false);mesh.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiply(camera.quaternion);}
      else mesh.rotation.set(-pose.rotation[0],-pose.rotation[1],pose.rotation[2],'YXZ');
      const tiles=layer.tiles,total=tiles[0]*tiles[1],index=Math.floor(Math.max(0,elapsed-layer.delay)/layer.lifetime*total*layer.cycles+layer.start_frame*total)%total;
      frame.value.set(index%tiles[0],tiles[1]-1-Math.floor(index/tiles[0]));
    }
  },dispose() {group.removeFromParent();let failure;for(const value of resources)try{value.dispose();}catch(error){failure??=error;}resources.clear();if(failure)throw failure;}};
}
