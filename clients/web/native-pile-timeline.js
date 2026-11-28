import * as THREE from './lib/three/three.module.min.js';
import { NATIVE_PILE_TIMELINE } from './assets/mac-duel-effects/pile-timeline-data.js';
import { configureNativeXyzCoreMaterial, updateNativeXyzCoreMaterial } from './native-xyz-material.js';

/** Original DuelFrom/To grave/remove clips, sampled by the exporter. */
export function sampleNativePileTrack(track,time) {
  if(track.intervals)return [track.intervals.some(([start,end])=>time>=start&&time<end)?1:0];
  const index=Math.min(track.values.length-1,Math.max(0,Math.floor(time*NATIVE_PILE_TIMELINE.rate/1000))),
    next=Math.min(index+1,track.values.length-1),span=(track.times[next]-track.times[index])||1,
    t=Math.max(0,Math.min(1,(time-track.times[index])/span));
  return track.values[index].map((value,axis)=>value+(track.values[next][axis]-value)*t);
}

const blendFactor=value=>({0:THREE.ZeroFactor,1:THREE.OneFactor,2:THREE.DstColorFactor,3:THREE.SrcColorFactor,
  4:THREE.OneMinusDstColorFactor,5:THREE.SrcAlphaFactor,6:THREE.OneMinusSrcColorFactor,7:THREE.DstAlphaFactor,
  8:THREE.OneMinusDstAlphaFactor,9:THREE.SrcAlphaSaturateFactor,10:THREE.OneMinusSrcAlphaFactor}[value]);

/** One independently disposable effect permits the native concurrent sends.
 * position/rotation are the scene's reflected world pile anchor. Native
 * prefab scale/hierarchy stay intact, including its original Y=-10 start. */
export function createNativePileTimeline({prefab,data=NATIVE_PILE_TIMELINE.variants[prefab],card={},frontURL,position,rotation,loadTexture,backURL='/assets/mac-appearance/sleeve/1070001.png'}={}) {
  if(!data)return null;
  const root=new THREE.Group(),resources=new Set(),own=value=>{resources.add(value);return value;},
    nodes=data.nodes.map(node=>{
      const group=new THREE.Group();group.name=node.name;
      group.position.set(node.position[0],node.position[1],-node.position[2]);
      group.quaternion.set(-node.rotation[0],-node.rotation[1],node.rotation[2],node.rotation[3]).normalize();
      group.scale.fromArray(node.scale);group.visible=node.active;return group;
    }),renderers=new Map(),particles=[],trails=[],textures=new Set();
  root.name=prefab;root.userData.kind='native-pile-timeline';root.userData.cardCode=Number(card.code)||0;
  if(position)root.position.copy(position);
  if(rotation)root.quaternion.copy(rotation);
  for(const [index,node] of data.nodes.entries())(node.parent===null?root:nodes[node.parent]).add(nodes[index]);
  const geometry=name=>{
    const source=data.geometries[name],result=own(new THREE.BufferGeometry()),indices=source.indices.slice();
    result.setAttribute('position',new THREE.Float32BufferAttribute(source.positions.map((value,index)=>index%3===2?-value:value),3));
    result.setAttribute('uv',new THREE.Float32BufferAttribute(source.uv,2));
    for(let index=0;index<indices.length;index+=3)[indices[index+1],indices[index+2]]=[indices[index+2],indices[index+1]];
    result.setIndex(indices);return result;
  };
  function material(descriptor,map) {
    const state=descriptor.renderState,result=own(new THREE.MeshBasicMaterial({map,transparent:true,
      side:state.cull===2?THREE.FrontSide:state.cull===1?THREE.BackSide:THREE.DoubleSide,
      depthTest:state.depthTest!==0&&state.depthTest!==8,depthWrite:state.depthWrite,depthFunc:THREE.LessEqualDepth}));
    if(state.srcBlend!==1||state.dstBlend!==0) {
      result.blending=THREE.CustomBlending;result.blendSrc=blendFactor(state.srcBlend);result.blendDst=blendFactor(state.dstBlend);
      result.blendEquation=THREE.AddEquation;
    }
    result.color.setRGB(...descriptor.color.slice(0,3));result.opacity=descriptor.color[3];return result;
  }
  for(const descriptor of data.renderers) {
    const url=descriptor.kind==='front'?(card.code?frontURL||`/card-image/${Number(card.code)}`:backURL):descriptor.kind==='back'?backURL:descriptor.texture,
      texture=url?loadTexture(url):null,mesh=new THREE.Mesh(geometry(descriptor.geometry),material(descriptor,texture));
    mesh.userData.kind=`native-pile-${descriptor.kind}`;mesh.visible=descriptor.enabled;
    if(descriptor.kind==='front') {mesh.userData.nativeCardImage=texture;textures.add(mesh);}
    nodes[descriptor.node].add(mesh);renderers.set(descriptor.node,mesh);
  }
  for(const layer of data.layers) {
    const mesh=new THREE.Mesh(own(new THREE.PlaneGeometry(1,1)),material({...layer,color:layer.colors[0]},loadTexture(layer.texture)));
    mesh.userData.kind='native-pile-flash';nodes[layer.node].add(mesh);particles.push({layer,mesh});
  }
  for(const trail of data.trails||[])for(const birth of trail.births||[0]) {
    const segments=32,vertices=(segments+1)*2,geometry=own(new THREE.BufferGeometry()),
      positions=new THREE.Float32BufferAttribute(new Float32Array(vertices*3),3),
      colors=new THREE.Float32BufferAttribute(new Float32Array(vertices*4),4),uv=new THREE.Float32BufferAttribute(new Float32Array(vertices*2),2),indices=[],
      state=material({...trail,color:[1,1,1,1]},loadTexture(trail.texture));
    for(let row=0;row<segments;row++) {const vertex=row*2;indices.push(vertex,vertex+1,vertex+2,vertex+1,vertex+3,vertex+2);}
    geometry.setAttribute('position',positions);geometry.setAttribute('color',colors);geometry.setAttribute('uv',uv);geometry.setIndex(indices);
    state.vertexColors=true;
    if(trail.shader?.kind==='xyz-core')configureNativeXyzCoreMaterial(state,trail);
    const mesh=new THREE.Mesh(geometry,state);
    mesh.userData.kind='native-xyz-trail';mesh.userData.nativeTrailName=trail.name;mesh.frustumCulled=false;
    nodes[trail.node].add(mesh);
    trails.push({trail,birth,mesh,positions,colors,uv,cameraLocal:new THREE.Vector3(),right:new THREE.Vector3(),center:new THREE.Vector3()});
  }
  const sample=(values,t)=>{
    const index=Math.max(0,Math.min(1,t))*(values.length-1),lo=Math.floor(index),hi=Math.min(values.length-1,lo+1),fraction=index-lo;
    return Array.isArray(values[lo])?values[lo].map((value,axis)=>value+(values[hi][axis]-value)*fraction):values[lo]+(values[hi]-values[lo])*fraction;
  };
  let disposed=false;
  function update(elapsed,camera) {
    if(disposed)return false;
    root.visible=elapsed>=0&&elapsed<data.duration;
    for(const track of data.tracks) {
      const node=nodes[track.node],value=sampleNativePileTrack(track,elapsed);
      if(track.property==='position')node.position.set(value[0],value[1],-value[2]);
      else if(track.property==='rotation')node.quaternion.set(-value[0],-value[1],value[2],value[3]).normalize();
      else if(track.property==='scale')node.scale.fromArray(value);
      else if(track.property==='active'||track.property==='active-value')node.visible=value[0]>=.5;
      else if(track.property==='color') {
        const material=renderers.get(track.node)?.material;
        if(material){material.color.setRGB(...value.slice(0,3));material.opacity=value[3];}
      }
    }
    for(const mesh of textures)mesh.visible=mesh.userData.nativeCardImage?.userData.assetReady!==false;
    root.updateMatrixWorld(true);
    for(const {layer,mesh} of particles) {
      const age=elapsed-layer.delay,t=Math.max(0,Math.min(1,age/layer.lifetime)),index=t*32,lo=Math.floor(index),hi=Math.min(32,lo+1),fraction=index-lo,
        sample=values=>values[lo].map((value,axis)=>value+(values[hi][axis]-value)*fraction),color=sample(layer.colors);
      // Timeline's ControlPlayableAsset explicitly activates this source
      // object; its enclosing Offset still obeys the native activation track.
      if(layer.control)nodes[layer.node].visible=layer.control.active&&elapsed>=layer.control.start&&elapsed<layer.control.end;
      mesh.visible=age>=0&&age<layer.lifetime;mesh.scale.fromArray(sample(layer.scales));
      mesh.material.color.setRGB(...color.slice(0,3));mesh.material.opacity=color[3];
      if(layer.billboard&&camera)mesh.quaternion.copy(mesh.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiply(camera.getWorldQuaternion(new THREE.Quaternion()));
    }
    for(const {trail,birth,mesh,positions,colors,uv,cameraLocal,right,center} of trails) {
      const age=elapsed-trail.delay-birth,head=Math.min(age,trail.lifetime),tail=Math.max(0,age-trail.trailLifetime),
        controlled=!trail.control||trail.control.active&&elapsed>=trail.control.start&&elapsed<trail.control.end;
      if(trail.control)nodes[trail.node].visible=controlled;
      mesh.visible=controlled&&age>=0&&head>tail&&(!trail.dieWithParticles||age<trail.lifetime);
      if(!mesh.visible)continue;
      // Unity's View-aligned TrailModule keeps the authored particle history
      // after death. Reflect local +Z and stretch U from the head to the tail.
      center.set(0,0,-trail.speed*(head+tail)/2000);
      if(camera) {camera.getWorldPosition(cameraLocal);mesh.parent.worldToLocal(cameraLocal);}
      else cameraLocal.set(0,1,0);
      right.copy(cameraLocal).sub(center);right.set(-right.y,right.x,0);
      if(right.lengthSq()<1e-12)right.set(1,0,0);else right.normalize();
      const life=sample(trail.lifeColors||[[1,1,1,1]],Math.min(age,trail.lifetime)/trail.lifetime),st=trail.textureST||[1,1,0,0];
      for(let row=0;row<=32;row++) {
        const ratio=row/32,width=sample(trail.widths,ratio)/2,z=-trail.speed*(head+(tail-head)*ratio)/1000,
          color=sample(trail.colors,ratio).map((value,axis)=>value*life[axis]);
        for(let side=0;side<2;side++) {
          const vertex=row*2+side,sign=side?1:-1;
          positions.setXYZ(vertex,right.x*width*sign,right.y*width*sign,z+right.z*width*sign);
          colors.setXYZW(vertex,...color);uv.setXY(vertex,ratio*st[0]+st[2],side*st[1]+st[3]);
        }
      }
      positions.needsUpdate=true;colors.needsUpdate=true;uv.needsUpdate=true;
      updateNativeXyzCoreMaterial(mesh.material,elapsed);
    }
    return root.visible;
  }
  function dispose() {
    if(disposed)return;disposed=true;root.parent?.remove(root);
    let failure;for(const resource of resources)try{resource.dispose();}catch(error){failure??=error;}resources.clear();
    if(failure)throw failure;
  }
  update(0);
  return {root,nodes,duration:data.duration,update,dispose};
}
